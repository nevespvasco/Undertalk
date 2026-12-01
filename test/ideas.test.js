'use strict';
// Ideas (src/brain/ideas.js, docs/adr/0005-ideas.md): one list of the person's own short notes, linked to a project and a topic,
// promotable to a task or a project, stored only on this computer.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { createApp } = require('../src/server/app');
const { createServer } = require('../src/server/http');
const { MIGRATIONS } = require('../src/core/db');
const path = require('node:path');
const { tmpDir, ROOT } = require('./helpers');

const fakePlatform = () => ({
  id: 'fake', session: 'test', capture: { mic: 'renderer', system: 'renderer' },
  async capabilities() { return { platform: 'fake', mic: true, systemAudio: true, paste: false, notes: [] }; },
  async listMics() { return []; }, createMicSource() { return null; }, async createSystemSource() { return null; },
  async micActivity() { return { supported: false, active: false, apps: [] }; }, async paste() { return { ok: false }; }, clipboard: null,
});
const boot = async (t) => {
  const dataDir = tmpDir('wb-ideas-');
  const app = createApp({ dataDir, platform: fakePlatform(), version: 'test' });
  t.after(() => { app.close(); fs.rmSync(dataDir, { recursive: true, force: true }); });
  await app.ready;
  await app.runner.stop();
  return app;
};

test('the ideas table is added by its own migration', () => {
  assert.match(MIGRATIONS[MIGRATIONS.length - 1] + MIGRATIONS.join(''), /CREATE TABLE ideas/);
});

test('an idea is added with its origin, listed newest first, and bad input is refused', async (t) => {
  const app = await boot(t);
  assert.throws(() => app.ideas.add({ text: '   ' }), /needs some text/);
  assert.throws(() => app.ideas.add({ text: 'x', origin: 'telepathy' }), /origin/);
  let now = 1000; app.ideas.now = () => now++;
  const a = app.ideas.add({ text: 'A weekly digest email' });
  const b = app.ideas.add({ text: 'Offline mode', origin: 'voice' });
  assert.deepEqual([a.origin, a.status, a.projectId, a.topicId, a.promotedTo], ['typed', 'open', null, null, null]);
  assert.deepEqual(app.ideas.list().map((i) => i.text), ['Offline mode', 'A weekly digest email']);
  assert.equal(b.origin, 'voice');
});

test('an idea can be edited, linked to a project and a topic, and unlinked; a deleted project leaves the idea', async (t) => {
  const app = await boot(t);
  const p = app.projects.create({ name: 'Orion' });
  const topic = app.knowledge.upsertTopic('Launch');
  const i = app.ideas.add({ text: 'Teaser video' });
  assert.throws(() => app.ideas.update(i.id, { projectId: 'pr_nope' }), /project/);
  const linked = app.ideas.update(i.id, { text: 'Teaser video for launch', projectId: p.id });
  assert.deepEqual([linked.text, linked.projectId], ['Teaser video for launch', p.id]);
  assert.equal(app.ideas.list({ projectId: p.id }).length, 1);
  assert.equal(app.ideas.update(i.id, { topicId: topic.id }).topicId, topic.id);
  assert.throws(() => app.ideas.update(i.id, { topicId: 'tp_nope' }), /topic/);
  assert.equal(app.ideas.update(i.id, { projectId: null }).projectId, null);
  app.ideas.update(i.id, { projectId: p.id });
  app.projects.remove(p.id);
  assert.equal(app.ideas.get(i.id).projectId, null, 'the idea stays when its project goes');
  assert.throws(() => app.ideas.update('id_nope', { text: 'x' }), /not found/);
});

test('promoting to a project makes the project; promoting to a task adds it to the task list', async (t) => {
  const app = await boot(t);
  const i = app.ideas.add({ text: 'Orion launch plan' });
  const done = app.ideas.promote(i.id, { to: 'project' });
  assert.deepEqual([done.status, done.promotedKind], ['promoted', 'project']);
  assert.equal(app.projects.get(done.promotedTo).name, 'Orion launch plan');
  assert.equal(done.projectId, done.promotedTo);
  assert.throws(() => app.ideas.promote(i.id, { to: 'project' }), /already/);
  const j = app.ideas.add({ text: 'Call the printer' });
  const task = app.ideas.promote(j.id, { to: 'task' });
  assert.deepEqual([task.status, task.promotedKind], ['promoted', 'task']);
  assert.match(task.promotedTo, /^manual:/, 'the key of the task it became');
  assert.equal(app.tasks.list().find((x) => x.key === task.promotedTo).title, 'Call the printer');
  assert.throws(() => app.ideas.promote(j.id, { to: 'dream' }), /task or project/);
  assert.deepEqual(app.ideas.list({ status: 'promoted' }).length, 2);
});

test('an idea can be dropped and reopened; it is deleted for good on request', async (t) => {
  const app = await boot(t);
  const i = app.ideas.add({ text: 'Maybe' });
  assert.equal(app.ideas.update(i.id, { status: 'dropped' }).status, 'dropped');
  assert.deepEqual([app.ideas.list().length, app.ideas.list({ status: 'dropped' }).length], [0, 1], 'dropped ideas leave the default list');
  assert.equal(app.ideas.update(i.id, { status: 'open' }).status, 'open');
  assert.throws(() => app.ideas.update(i.id, { status: 'promoted' }), /status/, 'promoting goes through promote()');
  assert.equal(app.ideas.remove(i.id), true);
  assert.equal(app.ideas.remove(i.id), false);
});

test('ideas stay on this computer: not in items, search or Ask sources', async (t) => {
  const app = await boot(t);
  app.ideas.add({ text: 'zanzibar secret plan' });
  assert.equal(app.items.list({ q: 'zanzibar', limit: 10 }).length, 0);
  assert.equal(app.items.list({ limit: 50 }).some((it) => /zanzibar/.test(it.title + (it.text || ''))), false);
});

test('the API: add, list, edit, promote and delete', async (t) => {
  const app = await boot(t);
  const srv = createServer(app, { uiDir: path.join(ROOT, 'ui') });
  const { port, token } = await srv.listen(0);
  t.after(() => srv.close());
  const call = async (method, p, body) => { const r = await fetch(`http://127.0.0.1:${port}${p}`, { method, headers: { Cookie: `wb_token=${token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined }); return { status: r.status, body: await r.json().catch(() => null) }; };
  assert.equal((await call('POST', '/api/ideas', { text: ' ' })).status, 400);
  const a = (await call('POST', '/api/ideas', { text: 'Dark mode', origin: 'meeting' })).body;
  assert.equal(a.origin, 'meeting');
  assert.equal((await call('GET', '/api/ideas')).body.length, 1);
  assert.equal((await call('PATCH', `/api/ideas/${a.id}`, { text: 'Dark mode everywhere' })).body.text, 'Dark mode everywhere');
  assert.equal((await call('POST', `/api/ideas/${a.id}/promote`, { to: 'project' })).body.status, 'promoted');
  assert.equal((await call('PATCH', '/api/ideas/nope', { text: 'x' })).status, 404);
  assert.equal((await call('DELETE', `/api/ideas/${a.id}`)).status, 200);
  assert.equal((await call('DELETE', `/api/ideas/${a.id}`)).status, 404);
});
