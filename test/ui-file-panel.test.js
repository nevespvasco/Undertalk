'use strict';
// Real browser: files open beside Insights (ui/file-panel.js, specs/insights-files): found by search, in tabs, a find box inside the
// text, a PDF in the browser's own viewer, a width that can be changed, and what is kept for next time.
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
const PDF = '%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 200]>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n';
const write = (root, rel, data) => { const f = path.join(root, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, data); };

async function boot(t) {
  const dataDir = tmpDir('wb-ui-');
  const dir = tmpDir('wb-files-');
  write(dir, 'Plans/launch.md', '# Launch plan\nShip the mobile app in March. The mobile team builds mobile releases.');
  write(dir, 'Docs/report.pdf', PDF);
  const app = createApp({ dataDir, version: 'test', detect: false });
  await app.ready;
  app.settings.update({ setupSeen: true });
  const srv = createServer(app, { uiDir: path.join(ROOT, 'ui') });
  const { port, token } = await srv.listen(0);
  const b = await launch();
  t.after(async () => { b.close(); await srv.close(); app.close(); await app.settled; for (const d of [dataDir, dir]) fs.rmSync(d, { recursive: true, force: true }); });
  app.sources.add({ path: dir, name: 'Docs folder' });
  for (let i = 0; i < 100 && app.items.count() < 2; i++) await sleep(50);
  assert.equal(app.items.count(), 2);
  await b.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
  await b.goto(`http://127.0.0.1:${port}/?token=${token}`);
  await b.waitFor(`!!document.querySelector('#main .page')`, 10000);
  await b.evaluate(`location.hash = '#/insights'`);
  await b.waitFor(`!!document.querySelector('.insights .ins-card .ins-card-title, .insights .ins-card')`, 10000);
  return { app, b };
}
const hitWith = (b, text) => b.evaluate(`(() => { const h = [...document.querySelectorAll('.fp-fhit')].find((x) => x.textContent.includes(${JSON.stringify(text)})); if (!h) return false; h.click(); return true; })()`);

test('Insights: files open beside the page in tabs, are found by search, and the text can be searched', { skip, timeout: 90000 }, async (t) => {
  const { b } = await boot(t);
  assert.equal(await b.evaluate(`!!document.querySelector('.ins-files')`), false, 'no panel until a file is opened');
  // "Open file": the finder lists the Library, and typing searches what is inside the files
  await b.clickOn('[data-act="openfile"]');
  await b.waitFor(`document.querySelectorAll('.fp-fhit').length === 2`);
  await b.clickOn('#fp-fq');
  await b.insertText('mobile');
  await b.waitFor(`document.querySelectorAll('.fp-fhit').length === 1 && document.querySelector('.fp-fhit').textContent.includes('Launch plan')`);
  await b.press('Enter', 'Enter', 13);
  await b.waitFor(`!!document.querySelector('.insights.files-open .ins-files .fp-doc')`, 8000);
  assert.equal(await b.evaluate(`!!document.querySelector('.ins-side[data-side="right"]')`), false, 'the panel took the place of the right widgets');
  assert.equal(await b.evaluate(`!!document.querySelector('.ins-side[data-side="left"]')`), true, 'the left widgets stay');
  assert.equal(await b.evaluate(`document.querySelectorAll('.fp-tab [role="tab"]').length`), 1);
  assert.match(await b.evaluate(`document.querySelector('.fp-doc').textContent`), /Ship the mobile app in March/);
  // opened from a search for "mobile": the find box is open on that word, and steps through the matches
  await b.waitFor(`!document.querySelector('.fp-find').hidden && document.querySelector('.fp-fq').value === 'mobile'`);
  assert.equal(await b.evaluate(`document.querySelectorAll('mark.fp-hit').length`), 3);
  assert.equal(await b.evaluate(`document.querySelector('.fp-count').textContent`), '1 of 3');
  await b.clickOn('[data-find="next"]');
  assert.equal(await b.evaluate(`document.querySelector('.fp-count').textContent`), '2 of 3');
  assert.equal(await b.evaluate(`document.querySelectorAll('mark.fp-hit.cur').length`), 1);
  await b.clickOn('.fp-fq');
  await b.evaluate(`document.querySelector('.fp-fq').select()`);   // the whole word is replaced by one that is not in the file
  await b.insertText('zzz');
  await b.waitFor(`document.querySelectorAll('mark.fp-hit').length === 0 && document.querySelector('.fp-count').textContent === 'No matches'`);

  // "+": a second file, a PDF, in its own tab, shown by the browser's viewer from a blob: copy
  await b.clickOn('[data-fp="add"]');
  await b.waitFor(`document.querySelectorAll('.fp-fhit').length === 2`);
  assert.equal(await hitWith(b, 'report'), true);
  await b.waitFor(`document.querySelectorAll('.fp-tab [role="tab"]').length === 2 && !!document.querySelector('iframe.fp-pdf')`, 8000);
  assert.match(await b.evaluate(`document.querySelector('iframe.fp-pdf').getAttribute('src')`), /^blob:/);
  assert.equal(await b.evaluate(`document.querySelector('.fp-tab.on [role="tab"]').textContent.trim()`), 'report');
  assert.equal(await b.evaluate(`document.querySelector('.fp-find').hidden`), true, 'a PDF has its own find box');
  // back to the first tab: its text and its place are there again
  await b.clickOn('.fp-tab:first-child [role="tab"]');
  await b.waitFor(`!!document.querySelector('.fp-doc') && !document.querySelector('iframe.fp-pdf')`);
  assert.equal(await b.evaluate(`document.querySelector('.fp-tab.on [role="tab"]').textContent.trim()`), 'Launch plan');
  // the same file again is not a second tab
  await b.clickOn('[data-fp="add"]');
  await b.waitFor(`document.querySelectorAll('.fp-fhit').length === 2`);
  await hitWith(b, 'Launch plan');
  await b.waitFor(`!document.querySelector('dialog[open]')`);
  assert.equal(await b.evaluate(`document.querySelectorAll('.fp-tab [role="tab"]').length`), 2);

  // closing both brings the widgets back
  await b.clickOn('.fp-tab:last-child .fp-x');
  await b.waitFor(`document.querySelectorAll('.fp-tab [role="tab"]').length === 1`);
  await b.clickOn('.fp-tab .fp-x');
  await b.waitFor(`!document.querySelector('.ins-files') && !!document.querySelector('.ins-side[data-side="right"] .ins-widget')`, 8000);
  assert.equal(await b.evaluate(`JSON.parse(localStorage.getItem('wb.ins.files')).tabs.length`), 0);
  assert.deepEqual(b.errors, []);
});

test('Insights: the open files and the width are kept; the panel can be resized; a file from the computer is shown and not kept', { skip, timeout: 90000 }, async (t) => {
  const { app, b } = await boot(t);
  const before = app.items.count();
  // a file from the Library, found with the Open file button
  await b.clickOn('[data-act="openfile"]');
  await b.waitFor(`document.querySelectorAll('.fp-fhit').length === 2`);
  await hitWith(b, 'Launch plan');
  await b.waitFor(`!!document.querySelector('.ins-files .fp-doc')`, 8000);
  // the width: ← on the edge widens by a step (the panel is on the right) and is kept
  const w0 = await b.evaluate(`document.querySelector('.ins-files').getBoundingClientRect().width`);
  await b.evaluate(`document.querySelector('.fp-resizer').focus()`);
  await b.press('ArrowLeft', 'ArrowLeft', 37);
  await b.waitFor(`Math.round(document.querySelector('.ins-files').getBoundingClientRect().width) === ${Math.round(w0) + 24}`);
  assert.equal(await b.evaluate(`localStorage.getItem('wb.ins.filesW')`), String(Math.round(w0) + 24));
  // a drag with the mouse changes it too, and never below the least width
  const [x, y] = await b.centre('.fp-resizer');
  await b.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
  await b.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
  const far = (await b.evaluate(`innerWidth`)) - 4;   // pulled all the way to the right edge of the window: as narrow as it goes
  await b.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: far, y, button: 'left', buttons: 1 });   // buttons: 1 = the button is still held, so it is a drag
  await b.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: far, y, button: 'left', clickCount: 1 });
  await b.waitFor(`Math.round(document.querySelector('.ins-files').getBoundingClientRect().width) === 320`);
  // a file picked on this computer: shown as text, in its own tab, and nothing is added to the Library
  await b.evaluate(`import('/file-panel.js').then((P) => P.openLocal(new File(['hello from my own computer'], 'my notes.txt')))`);
  await b.evaluate(`location.hash = '#/home'`);
  await b.waitFor(`location.hash === '#/home'`);
  await b.evaluate(`location.hash = '#/insights'`);
  await b.waitFor(`document.querySelectorAll('.fp-tab [role="tab"]').length === 2`, 8000);   // leaving and coming back keeps the files
  await b.waitFor(`document.querySelector('.fp-tab.on [role="tab"]').textContent.trim() === 'my notes.txt' && document.querySelector('.fp-doc')?.textContent.includes('hello from my own computer')`, 8000);
  assert.equal(app.items.count(), before, 'nothing was added to the Library');
  // after a reload the Library file is still open and the one from the computer is gone
  await b.evaluate(`location.reload()`);
  await b.waitFor(`document.querySelectorAll('.fp-tab [role="tab"]').length === 1 && !!document.querySelector('.fp-doc')`, 10000);
  assert.equal(await b.evaluate(`document.querySelector('.fp-tab [role="tab"]').textContent.trim()`), 'Launch plan');
  assert.equal(Math.round(await b.evaluate(`document.querySelector('.ins-files').getBoundingClientRect().width`)), 320, 'and so is the width');
  // Customise brings the widgets back for a moment, and the files return after
  await b.clickOn('[data-act="customise"]');
  await b.waitFor(`!document.querySelector('.ins-files') && !!document.querySelector('.ins-side[data-side="right"]')`);
  await b.clickOn('[data-act="customise"]');
  await b.waitFor(`!!document.querySelector('.ins-files .fp-doc')`, 8000);
  assert.deepEqual(b.errors, []);
});

test('Insights: a file found by the search bar opens beside the page; the Notes & files widget can open one too', { skip, timeout: 90000 }, async (t) => {
  const { app, b } = await boot(t);
  app.settings.update({ insightsLayout: { left: ['documents'], right: ['clock'] } });
  await b.evaluate(`import('/lib.js').then((L) => L.api('PUT', '/api/settings', { insightsLayout: { left: ['documents'], right: ['clock'] } }).then((s) => { L.S.settings = s; }))`);
  await b.evaluate(`location.hash = '#/home'; location.hash = '#/insights'`);
  await b.waitFor(`!!document.querySelector('[data-widget="documents"] [data-wact="openfile"]')`, 8000);
  await b.clickOn('[data-widget="documents"] li:first-child [data-wact="openfile"]');
  await b.waitFor(`!!document.querySelector('.ins-files .fp-tab')`, 8000);
  assert.equal(await b.evaluate(`location.hash`), '#/insights', 'the page stays where it was');
  await b.clickOn('.fp-tab .fp-x');
  await b.waitFor(`!document.querySelector('.ins-files')`);
  await b.clickOn('#ins-q');
  await b.insertText('mobile');
  await b.waitFor(`!!document.querySelector('#ins-hits a.ins-hit[href^="#/documents/"]')`, 8000);
  await b.clickOn('#ins-hits a.ins-hit[href^="#/documents/"]');
  await b.waitFor(`!!document.querySelector('.ins-files .fp-doc')`, 8000);
  assert.equal(await b.evaluate(`location.hash`), '#/insights', 'it did not leave Insights for the document page');
  assert.equal(await b.evaluate(`document.querySelector('.fp-fq').value`), 'mobile');
  assert.deepEqual(b.errors, []);
});
