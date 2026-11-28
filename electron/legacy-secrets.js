'use strict';
// Saved API keys and tokens are sealed by the OS keystore (safeStorage). On macOS (Keychain) and Linux (libsecret, KWallet)
// the key is filed under the app's name, so after the rename to Undertalk the secrets WhisperBrain sealed cannot be opened.
// On Windows the key lives in the data folder itself (Local State) and simply moves with it.
//
// The way across: a second copy of the app starts under the old name (the helper below, with an empty throwaway profile),
// opens the old secrets and hands the plain text back through a pipe; this process seals them again under the new name
// and writes them back. Nothing touches the disk in the clear. A secret neither name can open stays as it was, and
// Settings asks the person to enter it again, as it already does for a keystore it cannot read.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const FLAG = '--undertalk-open-legacy-secrets';
const LEGACY_NAME = 'WhisperBrain';
const PREFIX = 'wbs1:';                                   // src/core/secret-box.js
const SEALED = /wbs1:[A-Za-z0-9+/=]+/g;
const PENDING = 'legacy-secrets-pending';                 // in the data folder: the secrets still have to be moved

// --- the helper (runs as its own Electron process) --------------------------------------------------------------------
function runHelper({ app, safeStorage, stdin = process.stdin, stdout = process.stdout }) {
  app.setName(LEGACY_NAME);
  app.setPath('userData', fs.mkdtempSync(path.join(os.tmpdir(), 'undertalk-legacy-')));
  if (app.dock) app.dock.hide();
  let input = '';
  stdin.setEncoding('utf8');
  stdin.on('data', (d) => { input += d; });
  const done = new Promise((resolve) => stdin.on('end', resolve));
  app.whenReady().then(async () => {
    await done;
    const out = [];
    for (const b64 of JSON.parse(input || '[]')) {
      try { out.push((await safeStorage.decryptStringAsync(Buffer.from(b64, 'base64'))).result); } catch { out.push(null); }
    }
    stdout.write(JSON.stringify(out) + '\n', () => { try { fs.rmSync(app.getPath('userData'), { recursive: true, force: true }); } catch { /* temp */ } app.exit(0); });
  });
}

// Start the helper and give it the sealed blobs (base64); resolves with the plain texts (null where it could not open one).
function openWithHelper(blobs, { spawn = require('node:child_process').spawn, execPath = process.execPath, args = [], timeoutMs = 30000 } = {}) {
  return new Promise((resolve) => {
    const env = { ...process.env };
    delete env.ELECTRON_RUN_AS_NODE;                     // the helper needs Electron itself, not plain Node
    const child = spawn(execPath, [...args, FLAG], { stdio: ['pipe', 'pipe', 'ignore'], env });
    let out = '';
    const timer = setTimeout(() => { try { child.kill(); } catch { /* gone */ } resolve(blobs.map(() => null)); }, timeoutMs);
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (d) => { out += d; });
    child.on('error', () => { clearTimeout(timer); resolve(blobs.map(() => null)); });
    child.on('close', () => {
      clearTimeout(timer);
      try { const r = JSON.parse(out.trim().split('\n').pop()); resolve(Array.isArray(r) && r.length === blobs.length ? r : blobs.map(() => null)); } catch { resolve(blobs.map(() => null)); }
    });
    child.stdin.end(JSON.stringify(blobs));
  });
}

// --- this process ------------------------------------------------------------------------------------------------------
// Seal again, under this app's name, every secret in the settings table that this name cannot open but the old one can.
// `open(buf)` / `seal(text)`: this process's safeStorage; `openLegacy(base64[])`: the helper. -> { moved, unreadable }
async function resealLegacySecrets(dbFile, { open, seal, openLegacy }) {
  if (!fs.existsSync(dbFile)) return { moved: 0, unreadable: 0 };
  const db = new DatabaseSync(dbFile);
  try {
    let rows;
    try { rows = db.prepare("SELECT key, value FROM settings WHERE value LIKE '%wbs1:%'").all(); } catch { return { moved: 0, unreadable: 0 }; }
    const stuck = new Set();
    for (const row of rows) {
      for (const s of String(row.value).match(SEALED) || []) {
        try { await open(Buffer.from(s.slice(PREFIX.length), 'base64')); } catch { stuck.add(s); }
      }
    }
    if (!stuck.size) return { moved: 0, unreadable: 0 };
    const list = [...stuck];
    const plain = await openLegacy(list.map((s) => s.slice(PREFIX.length)));
    const fresh = new Map();
    for (let i = 0; i < list.length; i++) if (typeof plain[i] === 'string') fresh.set(list[i], PREFIX + Buffer.from(await seal(plain[i])).toString('base64'));
    if (fresh.size) {
      const update = db.prepare('UPDATE settings SET value = ? WHERE key = ?');
      db.exec('BEGIN');
      try {
        for (const row of rows) {
          const v = String(row.value).replace(SEALED, (s) => fresh.get(s) || s);
          if (v !== row.value) update.run(v, row.key);
        }
        db.exec('COMMIT');
      } catch (e) { db.exec('ROLLBACK'); throw e; }
    }
    return { moved: fresh.size, unreadable: list.length - fresh.size };
  } finally { db.close(); }
}

module.exports = { FLAG, LEGACY_NAME, PENDING, runHelper, openWithHelper, resealLegacySecrets };
