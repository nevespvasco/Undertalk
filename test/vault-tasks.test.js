'use strict';
// Tasks and daily notes read from a Markdown vault (src/connectors/tasks.js, folder.js). Nothing is written to the vault.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { open } = require('../src/core/db');
const { ItemStore } = require('../src/items/store');
const { FolderConnector } = require('../src/connectors/folder');
const { parseTasks, dailyDateOf, dailyPathFor, readDailyConfig } = require('../src/connectors/tasks');
const { tmpDir } = require('./helpers');

const write = (root, rel, text) => { const f = path.join(root, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); return f; };

test('each date format: Tasks emoji, Dataview fields, a plain date at the end; priority and done date', () => {
  const t = parseTasks([
    '- [ ] Send the offer 📅 2026-12-01 ⏳ 2026-11-28 🛫 2026-11-20 ⏫',
    '- [x] Pay rent ✅ 2026-11-30 📅 2026-11-30',
    '- [ ] Review draft [due:: 2026-12-05] [scheduled:: 2026-12-03]',
    '- [ ] Call Ana (start:: 2026-12-02)',
    '- [ ] Write the report 2026-12-09',
    '- [ ] Fix the build 🔼',
  ].join('\n'));
  assert.deepEqual(t[0], { text: 'Send the offer', done: false, line: 1, depth: 0, due: '2026-12-01', scheduled: '2026-11-28', start: '2026-11-20', doneOn: null, priority: 'high' });
  assert.deepEqual([t[1].done, t[1].doneOn, t[1].due, t[1].text], [true, '2026-11-30', '2026-11-30', 'Pay rent']);
  assert.deepEqual([t[2].due, t[2].scheduled, t[2].text], ['2026-12-05', '2026-12-03', 'Review draft']);
  assert.equal(t[3].start, '2026-12-02');
  assert.deepEqual([t[4].due, t[4].text], ['2026-12-09', 'Write the report']);
  assert.deepEqual([t[5].priority, t[5].due], ['medium', null]);
});

test('nested tasks keep their depth; code blocks, front matter and cancelled tasks hold none; other bullets are not tasks', () => {
  const t = parseTasks([
    '---', 'title: x', '- [ ] not a task, it is front matter', '---',
    '- [ ] parent', '  - [ ] child', '    - [x] grandchild', '- [ ] sibling', '- plain bullet', '* [ ] star bullet', '1. [ ] numbered',
    '```', '- [ ] in a code block', '```', '~~~', '- [ ] in another', '~~~', '- [-] cancelled', '- [ ] after',
  ].join('\n'));
  assert.deepEqual(t.map((x) => [x.text, x.depth, x.line]), [['parent', 0, 5], ['child', 1, 6], ['grandchild', 2, 7], ['sibling', 0, 8], ['star bullet', 0, 10], ['numbered', 0, 11], ['after', 0, 19]]);
});

test('a malformed date is not a date: the task stays, the words stay', () => {
  const [a, b] = parseTasks('- [ ] Ship it 📅 2026-13-45\n- [ ] Thing [due:: soon] 2026-02-30');
  assert.deepEqual([a.due, a.text], [null, 'Ship it 📅 2026-13-45']);
  assert.equal(b.due, null);
});

test('daily notes: the vault settings say where today is; formats with folders and literals work; unknown formats say nothing', () => {
  const cfg = { folder: 'Journal', format: 'YYYY/MM/YYYY-MM-DD' };
  assert.equal(dailyDateOf(cfg, 'Journal/2026/12/2026-12-01.md'), '2026-12-01');
  assert.equal(dailyDateOf(cfg, 'Journal/2026/12/notes.md'), null);
  assert.equal(dailyDateOf(cfg, 'Other/2026/12/2026-12-01.md'), null);
  assert.equal(dailyPathFor(cfg, '2026-12-01'), 'Journal/2026/12/2026-12-01.md');
  assert.equal(dailyDateOf({ folder: '', format: 'DD.MM.YYYY' }, '01.12.2026.md'), '2026-12-01');
  assert.equal(dailyDateOf({ folder: '', format: 'dddd, MMMM D' }, 'Monday, December 1.md'), null);
  assert.equal(dailyPathFor({ folder: '', format: 'dddd' }, '2026-12-01'), null);
  assert.deepEqual(readDailyConfig(() => '{"folder":"/Daily/","format":"YYYY-MM-DD"}'), { folder: 'Daily', format: 'YYYY-MM-DD' });
  assert.equal(readDailyConfig(() => { throw new Error('none'); }), null);
});

test('a vault: tasks and the daily note day go on the item; edits, a rename and a deletion update them; the vault is untouched', async () => {
  const root = tmpDir('wb-tasks-');
  write(root, '.obsidian/daily-notes.json', JSON.stringify({ folder: 'Daily', format: 'YYYY-MM-DD' }));
  const plan = write(root, 'Projects/plan.md', '# Plan\n- [ ] Call Rui 📅 2026-12-02\n- [x] Book room\n');
  write(root, 'Daily/2026-12-01.md', '- [ ] Standup notes\n');
  write(root, 'plain.md', 'No tasks here.\n');
  const before = fs.readFileSync(plan, 'utf8');
  const st = new ItemStore(open(':memory:'));
  const src = st.addSource({ kind: 'obsidian', name: 'Vault', config: { path: root }, sensitivity: 'private' });
  const c = new FolderConnector({ source: src, items: st });
  assert.deepEqual(c.check().dailyNotes, { folder: 'Daily', format: 'YYYY-MM-DD' });
  await c.scan();
  const item = st.byExternal(src.id, 'Projects/plan.md');
  assert.deepEqual(item.meta.tasks.map((x) => [x.text, x.done, x.line, x.due]), [['Call Rui', false, 2, '2026-12-02'], ['Book room', true, 3, null]]);
  assert.equal(st.byExternal(src.id, 'Daily/2026-12-01.md').meta.daily, '2026-12-01');
  assert.equal(st.byExternal(src.id, 'plain.md').meta.tasks, undefined);
  assert.deepEqual(c.todaysNote('2026-12-01'), { path: 'Daily/2026-12-01.md', exists: true });
  assert.deepEqual(c.todaysNote('2026-12-02'), { path: 'Daily/2026-12-02.md', exists: false });
  // edited: the task is done now
  fs.writeFileSync(plan, '# Plan\n- [x] Call Rui 📅 2026-12-02 ✅ 2026-12-01\n- [x] Book room\n');
  await c.syncPath('Projects/plan.md');
  assert.deepEqual(st.byExternal(src.id, 'Projects/plan.md').meta.tasks.map((x) => [x.done, x.doneOn]), [[true, '2026-12-01'], [true, null]]);
  // renamed: the new path has the tasks, the old one is gone
  fs.renameSync(plan, path.join(root, 'Projects/plan-2.md'));
  await c.scan();
  assert.equal(st.byExternal(src.id, 'Projects/plan.md').deletedAt != null, true);
  assert.equal(st.byExternal(src.id, 'Projects/plan-2.md').meta.tasks.length, 2);
  // deleted: no live item keeps tasks
  fs.rmSync(path.join(root, 'Projects/plan-2.md'));
  await c.scan();
  assert.equal(st.list({ sourceId: src.id }).some((i) => i.externalId.startsWith('Projects')), false);
  assert.equal(fs.readFileSync(path.join(root, 'Daily/2026-12-01.md'), 'utf8'), '- [ ] Standup notes\n', 'nothing is written to the vault');
  assert.equal(before.includes('Call Rui'), true);
});

test('a file read before tasks existed is read again once; reading titles only drops the tasks with the text', async () => {
  const root = tmpDir('wb-tasks2-');
  write(root, 'a.md', '- [ ] Old note task\n');
  const st = new ItemStore(open(':memory:'));
  const src = st.addSource({ kind: 'folder', name: 'N', config: { path: root } });
  const c = new FolderConnector({ source: src, items: st });
  await c.scan();
  const it = st.byExternal(src.id, 'a.md');
  const { reader, tasks, ...old } = it.meta;                              // what an item read by an older version looks like
  st.setMeta(it.id, old);
  await c.scan();
  assert.equal(st.byExternal(src.id, 'a.md').meta.tasks.length, 1);
  st.dropBodies(src.id);
  assert.equal(st.byExternal(src.id, 'a.md').meta.tasks, undefined);
});
