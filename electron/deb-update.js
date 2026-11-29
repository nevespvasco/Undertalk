'use strict';
// Updates for the Linux .deb. electron-updater only replaces an AppImage; a .deb belongs to the package manager, so the
// app never writes into /opt itself. Instead it finds the new .deb on the project's GitHub Releases, downloads it into
// its own folder, checks it against the SHA-256 GitHub publishes for that file, and installs it through apt with
// pkexec, which shows the system's own password dialog. Nothing runs as root without the person typing their password.
//
// The object below speaks the part of electron-updater's interface that updates.js uses (events update-available,
// update-not-available, update-downloaded, error; checkForUpdates()), so the schedule, the "not during a recording"
// rule and the questions are the same code for every installer. Everything that touches the system is injected.

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { EventEmitter } = require('node:events');
const { Readable, Transform } = require('node:stream');
const { pipeline } = require('node:stream/promises');
const { execFile } = require('node:child_process');

const OWNER = 'nevespvasco';
const REPO = 'Undertalk';
const PACKAGE = 'undertalk';
const LATEST = `https://api.github.com/repos/${OWNER}/${REPO}/releases/latest`;
const DOWNLOADS = `https://github.com/${OWNER}/${REPO}/releases/download/`;
// the repository was called WhisperBrain until 0.9.0; GitHub may still hand out download links under that name
const LEGACY_DOWNLOADS = `https://github.com/${OWNER}/WhisperBrain/releases/download/`;
const DPKG_LIST = `/var/lib/dpkg/info/${PACKAGE}.list`;
const DEB_ARCH = { x64: 'amd64', arm64: 'arm64', arm: 'armhf' };

// Was this copy installed from our .deb? dpkg lists every file a package put on disk; the running binary must be one of them.
function installedFromDeb({ platform, packaged, env = {}, execPath, readFile = (f) => fs.readFileSync(f, 'utf8') }) {
  if (platform !== 'linux' || !packaged || env.APPIMAGE) return false;
  try { return readFile(DPKG_LIST).split('\n').includes(execPath); } catch { return false; }
}

// '0.7.0' / 'v0.7.0' -> [0, 7, 0]; anything else -> null (a pre-release tag such as 1.0.0-beta is never offered)
function parseVersion(v) {
  const m = /^v?(\d+)\.(\d+)\.(\d+)$/.exec(String(v || '').trim());
  return m ? m.slice(1).map(Number) : null;
}
function newer(candidate, current) {
  const a = parseVersion(candidate), b = parseVersion(current);
  if (!a || !b) return false;
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] > b[i];
  return false;
}

// The .deb of this release for this machine, with the hash GitHub computed when it was uploaded. null when the release has none.
function pickAsset(release, arch) {
  const version = String(release?.tag_name || '').replace(/^v/, '');
  const name = `${PACKAGE}_${version}_${DEB_ARCH[arch] || arch}.deb`;
  const a = (release?.assets || []).find((x) => x.name === name);
  const sha256 = /^sha256:([0-9a-f]{64})$/i.exec(a?.digest || '')?.[1]?.toLowerCase();
  const from = String(a?.browser_download_url || '');
  if (!a || !sha256 || !(from.startsWith(DOWNLOADS) || from.startsWith(LEGACY_DOWNLOADS))) return null;
  return { version, name, url: a.browser_download_url, size: a.size, sha256 };
}

function sha256File(file) {
  return new Promise((resolve, reject) => {
    const h = crypto.createHash('sha256');
    fs.createReadStream(file).on('error', reject).on('data', (d) => h.update(d)).on('end', () => resolve(h.digest('hex')));
  });
}

// pkexec apt-get install. apt (not dpkg -i) so a new dependency is pulled in too. Resolves { ok } or { ok:false, reason }:
// 'cancelled' (the password dialog was closed), 'no-pkexec', or 'failed' with apt's last lines.
function runInstall(file, { exec = execFile } = {}) {
  return new Promise((resolve) => {
    // pkexec clears the environment; apt-get -y with no terminal asks nothing for this package (it has no debconf questions)
    exec('pkexec', ['/usr/bin/apt-get', 'install', '-y', '--no-install-recommends', file], { maxBuffer: 4 << 20 }, (err, stdout, stderr) => {
      if (!err) return resolve({ ok: true });
      if (err.code === 'ENOENT') return resolve({ ok: false, reason: 'no-pkexec' });
      if (err.code === 126) return resolve({ ok: false, reason: 'cancelled' }); // pkexec: the person dismissed the dialog
      const tail = String(stderr || stdout || err.message).trim().split('\n').slice(-3).join(' ');
      resolve({ ok: false, reason: 'failed', detail: tail });
    });
  });
}

// dir: where downloads go (inside the app's own data folder, not a shared /tmp). currentVersion: app.getVersion().
function createDebUpdater({ dir, currentVersion, arch = process.arch, fetchImpl = globalThis.fetch, exec = execFile, userAgent = `${REPO}-updater` }) {
  const u = new EventEmitter();
  // set by updates.js for electron-updater; meaningless here (this always downloads, never installs on quit)
  Object.assign(u, { autoDownload: true, autoInstallOnAppQuit: false, allowPrerelease: false, allowDowngrade: false, logger: null });
  let downloaded = null; // { version, file }
  const log = (m) => u.logger?.info?.(m);

  async function download(asset) {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const file = path.join(dir, asset.name);
    for (const f of fs.readdirSync(dir)) if (f !== asset.name && /\.deb(\.part)?$/.test(f)) fs.rmSync(path.join(dir, f), { force: true }); // older versions
    if (fs.existsSync(file) && await sha256File(file) === asset.sha256) return file; // already here from an earlier run
    const res = await fetchImpl(asset.url, { headers: { 'User-Agent': userAgent }, redirect: 'follow' });
    if (!res.ok || !res.body) throw new Error(`download failed: HTTP ${res.status}`);
    const part = `${file}.part`;
    const h = crypto.createHash('sha256');
    const hash = new Transform({ transform(chunk, _e, cb) { h.update(chunk); cb(null, chunk); } });
    await pipeline(Readable.fromWeb(res.body), hash, fs.createWriteStream(part, { mode: 0o600 }));
    const got = h.digest('hex');
    if (got !== asset.sha256) { fs.rmSync(part, { force: true }); throw new Error('the downloaded file does not match the checksum GitHub lists for it'); }
    fs.renameSync(part, file);
    return file;
  }

  // Like electron-updater: reports through the events, and also rejects on failure (updates.js reports the event only).
  u.checkForUpdates = async () => {
    try {
      const res = await fetchImpl(LATEST, { headers: { Accept: 'application/vnd.github+json', 'User-Agent': userAgent } });
      if (!res.ok) throw new Error(`GitHub answered HTTP ${res.status}`);
      const release = await res.json();
      if (release.draft || release.prerelease || !newer(release.tag_name, currentVersion)) { u.emit('update-not-available', { version: currentVersion }); return null; }
      const asset = pickAsset(release, arch);
      if (!asset) throw new Error(`release ${release.tag_name} has no .deb for ${arch} with a checksum`);
      if (downloaded?.version === asset.version) { u.emit('update-downloaded', { version: asset.version }); return downloaded; }
      u.emit('update-available', { version: asset.version });
      const file = await download(asset);
      downloaded = { version: asset.version, file };
      log(`update ${asset.version} downloaded to ${file}`);
      u.emit('update-downloaded', { version: asset.version });
      return downloaded;
    } catch (e) {
      u.emit('error', e);
      throw e;
    }
  };

  // Installs the downloaded .deb (asks for the password). The app keeps running meanwhile; the caller restarts it on { ok: true }.
  u.install = async () => {
    if (!downloaded) return { ok: false, reason: 'nothing' };
    const r = await runInstall(downloaded.file, { exec });
    if (r.ok) fs.rmSync(downloaded.file, { force: true });
    return { ...r, file: downloaded.file };
  };
  Object.defineProperty(u, 'downloaded', { get: () => downloaded });
  return u;
}

module.exports = { createDebUpdater, installedFromDeb, parseVersion, newer, pickAsset, runInstall, LATEST, DOWNLOADS, DPKG_LIST };
