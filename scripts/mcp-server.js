#!/usr/bin/env node
'use strict';
// Undertalk as an MCP server (read-only). Add it to an MCP client, for example in Claude Desktop's config:
//   { "mcpServers": { "undertalk": { "command": "node", "args": ["/path/to/undertalk/scripts/mcp-server.js"] } } }
// or:  claude mcp add undertalk -- node /path/to/undertalk/scripts/mcp-server.js
// --data <folder> to point at another data folder. Without it: $UNDERTALK_DATA, else the desktop app's folder when it has
// a database, else the headless server's (mcpDataDir in src/core/data-files.js).
const path = require('node:path');
const { BrainReader, serve } = require('../src/mcp/server');
const { mcpDataDir, DB_FILE } = require('../src/core/data-files');

const arg = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i > 0 ? process.argv[i + 1] : d; };
const dataDir = arg('data', mcpDataDir());
try { serve(BrainReader.open(path.join(dataDir, DB_FILE))); } catch (e) { console.error(`undertalk mcp: ${e.message}`); process.exit(1); }
