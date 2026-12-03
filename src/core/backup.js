'use strict';
// A consistent copy of the whole database (SQLite's online backup, through node:sqlite: safe while the app runs and writes), into a
// folder the person chose, one file per backup, the newest few kept. The copy is made a batch of pages at a time, so the app (which is
// also its own server and window) keeps running while it is made; VACUUM INTO did it in one blocking call (0.5 s on a 400 MB database). The copy holds everything: meetings, notes read from folders, people, promises. It does NOT hold the files of the
// folders and vaults (those are the originals), the speech models, or the key that opens saved API keys: keep that file safe as well.
const fs = require('node:fs');
const path = require('node:path');
const { backup } = require('node:sqlite');

const KEEP = 10;
const PREFIX = 'undertalk-backup-';
const LEGACY_PREFIX = 'whisperbrain-backup-';   // made before the app was called Undertalk: still listed and rotated
const stamp = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}-${String(d.getHours()).padStart(2, '0')}${String(d.getMinutes()).padStart(2, '0')}${String(d.getSeconds()).padStart(2, '0')}`;

const PAGES_PER_STEP = 100;      // about 400 KB at a time, then the event loop gets a turn
const PARTIAL = '.partial';      // a copy being made: it gets its real name only when it is whole
const inFlight = new WeakSet();  // databases being copied now: one copy at a time

async function backupTo(db, dir, { now = new Date(), keep = KEEP } = {}) {
  const target = String(dir || '').trim();
  if (!target) throw Object.assign(new Error('Choose a folder for the backups first.'), { status: 400 });
  if (inFlight.has(db)) throw Object.assign(new Error('A backup is already being made.'), { status: 409 });
  fs.mkdirSync(target, { recursive: true });
  const real = fs.realpathSync(target);
  const file = path.join(real, `${PREFIX}${stamp(now)}.sqlite`);
  if (fs.existsSync(file)) throw Object.assign(new Error('A backup was just made. Try again in a moment.'), { status: 409 });
  inFlight.add(db);
  const partial = file + PARTIAL;
  try {
    sweepPartials(real);   // left by a copy that the app's closing cut short
    await backup(db, partial, { rate: PAGES_PER_STEP });
    try { fs.chmodSync(partial, 0o600); } catch { /* not supported on this fs */ }
    fs.renameSync(partial, file);
  } catch (e) {
    try { fs.rmSync(partial, { force: true }); } catch { /* gone */ }
    throw e;
  } finally { inFlight.delete(db); }
  const all = list(real);
  for (const old of all.slice(keep)) { try { fs.unlinkSync(old.file); } catch { /* already gone */ } }
  return { file, bytes: fs.statSync(file).size, kept: Math.min(all.length, keep) };
}

function sweepPartials(dir) {
  try { for (const f of fs.readdirSync(dir)) if ((f.startsWith(PREFIX) || f.startsWith(LEGACY_PREFIX)) && f.endsWith(`.sqlite${PARTIAL}`)) fs.rmSync(path.join(dir, f), { force: true }); } catch { /* not readable: nothing to clean */ }
}

// newest first
function list(dir) {
  try {
    return fs.readdirSync(dir).filter((f) => (f.startsWith(PREFIX) || f.startsWith(LEGACY_PREFIX)) && f.endsWith('.sqlite')).map((f) => ({ file: path.join(dir, f), name: f, at: fs.statSync(path.join(dir, f)).mtimeMs, bytes: fs.statSync(path.join(dir, f)).size })).sort((a, b) => b.at - a.at || b.name.localeCompare(a.name));
  } catch { return []; }
}

module.exports = { backupTo, list, PREFIX, KEEP };
