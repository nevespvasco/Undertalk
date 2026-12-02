'use strict';
// Telegram Desktop's JSON export (Settings → Advanced → Export Telegram data), read into the same chat shape the account reader will use.
// The fixtures follow the documented export layout; they prove the parsing, not that every Telegram Desktop version writes exactly this.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { zip } = require('../src/core/zip-writer');
const { tmpDir } = require('./helpers');
const { parseExport, readExport, MAX_MESSAGES } = require('../src/connectors/telegram-export');
const { chatKey, typeOf } = require('../src/telegram/chats');

const unix = (iso) => String(Date.parse(iso) / 1000);
const msg = (id, iso, from, fromId, text, extra = {}) => ({ id, type: 'message', date: iso.replace('Z', ''), date_unixtime: unix(iso), from, from_id: fromId, text, text_entities: [], ...extra });

const FULL = {
  about: 'Here is the data you requested',
  personal_information: { user_id: 777, first_name: 'Vasco', last_name: 'Neves' },
  chats: {
    about: 'chats',
    list: [
      { name: 'Ana Silva', type: 'personal_chat', id: 456, messages: [
        msg(1, '2026-11-01T10:00:00Z', 'Ana Silva', 'user456', 'hello there'),
        msg(2, '2026-11-01T10:05:00Z', 'Vasco Neves', 'user777', ['see ', { type: 'link', text: 'https://example.com' }, ' and ', { type: 'bold', text: 'this' }]),
        { id: 3, type: 'service', date: '2026-11-01T10:06:00', date_unixtime: unix('2026-11-01T10:06:00Z'), actor: 'Ana Silva', actor_id: 'user456', action: 'phone_call' },
        msg(4, '2026-11-01T10:07:00Z', 'Ana Silva', 'user456', '', { media_type: 'voice_message', file: '(File not included)', duration_seconds: 12 }),
        msg(5, '2026-11-01T10:08:00Z', 'Ana Silva', 'user456', 'look', { photo: '(File not included)' }),
        msg(6, '2026-11-01T10:09:00Z', 'Ana Silva', 'user456', '', { media_type: 'sticker', sticker_emoji: '😀', file: '(File not included)' }),
        msg(7, '2026-11-01T10:10:00Z', 'Ana Silva', 'user456', 'the report', { file: '(File not included)', file_name: 'report.pdf' }),
        msg(8, '2026-11-01T10:11:00Z', 'Ana Silva', 'user456', 'fyi', { forwarded_from: 'News Daily' }),
      ] },
      { name: 'Atlas team', type: 'private_group', id: 1001, messages: [msg(1, '2026-11-02T09:00:00Z', 'Bob', 'user888', 'standup now?')] },
      { name: 'Friends', type: 'private_supergroup', id: 2002, messages: [msg(1, '2026-11-02T20:00:00Z', 'Rui', 'user999', 'beer?')] },
      { name: 'News Daily', type: 'public_channel', id: 3003, messages: [msg(1, '2026-11-03T08:00:00Z', 'News Daily', 'channel3003', 'headline')] },
      { name: 'Empty', type: 'personal_chat', id: 111, messages: [] },
    ],
  },
};

test('the key of a chat is the same whatever sent it: users u, basic groups g, supergroups and channels c', () => {
  assert.equal(chatKey('personal_chat', 456), 'u456');
  assert.equal(chatKey('bot_chat', 5), 'u5');
  assert.equal(chatKey('private_group', 1001), 'g1001');
  assert.equal(chatKey('private_supergroup', 2002), 'c2002');
  assert.equal(chatKey('public_channel', 3003), 'c3003');
  assert.equal(chatKey('private_channel', '-1003003'), 'c3003', 'the -100… id the account API uses is the same channel');
  assert.deepEqual(['personal_chat', 'bot_chat', 'saved_messages'].map(typeOf), ['dm', 'dm', 'dm']);
  assert.deepEqual(['private_group', 'private_supergroup', 'public_supergroup'].map(typeOf), ['group', 'group', 'group']);
  assert.deepEqual(['private_channel', 'public_channel'].map(typeOf), ['channel', 'channel']);
});

test('a full export: every chat with its type and key, who wrote what, and the time in UTC', () => {
  const r = parseExport(FULL);
  assert.deepEqual(r.me, { id: '777', name: 'Vasco Neves' });
  assert.deepEqual(r.chats.map((c) => [c.key, c.type, c.name, c.messages.length]), [
    ['u456', 'dm', 'Ana Silva', 7], ['g1001', 'group', 'Atlas team', 1], ['c2002', 'group', 'Friends', 1], ['c3003', 'channel', 'News Daily', 1], ['u111', 'dm', 'Empty', 0],
  ]);
  const ana = r.chats[0].messages;
  assert.equal(ana[0].at, Date.parse('2026-11-01T10:00:00Z'), 'the unix time is used, not the local clock string');
  assert.deepEqual([ana[0].who, ana[0].uid, ana[0].ref], ['Ana Silva', 'telegram:456', '1']);
  assert.equal(r.chats[3].messages[0].uid, 'telegram:3003');
});

test('text as a list of pieces is flattened; media becomes a plain placeholder; service messages are left out', () => {
  const ana = parseExport(FULL).chats[0].messages;
  assert.equal(ana[1].text, 'see https://example.com and this');
  assert.deepEqual(ana.map((m) => m.ref), ['1', '2', '4', '5', '6', '7', '8'], 'the phone call (a service message) is not a message');
  assert.equal(ana[2].text, '[voice 0:12]');
  assert.equal(ana[3].text, 'look [photo]');
  assert.equal(ana[4].text, '[sticker 😀]');
  assert.equal(ana[5].text, 'the report [file report.pdf]');
  assert.equal(ana[6].text, 'fyi (forwarded from News Daily)');
});

test('a single-chat export (one chat exported on its own) reads the same way', () => {
  const one = { name: 'Atlas team', type: 'private_group', id: 1001, messages: FULL.chats.list[1].messages };
  const r = parseExport(one);
  assert.equal(r.me, null);
  assert.deepEqual(r.chats.map((c) => [c.key, c.messages.length]), [['g1001', 1]]);
});

test('something that is not an export is refused with a plain message', () => {
  assert.throws(() => parseExport({ hello: 'world' }), /does not look like a Telegram export/);
  assert.throws(() => parseExport(null), /does not look like a Telegram export/);
  assert.throws(() => parseExport({ chats: { list: 'nope' } }), /does not look like a Telegram export/);
});

test('an export that is too large is refused instead of filling the computer', () => {
  const big = { name: 'Big', type: 'personal_chat', id: 1, messages: Array.from({ length: MAX_MESSAGES + 1 }, (_, i) => msg(i + 1, '2026-11-01T10:00:00Z', 'A', 'user1', 'x')) };
  assert.throws(() => parseExport(big), (e) => e.status === 413 && /too large/.test(e.message));
});

test('readExport finds result.json in a folder, as a file, and inside a ZIP (also one level down)', () => {
  const dir = tmpDir('wb-tg-');
  const json = JSON.stringify(FULL);
  fs.writeFileSync(path.join(dir, 'result.json'), json);
  const a = readExport(dir), b = readExport(path.join(dir, 'result.json'));
  assert.equal(a.chats.length, 5);
  assert.equal(b.chats.length, 5);
  assert.match(a.stamp, /^\d+:\d+$/, 'a stamp of mtime and size, so an unchanged export is not read again');
  const zipFile = path.join(dir, 'export.zip');
  fs.writeFileSync(zipFile, zip([{ name: 'ChatExport_2026-11-04/result.json', data: json }, { name: 'ChatExport_2026-11-04/photos/a.jpg', data: 'x' }]));
  assert.equal(readExport(zipFile).chats.length, 5);
  assert.throws(() => readExport(path.join(dir, 'missing')), /no such (file|folder)/i);
  const empty = tmpDir('wb-tg-');
  assert.throws(() => readExport(empty), /result\.json/);
  const html = path.join(empty, 'export.zip');
  fs.writeFileSync(html, zip([{ name: 'messages.html', data: '<html></html>' }]));
  assert.throws(() => readExport(html), /JSON/, 'the HTML export is not read: ask for the JSON format');
});
