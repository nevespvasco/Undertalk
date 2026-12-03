'use strict';
// The live speech worker gives its memory back when it has been idle for a while (src/asr/engine.js), like the import and dictation
// workers always did. It held about 840 MB (the 0.6B model, the voice model, the segmentation model) from the first recording until
// the app was closed. A recording needs it started anyway (ensureEngine), so the next one just loads it again (about 2 s).
// Fake worker processes only: no model is loaded.
const test = require('node:test');
const assert = require('node:assert/strict');
const { AsrEngine } = require('../src/asr/engine');

const MEETING = { id: 'meeting-model', files: {} };
const OPTS = { vadPath: '/vad.onnx', threads: 4, language: 'auto', speakerModel: null };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const LOOK = 1250;   // the idle check looks at least a second ahead

function fakeChild() { const sent = []; return { sent, pid: 1000 + Math.floor(Math.random() * 9000), killed: false, send: (m) => sent.push(m), kill() { this.killed = true; }, on() {} }; }
function running(w, model, extra = {}) { w.child = fakeChild(); w.model = model; w.opts = { threads: 4, language: 'auto', speakerModel: null, ...extra }; w.ready = Promise.resolve(); w.lastUsed = Date.now(); }
function spy(engine) {
  const asked = [];
  for (const role of ['live', 'batch', 'dictation']) {
    const w = engine[role];
    w.start = (model, opts) => { asked.push({ role, model: model.id }); running(w, model, { threads: opts.threads, language: opts.language }); return Promise.resolve(); };
  }
  engine.hotwordCalls = 0;
  engine.applyHotwords = async () => { engine.hotwordCalls++; };
  return asked;
}
const engineWith = (idle, extra = {}) => new AsrEngine({ pools: 'shared', cpus: 32, idleMs: { batch: 0, dictation: 0, live: idle }, heldRecheckMs: 200, ...extra });

test('a fresh engine has a limit for the live worker, like the other two', () => {
  const e = new AsrEngine();
  assert.ok(e.idleMs.live > 60_000, 'minutes, not seconds: a pause between two meetings must not unload it');
  assert.ok(Number.isFinite(e.idleMs.live));
});

test('an idle live worker is stopped, quietly: it is not reported as a crash', async () => {
  const e = engineWith(20);
  spy(e);
  const exits = [];
  e.on('exit', (x) => exits.push(x));
  await e.start(MEETING, { ...OPTS });
  const child = e.live.child;
  assert.equal(e.pools().live.model, 'meeting-model');
  await wait(LOOK);
  assert.equal(child.killed, true);
  assert.equal(e.pools().live, null, 'its memory is back');
  assert.deepEqual(exits, [], 'a deliberate stop is not an "exit" (a recording would try to restart it)');
  e.stop();
});

test('never while a recording is in progress, even a paused one that feeds no audio', async () => {
  const e = engineWith(20);
  spy(e);
  let recording = true;
  e.holdRestart = () => recording;
  await e.start(MEETING, { ...OPTS });
  const child = e.live.child;
  await wait(LOOK + 300);
  assert.equal(child.killed, false, 'held while the recording is on');
  assert.equal(e.pools().live.model, 'meeting-model');
  recording = false;
  await wait(LOOK + 300);
  assert.equal(child.killed, true, 'and stopped once it is over and idle');
  e.stop();
});

test('audio still arriving keeps it; a request still waiting for an answer keeps it', async () => {
  const e = engineWith(20);
  spy(e);
  await e.start(MEETING, { ...OPTS });
  const child = e.live.child;
  e.feed('mic', Buffer.alloc(3200));   // audio from the first moment: the first look finds it busy
  const feeder = setInterval(() => e.feed('mic', Buffer.alloc(3200)), 100);
  await wait(LOOK + 300);
  clearInterval(feeder);
  assert.equal(child.killed, false, 'fed while the check ran');
  e.lastFeedAt = Date.now() - 60_000;   // the audio stopped a minute ago (audio from the last 10 s still counts as a recording)
  e.live.queued = 0;                    // and everything fed was decoded
  e.live.waiters.set('flush:mic:1', { resolve() {}, reject() {} });
  await wait(LOOK + 300);
  assert.equal(child.killed, false, 'a flush has not been answered yet');
  e.live.waiters.clear();
  await wait(LOOK + 300);
  assert.equal(child.killed, true);
  e.stop();
});

test('the next recording starts a fresh worker with the same model, and its vocabulary and drafts come back', async () => {
  const e = engineWith(20);
  const asked = spy(e);
  e.hotwordTerms = ['Undertalk'];
  await e.start(MEETING, { ...OPTS });
  await wait(LOOK);
  assert.equal(e.pools().live, null);
  const first = e.hotwordCalls;
  await e.start(MEETING, { ...OPTS });
  assert.deepEqual(asked.map((a) => `${a.role}:${a.model}`), ['live:meeting-model', 'live:meeting-model']);
  assert.equal(e.pools().live.model, 'meeting-model');
  assert.ok(e.hotwordCalls > first, 'the meeting\'s vocabulary is applied to the new worker (startLive)');
  e.stop();
});

test('starting again with the same settings while it runs counts as using it', async () => {
  const e = engineWith(1500);
  spy(e);
  await e.start(MEETING, { ...OPTS });
  const child = e.live.child;
  await wait(900);
  await e.start(MEETING, { ...OPTS });   // the same worker is reused: the idle clock starts again
  await wait(900);
  assert.equal(child.killed, false, '1.8 s after the first start, but only 0.9 s after it was used');
  e.stop();
});

test('0 means never, and setIdle applies to a worker that is already running', async () => {
  const e = engineWith(0);
  spy(e);
  await e.start(MEETING, { ...OPTS });
  const child = e.live.child;
  await wait(LOOK);
  assert.equal(child.killed, false, 'limit 0: it stays');
  e.setIdle('live', 20);
  await wait(LOOK + 300);
  assert.equal(child.killed, true, 'a limit set later applies to the running worker');
  e.stop();
});

test('dictation served by the live worker (a small machine) keeps it as long as the dictation setting says', async () => {
  const dictate = { ...OPTS, role: 'dictation', liveModel: MEETING };
  // "keep it ready always": dictation's own limit is 0, so the live worker that serves it is never unloaded
  const always = new AsrEngine({ pools: 'shared', cpus: 32, idleMs: { batch: 0, dictation: 0, live: 20 } });
  spy(always);
  await always.start(MEETING, dictate);
  const kept = always.live.child;
  await wait(LOOK + 300);
  assert.equal(kept.killed, false, 'the person asked to keep dictation ready');
  // a short dictation limit does not keep it longer than the live limit
  const brief = new AsrEngine({ pools: 'shared', cpus: 32, idleMs: { batch: 0, dictation: 20, live: 20 } });
  spy(brief);
  await brief.start(MEETING, dictate);
  const gone = brief.live.child;
  await wait(LOOK + 300);
  assert.equal(gone.killed, true);
  always.stop(); brief.stop();
});

test('engine.stop() leaves no timer behind', async () => {
  const e = engineWith(20);
  spy(e);
  await e.start(MEETING, { ...OPTS });
  e.stop();
  assert.equal(e.pools().live, null);
});

// ---- warming the engine ahead of a recording ----
const { RecordingManager } = require('../src/recording/manager');
const { createApp } = require('../src/server/app');
const { tmpDir } = require('./helpers');
const fs = require('node:fs');

test('prepare(): loads the engine for a recording that is about to start, and only when nothing is running', async () => {
  const mk = ({ active = null, running = false, fail = false } = {}) => { const calls = []; return { calls, self: { active, engine: { live: { running } }, ensureEngine: async () => { calls.push(1); if (fail) throw new Error('no model'); } } }; };
  const prepare = (self) => RecordingManager.prototype.prepare.call(self);
  const idle = mk();
  assert.equal(await prepare(idle.self), true);
  assert.equal(idle.calls.length, 1);
  const recording = mk({ active: { noteId: 'n1' } });
  assert.equal(await prepare(recording.self), false, 'never while a recording is in progress');
  assert.equal(recording.calls.length, 0);
  const loaded = mk({ running: true });
  assert.equal(await prepare(loaded.self), false, 'already loaded: nothing to do');
  assert.equal(loaded.calls.length, 0);
  const noModel = mk({ fail: true });
  assert.equal(await prepare(noModel.self), false, 'a background warm-up never throws: start() reports a missing model');
});

test('the app warms the engine when a call is detected or a calendar meeting is about to start', async (t) => {
  const dataDir = tmpDir('wb-warm-', t);
  const plat = { id: 'fake', session: 't', capture: { mic: 'renderer', system: 'renderer' }, async capabilities() { return {}; }, async listMics() { return []; }, createMicSource() { return null; }, async createSystemSource() { return null; }, async micActivity() { return { supported: false, active: false, apps: [] }; }, async paste() { return { ok: false }; }, clipboard: null };
  const app = createApp({ dataDir, platform: plat, version: 'test' });
  t.after(() => { app.close(); fs.rmSync(dataDir, { recursive: true, force: true }); });
  await app.ready;
  let asked = 0;
  app.recording.prepare = async () => { asked++; return true; };
  app.bus.publish('meeting.detected', { apps: ['Google Meet'], platform: 'meet', title: 'Standup' });
  app.bus.publish('meeting.starting', { event: { id: 'e1', summary: 'Planning', uid: 'u1', start: Date.now() + 60_000 } });
  await wait(50);
  assert.equal(asked, 2, 'one warm-up for each announcement');
});
