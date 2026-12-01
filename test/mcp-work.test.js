'use strict';
// MCP read tools for the user's work: tasks, projects and the day's facts (specs/mcp-work-tools/spec.md).
// Same rules as every other MCP tool: nothing from a source that is private or has MCP off, nothing unaccepted, every item with its source.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createApp } = require('../src/server/app');
const { BrainReader, TOOLS } = require('../src/mcp/server');
const { tmpDir } = require('./helpers');

const DAY = 86_400_000;
const fakePlatform = () => ({
  id: 'fake', session: 'test', capture: { mic: 'renderer', system: 'renderer' },
  async capabilities() { return { platform: 'fake', mic: true, systemAudio: true, paste: false, notes: [] }; },
  async listMics() { return []; }, createMicSource() { return null; }, async createSystemSource() { return null; },
  async micActivity() { return { supported: false, active: false, apps: [] }; }, async paste() { return { ok: false }; }, clipboard: null,
});

// An open meeting and a hidden one (its source has MCP off), a vault shared and a vault kept private, and a project over the word "pricing".
async function makeWork(t) {
  const dataDir = tmpDir('wb-mcp-work-');
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  const app = createApp({ dataDir, platform: fakePlatform(), version: 'test' });
  await app.ready; await app.runner.stop();
  app.settings.update({ userName: 'Ana' });
  const open = app.notes.create({ title: 'Pricing review', status: 'done', attendees: [{ name: 'Ana', email: 'ana@x.pt' }] });
  const hidden = app.notes.create({ title: 'Pricing board secrets', status: 'done', source: 'notion', sourceRef: 'n1', attendees: [{ name: 'Ana', email: 'ana@x.pt' }] });
  app.items.syncNote(open.id); app.items.syncNote(hidden.id);
  app.items.setGrant(app.items.sourceOfNote(open.id).id, { aiReach: 'any', mcp: true });
  app.items.setGrant(app.items.sourceOfNote(hidden.id).id, { aiReach: 'any', mcp: false });
  const now = Date.now();
  const mine = (text, noteId, extra = {}) => app.assertions.add({ kind: 'commitment', text, owner: 'Ana', noteId, origin: 'user', ...extra }).item;
  const send = mine('Send the pricing sheet', open.id, { dueAt: now - DAY });
  mine('Sell the company quietly', hidden.id, { dueAt: now - DAY });
  mine('Plan the offsite', open.id, { dueAt: now + 40 * DAY });
  app.assertions.add({ kind: 'commitment', text: 'Buy a boat', owner: 'Ana', quote: 'a boat', noteId: open.id, origin: 'ai' });   // only suggested
  const dec = app.assertions.add({ kind: 'decision', text: 'Drop the free tier', noteId: open.id, origin: 'user' }).item;
  app.assertions.add({ kind: 'decision', text: 'Fire the auditors', noteId: hidden.id, origin: 'user' });
  app.tasks.add({ text: 'Water the plants' });   // typed by hand: not shareable
  const vault = app.items.addSource({ kind: 'folder', name: 'Vault', config: { path: '/v' } });
  const diary = app.items.addSource({ kind: 'folder', name: 'Diary', sensitivity: 'private', config: { path: '/d' } });
  const doc = app.items.upsert(vault.id, { externalId: 'plan.md', title: 'Pricing plan', text: 'The pricing plan.', meta: { ref: 'atlas/plan.md', tasks: [{ text: 'Read the pricing paper', due: '2099-12-24' }, { text: 'Ship the thing', done: true, doneOn: '2026-11-01' }] } }).item;
  app.items.upsert(diary.id, { externalId: 'd.md', title: 'Pricing diary', text: 'Private.', meta: { ref: 'priv/d.md', tasks: [{ text: 'Tell nobody about pricing' }] } });
  const project = app.projects.create({ name: 'Atlas', keywords: ['pricing'] });
  app.projects.bind(project.id, { sourceId: vault.id, selector: 'atlas' });
  app.projects.bind(project.id, { sourceId: diary.id, selector: 'priv' });
  app.close(); await app.settled;
  const reader = BrainReader.open(path.join(dataDir, 'undertalk.sqlite'));
  t.after(() => reader.db.close());
  return { reader, dataDir, project, open, hidden, send, dec, doc, vault, diary };
}

const texts = (list) => list.map((x) => x.title ?? x.text);

test('MCP tools: the new read tools are listed with schemas and a limit', () => {
  for (const n of ['list_tasks', 'list_projects', 'get_project', 'get_my_day']) {
    const tool = TOOLS.find((x) => x.name === n);
    assert.ok(tool, n);
    assert.equal(tool.inputSchema.type, 'object');
  }
  assert.ok(TOOLS.find((x) => x.name === 'list_tasks').inputSchema.properties.limit.maximum <= 100, 'a limit');
});

test('list_tasks: open promises and vault tasks with their source; nothing hidden, private, typed by hand or unaccepted', async (t) => {
  const { reader } = await makeWork(t);
  const all = await reader.call('list_tasks', {});
  assert.deepEqual(texts(all).sort(), ['Plan the offsite', 'Read the pricing paper', 'Send the pricing sheet']);
  const sheet = all.find((x) => x.title === 'Send the pricing sheet');
  assert.equal(sheet.source, 'promise');
  assert.equal(sheet.meeting, 'Pricing review', 'every task says where it comes from');
  assert.match(sheet.due, /^\d{4}-\d{2}-\d{2}$/);
  assert.ok(!JSON.stringify(all).match(/quietly|Water the plants|boat|Tell nobody|auditors/));
});

test('list_tasks: filters by status, due date, source and project', async (t) => {
  const { reader, project } = await makeWork(t);
  assert.deepEqual(texts(await reader.call('list_tasks', { status: 'done' })), ['Ship the thing']);
  assert.deepEqual(texts(await reader.call('list_tasks', { source: 'obsidian' })), ['Read the pricing paper']);
  const soon = new Date(Date.now() + 7 * DAY).toISOString().slice(0, 10);
  assert.deepEqual(texts(await reader.call('list_tasks', { dueBefore: soon })), ['Send the pricing sheet']);
  assert.deepEqual(texts(await reader.call('list_tasks', { project: project.id })).sort(), ['Plan the offsite', 'Send the pricing sheet']);
  assert.deepEqual(await reader.call('list_tasks', { project: 'pr_nope' }), [], 'an unknown project has nothing');
  assert.equal((await reader.call('list_tasks', { limit: 1 })).length, 1);
});

test('list_tasks: a source switched to MCP-off stops contributing at once', async (t) => {
  const { reader, vault, dataDir } = await makeWork(t);
  assert.ok(texts(await reader.call('list_tasks', {})).includes('Read the pricing paper'));
  const { DatabaseSync } = require('node:sqlite');
  const w = new DatabaseSync(path.join(dataDir, 'undertalk.sqlite'));
  w.prepare('UPDATE sources SET mcp = 0 WHERE id = ?').run(vault.id); w.close();
  assert.ok(!texts(await reader.call('list_tasks', {})).includes('Read the pricing paper'));
});

test('list_projects and get_project: bindings, decisions and promises, only from what MCP may serve', async (t) => {
  const { reader, project } = await makeWork(t);
  const list = await reader.call('list_projects', {});
  assert.deepEqual(list.map((p) => p.name), ['Atlas']);
  assert.equal(list[0].id, project.id);
  const p = await reader.call('get_project', { id: project.id });
  assert.equal(p.name, 'Atlas');
  assert.deepEqual(p.meetings.map((m) => m.title), ['Pricing review'], 'a meeting from a source with MCP off is not listed');
  assert.deepEqual(texts(p.decisions), ['Drop the free tier']);
  assert.deepEqual(texts(p.promises).sort(), ['Plan the offsite', 'Send the pricing sheet']);
  assert.deepEqual(p.notes.map((d) => d.title), ['Pricing plan'], 'a private source gives no note');
  assert.deepEqual(p.bindings.map((b) => [b.source, b.selector]), [['Vault', 'atlas']], 'a binding to a private source is not shown');
  assert.ok(!JSON.stringify([list, p]).match(/secrets|auditors|quietly|Diary|priv|diary/));
  await assert.rejects(reader.call('get_project', { id: 'pr_nope' }), /Not found/);
  assert.equal((await reader.call('get_project', { name: 'atlas' })).id, project.id, 'by name too');
});

test('get_my_day: facts with their source, no narration, nothing hidden or unaccepted', async (t) => {
  const { reader, open } = await makeWork(t);
  const day = await reader.call('get_my_day', {});
  assert.ok(day.date && Array.isArray(day.sections));
  const waiting = day.sections.find((s) => s.id === 'waiting');
  assert.deepEqual(waiting.lines.map((l) => l.text), ['Send the pricing sheet']);
  assert.equal(waiting.lines[0].source.id, open.id);
  const fresh = day.sections.find((s) => s.id === 'projects');
  assert.ok(fresh.lines.some((l) => l.project === 'Atlas' && l.text === 'Pricing review'), 'what is new in a project, from a shared meeting');
  assert.ok(!day.sections.some((s) => s.id === 'review'), 'a count of suggestions would tell that something unaccepted exists');
  assert.ok(!JSON.stringify(day).match(/quietly|boat|auditors|secrets|"fact"|narrat/i));
});

test('the new tools answer over the wire, and a locked app serves nothing', async (t) => {
  const { reader } = await makeWork(t);
  const { handle } = require('../src/mcp/server');
  const r = await handle(reader, { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'list_tasks', arguments: {} } });
  assert.equal(JSON.parse(r.result.content[0].text).length, 3);
  reader.locked = () => true;
  for (const name of ['list_tasks', 'list_projects', 'get_project', 'get_my_day']) await assert.rejects(reader.call(name, { id: 'x' }), /locked/);
});
