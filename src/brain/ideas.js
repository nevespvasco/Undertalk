'use strict';
// Ideas: the person's own short notes ("what if we...") in one list, each linked to at most one project and one topic, and promotable
// to a task or a project. docs/adr/0005-ideas.md.
// Privacy: an idea is the person's own text and lives in this table only. It is not an item, so search, Ask, the AI and MCP never
// read it; making it reachable would be a new, explicit grant (see the ADR), not a side effect of this module.
const crypto = require('node:crypto');

const ORIGINS = ['typed', 'voice', 'slack', 'meeting'];
const STATUSES = ['open', 'promoted', 'dropped'];
const newId = () => `id_${crypto.randomBytes(6).toString('hex')}`;
const err = (message, status = 400) => Object.assign(new Error(message), { status });
const row = (r) => r && ({
  id: r.id, text: r.text, origin: r.origin, status: r.status, projectId: r.project_id, topicId: r.topic_id,
  promotedKind: r.promoted_kind, promotedTo: r.promoted_to, sourceApp: r.source_app || '', createdAt: r.created_at, updatedAt: r.updated_at,
});

class Ideas {
  constructor({ db, projects, knowledge, now = () => Date.now() }) { Object.assign(this, { db, projects, knowledge, now }); }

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
    return this.get(id);
  }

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
    if (sets.length) this.db.prepare(`UPDATE ideas SET ${sets.join(', ')}, updated_at = ? WHERE id = ?`).run(...vals, this.now(), id);
    return this.get(id);
  }

  // to 'project': makes the project (named by the idea) and links the idea to it. to 'task': the task list is not built yet, so this only
  // records that the idea is meant to become a task (promoted_to stays empty until that is wired).
  promote(id, { to } = {}) {
    const i = this.must(id);
    if (!['task', 'project'].includes(to)) throw err('to must be task or project');
    if (i.status === 'promoted') throw err('This idea was already promoted.', 409);
    let ref = null, projectId = i.projectId;
    if (to === 'project') { ref = this.projects.create({ name: i.text.split('\n')[0].slice(0, 80) }).id; projectId = ref; }
    this.db.prepare("UPDATE ideas SET status = 'promoted', promoted_kind = ?, promoted_to = ?, project_id = ?, updated_at = ? WHERE id = ?")
      .run(to, ref, projectId, this.now(), id);
    return this.get(id);
  }

  remove(id) { return this.db.prepare('DELETE FROM ideas WHERE id = ?').run(id).changes > 0; }
}

module.exports = { Ideas, ORIGINS, STATUSES };
