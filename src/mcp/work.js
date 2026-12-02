'use strict';
// The user's work over MCP, READ-ONLY (specs/mcp-work-tools/spec.md): tasks, projects and the facts of today. The app's own modules
// (src/brain/tasks.js, projects.js, day.js) are put over the same read-only database the other tools use, and everything they return is
// checked again here against the source's MCP grant (`allowed()` of BrainReader, src/access/grants.js): a private source, a source with
// MCP off, a meeting from one, a suggestion nobody accepted and anything typed by hand with no grant of its own never leaves.
// Default is no: a day line, a task or a binding whose kind this file does not know is dropped.
const { Settings } = require('../core/settings');
const { Entities } = require('../graph/entities');
const kp = require('../knowledge/keyphrases');
const { Reminders } = require('../brain/reminders');
const { Assertions } = require('../brain/assertions');
const { Projects } = require('../brain/projects');
const { Tasks, promiseAdapter, obsidianAdapter, githubAdapter } = require('../brain/tasks');
const { Inbox } = require('../brain/inbox');
const { Days } = require('../brain/day');

const NEEDS_SCHEMA = 37;   // tasks (v36) and project bindings (v37)
const iso = (ms) => (ms ? new Date(ms).toISOString().slice(0, 10) : null);
const fold = (s) => String(s).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();
const clampLimit = (n, d) => Math.max(1, Math.min(100, Number.isInteger(n) ? n : d));

// The app's Entities.resolve() also writes (it records the name it was given as an identity), which a read-only connection refuses.
// Here a person is only looked up; nothing is made, merged or proposed.
class LookupEntities extends Entities {
  refresh() { return 0; }
  resolve({ name = '', email = '' } = {}) {
    const mail = String(email || '').trim().toLowerCase();
    const key = kp.fold(String(name || '').trim()).replace(/\s+/g, ' ');
    return (mail.includes('@') && this.byIdentity('email', mail)) || (key && this.byIdentity('name', key)) || null;
  }
}

class WorkReader {
  constructor(reader) { this.reader = reader; this.parts = null; }

  // Built on first use, over the reader's read-only connection. Nothing here writes: the classes only read on these paths.
  build() {
    if (this.parts) return this.parts;
    const { db, notes, items } = this.reader;
    const v = db.prepare('PRAGMA user_version').get().user_version;
    if (v < NEEDS_SCHEMA) throw new Error(`This Undertalk database is older than the task list (schema ${v}, needs ${NEEDS_SCHEMA}). Open Undertalk once to update it.`);
    const settings = new Settings(db, null);
    const entities = new LookupEntities({ db, settings });
    const reminders = new Reminders({ db });
    const assertions = new Assertions({ db, notes, entities, settings, reminders });
    const projects = new Projects({ db, notes, items, assertions });
    const tasks = new Tasks({ db, adapters: [
      promiseAdapter({ assertions, notes, shared: (id) => this.reader.allowed()('note', id) }),
      obsidianAdapter({ items, access: this.reader.access }),   // shareable only by both of its source's grants, as in the app
      githubAdapter({ items, access: this.reader.access }),
    ] });
    const inbox = new Inbox({ notes, assertions, entities, reminders, items, db, projects });
    const days = new Days({ notes, assertions, inbox, reminders, projects, items, settings, access: this.reader.access });
    this.parts = { assertions, projects, tasks, days };
    return this.parts;
  }

  project(idOrName) {
    const { projects } = this.build();
    const q = String(idOrName ?? '').trim();
    return projects.get(q) || projects.rows().find((p) => fold(p.name) === fold(q)) || null;
  }

  // What belongs to a project, by what MCP may serve: a meeting or note from a source that does not share is neither listed nor counted.
  members(p, shared = {}) {
    const { projects } = this.build();
    const ok = this.reader.allowed(), seen = new Map();
    const note = (id) => { if (!seen.has(id)) seen.set(id, ok('note', id)); return seen.get(id); };
    const m = projects.members(p, shared);
    const mayNote = (a) => !a.noteId || note(a.noteId);   // typed with no meeting behind it: the user's own, as for open_commitments
    return {
      meetings: m.meetings.filter((n) => note(n.id)),
      docs: m.docs.filter((d) => ok('item', d.id)),
      decisions: m.decisions.filter((a) => a.state === 'accepted' && mayNote(a)),
      promises: m.promises.filter((a) => a.state === 'accepted' && mayNote(a)),
      bindings: m.bindings.filter((b) => { const s = this.reader.items.source(b.sourceId); return !!s && this.reader.access.may('mcp', 'source', s); }),
    };
  }

  listTasks({ status = 'open', source, project, dueBefore, limit } = {}) {
    const { projects, tasks } = this.build();
    if (!['open', 'done', 'all'].includes(status)) throw new Error('status must be open, done or all.');
    let inProject;
    if (project) { const p = this.project(project); const ids = p ? projects.noteIds(p.id) : new Set(); inProject = (t) => !!t.noteId && ids.has(t.noteId); }
    let end = null;
    if (dueBefore) {
      end = new Date(`${String(dueBefore).slice(0, 10)}T23:59:59.999`).getTime();
      if (!Number.isFinite(end)) throw new Error('dueBefore must be a date like 2026-12-31.');
    }
    return tasks.list({ audience: 'mcp', status, source: source || undefined, inProject })
      .filter((t) => end == null || (t.dueAt != null && t.dueAt <= end))
      .slice(0, clampLimit(limit, 50))
      .map((t) => ({ id: t.key, title: t.title, source: t.source, status: t.status, due: iso(t.dueAt), meeting: t.meta?.meeting || undefined, uri: t.href || undefined }));
  }

  listProjects() {
    const { projects } = this.build();
    const shared = {};
    return projects.rows().map((p) => {
      const m = this.members(p, shared);
      const last = Math.max(0, ...m.meetings.map((n) => n.startedAt || n.createdAt), ...m.docs.map((d) => d.occurredAt));
      return { id: p.id, name: p.name, keywords: p.keywords, meetings: m.meetings.length, notes: m.docs.length, openPromises: m.promises.length, lastActivity: iso(last) };
    });
  }

  getProject({ id, name }) {
    const p = this.project(id ?? name);
    if (!p) throw new Error('Not found.');
    const m = this.members(p);
    const a = (x) => ({ text: x.text, owner: x.owner?.name || undefined, to: x.to?.name || undefined, due: iso(x.dueAt) || undefined, said: x.quote || undefined, meeting: x.noteId ? this.reader.notes.get(x.noteId)?.title : undefined, when: iso(x.occurredAt) });
    return {
      id: p.id, name: p.name, keywords: p.keywords,
      bindings: m.bindings.map((b) => ({ source: b.sourceName, kind: b.sourceKind, selector: b.selector })),
      meetings: m.meetings.slice(0, 20).map((n) => ({ id: n.id, title: n.title, when: iso(n.startedAt || n.createdAt), matchedBy: n.matchedBy })),
      notes: m.docs.slice(0, 20).map((d) => ({ id: d.id, title: d.title, when: iso(d.occurredAt), uri: d.uri || undefined, matchedBy: d.matchedBy })),
      decisions: m.decisions.slice(0, 20).map(a),
      promises: m.promises.slice(0, 30).map(a),
    };
  }

  // The facts of today, no narration. Calendar events are not here (they live in the app, not in the database); the count of suggestions
  // waiting is left out because it would say that something unaccepted exists.
  async myDay() {
    const { days } = this.build();
    const ok = this.reader.allowed();
    const day = await days.build({ events: [] });
    const may = (ref) => {
      if (!ref) return false;
      if (ref.kind === 'note' || ref.kind === 'item') return ok(ref.kind, ref.id);
      return ref.kind === 'promise';   // a promise typed with no meeting behind it is the user's own; reminders, events and counts have no grant: not shared
    };
    const sections = [];
    for (const s of day.sections) {
      const lines = s.lines.filter((l) => may(l.ref)).map((l) => {
        const { fact, brief, ref, segmentId, startMs, at, end, ...rest } = l;
        return { ...rest, ...(at ? { when: new Date(at).toISOString() } : {}) };
      });
      if (lines.length) sections.push({ id: s.id, lines });
    }
    return { date: iso(day.date), sections };
  }
}

module.exports = { WorkReader, NEEDS_SCHEMA };
