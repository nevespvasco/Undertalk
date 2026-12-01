'use strict';
// Post a meeting's summary to Slack (specs/slack-post-meeting/spec.md, docs/adr/0011-writes-outside-the-app.md), against a SIMULATED Slack
// server that follows chat.postMessage / chat.delete. Nothing is posted unless the source's grant lists the kind and a person approves.
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { open } = require('../src/core/db');
const { ItemStore } = require('../src/items/store');
const { Projects } = require('../src/brain/projects');
const { Actions } = require('../src/brain/actions');
const { AccessLog } = require('../src/access/log');
const { can, grantColumns } = require('../src/access/grants');
const { HANDLERS, mrkdwn, message } = require('../src/brain/actions-slack');

async function fakeSlack() {
  const w = { calls: [], posts: [] };
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      const body = raw ? JSON.parse(raw) : {};
      w.calls.push({ path: req.url, auth: req.headers.authorization, body });
      res.writeHead(200, { 'Content-Type': 'application/json' });
      if (req.url === '/api/chat.postMessage') { const ts = `17000000${w.posts.length}.000100`; w.posts.push({ ...body, ts }); return res.end(JSON.stringify({ ok: true, channel: 'C0123456789', ts })); }
      if (req.url === '/api/chat.delete') { w.posts = w.posts.filter((p) => p.ts !== body.ts); return res.end(JSON.stringify({ ok: true })); }
      res.end(JSON.stringify({ ok: false, error: 'unknown_method' }));
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  w.url = `http://127.0.0.1:${server.address().port}`;
  w.close = () => new Promise((r) => { server.closeAllConnections?.(); server.close(r); });
  return w;
}

const SUMMARY = '## Outcome\n**We ship in January.** See [the plan](https://example.com/plan) & <!channel> everyone.\n\n- one\n- two';

async function world(t, { actions = ['slack.postMeeting'], isShareable = true } = {}) {
  const slack = await fakeSlack();
  t.after(() => slack.close());
  const db = open(':memory:');
  const items = new ItemStore(db);
  const src = items.addSource({ kind: 'slack', name: 'Work Slack', config: {}, grant: { actions } });
  const notes = { get: (id) => (id === 'n1' ? { id: 'n1', title: 'Kickoff <@U1>', summary: SUMMARY, startedAt: new Date(2026, 10, 30, 9).getTime(), createdAt: 1 } : id === 'n0' ? { id: 'n0', title: 'Empty', summary: '', createdAt: 1 } : null), list: () => [], search: () => [{ note: { id: 'n1', title: 'Kickoff', createdAt: 1 } }] };
  const dec = [{ id: 'd1', noteId: 'n1', text: 'Ship in January', kind: 'decision', state: 'accepted' }];
  const pro = [{ id: 'p1', noteId: 'n1', text: 'Send the contract', owner: { name: 'Ana' }, dueText: 'Friday', kind: 'commitment', state: 'accepted' }];
  const assertions = { list: ({ kind }) => (kind === 'decision' ? dec : pro) };
  const projects = new Projects({ db, notes, items, assertions });
  const memo = new Map();
  const log = new AccessLog(db);
  const deps = { items, notes, assertions, projects, memo: { get: (k) => memo.get(k), set: (k, v) => memo.set(k, v) }, shareable: () => isShareable, settings: { get: (k) => (k === 'slack' ? { token: 'xoxb-1' } : {}) }, fetchImpl: globalThis.fetch, sleep: async () => {}, bases: { slack: `${slack.url}/api` } };
  const allowed = (kind, args) => { const s = items.source(args.sourceId); return !!s && can(s, `action.${kind}`); };
  const acts = new Actions({ db, handlers: HANDLERS, deps, allowed, onRun: ({ kind, args, ok, error, detail }) => log.add({ sourceId: args?.sourceId, op: 'action.run', detail: `${kind} ${ok ? 'done' : `failed: ${error}`}${detail ? `: ${detail}` : ''}` }) });
  return { slack, db, items, src, projects, acts, log, deps, memo };
}

test('mrkdwn: headings, bold, bullets and links become Slack\'s; & < > cannot ping a room', () => {
  const out = mrkdwn(SUMMARY);
  assert.match(out, /^\*Outcome\*$/m);
  assert.match(out, /\*We ship in January\.\*/);
  assert.match(out, /<https:\/\/example\.com\/plan\|the plan>/);
  assert.match(out, /&amp; &lt;!channel&gt;/);
  assert.match(out, /^• one$/m);
  assert.equal(out.includes('<!channel>'), false);
});

test('the message stays within Slack\'s limit and says it was shortened rather than being cut silently', () => {
  const long = message({ note: { title: 'T', summary: 'word '.repeat(2000) }, decisions: [], promises: [] });
  assert.ok(long.length <= 4000);
  assert.ok(long.endsWith('…'));
});

test('off by default: with no grant for it nothing is proposed and nothing is posted', async (t) => {
  const w = await world(t, { actions: [] });
  assert.throws(() => w.acts.propose('slack.postMeeting', { noteId: 'n1', sourceId: w.src.id, channel: 'general' }), (e) => e.status === 403);
  assert.equal(w.slack.calls.length, 0);
});

test('the proposal is the exact message; nothing is posted until approval; then it is, once, and the log has no words', async (t) => {
  const w = await world(t);
  const p = w.acts.propose('slack.postMeeting', { noteId: 'n1', sourceId: w.src.id, channel: '#general' });
  assert.match(p.title, /#general/);
  assert.match(p.args.text, /^\*Kickoff &lt;@U1&gt;\* · 2026-11-30/, 'a title cannot mention anybody');
  assert.match(p.args.text, /\*Decisions\*\n• Ship in January/);
  assert.match(p.args.text, /\*Action items\*\n• Send the contract — Ana \(Friday\)/);
  assert.equal(w.slack.calls.length, 0);
  const r = await w.acts.approve(p.id);
  assert.equal(r.state, 'done', r.error);
  assert.equal(w.slack.posts.length, 1);
  assert.equal(w.slack.posts[0].text, p.args.text, 'the preview is identical to what is posted');
  assert.equal(w.slack.posts[0].channel, 'general');
  assert.equal(w.slack.posts[0].unfurl_links, false);
  assert.equal(w.slack.calls[0].auth, 'Bearer xoxb-1');
  const entry = w.log.list({ sourceId: w.src.id })[0];
  assert.match(entry.detail, /slack\.postMeeting done: meeting summary posted to #general/);
  assert.equal(/Ship in January|Kickoff|Ana/.test(entry.detail), false);
  // the same summary again: not proposed (idempotent)
  assert.throws(() => w.acts.propose('slack.postMeeting', { noteId: 'n1', sourceId: w.src.id, channel: 'general' }), (e) => e.status === 409 && /already posted/.test(e.message));
});

test('a meeting kept on this computer is never posted: not proposed, and not run if it became private meanwhile', async (t) => {
  const w = await world(t, { isShareable: false });
  assert.throws(() => w.acts.propose('slack.postMeeting', { noteId: 'n1', sourceId: w.src.id, channel: 'general' }), (e) => e.status === 403 && /kept on this computer/.test(e.message));
  const w2 = await world(t);
  const p = w2.acts.propose('slack.postMeeting', { noteId: 'n1', sourceId: w2.src.id, channel: 'general' });
  w2.deps.shareable = () => false;
  const r = await w2.acts.approve(p.id);
  assert.equal(r.state, 'failed');
  assert.match(r.error, /no longer allowed/);
  assert.equal(w2.slack.calls.length, 0);
});

test('narrowing the grant after proposing stops it', async (t) => {
  const w = await world(t);
  const p = w.acts.propose('slack.postMeeting', { noteId: 'n1', sourceId: w.src.id, channel: 'general' });
  w.items.setGrant(w.src.id, { actions: [] });
  await assert.rejects(() => w.acts.approve(p.id), (e) => e.status === 403);
  assert.equal(w.slack.calls.length, 0);
});

test('the channel comes from the meeting\'s project when it is bound to one; without either it asks', async (t) => {
  const w = await world(t);
  assert.throws(() => w.acts.propose('slack.postMeeting', { noteId: 'n1', sourceId: w.src.id }), /Name the Slack channel/);
  const pr = w.projects.create({ name: 'Kickoff', keywords: ['kickoff'] });
  w.projects.bind(pr.id, { sourceId: w.src.id, selector: '#atlas' });
  const p = w.acts.propose('slack.postMeeting', { noteId: 'n1', sourceId: w.src.id });
  assert.equal(p.args.channel, 'atlas');
});

test('a meeting with no summary yet is not posted; a Slack error is reported and nothing is remembered as posted', async (t) => {
  const w = await world(t);
  assert.throws(() => w.acts.propose('slack.postMeeting', { noteId: 'n0', sourceId: w.src.id, channel: 'general' }), /no summary/);
  const p = w.acts.propose('slack.postMeeting', { noteId: 'n1', sourceId: w.src.id, channel: 'general' });
  w.deps.bases.slack = `${w.slack.url}/nope`;
  const r = await w.acts.approve(p.id);
  assert.equal(r.state, 'failed');
  assert.equal(w.memo.size, 0);
});

test('undo proposes deleting the message and lets it be posted again', async (t) => {
  const w = await world(t);
  const p = w.acts.propose('slack.postMeeting', { noteId: 'n1', sourceId: w.src.id, channel: 'general' });
  await w.acts.approve(p.id);
  const u = w.acts.undo(p.id);
  assert.match(u.title, /Delete/);
  assert.equal(w.slack.posts.length, 1, 'proposing the undo deletes nothing');
  assert.equal((await w.acts.approve(u.id)).state, 'done');
  assert.equal(w.slack.posts.length, 0);
  assert.ok(w.acts.propose('slack.postMeeting', { noteId: 'n1', sourceId: w.src.id, channel: 'general' }));
});

test('never automatic', () => {
  assert.throws(() => grantColumns({ autoActions: ['slack.postMeeting'] }), /never automatic/);
});
