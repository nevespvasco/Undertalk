'use strict';
// Slack: what is addressed to me (DMs the person ticked, @mentions in channels already read) and the asks nobody answered.
// Against a SIMULATED Slack that follows the documented API: it proves the logic, not that the real Slack answers the same.
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const { createApp } = require('../src/server/app');
const { can } = require('../src/access/grants');
const { tmpDir } = require('./helpers');

const fakePlatform = () => ({ id: 'fake', session: 'test', capture: { mic: 'renderer', system: 'renderer' }, async capabilities() { return {}; }, async listMics() { return []; }, createMicSource() { return null; }, async createSystemSource() { return null; }, async micActivity() { return { supported: false, active: false, apps: [] }; }, async paste() { return { ok: false }; }, clipboard: null });
const T0 = Date.parse('2026-11-26T12:00:00Z');
const ts = (iso) => String(Date.parse(iso) / 1000);
const hoursAgo = (h) => String((T0 - h * 3_600_000) / 1000);

// w.msgs: conversation id -> raw messages (newest first, like Slack); w.threads: `${channel}:${ts}` -> replies
async function world() {
  const w = { routes: [], log: [], auth: [], msgs: {}, threads: {}, convs: [], channels: [{ id: 'C1', name: 'atlas', is_member: true }], members: [{ id: 'UME', real_name: 'Me' }, { id: 'UANA', real_name: 'Ana Silva' }, { id: 'UBOB', real_name: 'Bob' }] };
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    w.log.push(`${url.pathname}${url.searchParams.get('channel') ? `?${url.searchParams.get('channel')}` : ''}`);
    w.auth.push(req.headers.authorization);
    const send = (body) => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ ok: true, ...body })); };
    const ch = url.searchParams.get('channel');
    switch (url.pathname) {
      case '/api/auth.test': return send({ team: 'Acme', team_id: 'T1', user: 'me', user_id: 'UME' });
      case '/api/users.list': return send({ members: w.members });
      case '/api/conversations.list': return send({ channels: url.searchParams.get('types').includes('im') ? w.convs : w.channels });
      case '/api/conversations.history': return send({ messages: w.msgs[ch] || [] });
      case '/api/conversations.replies': return send({ messages: w.threads[`${ch}:${url.searchParams.get('ts')}`] || [] });
      default: res.writeHead(404); return res.end('{}');
    }
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  w.url = `http://127.0.0.1:${server.address().port}`;
  w.close = () => new Promise((r) => { server.closeAllConnections?.(); server.close(r); });
  w.convs = [{ id: 'D1', is_im: true, user: 'UANA' }, { id: 'D2', is_im: true, user: 'UBOB' }, { id: 'G1', is_mpim: true, name: 'mpdm-ana--bob' }];
  return w;
}
async function boot(t, w) {
  const dataDir = tmpDir('wb-slackme-');
  const app = createApp({ dataDir, platform: fakePlatform(), version: 'test', connectorOptions: { bases: { slack: `${w.url}/api` }, sleep: async () => {} } });
  t.after(() => { app.close(); fs.rmSync(dataDir, { recursive: true, force: true }); w.close(); });
  await app.ready; await app.runner.stop();
  return app;
}
const run = (app, src) => app.sources.services['slack-me'].sync({ ...app.sources.ctx, source: app.items.source(src.id), items: app.items, now: () => T0 });
const itemsOf = (app, src) => app.db.prepare('SELECT * FROM items WHERE source_id = ? AND deleted_at IS NULL ORDER BY external_id').all(src.id).map((r) => ({ ...r, meta: JSON.parse(r.meta) }));
const add = (app, config = {}, grant = {}) => app.sources.addRemote({ kind: 'slack-me', name: 'Slack, for me', config: { conversations: ['D1'], mentions: false, ...config }, grant });
const MID = { settings: { slack: { token: 'xoxb-bot', userToken: 'xoxp-me' } } };

test('it needs a user token: the app (bot) token is never used for direct messages', async (t) => {
  const w = await world(); const app = await boot(t, w);
  assert.throws(() => add(app), /Connect slack-me first/, 'no token at all');
  app.settings.update({ slack: { token: 'xoxb-bot', userToken: '' } });
  assert.throws(() => add(app), /Connect slack-me first/, 'a bot token is not enough');
  app.settings.update({ slack: { token: 'xoxp-this-is-the-app-token', userToken: '' } });
  assert.throws(() => add(app), /Connect slack-me first/, 'the app token is not borrowed even when it looks like a user token');
  assert.equal(w.log.length, 0, 'nothing was asked of Slack');
});

test('a new source starts narrow: titles only, private, kept on this computer, not on MCP', async (t) => {
  const w = await world(); const app = await boot(t, w);
  app.settings.update(MID.settings);
  const src = app.items.source(add(app).id);
  assert.equal(src.readLevel, 'metadata');
  assert.equal(src.sensitivity, 'private');
  assert.equal(src.aiReach, 'local');
  assert.equal(src.mcp, false);
  assert.equal(can(src, 'ai.remote', { llmConfig: { baseUrl: 'https://api.example.com' } }), false);
  assert.equal(can(src, 'mcp'), false);
});

test('only the conversations that were ticked are read, with the user token, and at metadata no text is stored', async (t) => {
  const w = await world(); const app = await boot(t, w);
  app.settings.update(MID.settings);
  w.msgs.D1 = [{ ts: hoursAgo(5), user: 'UANA', text: 'secret salary figures' }];
  w.msgs.D2 = [{ ts: hoursAgo(5), user: 'UBOB', text: 'not ticked' }];
  const src = add(app);
  const r = await run(app, src);
  assert.equal(r.created, 1);
  assert.ok(w.log.includes('/api/conversations.history?D1'));
  assert.ok(!w.log.some((l) => l.endsWith('?D2') || l.endsWith('?G1')), 'an unticked DM is never asked for');
  assert.ok(w.auth.every((a) => a === 'Bearer xoxp-me'), 'only the user token went out');
  const [item] = itemsOf(app, src);
  assert.equal(item.text, '');
  assert.ok(!JSON.stringify(item).includes('salary'));
  assert.match(item.title, /DM with Ana Silva/);
});

test('at "a part" the text is kept; narrowing back to metadata drops it; revoking purges everything', async (t) => {
  const w = await world(); const app = await boot(t, w);
  app.settings.update(MID.settings);
  w.msgs.D1 = [{ ts: hoursAgo(5), user: 'UANA', text: 'can you review?' }];
  const src = add(app, {}, { readLevel: 'part' });
  await run(app, src);
  assert.match(itemsOf(app, src)[0].text, /can you review\?/);
  app.items.setGrant(src.id, { readLevel: 'metadata' });
  assert.equal(itemsOf(app, src)[0].text, '');
  app.items.setGrant(src.id, { readLevel: 'part' });
  await run(app, src);
  assert.equal(itemsOf(app, src).length, 1);
  const g = app.items.setGrant(src.id, { readLevel: 'none' });
  assert.equal(itemsOf(app, src).length, 0, 'revoking the grant forgets them');
  assert.ok(g.purged >= 1);
  assert.equal((await run(app, src)).skipped, 'nothing may be read');
});

test('an ask with no reply: flagged after the window, not before, and cleared by my reply', async (t) => {
  const w = await world(); const app = await boot(t, w);
  app.settings.update(MID.settings);
  const src = add(app, { windowHours: 24 });
  w.msgs.D1 = [{ ts: hoursAgo(2), user: 'UANA', text: 'ping, a minute?' }];
  await run(app, src);
  assert.equal(itemsOf(app, src)[0].meta.awaitingReply, false, 'two hours is inside the window');

  w.msgs.D1 = [{ ts: hoursAgo(30), user: 'UANA', text: 'can you review the doc?' }];
  await run(app, src);
  let [item] = itemsOf(app, src);
  assert.equal(item.meta.awaitingReply, true);
  assert.equal(item.meta.awaiting.length, 1);
  assert.equal(item.meta.awaiting[0].who, 'Ana Silva');

  w.msgs.D1 = [{ ts: hoursAgo(10), user: 'UME', text: 'on it' }, { ts: hoursAgo(30), user: 'UANA', text: 'can you review the doc?' }];
  await run(app, src);
  [item] = itemsOf(app, src);
  assert.equal(item.meta.awaitingReply, false, 'I replied after it');
  assert.deepEqual(item.meta.awaiting, []);
});

test('the flag works at metadata too (no text is needed to know nobody answered)', async (t) => {
  const w = await world(); const app = await boot(t, w);
  app.settings.update(MID.settings);
  const src = add(app, { windowHours: 12 });
  w.msgs.D1 = [{ ts: hoursAgo(20), user: 'UANA', text: 'private words' }];
  await run(app, src);
  const [item] = itemsOf(app, src);
  assert.equal(item.text, '');
  assert.equal(item.meta.awaitingReply, true);
});

test('mentions of me are found only in channels a Slack source already reads, and thread replies by me answer them', async (t) => {
  const w = await world(); const app = await boot(t, w);
  app.settings.update(MID.settings);
  w.channels = [{ id: 'C1', name: 'atlas', is_member: true }, { id: 'C2', name: 'random', is_member: true }];
  const a = hoursAgo(30), b = hoursAgo(29), c = hoursAgo(28);
  w.msgs.C1 = [
    { ts: c, user: 'UBOB', text: 'unrelated chatter' },
    { ts: b, user: 'UBOB', text: 'hey <@UME> thoughts?', reply_count: 1, thread_ts: b },
    { ts: a, user: 'UANA', text: '<@UME> please look at the plan' },
  ];
  w.threads[`C1:${b}`] = [{ ts: b, user: 'UBOB', text: 'hey <@UME> thoughts?', thread_ts: b }, { ts: hoursAgo(27), user: 'UME', text: 'looks fine', thread_ts: b }];
  w.msgs.C2 = [{ ts: a, user: 'UANA', text: '<@UME> in a channel nobody reads' }];
  app.sources.addRemote({ kind: 'slack', name: 'Slack', config: { channels: 'atlas' } });
  const src = add(app, { conversations: [], mentions: true, windowHours: 24 }, { readLevel: 'part' });
  await run(app, src);
  assert.ok(!w.log.some((l) => l.endsWith('?C2')), 'a channel that is not read is not looked at');
  const items = itemsOf(app, src);
  assert.equal(items.length, 1);
  assert.match(items[0].external_id, /^C1:.*:mentions$/);
  assert.match(items[0].text, /please look at the plan/);
  assert.match(items[0].text, /thoughts\?/);
  assert.ok(!items[0].text.includes('unrelated chatter'), 'only what mentions me');
  assert.deepEqual(items[0].meta.awaiting.map((x) => x.who), ['Ana Silva'], 'the thread I answered is not an open ask');
});

test('the never-read list is applied before anything is stored (a person, a word, a whole conversation)', async (t) => {
  const w = await world(); const app = await boot(t, w);
  app.settings.update(MID.settings);
  w.msgs.D1 = [{ ts: hoursAgo(9), user: 'UANA', text: 'fine to keep' }, { ts: hoursAgo(8), user: 'UANA', text: 'my password is hunter2' }, { ts: hoursAgo(7), user: 'UBOB', text: 'from the person on the list' }];
  w.msgs.D2 = [{ ts: hoursAgo(9), user: 'UBOB', text: 'x' }];
  const src = add(app, { conversations: ['D1', 'D2'] }, { readLevel: 'part', filter: { never: { keywords: ['password'], senders: ['Bob'] } } });
  await run(app, src);
  const all = itemsOf(app, src);
  assert.equal(all.length, 1, 'the DM with the person on the list was not even read');
  assert.ok(!w.log.includes('/api/conversations.history?D2'));
  assert.match(all[0].text, /fine to keep/);
  assert.ok(!/hunter2|person on the list/.test(all[0].text));
});

test('unticking a conversation forgets what was kept of it, for good', async (t) => {
  const w = await world(); const app = await boot(t, w);
  app.settings.update(MID.settings);
  w.msgs.D1 = [{ ts: hoursAgo(5), user: 'UANA', text: 'kept words' }];
  w.msgs.D2 = [{ ts: hoursAgo(5), user: 'UBOB', text: 'other words' }];
  const src = add(app, { conversations: ['D1', 'D2'] }, { readLevel: 'part' });
  await run(app, src);
  assert.equal(itemsOf(app, src).length, 2);
  app.items.updateSource(src.id, { config: { conversations: ['D1'] } });
  const r = await run(app, src);
  assert.equal(r.removed, 1);
  assert.equal(app.db.prepare('SELECT COUNT(*) n FROM items WHERE source_id = ?').get(src.id).n, 1, 'purged, not just tombstoned');
});

test('an ask older than the lookback is no longer flagged as pending', async (t) => {
  const w = await world(); const app = await boot(t, w);
  app.settings.update(MID.settings);
  const src = add(app, { windowHours: 24 });
  w.msgs.D1 = [{ ts: hoursAgo(30), user: 'UANA', text: 'old ask' }];
  await run(app, src);
  assert.equal(itemsOf(app, src)[0].meta.awaitingReply, true);
  const later = T0 + 20 * 86_400_000;
  w.msgs.D1 = [];
  await app.sources.services['slack-me'].sync({ ...app.sources.ctx, source: app.items.source(src.id), items: app.items, now: () => later });
  assert.equal(itemsOf(app, src)[0].meta.awaitingReply, false);
});
