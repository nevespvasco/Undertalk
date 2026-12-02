'use strict';
// Capture an idea by voice (specs/idea-voice-capture/spec.md): a second dictation shortcut whose take is saved to Ideas instead of
// being typed. Same engine, microphone and rules as dictation (the microphone opens before the engine is ready, nothing said is
// lost, the tail is kept); only where the text goes differs. Audio is the same synthetic tones the dictation tests use.
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { Dictation } = require('../src/dictation/dictation');
const { HoldController } = require('../src/dictation/hold');
const { Ideas } = require('../src/brain/ideas');
const { accessFor } = require('./helpers');

const RATE = 16000;
const tone = (ms, amp = 6000) => { const n = Math.round((ms / 1000) * RATE); const b = Buffer.alloc(n * 2); for (let i = 0; i < n; i++) b.writeInt16LE(Math.round(amp * Math.sin((2 * Math.PI * 300 * i) / RATE)), i * 2); return b; };
const quiet = (ms) => { const n = Math.round((ms / 1000) * RATE); const b = Buffer.alloc(n * 2); for (let i = 0; i < n; i++) b.writeInt16LE(((i * 7919) % 41) - 20, i * 2); return b; };
const ms = (buf) => Math.round((buf.length / 2 / RATE) * 1000);
const hears = (pcm) => Array.from({ length: Math.floor(ms(pcm) / 300) }, (_, i) => `w${i + 1}`).join(' ');

function rig({ cfg = {}, engineStart = async () => {} } = {}) {
  const mic = new EventEmitter(); mic.start = () => {}; mic.stop = () => {};
  const pasted = [], asked = { title: 0 };
  const platform = {
    capture: { mic: 'native' }, createMicSource: () => mic,
    clipboard: { read: async () => 'clip', write: async () => true },
    paste: async (text) => { pasted.push(text); return { ok: true, method: 'xtest' }; },
    activeWindowTitle: async () => { asked.title++; return 'Roadmap - Firefox'; },
  };
  const saved = [], ideas = [];
  const settings = { all: () => ({ asrModel: 'm' }), get: () => ({ autoPaste: true, history: true, ...cfg }) };
  const engine = { start: engineStart, transcribe: async (pcm) => { await new Promise((r) => setTimeout(r, 3)); return hears(pcm); } };
  const events = [];
  let clock = 0;
  const d = new Dictation({
    now: () => clock, tailMs: 0, platform, engine, models: { resolve: () => ({ id: 'm' }), vadPath: () => '' }, settings,
    bus: { publish: (t, data) => events.push([t, data]) }, history: { add: (x) => { saved.push(x); return { id: 1 }; } },
    ideas: { add: (x) => { const i = { id: `id_${ideas.length + 1}`, ...x }; ideas.push(i); return i; }, remove: (id) => { const n = ideas.findIndex((i) => i.id === id); if (n >= 0) ideas.splice(n, 1); return n >= 0; } },
  });
  const settle = () => new Promise((r) => setTimeout(r, 40));
  const say = (audio) => { clock += ms(audio); mic.emit('pcm', audio); };
  return { d, mic, say, pasted, saved, ideas, events, asked, settle };
}

test('an idea take is saved as a voice idea and nothing is typed, copied or kept in Dictations', async () => {
  const { d, say, pasted, saved, ideas, events, settle } = rig();
  const idea = d.as('idea');
  await idea.start();
  say(Buffer.concat([tone(1000), quiet(700)]));
  await settle();
  assert.deepEqual(pasted, [], 'not typed while talking');
  say(tone(900));
  const r = await idea.stop();
  assert.deepEqual(pasted, [], 'nor at the end');
  assert.equal(saved.length, 0, 'it is not a dictation: Dictations does not list it');
  assert.equal(ideas.length, 1);
  assert.equal(ideas[0].origin, 'voice');
  assert.equal(ideas[0].text, r.text);
  assert.match(r.text, /^w1 w2 w3.* w1 w2/);
  assert.equal(r.idea.id, ideas[0].id);
  const ev = events.find(([t]) => t === 'dictation.idea');
  assert.equal(ev[1].id, ideas[0].id, 'the app is told, so it can show the text with Undo');
  assert.equal(events.some(([t]) => t === 'dictation.result'), false, 'no "dictated" toast for an idea');
  assert.equal(d.state, 'idle');
});

test('the active window is asked for, and saved with the idea, only when the person allowed it', async () => {
  const off = rig();
  await off.d.as('idea').start();
  off.say(tone(1200));
  await off.d.as('idea').stop();
  assert.equal(off.asked.title, 0, 'not even asked');
  assert.equal(off.ideas[0].sourceApp ?? '', '');
  const on = rig({ cfg: { ideaSaveApp: true } });
  await on.d.as('idea').start();
  on.say(tone(1200));
  await on.d.as('idea').stop();
  assert.equal(on.ideas[0].sourceApp, 'Roadmap - Firefox');
});

test('same reliability as dictation: the microphone does not wait for the engine and the tail is kept', async () => {
  let ready;
  const r = rig({ engineStart: () => new Promise((res) => { ready = res; }) });
  assert.equal((await r.d.as('idea').start()).state, 'listening', 'listening at once, with the engine still loading');
  r.say(Buffer.concat([tone(1200), quiet(700)]));
  await r.settle();
  ready();
  r.d.tailMs = 60;
  const stopping = r.d.as('idea').stop();
  setTimeout(() => r.mic.emit('pcm', tone(600)), 15);
  const out = await stopping;
  assert.match(out.text, /w1 w2 w3 w4/, 'what was said while the engine loaded is kept');
  assert.equal(r.ideas.length, 1);
});

test('nothing said, nothing saved; Escape drops the take', async () => {
  const a = rig();
  await a.d.as('idea').start();
  a.say(quiet(200));
  const r = await a.d.as('idea').stop();
  assert.equal(r.text, '');
  assert.equal(a.ideas.length, 0);
  const b = rig();
  await b.d.as('idea').start();
  b.say(tone(1200));
  b.d.as('idea').cancel();
  assert.equal(b.ideas.length, 0);
  assert.equal(b.d.state, 'idle');
});

test('the idea key never ends a dictation that is running, and the dictation key never ends an idea', async () => {
  const { d, say, pasted, ideas } = rig();
  await d.start();
  say(tone(1200));
  assert.deepEqual(await d.as('idea').stop(), { state: 'listening' }, 'the idea key does nothing to a dictation');
  assert.deepEqual(await d.as('idea').start(), { state: 'listening' }, 'and cannot start while one runs');
  await d.stop();
  assert.equal(pasted.length, 1, 'the dictation went on to type');
  assert.equal(ideas.length, 0);
  await d.as('idea').start();
  say(tone(1200));
  const r = await d.stop();
  assert.equal(r.state, 'listening', 'a dictation key release does not end an idea take');
  await d.as('idea').stop();
  assert.equal(ideas.length, 1);
});

test('the hold controller drives an idea take the same way (hold, and Escape)', async () => {
  const { d, say, ideas } = rig();
  let clock = 0;
  const c = new HoldController({ dictation: d.as('idea'), codes: { key: [65], mods: [[37]], cancel: [9] }, now: () => clock, setTimer: () => ({}), clearTimer: () => {} });
  c.onKey({ down: true, code: 37 }); c.onKey({ down: true, code: 65 });
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(d.state, 'listening');
  say(tone(1500));
  clock = 1500;
  c.onKey({ down: false, code: 65 });
  await new Promise((r) => setTimeout(r, 120));
  assert.equal(ideas.length, 1);
});

test('the real Ideas store: origin voice, the window title and Undo (remove)', async () => {
  const db = require('../src/core/db').open(':memory:');
  const items = new (require('../src/items/store').ItemStore)(db);
  const store = new Ideas({ db, projects: { get: () => null }, knowledge: null, items, access: accessFor(db, { items }) });
  const i = store.add({ text: 'Offline mode', origin: 'voice', sourceApp: 'Roadmap - Firefox' });
  assert.equal(i.origin, 'voice');
  assert.equal(i.sourceApp, 'Roadmap - Firefox');
  assert.equal(store.add({ text: 'plain' }).sourceApp, '', 'typed ideas have none');
  assert.equal(store.remove(i.id), true);
});

test('settings: the idea shortcut is off until set, the window title is off until allowed, bad values are corrected', async (t) => {
  const fs = require('node:fs');
  const { createApp } = require('../src/server/app');
  const { tmpDir } = require('./helpers');
  const dataDir = tmpDir('wb-idea-voice-');
  const platform = { id: 'fake', session: 'test', capture: { mic: 'renderer', system: 'renderer' }, async capabilities() { return { platform: 'fake', notes: [] }; }, async listMics() { return []; }, createMicSource() { return null; }, async createSystemSource() { return null; }, async micActivity() { return { supported: false, active: false, apps: [] }; }, async paste() { return { ok: false }; }, clipboard: null };
  const app = createApp({ dataDir, platform, version: 'test' });
  t.after(() => { app.close(); fs.rmSync(dataDir, { recursive: true, force: true }); });
  await app.ready;
  await app.runner.stop();
  const d = app.settings.get('dictation');
  assert.equal(d.ideaHotkey, '');
  assert.equal(d.ideaSaveApp, false);
  assert.equal(app.dictation.ideas, app.ideas, 'the dictation is wired to the ideas store');
  app.settings.update({ dictation: { ...d, ideaHotkey: '  CommandOrControl+Shift+I ', ideaSaveApp: true } });
  assert.equal(app.settings.get('dictation').ideaHotkey, 'CommandOrControl+Shift+I', 'trimmed');
  assert.equal(app.settings.get('dictation').ideaSaveApp, true);
  assert.throws(() => app.settings.update({ dictation: { ...d, ideaSaveApp: 'yes' } }), /boolean/, 'only a real true switches it on');
  assert.throws(() => app.settings.update({ dictation: { ...d, ideaHotkey: 42 } }), /string/);
});
