'use strict';
// MCP tools that PROPOSE (docs/adr/0017-mcp-proposals.md). They are absent unless the user switched the connected client on (setting
// `mcpProposers`, by the name the client gave when it connected). A call checks the shape and what it points at against the MCP grants,
// then leaves a request file for the app (src/mcp/queue.js). It runs nothing and writes nothing to the database: the app turns the
// request into an Inbox proposal "proposed by <client>", which does something only when the user approves it.
const { enqueue } = require('./queue');

const ACTION_KINDS = ['linear.issue', 'webhook.post', 'obsidian.note'];   // the ones made from a promise the user accepted
const fold = (s) => String(s).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();
const err = (m) => Object.assign(new Error(m), { code: -32602 });

const PROPOSE_TOOLS = [
  { name: 'propose_task', description: 'Propose a task for the user. It is NOT added: it waits in the user\'s Inbox, marked as proposed by you, until they approve it.',
    inputSchema: { type: 'object', properties: { text: { type: 'string', maxLength: 400 }, due: { type: 'string', description: 'YYYY-MM-DD' }, project: { type: 'string', description: 'A project id or name' }, source: { type: 'string', description: 'The id (from a search result) of the note or meeting this is based on' } }, required: ['text'] } },
  { name: 'propose_reminder', description: 'Propose a reminder. It is NOT set: it waits in the user\'s Inbox until they approve it.',
    inputSchema: { type: 'object', properties: { text: { type: 'string', maxLength: 300 }, at: { type: 'string', description: 'A future date (YYYY-MM-DD, 09:00 that day) or date and time (ISO 8601)' } }, required: ['text', 'at'] } },
  { name: 'propose_action', description: `Propose an action made from a promise the user accepted (${ACTION_KINDS.join(', ')}). It is NOT run: the user sees its exact text in their Inbox and decides.`,
    inputSchema: { type: 'object', properties: { kind: { type: 'string', enum: ACTION_KINDS }, assertionId: { type: 'string', description: 'The promise; ids come from get_person, open_commitments or get_project' }, webhookId: { type: 'string' } }, required: ['kind', 'assertionId'] } },
];

class Proposer {
  constructor(reader) { this.reader = reader; this.client = ''; this.dir = null; }

  // clients the user switched on: the names in the setting, compared without case or accents
  enabled() {
    if (!this.client) return false;
    try {
      const v = JSON.parse(this.reader.db.prepare("SELECT value FROM settings WHERE key = 'mcpProposers'").get()?.value || '[]');
      return Array.isArray(v) && v.some((n) => fold(n) === fold(this.client));
    } catch { return false; }
  }

  tools() { return this.enabled() ? PROPOSE_TOOLS : []; }

  call(name, args = {}) {
    if (!this.enabled()) throw err(`Unknown tool: ${name}`);
    if (!this.dir) throw new Error('Proposals are not available here.');
    const text = (v, max, what) => { const s = String(v ?? '').trim(); if (!s) throw new Error(`${what} is required.`); return s.slice(0, max); };
    const ok = this.reader.allowed();
    const day = (v) => { const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(v)); const d = m && new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 9, 0, 0); if (!d || Number.isNaN(d.getTime())) throw new Error('A date is written YYYY-MM-DD.'); return d; };
    let input;
    if (name === 'propose_task') {
      input = { text: text(args.text, 400, 'text') };
      if (args.due) input.due = String(args.due).slice(0, 10), day(args.due);
      if (args.project) { if (!this.reader.work.project(args.project)) throw new Error('Not found: that project.'); input.project = String(args.project).slice(0, 80); }
      if (args.source) {
        const id = String(args.source).slice(0, 80);
        const kind = this.reader.items.item(id) ? 'item' : this.reader.notes.get(id) ? 'note' : null;
        if (!kind || !ok(kind, id)) throw new Error('Not found: that source.');
        input.source = id;
      }
    } else if (name === 'propose_reminder') {
      input = { text: text(args.text, 300, 'text') };
      const at = /^\d{4}-\d{2}-\d{2}$/.test(String(args.at)) ? day(args.at) : new Date(String(args.at));
      if (Number.isNaN(at.getTime()) || at.getTime() <= Date.now()) throw new Error('A reminder needs a time in the future.');
      input.at = at.getTime();
    } else {
      const kind = String(args.kind || '');
      if (!ACTION_KINDS.includes(kind)) throw new Error(`kind must be one of ${ACTION_KINDS.join(', ')}.`);
      const a = this.reader.db.prepare("SELECT id, note_id, state FROM assertions WHERE id = ?").get(String(args.assertionId || ''));
      if (!a || a.state !== 'accepted' || (a.note_id && !ok('note', a.note_id))) throw new Error('Not found: that promise.');
      input = { kind, assertionId: a.id };
      if (args.webhookId) input.webhookId = String(args.webhookId).slice(0, 80);
    }
    enqueue(this.dir, { client: this.client, tool: name, input, at: Date.now() });
    return { status: 'queued', message: 'Sent to the user as a proposal. It waits in their Undertalk Inbox, marked as proposed by you, and does nothing until they approve it (it expires after 7 days). Undertalk has to be open to receive it.' };
  }
}

module.exports = { Proposer, PROPOSE_TOOLS, ACTION_KINDS };
