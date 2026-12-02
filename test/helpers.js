'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Models } = require('../src/asr/models');

const ROOT = path.join(__dirname, '..');

// Models used by the integration tests live in $WB_MODELS_DIR or ./.models (see scripts/fetch-models.js).
function testModels() {
  const dir = process.env.WB_MODELS_DIR || path.join(ROOT, '.models');
  if (!fs.existsSync(dir)) return null;
  const m = new Models(dir);
  if (!(m.resolve('auto') && m.vadInstalled())) return null;
  m.dir = dir;
  return m;
}

// A fresh folder under the system temp dir. It is removed when the test passed as `t` ends, and in any case when this test
// file's process exits (node --test runs each file in its own process), so test runs do not pile folders up in /tmp.
// WB_KEEP_TMP=1 keeps them, to look at after a failure.
const made = new Set();
const rm = (d) => { try { fs.rmSync(d, { recursive: true, force: true }); } catch { /* still in use on Windows: the OS cleans up */ } made.delete(d); };
process.on('exit', () => { if (process.env.WB_KEEP_TMP !== '1') for (const d of made) rm(d); });
function tmpDir(prefix = 'wb-', t = null) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  made.add(d);
  if (t && process.env.WB_KEEP_TMP !== '1') t.after(() => rm(d));
  return d;
}

// An Access (src/access) over a database a test already has, for the classes that must be given one. With no sources in it everything
// that has no source of its own is allowed, as before; pass `items` / `notes` / `llmConfig` when the test needs more.
function accessFor(db, { items = null, notes = null, llmConfig = () => null, providerOf } = {}) {
  const { Access } = require('../src/access');
  const { ItemStore } = require('../src/items/store');
  return new Access({ items: items || new ItemStore(db), notes, llmConfig, ...(providerOf ? { providerOf } : {}) });
}

// For a test that is not about access and builds a class with stubbed parts: everything is allowed.
const allowAll = () => ({ may: () => true, mayAct: () => true, visible: () => true });

module.exports = { ROOT, testModels, tmpDir, accessFor, allowAll, fixture: (n) => path.join(__dirname, 'fixtures', n) };
