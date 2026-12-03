'use strict';
// Real browser: "What happened" (Access & privacy) scrolls, searches and loads more; Activity searches its steps; Setup lists App first.
// Skipped where there is no headless Chromium (test/support/cdp.js).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createApp } = require('../src/server/app');
const { createServer } = require('../src/server/http');
const { tmpDir, ROOT } = require('./helpers');
const { browserMissing, launch, sleep } = require('./support/cdp');

const skip = browserMissing() || false;

async function boot(t) {
  const dataDir = tmpDir('wb-ui-');
  const app = createApp({ dataDir, version: 'test', detect: false });
  await app.ready;
  app.settings.update({ setupSeen: true });
  const srv = createServer(app, { uiDir: path.join(ROOT, 'ui') });
  const { port, token } = await srv.listen(0);
  const b = await launch();
  t.after(async () => { b.close(); await srv.close(); app.close(); await app.settled; fs.rmSync(dataDir, { recursive: true, force: true }); });
  await b.goto(`http://127.0.0.1:${port}/?token=${token}`);
  await b.waitFor(`!!document.querySelector('#main .page')`, 10000);
  return { app, b };
}

test('Access & privacy: "What happened" has a fixed height, a search and Load more', { skip, timeout: 60000 }, async (t) => {
  const { app, b } = await boot(t);
  for (let i = 0; i < 55; i++) app.accessLog.add({ op: i % 5 === 0 ? 'web.fetch' : 'web.search', detail: `brave: ${i} results` });
  await b.evaluate(`location.hash = '#/access'`);
  await b.waitFor(`document.querySelectorAll('#log-list > .row').length === 40`);
  assert.equal(await b.evaluate(`(() => { const l = document.querySelector('#log-list'); return l.scrollHeight > l.clientHeight && getComputedStyle(l).overflowY === 'auto'; })()`), true, 'the list scrolls inside its panel');
  assert.equal(await b.evaluate(`document.querySelector('#log-more').hidden`), false, 'there is more to load');
  await b.clickOn('#log-more button');
  await b.waitFor(`document.querySelectorAll('#log-list > .row').length === 55`);
  assert.equal(await b.evaluate(`document.querySelector('#log-more').hidden`), true, 'and then nothing more');
  await b.clickOn('#log-q');
  await b.insertText('web.fetch');
  await b.waitFor(`document.querySelectorAll('#log-list > .row').length === 11`);
  await b.waitFor(`[...document.querySelectorAll('#log-list > .row')].every((r) => r.textContent.includes('Web page read'))`);
  await b.evaluate(`(() => { const q = document.querySelector('#log-q'); q.value = 'zzz-nothing'; q.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  await b.waitFor(`document.querySelectorAll('#log-list > .row').length === 0 && !document.querySelector('#log-none').hidden`);
  assert.deepEqual(b.errors, []);
});

test('Activity: the steps can be searched, and the new kinds have names', { skip, timeout: 60000 }, async (t) => {
  const { app, b } = await boot(t);
  app.jobs.enqueue('maintenance', {}, { key: 'm' });
  app.jobs.enqueue('index.sync', {}, { key: 'i' });
  await b.evaluate(`location.hash = '#/activity'`);
  await b.waitFor(`!!document.querySelector('#job-q') && document.querySelectorAll('#job-list > [data-job]').length >= 2`);
  const names = await b.evaluate(`[...document.querySelectorAll('#job-list > [data-job] .strong')].map((e) => e.textContent)`);
  assert.ok(names.includes('Daily housekeeping') && names.includes('Updating the search index'), `named, not raw: ${names}`);
  await b.clickOn('#job-q');
  await b.insertText('housekeeping');
  // (the app queues its own housekeeping at start, so more than one row may match)
  await b.waitFor(`(() => { const v = [...document.querySelectorAll('#job-list > [data-job]')].filter((e) => !e.hidden); return v.length >= 1 && v.every((e) => e.textContent.includes('housekeeping')) && v.length < document.querySelectorAll('#job-list > [data-job]').length; })()`);
  await b.insertText('xyz');
  await b.waitFor(`!document.querySelector('#job-none').hidden`);
  assert.deepEqual(b.errors, []);
});

test('Setup door: the App group comes first, then Connect', { skip, timeout: 60000 }, async (t) => {
  const { b } = await boot(t);
  await b.evaluate(`location.hash = '#/integrations'`);
  await b.waitFor(`!!document.querySelector('.int-page')`);
  await sleep(100);
  const labels = await b.evaluate(`[...document.querySelectorAll('.door-panel .side-label')].map((e) => e.textContent.trim())`);
  assert.deepEqual(labels.slice(0, 3), ['App', 'Connect', 'Recording']);
  assert.deepEqual(b.errors, []);
});

test('Home: a meeting card in the Today column keeps its time on one line and its buttons inside the card', { skip, timeout: 60000 }, async (t) => {
  const { b } = await boot(t);
  // the same markup as ui/views/home.js eventCard(), in a 340px column
  const r = await b.evaluate(`(() => {
    const col = document.createElement('aside'); col.style.cssText = 'width:340px;position:fixed;top:10px;left:10px;z-index:9999';
    col.innerHTML = '<div class="card today-item"><div class="t">Pombal — a very long meeting title that has to wrap</div><span class="badge accent">x</span><div class="when">Tomorrow 06:30 PM – 09:30 PM</div><div class="row acts"><span class="row" style="gap:4px"><button class="btn xs ghost">Prepare</button><a class="btn xs ghost">j</a></span><button class="btn xs soft">Notes</button></div></div>';
    document.body.append(col);
    const c = col.querySelector('.today-item').getBoundingClientRect(), t = col.querySelector('.t').getBoundingClientRect(), w = col.querySelector('.when').getBoundingClientRect(), n = col.querySelector('.acts > .btn').getBoundingClientRect();
    return { titleLines: Math.round(t.height / 20), whenHeight: w.height, whenFullWidth: w.width > c.width - 40, notesInside: n.right <= c.right && n.left >= c.left, whenBelowTitle: w.top >= t.bottom - 1 };
  })()`);
  assert.ok(r.titleLines <= 2, 'the title takes at most two lines');
  assert.ok(r.whenHeight < 24, 'the time is one line');
  assert.equal(r.whenFullWidth, true, 'it has the whole width of the card');
  assert.equal(r.notesInside, true);
  assert.equal(r.whenBelowTitle, true);
});
