'use strict';
// One task list across sources (docs/adr/0003-task-list.md). The list is a VIEW: every source gives its tasks through a small
// adapter and keeps its own text and its own done state. The one table (`tasks`, migration v36) holds only what no source holds:
// tasks typed by hand, and the state of a single task (done here, snoozed, dismissed) under a stable key. Nothing from a source is
// copied into it, so a private source stays where it is and a deleted source leaves no text behind.
//
// An adapter is { id, label, collect({ now }) -> [task], complete?(task), reopen?(task) }. A task it returns:
//   { ref, title, dueAt?, owner?, href?, done?: bool, doneAt?, shareable?: bool, noteId?, meta? }
// ref is stable per task inside that source (an id, or taskRef(path, line) for a line of a file). key = `${adapter.id}:${ref}`.
// complete/reopen exist only for tasks Undertalk owns (a promise): ticking one changes the source. For all others "done" is
// remembered here only ("done here") until a later change writes it back to the source.
// shareable: false (a private source, a meeting kept on this computer) keeps the task off every audience except the app's own screen.
const crypto = require('node:crypto');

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
    this.adapters = new Map();
    for (const a of adapters) this.register(a);
  }

  register(adapter) { this.adapters.set(adapter.id, adapter); return this; }
  sources() { return [{ id: 'manual', label: 'Added by you' }, ...[...this.adapters.values()].map((a) => ({ id: a.id, label: a.label }))]; }

  mark(key) { return this.db.prepare('SELECT * FROM tasks WHERE key = ?').get(key); }

  // status: 'open' (default), 'done', 'all'. group: today | week | later | none. owner: a name, or 'me'. inProject: (task) => bool.
  list({ audience = 'ui', status = 'open', source, group, owner, inProject, query } = {}) {
    if (!AUDIENCES.has(audience)) return [];   // an audience nobody named gets nothing
    const now = this.now();
    const out = [];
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
    const q = query ? fold(query) : '';
    return out.filter((t) => {
      if (audience !== 'ui' && !t.shareable) return false;
      if (status !== 'all') {
        const open = t.status === 'open';
        if (status === 'open' ? !open : t.status !== 'done') return false;
      }
      if (source && t.source !== source) return false;
      if (group && t.group !== group) return false;
      if (owner && !(owner === 'me' ? t.owner === 'me' : fold(t.owner || '') === fold(owner))) return false;
      if (inProject && !inProject(t)) return false;
      return !q || fold(t.title).includes(q);
    }).sort((a, b) => (a.dueAt ?? Infinity) - (b.dueAt ?? Infinity) || a.title.localeCompare(b.title));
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
    return { key: t.key, source: t.source, title: String(t.title || ''), dueAt, owner: t.owner || 'me', href: t.href || '', noteId: t.noteId || null, shareable: t.shareable, status, done, snoozedUntil: status === 'snoozed' ? m.until_at : null, group: groupOf(dueAt, now), meta: t.meta || undefined };
  }

  find(key, { status = 'all' } = {}) { return this.list({ status }).find((t) => t.key === key) || null; }
  need(key) { const t = this.find(key); if (!t) throw err('task not found', 404); return t; }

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
      return mine.map((a) => ({
        ref: a.id, title: a.text, dueAt: a.dueAt, owner: 'me', href: '#/promises', noteId: a.noteId, done: a.state === 'done', doneAt: a.state === 'done' ? a.decidedAt : null,
        shareable: !a.noteId || (shared ? !!shared(a.noteId) : true),   // one from a meeting follows that meeting's source
        meta: { meeting: a.noteId ? notes?.get(a.noteId)?.title : undefined },
      }));
    },
    complete(task) { assertions.decide(task.key.slice('promise:'.length), 'done'); },
    reopen(task) { assertions.decide(task.key.slice('promise:'.length), 'reopen'); },
  };
}

// Checkbox tasks read from a vault or folder (`items.meta.tasks`, src/connectors/tasks.js). The words stay in the item; this reads them
// live, so a source that is switched off or narrowed (no body kept) contributes nothing. The ref is the file and the words, not the line.
// Done here only, unless the source's grant lists `vault.checkTask`: then ticking also PROPOSES the edit of the line (`writeInput`, #97,
// docs/adr/0011-writes-outside-the-app.md); nothing is written until it is approved. Shareable only by both of that source's grants.
function obsidianAdapter({ items, can }) {
  // every task line of every readable vault item: { it, src, x, ref }
  const each = (fn) => {
    const srcs = new Map();
    for (const r of items.db.prepare("SELECT id FROM items WHERE deleted_at IS NULL AND kind <> 'meeting' AND meta LIKE '%\"tasks\":%'").all()) {
      const it = items.item(r.id);
      if (!it?.meta?.tasks?.length) continue;
      if (!srcs.has(it.sourceId)) srcs.set(it.sourceId, items.source(it.sourceId));
      const src = srcs.get(it.sourceId);
      if (!src || !src.enabled || src.readLevel === 'none' || (src.expiresAt != null && src.expiresAt <= Date.now())) continue;
      for (const x of it.meta.tasks) fn(it, src, x, taskRef(it.path || it.externalId || it.id, x.text));
    }
  };
  return {
    id: 'obsidian', label: 'Obsidian',
    collect() {
      const out = [];
      each((it, src, x, ref) => {
        const due = x.due || x.scheduled;
        const shareable = !!can(src, 'ai.remote', { item: it }) && !!can(src, 'mcp', { item: it });
        out.push({ ref, title: x.text, dueAt: due ? new Date(`${due}T23:59:59`).getTime() : null, owner: 'me', href: `#/documents/${it.id}`, done: !!x.done, doneAt: x.doneOn ? new Date(`${x.doneOn}T12:00:00`).getTime() : null, shareable, meta: { meeting: it.title } });
      });
      return out;
    },
    // The action that would tick (or untick) this task's own line, if the source's grant lists it. The first line of that text that is not
    // yet in the wanted state; the action itself re-checks the file and the line before writing anything.
    writeInput(task, done) {
      let found = null;
      each((it, src, x, ref) => {
        if (found || task.key !== `obsidian:${ref}` || !!x.done === !!done) return;
        if (can(src, 'action.vault.checkTask')) found = { kind: 'vault.checkTask', input: { itemId: it.id, line: x.line, done: !!done } };
      });
      return found;
    },
  };
}

module.exports = { Tasks, promiseAdapter, obsidianAdapter, taskRef, groupOf, AUDIENCES };
