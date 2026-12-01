'use strict';
// The project part of the meeting brief and the "where was I" card (src/brain/project-page.js, src/brain/brief.js).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { createApp } = require('../src/server/app');
const { factsOf, narrate } = require('../src/brain/brief');
const { tmpDir } = require('./helpers');

const fakePlatform = () => ({
  id: 'fake', session: 'test', capture: { mic: 'renderer', system: 'renderer' },
  async capabilities() { return { platform: 'fake', mic: true, systemAudio: true, paste: false, notes: [] }; },
  async listMics() { return []; }, createMicSource() { return null; }, async createSystemSource() { return null; },
  async micActivity() { return { supported: false, active: false, apps: [] }; }, async paste() { return { ok: false }; }, clipboard: null,
});
const boot = async (t) => {
  const dataDir = tmpDir('wb-pbrief-');
  const app = createApp({ dataDir, platform: fakePlatform(), version: 'test' });
  t.after(() => { app.close(); fs.rmSync(dataDir, { recursive: true, force: true }); });
  await app.ready;
  await app.runner.stop();
  return app;
};
const DAY = 86_400_000;
const meeting = (app, title, daysAgo, segs = [], channel = 'system') => {
  const at = Date.now() - daysAgo * DAY;
  const n = app.notes.create({ title, status: 'done', createdAt: at });
  if (segs.length) app.notes.addSegments(n.id, segs.map((text, i) => ({ speaker: channel === 'mic' ? 'me' : 'them', speakerId: 's1', text, startMs: i * 6000, endMs: i * 6000 + 5000, channel })));
  return n;
};
const visited = (app, id, daysAgo) => app.db.prepare('INSERT OR REPLACE INTO index_meta (key, value) VALUES (?, ?)').run(`project:visit:${id}`, String(Date.now() - daysAgo * DAY));
const world = (app) => {
  const gh = app.items.addSource({ kind: 'github', name: 'GH', config: { repos: ['acme/orion'], remote: true }, grant: { readLevel: 'all' } });
  app.items.upsert(gh.id, { externalId: 'acme/orion#2', kind: 'issue', title: 'PR #2 Fix tiles', text: 'x', occurredAt: Date.now() - 2 * DAY, meta: { repo: 'acme/orion', pr: true, state: 'open', author: 'eva', assignees: [], labels: ['blocked'] } });
  app.items.upsert(gh.id, { externalId: 'acme/orion#3', kind: 'issue', title: 'PR #3 Add maps', text: 'x', occurredAt: Date.now() - DAY / 2, meta: { repo: 'acme/orion', pr: true, merged: true, state: 'closed', author: 'rui', assignees: [], labels: [] } });
  const p = app.projects.create({ name: 'Orion' });
  app.projects.bind(p.id, { sourceId: gh.id, selector: 'acme/orion' });
  return { p, gh };
};

test('an event whose title carries a project word gets a project section: decisions, open promises, what changed since the last project meeting, blocked PRs', async (t) => {
  const app = await boot(t);
  app.settings.update({ userName: 'Ana' });
  const { p } = world(app);
  const old = meeting(app, 'Orion kickoff', 20);
  const last = meeting(app, 'Orion sync', 6);
  app.assertions.add({ kind: 'decision', text: 'Use vector tiles', noteId: old.id, origin: 'user' });
  app.assertions.add({ kind: 'commitment', text: 'Send the tile budget', owner: 'Ana', noteId: last.id, origin: 'user' });
  const b = await app.briefs.build({ title: 'Orion planning', start: Date.now() + 3600_000, attendees: [] });
  assert.equal(b.project.id, p.id);
  assert.equal(b.project.lastMeeting.id, last.id);
  assert.deepEqual(b.project.decisions.map((d) => d.text), ['Use vector tiles']);
  assert.deepEqual(b.project.mine.map((d) => d.text), ['Send the tile budget']);
  assert.deepEqual(b.project.blocked.map((d) => d.text), ['PR #2 Fix tiles']);
  assert.ok(b.project.changed.some((c) => c.text === 'PR #3 Add maps'), 'what happened after the last project meeting');
  assert.ok(!b.project.changed.some((c) => c.id === old.id || c.id === last.id), 'meetings before it are not news');
  assert.equal(b.empty, false);
  const facts = factsOf(b);
  assert.ok(facts.every((f, i) => f.n === i + 1 && f.ref), 'numbered and each with a place to open');
  assert.ok(facts.some((f) => /Use vector tiles/.test(f.text) && f.ref.id === old.id), 'a decision points at its meeting');
});

test('an event with no project gets no project section, and the brief is as before', async (t) => {
  const app = await boot(t);
  world(app);
  const b = await app.briefs.build({ title: 'Dentist', attendees: [] });
  assert.equal(b.project, null);
  assert.equal(b.empty, true);
});

test('a recurring meeting is matched by the title of a project meeting; a project with no activity says so', async (t) => {
  const app = await boot(t);
  const p = app.projects.create({ name: 'Zeta', keywords: ['zetaword'] });
  meeting(app, 'Weekly zetaword review', 3);
  const b = await app.briefs.build({ title: 'Weekly zetaword review', attendees: [] });
  assert.equal(b.project.id, p.id);
  const quiet = app.projects.create({ name: 'Quiet', keywords: ['quietword'] });
  const q = await app.briefs.build({ title: 'quietword sync', attendees: [] });
  assert.equal(q.project.id, quiet.id);
  assert.equal(q.project.empty, true);
  assert.equal(q.empty, true, 'nothing to say beyond the name');
});

test('the project facts reach a model only when their meeting or item may; facts with no grant go only to a server on this computer', async (t) => {
  const app = await boot(t);
  world(app);
  const old = meeting(app, 'Orion kickoff', 20);
  app.assertions.add({ kind: 'decision', text: 'Use vector tiles', noteId: old.id, origin: 'user' });
  const b = await app.briefs.build({ title: 'Orion planning', attendees: [] });
  b.project.decisions.push({ id: 'x', text: 'Orphan decision', ref: null });   // a fact with no meeting or item behind it
  let seen = '';
  const llm = { complete: async (m) => { seen = m.at(-1).content; return 'Vector tiles were chosen [1].'; } };
  await narrate(llm, b, { mayShare: (kind, id) => id !== old.id, local: false });
  assert.doesNotMatch(seen, /vector tiles/i, 'a meeting kept on this computer is not sent');
  await narrate(llm, b, { mayShare: () => true, local: false });
  assert.match(seen, /vector tiles/i);
  assert.doesNotMatch(seen, /Orphan/, 'no grant to check: not sent to a remote server');
  await narrate(llm, b, { mayShare: () => true, local: true });
  assert.match(seen, /Orphan/);
});

test('where was I: after 7+ days away, what I said last, my open items and what others did since, from facts only', async (t) => {
  const app = await boot(t);
  app.settings.update({ userName: 'Ana' });
  const { p } = world(app);
  const mine = meeting(app, 'Orion sync', 12, ['I will check the tile budget before Friday'], 'mic');
  app.assertions.add({ kind: 'commitment', text: 'Send the tile budget', owner: 'Ana', noteId: mine.id, origin: 'user' });
  assert.equal(app.projectPages.overview(p.id).whereWasI, null, 'never visited: nothing to return to');
  visited(app, p.id, 9);
  const w = app.projectPages.overview(p.id).whereWasI;
  assert.equal(w.days, 9);
  assert.match(w.said.text, /tile budget/);
  assert.equal(w.said.source.uri.startsWith(`#/note/${mine.id}`), true);
  assert.deepEqual(w.mine.map((x) => x.text), ['Send the tile budget']);
  assert.ok(w.others.some((x) => x.text === 'PR #3 Add maps' && x.source.uri));
  app.projectPages.markVisit(p.id);
  assert.equal(app.projectPages.overview(p.id).whereWasI, null, 'seen once, gone');
});

test('where was I: a recent visit, or a project with nothing to say, shows no card', async (t) => {
  const app = await boot(t);
  const p = app.projects.create({ name: 'Empty', keywords: ['emptyword'] });
  visited(app, p.id, 20);
  assert.equal(app.projectPages.overview(p.id).whereWasI, null, 'no activity, no card');
  const q = world(app).p;
  visited(app, q.id, 2);
  assert.equal(app.projectPages.overview(q.id).whereWasI, null, 'visited 2 days ago');
});
