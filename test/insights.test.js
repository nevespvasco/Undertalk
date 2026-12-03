'use strict';
// The two workspaces (specs/insights-workspace): the setting that picks one, the widget layout of Insights and its helpers.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { open } = require('../src/core/db');
const { Settings } = require('../src/core/settings');
const { Bus } = require('../src/core/events');

const load = (rel) => import(path.join(__dirname, '..', rel));
const settings = () => new Settings(open(':memory:'), new Bus());

test('workspace: Studio by default, Insights allowed, nothing else', () => {
  const s = settings();
  assert.equal(s.get('workspace'), 'studio', 'people who update keep the app they know');
  assert.equal(s.update({ workspace: 'insights' }).workspace, 'insights');
  assert.equal(s.update({ workspace: 'studio' }).workspace, 'studio');
  assert.throws(() => s.update({ workspace: 'dashboard' }), /studio or insights/);
});

test('insightsLayout: a default with widgets on both sides', () => {
  const s = settings();
  const l = s.get('insightsLayout');
  assert.ok(Array.isArray(l.left) && l.left.length > 0);
  assert.ok(Array.isArray(l.right) && l.right.length > 0);
});

test('insightsLayout: kept as given, cleaned rather than refused', () => {
  const s = settings();
  assert.deepEqual(s.update({ insightsLayout: { left: ['todo', 'today'], right: ['people'] } }).insightsLayout, { left: ['todo', 'today'], right: ['people'] });
  // one side changed, the other kept
  assert.deepEqual(s.update({ insightsLayout: { right: [] } }).insightsLayout, { left: ['todo', 'today'], right: [] });
  // junk dropped: not strings, odd names, a widget twice (the first place wins), too many
  const out = s.update({ insightsLayout: { left: ['todo', 3, 'Bad Name!', 'todo', 'today'], right: ['today', 'people', ...Array.from({ length: 20 }, (_, i) => `w${'x'.repeat(i)}`)] } }).insightsLayout;
  assert.deepEqual(out.left, ['todo', 'today']);
  assert.equal(out.right[0], 'people', 'a widget already on the left is not shown twice');
  assert.ok(out.right.length <= 16);
  // not a list: that side is emptied, not the whole setting refused
  assert.deepEqual(s.update({ insightsLayout: { left: 'todo' } }).insightsLayout.left, []);
});

test('every widget the gallery lists is drawn by ui/views/insights.js, and all of them fit on the two sides', async () => {
  const { WIDGET_IDS } = await load('ui/insights-layout.js');
  const src = require('node:fs').readFileSync(path.join(__dirname, '..', 'ui', 'views', 'insights.js'), 'utf8');
  const block = src.slice(src.indexOf('const WIDGETS = {'), src.indexOf('\n};', src.indexOf('const WIDGETS = {')));
  const defined = [...block.matchAll(/^  ([a-z]+): \{$/gm)].map((m) => m[1]);
  assert.deepEqual([...defined].sort(), [...WIDGET_IDS].sort(), 'one widget per id, none missing, none extra');
  for (const id of ['tasks', 'reminders', 'coming', 'meetingtime', 'weekdays', 'longest', 'spaces', 'briefings', 'capture', 'waiting', 'recorder', 'sync']) assert.ok(WIDGET_IDS.includes(id), `${id} is offered`);
  const s = settings();
  const all = s.update({ insightsLayout: { left: WIDGET_IDS.slice(0, 15), right: WIDGET_IDS.slice(15) } }).insightsLayout;
  assert.equal(all.left.length + all.right.length, WIDGET_IDS.length, 'a page with every widget is saved whole');
});

test('layout helpers: unknown widgets are dropped, so an older or newer layout still draws', async () => {
  const { WIDGET_IDS, DEFAULT_LAYOUT, normalizeLayout } = await load('ui/insights-layout.js');
  for (const id of [...DEFAULT_LAYOUT.left, ...DEFAULT_LAYOUT.right]) assert.ok(WIDGET_IDS.includes(id), `${id} is a known widget`);
  assert.deepEqual(normalizeLayout({ left: ['todo', 'gone'], right: ['todo', 'people'] }), { left: ['todo'], right: ['people'] });
  assert.deepEqual(normalizeLayout(null), DEFAULT_LAYOUT, 'nothing stored: the default');
  assert.deepEqual(normalizeLayout({ left: [], right: [] }), { left: [], right: [] }, 'an empty layout is a choice, not a missing one');
});

test('the default layout matches between the server and the interface', async () => {
  const { DEFAULT_LAYOUT } = await load('ui/insights-layout.js');
  assert.deepEqual(settings().get('insightsLayout'), DEFAULT_LAYOUT);
});

test('layout helpers: move up and down, across sides, add and remove', async () => {
  const { moveWidget, addWidget, removeWidget, unusedWidgets, WIDGET_IDS } = await load('ui/insights-layout.js');
  const l = { left: ['stats', 'today', 'todo'], right: ['people'] };
  assert.deepEqual(moveWidget(l, 'today', 'up'), { left: ['today', 'stats', 'todo'], right: ['people'] });
  assert.deepEqual(moveWidget(l, 'stats', 'up'), l, 'already first: nothing moves');
  assert.deepEqual(moveWidget(l, 'todo', 'down'), l, 'already last: nothing moves');
  assert.deepEqual(moveWidget(l, 'today', 'across'), { left: ['stats', 'todo'], right: ['today', 'people'] }, 'to the top of the other side');
  assert.deepEqual(moveWidget(l, 'people', 'across'), { left: ['people', 'stats', 'today', 'todo'], right: [] });
  assert.deepEqual(l, { left: ['stats', 'today', 'todo'], right: ['people'] }, 'the helpers never change what they are given');
  assert.deepEqual(addWidget(l, 'right', 'topics'), { left: ['stats', 'today', 'todo'], right: ['people', 'topics'] });
  assert.deepEqual(addWidget(l, 'right', 'today'), l, 'a widget on screen is not added twice');
  assert.deepEqual(addWidget(l, 'right', 'nope'), l, 'nor an unknown one');
  assert.deepEqual(removeWidget(l, 'today'), { left: ['stats', 'todo'], right: ['people'] });
  const unused = unusedWidgets(l);
  assert.ok(!unused.includes('today') && unused.includes('topics'));
  assert.equal(unused.length, WIDGET_IDS.length - 4);
});

test('layout helpers: a dragged widget is placed exactly where it is dropped', async () => {
  const { placeWidget } = await load('ui/insights-layout.js');
  const l = { left: ['stats', 'today', 'todo'], right: ['people', 'topics'] };
  assert.deepEqual(placeWidget(l, 'todo', 'left', 0), { left: ['todo', 'stats', 'today'], right: ['people', 'topics'] }, 'to the top of its own side');
  assert.deepEqual(placeWidget(l, 'stats', 'left', 3), { left: ['today', 'todo', 'stats'], right: ['people', 'topics'] }, 'an index counted with the widget still in place');
  assert.deepEqual(placeWidget(l, 'stats', 'left', 1), l, 'dropped where it already is: nothing moves');
  assert.deepEqual(placeWidget(l, 'today', 'right', 1), { left: ['stats', 'todo'], right: ['people', 'today', 'topics'] }, 'between two widgets of the other side');
  assert.deepEqual(placeWidget(l, 'today', 'right', 99), { left: ['stats', 'todo'], right: ['people', 'topics', 'today'] }, 'past the end: last');
  assert.deepEqual(placeWidget(l, 'ideas', 'right', 0), { left: ['stats', 'today', 'todo'], right: ['ideas', 'people', 'topics'] }, 'one from the gallery is added there');
  assert.deepEqual(placeWidget(l, 'nope', 'right', 0), l, 'an unknown one is not');
  assert.deepEqual(placeWidget(l, 'today', 'middle', 0), l, 'nor anything dropped outside the two sides');
});
