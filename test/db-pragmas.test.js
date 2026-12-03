'use strict';
// How the database is opened (src/core/db.js open(), docs/adr/0035-sqlite-synchronous-normal.md).
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { open } = require('../src/core/db');
const { tmpDir } = require('./helpers');

const pragma = (db, name) => Object.values(db.prepare(`PRAGMA ${name}`).get())[0];

test('a database file is opened in WAL mode with synchronous NORMAL, foreign keys on and a busy timeout', (t) => {
  const dir = tmpDir('wb-db-', t);
  const db = open(path.join(dir, 'a.sqlite'));
  t.after(() => db.close());
  assert.equal(pragma(db, 'journal_mode'), 'wal');
  assert.equal(pragma(db, 'synchronous'), 1, 'NORMAL: with WAL a commit is not forced to disk one by one (a power cut can lose the last commits, never corrupt the file)');
  assert.equal(pragma(db, 'foreign_keys'), 1);
  assert.equal(pragma(db, 'busy_timeout'), 5000);
});

test('what was committed is there when the file is opened again', (t) => {
  const file = path.join(tmpDir('wb-db-', t), 'a.sqlite');
  const db = open(file);
  db.prepare("INSERT INTO notes (id, title, created_at, updated_at) VALUES ('n1', 'Kept', 1, 1)").run();
  db.close();
  const again = open(file);
  t.after(() => again.close());
  assert.equal(again.prepare("SELECT title FROM notes WHERE id = 'n1'").get().title, 'Kept');
  assert.equal(pragma(again, 'integrity_check'), 'ok');
});
