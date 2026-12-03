'use strict';
// One task list across sources (specs/task-list/spec.md, docs/adr/0003-task-list.md): a view over what exists plus one small table.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { open } = require('../src/core/db');
const { Tasks, taskRef, groupOf } = require('../src/brain/tasks');
const { createApp } = require('../src/server/app');
const { createServer } = require('../src/server/http');
const path = require('node:path');
const { tmpDir, ROOT, accessFor } = require('./helpers');

const DAY = 86400_000;
const NOW = new Date(2026, 11, 2, 10, 0, 0).getTime();   // a Wednesday morning
const fake = (id, list, extra = {}) => ({ id, label: id, collect: () => list.map((x) => ({ ...x })), ...extra });
const t1 = (o = {}) => ({ ref: 'a', title: 'Send the deck', dueAt: null, owner: 'me', shareable: true, ...o });
const mk = (adapters = [], opts = {}) => new Tasks({ db: open(':memory:'), adapters, now: () => NOW, ...opts });

test('taskRef is stable for the same line and changes when the line changes', () => {
  assert.equal(taskRef('vault/a.md', '- [ ] Call Ana'), taskRef('vault/a.md', '-  [ ]  call ana'));
  assert.notEqual(taskRef('vault/a.md', '- [ ] Call Ana'), taskRef('vault/a.md', '- [ ] Call Rui'));
  assert.notEqual(taskRef('vault/a.md', 'x'), taskRef('vault/b.md', 'x'));
});

test('groups: today (and late), this week, later, no date', () => {
  const g = (d) => groupOf(d, NOW);
  assert.equal(g(NOW - 3 * DAY), 'today');
  assert.equal(g(NOW + 3600_000), 'today');
  assert.equal(g(NOW + 3 * DAY), 'week');
  assert.equal(g(NOW + 30 * DAY), 'later');
  assert.equal(g(null), 'none');
});

test('the list gathers every source, tagged with where each came from', () => {
  const tasks = mk([fake('promise', [t1()]), fake('obsidian', [t1({ ref: 'z', title: 'Read paper', dueAt: NOW + DAY })])]);
  const all = tasks.list();
  assert.deepEqual(all.map((x) => x.source).sort(), ['obsidian', 'promise']);
  assert.equal(all.find((x) => x.source === 'obsidian').key, 'obsidian:z');
  assert.equal(all.find((x) => x.source === 'obsidian').group, 'week');
  assert.equal(tasks.list({ source: 'promise' }).length, 1);
});

test('a task the person adds by hand is stored; nothing else copies text', () => {
  const tasks = mk([fake('promise', [t1()])]);
  const made = tasks.add({ text: 'Buy a cable', dueAt: NOW + 2 * DAY });
  assert.equal(made.source, 'manual');
  assert.equal(made.group, 'week');
  const rows = tasks.db.prepare('SELECT * FROM tasks').all();
  assert.equal(rows.length, 1, 'the promise left no row behind');
  tasks.done('promise:a');
  const marks = tasks.db.prepare('SELECT key, text FROM tasks ORDER BY key').all();
  assert.deepEqual(marks.map((m) => [m.key, m.text]), [[made.key, 'Buy a cable'], ['promise:a', null]], 'a state-only row keeps no text');
  assert.throws(() => tasks.add({ text: '  ' }), /text/);
});

test('done: Undertalk-owned tasks go through their source; outside ones are "done here" and come back if the source changes', () => {
  const closed = [];
  const state = { done: false };
  const own = { id: 'promise', label: 'p', collect: () => [t1({ done: state.done })], complete: (task) => { closed.push(task.key); state.done = true; }, reopen: () => { state.done = false; } };
  const outside = fake('obsidian', [t1({ ref: 'o', title: 'Outside' })]);
  const tasks = mk([own, outside]);
  assert.equal(tasks.done('promise:a').done.by, 'source');
  assert.deepEqual(closed, ['promise:a']);
  assert.equal(tasks.db.prepare("SELECT COUNT(*) AS n FROM tasks WHERE key = 'promise:a'").get().n, 0, 'the source owns that state');
  const d = tasks.done('obsidian:o');
  assert.equal(d.done.by, 'here');
  assert.equal(tasks.list({ status: 'open' }).some((x) => x.key === 'obsidian:o'), false);
  assert.equal(tasks.list({ status: 'done' }).some((x) => x.key === 'obsidian:o' && x.done.by === 'here'), true);
  assert.equal(tasks.reopen('promise:a').status, 'open');
  assert.equal(state.done, false);
  tasks.reopen('obsidian:o');
  assert.equal(tasks.list().some((x) => x.key === 'obsidian:o'), true);
});

test('a task the source reports as done shows as done there', () => {
  const tasks = mk([fake('obsidian', [t1({ ref: 'd', done: true })])]);
  assert.equal(tasks.list().length, 0);
  assert.equal(tasks.list({ status: 'done' })[0].done.by, 'source');
});

test('snoozed and dismissed tasks leave the list; a snooze ends by itself', () => {
  let now = NOW;
  const tasks = new Tasks({ db: open(':memory:'), adapters: [fake('obsidian', [t1({ ref: 's' }), t1({ ref: 'x' })])], now: () => now });
  tasks.snooze('obsidian:s', NOW + DAY);
  tasks.dismiss('obsidian:x');
  assert.equal(tasks.list().length, 0);
  now = NOW + 2 * DAY;
  assert.deepEqual(tasks.list().map((x) => x.key), ['obsidian:s']);
  tasks.undismiss('obsidian:x');
  assert.equal(tasks.list().length, 2);
});

test('state for a task that vanished from its source is kept but never listed', () => {
  const list = [t1({ ref: 'g' })];
  const tasks = mk([{ id: 'obsidian', label: 'o', collect: () => list }]);
  tasks.done('obsidian:g');
  list.length = 0;
  assert.equal(tasks.list({ status: 'all' }).length, 0);
});

test('filters: project, due, owner', () => {
  const tasks = mk([fake('promise', [t1({ ref: '1', dueAt: NOW + DAY, owner: 'me' }), t1({ ref: '2', dueAt: null, owner: 'Ana' }), t1({ ref: '3', dueAt: NOW + 40 * DAY, owner: 'me' })])]);
  assert.deepEqual(tasks.list({ group: 'later' }).map((x) => x.key), ['promise:3']);
  assert.deepEqual(tasks.list({ owner: 'Ana' }).map((x) => x.key), ['promise:2']);
  assert.deepEqual(tasks.list({ inProject: (x) => x.key === 'promise:1' }).map((x) => x.key), ['promise:1']);
});

test('privacy: what is not shareable never reaches an outside audience, and a throwing source does not hide the rest', () => {
  const tasks = mk([fake('obsidian', [t1({ ref: 'p', shareable: false }), t1({ ref: 'q' })]), fake('broken', [], { collect() { throw new Error('boom'); } })]);
  assert.equal(tasks.list({ audience: 'ui' }).length, 2);
  assert.deepEqual(tasks.list({ audience: 'mcp' }).map((x) => x.key), ['obsidian:q']);
  assert.deepEqual(tasks.list({ audience: 'ai-remote' }).map((x) => x.key), ['obsidian:q']);
  assert.deepEqual(tasks.list({ audience: 'something-new' }), [], 'an unknown audience gets nothing');
});

test('the manual task table is migration 36 and exists after open', () => {
  const db = open(':memory:');
  assert.ok(db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'tasks'").get());
  assert.ok(require('../src/core/db').MIGRATIONS.length >= 36);
});

// ---- the real app: promises as the first source, and the routes ----
const fakePlatform = () => ({
  id: 'fake', session: 'test', capture: { mic: 'renderer', system: 'renderer' },
  async capabilities() { return { platform: 'fake', mic: true, systemAudio: true, paste: false, notes: [] }; },
  async listMics() { return []; }, createMicSource() { return null; }, async createSystemSource() { return null; },
  async micActivity() { return { supported: false, active: false, apps: [] }; }, async paste() { return { ok: false }; }, clipboard: null,
});

test('routes: my accepted promises and manual tasks in one list; ticking a promise closes it in Promises too', async (t) => {
  const dataDir = tmpDir('wb-tasks-');
  const app = createApp({ dataDir, platform: fakePlatform(), version: 'test' });
  const srv = createServer(app, { uiDir: path.join(ROOT, 'ui') });
  const { port, token } = await srv.listen(0);
  t.after(() => { srv.close(); app.close(); fs.rmSync(dataDir, { recursive: true, force: true }); });
  await app.ready; await app.runner.stop();
  const call = async (m, p, body) => { const r = await fetch(`http://127.0.0.1:${port}${p}`, { method: m, headers: { Cookie: `wb_token=${token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined }); return { status: r.status, body: await r.json().catch(() => null) }; };
  app.settings.update({ userName: 'Vasco' });
  const mine = app.assertions.add({ kind: 'commitment', text: 'Send the contract to Rui', owner: 'Vasco', origin: 'user', dueAt: Date.now() + 3600_000 }).item;
  app.assertions.add({ kind: 'commitment', text: 'Ana sends the deck', owner: 'Ana', origin: 'user' });   // somebody else's: not mine
  app.assertions.add({ kind: 'commitment', text: 'Suggested only', owner: 'Vasco', origin: 'ai' });          // not accepted yet
  const added = await call('POST', '/api/tasks', { text: 'Buy a cable' });
  assert.equal(added.status, 200, JSON.stringify(added.body));
  const list = await call('GET', '/api/tasks');
  assert.deepEqual(list.body.tasks.map((x) => x.title).sort(), ['Buy a cable', 'Send the contract to Rui']);
  assert.equal(list.body.tasks.find((x) => x.source === 'promise').href, '#/promises');
  const done = await call('POST', `/api/tasks/${encodeURIComponent(`promise:${mine.id}`)}/done`);
  assert.equal(done.status, 200, JSON.stringify(done.body));
  assert.equal(app.assertions.get(mine.id).state, 'done');
  assert.equal((await call('GET', '/api/tasks')).body.tasks.length, 1);
  assert.equal((await call('GET', '/api/tasks?status=done')).body.tasks[0].done.by, 'source');
  assert.equal((await call('POST', '/api/tasks/nope%3Ax/done')).status, 404);
});

test('the Tasks page and its menu entry are translated and routed', async () => {
  const { PT } = await import(path.join(ROOT, 'ui/i18n-pt.js'));
  const src = fs.readFileSync(path.join(ROOT, 'ui/views/tasks.js'), 'utf8');
  const words = [...src.matchAll(/\bt\('((?:[^'\\]|\\.)*)'/g)].map((m) => m[1]).concat(['Today', 'This week', 'Later', 'No date', 'Added by you', 'Promises']);
  assert.deepEqual([...new Set(words)].filter((w) => !PT[w.replace(/\\'/g, "'")] && !/^\{/.test(w)), []);
  const app = fs.readFileSync(path.join(ROOT, 'ui/app.js'), 'utf8');
  assert.match(app, /tasks: \(\) => import\('\.\/views\/tasks\.js'\)/, 'the page is loaded when first opened (PAGES)');
  assert.match(app, /\btasks: 'tasks'/, 'and has its route');
});

test('Obsidian adapter: a vault\'s checkbox tasks are listed live, stay private, follow the grant, and ticking is "done here" only', async () => {
  const { ItemStore } = require('../src/items/store');
  const { FolderConnector } = require('../src/connectors/folder');
  const { obsidianAdapter } = require('../src/brain/tasks');
  const root = tmpDir('wb-tasks-vault-');
  fs.mkdirSync(path.join(root, 'P'));
  const file = path.join(root, 'P', 'plan.md');
  fs.writeFileSync(file, '# Plan\n- [ ] Call Rui 📅 2026-12-03\n- [x] Book room\n');
  const before = fs.readFileSync(file, 'utf8');
  const db = open(':memory:');
  const st = new ItemStore(db);
  const src = st.addSource({ kind: 'obsidian', name: 'Vault', config: { path: root }, sensitivity: 'private' });
  await new FolderConnector({ source: src, items: st }).scan();
  const tasks = new Tasks({ db, adapters: [obsidianAdapter({ items: st, access: accessFor(db, { items: st }) })], now: () => NOW });
  const open1 = tasks.list();
  assert.deepEqual(open1.map((x) => x.title), ['Call Rui']);
  assert.equal(open1[0].group, 'week');
  assert.equal(open1[0].href.startsWith('#/documents/'), true);
  assert.deepEqual(tasks.list({ status: 'done' }).map((x) => x.title), ['Book room']);
  assert.deepEqual(tasks.list({ audience: 'mcp' }), [], 'a private vault never leaves');
  assert.equal(tasks.done(open1[0].key).done.by, 'here');
  assert.equal(fs.readFileSync(file, 'utf8'), before, 'the vault is untouched');
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM tasks WHERE text IS NOT NULL").get().n, 0, 'no vault text in the tasks table');
  st.setGrant(src.id, { readLevel: 'none' });
  assert.deepEqual(tasks.list({ status: 'all' }), [], 'a source that is switched off contributes nothing');
});

// ---- meeting action items as a source (docs/adr/0003-task-list.md) ----
test('action items: the ones that are mine (or nobody\'s) are tasks; ticking closes the action item too', async (t) => {
  const dataDir = tmpDir('wb-tasks-actions-');
  const app = createApp({ dataDir, platform: fakePlatform(), version: 'test' });
  t.after(() => { app.close(); fs.rmSync(dataDir, { recursive: true, force: true }); });
  await app.ready; await app.runner.stop();
  app.settings.update({ userName: 'Vasco' });
  const n = app.notes.create({ title: 'Pricing call', body: 'plans', status: 'done' });
  const mine = app.knowledge.addAction(n.id, { text: 'Send the pricing sheet', owner: 'Vasco', due: '2026-12-04' });
  const nobody = app.knowledge.addAction(n.id, { text: 'Book the room' });
  app.knowledge.addAction(n.id, { text: 'Ana sends the deck', owner: 'Ana' });                 // somebody else's: not mine
  app.knowledge.addAction(n.id, { text: 'Already finished', owner: 'Vasco', done: true });   // done: only in the done list
  const open = app.tasks.list({ source: 'action' });
  assert.deepEqual(open.map((x) => x.title).sort(), ['Book the room', 'Send the pricing sheet']);
  const row = open.find((x) => x.title === 'Send the pricing sheet');
  assert.equal(row.key, `action:${mine.id}`);
  assert.equal(row.href, `#/note/${n.id}`);
  assert.equal(row.noteId, n.id);
  assert.equal(row.meta.meeting, 'Pricing call');
  assert.equal(row.dueAt, new Date(2026, 11, 4, 23, 59, 59).getTime());
  assert.equal(app.tasks.list({ source: 'action', status: 'done' }).length, 1);
  assert.ok(app.tasks.sources().some((s) => s.id === 'action'));
  const done = app.tasks.done(`action:${nobody.id}`);
  assert.equal(done.done.by, 'source');
  assert.equal(app.knowledge.getAction(nobody.id).done, true, 'the action item itself is ticked');
  assert.equal(app.db.prepare("SELECT COUNT(*) AS n FROM tasks WHERE key = ?").get(`action:${nobody.id}`).n, 0, 'no copy kept here');
  app.tasks.reopen(`action:${nobody.id}`);
  assert.equal(app.knowledge.getAction(nobody.id).done, false);
});

test('action items: a meeting kept on this computer is on the app\'s own screen only', async (t) => {
  const dataDir = tmpDir('wb-tasks-actions-private-');
  const app = createApp({ dataDir, platform: fakePlatform(), version: 'test' });
  t.after(() => { app.close(); fs.rmSync(dataDir, { recursive: true, force: true }); });
  await app.ready; await app.runner.stop();
  const n = app.notes.create({ title: 'Board call', body: 'x', status: 'done' });
  app.knowledge.addAction(n.id, { text: 'Prepare the numbers' });
  assert.equal(app.tasks.list({ source: 'action' }).length, 1);
  const orig = app.access.may.bind(app.access);
  app.access.may = (op, kind, id, ...rest) => (kind === 'note' && id === n.id && (op === 'mcp' || op === 'ai.remote') ? false : orig(op, kind, id, ...rest));
  assert.equal(app.tasks.list({ source: 'action', audience: 'mcp' }).length, 0);
  assert.equal(app.tasks.list({ source: 'action', audience: 'ai-remote' }).length, 0);
  assert.equal(app.tasks.list({ source: 'action', audience: 'ui' }).length, 1);
});
