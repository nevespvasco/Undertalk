'use strict';
// "Every path asks Access" (docs/adr/0028-access-module.md) is only true while nobody quietly goes round it. The rule over one source
// row, src/access/grants.js, may be required only by the code that is handed a source row and acts on it (connectors, the live-search
// adapters, importers) and by the item store; everything else asks the Access module (src/access/index.js). A new file that needs the
// rule goes through Access, or is added here with the reason.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const SRC = path.join(__dirname, '..', 'src');
const MAY_REQUIRE_GRANTS = [
  /^access\//,
  /^connectors\//,            // a connector is handed its source row and reads only what that row grants
  /^search\/adapters\//,      // live search adapters, the same
  /^search\/live\.js$/,       // gates live search on the source rows it asks
  /^importers\/mbox\.js$/,    // reads the grant shape of the source row an import is given
  /^items\//,                 // the item store writes grants (grantColumns) and keeps the older policy shim
];

function walk(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out); else if (e.name.endsWith('.js')) out.push(p);
  }
  return out;
}

test('only code that holds a source row requires the grant rule; everything else asks Access', () => {
  const grants = path.join(SRC, 'access', 'grants.js');
  const offenders = [];
  for (const file of walk(SRC)) {
    const rel = path.relative(SRC, file).split(path.sep).join('/');
    const text = fs.readFileSync(file, 'utf8');
    for (const m of text.matchAll(/require\(\s*['"]([^'"]+)['"]\s*\)/g)) {
      if (!m[1].startsWith('.')) continue;
      const target = path.resolve(path.dirname(file), m[1]);
      if (target !== grants.replace(/\.js$/, '') && target !== grants) continue;
      if (!MAY_REQUIRE_GRANTS.some((re) => re.test(rel))) offenders.push(rel);
    }
  }
  assert.deepEqual(offenders, [], 'ask Access (src/access/index.js) instead of requiring src/access/grants.js');
});

test('the places allowed to require the grant rule still exist (so the list does not go stale)', () => {
  const rels = walk(SRC).map((f) => path.relative(SRC, f).split(path.sep).join('/'));
  for (const re of MAY_REQUIRE_GRANTS) assert.ok(rels.some((r) => re.test(r)), `nothing matches ${re}`);
});
