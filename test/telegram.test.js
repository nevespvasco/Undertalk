'use strict';
// Telegram as a source: the chats the person ticked, read from Telegram Desktop's export, one item per chat per day, with each chat's own
// settings (how far back, text or only who/when, kept on this computer). The reader that signs in to an account feeds the very same core
// (syncChats), tested in test/telegram-account.test.js. Everything here is on files made in the test: nothing touches Telegram.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createApp } = require('../src/server/app');
const { can } = require('../src/access/grants');
const { tmpDir, ROOT } = require('./helpers');
const telegram = require('../src/connectors/telegram');

const fakePlatform = () => ({ id: 'fake', session: 'test', capture: { mic: 'renderer', system: 'renderer' }, async capabilities() { return {}; }, async listMics() { return []; }, createMicSource() { return null; }, async createSystemSource() { return null; }, async micActivity() { return { supported: false, active: false, apps: [] }; }, async paste() { return { ok: false }; }, clipboard: null });
const T0 = Date.parse('2026-11-26T12:00:00Z');
const HOUR = 3_600_000, DAY = 24 * HOUR;
const REMOTE = { baseUrl: 'https://api.example.com' };

// a message `ago` ms before T0, in the export's own layout
const m = (id, ago, from, fromId, text) => ({ id, type: 'message', date: new Date(T0 - ago).toISOString().slice(0, 19), date_unixtime: String(Math.round((T0 - ago) / 1000)), from, from_id: fromId, text, text_entities: [] });
const chat = (name, type, id, messages) => ({ name, type, id, messages });
const baseChats = () => [
  chat('Ana Silva', 'personal_chat', 456, [m(1, 5 * HOUR, 'Ana Silva', 'user456', 'secret salary figures'), m(2, 4 * HOUR, 'Vasco', 'user777', 'noted')]),
  chat('Atlas team', 'private_group', 1001, [m(1, 3 * HOUR, 'Bob', 'user888', 'standup now?'), m(2, 2 * HOUR, 'Rui', 'user999', 'yes')]),
  chat('Friends', 'private_supergroup', 2002, [m(1, 2 * HOUR, 'Rui', 'user999', 'beer?')]),
  chat('News Daily', 'public_channel', 3003, [m(1, HOUR, 'News Daily', 'channel3003', 'headline')]),
];
function writeExport(dir, chats) {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'result.json'), JSON.stringify({ personal_information: { user_id: 777, first_name: 'Vasco' }, chats: { list: chats } }));
  return dir;
}
async function boot(t) {
  const dataDir = tmpDir('wb-tg-');
  const app = createApp({ dataDir, platform: fakePlatform(), version: 'test', connectorOptions: { sleep: async () => {} } });
  t.after(() => { app.close(); fs.rmSync(dataDir, { recursive: true, force: true }); });
  await app.ready; await app.runner.stop();
  const dir = writeExport(path.join(dataDir, 'tg-export'), baseChats());
  return { app, dir, dataDir };
}
const run = (app, src, now = T0) => app.sources.services.telegram.sync({ ...app.sources.ctx, source: app.items.source(src.id), items: app.items, now: () => now });
const itemsOf = (app, src) => app.db.prepare('SELECT * FROM items WHERE source_id = ? AND deleted_at IS NULL ORDER BY external_id').all(src.id).map((r) => ({ ...r, meta: JSON.parse(r.meta) }));
const ids = (app, src) => itemsOf(app, src).map((i) => i.external_id.split(':')[0]);
const add = (app, dir, config = {}, grant = {}) => app.sources.addRemote({ kind: 'telegram', name: 'Telegram export', config: { mode: 'export', path: dir, chats: { u456: { on: true } }, ...config }, grant });

test('a new Telegram source starts narrow: who and when only, private, kept on this computer, not on MCP', async (t) => {
  const { app, dir } = await boot(t);
  const src = app.items.source(add(app, dir).id);
  assert.equal(src.kind, 'telegram');
  assert.equal(src.readLevel, 'metadata');
  assert.equal(src.sensitivity, 'private');
  assert.equal(src.aiReach, 'local');
  assert.equal(src.mcp, false);
  assert.equal(can(src, 'ai.remote', { llmConfig: REMOTE }), false);
  assert.equal(can(src, 'mcp'), false);
});

test('only the ticked chats are read, and at the narrowest level no message text is stored', async (t) => {
  const { app, dir } = await boot(t);
  const src = add(app, dir);
  const r = await run(app, src);
  assert.equal(r.created, 1);
  assert.deepEqual(ids(app, src), ['u456'], 'the group, the supergroup and the channel were not ticked');
  const [item] = itemsOf(app, src);
  assert.equal(item.text, '');
  assert.ok(!JSON.stringify(item).includes('salary'));
  assert.equal(item.kind, 'message');
  assert.match(item.title, /Ana Silva · 2026-11-26 · 2 messages from Ana Silva, Vasco/);
  assert.equal(item.external_id, 'u456:2026-11-26');
});

test('every chat that was seen is remembered with its name and type, so it can be ticked later', async (t) => {
  const { app, dir } = await boot(t);
  const src = add(app, dir);
  await run(app, src);
  const chats = app.items.source(src.id).config.chats;
  assert.deepEqual(Object.keys(chats).sort(), ['c2002', 'c3003', 'g1001', 'u456']);
  assert.deepEqual([chats.g1001.name, chats.g1001.type, chats.g1001.on], ['Atlas team', 'group', false]);
  assert.deepEqual([chats.c3003.type, chats.u456.type, chats.u456.on], ['channel', 'dm', true]);
  assert.equal(chats.u456.lastAt, T0 - 4 * HOUR);
});

test('at "a part" the text is kept, one chat can still keep only who and when, and widening later needs no new export', async (t) => {
  const { app, dir } = await boot(t);
  const src = add(app, dir, { chats: { u456: { on: true }, g1001: { on: true, text: 'metadata' } } });
  await run(app, src);
  let rows = itemsOf(app, src);
  assert.deepEqual(rows.map((r) => [r.external_id.split(':')[0], r.text === '']), [['g1001', true], ['u456', true]], 'at the narrowest level both are titles only');
  app.items.setGrant(src.id, { readLevel: 'part' });
  await run(app, src);
  rows = itemsOf(app, src);
  assert.match(rows.find((r) => r.external_id.startsWith('u456')).text, /\[\d\d:\d\d\] Ana Silva: secret salary figures/);
  const group = rows.find((r) => r.external_id.startsWith('g1001'));
  assert.equal(group.text, '', 'this chat was set to who and when only, whatever the source allows');
  assert.equal(group.meta.metadataOnly, true);
  app.items.setGrant(src.id, { readLevel: 'metadata' });
  assert.equal(itemsOf(app, src).every((r) => r.text === ''), true, 'narrowing the source drops the text at once');
});

test('unticking a chat forgets what was kept of it; ticking another brings it in', async (t) => {
  const { app, dir } = await boot(t);
  const src = add(app, dir, { chats: { u456: { on: true }, g1001: { on: true } } });
  await run(app, src);
  assert.deepEqual(ids(app, src), ['g1001', 'u456']);
  app.items.updateSource(src.id, { config: { chats: { ...app.items.source(src.id).config.chats, g1001: { ...app.items.source(src.id).config.chats.g1001, on: false }, c3003: { on: true } } } });
  const r = await run(app, src);
  assert.deepEqual(ids(app, src), ['c3003', 'u456']);
  assert.equal(r.removed, 1);
});

test('a chat set to "this computer only" stays local while its neighbour follows the source', async (t) => {
  const { app, dir } = await boot(t);
  const src = add(app, dir, { chats: { u456: { on: true, ai: 'local' }, g1001: { on: true } } }, { readLevel: 'all', aiReach: 'any' });
  await run(app, src);
  const source = app.items.source(src.id);
  const [group, dm] = itemsOf(app, src);
  assert.equal(dm.ai_reach, 'local');
  assert.equal(group.ai_reach, null);
  assert.equal(can(source, 'ai.remote', { item: dm, llmConfig: REMOTE }), false, 'the DM never goes to a remote AI');
  assert.equal(can(source, 'ai.remote', { item: group, llmConfig: REMOTE }), true, 'the group follows the source');
  assert.equal(can(source, 'mcp', { item: dm }), false);
  // back to "as the source"
  app.items.updateSource(src.id, { config: { chats: { ...source.config.chats, u456: { ...source.config.chats.u456, ai: 'source' } } } });
  await run(app, src);
  assert.equal(itemsOf(app, src).find((r) => r.external_id.startsWith('u456')).ai_reach, null);
});

test('how far back is read: 30 days by default, narrower or "all" per chat', async (t) => {
  const { app, dir } = await boot(t);
  writeExport(dir, [
    chat('Ana Silva', 'personal_chat', 456, [m(1, 40 * DAY, 'Ana', 'user456', 'old'), m(2, 20 * DAY, 'Ana', 'user456', 'recent'), m(3, 2 * DAY, 'Ana', 'user456', 'new')]),
    chat('Atlas team', 'private_group', 1001, [m(1, 40 * DAY, 'Bob', 'user888', 'old'), m(2, 20 * DAY, 'Bob', 'user888', 'recent'), m(3, 2 * DAY, 'Bob', 'user888', 'new')]),
    chat('Friends', 'private_supergroup', 2002, [m(1, 400 * DAY, 'Rui', 'user999', 'ancient'), m(2, 2 * DAY, 'Rui', 'user999', 'new')]),
  ]);
  const src = add(app, dir, { chats: { u456: { on: true }, g1001: { on: true, history: '7d' }, c2002: { on: true, history: 'all' } } }, { readLevel: 'part' });
  await run(app, src);
  const days = (key) => itemsOf(app, src).filter((r) => r.external_id.startsWith(key)).length;
  assert.deepEqual([days('u456'), days('g1001'), days('c2002')], [2, 1, 2]);
});

test('the "never read" list is kept: a chat by name, a person, a word', async (t) => {
  const { app, dir } = await boot(t);
  const src = add(app, dir, { chats: { u456: { on: true }, g1001: { on: true }, c2002: { on: true }, c3003: { on: true } } }, { readLevel: 'part', filter: { never: { labels: ['News Daily'], senders: ['Rui'], keywords: ['salary'] } } });
  await run(app, src);
  const rows = itemsOf(app, src);
  assert.ok(!rows.some((r) => r.external_id.startsWith('c3003')), 'a chat on the list is never read');
  assert.ok(!rows.some((r) => r.external_id.startsWith('c2002')), 'Rui is the only one who wrote there');
  assert.ok(!JSON.stringify(rows).includes('salary'), 'a message with a listed word is left out');
  const atlas = rows.find((r) => r.external_id.startsWith('g1001'));
  assert.match(atlas.text, /Bob: standup now\?/);
  assert.ok(!/Rui/.test(atlas.text), 'and so are the messages of a listed person');
  // a chat put on the list after it was read is forgotten
  app.items.setGrant(src.id, { filter: { never: { labels: ['News Daily', 'Atlas team'] } } });
  await run(app, src);
  assert.ok(!itemsOf(app, src).some((r) => r.external_id.startsWith('g1001')));
});

test('new chats join on their own only for the types that were asked for', async (t) => {
  const { app, dir } = await boot(t);
  const src = add(app, dir, { autoInclude: { group: true } });
  await run(app, src);
  assert.deepEqual(ids(app, src), ['c2002', 'g1001', 'u456'], 'the groups came in, the channel did not');
  assert.equal(app.items.source(src.id).config.chats.c3003.on, false);
  assert.equal(app.items.source(src.id).config.chats.g1001.on, true);
  // a chat the person unticked is not brought back by the rule
  app.items.updateSource(src.id, { config: { chats: { ...app.items.source(src.id).config.chats, g1001: { ...app.items.source(src.id).config.chats.g1001, on: false } } } });
  await run(app, src);
  assert.ok(!ids(app, src).includes('g1001'));
});

test('an export that has not changed is not read again; a newer one updates the days in place', async (t) => {
  const { app, dir } = await boot(t);
  const src = add(app, dir, {}, { readLevel: 'part' });
  assert.equal((await run(app, src)).created, 1);
  assert.equal(app.items.source(src.id).config.imported, undefined, 'it stays a source of its own: the Sources page hides what is marked as an imports source');
  const again = await run(app, src);
  assert.equal(again.skipped, 'the export has not changed');
  const chats = baseChats();
  chats[0].messages.push(m(3, 3 * HOUR, 'Ana Silva', 'user456', 'one more thing'));
  writeExport(dir, chats);
  fs.utimesSync(path.join(dir, 'result.json'), new Date(T0 + 60_000), new Date(T0 + 60_000));
  const r = await run(app, src);
  assert.deepEqual([r.created, r.updated], [0, 1]);
  assert.equal(itemsOf(app, src).length, 1, 'the same day, not a duplicate');
  assert.match(itemsOf(app, src)[0].text, /one more thing/);
});

test('nothing is read when the grant says so, and a missing export is a plain error', async (t) => {
  const { app, dir } = await boot(t);
  const src = add(app, dir);
  app.items.setGrant(src.id, { readLevel: 'none' });
  assert.equal((await run(app, src)).skipped, 'nothing may be read');
  app.items.setGrant(src.id, { readLevel: 'metadata' });
  fs.rmSync(dir, { recursive: true });
  await assert.rejects(run(app, src), /no such (file|folder)/i);
});

test('validate keeps only what makes sense: the mode, known chat keys, known settings', () => {
  const v = telegram.validate({ mode: 'export', path: '/x', chats: { u1: { on: 1, history: '90d', text: 'metadata', ai: 'local', media: { voice: true } }, 'bad key': { on: true }, g2: { history: 'forever', text: 'x', ai: 'any' } }, autoInclude: { dm: true, other: true }, defaults: { history: '1y' } });
  assert.equal(v.mode, 'export');
  assert.deepEqual(Object.keys(v.chats), ['u1', 'g2']);
  assert.deepEqual(v.chats.u1, { on: true, name: '', type: 'dm', lastAt: 0, history: '90d', text: 'metadata', ai: 'local', media: { voice: true, files: false } });
  assert.deepEqual([v.chats.g2.history, v.chats.g2.text, v.chats.g2.ai, v.chats.g2.on], [null, 'source', 'source', false], 'unknown values fall back to "as the source" and off');
  assert.deepEqual(v.autoInclude, { dm: true, group: false, channel: false });
  assert.equal(v.defaults.history, '1y');
  assert.throws(() => telegram.validate({ mode: 'export' }), /export/i, 'an export source needs the export');
  assert.throws(() => telegram.validate({ mode: 'nope' }), /mode/);
});

test('the HTTP side: scan an export to list its chats, then add it as a source with the chosen settings', async (t) => {
  const { app, dir } = await boot(t);
  const { createServer } = require('../src/server/http');
  const srv = createServer(app, { uiDir: path.join(ROOT, 'ui') });
  const { port, token } = await srv.listen(0);
  t.after(() => srv.close());
  const call = async (method, p, body) => { const r = await fetch(`http://127.0.0.1:${port}${p}`, { method, headers: { Cookie: `wb_token=${token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined }); return { status: r.status, body: await r.json().catch(() => null) }; };
  assert.equal((await call('POST', '/api/telegram/export/scan', { path: path.join(dir, 'nope') })).status, 400);
  const scan = await call('POST', '/api/telegram/export/scan', { path: dir });
  assert.equal(scan.status, 200);
  assert.deepEqual(scan.body.chats.map((c) => [c.key, c.type, c.messages]), [['u456', 'dm', 2], ['g1001', 'group', 2], ['c2002', 'group', 1], ['c3003', 'channel', 1]]);
  assert.ok(!JSON.stringify(scan.body).includes('salary'), 'listing the chats shows no message text');
  const added = await call('POST', '/api/sources/telegram-export', { path: dir, chats: { u456: { on: true, ai: 'local' }, g1001: { on: true, text: 'metadata' } }, autoInclude: { channel: true } });
  assert.equal(added.status, 200);
  assert.equal(added.body.kind, 'telegram');
  assert.equal(added.body.readLevel, 'metadata');
  assert.equal(added.body.config.chats.u456.ai, 'local');
  assert.equal(added.body.config.mode, 'export');
  assert.equal((await call('POST', '/api/sources/telegram-export', { path: dir })).status, 200, 'an export may be added again: a second source is the person\'s choice');
  const list = (await call('GET', '/api/sources')).body;
  assert.ok(JSON.stringify(list).includes('Telegram'));
});
