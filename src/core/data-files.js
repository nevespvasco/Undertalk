'use strict';
// Names of the data on disk, and the one-time move from the names the app had before it was called Undertalk
// (WhisperBrain). Everything is renamed in place and only when the new name is not there yet, so running it twice, or
// after a downgrade and upgrade, never overwrites anything. docs/rebrand.md.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const DB_FILE = 'undertalk.sqlite';
const LEGACY_DB_FILE = 'whisperbrain.sqlite';
const LEGACY_APP_DIR = 'WhisperBrain';   // the desktop app's folder under the OS's app-data folder
const APP_DIR = 'Undertalk';

// The database and what lives next to it (-wal, -shm, the copies made before each schema update: .before-vN).
// Returns the names it renamed.
function renameLegacyDb(dataDir, fsImpl = fs) {
  if (fsImpl.existsSync(path.join(dataDir, DB_FILE))) return [];
  if (!fsImpl.existsSync(path.join(dataDir, LEGACY_DB_FILE))) return [];
  const moved = [];
  for (const f of fsImpl.readdirSync(dataDir)) {
    if (!f.startsWith(LEGACY_DB_FILE)) continue;
    const to = DB_FILE + f.slice(LEGACY_DB_FILE.length);
    if (fsImpl.existsSync(path.join(dataDir, to))) continue;
    fsImpl.renameSync(path.join(dataDir, f), path.join(dataDir, to));
    moved.push(f);
  }
  return moved;
}

// Is another copy of the app running from this folder? Chromium keeps a SingletonLock symlink ("host-pid") in the profile
// on Linux and macOS. On Windows the folder cannot be renamed while it is open, which renameSync reports itself.
function profileInUse(dir, { fsImpl = fs, hostname = os.hostname(), alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } } } = {}) {
  let target;
  try { target = fsImpl.readlinkSync(path.join(dir, 'SingletonLock')); } catch { return false; }
  const m = /^(.*)-(\d+)$/.exec(String(target));
  if (!m) return true;                         // a lock we cannot read: assume it is held
  if (m[1] !== hostname) return true;          // held from another machine (a shared home folder): do not touch it
  return alive(Number(m[2]));
}

// The desktop app's data folder: <appData>/Undertalk, moved from <appData>/WhisperBrain the first time.
// -> { dir, moved, busy }: busy = the old folder is in use (WhisperBrain still running), so this start keeps using it.
function moveAppData(appData, { fsImpl = fs, inUse = (d) => profileInUse(d, { fsImpl }) } = {}) {
  const to = path.join(appData, APP_DIR), from = path.join(appData, LEGACY_APP_DIR);
  if (fsImpl.existsSync(to) || !fsImpl.existsSync(from)) return { dir: to, moved: false, busy: false };
  if (inUse(from)) return { dir: from, moved: false, busy: true };
  try { fsImpl.renameSync(from, to); } catch { return { dir: from, moved: false, busy: true }; }   // Windows: open files
  return { dir: to, moved: true, busy: false };
}

// The headless server's and the MCP server's folder: $UNDERTALK_DATA (or the older $WHISPERBRAIN_DATA), else
// ~/.local/share/undertalk, moved from ~/.local/share/whisperbrain the first time.
// move: false (the MCP server, which is read-only) reads a whisperbrain folder where it is instead of renaming it.
function serverDataDir(env = process.env, { fsImpl = fs, home = os.homedir(), move = true } = {}) {
  if (env.UNDERTALK_DATA) return env.UNDERTALK_DATA;
  if (env.WHISPERBRAIN_DATA) return env.WHISPERBRAIN_DATA;
  const base = env.XDG_DATA_HOME || path.join(home, '.local', 'share');
  const to = path.join(base, 'undertalk'), from = path.join(base, 'whisperbrain');
  if (!fsImpl.existsSync(to) && fsImpl.existsSync(from)) {
    if (!move) return from;
    try { fsImpl.renameSync(from, to); } catch { return from; }
  }
  return to;
}

// Electron's appData for this system (what app.getPath('appData') gives): the desktop app's folder is <appData>/Undertalk.
function desktopAppData(env = process.env, { platform = process.platform, home = os.homedir() } = {}) {
  const p = platform === 'win32' ? path.win32 : path.posix;
  if (platform === 'darwin') return p.join(home, 'Library', 'Application Support');
  if (platform === 'win32') return env.APPDATA || p.join(home, 'AppData', 'Roaming');
  return env.XDG_CONFIG_HOME || p.join(home, '.config');
}

// Where the MCP server reads when no --data is given. Read-only: it looks, it never moves or renames anything.
//   1. $UNDERTALK_DATA / $WHISPERBRAIN_DATA, when set (the same variables the headless server follows);
//   2. the desktop app's folder, when it holds the database (<appData>/Undertalk, or <appData>/WhisperBrain when the
//      app kept using it because WhisperBrain was still running, see moveAppData);
//   3. the headless server's folder, as before (so a missing database is reported against a documented folder).
function mcpDataDir(env = process.env, { fsImpl = fs, home = os.homedir(), platform = process.platform } = {}) {
  if (env.UNDERTALK_DATA) return env.UNDERTALK_DATA;
  if (env.WHISPERBRAIN_DATA) return env.WHISPERBRAIN_DATA;
  const p = platform === 'win32' ? path.win32 : path.posix;
  const appData = desktopAppData(env, { platform, home });
  for (const name of [APP_DIR, LEGACY_APP_DIR]) {
    const dir = p.join(appData, name);
    if (fsImpl.existsSync(p.join(dir, DB_FILE))) return dir;
  }
  return serverDataDir(env, { fsImpl, home, move: false });
}

module.exports = { DB_FILE, LEGACY_DB_FILE, APP_DIR, LEGACY_APP_DIR, renameLegacyDb, profileInUse, moveAppData, serverDataDir, desktopAppData, mcpDataDir };
