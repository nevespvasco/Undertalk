'use strict';
// Projects proposed from structure that already exists: top-level folders of a vault, notes typed or tagged "project", the open rows
// of a Notion database used for projects, and repositories with recent activity. Only what is ALREADY STORED is looked at, so what a
// source's grant did not let in cannot produce a suggestion (docs/access.md). Nothing here reads a service or writes a project by itself:
// a suggestion waits in the Inbox, calm (no notification), until it is accepted, edited or dismissed. A dismissal is remembered for good.
// Two origins with the same name (folder "Atlas" and repository acme/atlas) are one suggestion that carries both bindings.
const DAY = 86_400_000;
const MAX_SHOWN = 5;
const MIN_FOLDER_NOTES = 3;
const MIN_REPO_ITEMS = 3;
const REPO_DAYS = 90;
const SKIP_FOLDERS = new Set(['attachments', 'assets', 'templates', 'template', 'archive', 'archives', 'daily', 'journal', 'inbox', 'images', 'files', 'trash', 'meetings']);

const keyOf = (name) => String(name || '').toLowerCase().normalize('NFKD').replace(/[^\p{L}\p{N}]+/gu, '');
const dismissKey = (key) => `dismiss:project-suggestion:${key}`;
const err = (message, status = 400) => Object.assign(new Error(message), { status });
const parse = (s) => { try { return JSON.parse(s) || {}; } catch { return {}; } };

class ProjectSuggestions {
  constructor({ db, items, projects, notes, access, now = () => Date.now() }) {
    if (!access) throw new Error('ProjectSuggestions needs access (src/access)');
    Object.assign(this, { db, items, projects, notes, access, now });
  }

  // sources that may be looked at right now (enabled, not "none", not expired)
  usable() {
    const t = this.now();
    return this.items.sources().filter((s) => this.access.visible(s, t));
  }

  // every origin found, before merging: { key, name, origin: { kind, label, sourceId }, binding?, keywords? }
  origins() {
    const out = [];
    const t = this.now();
    for (const s of this.usable()) {
      const rows = this.db.prepare("SELECT external_id, kind, title, meta, occurred_at FROM items WHERE source_id = ? AND deleted_at IS NULL AND origin = 'sync'").all(s.id);
      if (s.kind === 'folder' || s.kind === 'obsidian') {
        const dirs = new Map();
        for (const r of rows) {
          const i = r.external_id.indexOf('/');
          const m = parse(r.meta);
          if (i > 0) { const d = r.external_id.slice(0, i); if (!d.startsWith('.')) dirs.set(d, (dirs.get(d) || 0) + 1); }
          const tags = (m.tags || []).map((x) => String(x).toLowerCase());
          if (String(m.fmType || '').toLowerCase() === 'project' || tags.includes('project')) {
            out.push({ key: keyOf(r.title.replace(/\.(md|markdown)$/i, '')), name: r.title.replace(/\.(md|markdown)$/i, ''), origin: { kind: 'note', label: r.external_id, sourceId: s.id } });
          }
        }
        for (const [d, n] of dirs) {
          if (n >= MIN_FOLDER_NOTES && !SKIP_FOLDERS.has(d.toLowerCase())) out.push({ key: keyOf(d), name: d, origin: { kind: 'folder', label: `${s.name}/${d}`, sourceId: s.id }, binding: { kind: 'folder', sourceId: s.id, selector: d } });
        }
      } else if (s.kind === 'notion-db') {
        for (const r of rows) {
          const m = parse(r.meta);
          if (m.role === 'projects' && m.open !== false) out.push({ key: keyOf(r.title), name: r.title, origin: { kind: 'notion', label: `${s.name}: ${r.title}`, sourceId: s.id } });
        }
      } else if (s.kind === 'github') {
        const repos = new Map();
        for (const r of rows) {
          const repo = parse(r.meta).repo || r.external_id.split('#')[0];
          if (r.occurred_at >= t - REPO_DAYS * DAY && /^[^/]+\/[^/]+$/.test(repo)) repos.set(repo, (repos.get(repo) || 0) + 1);
        }
        for (const [repo, n] of repos) if (n >= MIN_REPO_ITEMS) out.push({ key: keyOf(repo.split('/')[1]), name: repo.split('/')[1], origin: { kind: 'repo', label: repo, sourceId: s.id }, binding: { kind: 'repo', sourceId: s.id, selector: repo } });
      }
    }
    return out.filter((o) => o.key);
  }

  // all suggestions (not capped), merged by name, minus existing projects and dismissed ones
  all() {
    const have = new Set(this.projects.rows(true).concat(this.projects.rows(false)).map((p) => keyOf(p.name)));
    const merged = new Map();
    for (const o of this.origins()) {
      if (have.has(o.key) || this.db.prepare('SELECT 1 FROM index_meta WHERE key = ?').get(dismissKey(o.key))) continue;
      const m = merged.get(o.key) || { id: o.key, name: o.name, keywords: [o.name], origins: [], bindings: [] };
      m.origins.push(o.origin);
      if (o.binding && !m.bindings.some((b) => b.sourceId === o.binding.sourceId && b.selector === o.binding.selector)) m.bindings.push(o.binding);
      if (m.name === m.name.toLowerCase() && o.name !== o.name.toLowerCase()) m.name = o.name, m.keywords = [o.name];   // a nicer spelling wins
      merged.set(o.key, m);
    }
    return [...merged.values()].map((m) => {
      const gathered = m.bindings.length ? this.projects.bound(m.bindings) : { docIds: [], meetingIds: [] };
      const byWords = this.notes.search(m.keywords.join(' '), 50, { any: true }).map((h) => h.note.id);
      const meetings = new Set([...gathered.meetingIds, ...byWords]).size;
      return { ...m, meetings, notes: gathered.docIds.length };
    });
  }

  // at most a handful at a time: the ones that would gather the most
  list() {
    return this.all().sort((a, b) => (b.meetings + b.notes) - (a.meetings + a.notes) || a.name.localeCompare(b.name)).slice(0, MAX_SHOWN);
  }

  // The bindings come from what was found, never from the caller: only the name and the keywords can be edited.
  accept(key, { name, keywords } = {}) {
    const s = this.all().find((x) => x.id === key);
    if (!s) throw err('That suggestion is no longer there.', 404);
    const p = this.projects.create({ name: name || s.name, keywords: keywords && keywords.length ? keywords : s.keywords });
    for (const b of s.bindings) { try { this.projects.bind(p.id, b); } catch { /* a pointer that no longer fits is skipped */ } }
    this.dismiss(key);                                    // whatever name it was given, it is not offered again
    return this.projects.get(p.id);
  }

  dismiss(key) {
    if (!keyOf(key)) throw err('Which suggestion?');
    this.db.prepare('INSERT OR REPLACE INTO index_meta (key, value) VALUES (?, ?)').run(dismissKey(keyOf(key)), '1');
  }
}

module.exports = { ProjectSuggestions, keyOf };
