'use strict';
// The folder connector lists every file of a folder or vault before it reads any (src/connectors/folder.js). That listing used to run in
// one go on the app's main process, which is also its window and server: about 6 ms per 1,000 notes (125 ms for a 20,000-note vault,
// 0.6 s for 100,000), at every start and every 10 minutes. It is now a generator: the counters run through it as before, and the scan
// takes a turn off while it goes (every 15 ms), in the same order, with the same files.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { FolderConnector } = require('../src/connectors/folder');
const { tmpDir } = require('./helpers');

const write = (root, rel, text = 'x') => { const f = path.join(root, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); };
const make = (root, exclude = []) => new FolderConnector({ source: { id: 's', kind: 'obsidian', config: { path: root, exclude } }, items: null });

function tree(t) {
  const root = fs.realpathSync(tmpDir('wb-walk-', t));
  for (const rel of ['a.md', 'b.txt', 'c.png', 'Work/Clients/Acme.md', 'Work/Inbox.md', 'Work/.obsidian/app.json', '.obsidian/workspace.json', 'node_modules/x/y.md', '.git/HEAD', '.hidden/secret.md', 'Skipme/z.md', 'Deep/1/2/3/4/leaf.md', 'zeta.md', 'Work/notes.docx']) write(root, rel);
  fs.symlinkSync(path.join(root, 'Work'), path.join(root, 'linked-dir'));           // never followed
  fs.symlinkSync(path.join(root, 'a.md'), path.join(root, 'linked-file.md'));        // nor is a linked file
  return root;
}

test('files() gives what walk() always gave, in the same order: symlinks, dot folders, skipped and excluded folders and other file types left out', (t) => {
  const root = tree(t);
  const c = make(root, ['Skipme']);
  const viaWalk = []; c.walk(root, (abs, rel, st) => viaWalk.push([abs, rel, st.size]));
  const viaFiles = [...c.files(root)].map((f) => [f.abs, f.rel, f.st.size]);
  assert.deepEqual(viaFiles, viaWalk);
  const rels = viaFiles.map((f) => f[1]);
  assert.ok(rels.includes('Work/Clients/Acme.md') && rels.includes('Deep/1/2/3/4/leaf.md') && rels.includes('Work/notes.docx'));
  for (const gone of ['c.png', 'node_modules/x/y.md', '.git/HEAD', '.hidden/secret.md', 'Skipme/z.md', 'Work/.obsidian/app.json', 'linked-file.md']) assert.ok(!rels.includes(gone), `${gone} is not listed`);
  assert.ok(!rels.some((r) => r.startsWith('linked-dir')), 'a linked folder is not followed');
});

test('an unreadable folder or a file that vanishes while listing is skipped, as before', (t) => {
  const root = tree(t);
  const c = make(root);
  const real = fs.statSync;
  fs.statSync = (p, ...a) => { if (String(p).endsWith('Inbox.md')) throw Object.assign(new Error('gone'), { code: 'ENOENT' }); return real(p, ...a); };
  try { assert.ok(![...c.files(root)].some((f) => f.rel === 'Work/Inbox.md')); } finally { fs.statSync = real; }
  assert.ok([...c.files(path.join(root, 'nope'))].length === 0);
});

test('scan() lets the rest of the app run while it lists the files, not only while it reads them', async (t) => {
  const root = fs.realpathSync(tmpDir('wb-walk-', t));
  for (let i = 0; i < 150; i++) write(root, `d${i % 10}/n${i}.md`, `# n${i}\nbody`);
  let turns = 0, going = true;
  const spin = () => { if (!going) return; turns++; setImmediate(spin); };
  setImmediate(spin);
  let turnsWhenListed = -1;
  const items = {
    db: { exec() {} },
    fingerprints: () => { turnsWhenListed = turns; return new Map(); },     // asked for once the files are listed, before any is read
    upsert: () => ({ action: 'created', item: { id: 'i' } }), setMeta() {}, tombstoneMissing: () => 0,
  };
  const c = new FolderConnector({ source: { id: 's', kind: 'folder', config: { path: root } }, items });
  const out = await c.scan({ yieldMs: -1 });   // -1: a turn after every file (0 would wait for a whole millisecond to pass)
  going = false;
  assert.equal(out.total, 150);
  assert.equal(out.created, 150);
  assert.ok(turnsWhenListed >= 100, `the event loop turned ${turnsWhenListed} times while the 150 files were being listed`);
});

test('a scan that is cancelled while it lists stops', async (t) => {
  const root = fs.realpathSync(tmpDir('wb-walk-', t));
  for (let i = 0; i < 60; i++) write(root, `n${i}.md`);
  const ac = new AbortController();
  const items = { db: { exec() {} }, fingerprints: () => { throw new Error('the scan went on to read'); }, upsert() {}, setMeta() {}, tombstoneMissing: () => 0 };
  const c = new FolderConnector({ source: { id: 's', kind: 'folder', config: { path: root } }, items });
  setImmediate(() => ac.abort());
  await assert.rejects(c.scan({ yieldMs: -1, signal: ac.signal }), (e) => e.code === 'aborted');
});
