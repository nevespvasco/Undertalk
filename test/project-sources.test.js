'use strict';
// A project can be bound to where its work lives (docs/adr/0003-project-sources.md): a binding is only a pointer.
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
  const dataDir = tmpDir('wb-psrc-');
  const app = createApp({ dataDir, platform: fakePlatform(), version: 'test' });
  t.after(() => { app.close(); fs.rmSync(dataDir, { recursive: true, force: true }); });
  await app.ready;
  await app.runner.stop();
  return app;
};
const slack = (app) => {
  const s = app.items.addSource({ kind: 'slack', name: 'Work', config: { channels: ['general'] } });
  app.items.upsert(s.id, { externalId: 'C1:2026-11-01', kind: 'message', title: 'general · day', text: 'hello', meta: { channelId: 'C1', channel: 'general' } });
  app.items.upsert(s.id, { externalId: 'C2:2026-11-01', kind: 'message', title: 'random · day', text: 'lunch', meta: { channelId: 'C2', channel: 'random' } });
  return s;
};
const titles = (docs) => docs.map((d) => d.title).sort();

test('characterization: members() with no bindings is words and space only, and every doc says it matched by words', async (t) => {
  const app = await boot(t);
  const s = app.items.addSource({ kind: 'folder', name: 'V', config: { path: '/x' } });
  app.items.upsert(s.id, { externalId: 'o.md', title: 'Orion notes', text: 'Orion launch date.' });
  app.items.upsert(s.id, { externalId: 'z.md', title: 'Other', text: 'Nothing.' });
  const p = app.projects.create({ name: 'Orion' });
  const page = app.projects.page(p.id);
  assert.deepEqual(titles(page.docs), ['Orion notes']);
  assert.equal(page.docs[0].matchedBy, 'words');
  assert.deepEqual(page.bindings, []);
});

test('a Slack channel binding brings that channel\'s items, marked bound, and only that channel', async (t) => {
  const app = await boot(t);
  const s = slack(app);
  const p = app.projects.create({ name: 'Zeta' });
  const b = app.projects.bind(p.id, { sourceId: s.id, selector: 'C1' });
  assert.equal(b.kind, 'slack');
  const page = app.projects.page(p.id);
  assert.deepEqual(titles(page.docs), ['general · day']);
  assert.equal(page.docs[0].matchedBy, 'binding');
  assert.equal(page.bindings.length, 1);
});

test('a bound item that the words also match is listed once, as bound', async (t) => {
  const app = await boot(t);
  const s = slack(app);
  const p = app.projects.create({ name: 'general' });
  app.projects.bind(p.id, { sourceId: s.id, selector: 'C1' });
  const docs = app.projects.members(app.projects.get(p.id)).docs;
  assert.equal(docs.length, 1);
  assert.equal(docs[0].matchedBy, 'binding');
});

test('repository, folder, Notion page and Linear team bindings each match their own items', async (t) => {
  const app = await boot(t);
  const gh = app.items.addSource({ kind: 'github', name: 'GH', config: { repos: ['me/app', 'me/other'] } });
  app.items.upsert(gh.id, { externalId: 'me/app#1', kind: 'issue', title: 'App bug', text: 'x' });
  app.items.upsert(gh.id, { externalId: 'me/other#1', kind: 'issue', title: 'Other bug', text: 'y' });
  app.items.upsert(gh.id, { externalId: 'me/app2#1', kind: 'issue', title: 'App2 bug', text: 'z' });
  const f = app.items.addSource({ kind: 'folder', name: 'Vault', config: { path: '/v' } });
  app.items.upsert(f.id, { externalId: 'Atlas/plan.md', title: 'Plan', text: 'p' });
  app.items.upsert(f.id, { externalId: 'AtlasX/no.md', title: 'No', text: 'n' });
  app.items.upsert(f.id, { externalId: 'Home/x.md', title: 'Home', text: 'h' });
  const p = app.projects.create({ name: 'Unrelated words' });
  app.projects.bind(p.id, { sourceId: gh.id, selector: 'me/app' });
  app.projects.bind(p.id, { sourceId: f.id, selector: 'Atlas' });
  assert.deepEqual(titles(app.projects.page(p.id).docs), ['App bug', 'Plan']);

  const notion = app.items.ensureSource('notion', { name: 'Notion' });
  const linear = app.items.ensureSource('linear', { name: 'Linear' });
  const n1 = app.notes.create({ title: 'Page A', status: 'done' }), n2 = app.notes.create({ title: 'Page B', status: 'done' }), n3 = app.notes.create({ title: 'ENG-1 thing', status: 'done' }), n4 = app.notes.create({ title: 'ENGX-1 thing', status: 'done' });
  for (const [n, src, ref] of [[n1, notion, 'pg1'], [n2, notion, 'pg2'], [n3, linear, 'ENG-1'], [n4, linear, 'ENGX-1']]) {
    app.items.upsert(src.id, { externalId: `note:${n.id}`, kind: 'meeting', title: n.title, noteId: n.id, meta: { ref } });
    app.db.prepare('UPDATE notes SET source = ?, source_ref = ? WHERE id = ?').run(src.kind, ref, n.id);
  }
  const q = app.projects.create({ name: 'Elsewhere' });
  app.projects.bind(q.id, { sourceId: notion.id, selector: 'pg1' });
  app.projects.bind(q.id, { sourceId: linear.id, selector: 'ENG' });
  assert.deepEqual(app.projects.page(q.id).meetings.map((m) => m.title).sort(), ['ENG-1 thing', 'Page A']);
  assert.ok(app.projects.page(q.id).meetings.every((m) => m.matchedBy === 'binding'));
});

test('binding validates: unknown source, empty or odd selectors, a source kind that cannot be bound, and duplicates', async (t) => {
  const app = await boot(t);
  const s = slack(app), gh = app.items.addSource({ kind: 'github', name: 'GH', config: { repos: ['me/app'] } });
  const mail = app.items.addSource({ kind: 'imap', name: 'Mail', config: {} });
  const p = app.projects.create({ name: 'P' });
  assert.throws(() => app.projects.bind(p.id, { sourceId: 'nope', selector: 'C1' }), /source/i);
  assert.throws(() => app.projects.bind(p.id, { sourceId: s.id, selector: ' ' }), /channel/i);
  assert.throws(() => app.projects.bind(p.id, { sourceId: gh.id, selector: 'not a repo' }), /owner\/name/);
  assert.throws(() => app.projects.bind(p.id, { sourceId: mail.id, selector: 'x' }), /cannot be bound/);
  assert.throws(() => app.projects.bind('missing', { sourceId: s.id, selector: 'C1' }), /not found/);
  app.projects.bind(p.id, { sourceId: s.id, selector: 'C1' });
  assert.throws(() => app.projects.bind(p.id, { sourceId: s.id, selector: 'C1' }), /already/);
  const f = app.items.addSource({ kind: 'folder', name: 'V', config: { path: '/v' } });
  assert.throws(() => app.projects.bind(p.id, { sourceId: f.id, selector: '../etc' }), /inside/);
});

test('a binding never widens a grant: items the source did not keep are not there, and narrowing the source empties the project', async (t) => {
  const app = await boot(t);
  const s = slack(app);
  const p = app.projects.create({ name: 'Zeta' });
  app.projects.bind(p.id, { sourceId: s.id, selector: 'C1' });
  assert.equal(app.projects.page(p.id).docs.length, 1);
  const before = JSON.stringify(app.items.grant(s.id));
  app.projects.bind(p.id, { sourceId: s.id, selector: 'C2' });
  assert.equal(JSON.stringify(app.items.grant(s.id)), before, 'bind did not touch the grant');
  app.db.prepare("UPDATE items SET deleted_at = 1 WHERE source_id = ?").run(s.id);   // what narrowing to "none" does to the items
  assert.equal(app.projects.page(p.id).docs.length, 0);
  assert.equal(app.projects.page(p.id).bindings.length, 2, 'the pointers stay; they point at nothing for now');
});

test('removing a source drops its bindings quietly; removing a binding or a project deletes nothing else', async (t) => {
  const app = await boot(t);
  const s = slack(app);
  const p = app.projects.create({ name: 'Zeta' });
  const b = app.projects.bind(p.id, { sourceId: s.id, selector: 'C1' });
  assert.equal(app.projects.unbind(p.id, b.id), true);
  assert.equal(app.projects.unbind(p.id, b.id), false);
  assert.equal(app.items.list({ sourceId: s.id }).length, 2, 'items stay');
  app.projects.bind(p.id, { sourceId: s.id, selector: 'C1' });
  app.items.removeSource(s.id);
  assert.deepEqual(app.projects.page(p.id).bindings, []);
  assert.ok(app.projects.get(p.id));
  const s2 = slack(app);
  app.projects.bind(p.id, { sourceId: s2.id, selector: 'C1' });
  app.projects.remove(p.id);
  assert.equal(app.items.list({ sourceId: s2.id }).length, 2, 'deleting the project deletes no item');
  assert.equal(app.db.prepare('SELECT COUNT(*) n FROM project_bindings').get().n, 0);
});

test('the summary counts bound documents and the project API routes work', async (t) => {
  const app = await boot(t);
  const s = slack(app);
  const p = app.projects.create({ name: 'Zeta' });
  app.projects.bind(p.id, { sourceId: s.id, selector: 'C1' });
  assert.equal(app.projects.summary()[0].docs, 1);
});

test('the API: bind, list, project page shows bound items, unbind, and refuses what it should', async (t) => {
  const path = require('node:path');
  const { createServer } = require('../src/server/http');
  const app = await boot(t);
  const s = slack(app);
  const srv = createServer(app, { uiDir: path.join(__dirname, '..', 'ui') });
  const { port, token } = await srv.listen(0);
  t.after(() => srv.close());
  const call = async (method, p, body) => { const r = await fetch(`http://127.0.0.1:${port}${p}`, { method, headers: { Cookie: `wb_token=${token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined }); return { status: r.status, body: await r.json().catch(() => null) }; };
  const p = (await call('POST', '/api/projects', { name: 'Zeta' })).body;
  const b = await call('POST', `/api/projects/${p.id}/bindings`, { sourceId: s.id, selector: 'C1' });
  assert.equal(b.status, 200);
  assert.equal((await call('POST', `/api/projects/${p.id}/bindings`, { sourceId: s.id, selector: 'C1' })).status, 409);
  assert.equal((await call('POST', `/api/projects/${p.id}/bindings`, { sourceId: 'nope', selector: 'C1' })).status, 404);
  assert.equal((await call('GET', `/api/projects/${p.id}/bindings`)).body.length, 1);
  assert.equal((await call('GET', `/api/projects/${p.id}`)).body.docs[0].matchedBy, 'binding');
  assert.equal((await call('DELETE', `/api/projects/${p.id}/bindings/${b.body.id}`)).status, 200);
  assert.equal((await call('DELETE', `/api/projects/${p.id}/bindings/${b.body.id}`)).status, 404);
  assert.equal((await call('GET', '/api/projects/nope/bindings')).status, 404);
});
