'use strict';
// What a run of an agent (Grok) leaves behind: the agent_runs table (migration v45), the store over it, and the local action
// "task.done" an agent may propose (docs/adr/0033-grok-agent.md).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { open, MIGRATIONS } = require('../src/core/db');
const { AgentRuns } = require('../src/agents/runs');
const { createApp } = require('../src/server/app');
const { tmpDir } = require('./helpers');

const fakePlatform = () => ({
  id: 'fake', session: 'test', capture: { mic: 'renderer', system: 'renderer' },
  async capabilities() { return { platform: 'fake', mic: true, systemAudio: true, paste: false, notes: [] }; },
  async listMics() { return []; }, createMicSource() { return null; }, async createSystemSource() { return null; },
  async micActivity() { return { supported: false, active: false, apps: [] }; }, async paste() { return { ok: false }; }, clipboard: null,
});

test('migration v45 adds agent_runs to a database as v44 left it, and keeps what was there', () => {
  const dir = tmpDir('wb-agent-runs-');
  const file = path.join(dir, 'a.db');
  const raw = new DatabaseSync(file);
  raw.exec('PRAGMA foreign_keys = ON');
  const idx = MIGRATIONS.findIndex((m) => /CREATE TABLE agent_runs/.test(m));
  assert.equal(idx, 44, 'agent_runs is migration v45 (index 44), right after task_links');
  for (let i = 0; i < idx; i++) raw.exec(MIGRATIONS[i]);
  raw.exec(`PRAGMA user_version = ${idx}`);
  raw.exec("INSERT INTO tasks (key, source, text, state, created_at, updated_at) VALUES ('manual:a', 'manual', 'keep me', 'open', 1, 1)");
  raw.close();
  const db = open(file);
  assert.equal(db.prepare('PRAGMA user_version').get().user_version, MIGRATIONS.length);
  assert.equal(db.prepare('SELECT text FROM tasks').get().text, 'keep me');
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM agent_runs').get().n, 0);
  db.close(); fs.rmSync(dir, { recursive: true, force: true });
});

test('AgentRuns: create → update → read back; lists newest first per subject; bad values are refused', () => {
  const db = open(':memory:');
  let t = 1000; const events = [];
  const runs = new AgentRuns(db, { now: () => ++t, bus: { publish: (n, p) => events.push([n, p.id]) } });
  const a = runs.create({ agent: 'grok', subjectKind: 'task', subjectRef: 'manual:1', instruction: 'find a price', sent: 'Task: buy a desk' });
  assert.equal(a.status, 'queued');
  assert.equal(a.sent, 'Task: buy a desk', 'what left the machine is kept as it was sent');
  assert.deepEqual(a.citations, []);
  runs.update(a.id, { status: 'running' });
  const done = runs.update(a.id, { status: 'done', answer: 'About 200 EUR', citations: ['https://a.example'], proposalIds: ['p1'], costTicks: 5_000_000, responseId: 'r1' });
  assert.equal(done.status, 'done');
  assert.deepEqual(done.citations, ['https://a.example']);
  assert.deepEqual(done.proposalIds, ['p1']);
  assert.ok(done.finishedAt > 0, 'finishing stamps a time');
  const b = runs.create({ agent: 'grok', subjectKind: 'task', subjectRef: 'manual:1', instruction: '', sent: 'x' });
  runs.create({ agent: 'grok', subjectKind: 'text', subjectRef: '', instruction: 'hello', sent: 'hello' });
  assert.deepEqual(runs.list({ subjectKind: 'task', subjectRef: 'manual:1' }).map((r) => r.id), [b.id, a.id]);
  assert.equal(runs.list({}).length, 3);
  assert.ok(events.every(([n]) => n === 'agent.changed') && events.length >= 4, 'every change is announced');
  assert.throws(() => runs.update(a.id, { status: 'weird' }));
  assert.throws(() => runs.create({ agent: 'grok', subjectKind: 'nope', subjectRef: '', instruction: '', sent: '' }));
  assert.equal(runs.get('missing'), null);
  db.close();
});

test('AgentRuns: a run that was running when the app stopped is marked failed on the next start; finished ones stay', () => {
  const db = open(':memory:');
  const runs = new AgentRuns(db);
  const r1 = runs.create({ agent: 'grok', subjectKind: 'text', subjectRef: '', instruction: '', sent: 'a' });
  runs.update(r1.id, { status: 'running' });
  const r2 = runs.create({ agent: 'grok', subjectKind: 'text', subjectRef: '', instruction: '', sent: 'b' });
  runs.update(r2.id, { status: 'done', answer: 'ok' });
  assert.equal(runs.recoverInterrupted(), 1);
  assert.equal(runs.get(r1.id).status, 'failed');
  assert.match(runs.get(r1.id).error, /stopped/i);
  assert.equal(runs.get(r2.id).status, 'done');
  db.close();
});

test('task.done: proposed, it waits; approved, it marks the task done; an unknown task is refused up front', async (t) => {
  const dataDir = tmpDir('wb-task-done-');
  const app = createApp({ dataDir, platform: fakePlatform(), version: 'test' });
  await app.ready; await app.runner.stop();
  t.after(() => { app.close(); fs.rmSync(dataDir, { recursive: true, force: true }); });
  const task = app.tasks.add({ text: 'Send the budget' });
  assert.throws(() => app.actions.propose('task.done', { key: 'manual:nope', why: 'x' }, { origin: 'grok' }), /not found/);
  const a = app.actions.propose('task.done', { key: task.key, why: 'Ana sent it on Monday' }, { origin: 'grok' });
  assert.match(a.title, /Send the budget/);
  assert.match(a.args.description, /Ana sent it on Monday/);
  assert.equal(app.tasks.need(task.key).status, 'open', 'nothing changes before approval');
  assert.equal(app.actions.pending()[0].origin, 'grok');
  await app.actions.approve(a.id);
  assert.equal(app.tasks.need(task.key).status, 'done');
});
