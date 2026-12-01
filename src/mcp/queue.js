'use strict';
// The hand-over between the MCP server and the app (docs/adr/0007-mcp-proposals.md). The MCP server opens the database read-only and
// never writes to it; a proposal from a client is one small JSON file in <data folder>/mcp-proposals/, which the running app picks up,
// checks again and turns into a proposal in the Inbox (src/brain/mcp-proposals.js). A file is only a request: nothing runs because it exists.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const MAX_WAITING = 50;          // files waiting for the app; more are refused (the app may be closed)
const MAX_BYTES = 16 * 1024;
const MAX_AGE_MS = 7 * 86_400_000;   // as long as a proposal may wait in the Inbox

function enqueue(dir, entry) {
  const body = JSON.stringify({ v: 1, ...entry });
  if (Buffer.byteLength(body) > MAX_BYTES) throw new Error('That proposal is too large.');
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (fs.readdirSync(dir).filter((f) => f.endsWith('.json')).length >= MAX_WAITING) throw new Error('Too many proposals are waiting for the user to open Undertalk. Try again later.');
  const name = `${Date.now()}-${crypto.randomBytes(4).toString('hex')}`;
  fs.writeFileSync(path.join(dir, `${name}.tmp`), body, { mode: 0o600 });
  fs.renameSync(path.join(dir, `${name}.tmp`), path.join(dir, `${name}.json`));   // appears whole or not at all
  return name;
}

// Every waiting file, oldest first, each removed as it is read (a file is never read twice). { entry } or { bad: true }.
function drain(dir) {
  let names;
  try { names = fs.readdirSync(dir).filter((f) => f.endsWith('.json')).sort(); } catch { return []; }
  const out = [];
  for (const f of names) {
    const file = path.join(dir, f);
    let raw = null;
    try { if (fs.statSync(file).size <= MAX_BYTES) raw = fs.readFileSync(file, 'utf8'); } catch { /* gone already */ }
    try { fs.unlinkSync(file); } catch { /* idem */ }
    let entry = null;
    try { entry = JSON.parse(raw); } catch { /* not ours */ }
    out.push(entry && entry.v === 1 && typeof entry === 'object' ? { entry } : { bad: true });
  }
  return out;
}

module.exports = { enqueue, drain, MAX_WAITING, MAX_AGE_MS };
