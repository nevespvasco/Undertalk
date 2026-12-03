'use strict';
// "Your day": the morning digest on Today (src/brain/day.js). Facts only, each with a place to open; the optional narration only cites
// numbered facts and never carries what may not leave this computer.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { createApp } = require('../src/server/app');
const { createServer } = require('../src/server/http');
const { SECTIONS, factsOf, narrate } = require('../src/brain/day');
const { startFakeLlm } = require('./fake-llm');
const path = require('node:path');
const { tmpDir, ROOT } = require('./helpers');

const fakePlatform = () => ({
  id: 'fake', session: 'test', capture: { mic: 'renderer', system: 'renderer' },
  async capabilities() { return { platform: 'fake', mic: true, systemAudio: true, paste: false, notes: [] }; },
  async listMics() { return []; }, createMicSource() { return null; }, async createSystemSource() { return null; },
  async micActivity() { return { supported: false, active: false, apps: [] }; }, async paste() { return { ok: false }; }, clipboard: null,
});
const boot = async (t) => {
  const dataDir = tmpDir('wb-day-');
  const app = createApp({ dataDir, platform: fakePlatform(), version: 'test' });
  t.after(() => { app.close(); fs.rmSync(dataDir, { recursive: true, force: true }); });
  await app.ready;
  await app.runner.stop();
  app.settings.update({ userName: 'Ana' });
  return app;
};
// a meeting where these people spoke, so they are known as people (a promise's owner is only found among those)
function meeting(app, title, names = ['Ana', 'Rui', 'Eva'], opts = {}) {
  const n = app.notes.create({ title, status: 'done', ...opts });
  names.forEach((name, i) => app.db.prepare("INSERT INTO note_speakers (note_id, speaker_id, channel, name, count) VALUES (?, ?, 'system', ?, 1)").run(n.id, `s${i + 1}`, name));
  app.notes.addSegments(n.id, names.map((name, i) => ({ speaker: 'them', speakerId: `s${i + 1}`, text: `hello from ${name} about things`, startMs: i * 6000, endMs: i * 6000 + 5000, channel: 'system' })));
  return n;
}
const remote = (url) => url.replace('127.0.0.1', '[::ffff:127.0.0.1]');
const DAY = 86_400_000;
const at = (h, m = 0) => { const d = new Date(); d.setHours(h, m, 0, 0); return d.getTime(); };
const byId = (day, id) => day.sections.find((s) => s.id === id);
const allLines = (day) => day.sections.flatMap((s) => s.lines);

test('with nothing connected and nothing recorded, the day is empty and no section is shown', async (t) => {
  const app = await boot(t);
  const day = await app.days.build();
  assert.equal(day.empty, true);
  assert.deepEqual(day.sections, []);
});

test('meetings: today\'s events in order with free time between them, each opening the event and carrying what the brief needs', async (t) => {
  const app = await boot(t);
  const events = [
    { id: 'e2', uid: 'u2', summary: 'Pricing review', start: at(14), end: at(15), url: 'https://meet.google.com/abc', attendees: [{ name: 'Rui', email: 'rui@x.pt' }] },
    { id: 'e1', uid: 'u1', summary: 'Stand-up', start: at(9), end: at(9, 30), attendees: [] },
    { id: 'e3', summary: 'Holiday', start: at(0), end: at(0) + DAY, allDay: true },
    { id: 'e4', summary: 'Tomorrow', start: at(9) + DAY, end: at(10) + DAY },
  ];
  const day = await app.days.build({ events });
  const s = byId(day, 'meetings');
  assert.deepEqual(s.lines.map((l) => l.title), ['Stand-up', 'Pricing review']);
  assert.equal(s.lines[1].source.kind, 'event');
  assert.equal(s.lines[1].source.uri, 'https://meet.google.com/abc');
  // the invite's link and text ride along so the brief can find the event page (a Meetup link often sits only in the description)
  assert.deepEqual(s.lines[1].brief, { title: 'Pricing review', start: at(14), location: '', attendees: [{ name: 'Rui', email: 'rui@x.pt' }], url: 'https://meet.google.com/abc', description: '' });
  assert.deepEqual(s.free, [{ from: at(9, 30), to: at(14), minutes: 270 }]);
  assert.equal(day.empty, false);
});

test('waiting on you: my promises due today or overdue, threads nobody answered, and reminders that came due', async (t) => {
  const app = await boot(t);
  const n = meeting(app, 'Pricing');
  app.assertions.add({ kind: 'commitment', text: 'Send the sheet', owner: 'Ana', noteId: n.id, dueAt: Date.now() - 2 * DAY, origin: 'user' });
  app.assertions.add({ kind: 'commitment', text: 'Book the room', owner: 'Ana', noteId: n.id, dueAt: at(18), origin: 'user' });
  app.assertions.add({ kind: 'commitment', text: 'Next month thing', owner: 'Ana', noteId: n.id, dueAt: Date.now() + 20 * DAY, origin: 'user' });
  app.assertions.add({ kind: 'commitment', text: 'Rui sends figures', owner: 'Rui', noteId: n.id, dueAt: Date.now() - 3 * DAY, origin: 'user' });
  for (const a of app.assertions.list({ kind: 'commitment' })) app.assertions.decide(a.id, 'accept');
  const mail = app.items.addSource({ kind: 'gmail', name: 'Mail', mode: 'copy', config: {} });
  app.items.upsert(mail.id, { externalId: 'thread:1', kind: 'email', title: 'Contract question', uri: 'https://mail.google.com/x', text: 'Can you sign?', occurredAt: Date.now() - 5 * DAY, meta: { lastFromMe: true, lastAt: Date.now() - 5 * DAY, lastAsksSomething: true, people: ['rui@x.pt'] } });
  app.reminders.create({ text: 'Call the bank', dueAt: Date.now() - 3600_000 });

  const s = byId(await app.days.build(), 'waiting');
  const texts = s.lines.map((l) => l.text);
  assert.ok(texts.includes('Send the sheet') && texts.includes('Book the room'));
  assert.ok(!texts.includes('Next month thing') && !texts.includes('Rui sends figures'), 'later promises and other people\'s are not here');
  assert.equal(s.lines.find((l) => l.text === 'Send the sheet').tag, 'overdue');
  assert.equal(s.lines.find((l) => l.text === 'Book the room').tag, 'today');
  assert.equal(s.lines[0].tag, 'overdue', 'overdue first');
  const promise = s.lines.find((l) => l.text === 'Book the room');
  assert.deepEqual([promise.source.kind, promise.source.id], ['meeting', n.id]);
  assert.match(promise.source.uri, new RegExp(`#/note/${n.id}`));
  const thread = s.lines.find((l) => l.tag === 'noreply');
  assert.equal(thread.text, 'Contract question');
  assert.equal(thread.source.uri, 'https://mail.google.com/x');
  assert.equal(s.lines.find((l) => l.tag === 'reminder').text, 'Call the bank');
});

test('owed to you: what others promised and is late', async (t) => {
  const app = await boot(t);
  const n = meeting(app, 'Pricing');
  // three days late, not one: a promise due yesterday gets a "Check with" reminder at 09:00 when that is under 24h ago, so before
  // 09:00 it would show up in "waiting" too (see Reminders.forAssertion) and the test would depend on the time of day
  app.assertions.add({ kind: 'commitment', text: 'Rui sends figures', owner: 'Rui', noteId: n.id, dueAt: Date.now() - 3 * DAY, origin: 'user' });
  app.assertions.add({ kind: 'commitment', text: 'Eva sends terms', owner: 'Eva', noteId: n.id, dueAt: Date.now() + 3 * DAY, origin: 'user' });
  for (const a of app.assertions.list({ kind: 'commitment' })) app.assertions.decide(a.id, 'accept');
  const day = await app.days.build();
  const s = byId(day, 'owed');
  assert.equal(s.lines.length, 1);
  assert.equal(s.lines[0].text, 'Rui sends figures');
  assert.equal(s.lines[0].owner, 'Rui');
  assert.equal(s.lines[0].source.id, n.id);
  assert.equal(byId(day, 'waiting'), undefined, 'nothing of mine is waiting, so that section is hidden');
});

test('since yesterday in your projects: new meetings, decisions and notes, per project; quiet projects are left out', async (t) => {
  const app = await boot(t);
  const p = app.projects.create({ name: 'Orion', keywords: 'orion' });
  app.projects.create({ name: 'Quiet', keywords: 'quietword' });
  const fresh = app.notes.create({ title: 'Orion planning', status: 'done', body: 'orion launch' });
  const old = app.notes.create({ title: 'Orion kickoff', status: 'done', body: 'orion kickoff', createdAt: Date.now() - 9 * DAY });
  app.assertions.add({ kind: 'decision', text: 'Launch in March', noteId: fresh.id, origin: 'user' });
  for (const a of app.assertions.list({ kind: 'decision' })) app.assertions.decide(a.id, 'accept');
  const src = app.items.addSource({ kind: 'folder', name: 'V', config: { path: '/x' } });
  app.items.upsert(src.id, { externalId: 'o.md', title: 'Orion notes', text: 'orion budget', occurredAt: Date.now() - 3600_000 });
  const s = byId(await app.days.build(), 'projects');
  assert.ok(s.lines.every((l) => l.project === 'Orion'));
  const tags = s.lines.map((l) => [l.tag, l.text]);
  assert.deepEqual(tags.sort(), [['decision', 'Launch in March'], ['meeting', 'Orion planning'], ['note', 'Orion notes']]);
  assert.ok(!JSON.stringify(s).includes(old.id));
  assert.equal(s.lines.find((l) => l.tag === 'meeting').source.id, fresh.id);
  assert.equal(p.name, 'Orion');
});

test('to review: how many Inbox suggestions are waiting, one line that opens the Inbox', async (t) => {
  const app = await boot(t);
  const n = app.notes.create({ title: 'M', status: 'done' });
  app.assertions.add({ kind: 'decision', text: 'A', noteId: n.id });
  app.assertions.add({ kind: 'commitment', text: 'B', owner: 'Rui', noteId: n.id });
  const s = byId(await app.days.build(), 'review');
  assert.equal(s.lines.length, 1);
  assert.equal(s.lines[0].count, 2);
  assert.equal(s.lines[0].source.uri, '#/inbox');
});

test('a section that fails or has no data is hidden, and every line has { text, source: { kind, id, uri } }', async (t) => {
  const app = await boot(t);
  const n = meeting(app, 'Pricing');
  app.assertions.add({ kind: 'commitment', text: 'Send the sheet', owner: 'Ana', noteId: n.id, dueAt: Date.now() - DAY, origin: 'user' });
  for (const a of app.assertions.list({ kind: 'commitment' })) app.assertions.decide(a.id, 'accept');
  const broken = { ...app.days, projects: { rows() { throw new Error('boom'); } } };
  const day = await Object.getPrototypeOf(app.days).build.call(broken, { events: [] });
  assert.ok(byId(day, 'waiting'));
  for (const l of allLines(day)) { assert.equal(typeof l.text, 'string'); assert.ok('kind' in l.source && 'id' in l.source && 'uri' in l.source); }
  assert.ok(Array.isArray(SECTIONS) && SECTIONS.every((s) => typeof s.id === 'string' && typeof s.build === 'function'), 'each section is its own function');
});

test('narration: numbered facts, citations of facts that were not given are removed, an answer that cites nothing is not used', async (t) => {
  const app = await boot(t);
  const n = meeting(app, 'Pricing');
  app.assertions.add({ kind: 'commitment', text: 'Send the sheet', owner: 'Ana', noteId: n.id, dueAt: Date.now() - DAY, origin: 'user' });
  for (const a of app.assertions.list({ kind: 'commitment' })) app.assertions.decide(a.id, 'accept');
  const day = await app.days.build();
  const facts = factsOf(day);
  assert.ok(facts.length >= 1 && facts.every((f, i) => f.n === i + 1));
  let seen = '';
  const llm = (reply) => ({ async complete(m) { seen = m.at(-1).content; return reply; } });
  const out = await narrate(llm('Send the sheet today [1] and something invented [42].'), day, { mayShare: () => true, local: true });
  assert.ok(!out.text.includes('[42]') && out.text.includes('[1]'));
  assert.match(seen, /<facts>[\s\S]*Send the sheet/);
  assert.equal(await narrate(llm('A cheerful summary.'), day, { mayShare: () => true, local: true }), null);
  assert.equal(await narrate(llm('x [1]'), { sections: [] }, { mayShare: () => true, local: true }), null, 'nothing to phrase');
});

test('private sources never reach a server that is not this computer; the ledger records the call', async (t) => {
  const app = await boot(t);
  const priv = meeting(app, 'Board', ['Ana', 'Rui'], { source: 'notion', sourceRef: 'n1' });
  app.items.syncNote(priv.id);
  app.items.setGrant(app.items.sourceOfNote(priv.id).id, { aiReach: 'local' });
  const open = meeting(app, 'Pricing');
  app.items.syncNote(open.id);
  app.assertions.add({ kind: 'commitment', text: 'SECRETPROMISE9921', owner: 'Ana', noteId: priv.id, dueAt: Date.now() - DAY, origin: 'user' });
  app.assertions.add({ kind: 'commitment', text: 'Send the public sheet', owner: 'Ana', noteId: open.id, dueAt: Date.now() - DAY, origin: 'user' });
  for (const a of app.assertions.list({ kind: 'commitment' })) app.assertions.decide(a.id, 'accept');
  const llm = await startFakeLlm(() => 'Send the sheet [1] and [2].');
  t.after(() => llm.close());
  app.settings.update({ llm: { ...app.settings.get('llm'), baseUrl: remote(llm.url), model: 'fake-model' }, dayNarration: true });

  const day = await app.days.build();
  assert.ok(JSON.stringify(day).includes('SECRETPROMISE9921'), 'the page on screen shows everything');
  const out = await app.days.narrate(day, app.scheduler.client('chat'));
  assert.ok(out);
  const sent = JSON.stringify(llm.requests);
  assert.ok(!sent.includes('SECRETPROMISE9921'), 'the private fact did not leave');
  assert.ok(sent.includes('Send the public sheet'));
  assert.ok(!out.facts.some((f) => f.text.includes('SECRETPROMISE9921')));
  assert.ok(app.aiRuns.list(5).some((r) => r.task === 'day-digest' && r.local === false), 'the ledger has the call');

  // with only private facts and a server elsewhere nothing is asked at all
  const before = llm.requests.length;
  app.assertions.decide(app.assertions.list({ kind: 'commitment' }).find((a) => a.noteId === open.id).id, 'done');
  assert.equal(await app.days.narrate(await app.days.build(), app.scheduler.client('chat')), null);
  assert.equal(llm.requests.length, before);
});

test('an event, a reminder or a hand-made promise has no grant, so it only goes to a server on this computer', async () => {
  const day = { sections: [{ id: 'meetings', lines: [{ text: 'Secret merger call', title: 'Secret merger call', source: { kind: 'event', id: 'e', uri: null }, ref: { kind: 'event', id: 'e' } }] }] };
  let asked = 0;
  const llm = { async complete() { asked++; return 'x [1]'; } };
  assert.equal(await narrate(llm, day, { mayShare: () => true, local: false }), null);
  assert.equal(asked, 0);
  assert.ok(await narrate(llm, day, { mayShare: () => true, local: true }));
});

test('API: /api/day answers with the sections; narration is off by default and POST /api/day/narrate then says so', async (t) => {
  const app = await boot(t);
  const srv = createServer(app, { uiDir: path.join(ROOT, 'ui') });
  const { port, token } = await srv.listen(0);
  t.after(() => srv.close());
  const get = async (p, o = {}) => (await fetch(`http://127.0.0.1:${port}${p}`, { ...o, headers: { Cookie: `wb_token=${token}`, ...(o.headers || {}) } })).json();
  assert.equal(app.settings.get('dayNarration'), false);
  const day = await get('/api/day');
  assert.deepEqual(day.sections, []);
  assert.equal(day.empty, true);
  const nar = await get('/api/day/narrate', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
  assert.equal(nar.narrative, null);
});

// ---- the evening: Wrap up the day ----

test('wrap up: done today, promised today, still open, decisions, and meetings with no summary; empty sections are left out', async (t) => {
  const app = await boot(t);
  assert.equal((await app.days.wrapUp()).empty, true);
  const n = meeting(app, 'Pricing');
  app.assertions.add({ kind: 'commitment', text: 'Send the sheet', owner: 'Ana', to: 'Rui', noteId: n.id, dueAt: at(23), origin: 'user' });
  app.assertions.add({ kind: 'commitment', text: 'Book the room', owner: 'Ana', noteId: n.id, dueAt: at(23), origin: 'user' });
  app.assertions.add({ kind: 'decision', text: 'Ship in January', noteId: n.id, origin: 'user' });
  for (const a of app.assertions.list({})) app.assertions.decide(a.id, 'accept');
  const sheet = app.assertions.list({ kind: 'commitment' }).find((a) => a.text === 'Send the sheet');
  app.assertions.decide(sheet.id, 'done');
  app.notes.update(n.id, { status: 'done' });
  const w = await app.days.wrapUp();
  const text = (id) => byId(w, id)?.lines.map((l) => l.text);
  assert.deepEqual(text('done'), ['Send the sheet']);
  assert.deepEqual(text('promised'), ['Book the room']);
  assert.deepEqual(text('open'), ['Book the room'], 'still open from today');
  assert.deepEqual(text('decisions'), ['Ship in January']);
  assert.deepEqual(text('noSummary'), ['Pricing']);
  assert.equal(byId(w, 'open').lines[0].move.assertionId, app.assertions.list({ kind: 'commitment' }).find((a) => a.text === 'Book the room').id);
  app.notes.update(n.id, { summary: 'We priced it.' });
  assert.equal(byId(await app.days.wrapUp(), 'noSummary'), undefined);
});

test('move to tomorrow only makes or moves a reminder: the promise is not edited', async (t) => {
  const app = await boot(t);
  const n = meeting(app, 'Pricing');
  const a = app.assertions.add({ kind: 'commitment', text: 'Book the room', owner: 'Ana', noteId: n.id, dueAt: at(18), origin: 'user' }).item;
  app.assertions.decide(a.id, 'accept');
  const before = app.assertions.get(a.id);
  const r = app.days.moveToTomorrow({ assertionId: a.id, text: a.text });
  const tomorrow9 = new Date(); tomorrow9.setDate(tomorrow9.getDate() + 1); tomorrow9.setHours(9, 0, 0, 0);
  assert.equal(r.dueAt, tomorrow9.getTime());
  const again = app.days.moveToTomorrow({ assertionId: a.id, text: a.text });
  assert.equal(again.id, r.id, 'the same reminder is moved, not a second one made');
  assert.deepEqual(app.assertions.get(a.id), before, 'the promise itself is untouched');
  assert.throws(() => app.days.moveToTomorrow({ text: '' }), /dueAt|nothing/);
});

test('wrap-up over HTTP: GET builds it, POST move sets the reminder and refuses an unknown promise', async (t) => {
  const app = await boot(t);
  const srv = createServer(app, { uiDir: path.join(ROOT, 'ui') });
  const { port, token } = await srv.listen(0);
  t.after(() => srv.close());
  const base = `http://127.0.0.1:${port}`, H = { Cookie: `wb_token=${token}` };
  const w = await (await fetch(`${base}/api/day/wrap`, { headers: H })).json();
  assert.equal(w.empty, true);
  const bad = await fetch(`${base}/api/day/wrap/move`, { method: 'POST', headers: { ...H, 'content-type': 'application/json' }, body: JSON.stringify({ assertionId: 'nope' }) });
  assert.equal(bad.status, 404);
  const none = await fetch(`${base}/api/day/wrap/move`, { method: 'POST', headers: { ...H, 'content-type': 'application/json' }, body: '{}' });
  assert.equal(none.status, 400);
});
