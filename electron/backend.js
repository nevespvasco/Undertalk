'use strict';
// The one door from Electron's main process to the app (the stores, SQLite, the recording manager, dictation, the local server).
// electron/main.js uses nothing else, so the app can later run in another process (specs/backend-process, ADR 0037) without main.js
// changing: what main needs is only
//   commands      an allowlist of named actions, each answered later (COMMANDS);
//   reads         a few values main needs at once (a recording is on, a setting, the assistant's state for a note), which in another
//                 process come from a snapshot the backend sends after every change, in order (Mirror);
//   events        the bus types main reacts to (EVENT_TYPES), and the dictation loudness readings;
//   the server    listen() / close().
// This file has the inline implementation: the app lives in this process, as always. The process implementation comes with stage S4.
// Until S3b moves the key listener, `keys` and `dictationDriver` hand out the live objects (inline only).

// Each command: target(core) is the function it reaches (a test checks it exists on a real app); call(core, args) runs it.
const COMMANDS = {
  'recording.start': { target: (c) => c.recording.start, call: (c, id) => c.recording.start(id) },
  'recording.stop': { target: (c) => c.recording.stop, call: (c, opts) => c.recording.stop(opts) },
  'notes.create': { target: (c) => c.notes.create, call: (c, fields) => c.notes.create(fields || {}) },
  'dictation.toggle': { target: (c) => c.dictation.toggle, call: (c) => c.dictation.toggle() },
  'dictation.keep': { target: (c) => c.dictation.keep, call: (c) => c.dictation.keep(c.settings.all()) },   // the settings are the backend's to read
  'dictation.warm': { target: (c) => c.dictation.warm, call: (c) => c.dictation.warm() },
  'assistant.screenshot': { target: (c) => c.assistant.screenshot, call: (c, a) => c.assistant.screenshot(a.noteId, a.jpeg, a.opts) },
  'assistant.action': { target: (c) => c.assistant.action, call: (c, a) => c.assistant.action(a.id, a.action) },
  'assistant.toggle': { target: (c) => c.assistant.toggle, call: (c, a) => c.assistant.toggle(a.id, a.on) },
};

// The bus types main reacts to: a trailing * is a prefix. Not recording.level (a reading many times a second that main never uses).
const EVENT_TYPES = ['settings', 'recording.*', 'meeting.*', 'reminder.due', 'digest.ready', 'digest.wrap-ready', 'dictation.*', 'assistant.state'];
const NEVER = new Set(['recording.level']);
const wanted = (type) => !NEVER.has(type) && EVENT_TYPES.some((t) => (t.endsWith('*') ? type.startsWith(t.slice(0, -1)) : type === t));

// The settings main reads (by key); the rest of the settings never leave the backend.
const SETTING_KEYS = ['checkUpdates', 'dictation', 'assistant', 'floatingRecorder', 'teleprompter'];

// What main reads without waiting. assistant: the state of the note being recorded (the only one main asks about).
function snapshot(core) {
  const st = core.recording.status();
  const noteId = st.active ? st.noteId : null;
  const settings = {};
  for (const k of SETTING_KEYS) settings[k] = core.settings.get(k);
  const assistant = {};
  if (noteId) { const a = core.assistant.state(noteId); assistant[noteId] = { active: !!a.active, enabled: !!a.enabled }; }
  return { recording: { active: !!st.active, noteId }, settings, assistant };
}

// The other side of snapshots: applied in the order the backend numbered them, a late older one is ignored.
class Mirror {
  constructor() { this.seq = -1; this.s = { recording: { active: false, noteId: null }, settings: {}, assistant: {} }; }
  apply(snap) { if (!(snap.seq > this.seq)) return false; this.seq = snap.seq; this.s = { recording: snap.recording, settings: snap.settings, assistant: snap.assistant }; return true; }
  recording() { return this.s.recording; }
  setting(key) { return this.s.settings[key]; }
  assistantState(noteId) { return this.s.assistant[noteId] || { active: false, enabled: false }; }
}

function refuse(name) { return Object.assign(new Error(`${name} is not an allowed command`), { code: 'ENOCOMMAND' }); }

// app: what createApp returned. uiDir: the folder the server serves the interface from.
function createInlineBackend(core, { uiDir } = {}) {
  let server = null;
  return {
    mode: 'inline',
    ready: core.ready,
    async listen() {
      const { createServer } = require('../src/server/http');
      server = createServer(core, { uiDir });
      const r = await server.listen(0);
      return { port: r.port, token: r.token, url: r.url };
    },
    get token() { return server?.token; },
    async close() { try { await server?.close(); core.close(); await core.settled; } catch { /* best effort */ } },

    command(name, args) {
      if (!Object.hasOwn(COMMANDS, name)) return Promise.reject(refuse(name));
      try { return Promise.resolve(COMMANDS[name].call(core, args)); } catch (e) { return Promise.reject(e); }
    },
    // reads: in this process the app itself answers
    setting: (key) => core.settings.get(key),
    recording() { const st = core.recording.status(); return { active: !!st.active, noteId: st.active ? st.noteId : null }; },
    assistantState: (noteId) => core.assistant.state(noteId),
    // events
    onEvent(fn) { return core.bus.subscribe((e) => { if (wanted(e.type)) fn(e); }); },
    onDictation(name, fn) { core.dictation.on(name, fn); return () => core.dictation.off?.(name, fn); },

    // until S3b: the key listener and what a held key starts and stops, live objects of the app (inline only)
    get keys() { return core.platform.keys; },
    dictationDriver: (slot) => (slot === 'idea' ? core.dictation.as('idea') : core.dictation),
    // for the smoke test only: the speech engine (inline only)
    get engine() { return core.engine; },
  };
}

// Builds the app from createApp's options and wraps it. (The process implementation will go through the same call.)
function createBackend(appOptions, { uiDir } = {}) {
  const { createApp } = require('../src/server/app');
  return createInlineBackend(createApp(appOptions), { uiDir });
}

module.exports = { COMMANDS, EVENT_TYPES, SETTING_KEYS, snapshot, Mirror, createInlineBackend, createBackend };
