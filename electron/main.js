'use strict';
const path = require('node:path');
const fs = require('node:fs');
const { app, BrowserWindow, Menu, Tray, Notification, globalShortcut, session, desktopCapturer, shell, clipboard, nativeImage, systemPreferences, ipcMain, screen, safeStorage, dialog, net } = require('electron');
const { supported: updatesSupported, createUpdates, relaunchOptions } = require('./updates');
const { trayMenu } = require('./tray-menu');
const { createDebUpdater, installedFromDeb } = require('./deb-update');
const { electronSecretBox, encryptionAvailable } = require('../src/core/secret-box');
const { SIZE, shouldShow, placeWithin, defaultBounds, expandedSize } = require('./float');
const { planHotkeys } = require('../src/assistant/hotkeys');
const { shouldShowPrompter, defaultPrompterBounds, restorePrompterBounds, MIN: PROMPTER_MIN } = require('./prompter');
const { sameOrigin } = require('./origin');
const { createLogWriter } = require('./app-log');
const { FLAG: SECRETS_HELPER, PENDING: SECRETS_PENDING, runHelper: runSecretsHelper, openWithHelper, resealLegacySecrets } = require('./legacy-secrets');
const { moveAppData, renameLegacyDb, DB_FILE } = require('../src/core/data-files');
const { toKeysyms, modMask } = require('../src/dictation/accelerator');
const { HoldController } = require('../src/dictation/hold');

const ROOT = path.join(__dirname, '..');
const SMOKE = process.env.WB_SMOKE === '1';

// The helper that opens secrets sealed under the old name (electron/legacy-secrets.js) is this same app, started with a flag.
if (process.argv.includes(SECRETS_HELPER)) { runSecretsHelper({ app, safeStorage }); return; }

// The name decides the data folder and the keystore entry that seals saved secrets. The app was called WhisperBrain before:
// its folder is moved to Undertalk the first time (unless WhisperBrain is still running from it), and the secrets are sealed
// again under the new name in start(). docs/rebrand.md.
app.setName('Undertalk');
if (process.env.WB_USER_DATA) app.setPath('userData', process.env.WB_USER_DATA);
else {
  const data = moveAppData(app.getPath('appData'));
  app.setPath('userData', data.dir);
  if (data.moved) { try { fs.writeFileSync(path.join(data.dir, SECRETS_PENDING), ''); } catch { /* the secrets will be asked for again */ } }
}
if (!app.requestSingleInstanceLock() && !SMOKE) { app.quit(); process.exit(0); }

// A log to read when something goes wrong: this process's console plus the page's errors and warnings (wired in the
// window below), in <userData>/logs/app.log; the previous run's log is kept as app.old.log.
const LOG = (() => {
  try {
    const dir = path.join(app.getPath('userData'), 'logs');
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, 'app.log');
    try { fs.renameSync(file, path.join(dir, 'app.old.log')); } catch { /* first run */ }
    return file;
  } catch { return null; }
})();
const logText = (x) => (x instanceof Error ? x.stack || x.message : typeof x === 'string' ? x : (() => { try { return JSON.stringify(x); } catch { return String(x); } })());
const logWriter = LOG ? createLogWriter(LOG) : null;   // batched and off the critical path (electron/app-log.js)
process.on('exit', () => logWriter?.flushSync());
for (const level of ['log', 'warn', 'error']) {
  const orig = console[level].bind(console);
  console[level] = (...args) => {
    orig(...args);
    logWriter?.write(`${new Date().toISOString()} ${level.toUpperCase()} ${args.map(logText).join(' ').replace(/([?&#](?:t|token|key)=)[^&\s]+/gi, '$1…')}\n`);
  };
}
process.on('unhandledRejection', (e) => console.error('unhandled rejection:', e));

const { createBackend } = require('./backend');

let backend = null;          // the one door to the app: electron/backend.js
let win = null;
let tray = null;
let refreshTray = null;      // rebuilds the tray menu; null until the tray exists
let pill = null;
let float = null;           // the floating recorder window
let floatDrag = null;       // its bounds when the current drag began
let floatExpanded = false;
let floatAnchorRight = false;
let floatKeepUntil = 0;      // keep it up briefly after Stop so "Notes saved" is seen
let floatTimer = null;
let floatSaveTimer = null;
let prompter = null;        // the teleprompter window (electron/prompter.js)
let prompterHidden = null;  // the recording (note id) whose teleprompter the user hid with the shortcut
let prompterGrab = null;    // its bounds when the current drag or resize began
let prompterSaveTimer = null;
let quitting = false;
let assistantKeys = [];      // accelerators registered for the meeting assistant
let assistantKeysFailed = ''; // what was last reported as unavailable (settings change often: say it once)
let origin = '';
const ours = (u) => sameOrigin(u, origin); // scheme, host and port of our own UI (electron/origin.js)
let updates = null;          // automatic updates (Windows installer, Linux AppImage and .deb); null where they do not apply

// The OS clipboard as the platform adapters expect it: read and write of text, both asynchronous (Electron's clipboard methods return
// promises in the Electron this app ships (45); a write is done when its promise is).
const hostClipboard = { read: async () => (await clipboard.readText()) ?? '', write: async (t) => { await clipboard.writeText(t); return true; } };

function resource(...p) { return path.join(app.isPackaged ? process.resourcesPath : ROOT, ...p); }

// A picture of the window of a call, for the last-resort "who is speaking" reader (src/meet/vision.js). The title is looked
// for among the windows on screen; macOS asks the person for Screen Recording first, and says so here when it was refused.
async function captureMeetingWindow() {
  if (process.platform === 'darwin' && systemPreferences.getMediaAccessStatus('screen') !== 'granted') throw Object.assign(new Error('screen recording is not allowed'), { code: 'permission' });
  const sources = await desktopCapturer.getSources({ types: ['window'], thumbnailSize: { width: 1280, height: 720 } });
  const win = sources.find((s) => /meet\b|[a-z]{3}-[a-z]{4}-[a-z]{3}/i.test(s.name) && !s.thumbnail.isEmpty());
  return win ? { jpeg: win.thumbnail.toJPEG(70), title: win.name } : null;
}

// What the operating system has allowed so far (macOS and Windows ask per app); Linux has no such prompts.
function osPermissions() {
  if (process.platform !== 'darwin' && process.platform !== 'win32') return {};
  const status = (kind) => { try { return systemPreferences.getMediaAccessStatus(kind); } catch { return 'unknown'; } };
  return {
    microphone: status('microphone'),
    screen: process.platform === 'darwin' ? status('screen') : undefined,
    accessibility: process.platform === 'darwin' ? systemPreferences.isTrustedAccessibilityClient(false) : undefined,
  };
}

// After the move from WhisperBrain: seal the saved secrets again under this name (see electron/legacy-secrets.js). Once.
async function moveLegacySecrets(dataDir) {
  const marker = path.join(dataDir, SECRETS_PENDING);
  if (!fs.existsSync(marker)) return;
  try {
    renameLegacyDb(dataDir);
    if (process.platform !== 'win32' && await encryptionAvailable(safeStorage)) {
      const r = await resealLegacySecrets(path.join(dataDir, DB_FILE), {
        open: async (buf) => (await safeStorage.decryptStringAsync(buf)).result,
        seal: (text) => safeStorage.encryptStringAsync(text),
        openLegacy: (blobs) => openWithHelper(blobs, { args: app.isPackaged ? [] : [app.getAppPath()] }),
      });
      console.log(`moved from WhisperBrain: ${r.moved} saved secret(s) sealed again, ${r.unreadable} to enter again`);
    }
  } catch (e) { console.error('moving the saved secrets failed; they will be asked for again:', e); }
  try { fs.unlinkSync(marker); } catch { /* gone */ }
}

async function start() {
  const dataDir = app.getPath('userData');
  await moveLegacySecrets(dataDir);
  // API keys and tokens rest sealed by the OS keystore (safeStorage); on Linux without a real one the person is asked, see Settings.
  backend = createBackend({ dataDir, secretBox: await electronSecretBox(safeStorage), permissions: osPermissions, clipboard: hostClipboard, version: app.getVersion(), detect: true, openExternal: (u) => shell.openExternal(u), renderPdf, captureWindow: captureMeetingWindow }, { uiDir: path.join(ROOT, 'ui') });
  await backend.ready;
  const { port, token, url } = await backend.listen();
  origin = url;
  if (process.env.WB_STATE_FILE) fs.writeFileSync(process.env.WB_STATE_FILE, JSON.stringify({ port, token, dataDir }));

  setupSession();
  buildMenu();
  createWindow(`${url}/?token=${token}`);
  createTray();
  // electron-updater costs about 70 ms to load and only matters on an AppImage or a Windows installer: after the window and the tray
  // exist, then the tray menu is built again to offer "Check for updates"
  setImmediate(() => { setupUpdates(); refreshTray?.(); });
  wireEvents();
  wireFloat();
  wirePrompter();
  registerHotkey().catch((e) => notify('Dictation', e.message));
  // One line in the log per take: how many loudness updates the indicator was sent and how loud they were. (An indicator that
  // "does not move" was once the X server kept busy by the held shortcut, see native/x11/undertalk-x11.c; this line tells the
  // app's side of it.)
  const meter = { n: 0, max: 0, sum: 0 };
  let quiet = 0;   // silence is told to the indicator a few times (so it settles), then not at all until there is sound again
  backend.onDictation('level', (v) => { meter.n++; meter.sum += v; meter.max = Math.max(meter.max, v); quiet = v > 0 ? 0 : quiet + 1; if (quiet <= 12) pillCall(`pill.level(${Number(v).toFixed(3)})`); });
  backend.onEvent((e) => {
    if (e.type !== 'dictation.state') return;
    if (e.data.state === 'listening') Object.assign(meter, { n: 0, max: 0, sum: 0 });
    else if (meter.n) { console.log(`dictation indicator: ${meter.n} loudness updates, loudest ${meter.max.toFixed(2)}, average ${(meter.sum / meter.n).toFixed(2)}`); meter.n = 0; }
  });
  if (process.env.WB_DICTATION_TRACE) {   // a recorded test: every meter reading of a take, with its time, in the log
    let rows = [];
    backend.onDictation('meter', (m) => rows.push(`${m.at}:${m.rms}:${m.room}:${m.top}:${Math.round(m.level * 100)}`));
    backend.onEvent((e) => {
      if (e.type === 'dictation.partial') rows.push(`${Date.now()}:text`);
      if (e.type === 'dictation.state' && e.data.state === 'idle' && rows.length) { console.log(`dictation meter trace (ms:rms:room:top dB:percent) ${rows.join(' ')}`); rows = []; }
    });
  }
  setTimeout(prepareDictation, 2500);   // once the app itself is up
  registerAssistantKeys();
}

// New versions come from the GitHub Releases of this project. See electron/updates.js for where this applies, and
// electron/deb-update.js for the .deb, which is installed through apt with the system's password dialog.
function setupUpdates() {
  if (SMOKE) return;
  const self = updatesSupported({ platform: process.platform, packaged: app.isPackaged, env: process.env });
  const deb = !self && installedFromDeb({ platform: process.platform, packaged: app.isPackaged, env: process.env, execPath: process.execPath });
  if (!self && !deb) return;
  try {
    const updater = deb
      ? createDebUpdater({ dir: path.join(app.getPath('userData'), 'updates'), currentVersion: app.getVersion(), fetchImpl: (u, o) => net.fetch(u, o) })
      : require('electron-updater').autoUpdater;
    updates = createUpdates({
      updater,
      enabled: () => backend.setting('checkUpdates') !== false,
      busy: () => !!backend.recording().active,
      notify,
      ask: async (version) => {
        const r = await dialog.showMessageBox(win && !win.isDestroyed() ? win : undefined, deb ? {
          type: 'info', buttons: ['Install and restart', 'Later'], defaultId: 0, cancelId: 1,
          message: `Undertalk ${version} is ready to install`,
          detail: 'The new version is downloaded and checked. Installing it asks for your computer password, because it goes into the system\'s packages; then Undertalk restarts. Your meetings and settings stay as they are.',
        } : {
          type: 'info', buttons: ['Restart now', 'Later'], defaultId: 0, cancelId: 1,
          message: `Undertalk ${version} is ready`,
          detail: 'The update is downloaded. Restart to use it; your meetings and settings stay as they are.',
        });
        return r.response === 0;
      },
      restart: async () => {
        if (deb) {
          // Installed while the app still runs, so a closed password dialog or a failed install leaves it as it was.
          const r = await updater.install();
          if (!r.ok) {
            console.warn(`updates: .deb install ${r.reason}${r.detail ? `: ${r.detail}` : ''}`);
            if (r.reason === 'no-pkexec') { notify('Install the update yourself', 'This system has no password dialog for installing (pkexec). Open the downloaded file to install it.'); shell.showItemInFolder(r.file); }
            else if (r.reason === 'failed') notify('The update could not be installed', 'apt reported an error. It will be offered again later; the log has the details.');
            return; // 'cancelled': asked again at the next check
          }
          shuttingDown = true;
          await shutdown();
          app.relaunch(); // the binary at the same path is now the new version
          app.exit(0);
          return;
        }
        shuttingDown = true; // shutdown() runs here, once; the before-quit handler then lets the quit through
        await shutdown();
        // Windows: the installer waits for this process to end and starts the new version. Linux: replace the AppImage, then relaunch it ourselves.
        const again = relaunchOptions({ platform: process.platform, env: process.env });
        if (again) app.relaunch(again);
        updater.quitAndInstall(false, process.platform === 'win32');
      },
      log: (level, m) => console[level === 'info' ? 'log' : level](`updates: ${m}`),
    });
    backend.onEvent((e) => { if (e.type === 'recording.stopped') setTimeout(() => updates?.offer(), 5000); });
    updates.start();
  } catch (e) { console.warn('updates unavailable:', e.message); }
}

function setupSession() {
  const ses = session.defaultSession;
  // Only our own UI may use the microphone / screen audio, and write to the clipboard (every "Copy" button). Reading the
  // clipboard stays refused: the page never needs it.
  const ALLOWED = ['media', 'display-capture', 'clipboard-sanitized-write'];
  ses.setPermissionRequestHandler((wc, permission, cb, details) => {
    const ok = ALLOWED.includes(permission) && ours(details?.requestingUrl || wc.getURL());
    cb(ok);
  });
  ses.setPermissionCheckHandler((wc, permission, requestingOrigin) => ALLOWED.includes(permission) && ours(requestingOrigin));
  // System audio on macOS/Windows: answer getDisplayMedia() with the OS loopback (ScreenCaptureKit / WASAPI).
  ses.setDisplayMediaRequestHandler(async (_req, cb) => {
    try {
      const sources = await desktopCapturer.getSources({ types: ['screen'] });
      cb({ video: sources[0], audio: 'loopback' });
    } catch { cb({}); }
  }, { useSystemPicker: false });
}

function createWindow(url) {
  win = new BrowserWindow({
    width: 1320, height: 860, minWidth: 380, minHeight: 520, show: !SMOKE,
    title: 'Undertalk', backgroundColor: '#f5f5f7', icon: resource('build', 'icon.png'),
    // plugins: the file panel beside Insights shows a PDF with Chromium's own viewer (docs/adr/0032-files-beside-insights.md). Only this window.
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true, backgroundThrottling: false, plugins: true },
  });
  win.removeMenu?.();
  win.loadURL(url);
  // Never navigate away from our UI; open web links in the real browser.
  win.webContents.setWindowOpenHandler(({ url: u }) => { if (/^(https?|mailto|obsidian|notion|linear):/i.test(u)) shell.openExternal(u); return { action: 'deny' }; });
  win.webContents.on('will-navigate', (e, u) => { if (!ours(u)) { e.preventDefault(); if (/^(https?|obsidian|notion|linear):/i.test(u)) shell.openExternal(u); } });
  win.on('close', (e) => {
    if (quitting) return;
    if (backend?.recording().active) { e.preventDefault(); win.hide(); notify('Undertalk', 'Still recording in the background. Use the tray icon to reopen or stop.'); }
  });
  // If the page process dies (out of memory, GPU trouble), reload it instead of leaving a blank white window.
  // Back off when it keeps dying so a crash on load does not spin.
  // the page's errors and warnings go to the log too
  win.webContents.on('console-message', (e) => {
    if (e.level !== 'error' && e.level !== 'warning') return;
    (e.level === 'error' ? console.error : console.warn)(`[page] ${e.message} (${String(e.sourceId || '').replace(origin, '')}:${e.lineNumber})`);
  });
  let crashes = [];
  win.webContents.on('render-process-gone', (_e, d) => {
    console.error(`renderer gone: ${d.reason} (exit ${d.exitCode})`);
    if (quitting || d.reason === 'clean-exit' || !win || win.isDestroyed()) return;
    const now = Date.now();
    crashes = crashes.filter((at) => now - at < 60000).concat(now);
    if (crashes.length <= 3) setTimeout(() => { if (win && !win.isDestroyed()) win.loadURL(url); }, 500 * crashes.length);
  });
  win.on('closed', () => { win = null; updateFloat(); });
  for (const ev of ['focus', 'blur', 'minimize', 'restore', 'show', 'hide']) win.on(ev, updateFloat);
  if (SMOKE) win.webContents.once('did-finish-load', () => setTimeout(smoke, 1500));
}

// HTML → PDF in a hidden, sandboxed window with JavaScript disabled (the HTML is our own export).
async function renderPdf(html) {
  const w = new BrowserWindow({ show: false, webPreferences: { sandbox: true, javascript: false, contextIsolation: true } });
  try {
    await w.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
    return await w.webContents.printToPDF({ printBackground: true, pageSize: 'A4', margins: { top: 0.6, bottom: 0.6, left: 0.6, right: 0.6 } });
  } finally { w.destroy(); }
}

function showWindow() { if (!win) return; if (win.isMinimized()) win.restore(); win.show(); win.focus(); }

function buildMenu() {
  const tpl = [
    ...(process.platform === 'darwin' ? [{ role: 'appMenu' }] : []),
    { role: 'editMenu' },
    { label: 'View', submenu: [{ role: 'reload' }, { role: 'toggleDevTools' }, { type: 'separator' }, { role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' }, { role: 'togglefullscreen' }] },
    { role: 'windowMenu' },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(tpl));
}

function createTray() {
  try {
    // macOS wants a small black "template" image it tints itself (18 pt); a coloured 32 px icon looks huge in the menu bar.
    const mac = process.platform === 'darwin';
    const img = nativeImage.createFromPath(resource('resources', mac ? 'trayTemplate.png' : 'tray.png'));
    if (mac) img.setTemplateImage(true);
    tray = new Tray(img);
    tray.setToolTip('Undertalk');
    refreshTray = () => {
      const rec = backend.recording().active;
      tray.setContextMenu(Menu.buildFromTemplate(trayMenu({ recording: rec, dictationEnabled: backend.setting('dictation').enabled, updates: !!updates, on: {
        open: showWindow,
        toggleRecording: async () => { try { if (rec) await backend.command('recording.stop'); else { const n = await backend.command('notes.create', {}); await backend.command('recording.start', n.id); showWindow(); } } catch (e) { notify('Undertalk', e.message); } },
        toggleDictation: () => toggleDictation(),
        checkForUpdates: () => updates.check({ byHand: true }),
        quit: () => { quitting = true; app.quit(); },
      } })));
      tray.setToolTip(rec ? 'Undertalk — recording' : 'Undertalk');
    };
    refreshTray();
    tray.on('click', showWindow);
    backend.onEvent((e) => { if (e.type.startsWith('recording.') && e.type !== 'recording.level' || e.type === 'settings') refreshTray(); });
  } catch (e) { console.warn('tray unavailable:', e.message); }
}

function notify(title, body, onClick) {
  if (!Notification.isSupported()) return;
  const n = new Notification({ title, body, silent: false });
  n.on('click', () => { showWindow(); onClick?.(); });
  n.show();
}

function wireEvents() {
  backend.onEvent((e) => {
    if (e.type === 'meeting.detected') {
      const title = e.data.event?.summary || e.data.title;
      notify('Meeting detected', `${e.data.apps.join(' and ')} ${e.data.apps.length > 1 ? 'are' : 'is'} using your microphone${title ? ` — ${title}` : ''}. Click to take notes.`, () => win?.webContents.executeJavaScript(`location.hash = '#/?detected=1'`).catch(() => {}));
    } else if (e.type === 'meeting.autostarted') notify('Recording started', 'Undertalk is taking notes for this meeting. Tell the others on the call it is being recorded.', () => win?.webContents.executeJavaScript(`location.hash = '#/note/${e.data.noteId}'`).catch(() => {}));
    else if (e.type === 'meeting.ended' && backend.recording().active) notify('Meeting ended', 'The call app released the microphone.');
    else if (e.type === 'meeting.starting') notify('Meeting starting', e.data.event.summary, () => win?.webContents.executeJavaScript(`location.hash = '#/'`).catch(() => {}));
    else if (e.type === 'reminder.due') notify('Reminder', e.data.text || `${e.data.more} more things are waiting in your Inbox`, () => win?.webContents.executeJavaScript(`location.hash = '#/inbox'`).catch(() => {}));
    else if (e.type === 'digest.ready') {
      const c = e.data.counts, n = (k, one, many) => `${k} ${k === 1 ? one : many}`;
      notify('Your day', `${n(c.meetings, 'meeting', 'meetings')}, ${n(c.waiting + c.owed + c.review, 'thing waiting', 'things waiting')} on you`, () => win?.webContents.executeJavaScript(`location.hash = '#/'`).catch(() => {}));   // counts only, never a title or a line
    } else if (e.type === 'digest.wrap-ready') {
      const c = e.data.counts;   // counts only
      notify('Wrap up the day', `${c.done} done, ${c.open} still open, ${c.promised} promised today`, () => win?.webContents.executeJavaScript(`location.hash = '#/wrapup'`).catch(() => {}));
    } else if (e.type === 'dictation.state') updatePill(e.data.state);
    else if (e.type === 'dictation.partial') pillCall(`pill.text(${JSON.stringify(String(e.data.text || '').slice(-400))})`);
    else if (e.type === 'dictation.idea') notify('Idea saved', String(e.data.text || '').slice(0, 200));
    else if (e.type === 'dictation.result' && e.data.paste && !e.data.paste.ok && e.data.text) notify('Dictation copied', e.data.paste.reason || 'The text is on your clipboard.');
    else if (e.type === 'settings') { registerHotkey().catch((err) => notify('Dictation', err.message)); registerAssistantKeys(); updateFloat(); applyPrompter(); if (e.data.keys?.includes('dictation')) prepareDictation(); }
    else if (e.type === 'recording.started' || e.type === 'recording.finalizing') { updateFloat(); applyPrompter(); }
    else if (e.type === 'recording.stopped') { floatKeepUntil = Date.now() + 4500; updateFloat(); setTimeout(updateFloat, 4700); prompterHidden = null; applyPrompter(); }
    else if (e.type === 'assistant.state') applyPrompter();
  });
}

// ---- dictation: global shortcut + a small floating indicator ----
async function toggleDictation() {
  try { await backend.command('dictation.toggle'); } catch (e) { notify('Dictation', e.message); }
}

// "hold" mode (Linux X11): the shortcut is still registered so that the focused app never receives the key, but it does nothing
// itself; the key being down and let go comes from the platform's key listener (src/dictation/hold.js). Anywhere that cannot
// tell, or in "toggle" mode, one press starts and the next stops.
// Two keys use this: the dictation key (types the words) and the idea key (saves them to Ideas, specs/idea-voice-capture). Each has its
// own slot: what is registered, what is held, and the settings it was made from.
const keySlots = {
  dictation: { registered: null, hold: null, signature: '', run: 0, label: 'Dictation' },
  idea: { registered: null, hold: null, signature: '', run: 0, label: 'Idea by voice' },
};
function stopHold(slot) { slot.hold?.listener.stop(); slot.hold?.controller.reset(); slot.hold = null; }
const stopAllHolds = () => Object.values(keySlots).forEach(stopHold);

// accelerator: the shortcut ('' = off); mode: 'hold' | 'toggle'; driver: what the key starts and stops ({ start, stop, toggle, cancel, state })
async function registerKey(slot, { accelerator, mode, driver }) {
  const signature = accelerator ? `${accelerator}|${mode}` : '';
  if (signature === slot.signature) return;   // an unrelated setting changed
  slot.signature = signature;
  const run = ++slot.run;
  if (slot.registered) { globalShortcut.unregister(slot.registered); slot.registered = null; }
  stopHold(slot);
  if (!signature) return;
  // Linux X11: the shortcut belongs to the key helper in both modes (hold to talk, or press to start and press to stop). A
  // global shortcut registered by Electron keeps the whole keyboard for as long as the key is down, so text typed for the
  // person meanwhile (Ctrl+V) never reached their window; the helper takes the key and gives the keyboard straight back.
  if (backend.keys) {
    const keysyms = toKeysyms(accelerator);
    const names = keysyms ? [keysyms.key, ...keysyms.mods.flat(), 'Escape'] : [];
    const codes = keysyms ? await backend.keys.codes(names) : null;
    if (run !== slot.run) return;   // the settings changed again while the helper answered
    if (codes && codes.every((c) => c > 0)) {
      const mods = []; let at = 1;
      for (const g of keysyms.mods) { mods.push(codes.slice(at, at + g.length)); at += g.length; }
      const controller = new HoldController({ dictation: driver, mode: mode === 'hold' ? 'hold' : 'toggle', codes: { key: [codes[0]], mods, cancel: [codes.at(-1)] }, onError: (e) => notify(slot.label, e.message) });
      slot.hold = { controller, listener: backend.keys.listen((ev) => controller.onKey(ev), { grab: { code: codes[0], mask: modMask(keysyms) } }) };
      return;
    }
    if (mode === 'hold') notify(slot.label, `Hold-to-talk cannot use ${accelerator}; press once to start and again to stop.`);
  }
  try {
    if (globalShortcut.register(accelerator, () => driver.toggle().catch((e) => notify(slot.label, e.message)))) slot.registered = accelerator;
    else { stopHold(slot); notify(slot.label, `Could not register ${accelerator}. Another app (or this desktop session) may own it.`); }
  } catch (e) { stopHold(slot); notify(slot.label, `Invalid shortcut ${accelerator}`); }
}

async function registerHotkey() {
  const cfg = backend.setting('dictation');
  await registerKey(keySlots.dictation, { accelerator: cfg.enabled && cfg.hotkey ? cfg.hotkey : '', mode: cfg.mode, driver: backend.dictationDriver('dictation') });
  // the idea key: off until a shortcut is set, and never the same as the dictation key
  const idea = cfg.enabled && cfg.ideaHotkey && cfg.ideaHotkey !== cfg.hotkey ? cfg.ideaHotkey : '';
  await registerKey(keySlots.idea, { accelerator: idea, mode: cfg.mode, driver: backend.dictationDriver('idea') });
}

// ---- meeting assistant: global shortcuts (src/assistant/hotkeys.js plans them; only while the assistant is switched on) ----
const recordingNote = () => backend.recording().noteId;
function assistantDo(fn) {
  const noteId = recordingNote();
  if (!noteId) { notify('Assistant', 'Start recording a meeting first: the assistant helps during a recorded call.'); return; }
  Promise.resolve().then(() => fn(noteId)).catch((e) => notify('Assistant', e.message));
}
function askFromShortcut(noteId) {
  applyFloat(true);
  const open = () => {
    if (!float || float.isDestroyed()) return openAskInApp(noteId);
    setFloatExpanded(true);
    float.setFocusable(true);
    float.focus();
    float.webContents.send('widget:ask');
    // some desktops (several Wayland compositors) never give focus to a window like this one: ask in the main window instead
    setTimeout(() => { if (float && !float.isDestroyed() && !float.isFocused()) openAskInApp(noteId); }, 400);
  };
  if (float && !float.webContents.isLoading()) open(); else float?.webContents.once('did-finish-load', open);
}
function openAskInApp(noteId) {
  showWindow();
  win?.webContents.executeJavaScript(`location.hash = '#/note/${noteId}'; setTimeout(() => document.querySelector('.as-ask input')?.focus(), 600);`).catch(() => {});
}
// A picture of the screen under the pointer, without the floating window in it, for "question on screen".
async function captureScreenQuestion(noteId) {
  if (process.platform === 'darwin' && systemPreferences.getMediaAccessStatus('screen') !== 'granted') throw new Error('Allow Undertalk to record the screen (System Settings → Privacy & Security → Screen Recording), then try again.');
  const display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
  const hid = float && !float.isDestroyed() && float.isVisible();
  if (hid) float.hide();
  await new Promise((r) => setTimeout(r, 150));
  try {
    const { width, height } = display.size;
    const scale = Math.min(1, 1568 / Math.max(width, height));
    const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: Math.round(width * scale), height: Math.round(height * scale) } });
    const src = sources.find((s) => String(s.display_id) === String(display.id)) || sources[0];
    if (!src || src.thumbnail.isEmpty()) throw new Error('Could not take a picture of the screen.');
    await backend.command('assistant.screenshot', { noteId, jpeg: src.thumbnail.toJPEG(80), opts: { mime: 'image/jpeg' } });
  } finally { if (hid && float && !float.isDestroyed()) float.showInactive(); }
}
const ASSISTANT_ACTIONS = {
  answer: () => assistantDo((id) => backend.command('assistant.action', { id, action: 'answer' })),
  regenerate: () => assistantDo((id) => backend.command('assistant.action', { id, action: 'regenerate' })),
  ask: () => assistantDo((id) => askFromShortcut(id)),
  toggle: () => assistantDo((id) => { const on = !backend.assistantState(id).enabled; backend.command('assistant.toggle', { id, on }); notify('Assistant', on ? 'On for this meeting.' : 'Off for this meeting.'); }),
  screenshot: () => assistantDo((id) => captureScreenQuestion(id)),
  prompter: () => assistantDo((id) => togglePrompter(id)),
  prompterPause: () => prompterCommand('pause'),
  prompterBack: () => prompterCommand('back'),
  prompterNext: () => prompterCommand('next'),
};
function registerAssistantKeys() {
  for (const k of assistantKeys) globalShortcut.unregister(k);
  assistantKeys = [];
  const cfg = backend.setting('assistant');
  if (!cfg.enabled) return;
  const dict = backend.setting('dictation');
  const { register, problems } = planHotkeys(cfg.hotkeys, { reserved: dict.enabled && dict.hotkey ? [dict.hotkey] : [] });
  const failed = problems.map((p) => `${p.accelerator || p.action} (${p.reason})`);
  for (const { action, accelerator } of register) {
    try {
      if (globalShortcut.register(accelerator, ASSISTANT_ACTIONS[action])) assistantKeys.push(accelerator);
      else failed.push(`${accelerator} (taken)`);
    } catch { failed.push(`${accelerator} (invalid)`); }
  }
  const report = failed.join(', ');
  if (report && report !== assistantKeysFailed) notify('Assistant shortcuts', `Not available: ${report}. Change them in Settings → Assistant.`);
  assistantKeysFailed = report;
}

// The dictation indicator (electron/pill.html): one small window, made once and kept hidden, so it is on screen the moment
// the key goes down. It never takes the focus and clicks go through it. It shows on the screen the pointer is on.
const PILL = { width: 560, height: 84 };
let pillLoaded = false;
let pillHide = null;
function pillCall(js) { if (pill && pillLoaded && !pill.isDestroyed()) pill.webContents.executeJavaScript(js, true).catch(() => {}); }
function ensurePill() {
  if (pill && !pill.isDestroyed()) return pill;
  pillLoaded = false;
  pill = new BrowserWindow({ ...PILL, show: false, frame: false, transparent: true, alwaysOnTop: true, focusable: false, skipTaskbar: true, resizable: false, hasShadow: false, webPreferences: { sandbox: true, contextIsolation: true, backgroundThrottling: false } });
  pill.setAlwaysOnTop(true, 'screen-saver');
  pill.setIgnoreMouseEvents(true);
  pill.webContents.once('did-finish-load', () => { pillLoaded = true; });
  pill.on('closed', () => { pill = null; pillLoaded = false; });
  pill.loadFile(path.join(__dirname, 'pill.html')).catch(() => {});
  return pill;
}
function updatePill(state) {
  clearTimeout(pillHide);
  if (state === 'idle') {
    pillCall(`pill.state('idle')`);
    pillHide = setTimeout(() => { if (pill && !pill.isDestroyed()) pill.hide(); }, 240);   // after it has faded out
    return;
  }
  const w = ensurePill();
  if (state === 'listening') {
    const wa = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea;
    w.setBounds({ x: Math.round(wa.x + (wa.width - PILL.width) / 2), y: wa.y + 10, ...PILL });   // top centre of that screen
  }
  const say = () => { pillCall(`pill.state(${JSON.stringify(state)})`); if (!w.isDestroyed() && !w.isVisible()) w.showInactive(); };
  if (pillLoaded) say(); else w.webContents.once('did-finish-load', say);
}
// Ready before the first dictation: the indicator window, and the speech engine (it takes a second or two to load).
// The speech engine is loaded ahead only when the person asked for it to stay ready (Settings → Models & performance): by default
// it loads at the first dictation, which loses nothing (the microphone opens first) and costs no memory until then.
function prepareDictation() {
  const cfg = backend.setting('dictation');
  if (!cfg.enabled) return;
  ensurePill();
  backend.command('dictation.keep').catch(() => { /* said when dictating */ });
  if (cfg.keepReady === 'always') backend.command('dictation.warm').catch(() => { /* no model yet, or it could not load: said when dictating */ });
}

// ---- floating recorder: a small always-on-top pill while recording and the app is out of sight ----
const widgetFile = () => path.join(app.getPath('userData'), 'widget.json');
const workAreas = () => screen.getAllDisplays().map((d) => d.workArea);

function savedFloatBounds() {
  try {
    const { x, y } = JSON.parse(fs.readFileSync(widgetFile(), 'utf8'));
    if (Number.isFinite(x) && Number.isFinite(y)) return placeWithin({ x, y, ...SIZE.collapsed }, workAreas());
  } catch { /* first run */ }
  return defaultBounds(screen.getPrimaryDisplay().workArea);
}

function rememberFloat() {
  clearTimeout(floatSaveTimer);
  floatSaveTimer = setTimeout(() => {
    if (!float || floatExpanded) return;
    const { x, y } = float.getBounds();
    try { fs.writeFileSync(widgetFile(), JSON.stringify({ x, y })); } catch { /* not worth failing for */ }
  }, 400);
}

function updateFloat() {
  if (!backend) return;
  clearTimeout(floatTimer);
  floatTimer = setTimeout(applyFloat, 120); // focus/blur arrive in bursts; decide once they settle
}

function applyFloat(force = false) {
  const main = win && !win.isDestroyed() ? { minimized: win.isMinimized(), visible: win.isVisible(), focused: win.isFocused() } : null;
  const recording = backend.recording().active || Date.now() < floatKeepUntil;
  if (force || shouldShow({ recording, mode: backend.setting('floatingRecorder'), main })) showFloat(); else hideFloat();
}

function showFloat() {
  if (float && !float.isDestroyed()) return;
  floatExpanded = false;
  const b = savedFloatBounds();
  float = new BrowserWindow({
    ...b, frame: false, transparent: true, resizable: false, minimizable: false, maximizable: false, fullscreenable: false,
    skipTaskbar: true, alwaysOnTop: true, focusable: false, hasShadow: false, show: false, title: 'Undertalk recorder',
    webPreferences: { preload: path.join(__dirname, 'widget-preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true, backgroundThrottling: false },
  });
  float.setAlwaysOnTop(true, 'floating');
  float.setVisibleOnAllWorkspaces?.(true, { visibleOnFullScreen: true });
  float.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  float.webContents.on('will-navigate', (e, u) => { if (!ours(u)) e.preventDefault(); });
  float.once('ready-to-show', () => { if (float && !float.isDestroyed()) float.showInactive(); });
  float.on('closed', () => { float = null; });
  float.loadURL(`${origin}/widget.html?token=${backend.token}`);
}

function hideFloat() {
  if (float && !float.isDestroyed()) float.destroy();
  float = null;
}

function setFloatExpanded(expanded) {
  if (!float || float.isDestroyed() || expanded === floatExpanded) return;
  const b = float.getBounds();
  const wa = screen.getDisplayMatching(b).workArea;
  let next;
  if (expanded) {
    floatAnchorRight = b.x + b.width / 2 > wa.x + wa.width / 2; // grow towards the middle of the screen
    const noteId = recordingNote();
    const big = expandedSize(!!noteId && backend.assistantState(noteId).active);
    next = { ...big, x: floatAnchorRight ? b.x + b.width - big.width : b.x, y: b.y };
  } else {
    next = { ...SIZE.collapsed, x: floatAnchorRight ? b.x + b.width - SIZE.collapsed.width : b.x, y: b.y };
  }
  floatExpanded = expanded;
  float.setBounds(placeWithin(next, workAreas()));
  if (!expanded) rememberFloat();
}

function wireFloat() {
  const mine = (e) => float && !float.isDestroyed() && e.sender === float.webContents;
  ipcMain.on('widget:expanded', (e, expanded) => { if (mine(e)) setFloatExpanded(!!expanded); });
  ipcMain.on('widget:drag-start', (e) => { if (mine(e)) floatDrag = float.getBounds(); });
  ipcMain.on('widget:drag-move', (e, dx, dy) => {
    if (!mine(e) || !floatDrag || !Number.isFinite(dx) || !Number.isFinite(dy)) return;
    const b = placeWithin({ ...floatDrag, x: floatDrag.x + dx, y: floatDrag.y + dy }, workAreas());
    const cur = float.getBounds();
    if (b.x !== cur.x || b.y !== cur.y) float.setPosition(b.x, b.y);
  });
  ipcMain.handle('widget:copy', (e, text) => {
    if (!mine(e) || typeof text !== 'string' || text.length > 4000) throw new Error('not allowed');
    clipboard.writeText(text);
    return true;
  });
  // the ask box of the assistant: focusable only while typing (it never takes the keyboard by itself)
  ipcMain.on('widget:focusable', (e, on) => {
    if (!mine(e)) return;
    float.setFocusable(!!on);
    if (!on) { float.blur(); return; }
    float.focus();
    // a desktop that never focuses a window like this one (several Wayland compositors): type the question in the main window
    setTimeout(() => { const id = recordingNote(); if (id && float && !float.isDestroyed() && !float.isFocused()) { float.setFocusable(false); openAskInApp(id); } }, 400);
  });
  ipcMain.on('widget:drag-end', (e) => { if (!mine(e)) return; floatDrag = null; rememberFloat(); });
  ipcMain.on('widget:open', (e, noteId) => {
    if (!mine(e)) return;
    showWindow();
    if (/^[\w-]{1,64}$/.test(noteId)) win?.webContents.executeJavaScript(`location.hash = '#/note/${noteId}?tab=transcript'`).catch(() => {});
  });
}

// ---- teleprompter: the assistant's suggestion in large text, in its own window at the top of the screen (electron/prompter.js) ----
const prompterFile = () => path.join(app.getPath('userData'), 'teleprompter.json');
const prompterAlive = () => prompter && !prompter.isDestroyed();

function applyPrompter() {
  if (!backend) return;
  const noteId = recordingNote();
  const show = shouldShowPrompter({
    enabled: backend.setting('teleprompter').enabled, recording: !!noteId,
    assistantOn: !!noteId && backend.assistantState(noteId).active, hidden: !!noteId && prompterHidden === noteId,
  });
  if (show) showPrompter(); else hidePrompter();
}

function prompterBounds() {
  let saved = null;
  try { saved = JSON.parse(fs.readFileSync(prompterFile(), 'utf8')); } catch { /* first run */ }
  return restorePrompterBounds(saved, workAreas()) || defaultPrompterBounds(screen.getPrimaryDisplay().workArea);
}

function rememberPrompter() {
  clearTimeout(prompterSaveTimer);
  prompterSaveTimer = setTimeout(() => {
    if (!prompterAlive()) return;
    try { fs.writeFileSync(prompterFile(), JSON.stringify(prompter.getBounds())); } catch { /* not worth failing for */ }
  }, 400);
}

function showPrompter() {
  if (prompterAlive()) return;
  prompter = new BrowserWindow({
    ...prompterBounds(), minWidth: PROMPTER_MIN.width, minHeight: PROMPTER_MIN.height,
    frame: false, transparent: true, resizable: true, minimizable: false, maximizable: false, fullscreenable: false,
    skipTaskbar: true, alwaysOnTop: true, focusable: false, hasShadow: false, show: false, title: 'Undertalk teleprompter',
    webPreferences: { preload: path.join(__dirname, 'prompter-preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true, backgroundThrottling: false },
  });
  prompter.setAlwaysOnTop(true, 'floating');
  prompter.setVisibleOnAllWorkspaces?.(true, { visibleOnFullScreen: true });
  prompter.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  prompter.webContents.on('will-navigate', (e, u) => { if (!ours(u)) e.preventDefault(); });
  prompter.once('ready-to-show', () => { if (prompterAlive()) prompter.showInactive(); });
  prompter.on('moved', rememberPrompter);
  prompter.on('resized', rememberPrompter);
  prompter.on('closed', () => { prompter = null; });
  prompter.loadURL(`${origin}/prompter.html?token=${backend.token}`);
}

function hidePrompter() {
  if (prompterAlive()) prompter.destroy();
  prompter = null;
}

// The show / hide shortcut: hiding lasts until the recording ends; showing needs the setting on.
function togglePrompter(noteId) {
  if (!backend.setting('teleprompter').enabled) { notify('Teleprompter', 'Switch the teleprompter on in Settings → Assistant first.'); return; }
  if (!backend.assistantState(noteId).active) { notify('Teleprompter', 'The assistant is off for this meeting: switch it on to see suggestions.'); return; }
  prompterHidden = prompterAlive() ? noteId : null;
  applyPrompter();
}

function prompterCommand(action) {
  if (prompterAlive()) prompter.webContents.send('prompter:cmd', action);
}

function wirePrompter() {
  const mine = (e) => prompterAlive() && e.sender === prompter.webContents;
  // A drag or a resize is the window's bounds when it began plus the pointer's total offset since: never a stream of deltas.
  ipcMain.on('prompter:grab', (e) => { if (mine(e)) prompterGrab = prompter.getBounds(); });
  ipcMain.on('prompter:drag', (e, dx, dy) => {
    if (!mine(e) || !prompterGrab || !Number.isFinite(dx) || !Number.isFinite(dy)) return;
    const b = placeWithin({ ...prompterGrab, x: prompterGrab.x + dx, y: prompterGrab.y + dy }, workAreas());
    prompter.setPosition(b.x, b.y);
  });
  ipcMain.on('prompter:resize', (e, dx, dy) => {
    if (!mine(e) || !prompterGrab || !Number.isFinite(dx) || !Number.isFinite(dy)) return;
    const wa = screen.getDisplayMatching(prompterGrab).workArea;
    const width = Math.round(Math.max(PROMPTER_MIN.width, Math.min(prompterGrab.width + dx, wa.x + wa.width - prompterGrab.x)));
    const height = Math.round(Math.max(PROMPTER_MIN.height, Math.min(prompterGrab.height + dy, wa.y + wa.height - prompterGrab.y)));
    prompter.setBounds({ x: prompterGrab.x, y: prompterGrab.y, width, height });
  });
  ipcMain.on('prompter:release', (e) => { if (!mine(e)) return; prompterGrab = null; rememberPrompter(); });
  ipcMain.on('prompter:hide', (e) => { if (!mine(e)) return; prompterHidden = recordingNote(); applyPrompter(); });
}

// ---- smoke test (WB_SMOKE=1): load the UI, check it rendered, exit ----
async function smoke() {
  try {
    const r = await win.webContents.executeJavaScript(`(async () => {
      const wait = (ms) => new Promise((r) => setTimeout(r, ms));
      await wait(500);
      const state = await fetch('/api/state').then((x) => x.json());
      return { title: document.title, sidebar: document.querySelectorAll('#sidebar a.door[href]').length, main: document.querySelector('#main h1')?.textContent || '', platform: state.platform, version: state.version,
               worklet: await fetch('/pcm-worklet.js').then((x) => x.status), widget: await Promise.all(['/widget.html', '/widget.js', '/widget.css'].map((u) => fetch(u).then((x) => x.status))),
               assistant: await Promise.all(['/views/assistant-panel.js', '/views/briefings.js', '/api/briefings', '/api/settings'].map((u) => fetch(u).then((x) => x.status))), gum: typeof navigator.mediaDevices?.getUserMedia, secure: window.isSecureContext };
    })()`);
    console.log('SMOKE_RESULT ' + JSON.stringify(r));
    let ok = r.title === 'Undertalk' && r.sidebar >= 4 && r.main && r.worklet === 200 && r.widget.every((x) => x === 200) && r.assistant.every((x) => x === 200);
    applyFloat(true); // the floating recorder must open, load its page and have its native bridge
    await new Promise((res) => { const t0 = Date.now(); const poll = () => (float && !float.webContents.isLoading() ? res() : Date.now() - t0 > 8000 ? res() : setTimeout(poll, 100)); poll(); });
    // the pill is drawn after the page asked the server for the settings and the recording: wait for it (up to 5 s), do not race it
    const fl = float ? await float.webContents.executeJavaScript(`(async () => { for (let i = 0; i < 50 && !document.querySelector('.pill'); i++) await new Promise((r) => setTimeout(r, 100)); return { bridge: typeof window.wbWidget?.dragMove, ask: typeof window.wbWidget?.focusInput, pill: !!document.querySelector('.pill'), root: document.getElementById('w')?.dataset.state }; })()`) : null;
    console.log('SMOKE_FLOAT ' + JSON.stringify(fl));
    if (!fl || fl.bridge !== 'function' || fl.ask !== 'function' || !fl.pill) ok = false;
    hideFloat();
    showPrompter(); // the teleprompter must open, load its page and have its native bridge
    await new Promise((res) => { const t0 = Date.now(); const poll = () => (prompterAlive() && !prompter.webContents.isLoading() ? res() : Date.now() - t0 > 8000 ? res() : setTimeout(poll, 100)); poll(); });
    const tp = prompterAlive() ? await prompter.webContents.executeJavaScript(`(async () => { for (let i = 0; i < 50 && !document.querySelector('.tp-text'); i++) await new Promise((r) => setTimeout(r, 100)); return { bridge: typeof window.wbPrompter?.grab, cmd: typeof window.wbPrompter?.onCmd, text: !!document.querySelector('.tp-text') }; })()`) : null;
    if (tp) Object.assign(tp, { bounds: prompter.getBounds(), workArea: screen.getPrimaryDisplay().workArea, focused: prompter.isFocused(), onTop: prompter.isAlwaysOnTop() });
    console.log('SMOKE_PROMPTER ' + JSON.stringify(tp));
    if (!tp || tp.bridge !== 'function' || tp.cmd !== 'function' || !tp.text) ok = false;
    hidePrompter();
    if (process.env.WB_SMOKE_MODELS) { // the ASR worker must run on Electron's own Node, as it does in the packaged app
      const { Models } = require('../src/asr/models');
      const { wavToPcm16 } = require('../src/audio/pcm');
      const m = new Models(process.env.WB_SMOKE_MODELS);
      const speakerModel = m.speakerInstalled() ? m.speakerPath() : null;
      await backend.engine.start(m.resolve('auto'), { vadPath: m.vadPath(), speakerModel });
      const pcm = wavToPcm16(fs.readFileSync(process.env.WB_SMOKE_WAV || path.join(ROOT, 'test', 'fixtures', 'hello.wav')));
      const text = await backend.engine.transcribe(pcm);
      console.log('SMOKE_ASR ' + text);
      if (speakerModel) { // the live path: VAD → recognizer → voice embedding, inside Electron's Node
        const { transcribePcm } = require('../src/recording/import');
        const segs = await transcribePcm(backend.engine, pcm);
        const dims = segs.map((x) => x.embedding?.length || 0);
        console.log('SMOKE_SPEAKER ' + JSON.stringify({ segments: segs.length, dims }));
        if (!segs.some((x) => x.embedding?.length)) ok = false;
        // the workers are Electron utility processes (src/core/worker-process.js), not copies of the app run as Node: the runAsNode fuse is off
        const workers = app.getAppMetrics().filter((p) => p.type === 'Utility').map((p) => p.name || p.serviceName || '?');
        console.log('SMOKE_WORKERS ' + JSON.stringify(workers));
        if (!workers.includes('speech-live')) ok = false;
        if (m.segmentationInstalled()) {   // the two speaker workers, one process per call: they must answer too (a short sample may hold no turn)
          const opts = { pcm, segmentation: m.segmentationPath(), embedding: speakerModel, threads: 2 };
          const sherpa = await require('../src/speakers/diarizer').diarize(opts);
          // onnxruntime-node ships no binding for an Intel Mac (darwin/x64: arm64 only), so the owned pipeline cannot run there and never could
          const ortRoot = path.join(path.dirname(require.resolve('onnxruntime-node')), '..');
          const ownedHere = fs.existsSync(path.join(ortRoot, 'bin', 'napi-v6', process.platform, process.arch, 'onnxruntime_binding.node'));
          const owned = ownedHere ? await require('../src/speakers/owned').diarizeOwned(opts) : null;
          console.log('SMOKE_DIARIZE ' + JSON.stringify({ sherpa: sherpa.turns.length, owned: owned ? owned.turns.length : `no onnxruntime binding for ${process.platform}/${process.arch}` }));
          if (!Array.isArray(sherpa.turns) || !Array.isArray(sherpa.voices)) ok = false;
          if (owned && (!Array.isArray(owned.turns) || !Array.isArray(owned.voices))) ok = false;
        }
      }
    }
    console.log(ok ? 'SMOKE_OK' : 'SMOKE_FAIL');
    await shutdown();
    app.exit(ok ? 0 : 1);
  } catch (e) { console.log('SMOKE_FAIL ' + e.message); app.exit(1); }
}

async function shutdown() {
  globalShortcut.unregisterAll();
  stopAllHolds();
  hideFloat();
  hidePrompter();
  // quick: the note is finished before the database closes; the long speaker pass is left to a job at the next start
  try { if (backend?.recording().active) await Promise.race([backend.command('recording.stop', { quick: true }), new Promise((r) => setTimeout(r, 15000))]); } catch { /* best effort */ }
  try { await backend?.close(); } catch { /* best effort */ }
}

app.on('second-instance', showWindow);
app.on('window-all-closed', () => { if (!tray || process.platform !== 'darwin') { quitting = true; app.quit(); } });
app.on('activate', () => { if (!win && backend) createWindow(`${origin}/?token=${backend.token}`); else showWindow(); });
let shuttingDown = false;
app.on('before-quit', (e) => {
  quitting = true;
  if (shuttingDown) return;
  shuttingDown = true;
  e.preventDefault();
  shutdown().catch((err) => console.error(err)).finally(() => app.exit(0));
});

app.whenReady().then(start).catch((e) => { console.error(e); if (e?.code === 'SCHEMA_TOO_NEW') dialog.showErrorBox('Undertalk', e.message); app.exit(1); });
