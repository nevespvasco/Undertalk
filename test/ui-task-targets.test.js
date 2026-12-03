'use strict';
// Real browser: "Send to…" on the Action items page and in a meeting. Skipped where there is no headless Chromium (test/support/cdp.js).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createApp } = require('../src/server/app');
const { createServer } = require('../src/server/http');
const { tmpDir, ROOT } = require('./helpers');
const { browserMissing, launch, sleep } = require('./support/cdp');

const skip = browserMissing() || false;

async function boot(t, prep) {
  const dataDir = tmpDir('wb-ui-');
  const app = createApp({ dataDir, version: 'test', detect: false });
  await app.ready;
  app.settings.update({ setupSeen: true });
  const ctx = prep(app);
  const srv = createServer(app, { uiDir: path.join(ROOT, 'ui') });
  const { port, token } = await srv.listen(0);
  const b = await launch();
  t.after(async () => { b.close(); await srv.close(); app.close(); await app.settled; fs.rmSync(dataDir, { recursive: true, force: true }); });
  await b.goto(`http://127.0.0.1:${port}/?token=${token}`);
  await b.waitFor(`!!document.querySelector('#main .page')`, 10000);
  return { app, b, ...ctx };
}

const githubFetch = () => {
  const calls = [];
  const f = async (url, init = {}) => { calls.push({ url: String(url), body: JSON.parse(init.body || 'null') }); return new Response(JSON.stringify({ html_url: `https://github.com/acme/tasks/issues/${calls.length}`, number: calls.length }), { status: 201, headers: { 'Content-Type': 'application/json' } }); };
  f.calls = calls;
  return f;
};
const seed = (app) => {
  const note = app.notes.create({ title: 'Q4 planning', status: 'done', body: 'x' });
  app.knowledge.addAction(note.id, { text: 'Draft budget', owner: 'Alice', due: '2026-12-01' });
  app.knowledge.addAction(note.id, { text: 'Book room' });
  return { note };
};

test('Action items: "Send to…" lists the tools, sends to the one that is ready, and the items show where they went', { skip, timeout: 60000 }, async (t) => {
  const f = githubFetch();
  const { b, app } = await boot(t, (app) => { app.settings.update({ github: { token: 'ghp_x', tasksRepo: 'acme/tasks' } }); app.integrations.fetch = f; return seed(app); });
  await b.evaluate(`location.hash = '#/actions'`);
  await b.waitFor(`!!document.querySelector('[data-send]')`);
  assert.equal(await b.evaluate(`document.querySelector('.page .sub').textContent.includes('Linear, GitHub, Notion, Obsidian')`), true, 'the header names more than Linear');
  await b.clickOn('[data-send]');
  await b.waitFor(`!!document.querySelector('.menu')`);
  const labels = await b.evaluate(`[...document.querySelectorAll('.menu [role=menuitem]')].map((x) => x.textContent.replace(/\\s+/g, ' ').trim())`);
  assert.ok(labels.some((l) => l.startsWith('GitHub') && l.includes('acme/tasks')), `GitHub is ready and says where: ${labels}`);
  assert.ok(labels.some((l) => l.startsWith('Notion') && /not connected/i.test(l)), 'Notion is listed as not connected');
  assert.ok(labels.some((l) => /Where tasks go/.test(l)));
  await b.evaluate(`[...document.querySelectorAll('.menu [role=menuitem]')].find((x) => x.textContent.includes('acme/tasks')).click()`);
  await b.waitFor(`document.querySelectorAll('.act-item .badge.accent').length === 2`);
  assert.equal(f.calls.length, 2);
  assert.equal(await b.evaluate(`document.querySelector('.act-item .badge.accent').textContent.includes('acme/tasks#1')`), true);
  assert.equal(await b.evaluate(`!document.querySelector('[data-send]')`), true, 'nothing left to send: the button goes');
  assert.equal(app.knowledge.actionItems({}).filter((a) => a.extKind === 'github').length, 2);
  assert.deepEqual(b.errors, []);
});

test('Action items: a tool that is connected but has no destination asks where, once, then sends', { skip, timeout: 60000 }, async (t) => {
  const f = githubFetch();
  const { b, app } = await boot(t, (app) => { app.settings.update({ github: { token: 'ghp_x', tasksRepo: '' } }); app.integrations.fetch = f; return seed(app); });
  await b.evaluate(`location.hash = '#/actions'`);
  await b.waitFor(`!!document.querySelector('[data-send]')`);
  await b.clickOn('[data-send]');
  await b.waitFor(`!!document.querySelector('.menu')`);
  await b.evaluate(`[...document.querySelectorAll('.menu [role=menuitem]')].find((x) => x.textContent.startsWith('GitHub')).click()`);
  await b.waitFor(`!!document.querySelector('dialog #td-repo')`);
  await sleep(250);
  await b.clickOn('#td-repo');
  await b.insertText('not a repo');
  await b.clickOn('dialog [data-ok]');
  await b.waitFor(`document.querySelector('#td-msg').textContent.length > 0`);
  assert.equal(f.calls.length, 0, 'a bad repository is refused before anything is sent');
  await b.evaluate(`(() => { const i = document.querySelector('#td-repo'); i.value = 'acme/tasks'; })()`);
  await b.clickOn('dialog [data-ok]');
  await b.waitFor(`document.querySelectorAll('.act-item .badge.accent').length === 2`);
  assert.equal(app.settings.get('github').tasksRepo, 'acme/tasks', 'the choice is kept');
  assert.equal(app.settings.get('github').token, 'ghp_x', 'and the token is not touched');
  assert.equal(f.calls.length, 2);
  assert.deepEqual(b.errors, []);
});

test('a meeting’s action list sends one item from its own button', { skip, timeout: 60000 }, async (t) => {
  const f = githubFetch();
  const { b, note } = await boot(t, (app) => { app.settings.update({ github: { token: 'ghp_x', tasksRepo: 'acme/tasks' } }); app.integrations.fetch = f; return seed(app); });
  await b.evaluate(`location.hash = '#/note/${note.id}?tab=summary'`);
  await b.waitFor(`!!document.querySelector('[data-act="a-send"]')`, 10000);
  await b.clickOn('.act-row [data-act="a-send"]');
  await b.waitFor(`!!document.querySelector('.menu')`);
  await b.evaluate(`[...document.querySelectorAll('.menu [role=menuitem]')].find((x) => x.textContent.includes('acme/tasks')).click()`);
  await b.waitFor(`document.querySelectorAll('.act-row .badge.accent').length === 1`);
  assert.equal(f.calls.length, 1, 'only that item');
  assert.deepEqual(b.errors, []);
});
