'use strict';
// ui/settings-index.js (what Ctrl K searches among the settings) is built from the Settings page's own code: it must not
// fall behind it, and every title must be one the page really shows (and has a Portuguese translation).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { build, source, OUT } = require('../scripts/build-settings-index');

test('the settings index is up to date (run: node scripts/build-settings-index.js)', () => {
  assert.equal(fs.readFileSync(OUT, 'utf8'), source(build()));
});

test('the settings index covers every section, and each title is translated', async () => {
  const { SETTINGS_INDEX } = await import(path.join(__dirname, '..', 'ui', 'settings-index.js'));
  const { SETTINGS_SECTIONS } = await import(path.join(__dirname, '..', 'ui', 'nav.js'));
  const pt = fs.readFileSync(path.join(__dirname, '..', 'ui', 'i18n-pt.js'), 'utf8');
  for (const [id] of SETTINGS_SECTIONS) assert.ok(SETTINGS_INDEX.some((e) => e.sec === id), `section ${id} has settings in the index`);
  assert.ok(SETTINGS_INDEX.length > 80);
  const missing = SETTINGS_INDEX.filter((e) => !pt.includes(`'${e.title.replace(/'/g, "\\'")}':`)).map((e) => e.title);
  assert.deepEqual(missing, [], 'every setting title has a pt-PT translation');
});
