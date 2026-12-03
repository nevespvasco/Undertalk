'use strict';
// One task list across sources (docs/adr/0003-task-list.md). The list is a VIEW: every source gives its tasks through a small
// adapter and keeps its own text and its own done state. The one table (`tasks`, migration v36) holds only what no source holds:
// tasks typed by hand, and the state of a single task (done here, snoozed, dismissed) under a stable key. Nothing from a source is
// copied into it, so a private source stays where it is and a deleted source leaves no text behind.
//
// An adapter is { id, label, collect({ now }) -> [task], complete?(task), reopen?(task) }. A task it returns:
//   { ref, title, dueAt?, owner?, href?, done?: bool, doneAt?, shareable?: bool, noteId?, meta?, refs?: [issue reference] }
// refs (src/brain/task-links.js): the issues (GitHub, Linear) this task points at. Two tasks that share one are the same task, drawn as one.
// ref is stable per task inside that source (an id, or taskRef(path, line) for a line of a file). key = `${adapter.id}:${ref}`.
// complete/reopen exist only for tasks Undertalk owns (a promise): ticking one changes the source. For all others "done" is
// remembered here only ("done here") until a later change writes it back to the source.
// shareable: false (a private source, a meeting kept on this computer) keeps the task off every audience except the app's own screen.
const crypto = require('node:crypto');
const { TaskLinks, refOf, refsIn, refOfResult, similarTokens, tokens, CLOSE_DAYS, MIN_SCORE, DAY: DAY_MS } = require('./task-links');

const DAY = 86400_000;
const err = (message, status = 400) => Object.assign(new Error(message), { status });
const fold = (s) => String(s).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

// a stable reference for a line of a file: the file and the words, not the line number, so adding a line above it changes nothing
const taskRef = (where, line) => crypto.createHash('sha256').update(`${where}\n${fold(String(line).replace(/^[-*+]\s*\[[ xX]\]\s*/, ''))}`).digest('hex').slice(0, 16);

// today (and what is late), this week (the next 7 days), later, or no date
function groupOf(dueAt, now) {
  if (dueAt == null) return 'none';
  const end = new Date(now); end.setHours(23, 59, 59, 999);
  if (dueAt <= end.getTime()) return 'today';
  return dueAt <= end.getTime() + 7 * DAY ? 'week' : 'later';
}

const AUDIENCES = new Set(['ui', 'mcp', 'ai-remote']);

class Tasks {
  constructor({ db, adapters = [], bus = null, now = () => Date.now() }) {
    Object.assign(this, { db, bus, now });
    this.links = new TaskLinks({ db, now });
    this.adapters = new Map();
    for (const a of adapters) this.register(a);
  }

  register(adapter) { this.adapters.set(adapter.id, adapter); return this; }
  sources() { return [{ id: 'manual', label: 'Added by you' }, ...[...this.adapters.values()].map((a) => ({ id: a.id, label: a.label }))]; }

  mark(key) { return this.db.prepare('SELECT * FROM tasks WHERE key = ?').get(key); }

  // status: 'open' (default), 'done', 'all'. group: today | week | later | none. owner: a name, or 'me'. inProject: (task) => bool.
  // merge: false gives every task of every source by itself (what the list is made of); true (default) draws the ones that are the same
  // task as one row (see merged()). A filter by source, text or project looks at every member of a merged row.
  list({ audience = 'ui', status = 'open', source, group, owner, inProject, query, merge = true } = {}) {
    if (!AUDIENCES.has(audience)) return [];   // an audience nobody named gets nothing
    const now = this.now();
    let out = [];
    const marks = new Map(this.db.prepare('SELECT * FROM tasks').all().map((m) => [m.key, m]));
    const asked = this.asked();
    for (const m of marks.values()) {
      if (m.source !== 'manual') continue;
      out.push(this.shape({ source: 'manual', key: m.key, title: m.text, dueAt: m.due_at, owner: 'me', href: asked.get(m.key)?.href || '#/tasks', shareable: false, ref: m.key.slice(7), meta: asked.get(m.key) }, m, now));
    }
    for (const a of this.adapters.values()) {
      let got = [];
      try { got = a.collect({ now }) || []; } catch { got = []; }   // one broken source never hides the rest
      for (const t of got) out.push(this.shape({ ...t, source: a.id, key: `${a.id}:${t.ref}`, shareable: t.shareable !== false }, marks.get(`${a.id}:${t.ref}`), now));
    }
    if (audience !== 'ui') out = out.filter((t) => t.shareable);   // what a private source holds is not named to anybody else, not even as a member of a merged row
    if (merge) out = this.merged(out, audience, now);
    const q = query ? fold(query) : '';
    const strip = ({ refs, ...t }) => t;
    return out.filter((t) => {
      if (status !== 'all') {
        const open = t.status === 'open';
        if (status === 'open' ? !open : t.status !== 'done') return false;
      }
      const members = t.merged?.members || [t];
      if (source && !members.some((m) => m.source === source)) return false;
      if (group && t.group !== group) return false;
      if (owner && !(owner === 'me' ? t.owner === 'me' : fold(t.owner || '') === fold(owner))) return false;
      if (inProject && !members.some((m) => inProject(m))) return false;
      return !q || members.some((m) => fold(m.title).includes(q));
    }).map(strip).sort((a, b) => (a.dueAt ?? Infinity) - (b.dueAt ?? Infinity) || a.title.localeCompare(b.title));
  }

  // ---------- the same task from two sources ----------

  rank(source) { return source === 'promise' ? 0 : source === 'manual' ? 1 : 2 + [...this.adapters.keys()].indexOf(source); }
  label(source) { return source === 'manual' ? 'Added by you' : this.adapters.get(source)?.label || source; }

  // Tasks (each by itself) -> the rows to show: tasks that are the same task become one row (its first member, by rank, plus `merged`);
  // a task that is alone, and points at no issue Undertalk has read, is returned untouched. A group is made by shared issue references
  // (certain) and by pairs the person accepted, minus the pairs they split or rejected.
  merged(rows, audience, now) {
    if (!rows.length) return rows;
    const stored = this.links.stored();
    const parent = new Map(rows.map((r) => [r.key, r.key]));
    const find = (k) => { while (parent.get(k) !== k) { parent.set(k, parent.get(parent.get(k))); k = parent.get(k); } return k; };
    const byRef = new Map();
    for (const r of rows) for (const ref of r.refs || []) (byRef.get(ref) || byRef.set(ref, []).get(ref)).push(r.key);
    for (const keys of byRef.values()) {
      for (let i = 0; i < keys.length; i++) for (let j = i + 1; j < keys.length; j++) if (this.links.verdict(stored, keys[i], keys[j]) !== 'rejected') parent.set(find(keys[i]), find(keys[j]));
    }
    const present = new Set(rows.map((r) => r.key));
    for (const [pair, kind] of stored) {
      if (kind !== 'accepted') continue;
      const [a, b] = pair.split('\n');
      if (present.has(a) && present.has(b)) parent.set(find(a), find(b));   // when one of them is not there now, the pair waits
    }
    const groups = new Map();
    for (const r of rows) (groups.get(find(r.key)) || groups.set(find(r.key), []).get(find(r.key))).push(r);
    const out = [];
    for (const members of groups.values()) {
      members.sort((x, y) => this.rank(x.source) - this.rank(y.source) || x.key.localeCompare(y.key));
      const also = audience === 'ui' ? this.links.externals(members.flatMap((m) => m.refs || [])) : [];   // an issue's existence is for the app's own screen
      if (members.length === 1 && !also.length) { out.push(members[0]); continue; }
      const [first] = members;
      const view = members.map((m, i) => ({ key: m.key, source: m.source, sourceLabel: this.label(m.source), title: m.title, href: m.href, status: m.status, done: m.done, dueAt: m.dueAt, noteId: m.noteId, why: i === 0 ? '' : (members.some((o) => o !== m && this.links.verdict(stored, o.key, m.key) === 'accepted') ? 'you' : 'link') }));
      const finished = view.find((m) => m.status === 'done');
      const ext = also.find((a) => a.done);
      let status = first.status, done = first.done;
      if (finished) { status = 'done'; done = { ...finished.done, source: finished.source, sourceLabel: finished.sourceLabel }; }
      else if (ext) { status = 'done'; done = { by: 'source', at: null, source: ext.kind, sourceLabel: ext.label }; }
      const flags = [...view.map((m) => m.status === 'done'), ...also.map((a) => a.done)];
      const dueAt = first.dueAt ?? members.find((m) => m.dueAt != null)?.dueAt ?? null;
      out.push({ ...first, status, done, dueAt, group: groupOf(dueAt, now), snoozedUntil: status === 'snoozed' ? first.snoozedUntil : null,
        merged: { members: view, also: also.map(({ ref, ...a }) => a), conflict: flags.length > 1 && flags.some(Boolean) && flags.some((f) => !f) } });
    }
    return out;
  }

  // Pairs that look like the same task but are not certain, for the person to decide (the Inbox): different sources, the same owner,
  // dates close or missing, most of the words alike. Both texts are returned, to be shown side by side.
  proposals(limit = 5) {
    const rows = this.list({ status: 'open' }).slice(0, 300);
    const stored = this.links.stored();
    const side = (r) => ({ key: r.key, title: r.title, source: r.source, sourceLabel: this.label(r.source), dueAt: r.dueAt, href: r.href });
    // what a row says about itself, worked out once (the pair loop below looks at each row up to 300 times)
    const info = rows.map((r) => ({ r, owner: fold(r.owner || ''), keys: (r.merged?.members || [r]).map((m) => m.key), sources: new Set((r.merged?.members || [r]).map((m) => m.source)), words: tokens(r.title) }));
    const out = [];
    for (let i = 0; i < info.length; i++) {
      const a = info[i];
      for (let j = i + 1; j < info.length; j++) {
        const b = info[j];
        if (a.owner !== b.owner) continue;
        if (a.r.dueAt != null && b.r.dueAt != null && Math.abs(a.r.dueAt - b.r.dueAt) > CLOSE_DAYS * DAY_MS) continue;
        if ([...b.sources].some((x) => a.sources.has(x))) continue;
        if (a.keys.some((x) => b.keys.some((y) => this.links.verdict(stored, x, y) === 'rejected'))) continue;
        const score = similarTokens(a.words, b.words);
        if (score >= MIN_SCORE) out.push({ id: `${a.r.key}|${b.r.key}`, a: side(a.r), b: side(b.r), score: Math.round(score * 100) / 100 });
      }
    }
    return out.sort((x, y) => y.score - x.score).slice(0, limit);
  }

  // The person says these are the same task, or are not. Both must exist.
  link(a, b) { return this.decide(a, b, 'accepted'); }
  reject(a, b) { return this.decide(a, b, 'rejected'); }
  decide(a, b, kind) {
    if (a === b) throw err('a task cannot be joined with itself');
    this.need(a); this.need(b);
    this.links.set(a, b, kind);
    this.changed(a);
    return this.find(a);
  }

  // Split a task out of the group it is in. Each pair between it and the rest of the group is remembered as "not the same", so it stays
  // apart on the next look and is not proposed again; the tasks themselves were never changed.
  unmerge(key) {
    this.need(key);
    const row = this.list({ status: 'all' }).find((t) => t.merged?.members.some((m) => m.key === key));
    const others = (row?.merged?.members || []).filter((m) => m.key !== key);
    if (!others.length) throw err('this task is not merged with another', 409);
    for (const m of others) this.links.set(key, m.key, 'rejected');
    this.changed(key);
    return this.find(key);
  }

  // A task made from a suggestion (src/brain/asks.js) says who asked and the words it rests on. Those words stay in the suggestion row,
  // which goes when its item does (access narrowed, source removed); the task, which is the person's own text, stays.
  asked() {
    try {
      return new Map(this.db.prepare("SELECT s.task_key, s.asker, s.quote, s.item_id, i.title FROM task_suggestions s LEFT JOIN items i ON i.id = s.item_id WHERE s.state = 'accepted' AND s.task_key IS NOT NULL").all()
        .map((r) => [r.task_key, { asker: r.asker, quote: r.quote, where: r.title || '', href: r.title == null ? '' : `#/documents/${r.item_id}` }]));
    } catch { return new Map(); }
  }

  shape(t, m, now) {
    let status = 'open', done = null;
    if (t.done) { status = 'done'; done = { by: 'source', at: t.doneAt || null }; }
    else if (m?.state === 'done') { status = 'done'; done = { by: t.source === 'manual' ? 'source' : 'here', at: m.updated_at }; }
    else if (m?.state === 'dismissed') status = 'dismissed';
    else if (m?.state === 'snoozed' && (m.until_at ?? 0) > now) status = 'snoozed';
    const dueAt = t.dueAt ?? null;
    return { key: t.key, source: t.source, refs: [...new Set((t.refs || []).map((r) => (/^https?:/i.test(r) ? refOf(r) : r)).filter(Boolean))], title: String(t.title || ''), dueAt, owner: t.owner || 'me', href: t.href || '', noteId: t.noteId || null, shareable: t.shareable, status, done, snoozedUntil: status === 'snoozed' ? m.until_at : null, group: groupOf(dueAt, now), meta: t.meta || undefined };
  }

  // find: the row the task is in (a merged row for a member); need: the task itself, by itself
  find(key, { status = 'all' } = {}) { return this.list({ status }).find((t) => t.key === key || t.merged?.members.some((m) => m.key === key)) || null; }
  need(key) { const t = this.list({ status: 'all', merge: false }).find((x) => x.key === key); if (!t) throw err('task not found', 404); return t; }

  add({ text, dueAt = null }) {
    const body = String(text || '').trim().slice(0, 400);
    if (!body) throw err('text is required');
    const key = `manual:${crypto.randomBytes(6).toString('hex')}`, t = this.now();
    this.db.prepare("INSERT INTO tasks (key, source, text, due_at, state, created_at, updated_at) VALUES (?, 'manual', ?, ?, 'open', ?, ?)").run(key, body, dueAt == null ? null : Number(dueAt), t, t);
    this.changed(key);
    return this.need(key);
  }

  put(task, state, until = null) {
    const t = this.now();
    this.db.prepare(`INSERT INTO tasks (key, source, state, until_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT (key) DO UPDATE SET state = excluded.state, until_at = excluded.until_at, updated_at = excluded.updated_at`).run(task.key, task.source, state, until, t, t);
  }

  changed(key) { this.bus?.publish('tasks.changed', { key }); }

  // Undertalk-owned (the adapter can complete it): the source changes, no row here. Anything else: done here only.
  done(key) {
    const task = this.need(key);
    const a = this.adapters.get(task.source);
    if (a?.complete) a.complete(task); else this.put(task, 'done');
    this.changed(key);
    return this.find(key);
  }

  // The edit that would put this task's state into its own source (an action to propose, never run here): { kind, input } or null when the
  // source cannot be written or its grant does not allow it (src/brain/actions-vault.js; docs/adr/0011-writes-outside-the-app.md).
  writeBack(key, done) {
    const task = this.find(key);
    const a = task && this.adapters.get(task.source);
    return (a?.writeInput && a.writeInput(task, !!done)) || null;
  }

  // viaSource: the source cannot be told here, but the edit that tells it is going to be proposed, so it is not an error that the source says done
  reopen(key, { viaSource = false } = {}) {
    const task = this.need(key);
    const a = this.adapters.get(task.source);
    if (task.done?.by === 'source' && a?.reopen) a.reopen(task);
    else if (task.done?.by === 'source' && viaSource && a?.writeInput) return task;
    else if (task.done?.by === 'source' && task.source !== 'manual') throw err('this task is done in its own source; reopen it there', 409);
    if (this.mark(key) && task.source !== 'manual') this.db.prepare('DELETE FROM tasks WHERE key = ?').run(key);
    else if (task.source === 'manual') this.put(task, 'open');
    this.changed(key);
    return this.find(key);
  }

  snooze(key, until) {
    const task = this.need(key);
    if (task.status === 'done') throw err('a finished task cannot be snoozed', 409);
    const at = Number(until);
    if (!(at > this.now())) throw err('until must be in the future');
    this.put(task, 'snoozed', at);
    this.changed(key);
    return this.find(key);
  }

  dismiss(key) { const task = this.need(key); this.put(task, 'dismissed'); this.changed(key); return this.find(key, { status: 'all' }); }
  undismiss(key) { const task = this.need(key); this.db.prepare("UPDATE tasks SET state = 'open', until_at = NULL WHERE key = ?").run(task.key); this.changed(key); return this.find(key); }
}

// My promises (assertions of kind commitment that I accepted, or finished). The words stay in `assertions`; ticking one is
// Assertions.decide, so the Promises page and this list always agree.
function promiseAdapter({ assertions, notes = null, shared = null }) {
  return {
    id: 'promise', label: 'Promises',
    collect() {
      // mine: owned by me (by entity, or by my name), or owned by nobody. A promise somebody else made to me is not a task of mine.
      const me = assertions.meId(), myName = fold(assertions.settings?.get('userName') || '');
      const isMine = (a) => (!a.owner.id && !a.owner.name) || (me && a.owner.id === me) || (myName && fold(a.owner.name || '') === myName);
      const mine = assertions.list({ state: ['accepted', 'done'], kind: 'commitment', limit: 500 }).filter(isMine);
      // where each was sent as an issue (the action that made it says: Linear, GitHub): the link that needs no guessing
      const sent = new Map();
      try {
        for (const r of assertions.db.prepare("SELECT assertion_id, result FROM actions WHERE assertion_id IS NOT NULL AND state = 'done' AND kind IN ('linear.issue', 'github.issue')").all()) {
          let ref = null; try { ref = refOfResult(JSON.parse(r.result || 'null')); } catch { /* no result */ }
          if (ref) (sent.get(r.assertion_id) || sent.set(r.assertion_id, []).get(r.assertion_id)).push(ref);
        }
      } catch { /* an older database has no actions */ }
      return mine.map((a) => ({
        ref: a.id, refs: sent.get(a.id) || [], title: a.text, dueAt: a.dueAt, owner: 'me', href: '#/promises', noteId: a.noteId, done: a.state === 'done', doneAt: a.state === 'done' ? a.decidedAt : null,
        shareable: !a.noteId || (shared ? !!shared(a.noteId) : true),   // one from a meeting follows that meeting's source
        meta: { meeting: a.noteId ? notes?.get(a.noteId)?.title : undefined },
      }));
    },
    complete(task) { assertions.decide(task.key.slice('promise:'.length), 'done'); },
    reopen(task) { assertions.decide(task.key.slice('promise:'.length), 'reopen'); },
  };
}

// A meeting's action items (`action_items`, written by the summary step or by hand in the meeting). The words stay in that table; ticking
// one is Knowledge.updateAction, so the Action items page, the meeting and this list always agree. Mine = owned by me (by name) or by
// nobody, the same rule as for promises. One from a meeting follows that meeting's source, as a promise does.
function actionItemAdapter({ knowledge, notes = null, shared = null, settings = null }) {
  const day = (due) => { const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(due || '')); return m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 23, 59, 59).getTime() : null; };
  return {
    id: 'action', label: 'Action items',
    collect() {
      const myName = fold(settings?.get('userName') || '');
      const isMine = (a) => !fold(a.owner || '') || (myName && fold(a.owner) === myName);
      return knowledge.actionItems({ limit: 1000 }).filter(isMine).map((a) => ({
        ref: a.id, title: a.text, dueAt: day(a.due), owner: 'me', href: `#/note/${a.noteId}`, noteId: a.noteId, done: a.done, doneAt: null,
        shareable: shared ? !!shared(a.noteId) : true,
        meta: { meeting: a.noteTitle || notes?.get(a.noteId)?.title || undefined },
      }));
    },
    complete(task) { knowledge.updateAction(task.key.slice('action:'.length), { done: true }); },
    reopen(task) { knowledge.updateAction(task.key.slice('action:'.length), { done: false }); },
  };
}

// Checkbox tasks read from a vault or folder (`items.meta.tasks`, src/connectors/tasks.js). The words stay in the item; this reads them
// live, so a source that is switched off or narrowed (no body kept) contributes nothing. The ref is the file and the words, not the line.
// Done here only, unless the source's grant lists `vault.checkTask`: then ticking also PROPOSES the edit of the line (`writeInput`, #97,
// docs/adr/0011-writes-outside-the-app.md); nothing is written until it is approved. Shareable only by both of that source's grants.
function obsidianAdapter({ items, access }) {
  // every task line of every readable vault item: { it, src, x, ref }
  const each = (fn) => {
    const srcs = new Map();
    for (const r of items.db.prepare("SELECT id FROM items WHERE deleted_at IS NULL AND kind <> 'meeting' AND meta LIKE '%\"tasks\":%'").all()) {
      const it = items.item(r.id);
      if (!it?.meta?.tasks?.length) continue;
      if (!srcs.has(it.sourceId)) srcs.set(it.sourceId, items.source(it.sourceId));
      const src = srcs.get(it.sourceId);
      if (!access.visible(src)) continue;
      for (const x of it.meta.tasks) fn(it, src, x, taskRef(it.path || it.externalId || it.id, x.text));
    }
  };
  return {
    id: 'obsidian', label: 'Obsidian',
    collect() {
      const out = [];
      each((it, src, x, ref) => {
        const due = x.due || x.scheduled;
        const shareable = access.may('ai.remote', 'source', src, { item: it, toRemote: true }) && access.may('mcp', 'source', src, { item: it });
        out.push({ ref, refs: refsIn(x.text), title: x.text, dueAt: due ? new Date(`${due}T23:59:59`).getTime() : null, owner: 'me', href: `#/documents/${it.id}`, done: !!x.done, doneAt: x.doneOn ? new Date(`${x.doneOn}T12:00:00`).getTime() : null, shareable, meta: { meeting: it.title } });
      });
      return out;
    },
    // The action that would tick (or untick) this task's own line, if the source's grant lists it. The first line of that text that is not
    // yet in the wanted state; the action itself re-checks the file and the line before writing anything.
    writeInput(task, done) {
      let found = null;
      each((it, src, x, ref) => {
        if (found || task.key !== `obsidian:${ref}` || !!x.done === !!done) return;
        if (access.may('action.vault.checkTask', 'source', src)) found = { kind: 'vault.checkTask', input: { itemId: it.id, line: x.line, done: !!done } };
      });
      return found;
    },
  };
}

// What is waiting on me in GitHub (src/connectors/github-on-me.js): a review asked of me, an issue or pull request assigned to me, a pull
// request of mine that is blocked. The words stay in the item (`meta.onMe`); it is a task while GitHub still says so, and the connector
// clears it when the review is given or the issue closed. Ticking it here only hides it here; GitHub is never written (no grant for that).
// Its reference is the issue's address, so the same issue sent as a promise (`github.issue` action) shows once.
const ON_ME_WORDS = { review: 'Review', assigned: 'Assigned', 'mine-blocked': 'Blocked' };
function githubAdapter({ items, access }) {
  return {
    id: 'github', label: 'GitHub',
    collect() {
      const out = [], srcs = new Map();
      for (const r of items.db.prepare("SELECT id FROM items WHERE deleted_at IS NULL AND meta LIKE '%\"onMe\":[\"%'").all()) {
        const it = items.item(r.id);
        const why = (it?.meta?.onMe || []).find((w) => ON_ME_WORDS[w]);
        if (!it || !why) continue;
        if (!srcs.has(it.sourceId)) srcs.set(it.sourceId, items.source(it.sourceId));
        const src = srcs.get(it.sourceId);
        if (!access.visible(src)) continue;
        const url = it.uri || '';
        out.push({
          ref: it.externalId || it.id, refs: refsIn(url), title: `${ON_ME_WORDS[why]}: ${it.title || it.externalId || ''}`.trim(), dueAt: null, owner: 'me',
          href: /^https?:/i.test(url) ? url : `#/documents/${it.id}`, done: false, doneAt: null,
          shareable: access.may('ai.remote', 'source', src, { item: it, toRemote: true }) && access.may('mcp', 'source', src, { item: it }), meta: { onMe: why },
        });
      }
      return out;
    },
  };
}

module.exports = { Tasks, promiseAdapter, actionItemAdapter, obsidianAdapter, githubAdapter, taskRef, groupOf, AUDIENCES };
