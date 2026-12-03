'use strict';
// The access log (docs/access.md): grant changes, live searches sent to a service, and actions run on a service. It records what
// happened and to which source, never the content (no mail text, no message bodies). What an AI server was given is in the AI-run
// ledger (src/audit/ai-runs.js), with the sources each call carried.
class AccessLog {
  constructor(db, { now = () => Date.now(), keepDays = 365 } = {}) { this.db = db; this.now = now; this.keepMs = keepDays * 86_400_000; }

  add({ sourceId = null, op, detail = '' }) {
    try { this.db.prepare('INSERT INTO access_log (at, source_id, op, detail) VALUES (?, ?, ?, ?)').run(this.now(), sourceId, String(op).slice(0, 60), String(detail).slice(0, 300)); } catch { /* the log never breaks what it records */ }
  }

  // Newest first. q: words that must appear in the operation, the detail or the source's name (case-insensitive); before: an entry id,
  // to get the entries older than it (the "Load more" of the page).
  list({ sourceId, limit = 100, q = '', before = null } = {}) {
    const where = [], args = [];
    if (sourceId) { where.push('l.source_id = ?'); args.push(sourceId); }
    if (before) { where.push('l.id < ?'); args.push(Number(before)); }
    for (const w of String(q || '').toLowerCase().split(/\s+/).filter(Boolean).slice(0, 6)) {
      const like = `%${w.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
      where.push("(LOWER(l.op) LIKE ? ESCAPE '\\' OR LOWER(l.detail) LIKE ? ESCAPE '\\' OR LOWER(COALESCE(s.name, '')) LIKE ? ESCAPE '\\')");
      args.push(like, like, like);
    }
    const join = where.some((w) => w.includes('s.name')) ? 'LEFT JOIN sources s ON s.id = l.source_id' : '';   // the sources table is only needed to search by name
    const rows = this.db.prepare(`SELECT l.* FROM access_log l ${join} ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY l.id DESC LIMIT ?`).all(...args, limit);
    return rows.map((r) => ({ id: r.id, at: r.at, sourceId: r.source_id, op: r.op, detail: r.detail }));
  }

  // Forget the entries of a source that was removed (its name is gone; what was done stays countable in the ledger of AI calls).
  forgetSource(sourceId) { return this.db.prepare('DELETE FROM access_log WHERE source_id = ?').run(sourceId).changes; }

  prune() { return this.db.prepare('DELETE FROM access_log WHERE at < ?').run(this.now() - this.keepMs).changes; }
}

module.exports = { AccessLog };
