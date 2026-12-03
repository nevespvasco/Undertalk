'use strict';
// A role (dictation, imports) may want a model of its own, but the live worker belongs to the recording: whatever happens
// to the roles, the live worker only ever holds the meeting's model. Fake worker processes only: no model is loaded.
const test = require('node:test');
const assert = require('node:assert/strict');
const { AsrEngine, planPools } = require('../src/asr/engine');

const MEETING = { id: 'meeting-model', files: {} };
const OTHER = { id: 'dictation-model', files: {} };
const OPTS = { vadPath: '/vad.onnx', threads: 4, language: 'auto', speakerModel: null };

function fakeChild() { const sent = []; return { sent, pid: 1000 + Math.floor(Math.random() * 9000), killed: false, send: (m) => sent.push(m), kill() { this.killed = true; }, on() {} }; }
// a worker that is "running" with this model, without starting a process
function running(w, model, extra = {}) { w.child = fakeChild(); w.model = model; w.opts = { threads: 4, language: 'auto', speakerModel: null, ...extra }; w.ready = Promise.resolve(); w.lastUsed = Date.now(); return w.child; }
// the engine's workers start real processes: here start() is a record of what was asked
function spy(engine) {
  const asked = [];
  for (const role of ['live', 'batch', 'dictation']) {
    const w = engine[role];
    w.start = (model, opts) => { asked.push({ role, model: model.id, effective: opts.effective }); running(w, model, { threads: opts.threads, language: opts.language }); return Promise.resolve(); };
  }
  engine.applyHotwords = async () => {};
  return asked;
}

test('dictation with a model of its own, but no memory for a worker of its own, is served by the live worker and its model', async () => {
  const engine = new AsrEngine({ pools: 'auto', cpus: 32, freeMemMB: () => 1200 });
  const asked = spy(engine);
  await engine.start(MEETING, { ...OPTS });
  assert.deepEqual(asked.map((a) => `${a.role}:${a.model}`), ['live:meeting-model']);
  await engine.start(OTHER, { ...OPTS, role: 'dictation', liveModel: MEETING });
  assert.equal(engine.pools().dictation, null, 'no worker of its own on a small machine');
  assert.equal(engine.pools().live.model, 'meeting-model', 'the live worker still holds the meeting model');
  assert.equal(asked.length, 1, 'and was not restarted');
});

test('the same, when nothing is running yet: the live worker is started with the meeting model, not the dictation one', async () => {
  const engine = new AsrEngine({ pools: 'shared', cpus: 32 });
  const asked = spy(engine);
  await engine.start(OTHER, { ...OPTS, role: 'dictation', liveModel: MEETING });
  assert.deepEqual(asked.map((a) => `${a.role}:${a.model}`), ['live:meeting-model']);
});

test('during a recording a different dictation model is neither started on live nor allowed to defer the meeting model', async () => {
  let recording = true;
  const engine = new AsrEngine({ pools: 'shared', cpus: 32, holdRestart: () => recording });
  const asked = spy(engine);
  running(engine.live, MEETING, { speakerModel: null });
  await engine.start(OTHER, { ...OPTS, role: 'dictation', liveModel: MEETING });
  assert.equal(asked.length, 0, 'nothing restarted');
  assert.equal(engine.deferred, null, 'and nothing left waiting to replace the meeting model afterwards');
  recording = false;
  assert.equal(engine.pools().live.model, 'meeting-model');
});

test('without liveModel the old behaviour holds: the role asks the live worker for its own model (deferred while recording)', async () => {
  const engine = new AsrEngine({ pools: 'shared', cpus: 32, holdRestart: () => true });
  spy(engine);
  running(engine.live, MEETING);
  await engine.start(OTHER, { ...OPTS, role: 'dictation' });
  assert.ok(engine.deferred, 'a differing request during a recording is deferred, as before');
});

test('a role with its own worker holds its own model beside the meeting one', async () => {
  const engine = new AsrEngine({ pools: 'split', cpus: 32 });
  const asked = spy(engine);
  await engine.start(MEETING, { ...OPTS });
  await engine.start(OTHER, { ...OPTS, role: 'dictation', liveModel: MEETING });
  const p = engine.pools();
  assert.equal(p.live.model, 'meeting-model');
  assert.equal(p.dictation.model, 'dictation-model');
  assert.deepEqual(asked.map((a) => `${a.role}:${a.model}`), ['live:meeting-model', 'dictation:dictation-model']);
});

test('free memory dropping between the decision and the start no longer breaks the start', async () => {
  let free = 64000;
  const engine = new AsrEngine({ pools: 'auto', cpus: 32, freeMemMB: () => free });
  const asked = spy(engine);
  const realWorkerFor = engine.workerFor.bind(engine);
  // the memory falls right after workerFor said "its own worker": the second look at the plan used to answer 'shared'
  engine.workerFor = (...a) => { const w = realWorkerFor(...a); free = 1; return w; };
  await engine.start(MEETING, { ...OPTS });
  free = 64000;
  engine.live.running; // eslint-disable-line no-unused-expressions
  await assert.doesNotReject(engine.start(OTHER, { ...OPTS, role: 'dictation', liveModel: MEETING }));
  assert.equal(asked.at(-1).role, 'dictation');
  assert.equal(asked.at(-1).effective, planPools({ cpus: 32, threads: 4 }).dictation.threads);
});

test('setIdle: each engine has its own idle limits; 0 means never; it applies to a worker that is already running', async () => {
  const a = new AsrEngine({ pools: 'split', cpus: 32 });
  const b = new AsrEngine({ pools: 'split', cpus: 32 });
  a.setIdle('dictation', 0);
  assert.equal(a.idleMs.dictation, 0);
  assert.notEqual(b.idleMs.dictation, 0, 'another engine is not touched');
  a.setIdle('live', 5);     // the live worker has a limit too (test/asr-live-idle.test.js); it is never stopped during a recording
  a.setIdle('dictation', -1);
  a.setIdle('dictation', NaN);
  assert.equal(a.idleMs.dictation, 0, 'nonsense is ignored');
  assert.equal(a.idleMs.live, 5);
  assert.equal(b.idleMs.live > 5, true, 'another engine is not touched');
  // a running dictation worker with a short limit gives its memory back; with 0 it stays
  const engine = new AsrEngine({ pools: 'split', cpus: 32, idleMs: { batch: 0, dictation: 0 } });
  spy(engine);
  await engine.start(MEETING, { ...OPTS });
  await engine.start(OTHER, { ...OPTS, role: 'dictation', liveModel: MEETING });
  const child = engine.dictation.child;
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(engine.dictation.running, true, 'limit 0: still there');
  engine.setIdle('dictation', 20);
  await new Promise((r) => setTimeout(r, 1200));   // check() looks at least a second ahead
  assert.equal(child.killed, true, 'a limit set later applies to the running worker');
  engine.stop();
});
