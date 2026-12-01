'use strict';
// Projects: a name and the words that belong to it. Everything that mentions those words, or sits in the project's space, belongs to it:
// meetings, notes from folders, and the decisions and promises taken from those meetings. It is worked out when the project is looked at,
// so nothing has to be filed by hand. A project that has open promises and has been quiet for 3 weeks is offered in the Inbox.
const crypto = require('node:crypto');

const DAY = 86_400_000;
const IDLE_DAYS = 21;
const newId = () => `pr_${crypto.randomBytes(6).toString('hex')}`;
const err = (message, status = 400) => Object.assign(new Error(message), { status });
const clean = (list) => [...new Set((Array.isArray(list) ? list : String(list || '').split(/[,\n]+/)).map((k) => String(k).trim()).filter(Boolean))].slice(0, 20);
const parse = (s) => { try { return JSON.parse(s); } catch { return []; } };
const REPO = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
// which source kind may be bound, and as what
const BINDABLE = { slack: 'slack', github: 'repo', folder: 'folder', notion: 'notion', obsidian: 'folder', linear: 'linear' };
const like = (s) => String(s).replace(/[\\%_]/g, '\\$&');
const bindingRow = (r) => ({ id: r.id, projectId: r.project_id, sourceId: r.source_id, sourceName: r.source_name || '', sourceKind: r.source_kind || '', kind: r.kind, selector: r.selector, createdAt: r.created_at });
const row = (r) => r && ({ id: r.id, name: r.name, keywords: parse(r.keywords), spaceId: r.space_id, archived: !!r.archived, createdAt: r.created_at });

class Projects {
  constructor({ db, notes, items, assertions, now = () => Date.now() }) { Object.assign(this, { db, notes, items, assertions, now }); }

  create({ name, keywords, spaceId = null }) {
    const n = String(name || '').trim().slice(0, 80);
    if (!n) throw err('A project needs a name.');
    const kw = clean(keywords && clean(keywords).length ? keywords : [n]);
    const id = newId(), t = this.now();
    this.db.prepare('INSERT INTO projects (id, name, keywords, space_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(id, n, JSON.stringify(kw), spaceId || null, t, t);
    return this.get(id);
  }

  update(id, { name, keywords, spaceId, archived }) {
    const p = this.get(id);
    if (!p) throw err('not found', 404);
    const sets = [], vals = [];
    if (name !== undefined) { const n = String(name).trim().slice(0, 80); if (!n) throw err('A project needs a name.'); sets.push('name = ?'); vals.push(n); }
    if (keywords !== undefined) { const kw = clean(keywords); if (!kw.length) throw err('Give at least one word that belongs to it.'); sets.push('keywords = ?'); vals.push(JSON.stringify(kw)); }
    if (spaceId !== undefined) { sets.push('space_id = ?'); vals.push(spaceId || null); }
    if (archived !== undefined) { sets.push('archived = ?'); vals.push(archived ? 1 : 0); }
    if (sets.length) this.db.prepare(`UPDATE projects SET ${sets.join(', ')}, updated_at = ? WHERE id = ?`).run(...vals, this.now(), id);
    return this.get(id);
  }

  // ---- bindings: pointers to where the project's work lives. They read nothing and never change any source's grant (ADR 0004). ----
  bindings(projectId) {
    return this.db.prepare(`SELECT b.*, s.name AS source_name, s.kind AS source_kind FROM project_bindings b JOIN sources s ON s.id = b.source_id
      WHERE b.project_id = ? ORDER BY b.created_at, b.id`).all(projectId).map(bindingRow);
  }

  bind(projectId, { sourceId, selector }) {
    if (!this.get(projectId)) throw err('not found', 404);
    const src = this.db.prepare('SELECT id, kind FROM sources WHERE id = ?').get(sourceId);
    if (!src) throw err('That source is not connected.', 404);
    const kind = BINDABLE[src.kind];
    if (!kind) throw err(`A ${src.kind} source cannot be bound to a project.`);
    let sel = String(selector ?? '').trim();
    if (kind === 'slack') { sel = sel.replace(/^#/, ''); if (!sel) throw err('Choose a channel.'); }
    else if (kind === 'repo') { if (!REPO.test(sel)) throw err('A repository is written owner/name.'); }
    else if (kind === 'folder') {
      sel = sel.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
      if (sel.split('/').some((p) => p === '..' || p === '.')) throw err('A folder has to be inside the source.');
    } else if (!sel) throw err(kind === 'notion' ? 'Give the Notion page id.' : 'Give the Linear team key, like ENG.');
    sel = sel.slice(0, 300);
    const id = `pb_${crypto.randomBytes(6).toString('hex')}`;
    try { this.db.prepare('INSERT INTO project_bindings (id, project_id, source_id, kind, selector, created_at) VALUES (?, ?, ?, ?, ?, ?)').run(id, projectId, sourceId, kind, sel, this.now()); }
    catch (e) { if (/UNIQUE/.test(e.message)) throw err('That is already bound to this project.', 409); throw e; }
    return this.bindings(projectId).find((b) => b.id === id);
  }

  unbind(projectId, bindingId) { return this.db.prepare('DELETE FROM project_bindings WHERE id = ? AND project_id = ?').run(bindingId, projectId).changes > 0; }

  // What the pointers point at, from items and meetings that are ALREADY stored (so only what the source's grant let in). Nothing is read or fetched.
  bound(bindings) {
    const docs = new Map(), meetingIds = new Set();
    for (const b of bindings) {
      let cond, arg;
      if (b.kind === 'slack') { cond = "(json_extract(i.meta, '$.channelId') = ? OR json_extract(i.meta, '$.channel') = ?)"; arg = b.selector; }
      else if (b.kind === 'repo') { cond = "i.external_id LIKE ? ESCAPE '\\'"; arg = `${like(b.selector)}#%`; }
      else if (b.kind === 'folder') { cond = "COALESCE(json_extract(i.meta, '$.ref'), i.external_id) LIKE ? ESCAPE '\\'"; arg = b.selector ? `${like(b.selector)}/%` : '%'; }
      else if (b.kind === 'notion') { cond = "json_extract(i.meta, '$.ref') = ?"; arg = b.selector; }
      else { cond = "json_extract(i.meta, '$.ref') LIKE ? ESCAPE '\\'"; arg = `${like(b.selector)}-%`; }
      const rows = this.db.prepare(`SELECT i.id, i.kind, i.note_id FROM items i WHERE i.source_id = ? AND i.deleted_at IS NULL AND ${cond} ORDER BY i.occurred_at DESC LIMIT 200`).all(b.sourceId, arg, ...(b.kind === 'slack' ? [arg] : []));
      for (const r of rows) { if (r.kind === 'meeting') { if (r.note_id) meetingIds.add(r.note_id); } else docs.set(r.id, true); }
    }
    return { docIds: [...docs.keys()], meetingIds: [...meetingIds] };
  }

  // ---- the project note (docs/adr/0008-writes-outside-the-app.md): where Undertalk may keep ONE marked block up to date, if you approve each
  // update. No row = off. Choosing a place changes nothing anywhere; the source's grant and each approval decide what is ever written. ----
  note(projectId) {
    const r = this.db.prepare('SELECT * FROM project_notes WHERE project_id = ?').get(projectId);
    return r ? { projectId: r.project_id, target: r.target, sourceId: r.source_id, path: r.path, blockId: r.block_id, lastSig: r.last_sig, lastLines: parse(r.last_lines || 'null') || null, updatedAt: r.updated_at } : null;
  }

  setNote(projectId, { target, sourceId, path: where } = {}) {
    if (!this.get(projectId)) throw err('not found', 404);
    const src = this.db.prepare('SELECT id, kind FROM sources WHERE id = ?').get(sourceId);
    if (!src) throw err('That source is not connected.', 404);
    let p = String(where ?? '').trim();
    if (target === 'obsidian') {
      if (!['obsidian', 'folder'].includes(src.kind)) throw err('Choose an Obsidian vault or a folder of notes.');
      p = p.replace(/\\/g, '/');
      if (p.startsWith('/')) throw err('The note has to be inside the vault.');
      if (!p || /^[a-zA-Z]:/.test(p) || p.includes('\0') || p.split('/').some((x) => x === '..' || x === '.' || x === '')) throw err('The note has to be inside the vault.');
      if (!/\.md$/i.test(p)) throw err('The note has to be a Markdown (.md) file.');
    } else if (target === 'notion') {
      if (src.kind !== 'notion') throw err('Choose your Notion connection.');
      const id = /([0-9a-f]{8}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{12})/i.exec(p)?.[1];
      p = id ? id.replace(/-/g, '') : (/^[\w-]{4,80}$/.test(p) ? p : '');
      if (!p) throw err('Give the Notion page (its link or id).');
    } else throw err('target must be obsidian or notion');
    const t = this.now();
    this.db.prepare(`INSERT INTO project_notes (project_id, target, source_id, path, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT (project_id) DO UPDATE SET target = excluded.target, source_id = excluded.source_id, path = excluded.path, block_id = NULL, last_sig = NULL, last_lines = NULL, updated_at = excluded.updated_at`).run(projectId, target, sourceId, p.slice(0, 400), t, t);
    return this.note(projectId);
  }

  setNoteState(projectId, { blockId = null, lastSig = null, lastLines = null } = {}) { this.db.prepare('UPDATE project_notes SET block_id = ?, last_sig = ?, last_lines = ?, updated_at = ? WHERE project_id = ?').run(blockId, lastSig, lastLines ? JSON.stringify(lastLines) : null, this.now(), projectId); }
  clearNote(projectId) { return this.db.prepare('DELETE FROM project_notes WHERE project_id = ?').run(projectId).changes > 0; }

  remove(id) { return this.db.prepare('DELETE FROM projects WHERE id = ?').run(id).changes > 0; }
  get(id) { return row(this.db.prepare('SELECT * FROM projects WHERE id = ?').get(id)); }
  rows(archived = false) { return this.db.prepare('SELECT * FROM projects WHERE archived = ? ORDER BY name COLLATE NOCASE').all(archived ? 1 : 0).map(row); }

  // What belongs to a project right now. shared: one object passed for several projects, so the accepted decisions and promises are
  // read once for all of them (the Inbox checks every project on each load), not twice per project.
  members(p, shared = {}) {
    const q = p.keywords.join(' ');
    const meetings = new Map();
    for (const h of this.notes.search(q, 100, { any: true })) meetings.set(h.note.id, h.note);
    if (p.spaceId) for (const n of this.notes.list({ folderId: p.spaceId, limit: 200 })) meetings.set(n.id, n);
    const bindings = this.bindings(p.id);
    const { docIds, meetingIds } = bindings.length ? this.bound(bindings) : { docIds: [], meetingIds: [] };
    const via = new Map();
    for (const n of meetings.values()) via.set(n.id, 'words');
    for (const nid of meetingIds) { const n = meetings.get(nid) || this.notes.get(nid); if (n) { meetings.set(n.id, n); via.set(n.id, 'binding'); } }
    const list = [...meetings.values()].map((n) => ({ ...n, matchedBy: via.get(n.id) })).sort((a, b) => (b.startedAt || b.createdAt) - (a.startedAt || a.createdAt));
    const seen = new Map();
    for (const k of p.keywords) for (const it of this.items.list({ q: k, limit: 30 })) seen.set(it.id, it);
    const byWords = [...seen.values()].sort((a, b) => b.occurredAt - a.occurredAt).slice(0, 30);
    const boundDocs = docIds.map((id) => this.items.item(id)).filter(Boolean).map((it) => ({ ...it, text: undefined, preview: (it.text || '').slice(0, 280) }));
    const boundSet = new Set(boundDocs.map((d) => d.id));
    const docs = [...boundDocs.map((d) => ({ ...d, matchedBy: 'binding' })), ...byWords.filter((d) => !boundSet.has(d.id)).map((d) => ({ ...d, matchedBy: 'words' }))].sort((a, b) => b.occurredAt - a.occurredAt);
    const ids = new Set(list.map((n) => n.id));
    const fromHere = (a) => ids.has(a.noteId);
    shared.decisions ??= this.assertions.list({ state: ['accepted', 'superseded'], kind: 'decision', limit: 300 });
    shared.promises ??= this.assertions.list({ state: 'accepted', kind: 'commitment', limit: 300 });
    const decisions = shared.decisions.filter(fromHere);
    const promises = shared.promises.filter(fromHere);
    const lastAt = Math.max(0, ...list.map((n) => n.startedAt || n.createdAt), ...docs.map((d) => d.occurredAt));
    return { meetings: list, docs, decisions, promises, lastAt, bindings };
  }

  // the meetings that belong to a project, for filtering what came from a meeting (null when there is no such project)
  noteIds(id) {
    const p = this.get(id);
    return p ? new Set(this.members(p).meetings.map((n) => n.id)) : null;
  }

  page(id) {
    const p = this.get(id);
    if (!p) throw err('not found', 404);
    return { ...p, ...this.members(p), idleDays: null };
  }

  summary() {
    const shared = {};
    return this.rows().map((p) => { const m = this.members(p, shared); return { ...p, meetings: m.meetings.length, docs: m.docs.length, openPromises: m.promises.length, lastAt: m.lastAt }; });
  }

  // projects with open promises and no activity for 3 weeks
  idle(dismissed = () => false) {
    const out = [], shared = {};
    for (const p of this.rows()) {
      const m = this.members(p, shared);
      if (!m.promises.length || !m.lastAt) continue;
      const days = Math.floor((this.now() - m.lastAt) / DAY);
      if (days < IDLE_DAYS || dismissed(p, m.lastAt)) continue;
      out.push({ id: p.id, name: p.name, days, open: m.promises.length, lastAt: m.lastAt });
    }
    return out;
  }
}

module.exports = { Projects, IDLE_DAYS };
