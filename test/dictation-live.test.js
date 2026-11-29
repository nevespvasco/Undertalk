'use strict';
// "Type as I speak": phrases are cut at pauses and typed while the person keeps talking.
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { PhraseCutter } = require('../src/dictation/phrases');
const { Dictation } = require('../src/dictation/dictation');

const RATE = 16000;
// speech: a 300 Hz tone; pause: near silence (a little noise)
const tone = (ms, amp = 6000) => { const n = Math.round((ms / 1000) * RATE); const b = Buffer.alloc(n * 2); for (let i = 0; i < n; i++) b.writeInt16LE(Math.round(amp * Math.sin((2 * Math.PI * 300 * i) / RATE)), i * 2); return b; };
const quiet = (ms) => { const n = Math.round((ms / 1000) * RATE); const b = Buffer.alloc(n * 2); for (let i = 0; i < n; i++) b.writeInt16LE(((i * 7919) % 41) - 20, i * 2); return b; };
const ms = (buf) => Math.round((buf.length / 2 / RATE) * 1000);
// feed in uneven chunks, like a microphone does
function feed(cutter, audio) { const out = []; for (let i = 0; i < audio.length; i += 2 * 1237) out.push(...cutter.push(audio.subarray(i, i + 2 * 1237))); return out; }

test('phrases: a pause after speech ends a phrase; what is left comes out on flush', () => {
  const c = new PhraseCutter();
  const got = feed(c, Buffer.concat([quiet(400), tone(1200), quiet(800), tone(900), quiet(150)]));
  assert.equal(got.length, 1, 'one pause, one phrase');
  assert.ok(ms(got[0]) >= 1200 && ms(got[0]) < 2600, `the first phrase is the first stretch of speech (${ms(got[0])} ms)`);
  const rest = c.flush();
  assert.ok(rest && ms(rest) >= 900, 'the second stretch comes out when the person stops');
});

test('phrases: silence alone is never a phrase, and a long silence before speaking is not sent', () => {
  const c = new PhraseCutter();
  assert.deepEqual(feed(c, quiet(5000)), []);
  assert.equal(c.flush(), null);
  const c2 = new PhraseCutter();
  feed(c2, Buffer.concat([quiet(6000), tone(800)]));
  const rest = c2.flush();
  assert.ok(ms(rest) < 1400, `only a short lead-in is kept before the speech (${ms(rest)} ms)`);
});

test('phrases: a long stretch without a real pause is cut at a short dip, or at the hard limit', () => {
  const c = new PhraseCutter();
  const got = feed(c, Buffer.concat([tone(9500), quiet(250), tone(1000)]));
  assert.equal(got.length, 1, 'cut at the short dip after the soft limit');
  const c2 = new PhraseCutter();
  const got2 = feed(c2, tone(20000));
  assert.equal(got2.length, 1, 'cut at the hard limit even with no dip at all');
  assert.ok(Math.abs(ms(got2[0]) - 18000) < 100);
});

// ---- Dictation with a fake microphone, engine and platform ----
function rig({ paste = true, live = true } = {}) {
  const mic = new EventEmitter(); mic.start = () => {}; mic.stop = () => {};
  const pasted = [];
  let clip = 'what was on the clipboard';
  let n = 0;
  const platform = {
    capture: { mic: 'native' },
    createMicSource: () => mic,
    clipboard: { read: async () => clip, write: async (t) => { clip = t; return true; } },
    paste: async (text) => { clip = text; if (!paste) return { ok: false, method: 'clipboard', reason: 'no keystrokes here' }; pasted.push(text); return { ok: true, method: 'xtest' }; },
    activeWindowTitle: async () => 'Notes',
  };
  const saved = [];
  const settings = { all: () => ({ asrModel: 'm' }), get: () => ({ autoPaste: true, history: true, live }) };
  const engine = { start: async () => {}, transcribe: async () => { n++; await new Promise((r) => setTimeout(r, 5)); return ` phrase ${n} `; } };
  const events = [];
  let clock = 0;
  const d = new Dictation({ now: () => clock, platform, engine, models: { resolve: () => ({ id: 'm' }), vadPath: () => '' }, settings, bus: { publish: (t, data) => events.push([t, data]) }, history: { add: (x) => { saved.push(x); return { id: 1 }; } } });
  const settle = () => new Promise((r) => setTimeout(r, 40));
  const say = (audio) => { clock += ms(audio); mic.emit('pcm', audio); };   // the clock moves with the audio
  return { d, mic, say, pasted, saved, events, clip: () => clip, settle };
}

test('dictation: each phrase is typed as soon as the person pauses, before they stop', async () => {
  const { d, say, pasted, saved, clip, settle } = rig();
  await d.start();
  say(Buffer.concat([tone(1000), quiet(700)]));
  await settle();
  assert.deepEqual(pasted, ['phrase 1'], 'typed while still listening');
  assert.equal(d.state, 'listening');
  say(Buffer.concat([tone(800), quiet(700)]));
  await settle();
  assert.deepEqual(pasted, ['phrase 1', ' phrase 2'], 'the next phrase with a space before it');
  say(tone(600));
  const r = await d.stop();
  assert.deepEqual(pasted, ['phrase 1', ' phrase 2', ' phrase 3'], 'letting go only adds the last phrase');
  assert.equal(r.text, 'phrase 1 phrase 2 phrase 3');
  assert.equal(saved[0].text, 'phrase 1 phrase 2 phrase 3', 'the whole dictation is kept once');
  assert.equal(saved[0].pasted, true);
  await new Promise((res) => setTimeout(res, 450));
  assert.equal(clip(), 'what was on the clipboard', 'the clipboard is given back afterwards');
});

test('dictation: where nothing can be typed, the whole text ends up on the clipboard', async () => {
  const { d, say, clip } = rig({ paste: false });
  await d.start();
  say(Buffer.concat([tone(1000), quiet(700), tone(800)]));
  const r = await d.stop();
  assert.equal(r.text, 'phrase 1 phrase 2');
  assert.equal(r.paste.ok, false);
  assert.equal(clip(), 'phrase 1 phrase 2');
});

test('dictation: a cancel drops what was still being transcribed', async () => {
  const { d, say, pasted, settle } = rig();
  await d.start();
  say(Buffer.concat([tone(1000), quiet(700)]));
  d.cancel();
  await settle();
  assert.deepEqual(pasted, []);
  assert.equal(d.state, 'idle');
});

test('dictation: with "type as I speak" off, everything is typed once at the end', async () => {
  const { d, say, pasted, settle } = rig({ live: false });
  await d.start();
  say(Buffer.concat([tone(1000), quiet(700), tone(800)]));
  await settle();
  assert.deepEqual(pasted, []);
  const r = await d.stop();
  assert.deepEqual(pasted, ['phrase 1']);
  assert.equal(r.text, 'phrase 1');
});

test('dictation: a microphone too quiet for any phrase to be heard still gets the whole take typed at the end', async () => {
  const { d, say, pasted, settle } = rig();
  await d.start();
  say(Buffer.concat([tone(1500, 150), quiet(700), tone(1200, 150)]));   // below what counts as speech
  await settle();
  assert.deepEqual(pasted, [], 'nothing typed while listening');
  const r = await d.stop();
  assert.equal(r.text, 'phrase 1');
  assert.deepEqual(pasted, ['phrase 1'], 'the whole take, once');
});
