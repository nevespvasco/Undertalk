'use strict';
// Dictation that loses nothing and shows what it hears: phrases cut at pauses (never dropped), the microphone opened before
// the engine is ready and kept a moment after the key is let go, the three ways the words reach the focused app, and the
// live text and loudness for the indicator.
// (Audio is never handed to assert.equal / deepEqual here: a failed comparison of a large Buffer makes node build a diff of
// hundreds of megabytes. Lengths and counts are compared instead.)
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { PhraseCutter } = require('../src/dictation/phrases');
const { Dictation, typedUpTo } = require('../src/dictation/dictation');

const RATE = 16000;
// speech: a 300 Hz tone, whose loudness says who is "speaking" (a, b, c); pause: near silence (a little noise)
const AMP = { a: 6000, b: 4500, c: 3000 };
const tone = (ms, amp = AMP.a) => { const n = Math.round((ms / 1000) * RATE); const b = Buffer.alloc(n * 2); for (let i = 0; i < n; i++) b.writeInt16LE(Math.round(amp * Math.sin((2 * Math.PI * 300 * i) / RATE)), i * 2); return b; };
const voice = (who, ms) => tone(ms, AMP[who]);
const quiet = (ms) => { const n = Math.round((ms / 1000) * RATE); const b = Buffer.alloc(n * 2); for (let i = 0; i < n; i++) b.writeInt16LE(((i * 7919) % 41) - 20, i * 2); return b; };
const ms = (buf) => Math.round((buf.length / 2 / RATE) * 1000);
// feed in uneven chunks, like a microphone does
function feed(cutter, audio) { const out = []; for (let i = 0; i < audio.length; i += 2 * 1237) out.push(...cutter.push(audio.subarray(i, i + 2 * 1237))); return out; }

test('phrases: a pause after speech ends a phrase; what is left comes out on flush', () => {
  const c = new PhraseCutter();
  const got = feed(c, Buffer.concat([quiet(400), tone(1200), quiet(800), tone(900), quiet(150)]));
  assert.equal(got.length, 1, 'one pause, one phrase');
  assert.ok(ms(got[0]) >= 1600 && ms(got[0]) < 2600, `the first phrase is the lead-in and the first stretch of speech (${ms(got[0])} ms)`);
  const rest = c.flush();
  assert.ok(rest !== null && ms(rest) >= 900, 'the second stretch comes out when the person stops');
});

test('phrases: nothing is ever thrown away, whatever is taken for speech', () => {
  const audio = Buffer.concat([quiet(6000), tone(800), quiet(700), tone(300, 120), quiet(900), tone(1500), quiet(200)]);
  const c = new PhraseCutter();
  const got = feed(c, audio);
  const rest = c.flush();
  const total = got.reduce((n, p) => n + p.length, 0) + (rest ? rest.length : 0);
  assert.equal(total, audio.length, 'every sample is in one phrase or the next');
  assert.ok(ms(got[0]) >= 6800, `a long silence before speaking stays with the speech that follows it (${ms(got[0])} ms)`);
  // silence alone is still audio: it comes out, marked as holding no speech
  const s = new PhraseCutter();
  assert.equal(feed(s, quiet(5000)).length, 0);
  const left = s.flush();
  assert.equal(ms(left), 5000);
  assert.equal(left.speechMs, 0);
  assert.equal(new PhraseCutter().flush(), null, 'no audio at all: nothing');
});

test('phrases: a long stretch is cut at a short dip, at the hard limit, or while nothing is being said', () => {
  const c = new PhraseCutter();
  assert.equal(feed(c, Buffer.concat([tone(9500), quiet(250), tone(1000)])).length, 1, 'cut at the short dip after the soft limit');
  const c2 = new PhraseCutter();
  const got2 = feed(c2, tone(20000));
  assert.equal(got2.length, 1, 'cut at the hard limit even with no dip at all');
  assert.ok(Math.abs(ms(got2[0]) - 18000) < 100);
  const c3 = new PhraseCutter();
  const got3 = feed(c3, quiet(9500));
  assert.equal(got3.length, 1, 'a long quiet stretch is closed, so speech never begins right before a limit');
  assert.equal(got3[0].speechMs, 0);
});

// ---- Dictation with a fake microphone, engine and platform ----
// The fake engine "hears" one word for every 300 ms of audio, named after who is speaking (the loudness): a1 a2 a3…
// So a longer take always reads as more words, and reading a phrase again says the same words plus the new ones.
const peakOf = (pcm) => { let peak = 0; for (let i = 0; i + 1 < pcm.length; i += 32) peak = Math.max(peak, Math.abs(pcm.readInt16LE(i))); return peak; };
function hears(pcm) {
  const peak = peakOf(pcm);
  const who = Object.keys(AMP).find((k) => Math.abs(AMP[k] - peak) < 700);
  if (!who) return '';
  return Array.from({ length: Math.floor(ms(pcm) / 300) }, (_, i) => `${who}${i + 1}`).join(' ');
}

function rig({ paste = true, cfg = {}, readings = null, tailMs = 0, engineStart = async () => {} } = {}) {
  const mic = new EventEmitter(); mic.start = () => {}; mic.stop = () => {};
  const pasted = [];
  let clip = 'what was on the clipboard';
  let n = 0;
  const platform = {
    capture: { mic: 'native' },
    createMicSource: (o) => { mic.opts = o; return mic; },
    clipboard: { read: async () => clip, write: async (t) => { clip = t; return true; } },
    paste: async (text) => { clip = text; if (!paste) return { ok: false, method: 'clipboard', reason: 'no keystrokes here' }; pasted.push(text); return { ok: true, method: 'xtest' }; },
    activeWindowTitle: async () => 'Notes',
  };
  const saved = [];
  const settings = { all: () => ({ asrModel: 'm' }), get: () => ({ autoPaste: true, history: true, ...cfg }) };
  // readings: what the recognizer says each time it is asked, in order (the last one again after that); else hears()
  // (audio with no voice in it reads as nothing, as with the real one)
  const engine = { start: engineStart, transcribe: async (pcm) => { await new Promise((r) => setTimeout(r, 3)); if (!readings) return hears(pcm); if (peakOf(pcm) < 1000) return ''; n++; return readings[n - 1] ?? readings.at(-1); } };
  const events = [];
  let clock = 0;
  const d = new Dictation({ now: () => clock, tailMs, platform, engine, models: { resolve: () => ({ id: 'm' }), vadPath: () => '' }, settings, bus: { publish: (t, data) => events.push([t, data]) }, history: { add: (x) => { saved.push(x); return { id: 1 }; } } });
  const settle = () => new Promise((r) => setTimeout(r, 40));
  const say = (audio) => { clock += ms(audio); mic.emit('pcm', audio); };   // the clock moves with the audio
  const partials = () => events.filter(([t]) => t === 'dictation.partial').map(([, x]) => x.text);
  return { d, mic, say, pasted, saved, events, partials, clip: () => clip, settle };
}

test('dictation: by default each phrase is typed when it ends, at a pause, while the person keeps the key down', async () => {
  const { d, mic, say, pasted, saved, clip, settle } = rig();
  await d.start();
  assert.equal(mic.opts.lowLatency, true, 'the microphone is asked to start at once and deliver in small pieces');
  say(Buffer.concat([voice('a', 1000), quiet(700)]));
  await settle();
  assert.equal(pasted.length, 1, 'typed while still listening');
  assert.match(pasted[0], /^a1 a2 a3/);
  assert.equal(d.state, 'listening');
  say(Buffer.concat([voice('b', 900), quiet(700)]));
  await settle();
  assert.equal(pasted.length, 2);
  assert.match(pasted[1], /^ b1 b2/, 'the next phrase with a space before it');
  say(voice('c', 700));
  const r = await d.stop();
  assert.equal(pasted.length, 3, 'letting go only adds the last phrase');
  assert.match(pasted[2], /^ c1 c2/);
  assert.equal(r.text, pasted.join(''));
  assert.equal(saved.length, 1, 'the whole dictation is kept once');
  assert.equal(saved[0].text, r.text);
  assert.equal(saved[0].pasted, true);
  await new Promise((res) => setTimeout(res, 450));
  assert.equal(clip(), 'what was on the clipboard', 'the clipboard is given back afterwards');
});

test('dictation: what is being said shows up as live text and loudness, before anything is typed', async () => {
  const { d, say, pasted, partials, settle } = rig();
  const levels = [];
  d.on('level', (v) => levels.push(v));
  await d.start();
  say(voice('a', 700)); await settle();
  say(voice('a', 400)); await settle();
  assert.deepEqual(pasted, [], 'the phrase is not over: nothing typed yet');
  assert.ok(partials().length >= 1, 'but the indicator already has its words');
  assert.match(partials().at(-1), /^a1 a2/);
  assert.ok(levels.length >= 1 && levels.every((v) => v >= 0 && v <= 1), 'loudness between 0 and 1');
  assert.ok(Math.max(...levels) > 0.5, 'and it follows the voice');
  d.cancel();
  // a quiet microphone (a soft voice at a twentieth of the loudness) still fills the meter: it is measured against the room
  const q = rig();
  const soft = [];
  q.d.on('level', (v) => soft.push(v));
  await q.d.start();
  q.say(quiet(300)); await q.settle();
  for (let i = 0; i < 6; i++) { q.say(tone(100, 300)); await q.settle(); }
  assert.ok(Math.max(...soft) > 0.5, `a soft voice moves the bars too (${Math.max(...soft).toFixed(2)})`);
  q.say(quiet(100)); await q.settle();
  assert.ok(soft.at(-1) < 0.15, 'and silence brings them back down');
  q.d.cancel();
});

test('dictation: the microphone does not wait for the engine, so nothing said meanwhile is lost', async () => {
  let ready;
  const { d, say, pasted, settle } = rig({ engineStart: () => new Promise((r) => { ready = r; }) });
  assert.equal((await d.start()).state, 'listening', 'listening at once, with the engine still loading');
  say(Buffer.concat([voice('a', 1200), quiet(700)]));
  await settle();
  assert.deepEqual(pasted, [], 'nothing can be read yet');
  ready();
  await settle();
  assert.equal(pasted.length, 1, 'what was said while it loaded is read as soon as it is ready');
  assert.match(pasted[0], /^a1 a2 a3 a4/);
  await d.stop();
});

test('dictation: the microphone stays open a moment after the key is let go (the end of the last word)', async () => {
  const { d, mic, say, pasted } = rig({ tailMs: 60 });
  await d.start();
  say(voice('a', 900));
  const stopping = d.stop();
  setTimeout(() => mic.emit('pcm', voice('a', 600)), 15);   // still arriving from the microphone
  const r = await stopping;
  assert.match(r.text, /a5$/, `900 ms + 600 ms that came after the key was let go: five words (${r.text})`);
  assert.equal(pasted.length, 1);
});

test('dictation: "when I stop" types everything once at the end', async () => {
  const { d, say, pasted, settle } = rig({ cfg: { typing: 'end' } });
  await d.start();
  say(Buffer.concat([voice('a', 1000), quiet(700), voice('b', 900)]));
  await settle();
  assert.deepEqual(pasted, [], 'nothing while talking');
  const r = await d.stop();
  assert.equal(pasted.length, 1, 'one paste');
  assert.match(r.text, /^a1 a2 a3.* b1 b2/);
  assert.equal(pasted[0], r.text);
});

test('dictation: where nothing can be typed, or with auto-paste off, the whole text ends up on the clipboard', async () => {
  const a = rig({ paste: false });
  await a.d.start();
  a.say(Buffer.concat([voice('a', 1000), quiet(700), voice('b', 900)]));
  const r = await a.d.stop();
  assert.match(r.text, /^a1 a2 a3.* b1 b2/);
  assert.equal(r.paste.ok, false);
  assert.equal(a.clip(), r.text);
  const b = rig({ cfg: { autoPaste: false } });
  await b.d.start();
  b.say(voice('a', 900));
  const r2 = await b.d.stop();
  assert.deepEqual(b.pasted, []);
  assert.equal(b.clip(), r2.text);
  assert.equal(r2.paste, null, 'not a failure: it was asked for');
});

test('dictation: a cancel drops what was still being read, and a take with nothing in it is skipped', async () => {
  const { d, say, pasted, settle } = rig();
  await d.start();
  say(Buffer.concat([voice('a', 1000), quiet(700)]));
  d.cancel();
  await settle();
  assert.deepEqual(pasted, []);
  assert.equal(d.state, 'idle');
  await d.start();
  assert.equal((await d.stop()).skipped, 'too short');
});

// ---- "as I speak": words typed before the phrase is over ----

test('dictation, as I speak: words are typed while the person is still talking, before any pause', async () => {
  const { d, say, pasted, saved, settle } = rig({ cfg: { typing: 'words' }, readings: ['hello', 'hello there my', 'Hello there my friend how', 'Hello there, my friend how are you.'] });
  await d.start();
  say(tone(700)); await settle();
  assert.deepEqual(pasted, [], 'one reading alone types nothing: it may still change');
  say(tone(300)); await settle();
  assert.deepEqual(pasted, ['hello'], 'what two readings agree on, but never the last word');
  say(tone(300)); await settle();
  assert.deepEqual(pasted, ['hello', ' there my'], 'more words, mid-phrase, with no pause yet');
  assert.equal(d.state, 'listening');
  say(quiet(700)); await settle();
  assert.deepEqual(pasted, ['hello', ' there my', ' friend how are you.'], 'the pause types only what was not typed yet');
  const r = await d.stop();
  assert.equal(r.text, 'hello there my friend how are you.');
  assert.equal(saved.length, 1);
});

test('dictation, as I speak: a reading that splits or joins a word does not type anything twice', async () => {
  assert.equal(typedUpTo(['anymore,', 'observed', 'Phoebe,', 'turning'], 'it any more, observed Phoebe, turning away her eyes.'.split(' ')), 6, 'found by the last words typed ("turning" is the 6th word here), not by counting the 4 typed');
  assert.equal(typedUpTo([], ['a', 'b']), 0);
  assert.equal(typedUpTo(['one', 'two'], ['One,', 'two', 'three']), 2, 'capitals and commas do not matter');
  assert.equal(typedUpTo(['x', 'y', 'z'], ['q']), 1, 'nothing in common: by the count, within what there is');
  const { d, say, pasted, settle } = rig({ cfg: { typing: 'words' }, readings: ['see it anymore observed', 'see it anymore observed Phoebe turning', 'See it any more, observed Phoebe, turning away.'] });
  await d.start();
  say(tone(700)); await settle();
  say(tone(300)); await settle();
  assert.deepEqual(pasted, ['see it anymore observed']);
  say(quiet(700)); await settle();
  assert.deepEqual(pasted, ['see it anymore observed', ' Phoebe, turning away.']);
  await d.stop();
});

test('dictation, as I speak: letting go mid-phrase keeps what was typed and adds the rest once', async () => {
  const { d, say, pasted, settle } = rig({ cfg: { typing: 'words' }, readings: ['one two', 'one two three', 'One two three four.'] });
  await d.start();
  say(tone(700)); await settle();
  say(tone(300)); await settle();
  assert.deepEqual(pasted, ['one two']);
  const r = await d.stop();
  assert.deepEqual(pasted, ['one two', ' three four.']);
  assert.equal(r.text, 'one two three four.');
});

test('the meter moves with a loud voice too: its scale follows the speaker instead of sitting at the top', () => {
  // A microphone where speech is ~50 dB above the room (noise 10, syllables between 2500 and 8000): on a fixed 30 dB scale every
  // update was 1.00 and the indicator's bars stood still at full height for as long as the person spoke.
  const { PhraseCutter } = require('../src/dictation/phrases');
  const tone = (amp, ms) => { const b = Buffer.alloc(Math.round(ms * 32)); for (let i = 0; i < b.length; i += 2) b.writeInt16LE(Math.round(amp * Math.sin(i / 2 / 3)), i); return b; };
  const T = { cutter: new PhraseCutter(), levelAt: 0, peak: 0 };
  const out = []; let clock = 1e12; const realNow = Date.now;
  Date.now = () => clock;
  try {
    const feed = (buf) => { for (let i = 0; i < buf.length; i += 320) { const b = buf.subarray(i, i + 320); T.cutter.push(b); clock += 10; Dictation.prototype.meter.call({ emit: (n, v) => out.push(v) }, T, b); } };
    feed(tone(14, 1000));                                             // the room
    const quiet = out.length;
    for (let i = 0; i < 12; i++) { feed(tone(8000, 150)); feed(tone(2500, 150)); }   // loud and softer syllables
    const speech = out.slice(quiet + 2);
    assert.ok(out.slice(0, quiet).every((v) => v < 0.1), 'the room alone shows nothing');
    assert.ok(Math.max(...speech) > 0.95, 'the loudest syllables reach the top');
    assert.ok(speech.filter((v) => v >= 0.98).length < speech.length * 0.7, 'but it does not sit there');
    assert.ok(Math.min(...speech) < 0.75 && Math.min(...speech) > 0.3, `softer syllables show lower, not silent (${Math.min(...speech).toFixed(2)})`);
    assert.ok(speech.every((v) => v >= 0 && v <= 1));
  } finally { Date.now = realNow; }
});

test('a minute of talking does not turn the voice into "the room": soft syllables stay speech and the meter keeps moving', () => {
  // Measured on a real take: the room at 19, the voice between 80 and 500, the person talking from the first instant. The room
  // estimate followed everything under the speech threshold, soft syllables included, and sat at 100-300: half of the meter's
  // readings were zero and soft speech counted as a pause.
  const { PhraseCutter } = require('../src/dictation/phrases');
  const tone = (amp, ms) => { const b = Buffer.alloc(Math.round(ms * 32)); for (let i = 0; i < b.length; i += 2) b.writeInt16LE(Math.round(amp * Math.sin(i / 2 / 3)), i); return b; };
  const T = { cutter: new PhraseCutter(), levelAt: 0, peak: 0 };
  const levels = []; let cuts = 0, clock = 1e12, worstRoom = 0; const realNow = Date.now;
  Date.now = () => clock;
  try {
    const feed = (buf) => { for (let i = 0; i < buf.length; i += 320) { const b = buf.subarray(i, i + 320); cuts += T.cutter.push(b).length; clock += 10; Dictation.prototype.meter.call({ emit: (n, v) => { if (n === 'level') levels.push(v); } }, T, b); } };
    for (let i = 0; i < 120; i++) {                     // one minute: loud, medium and soft syllables, a breath of room between words
      feed(tone(700, 180)); feed(tone(350, 150)); feed(tone(110, 120)); feed(tone(27, 60));
      if (i > 3) worstRoom = Math.max(worstRoom, T.cutter.floor);
    }
    assert.ok(worstRoom < 60, `the room estimate stays near the room (19), whatever is said: ${worstRoom.toFixed(0)}`);
    const late = levels.slice(-600);                    // the last twenty seconds
    assert.ok(late.reduce((a, b) => a + b, 0) / late.length > 0.3, 'the meter still follows the voice at the end');
    assert.ok(late.filter((v) => v === 0).length < late.length * 0.3, 'and is not silent while the person talks');
    assert.ok(cuts <= 7, `no pause is invented in unbroken speech (only the long-phrase limit cuts): ${cuts}`);
    feed(tone(27, 700));                                // a real pause
    assert.ok(T.cutter.quietMs >= 500 || cuts > 0, 'and a real pause is still heard as one');
  } finally { Date.now = realNow; }
});

test('silence is not read: the recognizer invents a word for it ("Yeah."), and it used to be typed', async () => {
  // Measured on a real take: the 1.9 s of room after the last sentence, with no speech in it, came back as "Yeah." and was typed.
  const invents = { start: async () => {}, transcribe: async (pcm) => (peakOf(pcm) < 1000 ? 'Yeah.' : 'olá mundo') };
  const r = rig();
  r.d.engine = invents;
  await r.d.start();
  r.say(quiet(300)); r.say(tone(1200)); r.say(quiet(700));   // a sentence and the pause that ends it
  r.say(quiet(2500));                                         // the key is still held, nothing is said
  await r.settle();
  const out = await r.d.finish();
  assert.equal(out.text, 'olá mundo', 'only what was said');
  assert.ok(!r.pasted.join(' ').includes('Yeah'), `nothing invented was typed: ${JSON.stringify(r.pasted)}`);
  // a take with nothing but the room in it gives nothing
  const s = rig();
  s.d.engine = invents;
  await s.d.start();
  s.say(quiet(3000));
  const none = await s.d.finish();
  assert.equal(none.text, '');
  assert.deepEqual(s.pasted, []);
});

test('what counts as silence is judged against the room, so a very quiet microphone is still read', async () => {
  // a voice at rms 64, under the cutter's absolute speech threshold (80), in a room at 12: it stands out of the room five times over
  const r = rig();
  r.d.engine = { start: async () => {}, transcribe: async (pcm) => (peakOf(pcm) > 60 ? 'baixinho' : 'Yeah.') };
  await r.d.start();
  r.say(quiet(400)); r.say(tone(1200, 90)); r.say(quiet(300));
  const out = await r.d.finish();
  assert.equal(out.text, 'baixinho', 'the whole take is read, as before');
  // and until the room has been heard at all, nothing is called silence
  const c = new PhraseCutter();
  feed(c, tone(900, 300));
  assert.equal(c.flush().voiceMs, Infinity, 'talking from the first instant: no room to compare with yet');
  const c2 = new PhraseCutter();
  feed(c2, quiet(5000));
  assert.ok(c2.flush().voiceMs < 100, 'the room alone: nothing stands out');
});

test('dictation, as I speak: a last reading that comes back shorter than what was typed does not lose the words after it', async () => {
  // seen on a real take: "Correlação de zero. Oitenta e" was typed from two agreeing readings, then the phrase's last reading
  // said only "Correlação de zero." and the "nove" never arrived
  const { d, say, pasted, settle } = rig({ cfg: { typing: 'words' }, readings: ['correlação de', 'correlação de zero oitenta e nove', 'Correlação de zero. Oitenta e nove.', 'Correlação de zero.'] });
  await d.start();
  say(tone(700)); await settle();
  say(tone(300)); await settle();
  say(tone(300)); await settle();
  say(quiet(700)); await settle();
  const r = await d.stop();
  assert.equal(r.text.replace(/[.,]/g, '').toLowerCase().replace(/\s+/g, ' '), 'correlação de zero oitenta e nove', `all that was said: ${JSON.stringify(pasted)}`);
  assert.ok(!/Correlação de zero\. ?Correlação/i.test(pasted.join('')), 'and nothing twice');
});

test('typedUpTo: strict says when the typed words are not in the reading at all', () => {
  assert.equal(typedUpTo(['a', 'b', 'c'], ['x', 'y'], true), -1);
  assert.equal(typedUpTo(['a', 'b', 'c'], ['a', 'b', 'c', 'd'], true), 3);
  assert.equal(typedUpTo([], ['x'], true), 0);
});
