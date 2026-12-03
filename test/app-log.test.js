'use strict';
// electron/app-log.js: the app log is written in batches, off the main thread's critical path, instead of one blocking write per line.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createLogWriter } = require('../electron/app-log');
const { tmpDir } = require('./helpers');

const tick = () => new Promise((r) => setImmediate(r));
const settle = async () => { for (let i = 0; i < 5; i++) await tick(); };

test('lines written in the same moment reach the file in order, in one write', async (t) => {
  const file = path.join(tmpDir('wb-log-', t), 'app.log');
  const calls = [];
  const spy = { ...fs, appendFile: (f, text, cb) => { calls.push(text); fs.appendFile(f, text, cb); }, appendFileSync: () => { throw new Error('write() must not block'); } };
  const log = createLogWriter(file, spy);
  for (let i = 0; i < 100; i++) log.write(`line ${i}\n`);
  assert.equal(fs.existsSync(file), false, 'nothing is written inside the call');
  await settle();
  assert.equal(calls.length, 1);
  assert.equal(fs.readFileSync(file, 'utf8'), Array.from({ length: 100 }, (_, i) => `line ${i}\n`).join(''));
});

test('lines written while a write is in flight follow it, in order', async (t) => {
  const file = path.join(tmpDir('wb-log-', t), 'app.log');
  let release;
  const slow = { ...fs, appendFile: (f, text, cb) => { const go = () => fs.appendFile(f, text, cb); if (!release) release = go; else go(); } };
  const log = createLogWriter(file, slow);
  log.write('one\n');
  await tick();                     // the first write has started and is held
  log.write('two\n'); log.write('three\n');
  await settle();
  assert.equal(fs.existsSync(file), false, 'later lines wait for the one in flight');
  release();
  await settle();
  assert.equal(fs.readFileSync(file, 'utf8'), 'one\ntwo\nthree\n');
});

test('flushSync writes what is still waiting, once (for exit, when async writes would be lost)', async (t) => {
  const file = path.join(tmpDir('wb-log-', t), 'app.log');
  const log = createLogWriter(file);
  log.write('a\n'); log.write('b\n');
  log.flushSync();
  assert.equal(fs.readFileSync(file, 'utf8'), 'a\nb\n');
  await settle();
  assert.equal(fs.readFileSync(file, 'utf8'), 'a\nb\n', 'the lines are not written a second time');
  log.flushSync();                  // nothing waiting: no error, no change
  assert.equal(fs.readFileSync(file, 'utf8'), 'a\nb\n');
});

test('a failed write (disk full) is dropped and later lines are still written', async (t) => {
  const file = path.join(tmpDir('wb-log-', t), 'app.log');
  let first = true;
  const flaky = { ...fs, appendFile: (f, text, cb) => { if (first) { first = false; return setImmediate(() => cb(new Error('ENOSPC'))); } return fs.appendFile(f, text, cb); } };
  const log = createLogWriter(file, flaky);
  log.write('lost\n');
  await settle();
  log.write('kept\n');
  await settle();
  assert.equal(fs.readFileSync(file, 'utf8'), 'kept\n');
});
