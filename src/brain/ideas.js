'use strict';
// Ideas: the person's own short notes ("what if we...") in one list, each linked to at most one project and one topic, and promotable
// to a task or a project. docs/adr/0005-ideas.md.
// Privacy: an idea is the person's own text and lives in this table only. It is not an item, so search, Ask, the AI and MCP never
// read it; making it reachable would be a new, explicit grant (see the ADR), not a side effect of this module.
const crypto = require('node:crypto');
const { clusters, comparer } = require('./idea-similarity');
const { neverRead } = require('../connectors/chat');

const ORIGINS = ['typed', 'voice', 'slack', 'meeting'];
const STATUSES = ['open', 'promoted', 'dropped'];
const newId = () => `id_${crypto.randomBytes(6).toString('hex')}`;
const err = (message, status = 400) => Object.assign(new Error(message), { status });
const row = (r) => r && ({
  id: r.id, text: r.text, origin: r.origin, status: r.status, projectId: r.project_id, topicId: r.topic_id,
  promotedKind: r.promoted_kind, promotedTo: r.promoted_to, sourceApp: r.source_app || '',
  sourceId: r.source_id || null, sourceRef: r.source_ref || '', sourceUri: r.source_uri || '', sourceLabel: r.source_label || '', sourceContext: r.source_context || '',
  sourceState: r.source_state || '', personId: r.person_id || null, groupId: r.group_id || null, createdAt: r.created_at, updatedAt: r.updated_at,
});
const DAY = 86_400_000;
const dayKey = (ms) => { const d = new Date(ms); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const pair = (a, b) => (a < b ? [a, b] : [b, a]);
const title1 = (t) => String(t).split('\n')[0].slice(0, 80);

class Ideas {
  // embed(texts) -> vectors | null: made on THIS computer or not at all (src/server/app.js); without it, or when it fails, words are compared.
  // access + items: an idea taken from a source follows that source's grant (visible(idea)): when it may no longer be read, or the source's
  // never-read list names its channel, person or words, the idea is neither grouped nor brought back (docs/adr/0015-idea-groups.md).
  // perDay() -> how many old ideas may be brought back in a day (0 = none).
  constructor({ db, projects, knowledge, now = () => Date.now(), embed = null, access, items, perDay = () => 3, bus = null, tasks = null }) {
    if (!access || !items) throw new Error('Ideas needs access and items (src/access)');
    Object.assign(this, { db, projects, knowledge, now, embed, access, items, perDay, bus, tasks });
    this.vecs = new Map();
  }

  visible(idea) {
    if (!idea.sourceRef) return true;
    const s = idea.sourceId && this.items.source(idea.sourceId);
    return !!s && this.access.may('read.body', 'source', s) && !neverRead(s.filter?.never, { channel: idea.sourceLabel, text: idea.text });
  }

  changed(id) { this.bus?.publish('ideas.changed', { id }); }

  get(id) { return row(this.db.prepare('SELECT * FROM ideas WHERE id = ?').get(id)); }
  must(id) { const i = this.get(id); if (!i) throw err('idea not found', 404); return i; }

  // Without a status: open and promoted ideas (dropped ones are out of the way, but kept).
  list({ status, projectId, topicId, limit = 300 } = {}) {
    if (status !== undefined && !STATUSES.includes(status)) throw err('status must be open, promoted or dropped');
    const where = [], vals = [];
    if (status) { where.push('status = ?'); vals.push(status); } else where.push("status <> 'dropped'");
    if (projectId) { where.push('project_id = ?'); vals.push(projectId); }
    if (topicId) { where.push('topic_id = ?'); vals.push(topicId); }
    const sql = `SELECT * FROM ideas WHERE ${where.join(' AND ')} ORDER BY created_at DESC, rowid DESC LIMIT ?`;
    return this.db.prepare(sql).all(...vals, Math.max(1, Math.min(1000, Number(limit) || 300))).map(row);
  }

  add({ text, origin = 'typed', projectId = null, topicId = null, sourceApp = '' } = {}) {
    const t = String(text || '').trim().slice(0, 2000);
    if (!t) throw err('An idea needs some text.');
    if (!ORIGINS.includes(origin)) throw err(`origin must be one of ${ORIGINS.join(', ')}`);
    this.checkLinks({ projectId, topicId });
    const id = newId(), at = this.now();
    this.db.prepare('INSERT INTO ideas (id, text, origin, project_id, topic_id, source_app, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(id, t, origin, projectId || null, topicId || null, String(sourceApp || '').slice(0, 200), at, at);
    this.changed(id);
    return this.get(id);
  }

  // An idea taken from somewhere else (a Slack message you reacted to). `ref` is the stable key of what it was taken from: asking
  // again for the same one returns the idea that exists (and, if it was marked "reaction removed", clears the mark) instead of a new one.
  addFromSource({ text, origin, ref, sourceId = null, uri = '', label = '', context = '', personId = null } = {}) {
    const t = String(text || '').trim().slice(0, 2000);
    if (!t) throw err('An idea needs some text.');
    if (!ORIGINS.includes(origin)) throw err(`origin must be one of ${ORIGINS.join(', ')}`);
    if (!ref) throw err('A source idea needs the key of what it came from.');
    const had = this.db.prepare('SELECT id, source_state FROM ideas WHERE source_ref = ?').get(ref);
    if (had) {
      if (had.source_state) this.db.prepare("UPDATE ideas SET source_state = '', updated_at = ? WHERE id = ?").run(this.now(), had.id);
      return { idea: this.get(had.id), created: false };
    }
    const id = newId(), at = this.now();
    this.db.prepare(`INSERT INTO ideas (id, text, origin, source_id, source_ref, source_uri, source_label, source_context, person_id, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(id, t, origin, sourceId, ref, String(uri).slice(0, 500), String(label).slice(0, 120), String(context).slice(0, 400), personId, at, at);
    this.changed(id);
    return { idea: this.get(id), created: true };
  }

  // The ideas taken from one source that are still marked as backed by their source (not "reaction removed").
  fromSource(sourceId) { return this.db.prepare("SELECT * FROM ideas WHERE source_id = ? AND source_ref <> '' AND source_state = ''").all(sourceId).map(row); }

  // The source no longer backs the idea (the reaction was removed). The idea itself, its text and its links stay.
  markSource(id, state) { this.db.prepare('UPDATE ideas SET source_state = ?, updated_at = ? WHERE id = ?').run(String(state || '').slice(0, 40), this.now(), id); this.changed(id); return this.get(id); }

  checkLinks({ projectId, topicId }) {
    if (projectId && !this.projects.get(projectId)) throw err('That project does not exist.');
    if (topicId && !this.db.prepare('SELECT 1 FROM topics WHERE id = ?').get(topicId)) throw err('That topic does not exist.');
  }

  // Edit the text, link or unlink a project / topic, or drop and reopen. "promoted" is only reached through promote().
  update(id, { text, projectId, topicId, status } = {}) {
    this.must(id);
    const sets = [], vals = [];
    if (text !== undefined) { const t = String(text).trim().slice(0, 2000); if (!t) throw err('An idea needs some text.'); sets.push('text = ?'); vals.push(t); }
    if (projectId !== undefined || topicId !== undefined) this.checkLinks({ projectId, topicId });
    if (projectId !== undefined) { sets.push('project_id = ?'); vals.push(projectId || null); }
    if (topicId !== undefined) { sets.push('topic_id = ?'); vals.push(topicId || null); }
    if (status !== undefined) {
      if (!['open', 'dropped'].includes(status)) throw err('status can be set to open or dropped; use promote to promote an idea');
      sets.push('status = ?', 'promoted_kind = NULL', 'promoted_to = NULL'); vals.push(status);
    }
    if (sets.length) { this.db.prepare(`UPDATE ideas SET ${sets.join(', ')}, updated_at = ? WHERE id = ?`).run(...vals, this.now(), id); this.changed(id); }
    return this.get(id);
  }

  // to 'project': makes the project (named by the idea) and links the idea to it. to 'task': adds a task to the task list (src/brain/tasks.js,
  // typed by hand, so it is the person's own) and remembers its key in promoted_to; without a task list it only records the intent.
  promote(id, { to } = {}) {
    const i = this.must(id);
    if (!['task', 'project'].includes(to)) throw err('to must be task or project');
    if (i.status === 'promoted') throw err('This idea was already promoted.', 409);
    let ref = null, projectId = i.projectId;
    if (to === 'project') { ref = this.projects.create({ name: i.text.split('\n')[0].slice(0, 80) }).id; projectId = ref; }
    if (to === 'task') { const list = typeof this.tasks === 'function' ? this.tasks() : this.tasks; if (list?.add) ref = list.add({ text: i.text.replace(/\s+/g, ' ').trim() }).key; }
    this.db.prepare("UPDATE ideas SET status = 'promoted', promoted_kind = ?, promoted_to = ?, project_id = ?, updated_at = ? WHERE id = ?")
      .run(to, ref, projectId, this.now(), id);
    this.changed(id);
    return this.get(id);
  }

  remove(id) { return this.db.prepare('DELETE FROM ideas WHERE id = ?').run(id).changes > 0; }

  // ---- groups: ideas that say the same thing (suggested, never forced) ----

  // Vectors for these texts, or null (no embedding server on this computer, or it failed): then words are compared.
  async vectors(texts) {
    if (!this.embed || !texts.length) return null;
    try {
      const missing = [...new Set(texts.filter((t) => !this.vecs.has(t)))];
      if (missing.length) { const v = await this.embed(missing); if (!v || v.length !== missing.length) return null; missing.forEach((t, i) => this.vecs.set(t, v[i])); }
      if (this.vecs.size > 2000) this.vecs.clear();
      return texts.map((t) => this.vecs.get(t));
    } catch { return null; }
  }

  apartSet() { return new Set(this.db.prepare('SELECT a, b FROM idea_apart').all().map((r) => `${r.a}|${r.b}`)); }

  // Suggested groups: open ideas that are not in a group yet and alike enough, minus the pairs the person said are not the same.
  // -> [{ id, ideaIds, ideas, title, mode }]; the id is the same for the same members.
  async suggestions() {
    const open = this.db.prepare("SELECT * FROM ideas WHERE status = 'open' AND group_id IS NULL ORDER BY created_at DESC LIMIT 400").all().map(row).filter((i) => this.visible(i));
    if (open.length < 2) return [];
    const texts = open.map((i) => i.text);
    const apart = this.apartSet();
    const vectors = await this.vectors(texts);
    const mode = vectors ? 'embeddings' : 'words';
    return clusters(texts, { vectors, apart: (i, j) => apart.has(pair(open[i].id, open[j].id).join('|')) }).map((g) => {
      const ideas = g.map((i) => open[i]);
      const ideaIds = ideas.map((i) => i.id).sort();
      const shortest = [...ideas].sort((a, b) => a.text.length - b.text.length)[0];
      return { id: crypto.createHash('sha1').update(ideaIds.join('|')).digest('hex').slice(0, 12), ideaIds, ideas, title: title1(shortest.text), mode };
    });
  }

  checkMembers(ideaIds) {
    const ids = [...new Set([].concat(ideaIds || []).map(String))];
    if (ids.length < 2) throw err('A group needs at least two ideas.');
    const found = ids.map((id) => this.must(id));
    if (found.some((i) => i.status !== 'open')) throw err('Only open ideas can be grouped.');
    return found;
  }

  // Make a suggested group real. Ideas already in a group are refused (take them out first).
  accept({ ideaIds, title } = {}) {
    const found = this.checkMembers(ideaIds);
    if (found.some((i) => i.groupId)) throw err('An idea is already in a group.', 409);
    const gid = `grp_${crypto.randomBytes(6).toString('hex')}`;
    const name = String(title || '').trim().slice(0, 120) || title1([...found].sort((a, b) => a.text.length - b.text.length)[0].text);
    this.db.exec('BEGIN');
    try {
      this.db.prepare('INSERT INTO idea_groups (id, title, created_at) VALUES (?, ?, ?)').run(gid, name, this.now());
      for (const i of found) this.db.prepare('UPDATE ideas SET group_id = ?, updated_at = ? WHERE id = ?').run(gid, this.now(), i.id);
      this.db.exec('COMMIT');
    } catch (e) { this.db.exec('ROLLBACK'); throw e; }
    return this.group(gid);
  }

  // "Not the same": none of these ideas is suggested together again.
  dismiss({ ideaIds } = {}) {
    const found = this.checkMembers(ideaIds);
    const add = this.db.prepare('INSERT OR IGNORE INTO idea_apart (a, b) VALUES (?, ?)');
    for (let i = 0; i < found.length; i++) for (let j = i + 1; j < found.length; j++) add.run(...pair(found[i].id, found[j].id));
    return { ok: true, pairs: (found.length * (found.length - 1)) / 2 };
  }

  // Take one idea out of its group: it is not suggested with the others again. A group left with one idea is dissolved.
  split(id) {
    const i = this.must(id);
    if (!i.groupId) throw err('This idea is not in a group.', 409);
    const gid = i.groupId;
    const others = this.db.prepare('SELECT id FROM ideas WHERE group_id = ? AND id <> ?').all(gid, id).map((r) => r.id);
    const add = this.db.prepare('INSERT OR IGNORE INTO idea_apart (a, b) VALUES (?, ?)');
    this.db.exec('BEGIN');
    try {
      this.db.prepare('UPDATE ideas SET group_id = NULL, updated_at = ? WHERE id = ?').run(this.now(), id);
      for (const o of others) add.run(...pair(id, o));
      if (others.length < 2) { this.db.prepare('UPDATE ideas SET group_id = NULL WHERE group_id = ?').run(gid); this.db.prepare('DELETE FROM idea_groups WHERE id = ?').run(gid); }
      this.db.exec('COMMIT');
    } catch (e) { this.db.exec('ROLLBACK'); throw e; }
    return { ok: true, dissolved: others.length < 2 };
  }

  group(gid) {
    const g = this.db.prepare('SELECT * FROM idea_groups WHERE id = ?').get(gid);
    if (!g) return null;
    const ideas = this.db.prepare("SELECT * FROM ideas WHERE group_id = ? AND status <> 'dropped' ORDER BY created_at DESC, rowid DESC").all(gid).map(row);
    return { id: g.id, title: g.title, createdAt: g.created_at, ideas, mentions: ideas.length };
  }
  groups() { return this.db.prepare('SELECT id FROM idea_groups ORDER BY created_at DESC').all().map((r) => this.group(r.id)).filter((g) => g && g.ideas.length); }
  renameGroup(gid, title) {
    const t = String(title || '').trim().slice(0, 120);
    if (!t) throw err('A group needs a name.');
    if (!this.db.prepare('UPDATE idea_groups SET title = ? WHERE id = ?').run(t, gid).changes) throw err('group not found', 404);
    return this.group(gid);
  }

  // ---- old ideas, brought back when something now relates to them ----

  // "Never bring this one back" (and the way back: on = true).
  setResurface(id, on) {
    this.must(id);
    this.db.prepare('UPDATE ideas SET resurface_off = ?, updated_at = ? WHERE id = ?').run(on ? 0 : 1, this.now(), id);
    return this.get(id);
  }

  shownRow(r) {
    return { idea: this.get(r.idea_id), because: { kind: r.ref_kind, id: r.ref_id, title: r.ref_title, uri: r.ref_uri }, projectId: r.project_id || null, shownOn: r.shown_on, shownAt: r.shown_at };
  }

  // What to show today: the old ideas already shown today (the same list however often it is asked for) plus, while the day's
  // allowance lasts, open ideas older than `minAgeDays` that now relate strongly to something going on.
  // activity: [{ kind, id, title, text, uri, projectId? }] (new meetings, notes, project items). scope: { projectId } for a project page:
  // only its own activity is compared, and only ideas shown for it come back. An idea is shown once, ever; a dismissed one never.
  async resurface({ activity = [], minAgeDays = 30, scope = null } = {}) {
    const now = this.now(), today = dayKey(now), limit = Math.max(0, Math.min(10, Number(this.perDay()) || 0));
    if (!limit) return [];
    const shown = this.db.prepare('SELECT * FROM idea_resurfaced WHERE shown_on = ? ORDER BY shown_at, rowid').all(today);
    const mine = shown.filter((r) => !scope?.projectId || r.project_id === scope.projectId).map((r) => this.shownRow(r)).filter((x) => x.idea && x.idea.status === 'open' && !this.db.prepare('SELECT resurface_off FROM ideas WHERE id = ?').get(x.idea.id).resurface_off && this.visible(x.idea));
    const room = limit - shown.length;
    const acts = activity.filter((a) => a && String(a.text || a.title || '').trim());
    if (room <= 0 || !acts.length) return mine;
    const old = this.db.prepare(`SELECT * FROM ideas WHERE status = 'open' AND resurface_off = 0 AND created_at <= ? AND id NOT IN (SELECT idea_id FROM idea_resurfaced) ORDER BY created_at DESC LIMIT 300`)
      .all(now - minAgeDays * DAY).map(row).filter((i) => this.visible(i));
    if (!old.length) return mine;
    const texts = [...old.map((i) => i.text), ...acts.map((a) => `${a.title || ''}\n${a.text || ''}`.trim().slice(0, 1500))];
    const cmp = comparer(texts, await this.vectors(texts));
    const hits = [];
    old.forEach((idea, i) => {
      let best = null;
      acts.forEach((a, j) => { const s = cmp.score(i, old.length + j); if (s >= cmp.back && (!best || s > best.score)) best = { score: s, a }; });
      if (best) hits.push({ idea, ...best });
    });
    hits.sort((x, y) => y.score - x.score);
    const add = this.db.prepare('INSERT OR IGNORE INTO idea_resurfaced (idea_id, shown_on, shown_at, ref_kind, ref_id, ref_title, ref_uri, project_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
    for (const h of hits.slice(0, room)) {
      const project = scope?.projectId || h.a.projectId || null;
      add.run(h.idea.id, today, now, String(h.a.kind || ''), String(h.a.id || ''), String(h.a.title || '').slice(0, 200), String(h.a.uri || ''), project);
      if (!scope?.projectId || project === scope.projectId) mine.push(this.shownRow(this.db.prepare('SELECT * FROM idea_resurfaced WHERE idea_id = ?').get(h.idea.id)));
    }
    return mine;
  }
}

module.exports = { Ideas, ORIGINS, STATUSES };
