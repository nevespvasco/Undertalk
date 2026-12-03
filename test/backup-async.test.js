'use strict';
// A backup of the database must not freeze the app while it is made (src/core/backup.js). The app's HTTP server, its settings and the
// window all share the one process the copy runs in: VACUUM INTO held it for 0.5 s on a 400 MB database. The copy now goes through
// node:sqlite's backup(), a batch of pages at a time, and appears in the folder only when it is whole.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { backupTo, list } = require('../src/core/backup');
const { open } = require('../src/core/db');
const { tmpDir } = require('./helpers');

function bigDb(t, rows = 4000) {
  const dir = tmpDir('wb-bak-', t);
  const db = open(path.join(dir, 'live.sqlite'));
  db.exec('BEGIN');
  const ins = db.prepare("INSERT INTO notes (id, title, created_at, updated_at) VALUES (?, ?, 1, 1)");
  for (let i = 0; i < rows; i++) ins.run(`n${i}`, `Meeting ${i} ${'x'.repeat(2000)}`);
  db.exec('COMMIT');
  t.after(() => { try { db.close(); } catch { /* closed by the test */ } });
  return { db, dir, target: path.join(dir, 'backups') };
}

test('making a backup lets the rest of the app run in between', async (t) => {
  const { db, target } = bigDb(t);
  let turns = 0, going = true;
  const spin = () => { if (!going) return; turns++; setImmediate(spin); };
  setImmediate(spin);
  const out = await backupTo(db, target, { now: new Date(2026, 10, 1, 9, 0, 0) });
  going = false;
  assert.ok(turns >= 5, `the event loop turned ${turns} times during the copy (a blocking copy lets it turn about once)`);
  assert.ok(out.bytes > 5_000_000);
});

test('the copy is whole and consistent, also when the app writes while it is made', async (t) => {
  const { db, target } = bigDb(t);
  const writer = setInterval(() => db.prepare("INSERT INTO notes (id, title, created_at, updated_at) VALUES (?, 'while copying', 1, 1)").run(`w${Math.random()}`), 1);
  let out;
  try { out = await backupTo(db, target, { now: new Date(2026, 10, 1, 9, 0, 0) }); } finally { clearInterval(writer); }
  const copy = new DatabaseSync(out.file, { readOnly: true });
  assert.equal(copy.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
  assert.ok(copy.prepare('SELECT COUNT(*) n FROM notes').get().n >= 4000, 'everything written before it started is in it');
  copy.close();
});

test('a copy that fails leaves nothing behind that could be taken for a backup', async (t) => {
  const { db, target } = bigDb(t, 10);
  db.close();                                           // the copy cannot read a closed database
  await assert.rejects(backupTo(db, target, { now: new Date(2026, 10, 1, 9, 0, 0) }));
  assert.deepEqual(fs.readdirSync(fs.realpathSync(target)), [], 'no half-written file, listed or not');
  assert.deepEqual(list(fs.realpathSync(target)), []);
});

test('while a copy is being made, a second one is refused instead of started', async (t) => {
  const { db, target } = bigDb(t);
  const first = backupTo(db, target, { now: new Date(2026, 10, 1, 9, 0, 0) });
  await assert.rejects(backupTo(db, target, { now: new Date(2026, 10, 1, 9, 5, 0) }), (e) => e.status === 409 && /already/i.test(e.message));
  await first;
  const again = await backupTo(db, target, { now: new Date(2026, 10, 1, 9, 6, 0) });   // and it can be asked for again once the first is done
  assert.ok(again.file.endsWith('.sqlite'));
});

test('only a finished backup is in the folder, readable by the owner alone', async (t) => {
  const { db, target } = bigDb(t, 50);
  const out = await backupTo(db, target, { now: new Date(2026, 10, 1, 9, 0, 0) });
  assert.deepEqual(fs.readdirSync(fs.realpathSync(target)), [path.basename(out.file)]);
  assert.equal(fs.statSync(out.file).mode & 0o077, 0);
});
