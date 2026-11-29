'use strict';
// "Measure on this computer": how long each installed speech model takes to load, how fast it reads speech and how much memory
// it holds, so the advice can say so with numbers instead of guessing. Only when the person asks (a button): a measurement loads
// each model in turn, which is not something to do behind their back.
//
// Gentle by construction: one model at a time, in a worker of its own at low priority (the same kind as imports, see
// AsrWorker), never while something is being recorded or dictated, and it stops at once if that starts. Nothing is kept in
// memory afterwards: the worker is stopped after each model and the result is written next to the model (Models.saveBench).

const fs = require('node:fs');
const path = require('node:path');
const { AsrWorker } = require('./engine');
const { wavToPcm16 } = require('../audio/pcm');

const CLIP = path.join(__dirname, 'bench-clip.wav');   // a short English clip from the sherpa-onnx model releases (Apache-2.0, see README)
const RATE = 16000;
const THREADS = 4;                                     // what dictation uses at most (see planPools)

// One model: -> { loadMs, rtf, rssMB, clipMs, threads, at }. rtf is real-time factor: reading time / speech time (0.04 = 25x faster
// than the speech itself). `createWorker` and `clock` exist for tests.
async function measureModel({ model, vadPath, pcm, createWorker = () => new AsrWorker('batch'), clock = () => performance.now(), threads = THREADS }) {
  const w = createWorker();
  try {
    const t0 = clock();
    await w.start(model, { vadPath, threads, effective: threads, language: 'auto', speakerModel: null, embeddings: false, splitTurns: false, concurrency: 1 });
    const loadMs = clock() - t0;
    await w.transcribe(Buffer.alloc(RATE * 2 * 2));   // the first reading does some lazy set-up of its own: not what is measured
    let best = Infinity;
    for (let i = 0; i < 2; i++) { const t = clock(); await w.transcribe(pcm); best = Math.min(best, clock() - t); }
    const clipMs = (pcm.length / 2 / RATE) * 1000;
    const rssMB = await w.stats();
    return { loadMs: Math.round(loadMs), rtf: Math.round((best / clipMs) * 1000) / 1000, rssMB, clipMs: Math.round(clipMs), threads, at: Date.now() };
  } finally {
    try { w.stop(); } catch { /* already gone */ }
  }
}

class Benchmark {
  // models: Models. isBusy: () => true while a recording or a dictation is going on. bus: for progress events (optional).
  constructor({ models, isBusy = () => false, bus = null, measure = measureModel, clipFile = CLIP }) {
    Object.assign(this, { models, isBusy, bus, measure, clipFile });
    this.running = false;
    this.abort = false;
  }

  status() { return { running: this.running }; }

  // Call when a recording or a dictation starts: the measurement stops before the next model (a worker being measured is
  // stopped at once).
  interrupt() { if (this.running) this.abort = true; }

  // ids: the models to measure (default: every installed one that can read audio in one go: not the captions-only model).
  // Resolves { done: [ids], stopped: bool, errors: { id: message } }; each result is already saved when this returns.
  async run(ids = null) {
    if (this.running) throw Object.assign(new Error('A measurement is already running.'), { status: 409 });
    if (this.isBusy()) throw Object.assign(new Error('Not while recording or dictating: try again when it is over.'), { status: 409 });
    this.running = true;
    this.abort = false;
    const result = { done: [], stopped: false, errors: {} };
    try {
      const pcm = wavToPcm16(fs.readFileSync(this.clipFile));
      const list = (ids || this.models.list().filter((m) => m.installed && m.role !== 'draft').map((m) => m.id));
      for (const id of list) {
        if (this.abort || this.isBusy()) { result.stopped = true; break; }
        const model = this.models.describe(id);
        if (!model || model.role === 'draft') continue;
        this.bus?.publish('model.measuring', { id });
        try {
          const r = await this.measure({ model, vadPath: this.models.vadPath(), pcm });
          if (this.abort) { result.stopped = true; break; }   // measured while something started: its numbers are not clean
          this.models.saveBench(id, r);
          result.done.push(id);
          this.bus?.publish('model.measured', { id, measured: r });
        } catch (e) {
          result.errors[id] = e.message;
        }
      }
    } finally {
      this.running = false;
      this.abort = false;
      this.bus?.publish('model.measure-done', { done: result.done, stopped: result.stopped });
    }
    return result;
  }
}

module.exports = { Benchmark, measureModel, CLIP };
