'use strict';
// The real app: "Post to Slack" on a meeting proposes the exact message, approving posts it, and a project can ask for a proposal after enhancing.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { createApp } = require('../src/server/app');
const { createServer } = require('../src/server/http');
const { tmpDir, ROOT } = require('./helpers');

const platform = { id: 'fake', session: 'test', capture: { mic: 'renderer', system: 'renderer' }, async capabilities() { return { platform: 'fake', mic: true, systemAudio: true, paste: false, notes: [] }; }, async listMics() { return []; }, createMicSource() { return null; }, async createSystemSource() { return null; }, async micActivity() { return { supported: false, active: false, apps: [] }; }, async paste() { return { ok: false }; }, clipboard: null };

test('routes: propose, approve, post once; a project can have a proposal made after enhancing', async (t) => {
  const posts = [];
  const slack = http.createServer((req, res) => { let raw = ''; req.on('data', (c) => { raw += c; }); req.on('end', () => { const b = JSON.parse(raw || '{}'); if (req.url.endsWith('chat.postMessage')) posts.push(b); res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ ok: true, channel: 'C0123456789', ts: '1700000000.000100' })); }); });
  await new Promise((r) => slack.listen(0, '127.0.0.1', r));
  const dataDir = tmpDir('wb-slackpost-');
  const app = createApp({ dataDir, platform, version: 'test', connectorOptions: { bases: { slack: `http://127.0.0.1:${slack.address().port}/api` }, sleep: async () => {} } });
  const srv = createServer(app, { uiDir: path.join(ROOT, 'ui') });
  const { port, token } = await srv.listen(0);
  t.after(() => { srv.close(); app.close(); slack.close(); fs.rmSync(dataDir, { recursive: true, force: true }); });
  await app.ready; await app.runner.stop();
  const call = async (m, p, body) => { const r = await fetch(`http://127.0.0.1:${port}${p}`, { method: m, headers: { Cookie: `wb_token=${token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined }); return { status: r.status, body: await r.json().catch(() => null) }; };
  app.settings.update({ slack: { ...app.settings.get('slack'), token: 'xoxb-1' } });
  const src = app.items.addSource({ kind: 'slack', name: 'Work', config: {} });
  const note = app.notes.create({ title: 'Atlas kickoff', summary: '## Outcome\nWe ship in January.' });

  assert.deepEqual((await call('GET', `/api/notes/${note.id}/slack`)).body.sources, [], 'off by default: no button');
  assert.equal((await call('POST', `/api/notes/${note.id}/propose-slack`, { sourceId: src.id, channel: 'general' })).status, 403);

  app.items.setGrant(src.id, { actions: ['slack.postMeeting'] });
  assert.equal((await call('GET', `/api/notes/${note.id}/slack`)).body.sources.length, 1);
  const p = await call('POST', `/api/notes/${note.id}/propose-slack`, { sourceId: src.id, channel: 'general' });
  assert.equal(p.status, 200, JSON.stringify(p.body));
  assert.equal(posts.length, 0);
  assert.equal((await call('POST', `/api/outbound/${p.body.id}/approve`, {})).body.state, 'done');
  assert.equal(posts.length, 1);
  assert.equal(posts[0].text, p.body.args.text);
  assert.equal((await call('POST', `/api/notes/${note.id}/propose-slack`, { sourceId: src.id, channel: 'general' })).status, 409, 'not twice');

  // a project that asked for it gets a proposal (not a post) when a meeting is enhanced
  const second = app.notes.create({ title: 'Atlas weekly', summary: 'Short summary.' });
  const pr = (await call('POST', '/api/projects', { name: 'Atlas', keywords: 'atlas' })).body;
  await call('POST', `/api/projects/${pr.id}/bindings`, { sourceId: src.id, selector: 'atlas' });
  app.bus.publish('note.insights', { id: second.id, mode: 'llm' });
  assert.equal(app.actions.pending().length, 0, 'off by default');
  assert.equal((await call('PUT', `/api/projects/${pr.id}/slack-auto`, { on: true })).body.on, true);
  app.bus.publish('note.insights', { id: second.id, mode: 'llm' });
  const pending = app.actions.pending().filter((a) => a.kind === 'slack.postMeeting');
  assert.equal(pending.length, 1);
  assert.equal(posts.length, 1, 'still nothing posted without approval');
  app.bus.publish('note.insights', { id: second.id, mode: 'llm' });
  assert.equal(app.actions.pending().filter((a) => a.kind === 'slack.postMeeting').length, 1, 'once per meeting and channel');
});
