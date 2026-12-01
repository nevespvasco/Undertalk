'use strict';
// The tasks, the day and the ideas know each other: GitHub work waiting on me is a task and a line of "Your day", an unanswered Slack ask
// is a line of "Your day", and an idea promoted to a task becomes a task in the list.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { createApp } = require('../src/server/app');
const { tmpDir } = require('./helpers');

const fakePlatform = () => ({
  id: 'fake', session: 'test', capture: { mic: 'renderer', system: 'renderer' },
  async capabilities() { return { platform: 'fake', mic: true, systemAudio: true, paste: false, notes: [] }; },
  async listMics() { return []; }, createMicSource() { return null; }, async createSystemSource() { return null; },
  async micActivity() { return { supported: false, active: false, apps: [] }; }, async paste() { return { ok: false }; }, clipboard: null,
});
const boot = async (t) => {
  const dataDir = tmpDir('wb-links-');
  const app = createApp({ dataDir, platform: fakePlatform(), version: 'test' });
  t.after(() => { app.close(); fs.rmSync(dataDir, { recursive: true, force: true }); });
  await app.ready;
  await app.runner.stop();
  return app;
};
const withItem = (app, kind, level, item) => {
  const src = app.items.addSource({ kind, name: kind, config: {}, grant: { readLevel: level } });
  app.items.upsert(src.id, { kind: 'document', hash: item.externalId, occurredAt: Date.now(), ...item });
  return src;
};
const byId = (day, id) => (day.sections || day).find((s) => s.id === id);

test('GitHub work waiting on me is a task and a line of the day, with the issue address as its reference', async (t) => {
  const app = await boot(t);
  withItem(app, 'github', 'all', { externalId: 'o/r#7', title: 'Fix the sync', uri: 'https://github.com/o/r/pull/7', meta: { onMe: ['review'] } });
  const gh = app.tasks.list().filter((x) => x.source === 'github');
  assert.equal(gh.length, 1);
  assert.match(gh[0].title, /Review: Fix the sync/);
  const s = byId(await app.days.build(), 'github');
  assert.equal(s.lines.length, 1);
  assert.equal(s.lines[0].tag, 'review');
  assert.equal(s.lines[0].source.uri, 'https://github.com/o/r/pull/7');
});

test('a GitHub source that is not read gives no task and no line', async (t) => {
  const app = await boot(t);
  withItem(app, 'github', 'none', { externalId: 'o/r#8', title: 'Hidden', uri: 'https://github.com/o/r/issues/8', meta: { onMe: ['assigned'] } });
  assert.equal(app.tasks.list().filter((x) => x.source === 'github').length, 0);
  assert.equal(byId(await app.days.build(), 'github'), undefined);
});

test('an ask nobody answered in Slack is a line of the day, with no message text', async (t) => {
  const app = await boot(t);
  withItem(app, 'slack-me', 'metadata', { externalId: 'D1:2026-12-01', title: 'DM with Rui', meta: { awaitingReply: true, awaiting: [{ ref: 'x', at: Date.now(), who: 'Rui' }] } });
  const s = byId(await app.days.build(), 'slack');
  assert.equal(s.lines.length, 1);
  assert.equal(s.lines[0].tag, 'noanswer');
  assert.equal(s.lines[0].text, 'DM with Rui');
});

test('promoting an idea to a task puts a task in the list and remembers its key', async (t) => {
  const app = await boot(t);
  const idea = app.ideas.add({ text: 'Try a shortcut for the floating widget' });
  const done = app.ideas.promote(idea.id, { to: 'task' });
  assert.equal(done.status, 'promoted');
  assert.match(done.promotedTo, /^manual:/);
  const task = app.tasks.list().find((x) => x.key === done.promotedTo);
  assert.equal(task.title, 'Try a shortcut for the floating widget');
});
