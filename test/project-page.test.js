'use strict';
// The living project page (src/brain/project-page.js): what changed since the last visit, what is open, people, a timeline across the
// bound sources, and the optional AI status that may only restate facts it is allowed to carry.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { createApp } = require('../src/server/app');
const { tmpDir } = require('./helpers');

const fakePlatform = () => ({
  id: 'fake', session: 'test', capture: { mic: 'renderer', system: 'renderer' },
  async capabilities() { return { platform: 'fake', mic: true, systemAudio: true, paste: false, notes: [] }; },
  async listMics() { return []; }, createMicSource() { return null; }, async createSystemSource() { return null; },
  async micActivity() { return { supported: false, active: false, apps: [] }; }, async paste() { return { ok: false }; }, clipboard: null,
});
const boot = async (t) => {
  const dataDir = tmpDir('wb-ppage-');
  const app = createApp({ dataDir, platform: fakePlatform(), version: 'test' });
  t.after(() => { app.close(); fs.rmSync(dataDir, { recursive: true, force: true }); });
  await app.ready;
  await app.runner.stop();
  return app;
};
const DAY = 86_400_000;
const meeting = (app, title, daysAgo, segs = []) => {
  const at = Date.now() - daysAgo * DAY;
  const n = app.notes.create({ title, status: 'done', createdAt: at });
  if (segs.length) app.notes.addSegments(n.id, segs.map((text, i) => ({ speaker: 'them', speakerId: 's1', text, startMs: i * 6000, endMs: i * 6000 + 5000, channel: 'system' })));
  return n;
};
const world = (app) => {
  const gh = app.items.addSource({ kind: 'github', name: 'GH', config: { repos: ['acme/orion'], remote: true }, grant: { readLevel: 'all' } });
  app.items.upsert(gh.id, { externalId: 'acme/orion#1', kind: 'issue', title: 'PR #1 Add maps', text: 'x', occurredAt: Date.now() - DAY, meta: { repo: 'acme/orion', pr: true, merged: true, state: 'closed', author: 'rui', assignees: [], labels: [] } });
  app.items.upsert(gh.id, { externalId: 'acme/orion#2', kind: 'issue', title: 'PR #2 Fix tiles', text: 'x', occurredAt: Date.now() - 2 * DAY, meta: { repo: 'acme/orion', pr: true, state: 'open', author: 'eva', assignees: [], labels: ['blocked'] } });
  const sl = app.items.addSource({ kind: 'slack', name: 'Slack', config: { channels: ['orion'], remote: true }, grant: { readLevel: 'all' } });
  app.items.upsert(sl.id, { externalId: 'C1:2026-12-01', kind: 'message', title: 'orion · 2026-12-01', text: 'hi', occurredAt: Date.now() - DAY / 2, meta: { channelId: 'C1', channel: 'orion' } });
  const p = app.projects.create({ name: 'Orion' });
  app.projects.bind(p.id, { sourceId: gh.id, selector: 'acme/orion' });
  app.projects.bind(p.id, { sourceId: sl.id, selector: 'orion' });
  return { p, gh, sl };
};

test('overview: changed since the last visit, open items, people and a timeline over meetings, PRs and Slack', async (t) => {
  const app = await boot(t);
  const { p } = world(app);
  const old = meeting(app, 'Orion kickoff', 20, ['Who owns the Orion map tiles issue now?', 'Okay.']);
  const recent = meeting(app, 'Orion sync', 1, ['Who owns the Orion map tiles issue now, then?', 'Not sure.']);
  app.assertions.add({ kind: 'decision', text: 'Use vector tiles', noteId: recent.id, origin: 'user', occurredAt: Date.now() - DAY });
  app.assertions.add({ kind: 'commitment', text: 'Send the tile budget', owner: 'Rui', noteId: old.id, dueAt: Date.now() + DAY, origin: 'user' });
  const o = app.projectPages.overview(p.id);
  assert.equal(o.since.firstVisit, true);
  const types = o.changed.map((c) => c.type);
  assert.ok(types.includes('meeting') && types.includes('pr-merged') && types.includes('slack') && types.includes('decision'), types.join());
  assert.ok(!o.changed.some((c) => c.title === 'Orion kickoff'), 'older than the first window');
  assert.equal(o.open.questions.length, 1, 'asked in two meetings');
  assert.equal(o.open.questions[0].count, 2);
  assert.equal(o.open.blocked.length, 1);
  assert.equal(o.open.blocked[0].text, 'PR #2 Fix tiles');
  assert.ok(o.people.some((x) => x.name === 'rui' && x.via.includes('github')));
  assert.deepEqual(o.sourceKinds.sort(), ['github', 'meeting', 'slack']);
  assert.ok(o.timeline.every((e, i, a) => i === 0 || a[i - 1].at >= e.at), 'newest first');
  assert.ok(o.timeline.every((e) => e.uri && e.sourceKind));
});

test('"since my last visit" is stored per project and narrows what changed', async (t) => {
  const app = await boot(t);
  const { p } = world(app);
  meeting(app, 'Orion sync', 1);
  const other = app.projects.create({ name: 'Other' });
  assert.ok(app.projectPages.overview(p.id).changed.length >= 3);
  app.projectPages.markVisit(p.id);
  const again = app.projectPages.overview(p.id);
  assert.equal(again.since.firstVisit, false);
  assert.equal(again.changed.length, 0);
  assert.equal(app.projectPages.overview(other.id).since.firstVisit, true, 'another project is unaffected');
  assert.throws(() => app.projectPages.markVisit('nope'), /not found/);
});

test('a source set to read nothing leaves the timeline and the changes', async (t) => {
  const app = await boot(t);
  const { p, gh } = world(app);
  assert.ok(app.projectPages.overview(p.id).timeline.some((e) => e.sourceKind === 'github'));
  app.items.setGrant(gh.id, { readLevel: 'none' });
  const o = app.projectPages.overview(p.id);
  assert.ok(!o.timeline.some((e) => e.sourceKind === 'github'));
  assert.equal(o.open.blocked.length, 0);
});

test('a project quiet for three weeks with open promises says so', async (t) => {
  const app = await boot(t);
  const p = app.projects.create({ name: 'Orion' });
  const n = meeting(app, 'Orion old', 30, []);
  app.assertions.add({ kind: 'commitment', text: 'Orion budget', owner: 'Rui', noteId: n.id, origin: 'user' });
  assert.equal(app.projectPages.overview(p.id).quiet.open, 1);
});

test('AI status: only cited facts, private-source facts never reach a server elsewhere, and the call says which sources it carried', async (t) => {
  const app = await boot(t);
  const { p, sl } = world(app);
  app.items.setGrant(sl.id, { aiReach: 'local' });
  const m = meeting(app, 'Orion sync', 1);
  app.assertions.add({ kind: 'decision', text: 'Use vector tiles', noteId: m.id, origin: 'user', occurredAt: Date.now() - DAY });
  const seen = [];
  const llm = { complete: async (msgs, opts) => { seen.push({ msgs, opts }); const n = /^\[(\d+)\]/m.exec(msgs[1].content)[1]; return `Something happened [${n}]. Invented claim [99].`; } };
  app.settings.update({ llm: { ...app.settings.get('llm'), baseUrl: 'https://llm.example.com/v1' } });
  const r = await app.projectPages.status(p.id, llm);
  assert.ok(/\[\d+\]/.test(r.text) && !r.text.includes('[99]'));
  const prompt = seen[0].msgs[1].content;
  assert.ok(!/Slack activity/.test(prompt), 'the private Slack day stays on this computer');
  assert.equal(seen[0].opts.task, 'project-status');
  assert.ok(Array.isArray(seen[0].opts.sources));
  app.settings.update({ llm: { ...app.settings.get('llm'), baseUrl: 'http://127.0.0.1:1234/v1' } });
  await app.projectPages.status(p.id, llm);
  assert.ok(/Slack activity/.test(seen[1].msgs[1].content), 'a local server may see it');
  assert.equal(app.settings.get('projectStatus'), false, 'off by default');
});

test('fast enough: 200 meetings and 1,000 items in one project', async (t) => {
  const app = await boot(t);
  const gh = app.items.addSource({ kind: 'github', name: 'GH', config: { repos: ['acme/big'], remote: true }, grant: { readLevel: 'all' } });
  for (let i = 0; i < 1000; i++) app.items.upsert(gh.id, { externalId: `acme/big#${i}`, kind: 'issue', title: `Issue ${i} about big`, text: 'text', occurredAt: Date.now() - i * 3600_000, meta: { repo: 'acme/big', pr: i % 3 === 0, state: 'open', author: `u${i % 7}`, labels: [] } });
  const p = app.projects.create({ name: 'Big' });
  app.projects.bind(p.id, { sourceId: gh.id, selector: 'acme/big' });
  for (let i = 0; i < 200; i++) meeting(app, `Big meeting ${i}`, i % 60, [`Is the big budget approved for part ${i % 5}?`]);
  const t0 = process.hrtime.bigint();
  const o = app.projectPages.overview(p.id);
  const ms = Number(process.hrtime.bigint() - t0) / 1e6;
  console.log(`overview of 200 meetings + 1000 items: ${ms.toFixed(0)} ms`);
  assert.ok(o.timeline.length > 0);
  assert.ok(ms < 1500, `took ${ms} ms`);
});
