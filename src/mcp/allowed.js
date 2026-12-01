'use strict';
// What MCP may serve, by each source's grant (src/access/grants.js, op 'mcp': switched on for that source, and not kept local).
// A meeting follows the source it came from; one not yet filed under a source is the recorder's. Shared by the read-only server
// (src/mcp/server.js) and by the app when it checks what a proposal from an MCP client points at (src/brain/mcp-proposals.js).
const { can } = require('../access/grants');

function allowedFor(items) {
  const sources = new Map();
  const src = (id) => { if (!sources.has(id)) sources.set(id, items.source(id)); return sources.get(id); };
  return (kind, id) => {
    if (kind === 'note') { const s = items.sourceOfNote(id); return s ? can(s, 'mcp') : true; }
    if (kind !== 'item') return false;
    const it = items.item(id);
    return !!it && can(src(it.sourceId), 'mcp', { item: it });
  };
}

module.exports = { allowedFor };
