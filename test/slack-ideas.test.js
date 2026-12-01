'use strict';
// Ideas from Slack (specs/idea-slack-reactions/spec.md, docs/adr/0007-ideas-from-slack.md): a message you react to with the idea emoji
// becomes an idea. Against a SIMULATED Slack server that follows the documented reactions.list / reactions.get / conversations
// methods; nothing is run against the real Slack. Read-only: the test fails on any request that is not a read.
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const { createApp } = require('../src/server/app');
const { tmpDir } = require('./helpers');

const fakePlatform = () => ({
  id: 'fake', session: 'test', capture: { mic: 'renderer', system: 'renderer' },
  async capabilities() { return { platform: 'fake', mic: true, systemAudio: true, paste: false, notes: [] }; },
  async listMics() { return []; }, createMicSource() { return null; }, async createSystemSource() { return null; },
  async micActivity() { return { supported: false, active: false, apps: [] }; }, async paste() { return { ok: false }; }, clipboard: null,
});

async function slackWorld() {
  const w = { routes: [], log: [], writes: [] };
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    w.log.push(`${req.method} ${url.pathname}${url.search}`);
    if (!/^\/api\/(auth\.test|users\.list|conversations\.(list|history|replies)|reactions\.(list|get))$/.test(url.pathname) || req.method !== 'GET') w.writes.push(`${req.method} ${url.pathname}`);
    for (const [re, fn] of w.routes) {
      const m = re.exec(url.pathname);
      if (m) { const [status, body] = fn(url, req, m); res.writeHead(status, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify(body)); }
    }
    res.writeHead(404, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ ok: false, error: 'unknown_method' }));
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  w.url = `http://127.0.0.1:${server.address().port}`;
  w.on = (re, fn) => w.routes.unshift([re, fn]);
  w.close = () => new Promise((r) => { server.closeAllConnections?.(); server.close(r); });
  return w;
}

const NOW = Date.parse('2026-11-26T08:00:00Z');
const base = Date.parse('2026-11-20T10:00:00Z') / 1000;
const msg = (n, extra = {}) => ({ type: 'message', ts: String(base + n), user: 'U2', text: `message ${n}`, permalink: `https://acme.slack.com/archives/C1/p${n}`, reactions: [{ name: 'bulb', users: ['U1'], count: 1 }], ...extra });

// a Slack with: me = U1 (team T1); channels #atlas (C1, I am in it) and #secret (C2); a DM D1; reactions.list serving `reacted`
async function boot(t, { reacted, extra = {} } = {}) {
  const w = await slackWorld(); t.after(() => w.close());
  const dataDir = tmpDir('wb-slackideas-');
  const app = createApp({ dataDir, platform: fakePlatform(), version: 'test', connectorOptions: { bases: { slack: `${w.url}/api` }, sleep: async () => {} } });
  t.after(() => { app.close(); fs.rmSync(dataDir, { recursive: true, force: true }); });
  await app.ready; await app.runner.stop();
  const state = { reacted, pages: 0 };
  w.state = state;
  w.on(/^\/api\/auth.test$/, () => [200, { ok: true, team: 'Acme', team_id: 'T1', user: 'me', user_id: 'U1' }]);
  w.on(/^\/api\/users.list$/, () => [200, { ok: true, members: [{ id: 'U1', real_name: 'Me Myself', profile: {} }, { id: 'U2', real_name: 'Ana Silva', profile: {} }] }]);
  w.on(/^\/api\/conversations.list$/, () => [200, { ok: true, channels: [{ id: 'C1', name: 'atlas', is_member: true }, { id: 'C2', name: 'secret', is_member: true }] }]);
  w.on(/^\/api\/conversations.history$/, () => [200, { ok: true, messages: [] }]);
  w.on(/^\/api\/reactions.list$/, (u) => {
    state.pages++;
    const all = state.reacted(), size = Number(u.searchParams.get('limit')) || 100, at = Number(u.searchParams.get('cursor') || 0);
    const items = all.slice(at, at + size);
    return [200, { ok: true, items, response_metadata: { next_cursor: at + size < all.length ? String(at + size) : '' } }];
  });
  w.on(/^\/api\/reactions.get$/, (u) => {
    const hit = state.reacted().find((i) => i.channel === u.searchParams.get('channel') && i.message.ts === u.searchParams.get('timestamp'));
    return hit ? [200, { ok: true, type: 'message', channel: hit.channel, message: hit.message }] : [200, { ok: true, type: 'message', message: { ts: u.searchParams.get('timestamp'), text: 'x', reactions: [] } }];
  });
  app.settings.update({ slack: { token: 'xoxb-test', userToken: 'xoxp-test', ideaReactions: true, ...extra } });
  return { app, w };
}
const slackSource = (app, config = { channels: 'atlas' }, grant = {}) => app.sources.addRemote({ kind: 'slack', name: 'Slack', config, sensitivity: 'private', ...grant });
const sync = (app, src) => app.sources.services.slack.sync({ ...app.sources.ctx, source: app.items.source(src.id), items: app.items, now: () => NOW });

test('a message you reacted to with the idea emoji becomes an idea, with a link back, the channel and its author as a person', async (t) => {
  const { app, w } = await boot(t, { reacted: () => [{ type: 'message', channel: 'C1', message: msg(1, { text: 'What if <@U1> and I made an <https://x.io|offline mode>?' }) }] });
  const src = slackSource(app);
  const r = await sync(app, src);
  assert.equal(r.ideas.created, 1);
  const [idea] = app.ideas.list();
  assert.equal(idea.origin, 'slack');
  assert.match(idea.text, /^What if @Me Myself and I made an offline mode \(https:\/\/x\.io\)\?/);
  assert.equal(idea.sourceUri, 'https://acme.slack.com/archives/C1/p1');
  assert.equal(idea.sourceLabel, '#atlas');
  assert.equal(idea.sourceId, src.id);
  const person = app.knowledge.entities.summary(idea.personId);
  assert.equal(person.name, 'Ana Silva', 'the author is a person (#87)');
  assert.ok(app.knowledge.entities.accountsOf(idea.personId).includes('slack:T1:U2'), 'with her Slack account slack:<team>:<user>');
  assert.deepEqual(w.writes, [], 'read-only: Slack was only ever read');
  // asked again: the same idea, not a second one
  const r2 = await sync(app, src);
  assert.equal(r2.ideas.created, 0);
  assert.equal(app.ideas.list().length, 1);
});

test('a reaction with another emoji, or by someone else, is not an idea; the emoji is configurable', async (t) => {
  const other = msg(2, { reactions: [{ name: 'tada', users: ['U1'], count: 1 }] });
  const theirs = msg(3, { reactions: [{ name: 'bulb', users: ['U2'], count: 1 }] });
  const skin = msg(4, { reactions: [{ name: 'star::skin-tone-3', users: ['U1'], count: 1 }] });
  const { app } = await boot(t, { reacted: () => [{ type: 'message', channel: 'C1', message: msg(1) }, { type: 'message', channel: 'C1', message: other }, { type: 'message', channel: 'C1', message: theirs }, { type: 'message', channel: 'C1', message: skin }] });
  const src = slackSource(app);
  await sync(app, src);
  assert.deepEqual(app.ideas.list().map((i) => i.text), ['message 1']);
  app.settings.update({ slack: { ...app.settings.get('slack'), ideaEmoji: ':tada:' } });
  await sync(app, src);
  assert.deepEqual(app.ideas.list().map((i) => i.text).sort(), ['message 1', 'message 2']);
  app.settings.update({ slack: { ...app.settings.get('slack'), ideaEmoji: '💡' } });
  assert.equal(app.settings.get('slack').ideaEmoji, 'bulb', 'the emoji itself is accepted and stored by its Slack name');
});

test('it is off until switched on, and needs a user token', async (t) => {
  const { app } = await boot(t, { reacted: () => [{ type: 'message', channel: 'C1', message: msg(1) }], extra: { ideaReactions: false } });
  const src = slackSource(app);
  assert.equal((await sync(app, src)).ideas, undefined, 'off: reactions are not even asked for');
  app.settings.update({ slack: { ...app.settings.get('slack'), ideaReactions: true, userToken: '' } });
  const r = await sync(app, src);
  assert.match(r.ideas.skipped, /user token/);
  assert.equal(app.ideas.list().length, 0);
});

test('only what the grant allows: listed channels at "part", never-read lists, metadata and DMs', async (t) => {
  const items = [
    { type: 'message', channel: 'C1', message: msg(1) },
    { type: 'message', channel: 'C2', message: msg(2) },                                // a channel this source does not list
    { type: 'message', channel: 'C1', message: msg(3, { text: 'about the merger plan' }) },   // a never-read word
    { type: 'message', channel: 'C1', message: msg(4, { user: 'U9', text: 'from a never-read person' }) },
    { type: 'message', channel: 'D1', message: msg(5) },                                // a direct message
  ];
  const { app } = await boot(t, { reacted: () => items });
  const src = slackSource(app, { channels: 'atlas' });
  app.items.setGrant(src.id, { filter: { never: { keywords: ['merger'], senders: ['U9'] } } });
  await sync(app, src);
  assert.deepEqual(app.ideas.list().map((i) => i.text), ['message 1']);
  // a channel on the never-read list is never read, whatever the reaction says
  const again = slackSource(app, { channels: 'atlas, secret' });
  app.items.setGrant(again.id, { filter: { never: { labels: ['atlas'] } } });
  await sync(app, again);
  assert.equal(app.ideas.list().filter((i) => i.sourceId === again.id).length, 1, 'only #secret');
  // the DM is never read: that needs the user token and grant of #88, which is not built yet
  assert.ok(!app.ideas.list().some((i) => i.text === 'message 5'));
  // metadata only: no text may be read, so no idea
  const meta = slackSource(app, { channels: 'atlas' }, { grant: { readLevel: 'metadata' } });
  assert.match((await sync(app, meta)).ideas.skipped, /may not read message text/);
  assert.equal(app.ideas.list().filter((i) => i.sourceId === meta.id).length, 0);
});

test('a reaction on an old message is picked up (it is the order of your reactions that counts); the look-back is the last 500', async (t) => {
  const reacted = [];
  const { app, w } = await boot(t, { reacted: () => reacted });
  const src = slackSource(app);
  reacted.push({ type: 'message', channel: 'C1', message: msg(1) });
  await sync(app, src);
  assert.equal(app.ideas.list().length, 1);
  // three weeks later she reacts to a message from a year ago: Slack lists it first, and it is read
  reacted.unshift({ type: 'message', channel: 'C1', message: { ...msg(2), ts: String(base - 365 * 86400), text: 'a year old idea' } });
  const r = await sync(app, src);
  assert.equal(r.ideas.created, 1);
  assert.ok(app.ideas.list().some((i) => i.text === 'a year old idea'));
  // pages: 100 a page, 5 pages at most
  const many = Array.from({ length: 650 }, (_, i) => ({ type: 'message', channel: 'C1', message: msg(1000 + i, { reactions: [{ name: 'tada', users: ['U1'] }] }) }));
  reacted.splice(0, reacted.length, ...many);
  w.state.pages = 0;
  await sync(app, src);
  assert.equal(w.state.pages, 5, 'at most 500 reactions are read per run');
});

test('a message in a thread brings its parent for context', async (t) => {
  const reply = msg(6, { thread_ts: String(base + 5), text: 'yes, and cache it' });
  const { app, w } = await boot(t, { reacted: () => [{ type: 'message', channel: 'C1', message: reply }] });
  w.on(/^\/api\/conversations.replies$/, () => [200, { ok: true, messages: [{ ts: String(base + 5), thread_ts: String(base + 5), user: 'U2', text: 'How could sync be faster?' }] }]);
  await sync(app, slackSource(app));
  const [idea] = app.ideas.list();
  assert.equal(idea.text, 'yes, and cache it');
  assert.equal(idea.sourceContext, 'Ana Silva: How could sync be faster?');
});

test('removing the reaction keeps the idea and marks its source "reaction removed"; reacting again clears it', async (t) => {
  let reacted = [{ type: 'message', channel: 'C1', message: msg(1) }];
  const { app } = await boot(t, { reacted: () => reacted });
  const src = slackSource(app);
  await sync(app, src);
  const [idea] = app.ideas.list();
  app.ideas.update(idea.id, { text: 'My edited version' });
  reacted = [{ type: 'message', channel: 'C1', message: msg(1, { reactions: [] }) }];
  const r = await sync(app, src);
  assert.equal(r.ideas.removed, 1);
  const kept = app.ideas.get(idea.id);
  assert.equal(kept.text, 'My edited version', 'the idea, and the person\'s edit, stay');
  assert.equal(kept.status, 'open');
  assert.equal(kept.sourceState, 'reaction-removed');
  reacted = [{ type: 'message', channel: 'C1', message: msg(1) }];
  await sync(app, src);
  assert.equal(app.ideas.get(idea.id).sourceState, '');
  assert.equal(app.ideas.list().length, 1);
});

test('a failing Slack (a missing scope) never breaks the channel sync', async (t) => {
  const { app, w } = await boot(t, { reacted: () => [{ type: 'message', channel: 'C1', message: msg(1) }] });
  w.on(/^\/api\/reactions.list$/, () => [200, { ok: false, error: 'missing_scope', needed: 'reactions:read' }]);
  const r = await sync(app, slackSource(app));
  assert.match(r.ideas.error, /reactions:read/);
  assert.equal(app.ideas.list().length, 0);
});

test('ideas from Slack are not items: nothing is added to what search and Ask read', async (t) => {
  const { app } = await boot(t, { reacted: () => [{ type: 'message', channel: 'C1', message: msg(1, { text: 'zebra crossing idea' }) }] });
  const src = slackSource(app);
  await sync(app, src);
  assert.equal(app.ideas.list().length, 1);
  assert.equal(app.items.db.prepare("SELECT COUNT(*) AS n FROM items WHERE text LIKE '%zebra%' OR title LIKE '%zebra%'").get().n, 0);
});
