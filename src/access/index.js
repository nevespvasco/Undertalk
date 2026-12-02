'use strict';
// Access: the ONE module that answers "may this ...?" for everything the app holds (docs/access.md, docs/adr/0028-access-module.md).
// grants.js is the rule over one source row (`can(source, op)`); this module knows how a meeting, an item or an action finds its source,
// which AI server is in use, and what a paused source means, so no caller re-types any of it. Everything that reads, searches, shows to an
// AI server, serves over MCP, exports or acts asks here, and a module that needs it takes `access` as a required constructor argument:
// a missing one is a crash at start-up, never a silent "yes".
const { can } = require('./grants');

class Access {
  // items:      the ItemStore (sources, items, which source a meeting belongs to)
  // notes:      the NoteStore, only to know that a meeting exists
  // llmConfig:  () => the AI server in use ({ baseUrl, ... }); read on every question, so a change takes effect at once
  // providerOf: (kind) => the service an action kind belongs to, when its handler names one
  // now:        () => ms, for a clock a test can move
  constructor({ items, notes = null, llmConfig = () => null, providerOf = () => null, now = () => Date.now() }) {
    if (!items) throw new Error('Access needs the item store');
    Object.assign(this, { items, notes, llmConfig, providerOf, now });
  }

  // may(op, kind, id, { item, llmConfig, confirmed }) -> boolean
  //   op:   an op of can() (grants.js): 'ai.remote', 'mcp', 'export', 'read.meta', 'read.body', 'search.live'
  //   kind: 'note' (a meeting: asks the source it came from), 'item', or 'source' (asks that source itself)
  //   id:   the id; for 'item' and 'source' a row already in hand may be given instead, to save asking for it again
  //   toRemote: judge 'ai.remote' as if the server were NOT on this computer (what may go to any AI or MCP client, whichever is in use)
  // Anything unknown, or that does not exist, is not allowed.
  may(op, kind, id, { item = null, llmConfig = null, confirmed = false, toRemote = false } = {}) {
    const opts = { llmConfig: toRemote ? null : llmConfig || (op === 'ai.remote' ? this.llmConfig() : null), confirmed, now: this.now() };
    if (kind === 'source') return can(typeof id === 'object' && id ? id : this.items.source(id), op, { ...opts, item });
    if (kind === 'note') {
      const source = this.items.sourceOfNote(id);
      if (source) return can(source, op, { ...opts, item });
      // A meeting not yet filed under a source is the recorder's own. What is shown to an AI server must exist; MCP and export have
      // always let any such id through (docs/adr/0028-access-module.md: one rule for this is a separate, deliberate change).
      return op === 'ai.remote' ? !!this.notes?.get(id) : true;
    }
    if (kind === 'item') {
      const it = typeof id === 'object' && id ? id : this.items.item(id);
      return !!it && can(this.items.source(it.sourceId), op, { ...opts, item: it });
    }
    return false;
  }

  // Whether a source is one the app may show or use at all right now: it exists, is switched on, may be read and has not expired.
  // A source row already in hand may be given instead of its id; `now` is for a caller that keeps its own clock.
  visible(source, now = this.now()) {
    const s = typeof source === 'object' && source ? source : this.items.source(source);
    return !!s && s.enabled && can(s, 'read.meta', { now });
  }

  // May an action of this kind be proposed / run? With a source named, that source's grant says. With none, a service nobody connected as a
  // source (a webhook, a token set up in Integrations, approved each time) is allowed, and otherwise it is when any source of that service
  // allows it. Either way each action still waits for the person's approval in the Inbox.
  mayAct(kind, args = {}) {
    const provider = this.providerOf(kind) || String(kind).split('.')[0];
    if (!provider) return true;
    if (args?.sourceId) { const s = this.items.source(args.sourceId); return !!s && can(s, `action.${kind}`, { now: this.now() }); }
    const own = this.items.sources().filter((s) => s.kind === provider);
    return !own.length || own.some((s) => can(s, `action.${kind}`, { now: this.now() }));
  }
}

module.exports = { Access };
