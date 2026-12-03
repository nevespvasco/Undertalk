'use strict';
const fs = require('node:fs');
const { execFile, spawn } = require('node:child_process');
const { ProcessSource, FallbackSource } = require('../audio/source');
const { AppStreamsSource } = require('../audio/app-streams');
const { classify, classifyWindowTitle } = require('./apps');
const { detectEchoCancel, EchoCanceller, EchoCancelledSource } = require('./pw-echo-cancel');
const { enhancement } = require('../audio/capture-options');

const run = (cmd, args, { timeout = 3000, input } = {}) => new Promise((resolve) => {
  const p = execFile(cmd, args, { timeout, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 }, (err, stdout) => resolve(err ? null : stdout));
  if (input !== undefined) p.stdin.end(input);
});
const has = async (cmd) => (await run('sh', ['-c', `command -v ${cmd}`])) !== null;
// coreutils' stdbuf, to run pw-record with its output unbuffered (see createMicSource)
const STDBUF = ['/usr/bin/stdbuf', '/bin/stdbuf', '/usr/local/bin/stdbuf'].find((p) => fs.existsSync(p)) || null;

// ---- pw-dump parsing (pure, unit-tested against fixtures) ----
// pw-dump prints more than one JSON array when the graph changes while it runs: the full list, and a short one for each object that
// went away ([{ "id": 99, "info": null }]), after the list or before it (about 1 dump in 100 with two applications playing).
// JSON.parse refuses that, and "no answer" made a capture of one application fall back to the whole output. The arrays are read one
// by one: an object with info null is gone, a later object with the same id replaces an earlier one. Anything that is not arrays
// of objects still throws, so pwDump() still answers null for output it cannot trust.
function parseDumpText(text) {
  try { return JSON.parse(text); } catch (first) {
    const arrays = [];
    let depth = 0, start = -1, inString = false;
    for (let i = 0; i < text.length; i++) {
      const c = text[i];
      if (inString) { if (c === '\\') i++; else if (c === '"') inString = false; continue; }
      if (c === '"' && depth > 0) inString = true;
      else if (c === '[') { if (depth === 0) start = i; depth++; }
      else if (c === ']') { depth--; if (depth === 0) arrays.push(text.slice(start, i + 1)); else if (depth < 0) throw first; }
      else if (depth === 0 && !/\s/.test(c)) throw first;   // something that is not an array between or after them
    }
    if (depth !== 0 || arrays.length < 2) throw first;
    const byId = new Map();
    let anonymous = 0;
    for (const a of arrays) {
      const list = JSON.parse(a);
      if (!Array.isArray(list)) throw first;
      for (const o of list) {
        if (!o || typeof o !== 'object') throw first;
        const key = o.id ?? `?${anonymous++}`;
        if (o.info === null) byId.delete(key); else byId.set(key, o);
      }
    }
    return [...byId.values()];
  }
}

function parsePwDump(json) {
  const objs = typeof json === 'string' ? parseDumpText(json) : json;
  const out = { defaultSink: null, defaultSource: null, sources: [], sinks: [], inputStreams: [], outputStreams: [] };
  for (const o of objs) {
    if (o.type === 'PipeWire:Interface:Metadata') {
      for (const m of o.metadata || []) {
        if (m.key === 'default.audio.sink') out.defaultSink = m.value?.name || null;
        if (m.key === 'default.audio.source') out.defaultSource = m.value?.name || null;
      }
    } else if (o.type === 'PipeWire:Interface:Node') {
      const p = o.info?.props || {};
      const cls = p['media.class'];
      if (cls === 'Audio/Source') out.sources.push({ id: p['node.name'], name: p['node.description'] || p['node.nick'] || p['node.name'] });
      else if (cls === 'Audio/Sink') out.sinks.push({ id: p['node.name'], name: p['node.description'] || p['node.name'] });
      else if (cls === 'Stream/Input/Audio') {
        out.inputStreams.push({
          running: o.info?.state === 'running',
          name: p['application.name'] || p['node.name'] || '',
          binary: p['application.process.binary'] || '',
          pid: Number(p['application.process.id']) || null,
          title: p['media.name'] || '',
          monitor: p['stream.capture.sink'] === 'true' || p['stream.capture.sink'] === true,
        });
      } else if (cls === 'Stream/Output/Audio') {
        // what an application plays: pw-record can capture one of these on its own (--target <object.serial>)
        out.outputStreams.push({
          serial: Number.isInteger(p['object.serial']) ? p['object.serial'] : (Number(p['object.serial']) || null),
          nodeName: p['node.name'] || '',
          running: o.info?.state === 'running',
          name: p['application.name'] || p['node.name'] || '',
          binary: p['application.process.binary'] || '',
          pid: Number(p['application.process.id']) || null,
          title: p['media.name'] || '',
        });
      }
    }
  }
  return out;
}

// Applications currently capturing from a microphone (not from a sink monitor), excluding ourselves.
function micUsers(parsed, { selfPids = [process.pid] } = {}) {
  const apps = [];
  for (const s of parsed.inputStreams) {
    if (!s.running || s.monitor) continue;
    if (s.pid && selfPids.includes(s.pid)) continue;
    const cls = classify({ name: s.name, binary: s.binary, title: s.title });
    if (!cls) continue;
    apps.push({ name: cls.name, appId: cls.id, weak: !!cls.weak, pid: s.pid, binary: s.binary });
  }
  return apps;
}

// Chat apps make sounds without a call (a notification, a ring): playing is only a weak sign for them
const NOISY_APPS = new Set(['discord', 'slack', 'whatsapp', 'telegram', 'signal', 'facetime']);

// Who is in a call: the applications holding a microphone (micUsers) and, beyond them, the meeting apps that are *playing* audio.
// A call you only listen to (the microphone muted, or not opened until you speak; Zoom in a Flatpak) has no input stream at all, but
// the other people are heard through a running output stream. A browser needs a window title to be a call, so it is not counted from
// playback; and an application is listed once, with the microphone as the stronger evidence. -> micUsers' shape, plus via: 'playback'
function callUsers(parsed, { selfPids = [process.pid] } = {}) {
  const apps = micUsers(parsed, { selfPids });
  const have = new Set(apps.map((a) => a.appId));
  for (const s of parsed.outputStreams || []) {
    if (!s.running || (s.pid && selfPids.includes(s.pid))) continue;
    const cls = classify({ name: s.name, binary: s.binary, title: s.title });
    if (!cls || cls.id === 'browser' || cls.id === 'other' || have.has(cls.id)) continue;
    have.add(cls.id);
    apps.push({ name: cls.name, appId: cls.id, weak: NOISY_APPS.has(cls.id), pid: s.pid, binary: s.binary, via: 'playback' });
  }
  return apps;
}

// Which playback stream is the meeting app's voice? `app` = { pid, binary, appId } as micUsers() reports it. Chosen by process,
// then program, then what the stream is (a Chrome tab's audio plays from its audio service, not from the process that holds
// the microphone, so the pid alone is not enough). Only a stream that is playing counts. Where nothing says which of several
// streams is the call, none is chosen: the caller keeps capturing the whole output rather than guess.
// -> { stream, reason } (reason says why not, when there is no stream)
function pickOutputStream(parsed, app, { selfPids = [process.pid] } = {}) {
  if (!app) return { stream: null, reason: 'no application to follow' };
  let top = ownStreams(parsed, app, selfPids);
  if (!top.length) return { stream: null, reason: `no playback stream of ${app.name || app.appId || 'that application'}` };
  // choose among all its streams first, playing or not, and only then ask whether the choice is playing: a quiet call stream
  // must not lose to a notification sound or another tab of the same program
  if (top.length > 1) {
    const call = top.filter((s) => isCallStream(s, app));
    if (call.length >= 1) top = call;
  }
  if (top.length !== 1) return { stream: null, reason: 'several streams of this application could be the call and none is marked as it' };
  return top[0].running ? { stream: top[0], reason: '' } : { stream: null, reason: 'its playback stream is not playing yet' };
}

// The playback streams that belong to `app` ({ pid, binary, name, appId }, as micUsers() reports it), the best-matching ones only:
// by process, then program, then what the stream is.
function ownStreams(parsed, app, selfPids) {
  const mine = (s) => s.serial != null && !(s.pid && selfPids.includes(s.pid)) && !!classify({ name: s.name, binary: s.binary, title: s.title });
  const same = (a, b) => !!a && !!b && String(a).toLowerCase() === String(b).toLowerCase();
  const related = (s) => {
    if (app.pid && s.pid === app.pid) return 3;
    if (same(app.binary, s.binary) || same(app.name, s.name)) return 2;     // native PipeWire clients carry no pid, only a name
    const cls = classify({ name: s.name, binary: s.binary, title: s.title });
    return app.appId && !['browser', 'other'].includes(app.appId) && cls?.id === app.appId ? 1 : 0;
  };
  const found = (parsed.outputStreams || []).filter(mine).map((s) => ({ s, rel: related(s) })).filter((x) => x.rel > 0);
  if (!found.length) return [];
  const best = Math.max(...found.map((x) => x.rel));
  return found.filter((x) => x.rel === best).map((x) => x.s);
}
const isCallStream = (s, app) => { const c = classifyWindowTitle(s.title); return !!c && (['browser', 'other'].includes(app.appId) || c.id === app.appId); };

// Every stream to follow for a set of chosen applications, right now: their playing streams. A program with several streams
// gives all of them (they are its own audio: the call, its notification sounds), except a browser, whose other tabs are not the
// call: there only streams marked as a call count, or its one stream. -> [{ key, serial, name }]
function streamsOfApps(parsed, apps, { selfPids = [process.pid] } = {}) {
  const out = new Map();
  for (const app of apps) {
    let top = ownStreams(parsed, app, selfPids);
    if (top.length > 1 && ['browser', 'other'].includes(app.appId)) top = top.filter((s) => isCallStream(s, app));
    for (const s of top) if (s.running) out.set(s.serial, { key: s.serial, serial: s.serial, name: s.name });
  }
  return [...out.values()];
}

async function pwDump() {
  const out = await run('pw-dump', [], { timeout: 4000 });
  if (!out) return null;
  try { return parsePwDump(out); } catch { return null; }
}

// ---- top-level window titles (X11; pure parsers unit-tested) ----
// `wmctrl -lx`: "<id> <desktop> <instance.Class> <host> <title>"
function parseWmctrl(text) {
  const out = [];
  for (const line of String(text || '').split('\n')) {
    const m = /^(0x[0-9a-f]+)\s+(-?\d+)\s+(\S+)\s+(\S+)(?:\s(.*))?$/i.exec(line.trimEnd());
    if (m && m[5]?.trim()) out.push({ id: m[1], title: m[5].trim(), app: m[3].split('.').pop() });
  }
  return out;
}

// `xprop -root _NET_CLIENT_LIST` -> window ids
function parseClientList(text) {
  const m = /window id #\s*(.*)$/m.exec(String(text || ''));
  return m ? m[1].split(/\s*,\s*/).filter((x) => /^0x[0-9a-f]+$/i.test(x)) : [];
}

const xstr = (s) => s.replace(/\\(.)/g, '$1');
// `xprop -id <id> _NET_WM_NAME WM_CLASS` -> { title, app }
function parseXpropWindow(text) {
  const t = String(text || '');
  const name = /^(?:_NET_WM_NAME|WM_NAME)\([^)]*\) = "((?:[^"\\]|\\.)*)"/m.exec(t);
  const cls = /^WM_CLASS\([^)]*\) = (.*)$/m.exec(t);
  const parts = cls ? [...cls[1].matchAll(/"((?:[^"\\]|\\.)*)"/g)].map((x) => xstr(x[1])) : [];
  return { title: name ? xstr(name[1]) : '', app: parts[1] || parts[0] || '' };
}

// Only windows that look like an ongoing call are returned (titles of everything else never leave this function).
function meetingWindowsFrom(list) {
  return list.map((w) => ({ title: w.title, app: w.app, cls: classifyWindowTitle(w.title) })).filter((w) => w.cls)
    .map((w) => ({ title: w.title, app: w.app, platform: w.cls.id }));
}

// ---- display server ----
function sessionKind(env = process.env) {
  if (env.XDG_SESSION_TYPE === 'wayland' || (env.WAYLAND_DISPLAY && !env.DISPLAY)) return 'wayland';
  if (env.DISPLAY) return 'x11';
  return 'none';
}

const TERMINALS = /(gnome-terminal|konsole|xterm|kitty|alacritty|tilix|terminator|wezterm|foot|xfce4-terminal|st-256color|urxvt|ptyxis|terminal)/i;

// The helper's "listen" mode: one line per key press or release ("D 65 0", "U 65 0": direction, keycode, auto-repeat). Started again if it dies.
function listenKeys(helper, onKey, { spawnFn = spawn, grab = null } = {}) {
  let child = null, stopped = false, restarts = 0;
  const start = () => {
    // grab: { code, mask } makes the helper own the shortcut (the focused app never sees it) and give the keyboard back at once
    child = spawnFn(helper, ['listen', ...(grab ? ['grab', String(grab.code), String(grab.mask)] : [])], { stdio: ['ignore', 'pipe', 'ignore'] });
    let rest = '';
    child.stdout.on('data', (d) => {
      const lines = (rest + d).split('\n');
      rest = lines.pop();
      for (const l of lines) { const m = /^([DU]) (\d+) (\d)$/.exec(l); if (m) onKey({ down: m[1] === 'D', code: Number(m[2]), repeat: m[3] === '1' }); }
    });
    child.on('error', () => {});
    child.on('close', () => { if (!stopped && restarts++ < 5) setTimeout(start, 1000 * restarts).unref?.(); });
  };
  start();
  return { stop() { stopped = true; try { child?.kill('SIGTERM'); } catch { /* gone */ } } };
}

// pwDump/aec are injectable so tests can fake PipeWire: aec = { detect(), createCanceller() }.
function create({ x11Helper, env = process.env, clipboard: hostClipboard, pwDump: dumpFn = pwDump, aec: aecDeps = {}, record = (args, label) => new ProcessSource('pw-record', args, { label }) } = {}) {
  const kind = sessionKind(env);
  const detectAec = aecDeps.detect || (() => detectEchoCancel({ env, hasCommand: has }));
  const createCanceller = aecDeps.createCanceller || (() => new EchoCanceller({ dump: dumpFn }));
  let aecDetected = null;
  const aecSupport = (refresh = false) => (refresh || !aecDetected ? (aecDetected = Promise.resolve(detectAec())) : aecDetected);

  async function defaultNames() {
    const d = await dumpFn();
    return { defaultSink: d?.defaultSink || null, defaultSource: d?.defaultSource || null, parsed: d };
  }

  const clipboard = hostClipboard || {
    async read() {
      if (kind === 'wayland') return run('wl-paste', ['--no-newline']);
      return run('xclip', ['-selection', 'clipboard', '-o']);
    },
    async write(text) {
      if (kind === 'wayland') return run('wl-copy', [], { input: text }) !== null;
      // xclip stays alive to serve the selection; don't wait for it to exit.
      return new Promise((resolve) => {
        const p = spawn('xclip', ['-selection', 'clipboard'], { stdio: ['pipe', 'ignore', 'ignore'], detached: true }); // NOSONAR the person's xclip on PATH: a desktop app uses the tools they installed
        p.on('error', () => resolve(false));
        p.stdin.on('error', () => {});
        p.stdin.end(text, () => { p.unref(); setTimeout(() => resolve(true), 60); });
      });
    },
  };

  async function activeWindowClass() {
    if (kind !== 'x11') return '';
    const root = await run('xprop', ['-root', '_NET_ACTIVE_WINDOW']);
    const id = /window id # (0x[0-9a-f]+)/i.exec(root || '')?.[1];
    if (!id || /^0x0+$/.test(id)) return '';
    return (await run('xprop', ['-id', id, 'WM_CLASS'])) || '';
  }

  return {
    id: 'linux',
    session: kind,
    // 'native' = main process captures; 'renderer' = the UI must capture and push PCM.
    capture: { mic: 'native', system: 'native' },

    async capabilities() {
      const [pw, xclip, wl, wtype, helper] = await Promise.all([has('pw-record'), has('xclip'), has('wl-copy'), has('wtype'), Promise.resolve(!!x11Helper)]);
      const canPaste = kind === 'x11' ? (xclip && helper) : kind === 'wayland' ? (wl && wtype) : false;
      return {
        platform: 'linux', session: kind,
        mic: pw, systemAudio: pw, micActivity: pw, paste: canPaste,
        echoCancel: pw ? await aecSupport().then(({ available, reason }) => ({ available, reason })) : { available: false, reason: 'PipeWire is not installed' },
        notes: [
          !pw && 'Install PipeWire (pw-record, pw-dump) to capture audio.',
          kind === 'x11' && !helper && 'Build the X11 helper (npm run build:x11) to enable auto-paste.',
          kind === 'wayland' && 'Auto-paste works on wlroots compositors; elsewhere the text stays on the clipboard.',
        ].filter(Boolean),
      };
    },

    async listMics() {
      const d = await dumpFn();
      if (!d) return [];
      return d.sources.filter((s) => !/\.monitor$/.test(s.id)).map((s) => ({ id: s.id, name: s.name, default: s.id === d.defaultSource }));
    },

    // The raw microphone: what pw-record gets, with no echo cancellation.
    // lowLatency (dictation): the microphone delivers from the first 20 ms and in small pieces, instead of starting ~120 ms
    // late and handing over 128 ms blocks (measured): `--latency 20ms` asks PipeWire for a short buffer, and `stdbuf -o0` stops
    // pw-record keeping the audio back in its own 4 kB output buffer. So the first syllable and the end of the last word arrive.
    createMicSource({ device, lowLatency = false } = {}) {
      const args = ['--rate', '16000', '--channels', '1', '--format', 's16', '--media-role', 'Communication'];
      if (device) args.push('--target', device);
      if (lowLatency) args.push('--latency', '20ms');
      if (lowLatency && STDBUF) return new ProcessSource(STDBUF, ['-o0', 'pw-record', ...args, '-'], { label: 'pw-record (mic)' });
      return new ProcessSource('pw-record', [...args, '-'], { label: 'pw-record (mic)' });
    },

    // The microphone for a recording: echo-cancelled by PipeWire when that is on, installed and starts; otherwise the
    // raw microphone. The returned source carries `aec` = { requested, active, backend, reason } for the UI.
    async openMicSource({ device, echoCancel = true, noiseSuppression = 'auto', autoGain = 'auto' } = {}) {
      const raw = (reason) => {
        const src = this.createMicSource({ device });
        src.aec = { requested: !!echoCancel, active: false, backend: null, reason };
        return src;
      };
      if (!echoCancel) return raw('turned off in settings');
      const support = await aecSupport();
      if (!support.available) return raw(support.reason);
      const names = await defaultNames();
      const sink = names.defaultSink;
      if (!sink) return raw('no output device to listen to');
      const mic = device || names.defaultSource;
      const canceller = createCanceller();
      let name;
      try {
        name = await canceller.start({ mic, sink, noiseSuppression: enhancement(noiseSuppression, false), autoGain: enhancement(autoGain, false) });
      } catch (e) { return raw(`could not start: ${e.message}`); }
      const aec = { requested: true, active: true, backend: 'pipewire-webrtc', reason: '', source: name, reference: sink };
      const makeCancelled = () => new ProcessSource('pw-record', ['--rate', '16000', '--channels', '1', '--format', 's16', '--target', name, '-'], { label: 'pw-record (echo-cancelled mic)' });
      return new EchoCancelledSource({ canceller, makeCancelled, makeRaw: () => this.createMicSource({ device }), aec });
    },

    // The system channel. With `app` ({ pid, binary, appId }: the meeting application, as micUsers() reports it) only that
    // application's own playback stream is captured, so music or a video playing next to the call stays out of the
    // transcript; without one, or when its stream cannot be found, whatever the default output device plays (its monitor,
    // without any virtual device), as before. The source says which in `capture` = { mode: 'app' | 'output', app?, reason }.
    // If the application's stream goes away mid-call the capture carries on with the whole output instead of going silent.
    async createSystemSource({ sink, app, apps, wholeOutput } = {}) {
      const base = ['--rate', '16000', '--channels', '1', '--format', 's16'];
      // Several chosen applications (or one the person chose): follow their streams as they come and go and mix them. Nothing else
      // is captured, not even when a stream cannot be found yet: the channel is silent until it plays, as the person asked.
      if (apps?.length) {
        return new AppStreamsSource({
          list: async () => { const d = await dumpFn(); return d ? streamsOfApps(d, apps) : []; },
          open: (st) => record([...base, '-P', 'node.dont-reconnect=true', '-P', 'node.dont-fallback=true', '--target', String(st.serial), '-'], `pw-record (${st.name || 'application'} audio)`),
          capture: { mode: 'apps', app: apps.map((a) => a.name || a.appId).join(' + '), reason: '' },
        });
      }
      const whole = async (reason) => {
        const target = sink || (await defaultNames()).defaultSink;
        if (!target) throw new Error('no default audio output found');
        const src = record([...base, '-P', 'stream.capture.sink=true', '--target', target, '-'], 'pw-record (system audio)');
        src.capture = { mode: 'output', reason };
        return src;
      };
      if (!app) return whole(wholeOutput ? '' : 'no application given: capturing the whole output'); // chosen on purpose: nothing to warn about
      const dump = await dumpFn();
      if (!dump) return whole('PipeWire could not be asked about playback streams: capturing the whole output');
      const { stream, reason } = pickOutputStream(dump, app);
      if (!stream) return whole(`${reason}: capturing the whole output`);
      // dont-reconnect / dont-fallback: if the stream goes away this recording ends instead of silently attaching to something else
      const primary = record([...base, '-P', 'node.dont-reconnect=true', '-P', 'node.dont-fallback=true', '--target', String(stream.serial), '-'], `pw-record (${stream.name || 'application'} audio)`);
      return new FallbackSource({
        primary,
        makeFallback: () => { const t = sink || dump.defaultSink; if (!t) throw new Error('no default audio output to fall back to'); return record([...base, '-P', 'stream.capture.sink=true', '--target', t, '-'], 'pw-record (system audio)'); },
        capture: { mode: 'app', app: stream.name || app.name || app.appId, reason: '' },
        fallbackCapture: { mode: 'output', reason: 'the application stopped playing: capturing the whole output' },
      });
    },

    async micActivity() {
      const d = await dumpFn();
      if (!d) return { supported: false, active: false, apps: [] };
      const apps = callUsers(d);
      return { supported: true, active: apps.length > 0, apps };
    },

    async activeWindowTitle() {
      if (kind !== 'x11') return '';
      const root = await run('xprop', ['-root', '_NET_ACTIVE_WINDOW']);
      const id = /window id # (0x[0-9a-f]+)/i.exec(root || '')?.[1];
      if (!id) return '';
      return /"(.*)"/.exec((await run('xprop', ['-id', id, '_NET_WM_NAME'])) || '')?.[1] || '';
    },

    // Visible top-level windows whose title shows a meeting in progress. X11 only; [] on Wayland/elsewhere.
    async meetingWindows() {
      if (kind !== 'x11') return [];
      const wm = await run('wmctrl', ['-lx']);
      if (wm !== null) return meetingWindowsFrom(parseWmctrl(wm));
      const ids = parseClientList(await run('xprop', ['-root', '_NET_CLIENT_LIST'])).slice(0, 200);
      const wins = await Promise.all(ids.map(async (id) => parseXpropWindow(await run('xprop', ['-id', id, '_NET_WM_NAME', 'WM_CLASS'], { timeout: 1500 }))));
      return meetingWindowsFrom(wins.filter((w) => w.title));
    },

    clipboard,

    // Which physical keys are down (X11 only, through the helper): what "hold the key to dictate" needs, and what Electron's
    // global shortcuts cannot tell (they only say a key was pressed). null elsewhere.
    keys: kind === 'x11' && x11Helper ? {
      async codes(keysyms) { const out = await run(x11Helper, ['keycode', ...keysyms]); return out ? out.trim().split('\n').map(Number) : null; },
      listen: (onKey, opts = {}) => listenKeys(x11Helper, onKey, opts),
    } : null,

    // Put text on the clipboard and send the paste shortcut. Returns what actually happened.
    async paste(text, { restore = true } = {}) {
      const previous = restore ? await clipboard.read() : null;
      // only an explicit false is a failure: the app's own clipboard (Electron) writes without answering anything
      if ((await clipboard.write(text)) === false) return { ok: false, method: 'none', reason: 'could not write to the clipboard' };
      let result;
      if (kind === 'x11' && x11Helper) {
        const term = TERMINALS.test(await activeWindowClass());
        const ok = (await run(x11Helper, term ? ['paste', 'term'] : ['paste'])) !== null;
        result = ok ? { ok: true, method: 'xtest' } : { ok: false, method: 'clipboard', reason: 'XTest paste failed' };
      } else if (kind === 'wayland' && (await has('wtype'))) {
        const ok = (await run('wtype', ['-M', 'ctrl', '-k', 'v', '-m', 'ctrl'])) !== null;
        result = ok ? { ok: true, method: 'wtype' } : { ok: false, method: 'clipboard', reason: 'this compositor does not accept virtual keyboard input; text is on the clipboard' };
      } else {
        result = { ok: false, method: 'clipboard', reason: 'no way to send keystrokes here; text is on the clipboard' };
      }
      if (result.ok && previous !== null) setTimeout(() => { clipboard.write(previous); }, 400);
      return result;
    },
  };
}

module.exports = { create, parsePwDump, micUsers, callUsers, pickOutputStream, streamsOfApps, sessionKind, parseWmctrl, parseClientList, parseXpropWindow, meetingWindowsFrom };
