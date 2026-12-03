'use strict';
// The Grok agent loop (src/agents/grok.js, docs/adr/0033-grok-agent.md): what it sends, what it may propose, and the limits.
// The service is faked; the actions, tasks and Inbox are the real ones.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { createApp } = require('../src/server/app');
const { runGrok, toolsFor } = require('../src/agents/grok');
const { Redactor } = require('../src/access/redact');
const { PER_HOUR } = require('../src/brain/mcp-proposals');
const { tmpDir } = require('./helpers');

const fakePlatform = () => ({
  id: 'fake', session: 'test', capture: { mic: 'renderer', system: 'renderer' },
  async capabilities() { return { platform: 'fake', mic: true, systemAudio: true, paste: false, notes: [] }; },
  async listMics() { return []; }, createMicSource() { return null; }, async createSystemSource() { return null; },
  async micActivity() { return { supported: false, active: false, apps: [] }; }, async paste() { return { ok: false }; }, clipboard: null,
});
async function setup(t) {
  const dataDir = tmpDir('wb-grok-agent-');
  const app = createApp({ dataDir, platform: fakePlatform(), version: 'test' });
  await app.ready; await app.runner.stop();
  t.after(() => { app.close(); fs.rmSync(dataDir, { recursive: true, force: true }); });
  return app;
}
// a service that answers from a script, and remembers what it was asked
const script = (...turns) => {
  const asked = [];
  return { asked, async respond(req) { asked.push(JSON.parse(JSON.stringify(req))); const t = turns.shift(); if (!t) throw new Error('the script ran out'); return { id: `r${asked.length}`, text: '', calls: [], citations: [], costTicks: 0, ...t }; } };
};
const call = (name, args, callId = `c-${name}`) => ({ callId, name, args });
const base = (app, over = {}) => ({ model: 'grok-4.7', webSearch: true, xSearch: false, maxTurns: 6, sent: 'Task: Buy a desk', subject: { kind: 'text' }, actions: app.actions, runId: 'run1', ...over });

test('a plain answer: nothing proposed; the search tools follow the settings; the key text is what was sent', async (t) => {
  const app = await setup(t);
  const client = script({ text: 'About 200 EUR', citations: ['https://a.example'], costTicks: 7 });
  const r = await runGrok({ client, ...base(app, { xSearch: true }) });
  assert.equal(r.answer, 'About 200 EUR');
  assert.deepEqual(r.citations, ['https://a.example']);
  assert.equal(r.costTicks, 7);
  assert.deepEqual(r.proposalIds, []);
  const req = client.asked[0];
  assert.equal(req.model, 'grok-4.7');
  assert.deepEqual(req.tools.filter((x) => x.type !== 'function').map((x) => x.type), ['web_search', 'x_search']);
  assert.equal(req.input.at(-1).role, 'user');
  assert.equal(req.input.at(-1).content, 'Task: Buy a desk');
  assert.equal(req.input[0].role, 'system');
  assert.equal(app.actions.pending().length, 0);
});

test('search tools can be switched off', () => {
  assert.deepEqual(toolsFor({ webSearch: false, xSearch: false, subject: { kind: 'text' } }).map((x) => x.name || x.type).sort(), ['propose_reminder', 'propose_task']);
  assert.ok(toolsFor({ webSearch: true, xSearch: false, subject: { kind: 'text' } }).some((x) => x.type === 'web_search'));
});

test('its suggestions wait in the Inbox as proposed by grok, and the outcome is not told to it as a result', async (t) => {
  const app = await setup(t);
  const client = script(
    { calls: [call('propose_task', { text: 'Order the desk', due: '2099-02-01' }), call('propose_reminder', { text: 'Check delivery', at: '2099-03-01T10:00:00Z' })] },
    { text: 'I suggested two things.' },
  );
  const r = await runGrok({ client, ...base(app) });
  assert.equal(r.answer, 'I suggested two things.');
  assert.equal(r.proposalIds.length, 2);
  const pending = app.actions.pending();
  assert.deepEqual(pending.map((a) => [a.kind, a.origin]).sort(), [['reminder.add', 'grok'], ['task.add', 'grok']]);
  assert.equal(app.tasks.list().filter((x) => x.source === 'manual').length, 0, 'not a task until the person approves');
  const second = client.asked[1];
  assert.equal(second.previous_response_id ?? second.previousResponseId, 'r1');
  assert.equal(second.input.length, 2);
  assert.ok(second.input.every((x) => x.type === 'function_call_output'));
  assert.match(second.input[0].output, /waits for the person/i);
  assert.doesNotMatch(second.input[0].output, new RegExp(r.proposalIds[0]), 'the proposal ids stay on our side');
  await app.actions.approve(pending.find((a) => a.kind === 'task.add').id);
  assert.equal(app.tasks.list().filter((x) => x.source === 'manual').length, 1);
});

test('propose_task_done exists only for a task, and can only name that task, whatever Grok writes', async (t) => {
  const app = await setup(t);
  const mine = app.tasks.add({ text: 'Send the budget' });
  const other = app.tasks.add({ text: 'Something else' });
  assert.ok(!toolsFor({ webSearch: false, xSearch: false, subject: { kind: 'text' } }).some((x) => x.name === 'propose_task_done'));
  assert.ok(!toolsFor({ webSearch: false, xSearch: false, subject: { kind: 'action', key: '5' } }).some((x) => x.name === 'propose_task_done'));
  assert.ok(toolsFor({ webSearch: false, xSearch: false, subject: { kind: 'task', key: mine.key } }).some((x) => x.name === 'propose_task_done'));
  const client = script({ calls: [call('propose_task_done', { key: other.key, why: 'Ana sent it' })] }, { text: 'ok' });
  await runGrok({ client, ...base(app, { subject: { kind: 'task', key: mine.key, title: mine.title } }) });
  const [a] = app.actions.pending();
  assert.equal(a.kind, 'task.done');
  assert.equal(a.args.key, mine.key, 'the task it was given, not the one it named');
  assert.match(a.args.why, /Ana sent it/);
  assert.equal(app.tasks.need(other.key).status, 'open');
});

test('maxTurns ends a loop that keeps asking for more, and says so', async (t) => {
  const app = await setup(t);
  const forever = Array.from({ length: 10 }, (_, i) => ({ text: `step ${i}`, calls: [call('propose_task', { text: `T${i}` }, `c${i}`)] }));
  const client = script(...forever);
  const r = await runGrok({ client, ...base(app, { maxTurns: 3 }) });
  assert.equal(client.asked.length, 3);
  assert.equal(r.truncated, true);
  assert.equal(r.proposalIds.length, 3);
});

test('the hourly limit of proposals is fed back to Grok and nothing more is proposed', async (t) => {
  const app = await setup(t);
  for (let i = 0; i < PER_HOUR; i++) app.actions.propose('task.add', { text: `old ${i}` }, { origin: 'grok' });
  const client = script({ calls: [call('propose_task', { text: 'One too many' })] }, { text: 'understood' });
  const r = await runGrok({ client, ...base(app) });
  assert.equal(r.proposalIds.length, 0);
  assert.match(client.asked[1].input[0].output, /too many|limit/i);
  assert.equal(app.actions.pending().length, PER_HOUR);
});

test('a suggestion the app refuses is reported back as refused and the loop goes on', async (t) => {
  const app = await setup(t);
  const client = script({ calls: [call('propose_reminder', { text: 'Too late', at: '2001-01-01' }), call('propose_task', { text: '' }, 'c2'), call('mystery_tool', {}, 'c3'), { callId: 'c4', name: 'propose_task', args: {}, badArguments: true }] }, { text: 'fine' });
  const r = await runGrok({ client, ...base(app) });
  assert.equal(r.answer, 'fine');
  assert.equal(app.actions.pending().length, 0);
  const outs = client.asked[1].input.map((x) => x.output);
  assert.equal(outs.length, 4);
  assert.ok(outs.every((o) => /refused|unknown|could not/i.test(o)), outs.join(' | '));
});

test('placeholders: the service sees <email_1>, the person reads the real address in the answer and the proposal', async (t) => {
  const app = await setup(t);
  const client = script({ calls: [call('propose_task', { text: 'Write to <email_1>' })] }, { text: 'Please write to <email_1>.' });
  const r = await runGrok({ client, ...base(app, { sent: 'Ask ana@example.com about the desk', redactor: new Redactor() }) });
  assert.doesNotMatch(JSON.stringify(client.asked[0].input), /ana@example\.com/);
  assert.match(JSON.stringify(client.asked[0].input), /<email_1>/);
  assert.equal(r.answer, 'Please write to ana@example.com.');
  assert.match(app.actions.pending()[0].title, /Write to ana@example\.com/);
});

test('a cancelled run stops before asking again', async (t) => {
  const app = await setup(t);
  const ctl = new AbortController();
  const client = { asked: [], async respond(req) { this.asked.push(req); ctl.abort(); return { id: 'r1', text: '', calls: [call('propose_task', { text: 'x' })], citations: [], costTicks: 0 }; } };
  await assert.rejects(runGrok({ client, ...base(app, { signal: ctl.signal }) }), (e) => e.name === 'AbortError');
  assert.equal(client.asked.length, 1);
});
