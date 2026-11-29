'use strict';
// "Measure on this computer": one model at a time, never while something is recording or dictating, stops when that starts,
// and keeps each result next to its model. Fake workers and a fake clock: no model is loaded here.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { measureModel, Benchmark, CLIP } = require('../src/asr/benchmark');
const { Models } = require('../src/asr/models');
const { tmpDir } = require('./helpers');

const MODEL = { id: 'm1', kind: 'transducer', role: 'main', files: {} };
// a worker that answers like the real one, taking `readMs` per reading and `loadMs` to start
function fakeWorker({ loadMs = 1500, readMs = 80, rssMB = 700, log = [] } = {}) {
  let now = 0;
  return {
    log,
    clock: () => now,
    worker: {
      start: async () => { log.push('start'); now += loadMs; },
      transcribe: async (pcm) => { log.push(`read ${pcm.length}`); now += readMs; return 'text'; },
      stats: async () => rssMB,
      stop: () => { log.push('stop'); },
    },
  };
}

test('measureModel: load time, speed against the speech, memory; the worker is always stopped', async () => {
  const f = fakeWorker({ loadMs: 1760, readMs: 290, rssMB: 780 });
  const pcm = Buffer.alloc(16000 * 2 * 7);   // 7 s of speech
  const r = await measureModel({ model: MODEL, vadPath: '/vad', pcm, createWorker: () => f.worker, clock: f.clock });
  assert.equal(r.loadMs, 1760);
  assert.equal(r.rtf, 0.041, '290 ms to read 7 s: about 24 times faster than the speech');
  assert.equal(r.rssMB, 780);
  assert.equal(r.clipMs, 7000);
  assert.deepEqual(f.log.filter((x) => x === 'start' || x === 'stop'), ['start', 'stop']);
  assert.equal(f.log.filter((x) => x.startsWith('read')).length, 3, 'one warm-up reading (not measured) and two measured');
  const failing = fakeWorker();
  failing.worker.transcribe = async () => { throw new Error('boom'); };
  await assert.rejects(measureModel({ model: MODEL, vadPath: '/vad', pcm, createWorker: () => failing.worker, clock: failing.clock }), /boom/);
  assert.equal(failing.log.at(-1), 'stop', 'a failing model still gives its memory back');
});

function rig(t, { installed = ['m1', 'm2'], busy = () => false } = {}) {
  const dir = tmpDir('wb-bench-');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const catalog = [['m1', 'main'], ['m2', 'main'], ['cap', 'draft']].map(([id, role]) => ({ id, name: id, kind: 'transducer', languages: ['multi'], note: '', url: '', sizeMB: 1, role }));
  const models = new Models(dir, { catalog });
  const present = new Set([...installed, 'cap']);
  models.isInstalled = (id) => present.has(id);
  models.describe = (id) => ({ id, kind: 'transducer', role: catalog.find((c) => c.id === id).role, files: {} });
  models.vadPath = () => '/vad';
  for (const id of present) fs.mkdirSync(models.modelDir(id), { recursive: true });
  const events = [];
  const measured = [];
  const measure = async ({ model }) => { measured.push(model.id); return { loadMs: 1000, rtf: 0.05, rssMB: 500, clipMs: 7000, threads: 4, at: Date.now() }; };
  const bench = new Benchmark({ models, isBusy: busy, bus: { publish: (type, data) => events.push([type, data]) }, measure });
  return { models, bench, events, measured, dir };
}

test('the bundled clip is there and is real speech of a useful length', () => {
  assert.ok(fs.existsSync(CLIP));
  assert.ok(fs.statSync(CLIP).size > 100000, 'several seconds of audio');
});

test('Benchmark: every installed model that reads audio in one go, one after the other, each result kept beside its model', async (t) => {
  const { models, bench, events, measured } = rig(t);
  const r = await bench.run();
  assert.deepEqual(measured, ['m1', 'm2'], 'the captions-only model is not measured');
  assert.deepEqual(r.done, ['m1', 'm2']);
  assert.equal(models.bench('m1').rtf, 0.05);
  assert.ok(fs.existsSync(path.join(models.modelDir('m1'), '.bench.json')), 'beside the model, in its own folder');
  assert.equal(models.list().find((m) => m.id === 'm2').measured.rssMB, 500, 'and the list carries it');
  assert.equal(models.list().find((m) => m.id === 'cap').measured, null);
  assert.deepEqual(events.map(([x]) => x), ['model.measuring', 'model.measured', 'model.measuring', 'model.measured', 'model.measure-done']);
  assert.equal(bench.status().running, false);
});

test('Benchmark: never while something is recording or dictating, and never two at once', async (t) => {
  let busy = true;
  const { bench, measured } = rig(t, { busy: () => busy });
  await assert.rejects(bench.run(), (e) => e.status === 409 && /recording or dictating/.test(e.message));
  assert.deepEqual(measured, []);
  busy = false;
  const first = bench.run();
  await assert.rejects(bench.run(), (e) => e.status === 409 && /already running/.test(e.message));
  await first;
  assert.equal(bench.status().running, false);
});

test('Benchmark: it stops before the next model when a recording or dictation starts, and keeps nothing from a model measured meanwhile', async (t) => {
  const r = rig(t);
  r.bench.measure = async ({ model }) => { r.measured.push(model.id); r.bench.interrupt(); return { loadMs: 1, rtf: 1, rssMB: 1, clipMs: 1, threads: 1, at: 1 }; };
  const out = await r.bench.run();
  assert.equal(out.stopped, true);
  assert.deepEqual(r.measured, ['m1'], 'the second model was never loaded');
  assert.equal(r.models.bench('m1'), null, 'a number taken while something else started is not trusted');
  assert.equal(r.bench.status().running, false);
});

test('Benchmark: a model that fails is reported and the others still get measured; removing a model removes its numbers', async (t) => {
  const r = rig(t);
  r.bench.measure = async ({ model }) => { if (model.id === 'm1') throw new Error('could not load'); return { loadMs: 5, rtf: 0.1, rssMB: 9, clipMs: 7000, threads: 4, at: 1 }; };
  const out = await r.bench.run();
  assert.deepEqual(out.errors, { m1: 'could not load' });
  assert.deepEqual(out.done, ['m2']);
  assert.equal(r.models.bench('m2').rssMB, 9);
  fs.rmSync(r.models.modelDir('m2'), { recursive: true, force: true });
  assert.equal(r.models.bench('m2'), null, 'the numbers lived in the model folder');
});

test('a damaged or foreign measurement file is ignored, never trusted', (t) => {
  const { models } = rig(t);
  fs.writeFileSync(path.join(models.modelDir('m1'), '.bench.json'), '{not json');
  assert.equal(models.bench('m1'), null);
  fs.writeFileSync(path.join(models.modelDir('m1'), '.bench.json'), JSON.stringify({ loadMs: 'fast', rtf: null }));
  assert.equal(models.bench('m1'), null);
  assert.equal(models.saveBench('not-installed', { loadMs: 1, rtf: 1 }), false);
});
