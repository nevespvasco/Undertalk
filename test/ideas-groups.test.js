'use strict';
// Group similar ideas and bring old ones back (specs/idea-groups/spec.md, docs/adr/0015-idea-groups.md): suggestions from words offline or
// from embeddings made on this computer, accept / split / dismiss, and old ideas shown once, a few a day, on Your day and project pages.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createApp } = require('../src/server/app');
const { createServer } = require('../src/server/http');
const { factsOf } = require('../src/brain/day');
const sim = require('../src/brain/idea-similarity');
const { tmpDir, ROOT } = require('./helpers');

const fakePlatform = () => ({
  id: 'fake', session: 'test', capture: { mic: 'renderer', system: 'renderer' },
  async capabilities() { return { platform: 'fake', mic: true, systemAudio: true, paste: false, notes: [] }; },
  async listMics() { return []; }, createMicSource() { return null; }, async createSystemSource() { return null; },
  async micActivity() { return { supported: false, active: false, apps: [] }; }, async paste() { return { ok: false }; }, clipboard: null,
});
const boot = async (t) => {
  const dataDir = tmpDir('wb-ideagroups-');
  const app = createApp({ dataDir, platform: fakePlatform(), version: 'test' });
  t.after(() => { app.close(); fs.rmSync(dataDir, { recursive: true, force: true }); });
  await app.ready;
  await app.runner.stop();
  return app;
};
const DAY = 86_400_000;
const NOW = Date.parse('2026-12-01T09:00:00');
// an idea made `days` ago
const idea = (app, text, days = 0, extra = {}) => { app.ideas.now = () => NOW - days * DAY; const i = app.ideas.add({ text, ...extra }); app.ideas.now = () => NOW; return i; };

const OFFLINE = ['Offline mode for the recorder', 'An offline mode', 'Offline mode would help on trains', 'Make offline mode work without wifi'];

test('words: ideas that share their key words are alike, others are not (English and Portuguese, plurals folded)', () => {
  const texts = [...OFFLINE, 'A weekly digest email', 'Send a weekly email digest', 'Dark theme for the settings', 'Modo offline para o gravador', 'Resumos semanais por email'];
  const g = sim.clusters(texts).map((x) => x.map((i) => texts[i]));
  assert.ok(g.some((x) => OFFLINE.every((o) => x.includes(o))), 'the offline mode variants are one theme');
  assert.ok(g.some((x) => x.includes('A weekly digest email') && x.includes('Send a weekly email digest')));
  assert.ok(!g.some((x) => x.includes('Dark theme for the settings')), 'a lone idea is in no group');
  const c = sim.comparer(['Two pricing models', 'A pricing model']);
  assert.ok(c.score(0, 1) > 0.9, 'plural and singular are the same word');
  assert.equal(sim.comparer(['', 'x']).score(0, 1), 0, 'nothing to compare is not alike');
});

test('embeddings: fixed vectors decide, whatever the words say; a failing server falls back to words', async (t) => {
  const app = await boot(t);
  const a = idea(app, 'Make it usable on a plane'), b = idea(app, 'No network needed at all'), c = idea(app, 'Offline mode'), d = idea(app, 'Offline mode too');
  const vec = { [a.text]: [1, 0, 0], [b.text]: [0.95, 0.1, 0], [c.text]: [0, 1, 0], [d.text]: [0, 0, 1] };
  app.ideas.embed = async (texts) => texts.map((x) => vec[x]);
  const s = await app.ideas.suggestions();
  assert.equal(s.length, 1);
  assert.equal(s[0].mode, 'embeddings');
  assert.deepEqual(s[0].ideaIds.sort(), [a.id, b.id].sort(), 'different words, same direction: grouped; same words, other direction: not');
  app.ideas.vecs.clear();
  app.ideas.embed = async () => { throw new Error('server down'); };
  const w = await app.ideas.suggestions();
  assert.equal(w[0].mode, 'words');
  assert.deepEqual(w[0].ideaIds.sort(), [c.id, d.id].sort());
});

test('a suggestion can be accepted, split or dismissed, and what was decided is remembered', async (t) => {
  const app = await boot(t);
  const ids = OFFLINE.slice(0, 3).map((x) => idea(app, x).id);
  idea(app, 'Something else entirely');
  let [s] = await app.ideas.suggestions();
  assert.deepEqual(s.ideaIds, [...ids].sort());
  assert.equal(s.title, 'An offline mode', 'named by its shortest idea');
  // dismiss: not suggested again
  app.ideas.dismiss({ ideaIds: s.ideaIds });
  assert.deepEqual(await app.ideas.suggestions(), []);
  // a new variant is suggested with the others? not with the ones it was dismissed against, but alone with a new one it can be
  const fresh1 = idea(app, 'Weekly digest by email'), fresh2 = idea(app, 'An email digest each week');
  [s] = await app.ideas.suggestions();
  assert.deepEqual(s.ideaIds.sort(), [fresh1.id, fresh2.id].sort());
  // accept
  const g = app.ideas.accept({ ideaIds: s.ideaIds, title: 'Offline mode' });
  assert.equal(g.title, 'Offline mode');
  assert.equal(g.mentions, 2);
  assert.equal(app.ideas.get(fresh1.id).groupId, g.id);
  assert.deepEqual(await app.ideas.suggestions(), [], 'a grouped idea is not suggested again');
  assert.equal(app.ideas.groups().length, 1);
  assert.throws(() => app.ideas.accept({ ideaIds: [fresh1.id, ids[0]] }), /already in a group/);
  assert.throws(() => app.ideas.accept({ ideaIds: [ids[0]] }), /at least two/);
  // split one out of a group of three: the group stays; of two: the group is dissolved
  const d1 = idea(app, 'Dark theme'), d2 = idea(app, 'A dark theme please'), third = idea(app, 'Dark theme for settings');
  const g3 = app.ideas.accept({ ideaIds: [d1.id, d2.id, third.id] });
  assert.equal(g3.mentions, 3);
  assert.deepEqual(app.ideas.split(third.id), { ok: true, dissolved: false });
  assert.equal(app.ideas.get(third.id).groupId, null);
  assert.equal(app.ideas.group(g3.id).mentions, 2);
  assert.deepEqual(app.ideas.split(d1.id), { ok: true, dissolved: true });
  assert.equal(app.ideas.group(g3.id), null);
  assert.equal(app.ideas.get(d2.id).groupId, null);
  assert.deepEqual((await app.ideas.suggestions()).filter((x) => x.ideaIds.includes(third.id) && (x.ideaIds.includes(d1.id) || x.ideaIds.includes(d2.id))), [], 'split ideas are not put back together');
  assert.equal(app.ideas.renameGroup(app.ideas.accept({ ideaIds: [ids[0], ids[1]] }).id, 'Offline').title, 'Offline');
  assert.throws(() => app.ideas.split(third.id), /not in a group/);
});

test('private ideas follow their source: when it may no longer be read, they are neither grouped nor brought back', async (t) => {
  const app = await boot(t);
  const src = app.items.addSource({ kind: 'slack', name: 'Slack', mode: 'copy', sensitivity: 'private', config: { remote: true }, grant: { readLevel: 'part' } });
  const mk = (text, ref) => app.ideas.addFromSource({ text, origin: 'slack', ref, sourceId: src.id, label: '#atlas' }).idea;
  const a = mk('Offline mode for the recorder', 'slack:s:C1:1'), b = mk('An offline mode', 'slack:s:C1:2');
  idea(app, 'Offline mode would help on trains');
  assert.equal((await app.ideas.suggestions())[0].ideaIds.length, 3);
  app.items.setGrant(src.id, { filter: { never: { keywords: ['recorder'] } } });
  assert.deepEqual((await app.ideas.suggestions())[0].ideaIds.sort(), [b.id, app.ideas.list().find((i) => i.text.includes('trains')).id].sort(), 'the never-read word hides that one idea');
  app.items.setGrant(src.id, { readLevel: 'metadata' });
  assert.equal((await app.ideas.suggestions()).length, 0, 'metadata only: nothing of the text may be used');
  app.items.setGrant(src.id, { readLevel: 'part', filter: {} });
  assert.equal((await app.ideas.suggestions()).length, 1, 'allowed again: back');
  const old = mk('Offline mode, the old way', 'slack:s:C1:3');
  app.ideas.db.prepare('UPDATE ideas SET created_at = ? WHERE id = ?').run(NOW - 90 * DAY, old.id);
  app.items.setGrant(src.id, { readLevel: 'none' });
  assert.deepEqual(await app.ideas.resurface({ activity: [{ kind: 'meeting', id: 'n1', title: 'Offline mode', text: 'offline mode' }] }), []);
  assert.ok(a.id);
});

test('an old idea is brought back when something new relates to it: once, a few a day, and never when dismissed', async (t) => {
  const app = await boot(t);
  const old = idea(app, 'Offline mode for the recorder', 90), recent = idea(app, 'Offline mode again', 10), unrelated = idea(app, 'A weekly digest email', 200);
  const meet = { kind: 'meeting', id: 'n1', title: 'Roadmap: offline mode and the recorder', text: 'We talked about offline mode', uri: '#/note/n1' };
  assert.deepEqual(await app.ideas.resurface({ activity: [] }), [], 'nothing going on: nothing');
  const got = await app.ideas.resurface({ activity: [meet] });
  assert.deepEqual(got.map((x) => x.idea.id), [old.id], 'only the old one (> 30 days) that relates; the recent and the unrelated stay quiet');
  assert.equal(got[0].because.title, 'Roadmap: offline mode and the recorder');
  assert.equal(got[0].because.uri, '#/note/n1');
  // asked again the same day: the same list (not a second showing, not nothing)
  assert.deepEqual((await app.ideas.resurface({ activity: [meet] })).map((x) => x.idea.id), [old.id]);
  // the next day it is not shown again: once only
  app.ideas.now = () => NOW + DAY;
  assert.deepEqual(await app.ideas.resurface({ activity: [meet] }), []);
  assert.ok(recent.id && unrelated.id);
  // rate limit: at most N a day
  const app2 = await boot(t);
  const many = ['offline mode alpha', 'offline mode beta', 'offline mode gamma', 'offline mode delta'].map((x) => idea(app2, x, 60));
  app2.settings.update({ ideaResurfacePerDay: 2 });
  const m = { kind: 'meeting', id: 'n2', title: 'offline mode', text: 'offline mode' };
  assert.equal((await app2.ideas.resurface({ activity: [m] })).length, 2);
  assert.equal((await app2.ideas.resurface({ activity: [m] })).length, 2, 'the same two all day');
  app2.ideas.now = () => NOW + DAY;
  assert.equal((await app2.ideas.resurface({ activity: [m] })).length, 2, 'two more tomorrow');
  assert.equal(many.length, 4);
  // 0 = never
  app2.settings.update({ ideaResurfacePerDay: 0 });
  app2.ideas.now = () => NOW + 2 * DAY;
  assert.deepEqual(await app2.ideas.resurface({ activity: [m] }), []);
  // dismissed forever
  const app3 = await boot(t);
  const keep = idea(app3, 'Offline mode for the recorder', 90);
  app3.ideas.setResurface(keep.id, false);
  assert.deepEqual(await app3.ideas.resurface({ activity: [meet] }), []);
  app3.ideas.setResurface(keep.id, true);
  assert.equal((await app3.ideas.resurface({ activity: [meet] })).length, 1, 'and it can be allowed again');
  // dismissed after it was shown today: it goes from the list at once
  app3.ideas.setResurface(keep.id, false);
  assert.deepEqual(await app3.ideas.resurface({ activity: [meet] }), []);
});

test('Your day gets the old idea next to what relates to it, and the narration never sees ideas', async (t) => {
  const app = await boot(t);
  const old = idea(app, 'Offline mode for the recorder', 90);
  app.notes.create({ title: 'Roadmap: offline mode', body: 'We will do offline mode for the recorder next', createdAt: NOW - 3_600_000 });
  app.days.now = () => NOW;
  const day = await app.days.build({ events: [] });
  const sec = day.sections.find((s) => s.id === 'ideas');
  assert.ok(sec, 'a section for ideas');
  assert.equal(sec.lines[0].ideaId, old.id);
  assert.equal(sec.lines[0].because, 'Roadmap: offline mode');
  assert.equal(sec.lines[0].private, true);
  assert.ok(!factsOf(day).some((f) => /offline mode for the recorder/i.test(f.text) && f.ref?.kind === 'idea'), 'an idea is not a fact for the narrator');
  assert.ok(factsOf(day).every((f) => f.ref?.kind !== 'idea'));
  const again = await app.days.build({ events: [] });
  assert.equal(again.sections.find((s) => s.id === 'ideas').lines.length, 1, 'the same line when the page is opened again');
});

test('the API: suggestions, accept, split, dismiss, never bring back, and a project page', async (t) => {
  const app = await boot(t);
  const srv = createServer(app, { uiDir: path.join(ROOT, 'ui') });
  const { url, token } = await srv.listen(0);
  t.after(() => srv.close());
  const call = async (method, p, body) => { const r = await fetch(url + p, { method, headers: { 'x-wb-token': token, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }); return { status: r.status, body: await r.json().catch(() => null) }; };
  const ids = OFFLINE.slice(0, 3).map((x) => idea(app, x).id);
  const s = await call('GET', '/api/ideas/groups');
  assert.equal(s.body.suggestions.length, 1);
  const g = await call('POST', '/api/ideas/groups', { ideaIds: s.body.suggestions[0].ideaIds });
  assert.equal(g.body.mentions, 3);
  assert.equal((await call('GET', '/api/ideas')).body.find((i) => i.id === ids[0]).groupId, g.body.id);
  assert.equal((await call('PATCH', `/api/ideas/groups/${g.body.id}`, { title: 'Offline' })).body.title, 'Offline');
  assert.equal((await call('POST', `/api/ideas/${ids[0]}/split`)).body.dissolved, false);
  assert.equal((await call('POST', `/api/ideas/${ids[0]}/split`)).status, 409);
  assert.equal((await call('POST', '/api/ideas/groups', { ideaIds: ['nope', ids[1]] })).status, 404);
  assert.equal((await call('POST', '/api/ideas/groups/dismiss', { ideaIds: [ids[0], ids[2]] })).body.pairs, 1);
  assert.equal((await call('POST', `/api/ideas/${ids[1]}/resurface`, { on: false })).status, 200);
  const p = app.projects.create({ name: 'Recorder', keywords: ['recorder'] });
  assert.equal((await call('GET', `/api/projects/${p.id}/ideas-back`)).body.length, 0);
  assert.equal((await call('GET', '/api/projects/nope/ideas-back')).status, 404);
});
