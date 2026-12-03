'use strict';
// Action items sent one by one to the task tool the person chose: Linear, GitHub issues, a Notion database, an Obsidian tasks note or a
// webhook (src/integrations/task-targets.js, docs/adr/0030-action-item-targets.md). Only on a click; nothing here runs by itself.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createApp } = require('../src/server/app');
const { tmpDir } = require('./helpers');

const fakePlatform = () => ({
  id: 'fake', session: 'test', capture: { mic: 'renderer', system: 'renderer' },
  async capabilities() { return { platform: 'fake', mic: true, systemAudio: true, paste: false, notes: [] }; },
  async listMics() { return []; }, createMicSource() { return null; }, async createSystemSource() { return null; },
  async micActivity() { return { supported: false, active: false, apps: [] }; }, async paste() { return { ok: false }; }, clipboard: null,
});

async function boot(t) {
  const dataDir = tmpDir('wb-targets-');
  const app = createApp({ dataDir, platform: fakePlatform(), version: 'test' });
  t.after(() => { app.close(); fs.rmSync(dataDir, { recursive: true, force: true }); });
  await app.ready;
  await app.runner.stop();
  const note = app.notes.create({ title: 'Q4 planning', status: 'done', body: 'notes' });
  const a1 = app.knowledge.addAction(note.id, { text: 'Draft budget', owner: 'Alice', due: '2026-12-01' });
  const a2 = app.knowledge.addAction(note.id, { text: 'Book room' });
  const a3 = app.knowledge.addAction(note.id, { text: 'Already done', done: true });
  return { app, note, a1, a2, a3, items: () => app.knowledge.actionItems({ noteId: note.id }) };
}

// a fetch that records every call and answers by "METHOD host/path" (a function or a body)
function fakeFetch(routes) {
  const calls = [];
  const f = async (url, init = {}) => {
    const u = new URL(url);
    const body = init.body ? JSON.parse(init.body) : null;
    const key = `${init.method || 'GET'} ${u.host}${u.pathname}`;
    calls.push({ key, url: String(url), headers: init.headers, body });
    const hit = Object.entries(routes).find(([k]) => key === k || (k.endsWith('*') && key.startsWith(k.slice(0, -1))));
    if (!hit) return new Response(JSON.stringify({ message: `no route ${key}` }), { status: 404, headers: { 'Content-Type': 'application/json' } });
    const out = typeof hit[1] === 'function' ? hit[1]({ body, calls }) : hit[1];
    return new Response(JSON.stringify(out.body ?? out), { status: out.status || 200, headers: { 'Content-Type': 'application/json' } });
  };
  f.calls = calls;
  return f;
}

const send = (app, noteId, target, extra = {}) => app.integrations.send(noteId, { target, mode: 'actions', ...extra });
const vault = () => { const v = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-tt-vault-')); fs.mkdirSync(path.join(v, '.obsidian')); return v; };

test('which targets are ready, and where each one writes', async (t) => {
  const { app } = await boot(t);
  const by = () => Object.fromEntries(app.integrations.taskTargets().map((x) => [x.id, x]));
  assert.deepEqual(Object.keys(by()).sort(), ['github', 'linear', 'notion', 'obsidian', 'webhook']);
  assert.ok(Object.values(by()).every((x) => x.ready === false), 'nothing is set up in a new app');
  app.settings.update({ github: { token: 'ghp_x', tasksRepo: 'acme/tasks' }, obsidian: { vaultPath: '/v', folder: 'Meetings' }, linear: { apiKey: 'k', teamId: 'T1', teamName: 'Core' } });
  assert.equal(by().github.ready, true);
  assert.equal(by().github.destination, 'acme/tasks');
  assert.equal(by().obsidian.ready, true);
  assert.equal(by().obsidian.destination, 'Meetings/Tasks.md');
  assert.equal(by().linear.destination, 'Core');
  assert.equal(by().notion.ready, false, 'a token alone is not enough: it needs a tasks database');
  app.settings.update({ github: { token: 'ghp_x', tasksRepo: '' } });
  assert.equal(by().github.ready, false, 'a token but no repository');
});

test('GitHub: one issue per open item, in the chosen repository, and the item remembers it', async (t) => {
  const { app, note, items } = await boot(t);
  app.settings.update({ github: { token: 'ghp_secret', tasksRepo: 'acme/tasks' } });
  let n = 0;
  const f = fakeFetch({ 'POST api.github.com/repos/acme/tasks/issues': () => { n++; return { body: { html_url: `https://github.com/acme/tasks/issues/${n}`, number: n } }; } });
  app.integrations.fetch = f;
  const r = await send(app, note.id, 'github');
  assert.equal(r.sent.length, 2, 'the done item is left out');
  assert.deepEqual(f.calls.map((c) => c.body.title), ['Draft budget', 'Book room']);
  assert.match(f.calls[0].body.body, /Q4 planning/, 'it says which meeting it came from');
  assert.match(f.calls[0].body.body, /Alice/, 'and the owner');
  assert.match(f.calls[0].body.body, /2026-12-01/, 'and the due date');
  assert.match(String(f.calls[0].headers.Authorization), /ghp_secret/);
  const sent = items().filter((a) => a.extKind === 'github');
  assert.equal(sent.length, 2);
  assert.equal(sent[0].extId, 'acme/tasks#1');
  assert.equal(sent[0].extUrl, 'https://github.com/acme/tasks/issues/1');
  await assert.rejects(send(app, note.id, 'github'), (e) => e.status === 400 && e.code === 'nothing', 'a second click sends nothing again');
  assert.equal(f.calls.length, 2);
});

test('GitHub: no repository chosen is a clear refusal, and a repository that is not owner/name is refused', async (t) => {
  const { app, note } = await boot(t);
  app.settings.update({ github: { token: 'ghp_x', tasksRepo: '' } });
  app.integrations.fetch = fakeFetch({});
  await assert.rejects(send(app, note.id, 'github'), (e) => e.status === 412 && e.code === 'no-destination');
  app.settings.update({ github: { token: 'ghp_x', tasksRepo: '../../etc' } });
  await assert.rejects(send(app, note.id, 'github'), (e) => e.status === 412 && e.code === 'no-destination');
  assert.equal(app.integrations.fetch.calls.length, 0);
});

test('GitHub: when the second issue fails, the first stays marked and the rest can be sent again', async (t) => {
  const { app, note, items } = await boot(t);
  app.settings.update({ github: { token: 'ghp_x', tasksRepo: 'acme/tasks' } });
  let n = 0;
  app.integrations.fetch = fakeFetch({ 'POST api.github.com/repos/acme/tasks/issues': () => (++n === 1 ? { body: { html_url: 'https://github.com/acme/tasks/issues/1', number: 1 } } : { status: 403, body: { message: 'Resource not accessible' } }) });
  await assert.rejects(send(app, note.id, 'github'));
  assert.deepEqual(items().filter((a) => a.extKind).map((a) => a.text), ['Draft budget']);
  app.integrations.fetch = fakeFetch({ 'POST api.github.com/repos/acme/tasks/issues': { body: { html_url: 'https://github.com/acme/tasks/issues/2', number: 2 } } });
  const r = await send(app, note.id, 'github');
  assert.equal(r.sent.length, 1, 'only the one that was left');
});

test('Notion: one row per item in the tasks database, with its due date and owner where the database has such properties', async (t) => {
  const { app, note, items } = await boot(t);
  app.settings.update({ notion: { token: 'ntn_x', tasksDb: 'db1', tasksDbTitle: 'Tasks', tasksMap: { due: 'Due', owner: 'Owner' } } });
  let n = 0;
  const f = fakeFetch({
    'GET api.notion.com/v1/databases/db1': { body: { id: 'db1', properties: { Name: { type: 'title' }, Due: { type: 'date' }, Owner: { type: 'rich_text' }, Status: { type: 'status' } } } },
    'POST api.notion.com/v1/pages': () => { n++; return { body: { id: `p${n}`, url: `https://notion.so/p${n}` } }; },
  });
  app.integrations.fetch = f;
  const r = await send(app, note.id, 'notion');
  assert.equal(r.sent.length, 2);
  const pages = f.calls.filter((c) => c.key === 'POST api.notion.com/v1/pages');
  assert.deepEqual(pages[0].body.parent, { database_id: 'db1' });
  assert.equal(pages[0].body.properties.Name.title[0].text.content, 'Draft budget');
  assert.deepEqual(pages[0].body.properties.Due, { date: { start: '2026-12-01' } });
  assert.equal(pages[0].body.properties.Owner.rich_text[0].text.content, 'Alice');
  assert.equal(pages[0].body.properties.Status, undefined, 'the status is left to the database’s own default');
  assert.equal(pages[1].body.properties.Due, undefined, 'no due date, no property');
  assert.equal(pages[1].body.properties.Owner, undefined);
  assert.equal(items().find((a) => a.text === 'Book room').extUrl, 'https://notion.so/p2');
  assert.equal(items().find((a) => a.text === 'Book room').extKind, 'notion');
});

test('Notion: a mapped property the database no longer has is skipped, not an error; no tasks database is a clear refusal', async (t) => {
  const { app, note } = await boot(t);
  app.settings.update({ notion: { token: 'ntn_x', tasksDb: '', tasksDbTitle: '', tasksMap: {} } });
  app.integrations.fetch = fakeFetch({});
  await assert.rejects(send(app, note.id, 'notion'), (e) => e.status === 412 && e.code === 'no-destination');
  app.settings.update({ notion: { token: 'ntn_x', tasksDb: 'db1', tasksDbTitle: 'Tasks', tasksMap: { due: 'Deadline', owner: 'Who' } } });
  const f = fakeFetch({ 'GET api.notion.com/v1/databases/db1': { body: { id: 'db1', properties: { Name: { type: 'title' } } } }, 'POST api.notion.com/v1/pages': { body: { id: 'p', url: 'https://notion.so/p' } } });
  app.integrations.fetch = f;
  await send(app, note.id, 'notion');
  assert.deepEqual(Object.keys(f.calls.find((c) => c.key === 'POST api.notion.com/v1/pages').body.properties), ['Name']);
});

test('Obsidian: tasks are appended under the meeting’s heading, once each, and the rest of the file is untouched', async (t) => {
  const { app, note, items } = await boot(t);
  const v = vault();
  t.after(() => fs.rmSync(v, { recursive: true, force: true }));
  app.settings.update({ obsidian: { vaultPath: v, folder: 'Meetings' } });
  const file = path.join(v, 'Meetings', 'Tasks.md');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const before = '# My tasks\r\n\r\n- [ ] something of mine\r\n';
  fs.writeFileSync(file, before);
  const r = await send(app, note.id, 'obsidian');
  assert.equal(r.sent.length, 2);
  let text = fs.readFileSync(file, 'utf8');
  assert.ok(text.startsWith(before), 'what was there is kept byte for byte');
  assert.match(text, /\r\n## Q4 planning/, 'the file’s own line ending is used');
  assert.match(text, /- \[ \] Draft budget \(Alice\) 📅 2026-12-01\r\n/);
  assert.match(text, /- \[ \] Book room\r\n/);
  assert.doesNotMatch(text, /Already done/);
  assert.ok(items().filter((a) => a.extKind === 'obsidian').every((a) => /^obsidian:\/\/open\?/.test(a.extUrl)));
  // a new item later goes under the same heading
  app.knowledge.addAction(note.id, { text: 'Send minutes' });
  await send(app, note.id, 'obsidian');
  text = fs.readFileSync(file, 'utf8');
  assert.equal(text.match(/## Q4 planning/g).length, 1, 'one heading');
  assert.ok(text.indexOf('Send minutes') > text.indexOf('Book room'), 'after the earlier ones');
  assert.deepEqual(fs.readdirSync(path.dirname(file)), ['Tasks.md'], 'no temporary file is left');
});

test('Obsidian: a missing file is created; a chosen note is used; a path outside the vault or not Markdown is refused', async (t) => {
  const { app, note } = await boot(t);
  const v = vault();
  t.after(() => fs.rmSync(v, { recursive: true, force: true }));
  app.settings.update({ obsidian: { vaultPath: v, folder: 'Meetings', tasksNote: 'Inbox/My tasks.md' } });
  await send(app, note.id, 'obsidian');
  assert.match(fs.readFileSync(path.join(v, 'Inbox', 'My tasks.md'), 'utf8'), /- \[ \] Draft budget/);
  app.knowledge.addAction(note.id, { text: 'Next one' });
  app.settings.update({ obsidian: { vaultPath: v, folder: 'Meetings', tasksNote: '../outside.md' } });
  await assert.rejects(send(app, note.id, 'obsidian'), (e) => /outside|vault/i.test(e.message), 'outside the vault');
  assert.equal(fs.existsSync(path.join(path.dirname(v), 'outside.md')), false);
  app.settings.update({ obsidian: { vaultPath: v, folder: 'Meetings', tasksNote: 'Inbox/notes.txt' } });
  await assert.rejects(send(app, note.id, 'obsidian'), (e) => /Markdown|\.md/i.test(e.message));
});

test('Webhook: the open items go in one signed JSON post, and are marked so they are not sent twice', async (t) => {
  const { app, note, items } = await boot(t);
  app.settings.update({ webhooks: [{ id: 'w1', name: 'Zapier', url: 'https://hooks.example.com/in', secret: 's3', auto: false }] });
  const f = fakeFetch({ 'POST hooks.example.com/in': { body: {} } });
  app.integrations.fetch = f;
  const r = await send(app, note.id, 'webhook', { webhookId: 'w1' });
  assert.equal(r.sent.length, 2);
  assert.equal(f.calls.length, 1, 'one post for all the items');
  assert.equal(f.calls[0].body.event, 'actions.exported');
  assert.equal(f.calls[0].body.meeting.title, 'Q4 planning');
  assert.deepEqual(f.calls[0].body.items.map((x) => x.text), ['Draft budget', 'Book room']);
  assert.deepEqual(f.calls[0].body.items[0], { id: items()[0].id, text: 'Draft budget', owner: 'Alice', due: '2026-12-01' });
  assert.ok(f.calls[0].headers['X-Undertalk-Signature']);
  assert.ok(items().filter((a) => !a.done).every((a) => a.extKind === 'webhook' && a.extId === 'Zapier' && !a.extUrl));
  await assert.rejects(send(app, note.id, 'webhook', { webhookId: 'w1' }), (e) => e.code === 'nothing');
  await assert.rejects(send(app, note.id, 'webhook', { webhookId: 'nope' }), (e) => e.status === 404);
});

test('Linear: unchanged, one issue per item with the owner matched to a user', async (t) => {
  const { app, note, items } = await boot(t);
  app.settings.update({ linear: { apiKey: 'lin_x', teamId: 'T1', teamName: 'Core' } });
  let n = 0;
  app.integrations.fetch = fakeFetch({ 'POST api.linear.app/graphql': ({ body }) => (/users\(/.test(body.query)
    ? { body: { data: { users: { nodes: [{ id: 'u1', name: 'Alice', displayName: 'alice', email: 'a@x.io', active: true }] } } } }
    : { body: { data: { issueCreate: { success: true, issue: { id: `i${++n}`, identifier: `ENG-${n}`, title: body.variables.input.title, url: `https://linear.app/x/issue/ENG-${n}` } } } } }) });
  const r = await send(app, note.id, 'linear');
  assert.equal(r.sent.length, 2);
  assert.equal(r.issues.length, 2, 'the old field is still there');
  const first = items().find((a) => a.text === 'Draft budget');
  assert.equal(first.extKind, 'linear');
  assert.equal(first.extId, 'ENG-1');
});

test('a meeting kept on this computer is not sent to any task tool', async (t) => {
  const { app } = await boot(t);
  const n = app.notes.create({ title: 'Board', status: 'done', source: 'notion', sourceRef: 'n9', body: 'secret' });
  app.knowledge.addAction(n.id, { text: 'Secret task' });
  app.items.syncNote(n.id);
  app.items.setGrant(app.items.sourceOfNote(n.id).id, { aiReach: 'local' });
  app.settings.update({ github: { token: 'ghp_x', tasksRepo: 'acme/tasks' } });
  const f = fakeFetch({ 'POST api.github.com/repos/acme/tasks/issues': { body: { html_url: 'x', number: 1 } } });
  app.integrations.fetch = f;
  await assert.rejects(send(app, n.id, 'github'), (e) => e.status === 403 && e.code === 'local-only');
  assert.equal(f.calls.length, 0, 'nothing left');
});

test('an unknown target and a missing meeting are refused', async (t) => {
  const { app, note } = await boot(t);
  await assert.rejects(send(app, note.id, 'todoist'), /unknown target/);
  await assert.rejects(send(app, 'missing', 'github'), (e) => e.status === 404);
});

test('items can be picked: only the ones named are sent', async (t) => {
  const { app, note, a2, items } = await boot(t);
  app.settings.update({ github: { token: 'ghp_x', tasksRepo: 'acme/tasks' } });
  app.integrations.fetch = fakeFetch({ 'POST api.github.com/repos/acme/tasks/issues': { body: { html_url: 'https://github.com/acme/tasks/issues/9', number: 9 } } });
  const r = await send(app, note.id, 'github', { itemIds: [a2.id] });
  assert.equal(r.sent.length, 1);
  assert.deepEqual(items().filter((a) => a.extKind).map((a) => a.text), ['Book room']);
});
