'use strict';
// The open files of the panel beside Insights (specs/insights-files): pure tab state, no DOM.
const { test, before } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const load = () => import(path.join(__dirname, '..', 'ui/file-tabs.js'));
let T0;
before(async () => { T0 = await load(); });
const item = (id, title = `File ${id}`) => T0.itemTab({ id, title, ext: 'md' });

test('opening a file adds a tab and makes it the active one; opening it again only brings it forward', async () => {
  const T = await load();
  let s = T.emptyTabs();
  assert.deepEqual(s, { tabs: [], active: null });
  s = T.openTab(s, item('a'));
  s = T.openTab(s, item('b'));
  assert.deepEqual(s.tabs.map((t) => t.key), ['item:a', 'item:b']);
  assert.equal(s.active, 'item:b');
  const again = T.openTab(s, item('a', 'renamed'));
  assert.equal(again.tabs.length, 2, 'no second tab for the same file');
  assert.equal(again.active, 'item:a');
  assert.deepEqual(again.tabs.map((t) => t.key), ['item:a', 'item:b'], 'it keeps its place');
  assert.equal(s.active, 'item:b', 'the state given is never changed');
});

test('a file from the computer is its own tab, even when two have the same name', async () => {
  const T = await load();
  let s = T.openTab(T.emptyTabs(), T.localTab({ name: 'report.pdf', n: 1 }));
  s = T.openTab(s, T.localTab({ name: 'report.pdf', n: 2 }));
  assert.equal(s.tabs.length, 2);
  assert.equal(s.tabs[0].kind, 'local');
  assert.equal(s.tabs[0].ext, 'pdf');
  assert.equal(s.tabs[0].title, 'report.pdf');
});

test('closing the active tab moves to its neighbour; closing another keeps the active one; the last one empties the panel', async () => {
  const T = await load();
  let s = ['a', 'b', 'c'].reduce((acc, id) => T.openTab(acc, item(id)), T.emptyTabs());
  s = T.activate(s, 'item:b');
  assert.equal(T.closeTab(s, 'item:b').active, 'item:c', 'the one to its right');
  assert.equal(T.closeTab(T.activate(s, 'item:c'), 'item:c').active, 'item:b', 'at the end: the one to its left');
  assert.equal(T.closeTab(s, 'item:a').active, 'item:b');
  assert.deepEqual(T.closeTab(s, 'item:zzz'), s, 'an unknown tab changes nothing');
  const one = T.closeTab(T.closeTab(T.closeTab(s, 'item:a'), 'item:b'), 'item:c');
  assert.deepEqual(one, { tabs: [], active: null });
  assert.deepEqual(T.activate(s, 'item:zzz'), s);
});

test('at most 8 tabs: opening a ninth drops the oldest', async () => {
  const T = await load();
  let s = T.emptyTabs();
  for (let i = 1; i <= 9; i++) s = T.openTab(s, item(String(i)));
  assert.equal(T.MAX_TABS, 8);
  assert.equal(s.tabs.length, 8);
  assert.deepEqual([s.tabs[0].key, s.active], ['item:2', 'item:9']);
});

test('what was stored is made safe: junk is dropped, tabs are capped, a missing active tab falls back', async () => {
  const T = await load();
  for (const junk of [null, undefined, 'x', 7, [], {}, { tabs: 'no' }]) assert.deepEqual(T.normalize(junk), { tabs: [], active: null });
  const raw = { tabs: [{ kind: 'item', id: 'a', title: 'A', ext: 'pdf' }, { kind: 'item', id: 'a', title: 'dup' }, { kind: 'local', title: 'gone.pdf' }, { kind: 'item' }, null, { kind: 'item', id: 'b', title: 'B'.repeat(500), ext: '../x' }], active: 'item:nope' };
  const s = T.normalize(raw);
  assert.deepEqual(s.tabs.map((t) => t.key), ['item:a', 'item:b'], 'items only, each once');
  assert.equal(s.active, 'item:b', 'an active tab that is not there falls back to the last one');
  assert.equal(s.tabs[1].title.length, 200);
  assert.equal(s.tabs[1].ext, '', 'an odd extension is not kept');
  const many = { tabs: Array.from({ length: 20 }, (_, i) => ({ kind: 'item', id: String(i), title: 't' })), active: 'item:19' };
  assert.equal(T.normalize(many).tabs.length, 8);
});

test('only Library tabs are kept for the next time: a file from the computer cannot be reopened', async () => {
  const T = await load();
  let s = T.openTab(T.emptyTabs(), item('a'));
  s = T.openTab(s, T.localTab({ name: 'x.pdf', n: 1 }));
  assert.equal(s.active.startsWith('local:'), true);
  const kept = T.persistable(s);
  assert.deepEqual(kept.tabs.map((t) => t.key), ['item:a']);
  assert.equal(kept.active, 'item:a', 'the active tab is one that is kept');
  assert.deepEqual(T.persistable(T.emptyTabs()), { tabs: [], active: null });
});

test('a tab learns its extension once the file is known', async () => {
  const T = await load();
  let s = T.openTab(T.emptyTabs(), T.itemTab({ id: 'a', title: 'A' }));
  assert.equal(s.tabs[0].ext, '');
  s = T.patchTab(s, 'item:a', { ext: 'PDF', title: 'Annual report', key: 'hack', kind: 'local' });
  assert.deepEqual([s.tabs[0].ext, s.tabs[0].title, s.tabs[0].key, s.tabs[0].kind], ['pdf', 'Annual report', 'item:a', 'item']);
});
