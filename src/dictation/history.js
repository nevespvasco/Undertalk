'use strict';
// Everything that was dictated, newest first (Dictations in the app). Editing a line teaches the corrections (fixes.js).
const { ftsQuery, likeEscape } = require('../core/notes');

const MAX_TEXT = 20000;
const PAGE = 50;
const invalid = (m) => Object.assign(new Error(m), { status: 400 });

const row = (r) => ({ id: r.id, text: r.text, rawText: r.raw_text, durationMs: r.duration_ms, app: r.app, pasted: !!r.pasted, pasteMethod: r.paste_method, createdAt: r.created_at, editedAt: r.edited_at || null });

class DictationHistory {
  constructor({ db, bus, fixes = null, now = Date.now }) { Object.assign(this, { db, bus, fixes, now }); }

  changed(data = {}) { this.bus?.publish('dictations.changed', data); }

  add({ text, rawText = text, durationMs = 0, app = '', pasted = false, pasteMethod = '' }) {
    text = String(text ?? '').slice(0, MAX_TEXT);
    if (!text.trim()) return null;
    const r = this.db.prepare('INSERT INTO dictations (created_at, text, raw_text, duration_ms, app, pasted, paste_method) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(this.now(), text, String(rawText ?? text).slice(0, MAX_TEXT), Math.max(0, Math.round(durationMs)), String(app || '').slice(0, 200), pasted ? 1 : 0, String(pasteMethod || '').slice(0, 40));
    const item = this.get(Number(r.lastInsertRowid));
    this.changed({ id: item.id });
    return item;
  }

  get(id) { const r = this.db.prepare('SELECT * FROM dictations WHERE id = ?').get(Number(id)); return r ? row(r) : null; }

  // q: words (accents and case do not matter; the last one may be a prefix). before: the id of the last row of the previous page.
  list({ q = '', before = null, limit = PAGE, any = false } = {}) {
    limit = Math.min(Math.max(Number(limit) || PAGE, 1), 200);
    const args = [], where = [];
    let from = 'dictations d';
    const fts = String(q).trim() ? ftsQuery(q, { any }) : null;
    if (String(q).trim() && !fts) where.push("d.text LIKE ? ESCAPE '\\'"), args.push(`%${likeEscape(String(q).trim())}%`);
    if (fts) { from = 'dictations d JOIN dictation_fts f ON f.rowid = d.id'; where.push('dictation_fts MATCH ?'); args.push(fts); }
    if (before != null && before !== '') { where.push('d.id < ?'); args.push(Number(before)); }
    const rows = this.db.prepare(`SELECT d.* FROM ${from} ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY d.id DESC LIMIT ?`).all(...args, limit + 1);
    const more = rows.length > limit;
    return { items: rows.slice(0, limit).map(row), more, total: this.count() };
  }

  count() { return this.db.prepare('SELECT COUNT(*) AS n FROM dictations').get().n; }

  // The person fixed the text: keep it, and learn from what changed.
  update(id, text) {
    const cur = this.get(id);
    if (!cur) return null;
    text = String(text ?? '').trim().slice(0, MAX_TEXT);
    if (!text) throw invalid('The text cannot be empty.');
    if (text !== cur.text) {
      this.db.prepare('UPDATE dictations SET text = ?, edited_at = ? WHERE id = ?').run(text, this.now(), cur.id);
      this.fixes?.learnFrom(cur.text, text);
    }
    this.changed({ id: cur.id });
    return this.get(cur.id);
  }

  remove(id) { const ok = this.db.prepare('DELETE FROM dictations WHERE id = ?').run(Number(id)).changes > 0; if (ok) this.changed(); return ok; }

  clear() { const n = this.db.prepare('DELETE FROM dictations').run().changes; this.changed(); return n; }

  // For the palette and Ask AI.
  search(q, limit = 10, { any = false } = {}) { return this.list({ q, limit, any }).items; }
  since(ms, limit = 200) { return this.db.prepare('SELECT * FROM dictations WHERE created_at >= ? ORDER BY id DESC LIMIT ?').all(ms, limit).map(row); }
}

module.exports = { DictationHistory, PAGE };
