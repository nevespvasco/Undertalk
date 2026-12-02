'use strict';
// The morning digest (src/brain/digest.js): when it runs, what it says, and that it only ever PROPOSES writing outside the app.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { Digest, isDue, counts, markdown, slackText, notePath, upsertBlock, MARK_OPEN, MARK_CLOSE } = require('../src/brain/digest');
const { HANDLERS: SERVICES } = require('../src/brain/actions-services');
const { HANDLERS: CORE } = require('../src/brain/actions');
const { ObsidianVault } = require('../src/integrations/obsidian');
const HANDLERS = { ...CORE, ...SERVICES };
const { tmpDir, allowAll } = require('./helpers');

const at = (y, mo, d, h, mi = 0) => new Date(y, mo - 1, d, h, mi).getTime();
const MON = (h, m = 0) => at(2026, 11, 30, h, m);   // a Monday
const SAT = (h) => at(2026, 11, 28, h);
const cfg = (o = {}) => ({ enabled: true, time: '08:30', weekdaysOnly: true, obsidian: false, dailyNote: 'YYYY-MM-DD', slack: false, slackUser: '', lastDay: '', wrap: false, wrapTime: '17:30', lastWrapDay: '', ...o });

const DAY = {
  date: MON(0), empty: false, sections: [
    { id: 'meetings', lines: [{ text: '09:00–09:30 Secret merger', ref: { kind: 'event', id: 'e1' }, source: { kind: 'event', id: 'e1', uri: null } }] },
    { id: 'waiting', lines: [
      { text: 'Send the contract to Rui', ref: { kind: 'note', id: 'n1' }, source: { kind: 'meeting', id: 'n1', uri: '#/note/n1' } },
      { text: 'Private thing', ref: { kind: 'note', id: 'n2' }, source: { kind: 'meeting', id: 'n2', uri: '#/note/n2' } },
      { text: 'A reminder', ref: { kind: 'reminder', id: 'r1' }, source: { kind: 'reminder', id: 'r1', uri: '#/inbox' } },
    ] },
    { id: 'review', lines: [{ text: '2', count: 2, ref: { kind: 'count', id: 'suggestions' }, source: { kind: 'inbox', id: 's', uri: '#/inbox' } }] },
  ],
};

test('isDue: once a day, after the time, weekdays only, and again after a sleep', () => {
  assert.equal(isDue(cfg({ enabled: false }), MON(9)), false);
  assert.equal(isDue(cfg(), MON(8, 29)), false);
  assert.equal(isDue(cfg(), MON(8, 30)), true);
  assert.equal(isDue(cfg(), MON(14)), true, 'the laptop woke up after the time: it runs once then');
  assert.equal(isDue(cfg({ lastDay: '2026-11-30' }), MON(14)), false, 'already done today');
  assert.equal(isDue(cfg(), SAT(9)), false);
  assert.equal(isDue(cfg({ weekdaysOnly: false }), SAT(9)), true);
  assert.equal(isDue(cfg({ time: 'nonsense' }), MON(9)), false);
});

test('tick runs once even when it is looked at many times, and the day is marked before anything is built', async () => {
  let clock = MON(8, 31), built = 0, saved = {};
  const settings = { get: () => cfg(saved), update: (p) => { Object.assign(saved, p.digest); } };
  const bus = { events: [], publish(type, data) { this.events.push({ type, data }); } };
  const d = new Digest({ days: { build: async () => { built++; return DAY; } }, settings, bus, access: allowAll(), now: () => clock });
  await Promise.all([d.tick(), d.tick(), d.tick()]);
  clock = MON(9);
  await d.tick();
  assert.equal(built, 1);
  assert.equal(bus.events.filter((e) => e.type === 'digest.ready').length, 1);
  assert.equal(saved.lastDay, '2026-11-30');
});

test('the notification carries counts only, never a title or a line', async () => {
  const bus = { events: [], publish(type, data) { this.events.push({ type, data }); } };
  const d = new Digest({ days: { build: async () => DAY }, settings: { get: () => cfg(), update() {} }, bus, access: allowAll(), now: () => MON(9) });
  await d.run();
  const ev = bus.events.find((e) => e.type === 'digest.ready');
  assert.deepEqual(ev.data.counts, { meetings: 1, waiting: 3, owed: 0, review: 2 });
  assert.ok(!/Secret|contract|Private/.test(JSON.stringify(ev)));
  assert.deepEqual(counts({ sections: [] }), { meetings: 0, waiting: 0, owed: 0, review: 0 });
});

test('nothing outside the app is proposed unless its own switch is on; an empty day proposes and says nothing', async () => {
  const proposals = [];
  const actions = { propose: (kind, input, o) => { proposals.push({ kind, input, o }); return { id: `ac${proposals.length}` }; } };
  const mk = (c, day = DAY) => new Digest({ days: { build: async () => day }, settings: { get: () => cfg(c) }, actions, bus: null, access: { may: (op, k, id) => id === 'n1' }, now: () => MON(9) });
  await mk({}).run();
  assert.equal(proposals.length, 0);
  await mk({ obsidian: true, dailyNote: 'Daily/YYYY-MM-DD' }).run();
  assert.equal(proposals[0].kind, 'obsidian.daily');
  assert.equal(proposals[0].input.path, 'Daily/2026-11-30.md');
  assert.equal(proposals[0].o.origin, 'digest');
  proposals.length = 0;
  await mk({ slack: true }).run();
  assert.equal(proposals.length, 0, 'Slack with no member id set proposes nothing');
  await mk({ slack: true, slackUser: 'U012ABCDE' }).run();
  assert.equal(proposals[0].kind, 'slack.post');
  assert.equal(proposals[0].input.channel, 'U012ABCDE');
  proposals.length = 0;
  await mk({ obsidian: true, slack: true, slackUser: 'U012ABCDE' }, { empty: true, sections: [], date: MON(0) }).run();
  assert.equal(proposals.length, 0);
});

test('Slack text: counts, plus only lines of sources that may be shared', () => {
  const t = slackText(DAY, { mayShare: (k, id) => id === 'n1' });
  assert.match(t, /1 meeting, 3 waiting on you/);
  assert.match(t, /Send the contract to Rui/);
  assert.ok(!/Private thing|Secret merger|A reminder/.test(t));
  assert.ok(!/Send the contract/.test(slackText(DAY)), 'no grant, no line');
});

test('Markdown for the daily note keeps every line with a link back', () => {
  const md = markdown(DAY);
  assert.match(md, /Secret merger/);
  assert.match(md, /\[open\]\(undertalk:\/\/#\/note\/n1\)/);
});

test('upsertBlock: a missing note, an existing note, a second run', () => {
  assert.equal(upsertBlock(null, 'A'), `${MARK_OPEN}\nA\n${MARK_CLOSE}\n`);
  const note = '# Mon\n\nMy own words.\n';
  const once = upsertBlock(note, 'A');
  assert.ok(once.startsWith(note));
  assert.match(once, /<!-- undertalk:day -->\nA\n<!-- \/undertalk:day -->/);
  const wrapped = `before\n${once}\nafter text\n`;
  const twice = upsertBlock(wrapped, 'B');
  assert.ok(twice.includes('B') && !twice.includes('\nA\n'));
  assert.ok(twice.startsWith('before\n# Mon\n\nMy own words.\n') && twice.endsWith('\nafter text\n'), 'nothing outside the markers changes');
});

test('notePath fills the date and always ends in .md', () => {
  assert.equal(notePath('Daily/YYYY/MM/YYYY-MM-DD', MON(9)), 'Daily/2026/11/2026-11-30.md');
  assert.equal(notePath('', MON(9)), '2026-11-30.md');
});

test('obsidian.daily writes only the block: existing note kept, missing note and folder created, escapes refused', async (t) => {
  const vault = tmpDir('wb-digest-');
  t.after(() => fs.rmSync(vault, { recursive: true, force: true }));
  const deps = { integrations: { obsidian: () => new ObsidianVault({ vaultPath: vault, folder: '' }) } };
  const h = HANDLERS['obsidian.daily'];
  fs.writeFileSync(path.join(vault, 'a.md'), '# Mine\ntext\n');
  const b = h.build({ path: 'a.md', text: 'DIGEST' });
  assert.equal(b.outbound, undefined, 'it does not leave this computer');
  await h.run(b.args, deps);
  const after = fs.readFileSync(path.join(vault, 'a.md'), 'utf8');
  assert.ok(after.startsWith('# Mine\ntext\n') && after.includes('DIGEST'));
  const r = await h.run(h.build({ path: 'Daily/b.md', text: 'X' }).args, deps);
  assert.equal(r.created, true);
  assert.equal(fs.readFileSync(path.join(vault, 'Daily/b.md'), 'utf8'), `${MARK_OPEN}\nX\n${MARK_CLOSE}\n`);
  await assert.rejects(h.run({ path: '../out.md', text: 'X' }, deps), /inside the vault/);
  assert.throws(() => h.build({ path: 'note.txt', text: 'X' }), /Markdown/);
});

test('slack.post to your own member id goes to that id with the app token (simulated Slack)', async () => {
  const calls = [];
  const fetchImpl = async (url, o) => { calls.push({ url, body: JSON.parse(o.body), auth: o.headers.Authorization }); return { ok: true, status: 200, headers: new Map(), text: async () => JSON.stringify({ ok: true, channel: 'D1', ts: '1.2' }), json: async () => ({ ok: true, channel: 'D1', ts: '1.2' }) }; };
  const h = HANDLERS['slack.post'];
  const b = h.build({ channel: 'U012ABCDE', text: 'hi' });
  assert.match(b.title, /Slack U012ABCDE/);
  await h.run(b.args, { settings: { get: () => ({ token: 'xoxb-1' }) }, fetchImpl });
  assert.equal(calls[0].body.channel, 'U012ABCDE');
  assert.equal(calls[0].auth, 'Bearer xoxb-1');
});

test('the wrap-up notification: off by default, once a day after its own time, counts only', async () => {
  assert.equal(isDue(cfg(), MON(18), { evening: true }), false, 'off until switched on');
  assert.equal(isDue(cfg({ wrap: true, wrapTime: '17:30' }), MON(17, 29), { evening: true }), false);
  assert.equal(isDue(cfg({ wrap: true, wrapTime: '17:30' }), MON(19), { evening: true }), true);
  assert.equal(isDue(cfg({ wrap: true, wrapTime: '17:30', lastWrapDay: '2026-11-30' }), MON(19), { evening: true }), false);
  let saved = {};
  const bus = { events: [], publish(type, data) { this.events.push({ type, data }); } };
  const W = { empty: false, sections: [{ id: 'done', lines: [{ text: 'Secret thing' }] }, { id: 'open', lines: [{ text: 'x' }, { text: 'y' }] }] };
  const d = new Digest({ days: { wrapUp: async () => W }, settings: { get: () => cfg({ wrap: true, ...saved }), update: (p) => Object.assign(saved, p.digest) }, bus, access: allowAll(), now: () => MON(19) });
  await Promise.all([d.tickWrap(), d.tickWrap()]);
  await d.tickWrap();
  const ev = bus.events.filter((e) => e.type === 'digest.wrap-ready');
  assert.equal(ev.length, 1);
  assert.deepEqual(ev[0].data.counts, { done: 1, open: 2, promised: 0 });
  assert.ok(!JSON.stringify(ev).includes('Secret'));
});
