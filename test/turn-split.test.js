'use strict';
// A quick reply (no pause) must not stay in the line of the person before: cut live inside a closed utterance
// (speakers/turn-split.js + the ASR worker), and after Stop cuts sit at pauses and sentence ends (diarize.js tidyLabels).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { tidyLabels, planChannel } = require('../src/speakers/diarize');
const ts = require('../src/speakers/turn-split');
const { FRAMES, FRAME_STEP, FRAME_SPAN, LOCAL, RATE, WINDOW } = require('../src/speakers/owned/segmentation');
const { testModels, fixture } = require('./helpers');

// words from "text" with even timing, or explicit [[w, s, e]]
const W = (spec) => spec.map(([w, s, e]) => [w, s, e]);
const runs = (words, labels) => {
  const out = [];
  words.forEach((w, i) => { const last = out[out.length - 1]; if (last && last.sp === labels[i]) last.text += ` ${w[0]}`; else out.push({ sp: labels[i], text: w[0] }); });
  return out.map((r) => `${r.sp}: ${r.text}`);
};

// ---- after Stop -----------------------------------------------------------------------------------------------------

test('tidyLabels: a stray word at a sentence start joins the sentence it begins ("Okay." | "My" | "parent profile?")', () => {
  const words = W([['Okay.', 0, 300], ['My', 500, 650], ['parent', 700, 1000], ['profile?', 1000, 1500]]);
  assert.deepEqual(runs(words, tidyLabels(words, ['a', 'b', 'c', 'c'])), ['a: Okay.', 'c: My parent profile?']);
});

test('tidyLabels: the end of a sentence stays with it ("The same" | "time.")', () => {
  const words = W([['The', 0, 200], ['same', 200, 480], ['time.', 480, 800]]);
  assert.deepEqual(runs(words, tidyLabels(words, ['a', 'a', 'b'])), ['a: The same time.']);
});

test('tidyLabels: a change moves to the sentence end next to it ("I just agree. We can do" | "it next week")', () => {
  const words = W([['I', 0, 80], ['just', 80, 240], ['agree.', 240, 480], ['We', 560, 640], ['can', 720, 800], ['do', 880, 960], ['it', 960, 1100], ['next', 1100, 1300], ['week.', 1300, 1700], ['I', 1800, 1900], ['promise.', 1900, 2400]]);
  assert.deepEqual(runs(words, tidyLabels(words, ['a', 'a', 'a', 'a', 'a', 'a', 'b', 'b', 'b', 'b', 'b'])), ['a: I just agree.', 'b: We can do it next week. I promise.']);
});

test('tidyLabels: a long pause beats punctuation without one, and a reply that is a sentence of its own stays', () => {
  const pause = W([['now.', 0, 300], ['So', 300, 460], ['Okay,', 1260, 1500], ['cool.', 1500, 1740], ['Just', 1740, 1900], ['checking.', 1900, 2400]]);
  assert.deepEqual(runs(pause, tidyLabels(pause, ['a', 'a', 'b', 'b', 'b', 'b'])), ['a: now. So', 'b: Okay, cool. Just checking.'], 'the 800 ms pause before "Okay," is where the change is');
  const reply = W([['Do', 0, 200], ['it', 200, 300], ['today.', 300, 700], ['Yeah.', 750, 1000], ['Then', 1100, 1300], ['go', 1300, 1500], ['on.', 1500, 1800]]);
  assert.deepEqual(runs(reply, tidyLabels(reply, ['a', 'a', 'a', 'b', 'a', 'a', 'a'])), ['a: Do it today.', 'b: Yeah.', 'a: Then go on.']);
});

test('tidyLabels: without punctuation a pause still bounds a sentence, and a clean change is left where it is', () => {
  const words = W([['hello', 100, 600], ['there', 700, 1200], ['hi', 1700, 2400]]);
  assert.deepEqual(tidyLabels(words, ['a', 'a', 'b']), ['a', 'a', 'b']);
  const clean = W([['for', 0, 100], ['us', 100, 200], ['to.', 200, 500], ['Well', 580, 700], ['this', 700, 900], ['is', 900, 1000], ['it.', 1000, 1300]]);
  assert.deepEqual(tidyLabels(clean, ['a', 'a', 'a', 'b', 'b', 'b', 'b']), ['a', 'a', 'a', 'b', 'b', 'b', 'b']);
});

test('planChannel: a cut the turns put mid-sentence moves to the pause next to it; tidy: false keeps the old cut', () => {
  const seg = { id: 1, startMs: 0, endMs: 2500, speakerId: 's1', text: 'Are you being badass, or like it\'s way more fun.',
    words: W([['Are', 0, 160], ['you', 160, 320], ['being', 320, 560], ['badass,', 560, 1360], ['or', 1360, 1440], ['like', 1520, 1680], ['it\'s', 2080, 2320], ['way', 2320, 2480], ['more', 2480, 2640], ['fun.', 2640, 2960]]) };
  const turns = [{ startMs: 0, endMs: 2470, speaker: 0 }, { startMs: 2470, endMs: 3000, speaker: 1 }];
  const old = planChannel({ segments: [seg], turns, tidy: false });
  assert.deepEqual(old.changes[0].parts.map((p) => p.text), ['Are you being badass, or like it\'s way', 'more fun.']);
  const tidy = planChannel({ segments: [seg], turns });
  assert.deepEqual(tidy.changes[0].parts.map((p) => p.text), ['Are you being badass, or like', 'it\'s way more fun.'], 'the 400 ms pause before "it\'s", not "way" | "more fun."');
});

// ---- live: the pure half --------------------------------------------------------------------------------------------

// A segmentation result for one window: `spans` [[fromSec, toSec, localSpeaker]] (overlapping spans = two at once).
function activity(spans) {
  const seg = new Uint8Array(FRAMES * LOCAL);
  for (let f = 0; f < FRAMES; f++) {
    const t = (f * FRAME_STEP + (FRAME_SPAN >> 1)) / RATE;
    for (const [a, b, k] of spans) if (t >= a && t < b) seg[f * LOCAL + k] = 1;
  }
  return seg;
}
const words2 = W([['Ask', 100, 300], ['not', 300, 500], ['what', 500, 800], ['you', 800, 1100], ['can', 1100, 1500], ['do.', 1500, 2400], ['Well,', 2480, 2800], ['I', 2800, 2900], ['do', 2900, 3200], ['not', 3200, 3500], ['agree.', 3500, 4600]]);
const TEXT2 = words2.map((w) => w[0]).join(' ');

test('turn split: a voice change inside an utterance cuts it at the word boundary next to the change', () => {
  const total = 4.8 * RATE;
  const wins = ts.windowsFor(total);
  assert.equal(wins.length, 1);
  const points = ts.changePoints(wins, [activity([[0.1, 2.4, 0], [2.48, 4.6, 1]])]);
  assert.equal(points.length, 1);
  assert.ok(Math.abs(points[0] / RATE - 2.44) < 0.05, `change near 2.44 s: ${points[0] / RATE}`);
  const cuts = ts.cutsAt(words2, points, 4800);
  assert.deepEqual(cuts, [6]);
  const parts = ts.partsOf({ text: TEXT2, words: words2, totalSamples: total, cuts });
  assert.deepEqual(parts.map((p) => p.text), ['Ask not what you can do.', 'Well, I do not agree.']);
  assert.equal(parts[0].from, 0);
  assert.equal(parts[1].to, total);
  assert.equal(parts[0].to, parts[1].from, 'the parts touch');
  assert.deepEqual(parts[1].words[0], ['Well,', 2480 - Math.round((parts[1].from / RATE) * 1000), 2800 - Math.round((parts[1].from / RATE) * 1000)], 'words are re-based on their part');
});

test('turn split: one voice, a short interjection, an overlap or words that do not spell the text: no cut', () => {
  const total = 4.8 * RATE;
  const wins = ts.windowsFor(total);
  assert.deepEqual(ts.changePoints(wins, [activity([[0.1, 4.6, 0]])]), [], 'one voice');
  assert.deepEqual(ts.changePoints(wins, [activity([[0.1, 4.0, 0], [4.05, 4.6, 1]])]), [], 'the second voice holds under a second');
  assert.deepEqual(ts.changePoints(wins, [activity([[0.1, 4.6, 0], [2.0, 2.3, 1]])]), [], 'a backchannel over the speaker');
  const cuts = ts.cutsAt(words2, ts.changePoints(wins, [activity([[0.1, 2.4, 0], [2.48, 4.6, 1]])]), 4800);
  assert.equal(ts.partsOf({ text: 'something else', words: words2, totalSamples: total, cuts }), null);
  // a change that would leave a part under a second (or one word) is dropped
  assert.deepEqual(ts.cutsAt(words2, [Math.round(0.45 * RATE)], 4800), []);
  assert.equal(ts.worthChecking(1.5 * RATE, words2), false, 'too short to hold two parts');
  assert.equal(ts.worthChecking(3 * RATE, words2.slice(0, 3)), false, 'too few words');
});

test('turn split: long utterances are read in overlapping windows and each change is counted once', () => {
  const total = 23 * RATE;
  const wins = ts.windowsFor(total);
  assert.ok(wins.length > 2);
  assert.equal(wins[0].from, 0);
  assert.equal(wins[wins.length - 1].to, total);
  for (let k = 1; k < wins.length; k++) assert.equal(wins[k].from, wins[k - 1].to, 'the trusted stretches tile the utterance');
  assert.equal(ts.windowAudio(new Float32Array(total).fill(0.5), wins[wins.length - 1]).length, WINDOW);
  // one change at 12.0 s, seen by every window that covers it (local speaker numbers differ per window)
  const segs = wins.map((w) => {
    const a = (12.0 * RATE - w.at) / RATE;
    return activity([[0, a - 0.05, 1], [a + 0.05, 10, 2]].filter(([x, y]) => y > 0 && x < 10).map(([x, y, k]) => [Math.max(0, x), Math.min(10, y), k]));
  });
  const points = ts.changePoints(wins, segs);
  assert.equal(points.length, 1, JSON.stringify(points));
  assert.ok(Math.abs(points[0] / RATE - 12) < 0.05);
});

// ---- live: the real worker ------------------------------------------------------------------------------------------

const models = testModels();
const skip = models && models.speakerInstalled() && models.segmentationInstalled() && models.isInstalled('parakeet-tdt-0.6b-v3') ? false : 'needs the speaker, segmentation and parakeet-tdt-0.6b-v3 models';

test('live: two real voices 80 ms apart come out as two lines, each with its own voice print; off, as one', { skip, timeout: 240000 }, async (t) => {
  const { AsrEngine } = require('../src/asr/engine');
  const { wavToPcm16 } = require('../src/audio/pcm');
  const trim = (b) => { let s = 0, e = b.length / 2; while (s < e && Math.abs(b.readInt16LE(s * 2)) < 500) s++; while (e > s && Math.abs(b.readInt16LE(e * 2 - 2)) < 500) e--; return b.subarray(s * 2, e * 2); };
  const a = trim(wavToPcm16(fs.readFileSync(path.join(models.modelDir('parakeet-tdt-0.6b-v3'), 'test_wavs', 'en.wav'))));
  const b = trim(wavToPcm16(fs.readFileSync(fixture('speech-0.wav'))));
  const pcm = Buffer.concat([Buffer.alloc(16000), a, Buffer.alloc(32 * 80), b, Buffer.alloc(64000)]);
  const handoverMs = 500 + (a.length / 32);
  const run = async (splitTurns) => {
    const engine = new AsrEngine({ segmentationModel: models.segmentationPath() });
    t.after(() => engine.stop());
    engine.configure({ embeddings: true, splitTurns });
    await engine.start(models.resolve('parakeet-tdt-0.6b-v3'), { vadPath: models.vadPath(), threads: 2, speakerModel: models.speakerPath() });
    const segs = [];
    engine.on('segment', (s) => segs.push(s));
    for (let i = 0; i < pcm.length; i += 3200) engine.feed('system', pcm.subarray(i, i + 3200));
    await engine.flush('system');
    engine.stop();
    return segs.filter((s) => s.startMs < handoverMs + 3000);
  };
  const off = await run(false);
  assert.equal(off.filter((s) => s.startMs < handoverMs && s.endMs > handoverMs).length, 1, 'without the check the reply shares the line');
  const on = await run(true);
  const [first, second] = on;
  assert.ok(on.length >= 2, JSON.stringify(on.map((s) => s.text)));
  assert.match(first.text, /your country\.$/);
  assert.match(second.text, /^Well,/);
  assert.ok(Math.abs(first.endMs - handoverMs) < 250, `cut at the handover: ${first.endMs} vs ${handoverMs}`);
  assert.equal(first.endMs, second.startMs);
  assert.ok(first.embedding && second.embedding, 'each part has its own voice print');
  assert.equal(second.words[0][0], 'Well,');
  assert.ok(second.words[0][1] < 300, 'the words of a part are relative to the part');
});
