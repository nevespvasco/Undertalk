'use strict';
// Keep a project note up to date in Obsidian or Notion (specs/project-note/spec.md, docs/adr/0008-writes-outside-the-app.md): a marked
// block only, proposed with the exact change, off by default per project and per source, nothing private to Notion. Notion is a fake.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { open } = require('../src/core/db');
const { ItemStore } = require('../src/items/store');
const { Projects } = require('../src/brain/projects');
const { Actions } = require('../src/brain/actions');
const { AccessLog } = require('../src/access/log');
const { can, grantColumns } = require('../src/access/grants');
const { applyBlock, readBlock, START, END, renderBlock, lineDiff } = require('../src/brain/project-note');
const { HANDLERS } = require('../src/brain/actions-projectnote');
const { NotionClient } = require('../src/integrations/notion');
const { slugFileName } = require('../src/integrations/format');
const { tmpDir } = require('./helpers');

const NOW = new Date(2026, 11, 2, 10, 0, 0).getTime();

// ---- the block, byte for byte ----
test('only the marked block changes; everything around it stays the same bytes, whatever the line endings', () => {
  const block = ['## Undertalk · Atlas', '', '- one'];
  const crlf = '﻿---\r\ntitle: Atlas\r\n---\r\nMy own words.\r\n\r\n' + START + '\r\nold\r\n' + END + '\r\n\r\nAfter, with a trailing space \r\nlast line no newline';
  const out = applyBlock(crlf, block);
  assert.equal(out, '﻿---\r\ntitle: Atlas\r\n---\r\nMy own words.\r\n\r\n' + START + '\r\n## Undertalk · Atlas\r\n\r\n- one\r\n' + END + '\r\n\r\nAfter, with a trailing space \r\nlast line no newline');
  const lf = 'Intro\n' + START + '\nold\n' + END + '\nOutro\n';
  assert.equal(applyBlock(lf, block), 'Intro\n' + START + '\n## Undertalk · Atlas\n\n- one\n' + END + '\nOutro\n');
  assert.equal(applyBlock(applyBlock(lf, block), block), applyBlock(lf, block), 'idempotent');
});

test('no block yet: it goes at the end, after a blank line, and nothing before it moves; removing it restores the note', () => {
  const note = '# Atlas\n\nMy notes\n';
  const withBlock = applyBlock(note, ['x']);
  assert.equal(withBlock, `# Atlas\n\nMy notes\n\n${START}\nx\n${END}\n`);
  assert.equal(applyBlock(withBlock, null), note);
  assert.equal(applyBlock('no newline', ['x']), `no newline\n\n${START}\nx\n${END}\n`);
  assert.deepEqual(readBlock(withBlock), ['x']);
  assert.equal(readBlock(note), null);
});

test('a damaged marker (one without the other, two blocks) is refused instead of guessed at', () => {
  assert.throws(() => applyBlock(`a\n${START}\nx\n`, ['y']), /marker/);
  assert.throws(() => applyBlock(`${END}\n${START}\n`, ['y']), /marker/);
  assert.throws(() => applyBlock(`${START}\n${END}\n${START}\n${END}\n`, ['y']), /more than one/);
});

test('lineDiff shows what was removed and what was added', () => {
  assert.equal(lineDiff(['a', 'b', 'c'], ['a', 'x', 'c']), '  a\n- b\n+ x\n  c');
  assert.equal(lineDiff(null, ['a']), '+ a');
  assert.equal(lineDiff(['a'], []), '- a');
});

// ---- the world ----
function world({ vaultActions = ['vault.projectNote'], notionActions = ['notion.projectNote'], privateMeeting = false } = {}) {
  const db = open(':memory:');
  const items = new ItemStore(db);
  const root = tmpDir('wb-pnote-');
  fs.mkdirSync(path.join(root, 'Meetings'), { recursive: true });
  const vault = items.addSource({ kind: 'obsidian', name: 'Vault', config: { path: root }, grant: { actions: vaultActions } });
  const notion = items.addSource({ kind: 'notion', name: 'Notion', config: {}, grant: { actions: notionActions, aiReach: 'any' } });
  const notes = {
    list: () => [], search: () => [{ note: { id: 'n1', title: 'Kickoff', startedAt: new Date(2026, 10, 30, 9).getTime(), createdAt: 1 } }, { note: { id: 'n2', title: 'Secret call', startedAt: new Date(2026, 10, 29, 9).getTime(), createdAt: 1 } }],
    get: (id) => ({ id, title: id === 'n1' ? 'Kickoff' : 'Secret call', startedAt: new Date(2026, 10, 30, 9).getTime(), createdAt: 1 }),
  };
  const dec = [{ id: 'd1', noteId: 'n1', text: 'Ship in January', kind: 'decision', state: 'accepted' }, { id: 'd2', noteId: 'n2', text: 'Fire the vendor', kind: 'decision', state: 'accepted' }];
  const pro = [{ id: 'p1', noteId: 'n1', text: 'Send the contract', owner: { name: 'Ana' }, dueText: 'Friday', kind: 'commitment', state: 'accepted' }, { id: 'p2', noteId: 'n2', text: 'Pay the vendor', owner: { name: 'Rui' }, kind: 'commitment', state: 'accepted' }];
  const assertions = { list: ({ kind }) => (kind === 'decision' ? dec : pro) };
  const projects = new Projects({ db, notes, items, assertions, now: () => NOW });
  const project = projects.create({ name: 'Atlas', keywords: ['atlas'] });
  const log = new AccessLog(db);
  // fake Notion: a page with some blocks of its own; our callout is added to it
  const store = { blocks: { page1: { id: 'page1', type: 'page', children: ['mine'] }, mine: { id: 'mine', type: 'paragraph', paragraph: { rich_text: [{ type: 'text', text: { content: 'My own paragraph' }, plain_text: 'My own paragraph' }] }, children: [] } }, calls: [] };
  let seq = 0;
  const fake = async (url, { method, body }) => {
    const u = new URL(url); const p = u.pathname.replace(/^\/v1/, ''); const b = body ? JSON.parse(body) : null;
    store.calls.push(`${method} ${p}`);
    const json = (o, status = 200) => ({ ok: status < 400, status, headers: { get: () => null }, json: async () => o });
    let m;
    if ((m = /^\/blocks\/([^/]+)\/children$/.exec(p))) {
      const par = store.blocks[m[1]]; if (!par) return json({ message: 'not found' }, 404);
      if (method === 'GET') return json({ results: par.children.map((id) => ({ ...store.blocks[id], has_children: store.blocks[id].children.length > 0 })), has_more: false });
      const made = [];
      const add = (bl, parent) => { const id = `b${++seq}`; const kids = bl[bl.type]?.children || []; const copy = { ...bl, id, children: [] }; if (copy[bl.type]) { copy[bl.type] = { ...bl[bl.type] }; delete copy[bl.type].children; } store.blocks[id] = copy; parent.children.push(id); for (const k of kids) add(k, copy); return copy; };
      for (const bl of b.children) made.push(add(bl, par));
      return json({ results: made.map((x) => ({ id: x.id, type: x.type })) });
    }
    if ((m = /^\/blocks\/([^/]+)$/.exec(p))) {
      const bl = store.blocks[m[1]];
      if (!bl) return json({ message: 'not found' }, 404);
      if (method === 'GET') return json({ ...bl, has_children: bl.children.length > 0 });
      if (method === 'DELETE') { const rm = (id) => { for (const c of store.blocks[id].children) rm(c); delete store.blocks[id]; }; for (const pb of Object.values(store.blocks)) pb.children = pb.children.filter((c) => c !== m[1]); rm(m[1]); return json({ id: m[1], archived: true }); }
    }
    return json({ message: `no route ${method} ${p}` }, 404);
  };
  const integrations = { notion: () => new NotionClient({ token: 't', fetchImpl: fake, baseUrl: 'http://x/v1' }) };
  const shareable = (noteId) => !(privateMeeting && noteId === 'n2');
  const deps = { items, projects, integrations, shareable, now: () => NOW, settings: { get: (k) => (k === 'obsidian' ? { vaultPath: root, folder: 'Meetings' } : k === 'notion' ? { token: 't' } : {}) }, rescan: () => {} };
  const allowed = (kind, args) => { const s = items.source(args.sourceId); return !!s && can(s, `action.${kind}`); };
  const acts = new Actions({ db, handlers: HANDLERS, deps, allowed, onRun: ({ kind, args, ok, error, detail }) => log.add({ sourceId: args?.sourceId, op: 'action.run', detail: `${kind} ${ok ? 'done' : `failed: ${error}`}${detail ? `: ${detail}` : ''}` }) });
  return { db, items, root, vault, notion, projects, project, acts, log, store, deps, abs: (rel) => path.join(root, rel) };
}

test('off by default: a project with no note target, or a source without the grant, proposes nothing', () => {
  const w = world({ vaultActions: [] });
  assert.throws(() => w.acts.propose('vault.projectNote', { projectId: w.project.id }), /Choose where/);
  w.projects.setNote(w.project.id, { target: 'obsidian', sourceId: w.vault.id, path: 'Projects/Atlas.md' });
  assert.throws(() => w.acts.propose('vault.projectNote', { projectId: w.project.id }), (e) => e.status === 403);
  assert.equal(fs.existsSync(w.abs('Projects/Atlas.md')), false);
  assert.equal(w.projects.note(w.project.id).target, 'obsidian');
  w.projects.clearNote(w.project.id);
  assert.equal(w.projects.note(w.project.id), null);
});

test('Obsidian, new note: the proposal shows the whole block and the file name; approving creates it; the access log has no words', async () => {
  const w = world();
  fs.writeFileSync(w.abs('Meetings/2026-11-30 Kickoff.md'), '---\nundertalk_id: n1\n---\nx');
  w.projects.setNote(w.project.id, { target: 'obsidian', sourceId: w.vault.id, path: 'Projects/Atlas.md' });
  const p = w.acts.propose('vault.projectNote', { projectId: w.project.id });
  assert.match(p.args.preview, /Projects\/Atlas\.md/);
  assert.match(p.args.preview, /^\+ - \[\[2026-11-30 Kickoff\]\]/m, 'the link uses the name the Obsidian export wrote');
  assert.match(p.args.preview, /^\+ - Ship in January/m);
  assert.match(p.args.preview, /^\+ - Send the contract/m);
  assert.equal(fs.existsSync(w.abs('Projects/Atlas.md')), false);
  const r = await w.acts.approve(p.id);
  assert.equal(r.state, 'done', r.error);
  const text = fs.readFileSync(w.abs('Projects/Atlas.md'), 'utf8');
  assert.ok(text.startsWith('# Atlas\n'));
  assert.ok(text.includes(START) && text.includes(END));
  assert.equal(text.includes('- [ ]'), false, 'no checkbox: the block must not become tasks in the Tasks page');
  const entry = w.log.list({ sourceId: w.vault.id })[0];
  assert.match(entry.detail, /vault\.projectNote done/);
  assert.equal(/Ship in January|Kickoff|Atlas/.test(entry.detail), false);
});

test('Obsidian, existing note: only the block changes (byte for byte); a second approval with nothing new changes nothing; undo restores the old block', async () => {
  const w = world();
  const before = '﻿# Atlas\r\n\r\nMy own thoughts.\r\n\r\n' + START + '\r\nstale\r\n' + END + '\r\n\r\n- [ ] my own task\r\nend';
  fs.mkdirSync(w.abs('Projects'), { recursive: true });
  fs.writeFileSync(w.abs('Projects/Atlas.md'), before);
  w.projects.setNote(w.project.id, { target: 'obsidian', sourceId: w.vault.id, path: 'Projects/Atlas.md' });
  const p = w.acts.propose('vault.projectNote', { projectId: w.project.id });
  assert.match(p.args.preview, /^- stale$/m);
  await w.acts.approve(p.id);
  const after = fs.readFileSync(w.abs('Projects/Atlas.md'), 'utf8');
  assert.ok(after.startsWith('﻿# Atlas\r\n\r\nMy own thoughts.\r\n\r\n' + START + '\r\n'));
  assert.ok(after.endsWith('\r\n' + END + '\r\n\r\n- [ ] my own task\r\nend'));
  assert.equal(after.includes('stale'), false);
  assert.equal(/\r\n/.test(after.replace(/\r\n/g, '')), false, 'every line ending is still CRLF');
  assert.throws(() => w.acts.propose('vault.projectNote', { projectId: w.project.id }), (e) => e.status === 409 && /up to date/.test(e.message));
  const u = w.acts.undo(p.id);
  await w.acts.approve(u.id);
  assert.equal(fs.readFileSync(w.abs('Projects/Atlas.md'), 'utf8'), before.replace('stale', 'stale'));
});

test('Obsidian: a note edited after it was shown is not written', async () => {
  const w = world();
  fs.writeFileSync(w.abs('Atlas.md'), 'mine\n');
  w.projects.setNote(w.project.id, { target: 'obsidian', sourceId: w.vault.id, path: 'Atlas.md' });
  const p = w.acts.propose('vault.projectNote', { projectId: w.project.id });
  fs.writeFileSync(w.abs('Atlas.md'), 'mine, edited\n');
  const r = await w.acts.approve(p.id);
  assert.equal(r.state, 'failed');
  assert.match(r.error, /changed since/);
  assert.equal(fs.readFileSync(w.abs('Atlas.md'), 'utf8'), 'mine, edited\n');
});

test('a path outside the vault, or one that is not Markdown, cannot be chosen', () => {
  const w = world();
  assert.throws(() => w.projects.setNote(w.project.id, { target: 'obsidian', sourceId: w.vault.id, path: '../x.md' }), /inside/);
  assert.throws(() => w.projects.setNote(w.project.id, { target: 'obsidian', sourceId: w.vault.id, path: '/etc/passwd' }), /inside/);
  assert.throws(() => w.projects.setNote(w.project.id, { target: 'obsidian', sourceId: w.vault.id, path: 'a.txt' }), /Markdown/);
  assert.throws(() => w.projects.setNote(w.project.id, { target: 'notion', sourceId: w.vault.id, path: 'x' }), /Notion/);
});

test('the names of notes match the Obsidian export when no exported file is found', () => {
  const w = world();
  w.projects.setNote(w.project.id, { target: 'obsidian', sourceId: w.vault.id, path: 'Atlas.md' });
  const p = w.acts.propose('vault.projectNote', { projectId: w.project.id });
  const want = slugFileName('Kickoff', new Date(2026, 10, 30, 9).getTime()).replace(/\.md$/, '');
  assert.ok(p.args.preview.includes(`[[${want}]]`), p.args.preview);
});

// ---- Notion ----
test('Notion: the block is a callout on the page; the rest of the page is untouched; private meetings are left out', async () => {
  const w = world({ privateMeeting: true });
  w.projects.setNote(w.project.id, { target: 'notion', sourceId: w.notion.id, path: 'page1' });
  const p = w.acts.propose('notion.projectNote', { projectId: w.project.id });
  assert.equal(JSON.stringify(p.args).includes('Secret call'), false);
  assert.equal(JSON.stringify(p.args).includes('Fire the vendor'), false);
  assert.equal(JSON.stringify(p.args).includes('Pay the vendor'), false);
  assert.match(p.args.preview, /Kickoff/);
  assert.equal(w.store.calls.some((c) => /^(PATCH|DELETE)/.test(c)), false, 'proposing writes nothing to Notion');
  const r = await w.acts.approve(p.id);
  assert.equal(r.state, 'done', r.error);
  assert.deepEqual(w.store.blocks.page1.children.length, 2);
  assert.equal(w.store.blocks.mine.paragraph.rich_text[0].text.content, 'My own paragraph');
  const callout = w.store.blocks[w.store.blocks.page1.children[1]];
  assert.equal(callout.type, 'callout');
  assert.equal(w.projects.note(w.project.id).blockId, callout.id);
  assert.ok(callout.children.length > 0);
  // a second refresh with nothing new: nothing to propose
  assert.throws(() => w.acts.propose('notion.projectNote', { projectId: w.project.id }), (e) => e.status === 409);
});

test('Notion: a meeting that stops being shareable before approval stops the write; narrowing the grant too', async () => {
  const w = world();
  w.projects.setNote(w.project.id, { target: 'notion', sourceId: w.notion.id, path: 'page1' });
  const p = w.acts.propose('notion.projectNote', { projectId: w.project.id });
  w.deps.shareable = (id) => id !== 'n1';
  const r = await w.acts.approve(p.id);
  assert.equal(r.state, 'failed');
  assert.match(r.error, /no longer/);
  assert.equal(w.store.calls.some((c) => /^PATCH/.test(c)), false);
  const p3 = w.acts.propose('notion.projectNote', { projectId: w.project.id });
  w.items.setGrant(w.notion.id, { actions: [] });
  await assert.rejects(() => w.acts.approve(p3.id), (e) => e.status === 403);
});

test('Notion: undo removes the callout again', async () => {
  const w = world();
  w.projects.setNote(w.project.id, { target: 'notion', sourceId: w.notion.id, path: 'page1' });
  const p = w.acts.propose('notion.projectNote', { projectId: w.project.id });
  await w.acts.approve(p.id);
  const u = w.acts.undo(p.id);
  assert.match(u.args.preview, /remove/i);
  await w.acts.approve(u.id);
  assert.deepEqual(w.store.blocks.page1.children, ['mine']);
});

test('never automatic: neither kind can be listed as an automatic action', () => {
  assert.throws(() => grantColumns({ autoActions: ['vault.projectNote'] }), /never automatic/);
  assert.throws(() => grantColumns({ autoActions: ['notion.projectNote'] }), /never automatic/);
});

test('renderBlock: facts only, a link per meeting, no checkboxes, a cap on length', () => {
  const lines = renderBlock({ name: 'Atlas', day: '2026-12-02', meetings: [{ name: 'A', day: '2026-11-30' }], decisions: [{ text: 'D', meeting: 'A' }], promises: [{ text: 'P', owner: 'Ana', due: 'Friday' }], people: ['Ana'] }, { links: true });
  assert.ok(lines.join('\n').includes('[[A]]'));
  assert.equal(lines.join('\n').includes('[ ]'), false);
  assert.ok(renderBlock({ name: 'X', day: 'd', meetings: Array.from({ length: 80 }, (_, i) => ({ name: `M${i}`, day: 'd' })), decisions: [], promises: [], people: [] }, { links: true }).length < 40);
});
