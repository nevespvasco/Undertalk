'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { createDebUpdater, installedFromDeb, newer, pickAsset, runInstall, LATEST, DOWNLOADS, DPKG_LIST } = require('../electron/deb-update');
const { createUpdates } = require('../electron/updates');
const { ROOT } = require('./helpers');

const DEB = Buffer.from('!<arch>\nnot really a package, but bytes with a known hash\n');
const SHA = crypto.createHash('sha256').update(DEB).digest('hex');
const release = (over = {}) => ({
  tag_name: 'v0.8.0', draft: false, prerelease: false,
  assets: [
    { name: 'WhisperBrain-0.8.0.AppImage', browser_download_url: `${DOWNLOADS}v0.8.0/WhisperBrain-0.8.0.AppImage`, digest: `sha256:${'a'.repeat(64)}`, size: 9 },
    { name: 'whisperbrain_0.8.0_amd64.deb', browser_download_url: `${DOWNLOADS}v0.8.0/whisperbrain_0.8.0_amd64.deb`, digest: `sha256:${SHA}`, size: DEB.length },
  ],
  ...over,
});
const body = (buf) => new ReadableStream({ start(c) { c.enqueue(new Uint8Array(buf)); c.close(); } });

// A fake GitHub: the API answer and the file; records every request.
function github({ rel = release(), file = DEB, status = 200 } = {}) {
  const calls = [];
  const fetchImpl = async (url, opts) => {
    calls.push({ url, opts });
    if (url === LATEST) return { ok: status === 200, status, json: async () => rel };
    return { ok: true, status: 200, body: body(file) };
  };
  return { fetchImpl, calls };
}
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'wb-deb-'));

test('a copy counts as installed from the .deb only when dpkg lists the running binary', () => {
  const list = '/.\n/opt\n/opt/WhisperBrain\n/opt/WhisperBrain/whisperbrain\n/usr/share/applications/whisperbrain.desktop\n';
  const base = { platform: 'linux', packaged: true, env: {}, execPath: '/opt/WhisperBrain/whisperbrain' };
  const readFile = (f) => { assert.equal(f, DPKG_LIST); return list; };
  assert.equal(installedFromDeb({ ...base, readFile }), true);
  assert.equal(installedFromDeb({ ...base, execPath: '/home/a/dev/node_modules/electron/dist/electron', readFile }), false, 'a copy run from elsewhere');
  assert.equal(installedFromDeb({ ...base, env: { APPIMAGE: '/a.AppImage' }, readFile }), false, 'the AppImage has its own updater');
  assert.equal(installedFromDeb({ ...base, packaged: false, readFile }), false, 'a development run never updates');
  assert.equal(installedFromDeb({ ...base, platform: 'darwin', readFile }), false);
  assert.equal(installedFromDeb({ ...base, readFile: () => { throw new Error('ENOENT'); } }), false, 'not installed by dpkg');
});

test('versions: only a strictly newer plain release counts', () => {
  assert.equal(newer('v0.8.0', '0.7.0'), true);
  assert.equal(newer('v0.10.0', '0.9.3'), true, 'numeric, not text, order');
  assert.equal(newer('v0.7.0', '0.7.0'), false);
  assert.equal(newer('v0.6.9', '0.7.0'), false, 'never a downgrade');
  assert.equal(newer('v1.0.0-beta.1', '0.7.0'), false, 'pre-release tags are not offered');
  assert.equal(newer('nonsense', '0.7.0'), false);
});

test('the asset is the .deb for this machine, from this project, with a checksum', () => {
  assert.deepEqual(pickAsset(release(), 'x64'), { version: '0.8.0', name: 'whisperbrain_0.8.0_amd64.deb', url: `${DOWNLOADS}v0.8.0/whisperbrain_0.8.0_amd64.deb`, size: DEB.length, sha256: SHA });
  assert.equal(pickAsset(release(), 'arm64'), null, 'no arm64 .deb in this release');
  const noDigest = release(); delete noDigest.assets[1].digest;
  assert.equal(pickAsset(noDigest, 'x64'), null, 'without a checksum nothing is installed as root');
  const elsewhere = release(); elsewhere.assets[1].browser_download_url = 'https://evil.example/whisperbrain_0.8.0_amd64.deb';
  assert.equal(pickAsset(elsewhere, 'x64'), null, 'only files of this project\'s releases');
});

test('check: a newer release is downloaded, verified and announced; the same version is not downloaded twice', async () => {
  const dir = tmp();
  fs.writeFileSync(path.join(dir, 'whisperbrain_0.7.5_amd64.deb'), 'old');
  const gh = github();
  const u = createDebUpdater({ dir, currentVersion: '0.7.0', arch: 'x64', fetchImpl: gh.fetchImpl });
  const events = [];
  for (const e of ['update-available', 'update-downloaded', 'update-not-available', 'error']) u.on(e, (i) => events.push([e, i?.version]));
  await u.checkForUpdates();
  assert.deepEqual(events, [['update-available', '0.8.0'], ['update-downloaded', '0.8.0']]);
  const file = path.join(dir, 'whisperbrain_0.8.0_amd64.deb');
  assert.deepEqual(fs.readFileSync(file), DEB);
  assert.equal(fs.statSync(file).mode & 0o077, 0, 'only this user can read or replace the file');
  assert.equal(fs.existsSync(path.join(dir, 'whisperbrain_0.7.5_amd64.deb')), false, 'older downloads are cleaned up');
  assert.match(gh.calls[0].opts.headers['User-Agent'], /updater/i);
  assert.ok(!JSON.stringify(gh.calls).match(/@|token/i), 'nothing personal is sent');

  await u.checkForUpdates();
  assert.equal(gh.calls.filter((c) => c.url !== LATEST).length, 1, 'downloaded once');
  assert.deepEqual(events.at(-1), ['update-downloaded', '0.8.0']);

  // a restart keeps the verified file: a new updater finds it and does not download it again
  const gh2 = github();
  const again = createDebUpdater({ dir, currentVersion: '0.7.0', arch: 'x64', fetchImpl: gh2.fetchImpl });
  await again.checkForUpdates();
  assert.equal(gh2.calls.length, 1, 'only the API was asked');
  assert.equal(again.downloaded.version, '0.8.0');
});

test('check: up to date, draft or pre-release -> update-not-available, nothing downloaded', async () => {
  for (const [rel, current] of [[release(), '0.8.0'], [release({ draft: true }), '0.7.0'], [release({ prerelease: true }), '0.7.0']]) {
    const gh = github({ rel });
    const u = createDebUpdater({ dir: tmp(), currentVersion: current, arch: 'x64', fetchImpl: gh.fetchImpl });
    let none = 0; u.on('update-not-available', () => none++);
    await u.checkForUpdates();
    assert.equal(none, 1);
    assert.equal(gh.calls.length, 1);
  }
});

test('a file that does not match its checksum is thrown away and reported, never kept', async () => {
  const dir = tmp();
  const u = createDebUpdater({ dir, currentVersion: '0.7.0', arch: 'x64', fetchImpl: github({ file: Buffer.from('tampered') }).fetchImpl });
  const errors = []; u.on('error', (e) => errors.push(e.message));
  await assert.rejects(u.checkForUpdates(), /checksum/);
  assert.equal(errors.length, 1);
  assert.deepEqual(fs.readdirSync(dir), []);
  assert.equal((await u.install()).reason, 'nothing', 'nothing to install');
});

test('GitHub errors are reported through the event and the promise, like electron-updater', async () => {
  const u = createDebUpdater({ dir: tmp(), currentVersion: '0.7.0', arch: 'x64', fetchImpl: github({ status: 403 }).fetchImpl });
  const errors = []; u.on('error', (e) => errors.push(e.message));
  await assert.rejects(u.checkForUpdates(), /HTTP 403/);
  assert.deepEqual(errors, ['GitHub answered HTTP 403']);
});

test('install: pkexec apt-get with the downloaded file; a closed password dialog, no pkexec and apt errors are told apart', async () => {
  const seen = [];
  const exec = (outcome) => (cmd, args, opts, cb) => { seen.push([cmd, ...args]); setImmediate(() => cb(outcome.err || null, outcome.stdout || '', outcome.stderr || '')); };
  assert.deepEqual(await runInstall('/x/w.deb', { exec: exec({}) }), { ok: true });
  assert.deepEqual(seen[0], ['pkexec', '/usr/bin/apt-get', 'install', '-y', '--no-install-recommends', '/x/w.deb'], 'apt by absolute path, the file by absolute path');
  assert.equal((await runInstall('/x/w.deb', { exec: exec({ err: Object.assign(new Error('x'), { code: 126 }) }) })).reason, 'cancelled');
  assert.equal((await runInstall('/x/w.deb', { exec: exec({ err: Object.assign(new Error('x'), { code: 'ENOENT' }) }) })).reason, 'no-pkexec');
  const failed = await runInstall('/x/w.deb', { exec: exec({ err: Object.assign(new Error('x'), { code: 100 }), stderr: 'a\nb\nc\nE: Unable to locate package' }) });
  assert.equal(failed.reason, 'failed');
  assert.match(failed.detail, /Unable to locate/);

  const dir = tmp();
  const u = createDebUpdater({ dir, currentVersion: '0.7.0', arch: 'x64', fetchImpl: github().fetchImpl, exec: exec({}) });
  await u.checkForUpdates();
  const r = await u.install();
  assert.equal(r.ok, true);
  assert.equal(seen.at(-1).at(-1), path.join(dir, 'whisperbrain_0.8.0_amd64.deb'));
  assert.equal(fs.existsSync(r.file), false, 'the installed file is removed');
});

test('the .deb updater plugs into the shared schedule: asks once downloaded, never during a recording', async () => {
  const u = createDebUpdater({ dir: tmp(), currentVersion: '0.7.0', arch: 'x64', fetchImpl: github().fetchImpl });
  const asked = []; let busy = true; let restarts = 0; const notes = [];
  const updates = createUpdates({ updater: u, enabled: () => true, busy: () => busy, ask: async (v) => { asked.push(v); return true; }, notify: (t, b) => notes.push(b), restart: async () => { restarts++; }, setTimer: () => ({ unref() {} }), clearTimer: () => {} });
  await updates.check();
  assert.equal(asked.length, 0);
  assert.match(notes[0], /0\.8\.0.*recording ends/);
  busy = false;
  await updates.offer();
  assert.deepEqual(asked, ['0.8.0']);
  assert.equal(restarts, 1);
});

test('main.js uses the .deb updater only for a copy installed from the .deb, and installs before shutting down', () => {
  const main = fs.readFileSync(path.join(ROOT, 'electron/main.js'), 'utf8');
  assert.match(main, /installedFromDeb\(\{[^}]*execPath: process\.execPath/);
  const restart = main.slice(main.indexOf('if (deb) {'), main.indexOf('app.relaunch(); // the binary'));
  assert.ok(restart.indexOf('updater.install()') < restart.indexOf('await shutdown()'), 'a cancelled password dialog must leave the app running');
});
