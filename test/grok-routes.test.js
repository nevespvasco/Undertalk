'use strict';
// Sending work to Grok through the real app (docs/adr/0033-grok-agent.md, specs/grok-agent/spec.md): the settings, what the person is shown
// before sending, what may leave, the run in the background, what comes back, and what Grok may only suggest. xAI is a small local HTTP
// server; nothing real is contacted.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { createApp } = require('../src/server/app');
const { createServer } = require('../src/server/http');
const { tmpDir, ROOT } = require('./helpers');

const platform = { id: 'fake', session: 'test', capture: { mic: 'renderer', system: 'renderer' }, async capabilities() { return { platform: 'fake', mic: true, systemAudio: true, paste: false, notes: [] }; }, async listMics() { return []; }, createMicSource() { return null; }, async createSystemSource() { return null; }, async micActivity() { return { supported: false, active: false, apps: [] }; }, async paste() { return { ok: false }; }, clipboard: null };
const message = (text, extra = {}) => ({ id: `r${Math.random().toString(16).slice(2, 8)}`, output: [{ type: 'message', content: [{ type: 'output_text', text }] }], citations: ['https://src.example/a'], usage: { cost_in_usd_ticks: 1_000_000 }, ...extra });
const toolCall = (name, args) => ({ id: 'rc', output: [{ type: 'function_call', call_id: 'k1', name, arguments: JSON.stringify(args) }], usage: {} });

// xai: answers from `replies` (functions or bodies), records requests; `gate` holds an answer until released
async function setup(t, { replies = [], key = 'xai-key', enable = true } = {}) {
  const seen = [];
  const state = { replies: [...replies], status: 200, gate: null };
  const xai = http.createServer((req, res) => {
    let raw = ''; req.on('data', (c) => { raw += c; });
    req.on('end', async () => {
      seen.push({ url: req.url, auth: req.headers.authorization, body: JSON.parse(raw || '{}') });
      if (state.gate) await state.gate;
      const r = state.replies.shift() ?? message('ok');
      res.writeHead(state.status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(state.status === 200 ? r : { error: 'nope' }));
    });
  });
  await new Promise((r) => xai.listen(0, '127.0.0.1', r));
  const dataDir = tmpDir('wb-grok-routes-');
  const app = createApp({ dataDir, platform, version: 'test', connectorOptions: { grok: { url: `http://127.0.0.1:${xai.address().port}/v1/responses` } } });
  const srv = createServer(app, { uiDir: path.join(ROOT, 'ui') });
  const { port, token } = await srv.listen(0);
  t.after(() => { srv.close(); app.close(); xai.close(); fs.rmSync(dataDir, { recursive: true, force: true }); });
  await app.ready; await app.runner.stop();
  if (enable) app.settings.update({ grok: { ...app.settings.get('grok'), enabled: true, apiKey: key } });
  const call = async (m, p, body) => { const r = await fetch(`http://127.0.0.1:${port}${p}`, { method: m, headers: { Cookie: `wb_token=${token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined }); const text = await r.text(); let b = text; try { b = JSON.parse(text); } catch { /* not JSON */ } return { status: r.status, body: b }; };
  const finished = async (id) => { for (let i = 0; i < 200; i++) { const r = (await call('GET', `/api/grok/runs/${id}`)).body; if (['done', 'failed', 'cancelled'].includes(r.status)) return r; await new Promise((s) => setTimeout(s, 25)); } throw new Error('the run did not finish'); };
  return { app, call, seen, state, finished };
}
// a meeting from a source the person keeps on this computer, and an ordinary one
function meetings(app) {
  const priv = app.notes.create({ title: 'Board budget', status: 'done', source: 'notion', sourceRef: 'n1', summary: 'SECRETSUMMARY9921' });
  app.items.syncNote(priv.id);
  app.items.setGrant(app.items.sourceOfNote(priv.id).id, { aiReach: 'local' });
  const open = app.notes.create({ title: 'Desk planning', status: 'done', summary: 'We need a standing desk by March.' });
  app.items.syncNote(open.id);
  return { priv, open };
}

test('off until switched on and given a key; the key is never shown back; an xAI key in the AI settings is reused', async (t) => {
  const { app, call } = await setup(t, { enable: false });
  assert.deepEqual((await call('GET', '/api/grok')).body, { enabled: false, configured: false, keyFrom: '', model: 'grok-4.7', webSearch: true, xSearch: false, maxTurns: 6 });
  assert.equal((await call('POST', '/api/grok/runs', { subject: { kind: 'text' }, instruction: 'hi' })).status, 412);
  app.settings.update({ grok: { ...app.settings.get('grok'), enabled: true, apiKey: 'xai-secret-1' } });
  const s = (await call('GET', '/api/grok')).body;
  assert.equal(s.configured, true); assert.equal(s.keyFrom, 'own');
  assert.ok(!JSON.stringify((await call('GET', '/api/settings')).body).includes('xai-secret-1'), 'masked in the settings the page reads');
  app.settings.update({ grok: { ...app.settings.get('grok'), apiKey: '' }, llm: { ...app.settings.get('llm'), provider: 'xai', apiKey: 'xai-from-llm' } });
  assert.equal((await call('GET', '/api/grok')).body.keyFrom, 'llm');
});

test('a free-text run: preview shows the exact text, the run sends that text with the key, and the answer comes back', async (t) => {
  const { app, call, seen, finished } = await setup(t, { replies: [message('About 200 EUR')] });
  const body = { subject: { kind: 'text' }, instruction: 'Find a price for a standing desk' };
  const pv = await call('POST', '/api/grok/preview', body);
  assert.equal(pv.status, 200);
  assert.match(pv.body.sent, /standing desk/);
  const run = await call('POST', '/api/grok/runs', body);
  assert.equal(run.status, 200, JSON.stringify(run.body));
  assert.equal(run.body.status, 'queued');
  assert.equal(run.body.sent, pv.body.sent, 'what was shown is what was kept');
  assert.equal(seen.length, 0, 'nothing leaves until the background job runs');
  app.runner.start();
  const done = await finished(run.body.id);
  assert.equal(done.status, 'done');
  assert.equal(done.answer, 'About 200 EUR');
  assert.deepEqual(done.citations, ['https://src.example/a']);
  assert.equal(done.costTicks, 1_000_000);
  assert.equal(seen.length, 1);
  assert.equal(seen[0].auth, 'Bearer xai-key');
  assert.equal(seen[0].body.model, 'grok-4.7');
  assert.match(JSON.stringify(seen[0].body.input), /standing desk/);
  assert.deepEqual((await call('GET', '/api/grok/runs?subjectKind=text')).body.runs.map((r) => r.id), [run.body.id]);
});

test('a task of mine: its words and due date go; from a meeting kept on this computer it is refused, even with a local AI server', async (t) => {
  const { app, call, seen } = await setup(t);
  const { priv, open } = meetings(app);
  app.settings.update({ userName: 'Ana' });   // a promise is "mine" when its owner is the user
  assert.match(app.settings.get('llm').baseUrl, /127\.0\.0\.1/, 'the chat model is local, which must not make xAI look local');
  const mine = app.tasks.add({ text: 'Order the desk', dueAt: Date.parse('2099-02-01T12:00:00Z') });
  const pv = (await call('POST', '/api/grok/preview', { subject: { kind: 'task', ref: mine.key } })).body;
  assert.match(pv.sent, /Order the desk/);
  assert.match(pv.sent, /2099-02-01/);
  app.assertions.add({ kind: 'commitment', text: 'Pay the board invoice', owner: 'Ana', noteId: priv.id, origin: 'user' });
  app.assertions.add({ kind: 'commitment', text: 'Send the desk quote', owner: 'Ana', noteId: open.id, origin: 'user' });
  const list = app.tasks.list({ status: 'open' });
  const fromPriv = list.find((x) => /board invoice/.test(x.title)), fromOpen = list.find((x) => /desk quote/.test(x.title));
  assert.ok(fromPriv && fromOpen, 'both promises are tasks');
  const no = await call('POST', '/api/grok/runs', { subject: { kind: 'task', ref: fromPriv.key } });
  assert.equal(no.status, 409); assert.equal(no.body.code, 'local-only');
  assert.equal((await call('POST', '/api/grok/preview', { subject: { kind: 'task', ref: fromPriv.key } })).status, 409);
  assert.equal((await call('POST', '/api/grok/runs', { subject: { kind: 'task', ref: fromOpen.key } })).status, 200);
  assert.equal(seen.length, 0);
});

test('an action item: its meeting is checked; the meeting summary goes only when ticked and allowed', async (t) => {
  const { app, call, seen, finished } = await setup(t);
  const { priv, open } = meetings(app);
  const bad = app.knowledge.addAction(priv.id, { text: 'Pay the board invoice' });
  const ok = app.knowledge.addAction(open.id, { text: 'Get quotes for a desk', owner: 'Ana' });
  const refused = await call('POST', '/api/grok/runs', { subject: { kind: 'action', ref: bad.id }, includeMeeting: true });
  assert.equal(refused.status, 409);
  assert.ok(!JSON.stringify(refused.body).includes('SECRETSUMMARY9921'));
  const without = (await call('POST', '/api/grok/preview', { subject: { kind: 'action', ref: ok.id } })).body;
  assert.match(without.sent, /Get quotes for a desk/); assert.match(without.sent, /Desk planning/);
  assert.doesNotMatch(without.sent, /standing desk by March/, 'the summary is not included unless asked');
  const withIt = await call('POST', '/api/grok/runs', { subject: { kind: 'action', ref: ok.id }, includeMeeting: true });
  assert.match(withIt.body.sent, /standing desk by March/);
  app.runner.start();
  assert.equal((await finished(withIt.body.id)).status, 'done');
  assert.match(JSON.stringify(seen[0].body.input), /standing desk by March/);
});

test('what Grok suggests waits in the Inbox as proposed by grok; nothing is done until approved', async (t) => {
  const { app, call, finished } = await setup(t, { replies: [toolCall('propose_task', { text: 'Order the desk' }), message('I suggested one task.')] });
  const run = (await call('POST', '/api/grok/runs', { subject: { kind: 'text' }, instruction: 'Plan the desk purchase' })).body;
  app.runner.start();
  const done = await finished(run.id);
  assert.equal(done.status, 'done');
  assert.equal(done.proposalIds.length, 1);
  const [a] = app.actions.pending();
  assert.equal(a.id, done.proposalIds[0]);
  assert.equal(a.origin, 'grok');
  assert.equal(app.tasks.list().filter((x) => x.source === 'manual').length, 0);
  assert.equal(app.inbox.cards().find((c) => c.type === 'action').origin, 'grok', 'the Inbox card says who proposed it');
});

test('xAI refusing the key fails the run once, with a readable reason, and is not retried', async (t) => {
  const { app, call, seen, state, finished } = await setup(t);
  state.status = 401;
  const run = (await call('POST', '/api/grok/runs', { subject: { kind: 'text' }, instruction: 'hi' })).body;
  app.runner.start();
  const done = await finished(run.id);
  assert.equal(done.status, 'failed');
  assert.match(done.error, /API key/);
  await new Promise((r) => setTimeout(r, 150));
  assert.equal(seen.length, 1, 'one attempt: a retry would spend again');
  assert.ok(!JSON.stringify(done).includes('xai-key'));
});

test('cancel: a waiting run never reaches xAI; a run in progress stops', async (t) => {
  const { app, call, seen, state, finished } = await setup(t);
  const a = (await call('POST', '/api/grok/runs', { subject: { kind: 'text' }, instruction: 'one' })).body;
  assert.equal((await call('POST', `/api/grok/runs/${a.id}/cancel`, {})).body.status, 'cancelled');
  let release; state.gate = new Promise((r) => { release = r; });
  const b = (await call('POST', '/api/grok/runs', { subject: { kind: 'text' }, instruction: 'two' })).body;
  app.runner.start();
  for (let i = 0; i < 100 && !seen.length; i++) await new Promise((r) => setTimeout(r, 25));
  assert.equal(seen.length, 1, 'only the second run was sent');
  assert.equal((await call('GET', `/api/grok/runs/${b.id}`)).body.status, 'running');
  assert.equal((await call('POST', `/api/grok/runs/${b.id}/cancel`, {})).body.status, 'cancelled');
  release();
  const end = await finished(b.id);
  assert.equal(end.status, 'cancelled');
  assert.equal(end.answer, '', 'an answer that arrives after cancelling is dropped');
});

test('a run left over from before the app stopped is not sent again by itself', async (t) => {
  const { app, call, seen, finished } = await setup(t);
  const run = (await call('POST', '/api/grok/runs', { subject: { kind: 'text' }, instruction: 'hi' })).body;
  assert.equal(app.agentRuns.recoverInterrupted(), 1);   // what the next start does
  app.runner.start();
  const end = await finished(run.id);
  assert.equal(end.status, 'failed');
  assert.match(end.error, /stopped/i);
  await new Promise((r) => setTimeout(r, 150));
  assert.equal(seen.length, 0);
});

test('the access log has one entry per run, and not a word of the task', async (t) => {
  const { app, call, finished } = await setup(t);
  const mine = app.tasks.add({ text: 'Confidential merger with Acme' });
  const run = (await call('POST', '/api/grok/runs', { subject: { kind: 'task', ref: mine.key } })).body;
  app.runner.start();
  await finished(run.id);
  const rows = app.accessLog.list({ limit: 50 }).filter((r) => r.op === 'ai.remote');
  assert.equal(rows.length, 1);
  assert.match(rows[0].detail, /grok/i);
  assert.ok(!rows.some((r) => /Acme|merger/i.test(r.detail)));
});

test('redaction: with the setting on, an address in the task is a placeholder at xAI and real again in the answer', async (t) => {
  const { app, call, seen, finished } = await setup(t, { replies: [message('Write to <email_1> today.')] });
  app.settings.update({ redactRemote: true });
  const mine = app.tasks.add({ text: 'Ask ana@example.com about the desk' });
  const run = (await call('POST', '/api/grok/runs', { subject: { kind: 'task', ref: mine.key } })).body;
  app.runner.start();
  const done = await finished(run.id);
  assert.doesNotMatch(JSON.stringify(seen[0].body.input), /ana@example\.com/);
  assert.equal(done.answer, 'Write to ana@example.com today.');
});

test('"Save & test" reaches xAI with one small request; without a key it says to connect first', async (t) => {
  const { call, seen } = await setup(t);
  const r = await call('POST', '/api/grok/test', {});
  assert.equal(r.status, 200); assert.equal(r.body.ok, true);
  assert.equal(seen.length, 1);
  const none = await setup(t, { enable: false });
  assert.equal((await none.call('POST', '/api/grok/test', {})).status, 412);
});
