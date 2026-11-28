'use strict';
// Speaker changes inside one live utterance, the pure half (the ASR worker runs the model).
//
// The VAD closes an utterance only after 0.6 s of silence, and people hand over faster than that: on a real call the
// next speaker came in 80 ms after "…look forward to." and the whole exchange became one line with one voice. When an
// utterance closes, the worker runs pyannote segmentation-3.0 (owned/segmentation.js: who is active in each 17 ms frame
// of a 10 s window, up to three local speakers) over its audio. Where the active speaker changes and both sides hold
// enough speech, the utterance is cut at the best word boundary nearby, and each part gets its own voice print and its
// own speaker, live. A part too short for a reliable voice print is not cut off: the after-Stop pass handles those.
const { WINDOW, FRAMES, FRAME_STEP, FRAME_SPAN, LOCAL, RATE } = require('./owned/segmentation');
const { boundaryScore } = require('./diarize');

const STEP = WINDOW / 2;            // long utterances: windows every 5 s, each trusted around its middle
const MIN_RUN_MS = 400;             // a local speaker's run shorter than this is noise (or a backchannel under someone)
const MIN_SIDE_MS = 1000;           // each side of a change needs this much speech of its speaker…
const MIN_PART_MS = 1000;           // …and each part this much audio: the voice print needs ~0.7 s (asr/worker.js)
const MIN_WORDS = 2;                // and at least two words
const SNAP_MS = 450;                // the cut goes to the best word boundary within this of the change

const msOf = (samples) => (samples / RATE) * 1000;
const squash = (s) => String(s || '').replace(/\s+/g, ' ').trim();

// Windows over an utterance of `total` samples: { at, valid, from, to } where `from`-`to` is the stretch this window is
// trusted for (the middle of its overlap with the neighbours). Utterances under 10 s get one zero-padded window.
function windowsFor(total) {
  if (total <= WINDOW) return [{ at: 0, valid: total, from: 0, to: total }];
  const starts = [];
  for (let at = 0; at + WINDOW < total; at += STEP) starts.push(at);
  starts.push(total - WINDOW);
  const uniq = [...new Set(starts)];
  const centre = (at) => at + WINDOW / 2;
  return uniq.map((at, k) => ({
    at, valid: WINDOW,
    from: k === 0 ? 0 : Math.round((centre(uniq[k - 1]) + centre(at)) / 2),
    to: k === uniq.length - 1 ? total : Math.round((centre(at) + centre(uniq[k + 1])) / 2),
  }));
}

// The audio of one window, zero-padded to the model's 10 s.
function windowAudio(samples, win) {
  const x = new Float32Array(WINDOW);
  x.set(samples.subarray(win.at, Math.min(samples.length, win.at + WINDOW)));
  return x;
}

// The runs of one speaker alone in a window: [{ k, from, to }] in samples of the utterance, short runs dropped and
// a speaker's runs either side of a silence or an overlap joined. seg: Uint8Array(FRAMES * 3) from the segmenter.
function soloRuns(seg, win) {
  const runs = [];
  for (let f = 0; f < FRAMES; f++) {
    const centre = win.at + f * FRAME_STEP + (FRAME_SPAN >> 1);
    if (centre - win.at >= win.valid) break;
    let who = -1, n = 0;
    for (let k = 0; k < LOCAL; k++) if (seg[f * LOCAL + k]) { who = k; n++; }
    if (n !== 1) continue; // silence or two at once: says nothing about who has the floor
    const last = runs[runs.length - 1];
    if (last && last.k === who && centre - last.to <= FRAME_STEP * 2) last.to = centre + FRAME_STEP;
    else runs.push({ k: who, from: centre, to: centre + FRAME_STEP });
  }
  const long = runs.filter((r) => msOf(r.to - r.from) >= MIN_RUN_MS);
  const joined = [];
  for (const r of long) {
    const last = joined[joined.length - 1];
    if (last && last.k === r.k) { last.to = r.to; last.speech += r.to - r.from; } else joined.push({ ...r, speech: r.to - r.from });
  }
  return joined;
}

// Where the speaker changes, in samples of the utterance. windows: windowsFor(); segs: the segmenter's output per window.
function changePoints(windows, segs) {
  const out = [];
  windows.forEach((win, i) => {
    const runs = soloRuns(segs[i], win);
    for (let j = 1; j < runs.length; j++) {
      const a = runs[j - 1], b = runs[j];
      if (msOf(a.speech) < MIN_SIDE_MS || msOf(b.speech) < MIN_SIDE_MS) continue;
      const at = Math.round((a.to + b.from) / 2);
      if (at >= win.from && at < win.to) out.push(at);
    }
  });
  return out.sort((x, y) => x - y);
}

// The word index each part starts at (the first part starts at 0 and is not listed). words: [[text, startMs, endMs], ...]
// relative to the utterance; points: change points in samples; totalMs: the utterance's length.
function cutsAt(words, points, totalMs) {
  const cuts = [];
  for (const p of points) {
    const t = msOf(p);
    let best = -1, bestScore = -Infinity;
    for (let i = 1; i < words.length; i++) {
      if (Math.abs(words[i][1] - t) > SNAP_MS && Math.abs(words[i - 1][2] - t) > SNAP_MS) continue;
      const sc = boundaryScore(words, i);
      if (sc > bestScore) { best = i; bestScore = sc; }
    }
    if (best > 0 && !cuts.includes(best)) cuts.push(best);
  }
  cuts.sort((a, b) => a - b);
  // every part keeps enough words and audio for a voice print of its own; a cut that would leave less is dropped
  const edge = (k, list) => (k < 0 ? 0 : k >= list.length ? totalMs : cutMs(words, list[k]));
  for (let changed = true; changed;) {
    changed = false;
    for (let k = 0; k < cuts.length; k++) {
      const prevWord = k === 0 ? 0 : cuts[k - 1], nextWord = k + 1 < cuts.length ? cuts[k + 1] : words.length;
      const left = cuts[k] - prevWord >= MIN_WORDS && edge(k, cuts) - edge(k - 1, cuts) >= MIN_PART_MS;
      const right = nextWord - cuts[k] >= MIN_WORDS && edge(k + 1, cuts) - edge(k, cuts) >= MIN_PART_MS;
      if (!left || !right) { cuts.splice(k, 1); changed = true; break; }
    }
  }
  return cuts;
}

// The time of a cut before word i: the middle of the gap between the two words.
const cutMs = (words, i) => Math.round((words[i - 1][2] + words[i][1]) / 2);

// The parts of an utterance. text/words as the recognizer gave them; cuts from cutsAt; totalSamples its length.
// -> [{ from, to (samples), text, words (relative to the part) }], or null when the words do not spell the text (no cut).
function partsOf({ text, words, totalSamples, cuts }) {
  if (!cuts.length || !words?.length || squash(words.map((w) => w[0]).join(' ')) !== squash(text)) return null;
  const bounds = [0, ...cuts.map((i) => Math.round((cutMs(words, i) / 1000) * RATE)), totalSamples];
  const firsts = [0, ...cuts, words.length];
  const parts = [];
  for (let k = 0; k + 1 < firsts.length; k++) {
    const off = msOf(bounds[k]);
    const w = words.slice(firsts[k], firsts[k + 1]).map(([t, s, e]) => [t, Math.round(s - off), Math.round(e - off)]);
    parts.push({ from: bounds[k], to: bounds[k + 1], text: w.map((x) => x[0]).join(' '), words: w });
  }
  return parts;
}

// Whether an utterance is worth checking at all: two parts of MIN_PART_MS and MIN_WORDS each must fit.
const worthChecking = (samples, words) => msOf(samples) >= 2 * MIN_PART_MS && (words?.length || 0) >= 2 * MIN_WORDS;

module.exports = { windowsFor, windowAudio, soloRuns, changePoints, cutsAt, partsOf, worthChecking, MIN_PART_MS, MIN_SIDE_MS };
