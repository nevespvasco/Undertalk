'use strict';
// Ideas into an Obsidian vault (specs/idea-obsidian-export/spec.md, docs/adr/0009-ideas-to-obsidian.md): one Markdown note per idea in the
// folder the person chose, with YAML frontmatter and [[links]], updated in place; off until switched on; only where the idea's source
// allows; "keep up to date" only for the person's own words. All on a temporary vault folder.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createApp } = require('../src/server/app');
const { createServer } = require('../src/server/http');
const { parseFrontmatter } = require('../src/integrations/obsidian');
const { END } = require('../src/integrations/ideas-export');
const { tmpDir, ROOT } = require('./helpers');

const fakePlatform = () => ({
  id: 'fake', session: 'test', capture: { mic: 'renderer', system: 'renderer' },
  async capabilities() { return { platform: 'fake', mic: true, systemAudio: true, paste: false, notes: [] }; },
  async listMics() { return []; }, createMicSource() { return null; }, async createSystemSource() { return null; },
  async micActivity() { return { supported: false, active: false, apps: [] }; }, async paste() { return { ok: false }; }, clipboard: null,
});
const DAY = 86_400_000;
const T0 = Date.parse('2026-11-20T10:00:00Z');

async function boot(t, obsidian = {}) {
  const dataDir = tmpDir('wb-ideaobs-'), vault = tmpDir('wb-vault-');
  fs.mkdirSync(path.join(vault, '.obsidian'));
  const app = createApp({ dataDir, platform: fakePlatform(), version: 'test' });
  t.after(() => { app.close(); fs.rmSync(dataDir, { recursive: true, force: true }); fs.rmSync(vault, { recursive: true, force: true }); });
  await app.ready;
  await app.runner.stop();
  app.settings.update({ obsidian: { ...app.settings.get('obsidian'), vaultPath: vault, ...obsidian } });
  return { app, vault };
}
const ON = { ideasExport: true, ideasFolder: 'Ideas' };
const read = (vault, rel) => fs.readFileSync(path.join(vault, rel), 'utf8');
const files = (vault, dir = 'Ideas') => (fs.existsSync(path.join(vault, dir)) ? fs.readdirSync(path.join(vault, dir)).filter((f) => f.endsWith('.md')) : []);

test('writing into the vault is off by default, needs a chosen folder, and never leaves the vault', async (t) => {
  const { app, vault } = await boot(t);
  const i = app.ideas.add({ text: 'Offline mode' });
  assert.deepEqual([app.settings.get('obsidian').ideasExport, app.settings.get('obsidian').ideasFolder, app.settings.get('obsidian').ideasAuto], [false, '', false]);
  assert.throws(() => app.integrations.exportIdeas({ ids: [i.id] }), (e) => e.status === 403 && /off/.test(e.message));
  app.settings.update({ obsidian: { ...app.settings.get('obsidian'), ideasExport: true } });
  assert.throws(() => app.integrations.exportIdeas({ ids: [i.id] }), (e) => e.status === 412 && /folder/.test(e.message));
  for (const bad of ['../outside', 'C:\\Windows']) {
    app.settings.update({ obsidian: { ...app.settings.get('obsidian'), ideasFolder: bad } });
    assert.throws(() => app.integrations.exportIdeas({ ids: [i.id] }), /inside the vault/, bad);
  }
  assert.deepEqual(fs.readdirSync(vault), ['.obsidian'], 'nothing was written');
  app.settings.update({ obsidian: { ...app.settings.get('obsidian'), vaultPath: '' } });
  assert.throws(() => app.integrations.exportIdeas({ ids: [i.id] }), (e) => e.status === 412);
});

test('an idea becomes a note with frontmatter and links to its project, topic, person, group and earlier meetings', async (t) => {
  const { app, vault } = await boot(t, ON);
  app.ideas.now = () => T0;
  const p = app.projects.create({ name: 'Atlas', keywords: ['atlas'] });
  app.db.prepare("INSERT INTO topics (id, name, key, created_at, updated_at) VALUES ('tp1', 'Offline mode', 'offline mode', ?, ?)").run(T0, T0);
  const topicId = { id: 'tp1', name: 'Offline mode' };
  const ana = app.knowledge.entities.resolve({ name: 'Ana Silva', account: 'slack:T1:U2' });
  const earlier = app.ideas.add({ text: 'An offline mode' });
  app.ideas.now = () => T0 + 5 * DAY;
  const src = app.items.addSource({ kind: 'slack', name: 'Slack', mode: 'copy', sensitivity: 'normal', config: { remote: true }, grant: { readLevel: 'part', aiReach: 'any' } });
  const idea = app.ideas.addFromSource({ text: 'Offline mode for the recorder\nso it works on trains', origin: 'slack', ref: 'slack:s:C1:1', sourceId: src.id, uri: 'https://acme.slack.com/archives/C1/p1', label: '#atlas', context: 'Rui: sync is slow', personId: ana }).idea;
  app.ideas.update(idea.id, { projectId: p.id, topicId: topicId.id });
  app.ideas.accept({ ideaIds: [earlier.id, idea.id], title: 'Offline' });
  const n = app.notes.create({ title: 'Roadmap review', body: 'We discussed an offline mode for the recorder', createdAt: T0 - 2 * DAY, startedAt: T0 - 2 * DAY });
  assert.ok(n.id);

  const r = app.integrations.exportIdeas({ ids: [earlier.id, idea.id] });
  assert.equal(r.exported.length, 2);
  assert.deepEqual(files(vault).length, 2);
  const rel = r.exported.find((x) => x.id === idea.id).relPath;
  assert.match(rel, /^Ideas\/2026-11-25 Offline mode for the recorder\.md$/);
  const md = read(vault, rel);
  const { data, body } = parseFrontmatter(md);
  assert.equal(data.title, 'Offline mode for the recorder');
  assert.equal(data.created, '2026-11-25T10:00:00.000Z');
  assert.equal(data.origin, 'slack');
  assert.equal(data.status, 'open');
  assert.deepEqual(data.projects, ['[[Atlas]]']);
  assert.deepEqual(data.topics, [`[[${topicId.name}]]`]);
  assert.deepEqual(data.people, ['[[Ana Silva]]']);
  assert.equal(data.undertalk_idea_id, idea.id);
  assert.match(body, /Offline mode for the recorder\nso it works on trains/);
  assert.match(body, /Source: \[Slack #atlas\]\(https:\/\/acme\.slack\.com\/archives\/C1\/p1\)/);
  assert.match(body, /Written by \[\[Ana Silva\]\]/);
  assert.match(body, /> Rui: sync is slow/, 'the thread it was in');
  assert.match(body, /## Came up before\n\n- \[\[2026-11-20 An offline mode\]\] \(2026-11-20\)\n- \[\[2026-11-18 Roadmap review\]\]/, 'the earlier idea of its group and the earlier meeting');
  assert.ok(md.trimEnd().endsWith(END));
  assert.equal(parseFrontmatter(read(vault, r.exported.find((x) => x.id === earlier.id).relPath)).data.status, 'open');
});

test('exporting again updates the same file, even after the idea is retitled; what you wrote below the marker is kept', async (t) => {
  const { app, vault } = await boot(t, ON);
  app.ideas.now = () => T0;
  const i = app.ideas.add({ text: 'Offline mode' });
  const first = app.integrations.exportIdeas({ ids: [i.id] }).exported[0];
  assert.deepEqual(files(vault), ['2020-11-20 Offline mode.md'.replace('2020', '2026')]);
  fs.appendFileSync(path.join(vault, first.relPath), '\nMy own thoughts about this.\n');
  app.ideas.update(i.id, { text: 'Offline mode, properly' });
  app.ideas.promote(i.id, { to: 'task' });
  const again = app.integrations.exportIdeas({ ids: [i.id] }).exported[0];
  assert.equal(again.relPath, first.relPath, 'the same note, not a duplicate');
  assert.equal(files(vault).length, 1);
  const md = read(vault, first.relPath);
  assert.equal(parseFrontmatter(md).data.title, 'Offline mode, properly');
  assert.equal(parseFrontmatter(md).data.status, 'promoted');
  assert.match(md, /My own thoughts about this\./);
  assert.equal(md.split(END).length, 2, 'one marker');
  // a note that is not ours with the same name is never overwritten
  const j = app.ideas.add({ text: 'Offline mode' });
  fs.writeFileSync(path.join(vault, 'Ideas', '2026-11-20 Offline mode (2).md'), 'mine, not undertalk');
  const second = app.integrations.exportIdeas({ ids: [j.id] }).exported[0];
  assert.equal(second.relPath, 'Ideas/2026-11-20 Offline mode (3).md');
  assert.equal(read(vault, 'Ideas/2026-11-20 Offline mode (2).md'), 'mine, not undertalk');
  // "all": every open and promoted idea; archived ones are left out
  const k = app.ideas.add({ text: 'Dark theme' });
  app.ideas.update(k.id, { status: 'dropped' });
  const all = app.integrations.exportIdeas({ all: true });
  assert.equal(all.exported.length, 2);
  assert.equal(files(vault).length, 3);
});

test('an idea follows the grant of its source: a private Slack source keeps it out of the vault until it allows export', async (t) => {
  const { app, vault } = await boot(t, ON);
  const src = app.items.addSource({ kind: 'slack', name: 'Slack', mode: 'copy', sensitivity: 'private', config: { remote: true }, grant: { readLevel: 'part' } });
  const i = app.ideas.addFromSource({ text: 'From a private channel', origin: 'slack', ref: 'slack:s:C1:1', sourceId: src.id }).idea;
  const own = app.ideas.add({ text: 'My own idea' });
  assert.throws(() => app.integrations.exportIdeas({ ids: [i.id] }), (e) => e.status === 403 && /keep on this computer/.test(e.message));
  const all = app.integrations.exportIdeas({ all: true });
  assert.deepEqual(all.exported.map((x) => x.id), [own.id]);
  assert.equal(all.skipped.length, 1);
  assert.deepEqual(files(vault).length, 1);
  app.items.setGrant(src.id, { aiReach: 'any' });
  assert.equal(app.integrations.exportIdeas({ ids: [i.id] }).exported.length, 1);
  app.items.setGrant(src.id, { filter: { never: { keywords: ['private'] } } });
  assert.throws(() => app.integrations.exportIdeas({ ids: [i.id] }), /no longer allows/);
  app.items.removeSource(src.id);
  assert.throws(() => app.integrations.exportIdeas({ ids: [i.id] }), /source is gone/);
});

test('keep up to date: your own ideas follow your edits; others wait for you; off means nothing is written', async (t) => {
  const { app, vault } = await boot(t, ON);
  const settle = () => new Promise((r) => setTimeout(r, 60));
  const a = app.ideas.add({ text: 'Typed idea' });
  await settle();
  assert.deepEqual(files(vault), [], 'auto is off: nothing is written');
  app.settings.update({ obsidian: { ...app.settings.get('obsidian'), ideasAuto: true } });
  app.ideas.add({ text: 'Spoken idea', origin: 'voice' });
  await settle();
  assert.equal(files(vault).length, 1, 'a new idea of your own is written');
  app.ideas.update(a.id, { text: 'Typed idea, edited' });
  await settle();
  assert.equal(files(vault).length, 2);
  const src = app.items.addSource({ kind: 'slack', name: 'Slack', mode: 'copy', sensitivity: 'normal', config: { remote: true }, grant: { readLevel: 'part', aiReach: 'any' } });
  app.ideas.addFromSource({ text: 'From Slack', origin: 'slack', ref: 'slack:s:C1:9', sourceId: src.id });
  app.ideas.add({ text: 'From a meeting line', origin: 'meeting' });
  await settle();
  assert.equal(files(vault).length, 2, 'what is not in your own words is not written by itself (export it yourself)');
  const failed = [];
  app.bus.subscribe((e) => { if (e.type === 'export.failed') failed.push(e); });
  await settle();
  assert.deepEqual(failed, [], 'and that is not an error');
  // the master switch stops it again
  app.settings.update({ obsidian: { ...app.settings.get('obsidian'), ideasExport: false } });
  app.ideas.add({ text: 'After switching off' });
  await settle();
  assert.equal(files(vault).length, 2);
});

test('the API: export some or all ideas, with the reason for each one left out', async (t) => {
  const { app, vault } = await boot(t, ON);
  const srv = createServer(app, { uiDir: path.join(ROOT, 'ui') });
  const { url, token } = await srv.listen(0);
  t.after(() => srv.close());
  const call = async (method, p, body) => { const r = await fetch(url + p, { method, headers: { 'x-wb-token': token, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }); return { status: r.status, body: await r.json().catch(() => null) }; };
  const a = app.ideas.add({ text: 'One' }), b = app.ideas.add({ text: 'Two' });
  const some = await call('POST', '/api/ideas/export', { ids: [a.id] });
  assert.equal(some.body.exported.length, 1);
  assert.equal(files(vault).length, 1);
  const all = await call('POST', '/api/ideas/export', { all: true });
  assert.equal(all.body.exported.length, 2);
  assert.equal((await call('POST', '/api/ideas/export', { ids: ['nope'] })).status, 404);
  app.settings.update({ obsidian: { ...app.settings.get('obsidian'), ideasExport: false } });
  assert.equal((await call('POST', '/api/ideas/export', { ids: [b.id] })).status, 403);
});
