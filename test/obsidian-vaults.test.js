'use strict';
// Several Obsidian vaults in one folder (specs/obsidian-vaults): each is found, read as a source of its own, links back to its own
// vault, and the Notes & files page can show what each vault holds, folder by folder.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { open } = require('../src/core/db');
const { ItemStore } = require('../src/items/store');
const { FolderConnector, findVaults } = require('../src/connectors/folder');
const { createApp } = require('../src/server/app');
const { createServer } = require('../src/server/http');
const { tmpDir, ROOT } = require('./helpers');

const fakePlatform = () => ({
  id: 'fake', session: 'test', capture: { mic: 'renderer', system: 'renderer' },
  async capabilities() { return { platform: 'fake', mic: true, systemAudio: true, paste: false, notes: [] }; },
  async listMics() { return []; }, createMicSource() { return null; }, async createSystemSource() { return null; },
  async micActivity() { return { supported: false, active: false, apps: [] }; }, async paste() { return { ok: false }; }, clipboard: null,
});
const write = (root, rel, text) => { const f = path.join(root, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); return f; };
const until = async (fn, ms = 6000) => { const t0 = Date.now(); while (!(await fn())) { if (Date.now() - t0 > ms) throw new Error('timed out'); await new Promise((r) => setTimeout(r, 25)); } };

// A folder like ~/Documents/Obsidian: a vault itself (it has .obsidian) that holds two more vaults.
function twoVaults(t) {
  const root = tmpDir('wb-vaults-', t);
  write(root, '.obsidian/app.json', '{}');
  write(root, 'Work/.obsidian/app.json', '{}');
  write(root, 'Work/Clients/Acme.md', '# Acme\nRenewal in March.');
  write(root, 'Work/Inbox.md', '# Inbox\nCall the bank.');
  write(root, 'Social/.obsidian/app.json', '{}');
  write(root, 'Social/Friends.md', '# Friends\nDinner on Friday.');
  write(root, 'Social/Meetings/Standup.md', '# Standup\nwritten by hand');
  write(root, 'node_modules/x/.obsidian/app.json', '{}');
  return fs.realpathSync(root);
}

test('the vaults inside a folder are found, each with how many notes it has', (t) => {
  const root = twoVaults(t);
  assert.deepEqual(findVaults(root).map((v) => [v.name, v.path, v.files]), [['Social', path.join(root, 'Social'), 2], ['Work', path.join(root, 'Work'), 2]]);
  assert.deepEqual(findVaults(path.join(root, 'Work')), [], 'a single vault holds no other vault');
  const st = new ItemStore(open(':memory:'));
  const check = new FolderConnector({ source: { id: 'check', kind: 'obsidian', config: { path: root } }, items: st }).check();
  assert.equal(check.vaults.length, 2, 'the folder check names the vaults inside it');
});

test('a note in a vault inside the folder opens in that vault, not in the folder around it', async (t) => {
  const root = twoVaults(t);
  const st = new ItemStore(open(':memory:'));
  const src = st.addSource({ kind: 'obsidian', name: 'All', config: { path: root } });
  await new FolderConnector({ source: src, items: st }).scan();
  assert.equal(st.byExternal(src.id, 'Work/Clients/Acme.md').uri, 'obsidian://open?vault=Work&file=Clients%2FAcme');
  assert.equal(st.byExternal(src.id, 'Social/Friends.md').uri, 'obsidian://open?vault=Social&file=Friends');
});

test('Notes & files can be narrowed to one folder of a source, and lists the folders with how many notes each has', async (t) => {
  const root = twoVaults(t);
  const st = new ItemStore(open(':memory:'));
  const src = st.addSource({ kind: 'obsidian', name: 'Work', config: { path: path.join(root, 'Work') } });
  await new FolderConnector({ source: src, items: st }).scan();
  assert.deepEqual(st.folders(src.id), [{ folder: '', n: 1 }, { folder: 'Clients', n: 1 }], 'the vault root first, then each top folder');
  assert.deepEqual(st.list({ sourceId: src.id, folder: 'Clients' }).map((i) => i.title), ['Acme']);
  assert.deepEqual(st.list({ sourceId: src.id, folder: '' }).map((i) => i.title), ['Inbox'], 'only the notes at the top of the vault');
  assert.equal(st.list({ sourceId: src.id }).length, 2, 'no folder: everything');
  assert.deepEqual(st.list({ sourceId: src.id, folder: '%' }), [], 'a folder name is matched literally');
});

test('reading the Obsidian folder adds each vault in it as its own source, and never leaves out a whole vault', async (t) => {
  const root = twoVaults(t);
  const dataDir = tmpDir('wb-api-', t);
  const app = createApp({ dataDir, platform: fakePlatform(), version: 'test' });
  const srv = createServer(app, { uiDir: path.join(ROOT, 'ui') });
  const { port, token } = await srv.listen(0);
  t.after(async () => { await srv.close(); app.close(); });
  const call = async (method, p, body) => { const r = await fetch(`http://127.0.0.1:${port}${p}`, { method, headers: { Cookie: `wb_token=${token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined }); return { status: r.status, body: await r.json().catch(() => null) }; };
  await app.ready;

  // the meetings folder of the Obsidian settings is "Social": a whole vault. It must still be read.
  const r = await call('POST', '/api/sources/obsidian', { path: root, meetingsFolder: 'Social' });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.added.map((s) => s.name), ['Social', 'Work']);
  const social = r.body.added.find((s) => s.name === 'Social');
  assert.equal(social.kind, 'obsidian');
  assert.deepEqual(social.config.exclude, [], 'a vault is never excluded as a whole');
  await until(async () => (await call('GET', `/api/items?source=${social.id}`)).body.items.length === 2);
  const folders = (await call('GET', `/api/items/folders?source=${social.id}`)).body;
  assert.deepEqual(folders, [{ folder: '', n: 1 }, { folder: 'Meetings', n: 1 }]);
  assert.equal((await call('GET', `/api/items?source=${social.id}&folder=Meetings`)).body.items[0].title, 'Standup');

  // again: nothing is added twice
  const again = await call('POST', '/api/sources/obsidian', { path: root, meetingsFolder: 'Social' });
  assert.deepEqual([again.body.added.length, again.body.already.length], [0, 2]);
});

test('a meetings folder inside a vault is left out of that vault only', async (t) => {
  const root = twoVaults(t);
  const dataDir = tmpDir('wb-api-', t);
  const app = createApp({ dataDir, platform: fakePlatform(), version: 'test' });
  t.after(() => app.close());
  await app.ready;
  const r = app.sources.addObsidian({ path: root, meetingsFolder: 'Social/Meetings' });
  assert.deepEqual(r.added.find((s) => s.name === 'Social').config.exclude, ['Meetings']);
  assert.deepEqual(r.added.find((s) => s.name === 'Work').config.exclude, []);
  app.sources.stop();
});

test('a single vault is added as one source, with its meetings folder left out as before', async (t) => {
  const vault = tmpDir('wb-vault-', t);
  write(vault, '.obsidian/app.json', '{}');
  write(vault, 'Note.md', '# Note');
  const dataDir = tmpDir('wb-api-', t);
  const app = createApp({ dataDir, platform: fakePlatform(), version: 'test' });
  t.after(() => app.close());
  await app.ready;
  const r = app.sources.addObsidian({ path: vault, meetingsFolder: 'Meetings' });
  assert.equal(r.added.length, 1);
  assert.equal(r.added[0].config.path, fs.realpathSync(vault));
  assert.deepEqual(r.added[0].config.exclude, ['Meetings']);
  assert.throws(() => app.sources.addObsidian({ path: path.join(vault, 'nope') }), /does not exist/);
  app.sources.stop();
});

test('notes in the outer folder but outside its vaults are read too, without reading the vaults twice', async (t) => {
  const root = twoVaults(t);
  write(root, 'Loose.md', '# Loose\nnot in any vault');
  const dataDir = tmpDir('wb-api-', t);
  const app = createApp({ dataDir, platform: fakePlatform(), version: 'test' });
  t.after(() => app.close());
  await app.ready;
  const r = app.sources.addObsidian({ path: root });
  const outer = r.added.find((s) => s.config.path === root);
  assert.ok(outer, 'the outer folder is a source of its own');
  assert.deepEqual([...outer.config.exclude].sort(), ['Social', 'Work']);
  app.sources.stop();
});
