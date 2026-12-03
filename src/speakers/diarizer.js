'use strict';
// Parent-side handle for diarize-worker.js: one short-lived process per call, so its memory (the whole channel as
// float samples, the segmentation and voice models) is given back as soon as the answer arrives.
const { spawnWorker, lowerPriority } = require('../core/worker-process');
const path = require('node:path');
const { diarizeTimeout, secondsOf } = require('./owned');

// opts: { file } or { pcm }, plus { segmentation, embedding, threads, threshold, windowShift, numSpeakers }.
// -> Promise<{ turns: [{ start, end, speaker }], voices: [{ speaker, centroid, pitch, ms }]}>
function diarize(opts, { timeoutMs = diarizeTimeout(secondsOf(opts)) } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawnWorker(path.join(__dirname, 'diarize-worker.js'), { name: 'speakers-diarize' });
    // It runs after Stop on every thread it is given (~8 cores for a minute on a 20-minute call): at a lower priority the app and
    // the rest of the desktop stay responsive while it works, and it still has the whole machine when nothing else wants it.
    lowerPriority(child, 10);
    let settled = false;
    const finish = (fn, v) => { if (settled) return; settled = true; clearTimeout(timer); try { child.kill(); } catch { /* gone */ } fn(v); };
    const timer = setTimeout(() => finish(reject, new Error('speaker diarization timed out')), timeoutMs);
    child.on('message', (m) => {
      if (m.t === 'diarized') finish(resolve, { turns: m.turns, voices: m.voices });
      else if (m.t === 'error') finish(reject, new Error(m.message));
    });
    child.on('exit', (code, sig) => finish(reject, new Error(`speaker diarization worker exited (${sig || code})`)));
    child.on('error', (e) => { if (!child.connected) finish(reject, new Error(`speaker diarization worker: ${e.message}`)); }); // never an uncaught exception
    try { child.send({ t: 'diarize', ...opts }); } catch (e) { finish(reject, e); }
  });
}

module.exports = { diarize };
