'use strict';
// Projects proposed in the Inbox from structure that already exists (specs/project-suggestions/spec.md). Fake vault, fake Notion
// database and fake GitHub items stand in for the real sources: only what is already stored is looked at.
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
  const dataDir = tmpDir('wb-psug-');
  const app = createApp({ dataDir, platform: fakePlatform(), version: 'test' });
  t.after(() => { app.close(); fs.rmSync(dataDir, { recursive: true, force: true }); });
  await app.ready;
  await app.runner.stop();
  return app;
};
const NOW = Date.now();
const vault = (app, files, grant = {}) => {
  const s = app.items.addSource({ kind: 'obsidian', name: 'Vault', config: { path: '/v' }, grant });
  for (const [rel, extra] of Object.entries(files)) app.items.upsert(s.id, { externalId: rel, kind: 'note', title: rel.split('/').pop(), text: `text of ${rel}`, occurredAt: NOW, meta: extra || {} });
  return s;
};
const github = (app, repo, n, grant = {}) => {
  const s = app.items.addSource({ kind: 'github', name: 'GH', config: { repos: [repo], remote: true }, grant });
  for (let i = 1; i <= n; i++) app.items.upsert(s.id, { externalId: `${repo}#${i}`, kind: 'issue', title: `Issue ${i}`, text: 'x', occurredAt: NOW - i * 86_400_000, meta: { repo } });
  return s;
};
const names = (cards) => cards.map((c) => c.name).sort();

test('a vault folder with several notes is suggested; a small or ignored one is not', async (t) => {
  const app = await boot(t);
  vault(app, { 'Atlas/a.md': {}, 'Atlas/b.md': {}, 'Atlas/c.md': {}, 'Misc/a.md': {}, 'Templates/a.md': {}, 'Templates/b.md': {}, 'Templates/c.md': {}, 'root.md': {} });
  const s = app.projectSuggestions.list();
  assert.deepEqual(names(s), ['Atlas']);
  assert.deepEqual(s[0].bindings.map((b) => [b.kind, b.selector]), [['folder', 'Atlas']]);
  assert.deepEqual(s[0].keywords, ['Atlas']);
  assert.equal(s[0].notes, 3);
});

test('a note typed project or tagged #project is suggested by its title', async (t) => {
  const app = await boot(t);
  vault(app, { 'x/Orion.md': { fmType: 'project' }, 'y/Vega.md': { tags: ['project'] }, 'z/Plain.md': { tags: ['idea'] } });
  assert.deepEqual(names(app.projectSuggestions.list()), ['Orion', 'Vega']);
});

test('a Notion database of projects offers its open rows; a tasks database does not', async (t) => {
  const app = await boot(t);
  const p = app.items.addSource({ kind: 'notion-db', name: 'Projects', config: { databaseId: 'd', role: 'projects', remote: true } });
  app.items.upsert(p.id, { externalId: 'r1', kind: 'database-row', title: 'Beacon', meta: { role: 'projects', open: true } });
  app.items.upsert(p.id, { externalId: 'r2', kind: 'database-row', title: 'Old thing', meta: { role: 'projects', open: false } });
  const tk = app.items.addSource({ kind: 'notion-db', name: 'Tasks', config: { databaseId: 'e', role: 'tasks', remote: true } });
  app.items.upsert(tk.id, { externalId: 'r3', kind: 'database-row', title: 'Write', meta: { role: 'tasks', open: true } });
  assert.deepEqual(names(app.projectSuggestions.list()), ['Beacon']);
});

test('a repository with recent activity is suggested; a quiet one is not', async (t) => {
  const app = await boot(t);
  github(app, 'acme/atlas', 4);
  github(app, 'acme/dusty', 2);
  const s = app.projectSuggestions.list();
  assert.deepEqual(names(s), ['atlas']);
  assert.deepEqual(s[0].bindings.map((b) => [b.kind, b.selector]), [['repo', 'acme/atlas']]);
});

test('vault folder "Atlas" and repo acme/atlas are offered as one, with both bindings', async (t) => {
  const app = await boot(t);
  vault(app, { 'Atlas/a.md': {}, 'Atlas/b.md': {}, 'Atlas/c.md': {} });
  github(app, 'acme/atlas', 3);
  const s = app.projectSuggestions.list();
  assert.equal(s.length, 1);
  assert.deepEqual(s[0].bindings.map((b) => b.kind).sort(), ['folder', 'repo']);
  assert.equal(s[0].origins.length, 2);
  assert.equal(s[0].notes, 6);
});

test('accepting creates the project with its bindings and it is not offered again; dismissing is remembered; an existing project is not offered', async (t) => {
  const app = await boot(t);
  vault(app, { 'Atlas/a.md': {}, 'Atlas/b.md': {}, 'Atlas/c.md': {}, 'Beta/a.md': {}, 'Beta/b.md': {}, 'Beta/c.md': {}, 'Gamma/a.md': {}, 'Gamma/b.md': {}, 'Gamma/c.md': {} });
  app.projects.create({ name: 'gamma' });
  assert.deepEqual(names(app.projectSuggestions.list()), ['Atlas', 'Beta']);
  const p = app.projectSuggestions.accept('atlas', { name: 'Atlas 2', keywords: ['atlas', 'maps'] });
  assert.equal(p.name, 'Atlas 2');
  assert.deepEqual(p.keywords, ['atlas', 'maps']);
  assert.equal(app.projects.bindings(p.id).length, 1);
  app.projectSuggestions.dismiss('beta');
  assert.deepEqual(app.projectSuggestions.list(), []);
  assert.throws(() => app.projectSuggestions.accept('nope'), /no longer/);
});

test('sources that may not be read, or that are paused, suggest nothing; at most five are shown, in the Inbox, calmly', async (t) => {
  const app = await boot(t);
  vault(app, { 'Hidden/a.md': {}, 'Hidden/b.md': {}, 'Hidden/c.md': {} }, { readLevel: 'none' });
  assert.deepEqual(app.projectSuggestions.list(), []);
  const files = {}; for (const n of ['A', 'B', 'C', 'D', 'E', 'F', 'G']) for (const f of ['1', '2', '3']) files[`${n}x/${f}.md`] = {};
  vault(app, files);
  assert.equal(app.projectSuggestions.list().length, 5);
  const cards = app.inbox.cards().filter((c) => c.type === 'project-suggestion');
  assert.equal(cards.length, 5);
  assert.equal(app.inbox.counts().projectSuggestions, 5);
});
