'use strict';
// Proposals from MCP clients (docs/adr/0017-mcp-proposals.md). The MCP server leaves request files (src/mcp/queue.js); this picks them up
// while the app runs and checks each one AGAIN, as if it came from nobody: is the client switched on, is it within its rate, does what it
// points at pass the MCP grants. What passes becomes an ordinary proposal in the Inbox (Actions.propose, so the handler's build() validates
// the arguments exactly as for one made in the app), marked origin "mcp:<client>". Nothing here runs anything: that needs the user's approval.
const path = require('node:path');
const { drain, MAX_AGE_MS } = require('../mcp/queue');
const { ACTION_KINDS } = require('../mcp/propose');

const HOUR = 3_600_000;
const PER_HOUR = 20;      // proposals one client may make in an hour; the rest are dropped
const MAX_PENDING = 30;   // proposals of one client waiting at once
const fold = (s) => String(s).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();
const clean = (s) => String(s || '').replace(/[\u0000-\u001f\u007f<>]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 40);

class McpProposals {
  constructor({ dir, settings, actions, projects, assertions, notes, items, access, accessLog = null, now = () => Date.now() }) {
    if (!access) throw new Error('McpProposals needs access (src/access)');
    Object.assign(this, { dir, settings, actions, projects, assertions, notes, items, access, accessLog, now });
    this.timer = null;
  }

  static dirIn(dataDir) { return path.join(dataDir, 'mcp-proposals'); }
  origin(client) { return `mcp:${clean(client)}`; }
  clients() { return (this.settings.get('mcpProposers') || []).map(String); }
  enabled(client) { return this.clients().some((n) => fold(n) === fold(client)); }

  start(every = 3000) { this.ingest(); this.timer = setInterval(() => { try { this.ingest(); } catch { /* the next pass tries again */ } }, every); this.timer.unref?.(); }
  stop() { clearInterval(this.timer); }

  // -> { made, dropped }; the reasons of the dropped are in the access log (never the text of what was proposed)
  ingest() {
    const out = { made: 0, dropped: 0 };
    const why = new Map();
    const drop = (client, reason) => { out.dropped++; const k = `${clean(client) || 'unknown'}: ${reason}`; why.set(k, (why.get(k) || 0) + 1); };
    for (const { entry, bad } of drain(this.dir)) {
      if (bad) { drop('', 'unreadable request'); continue; }
      const client = clean(entry.client);
      if (!client || !this.enabled(client)) { drop(client, 'client not switched on'); continue; }
      if (!(entry.at > this.now() - MAX_AGE_MS)) { drop(client, 'too old'); continue; }
      const origin = this.origin(client);
      const recent = this.actions.db.prepare('SELECT COUNT(*) AS n FROM actions WHERE origin = ? AND created_at > ?').get(origin, this.now() - HOUR).n;
      const pending = this.actions.db.prepare("SELECT COUNT(*) AS n FROM actions WHERE origin = ? AND state = 'pending'").get(origin).n;
      if (recent >= PER_HOUR || pending >= MAX_PENDING) { drop(client, 'too many proposals'); continue; }
      try { this.make(entry, origin); out.made++; } catch (e) { drop(client, `refused: ${String(e.message).slice(0, 80)}`); }
    }
    for (const [k, n] of why) this.accessLog?.add({ op: 'mcp.dropped', detail: `${n} proposal${n === 1 ? '' : 's'} dropped, ${k}` });
    if (out.made) this.accessLog?.add({ op: 'mcp.proposed', detail: `${out.made} proposal${out.made === 1 ? '' : 's'} waiting in the Inbox` });
    return out;
  }

  make(entry, origin) {
    const input = entry.input && typeof entry.input === 'object' ? entry.input : {};
    const ok = (kind, id) => this.access.may('mcp', kind, id);
    if (entry.tool === 'propose_task') {
      let basedOn = null, provenance = [];
      if (input.source) {
        const id = String(input.source);
        const it = this.items.item(id);
        const kind = it ? 'item' : this.notes.get(id) ? 'note' : null;
        if (!kind || !ok(kind, id)) throw new Error('the source is not shared over MCP');
        basedOn = { id, title: it ? it.title : this.notes.get(id).title };
        provenance = [it ? it.sourceId : this.items.sourceOfNote(id)?.id].filter(Boolean);
      }
      let project = '';
      if (input.project) { const p = this.projects.get(String(input.project)) || this.projects.rows().find((x) => fold(x.name) === fold(input.project)); if (!p) throw new Error('unknown project'); project = p.name; }
      const dueAt = input.due ? new Date(`${String(input.due).slice(0, 10)}T09:00:00`).getTime() : null;
      return this.actions.propose('task.add', { text: input.text, dueAt: Number.isFinite(dueAt) ? dueAt : null, project, basedOn }, { origin, provenance });
    }
    if (entry.tool === 'propose_reminder') return this.actions.propose('reminder.add', { text: input.text, dueAt: Number(input.at) }, { origin });
    if (entry.tool === 'propose_action') {
      if (!ACTION_KINDS.includes(input.kind)) throw new Error('that kind of action cannot be proposed over MCP');
      const assertion = this.assertions.get(String(input.assertionId || ''));
      if (!assertion || assertion.state !== 'accepted') throw new Error('only a promise you accepted');
      if (assertion.noteId && !ok('note', assertion.noteId)) throw new Error('the promise is not shared over MCP');
      return this.actions.propose(input.kind, { assertion, note: assertion.noteId ? this.notes.get(assertion.noteId) : null, webhookId: input.webhookId }, { origin, assertionId: assertion.id });
    }
    throw new Error('unknown request');
  }
}

module.exports = { McpProposals, PER_HOUR, MAX_PENDING };
