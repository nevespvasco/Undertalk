'use strict';
// Ticking a task at its source (specs/task-write-back/spec.md, docs/adr/0011-writes-outside-the-app.md): the checkbox of one line of a vault
// file, proposed, shown as a diff, applied only on approval and only if the line is still what was read.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { open } = require('../src/core/db');
const { ItemStore } = require('../src/items/store');
const { FolderConnector } = require('../src/connectors/folder');
const { Actions } = require('../src/brain/actions');
const { AccessLog } = require('../src/access/log');
const { can, grantColumns } = require('../src/access/grants');
const { Tasks, obsidianAdapter } = require('../src/brain/tasks');
const { setTaskState, lineHash } = require('../src/brain/vault-write');
const { HANDLERS } = require('../src/brain/actions-vault');
const { tmpDir } = require('./helpers');

const NOW = new Date(2026, 11, 2, 10, 0, 0).getTime();
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');

// ---- the pure edit ----
test('ticking changes only the checkbox; unticking puts it back byte for byte', () => {
  const src = '# Plan\n- [ ] Call Rui\n- [x] Book room\n';
  const r = setTaskState(src, 2, true);
  assert.equal(r.text, '# Plan\n- [x] Call Rui\n- [x] Book room\n');
  assert.equal(r.changed, true);
  assert.equal(setTaskState(r.text, 2, false).text, src);
});

test('CRLF, BOM, tabs, nested lists, numbered lists and the last line without a newline are kept as they are', () => {
  const crlf = Buffer.from('﻿# Plan\r\n- [ ] A\r\n  - [ ] B\r\n\t- [ ] C\r\n1. [ ] D\r\n* [ ] E', 'utf8');
  let text = crlf.toString('utf8');
  for (const n of [2, 3, 4, 5, 6]) text = setTaskState(text, n, true).text;
  assert.equal(text, '﻿# Plan\r\n- [x] A\r\n  - [x] B\r\n\t- [x] C\r\n1. [x] D\r\n* [x] E');
  for (const n of [2, 3, 4, 5, 6]) text = setTaskState(text, n, false).text;
  assert.equal(Buffer.from(text, 'utf8').equals(crlf), true);
});

test('a task whose text appears twice: only the named line changes', () => {
  const src = '- [ ] Call Rui\n- [ ] Call Rui\n- [ ] Call Rui\n';
  assert.equal(setTaskState(src, 2, true).text, '- [ ] Call Rui\n- [x] Call Rui\n- [ ] Call Rui\n');
});

test('with the Tasks plugin, ticking adds the done date and unticking takes it away again', () => {
  const src = '- [ ] Pay rent 📅 2026-12-03 ⏫\n';
  const r = setTaskState(src, 1, true, { stamp: '2026-12-02' });
  assert.equal(r.text, '- [x] Pay rent 📅 2026-12-03 ⏫ ✅ 2026-12-02\n');
  assert.equal(setTaskState(r.text, 1, false).text, src);
  // trailing spaces stay after the date, and a done date that is already there is not added twice
  assert.equal(setTaskState('- [ ] A  \n', 1, true, { stamp: '2026-12-02' }).text, '- [x] A ✅ 2026-12-02  \n');
  assert.equal(setTaskState('- [ ] A ✅ 2026-12-01\n', 1, true, { stamp: '2026-12-02' }).text, '- [x] A ✅ 2026-12-01\n');
});

test('already in the wanted state is not a change; a cancelled task and a line that is not a task are refused', () => {
  assert.equal(setTaskState('- [x] A\n', 1, true).changed, false);
  assert.equal(setTaskState('- [ ] A\n', 1, false).changed, false);
  assert.throws(() => setTaskState('- [-] A\n', 1, true), /cancelled/);
  assert.throws(() => setTaskState('plain\n', 1, true), /not a task/);
  assert.throws(() => setTaskState('- [ ] A\n', 5, true), /not a task/);
});

// ---- the action, against a real vault on disk ----
function world({ actions = ['vault.checkTask'], files = {} } = {}) {
  const root = tmpDir('wb-vwrite-');
  for (const [rel, body] of Object.entries(files)) { const f = path.join(root, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, body); }
  const db = open(':memory:');
  const items = new ItemStore(db);
  const src = items.addSource({ kind: 'obsidian', name: 'Vault', config: { path: root }, grant: { actions } });
  const log = new AccessLog(db);
  const rescans = [];
  const deps = { items, now: () => NOW, rescan: (id) => rescans.push(id) };
  const allowed = (kind, args) => { const s = items.source(args.sourceId); return !!s && can(s, `action.${kind}`); };
  const acts = new Actions({ db, handlers: HANDLERS, deps, allowed, onRun: ({ kind, args, ok, error, detail }) => log.add({ sourceId: args?.sourceId, op: 'action.run', detail: `${kind} ${ok ? 'done' : `failed: ${error}`}${detail ? ` ${detail}` : ''}` }) });
  const scan = async () => new FolderConnector({ source: items.source(src.id), items }).scan();
  const itemOf = (rel) => items.byExternal(src.id, rel);
  return { root, db, items, src, acts, log, deps, rescans, scan, itemOf, abs: (rel) => path.join(root, rel) };
}

test('off by default: with no grant for it nothing can be proposed', async () => {
  const w = world({ actions: [], files: { 'a.md': '- [ ] A\n' } });
  await w.scan();
  const it = w.itemOf('a.md');
  assert.throws(() => w.acts.propose('vault.checkTask', { itemId: it.id, line: 1, done: true }), (e) => e.status === 403);
  assert.equal(w.acts.pending().length, 0);
  assert.equal(fs.readFileSync(w.abs('a.md'), 'utf8'), '- [ ] A\n');
});

test('a proposal shows the exact change and writes nothing; approving writes only that line, logs it and asks for a new scan', async () => {
  const w = world({ files: { 'P/plan.md': '# Plan\r\n- [ ] Call Rui 📅 2026-12-03\r\n- [ ] Call Rui 📅 2026-12-03\r\n' } });
  await w.scan();
  const it = w.itemOf('P/plan.md');
  const before = fs.readFileSync(w.abs('P/plan.md'));
  const p = w.acts.propose('vault.checkTask', { itemId: it.id, line: 3, done: true });
  assert.equal(p.state, 'pending');
  assert.match(p.args.preview, /P\/plan\.md/);
  assert.match(p.args.preview, /^- - \[ \] Call Rui 📅 2026-12-03$/m);
  assert.match(p.args.preview, /^\+ - \[x\] Call Rui 📅 2026-12-03 ✅ 2026-12-02$/m);
  assert.equal(fs.readFileSync(w.abs('P/plan.md')).equals(before), true, 'proposing changes nothing');
  const r = await w.acts.approve(p.id);
  assert.equal(r.state, 'done', r.error);
  assert.equal(fs.readFileSync(w.abs('P/plan.md'), 'utf8'), '# Plan\r\n- [ ] Call Rui 📅 2026-12-03\r\n- [x] Call Rui 📅 2026-12-03 ✅ 2026-12-02\r\n');
  assert.deepEqual(w.rescans, [w.src.id]);
  const entry = w.log.list({ sourceId: w.src.id })[0];
  assert.match(entry.detail, /vault\.checkTask done/);
  assert.equal(entry.detail.includes('Call Rui'), false, 'the access log never keeps the words');
  assert.deepEqual(fs.readdirSync(path.dirname(w.abs('P/plan.md'))), ['plan.md'], 'no temporary file is left');
});

test('the file changed after it was read: not proposed; changed after it was proposed: not written, and the proposal says why', async () => {
  const w = world({ files: { 'a.md': '- [ ] A\n- [ ] B\n' } });
  await w.scan();
  const it = w.itemOf('a.md');
  const p = w.acts.propose('vault.checkTask', { itemId: it.id, line: 1, done: true });
  fs.writeFileSync(w.abs('a.md'), '- [ ] A\n- [ ] B\n- [ ] C\n');         // edited in Obsidian meanwhile (not even the same line)
  const r = await w.acts.approve(p.id);
  assert.equal(r.state, 'failed');
  assert.match(r.error, /changed since/);
  assert.equal(fs.readFileSync(w.abs('a.md'), 'utf8'), '- [ ] A\n- [ ] B\n- [ ] C\n');
  assert.throws(() => w.acts.propose('vault.checkTask', { itemId: it.id, line: 1, done: true }), (e) => e.status === 409 && /changed since/.test(e.message));
});

test('narrowing the grant after proposing stops it; a file that is not UTF-8 or a path outside the vault is refused', async () => {
  const w = world({ files: { 'a.md': '- [ ] A\n' } });
  await w.scan();
  const it = w.itemOf('a.md');
  const p = w.acts.propose('vault.checkTask', { itemId: it.id, line: 1, done: true });
  w.items.setGrant(w.src.id, { actions: [] });
  await assert.rejects(() => w.acts.approve(p.id), (e) => e.status === 403);
  assert.equal(fs.readFileSync(w.abs('a.md'), 'utf8'), '- [ ] A\n');
  w.items.setGrant(w.src.id, { actions: ['vault.checkTask'] });
  w.items.db.prepare('UPDATE items SET path = ? WHERE id = ?').run(path.join(w.root, '..', 'elsewhere.md'), it.id);
  assert.throws(() => w.acts.propose('vault.checkTask', { itemId: it.id, line: 1, done: true }), /vault/);
});

test('already ticked in the file: nothing is written, and that is a success (idempotent)', async () => {
  const w = world({ files: { 'a.md': '- [ ] A\n' } });
  await w.scan();
  const it = w.itemOf('a.md');
  const p = w.acts.propose('vault.checkTask', { itemId: it.id, line: 1, done: true });
  const p2 = w.acts.propose('vault.checkTask', { itemId: it.id, line: 1, done: true });   // the same thing proposed twice
  assert.equal((await w.acts.approve(p.id)).state, 'done');
  const stat = fs.statSync(w.abs('a.md')).mtimeMs;
  const second = await w.acts.approve(p2.id);                       // the file changed (by the first), but the line is what this one wants
  assert.equal(second.state, 'done', second.error);
  assert.equal(second.result.changed, false);
  assert.equal(fs.statSync(w.abs('a.md')).mtimeMs, stat);
  assert.throws(() => w.acts.propose('vault.checkTask', { itemId: it.id, line: 1, done: true, expectLine: '- [x] A' }), (e) => e.status === 409 && /already/.test(e.message));
});

test('undo proposes the reverse edit and restores the bytes', async () => {
  const w = world({ files: { 'a.md': '﻿- [ ] A 📅 2026-12-03\r\n- [ ] B\r\n' } });
  await w.scan();
  const original = fs.readFileSync(w.abs('a.md'));
  const p = w.acts.propose('vault.checkTask', { itemId: w.itemOf('a.md').id, line: 1, done: true });
  await w.acts.approve(p.id);
  const u = w.acts.undo(p.id);
  assert.equal(u.kind, 'vault.checkTask');
  assert.equal(u.origin, 'undo');
  assert.equal(u.args.done, false);
  assert.match(u.args.preview, /^- - \[x\] A/m);
  assert.equal(fs.readFileSync(w.abs('a.md')).equals(original), false, 'proposing the undo changes nothing');
  const r = await w.acts.approve(u.id);
  assert.equal(r.state, 'done', r.error);
  assert.equal(fs.readFileSync(w.abs('a.md')).equals(original), true);
  assert.throws(() => w.acts.undo(u.id), /undo/);                     // an undo has no undo; and a proposal that never ran has none either
});

test('the vault is never written outside the one line: every other byte of the file is the same', async () => {
  const body = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('---\ntitle: x\n---\n- [ ] one\n\n```\n- [ ] in code\n```\n\t- [ ] nested\n- [ ] one\nlast line no newline - [ ] x', 'utf8')]);
  const w = world({ files: { 'a.md': body } });
  await w.scan();
  const it = w.itemOf('a.md');
  const line = it.meta.tasks.filter((t) => t.text === 'one')[1].line;
  const p = w.acts.propose('vault.checkTask', { itemId: it.id, line, done: true });
  await w.acts.approve(p.id);
  const after = fs.readFileSync(w.abs('a.md'));
  const diff = []; for (let i = 0; i < Math.max(body.length, after.length); i++) if (body[i] !== after[i]) diff.push(i);
  assert.equal(after.length, body.length, 'no date: this file does not use the Tasks plugin format');
  assert.equal(diff.length, 1);
  assert.equal(after[diff[0]], 0x78);
});

test('a file mode is kept', async () => {
  const w = world({ files: { 'a.md': '- [ ] A\n' } });
  fs.chmodSync(w.abs('a.md'), 0o640);
  await w.scan();
  await w.acts.approve(w.acts.propose('vault.checkTask', { itemId: w.itemOf('a.md').id, line: 1, done: true }).id);
  assert.equal(fs.statSync(w.abs('a.md')).mode & 0o777, 0o640);
});

test('the kind is never automatic: a grant cannot list it among the automatic actions', () => {
  assert.throws(() => grantColumns({ autoActions: ['vault.checkTask'] }), /never automatic/);
  assert.ok(grantColumns({ actions: ['vault.checkTask'] }).actions);
});

test('lineHash ignores the line ending', () => {
  assert.equal(lineHash('- [ ] A'), lineHash('- [ ] A\r'));
  assert.notEqual(lineHash('- [ ] A'), lineHash('- [x] A'));
  assert.equal(sha('x').length, 64);
});

// ---- the Tasks list proposes it ----
test('the Obsidian adapter offers the write only when the source allows it; done here is kept either way', async () => {
  const w = world({ files: { 'a.md': '- [ ] A\n' } });
  await w.scan();
  const tasks = new Tasks({ db: w.db, adapters: [obsidianAdapter({ items: w.items, can })], now: () => NOW });
  const [t] = tasks.list();
  const wb = tasks.writeBack(t.key, true);
  assert.equal(wb.kind, 'vault.checkTask');
  assert.equal(wb.input.line, 1);
  w.items.setGrant(w.src.id, { actions: [] });
  assert.equal(tasks.writeBack(t.key, true), null);
  assert.equal(tasks.done(t.key).status, 'done');
  assert.equal(fs.readFileSync(w.abs('a.md'), 'utf8'), '- [ ] A\n');
});

test('a task done in the file can be reopened in Undertalk by proposing the reverse', async () => {
  const w = world({ files: { 'a.md': '- [x] A\n' } });
  await w.scan();
  const tasks = new Tasks({ db: w.db, adapters: [obsidianAdapter({ items: w.items, can })], now: () => NOW });
  const [t] = tasks.list({ status: 'done' });
  assert.throws(() => tasks.reopen(t.key), /reopen it there/);
  const r = tasks.reopen(t.key, { viaSource: true });
  assert.equal(r.status, 'done', 'still done until the edit is approved');
  const wb = tasks.writeBack(t.key, false);
  assert.equal(wb.input.done, false);
});
