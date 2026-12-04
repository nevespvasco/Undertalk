'use strict';
// electron/main.js reaches the app only through electron/backend.js (specs/backend-process, stage S3a), so that the app can later run in
// another process: commands are an allowlist, synchronous reads come from a snapshot the backend sends in order, events are a list.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createApp } = require('../src/server/app');
const { tmpDir } = require('./helpers');
const { COMMANDS, EVENT_TYPES, SETTING_KEYS, snapshot, Mirror, createInlineBackend } = require('../electron/backend');

function app(t) {
  const dataDir = tmpDir('wb-backend-');
  const core = createApp({ dataDir, version: 'test', detect: false });
  t.after(async () => { core.close(); await core.settled; fs.rmSync(dataDir, { recursive: true, force: true }); });
  return core;
}

test('main.js does not touch the app core, the server or the stores: only the backend facade', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'electron', 'main.js'), 'utf8').split('\n').filter((l) => !/^\s*\/\//.test(l)).join('\n');
  assert.doesNotMatch(src, /\bcore[.?\[]/, 'main.js reads or calls core');
  assert.doesNotMatch(src, /require\('\.\.\/src\/server\/(app|http)'\)/, 'main.js builds the app or the server itself');
});

test('every command in the allowlist reaches a function that exists on a real app', (t) => {
  const core = app(t);
  assert.deepEqual(Object.keys(COMMANDS).sort(), [
    'assistant.action', 'assistant.screenshot', 'assistant.toggle', 'dictation.keep', 'dictation.toggle', 'dictation.warm',
    'notes.create', 'recording.start', 'recording.stop',
  ]);
  for (const [name, c] of Object.entries(COMMANDS)) assert.equal(typeof c.target(core), 'function', name);
});

test('commands outside the allowlist are refused, by name', async (t) => {
  const b = createInlineBackend(app(t));
  await assert.rejects(b.command('settings.update', {}), /not an allowed command/);
  await assert.rejects(b.command('constructor', {}), /not an allowed command/);
  await assert.rejects(b.command('__proto__', {}), /not an allowed command/);
});

test('a command runs on the app and comes back with its answer; an error keeps its message', async (t) => {
  const core = app(t);
  const b = createInlineBackend(core);
  const n = await b.command('notes.create', {});
  assert.ok(core.notes.get(n.id), 'the note exists');
  await assert.rejects(b.command('recording.start', 'no-such-note'), (e) => typeof e.message === 'string' && e.message.length > 0);
});

test('the snapshot holds what main reads without waiting, and follows the app', (t) => {
  const core = app(t);
  const s0 = snapshot(core);
  assert.deepEqual(Object.keys(s0.settings).sort(), [...SETTING_KEYS].sort());
  for (const k of SETTING_KEYS) assert.deepEqual(s0.settings[k], core.settings.get(k), k);
  assert.deepEqual(s0.recording, { active: false, noteId: null });
  core.settings.update({ floatingRecorder: 'always', teleprompter: { ...core.settings.get('teleprompter'), enabled: true } });
  const s1 = snapshot(core);
  assert.equal(s1.settings.floatingRecorder, 'always');
  assert.equal(s1.settings.teleprompter.enabled, true);
});

test('the mirror applies snapshots in order and ignores a late older one', () => {
  const m = new Mirror();
  assert.equal(m.recording().active, false, 'before anything arrives, nothing is recording');
  m.apply({ seq: 2, recording: { active: true, noteId: 'n2' }, settings: { dictation: { enabled: true } }, assistant: { n2: { active: true, enabled: true } } });
  m.apply({ seq: 1, recording: { active: false, noteId: null }, settings: { dictation: { enabled: false } }, assistant: {} });
  assert.deepEqual(m.recording(), { active: true, noteId: 'n2' });
  assert.equal(m.setting('dictation').enabled, true);
  assert.equal(m.assistantState('n2').active, true);
  assert.equal(m.assistantState('other').active, false, 'a note it holds nothing about is not active');
  m.apply({ seq: 3, recording: { active: false, noteId: null }, settings: { dictation: { enabled: true } }, assistant: {} });
  assert.deepEqual(m.recording(), { active: false, noteId: null });
});

test('the inline backend answers reads from the app itself, and sends events from the allowed list only', (t) => {
  const core = app(t);
  const b = createInlineBackend(core);
  assert.equal(b.setting('floatingRecorder'), core.settings.get('floatingRecorder'));
  assert.deepEqual(b.recording(), { active: false, noteId: null });
  assert.equal(b.assistantState('n').active, false);
  const seen = [];
  const off = b.onEvent((e) => seen.push(e.type));
  core.bus.publish('settings', { keys: ['theme'] });
  core.bus.publish('note.updated', { id: 'x' });   // not on the list: main never needs it
  core.bus.publish('dictation.state', { state: 'idle' });
  off();
  core.bus.publish('settings', { keys: ['theme'] });
  assert.deepEqual(seen, ['settings', 'dictation.state']);
  assert.ok(EVENT_TYPES.some((x) => 'recording.stopped'.startsWith(x.replace(/\*$/, ''))));
});
