'use strict';
// The UI in a real (headless) browser, served by the real server: what only layout, focus and real clicks can show.
// Skipped where there is no headless Chromium (test/support/cdp.js says how to point at one).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createApp } = require('../src/server/app');
const { createServer } = require('../src/server/http');
const { tmpDir, ROOT } = require('./helpers');
const { browserMissing, launch, sleep } = require('./support/cdp');

const skip = browserMissing() || false;

// Which page is on screen. route() (ui/app.js) stamps data-route with a new number on every page it has finished drawing, so
// "a page has been drawn" is a changed number: the page that was there before is still on screen, with its own number, until the
// next one replaces it. Waiting only for a hash or for ANY page, then typing, types into the old page, and the router's own redraw of a
// page that came back late (app.js, `shownSeq`) then wipes the text: the cause of the flaky Insights and widgets tests.
const pageId = (b) => b.evaluate(`document.querySelector('#main > [data-route]')?.dataset.route || ''`);
const pageDrawn = (b, was, ms = 10000) => b.waitFor(`(() => { const e = document.querySelector('#main > [data-route]'); return !!e && e.dataset.route !== ${JSON.stringify(was)} && !document.querySelector('#main[aria-busy]'); })()`, ms);
// goes to a page and returns when that page is drawn
// A click on a control that the page may be redrawing (events from just-seeded data redraw the rail and the page) can land on what is
// about to be replaced and do nothing. A person clicks again; so does this: until `expr` holds, at most four clicks, each given 2.5 s.
// What was on screen is part of the failure.
const clickUntil = async (b, sel, expr, ms = 10000) => {
  const end = Date.now() + ms;
  for (let n = 1; ; n++) {
    try { await b.clickOn(sel); } catch { /* the control was just replaced: look again */ }
    try { return await b.waitFor(expr, Math.max(500, Math.min(2500, end - Date.now()))); } catch (e) {
      if (n >= 4 || Date.now() > end) throw new Error(`${e.message} (after ${n} clicks on ${sel}; hash ${await b.evaluate('location.hash').catch(() => '?')}, "${sel}" ${await b.evaluate(`!!document.querySelector(${JSON.stringify(sel)})`).catch(() => '?')})`);
    }
  }
};
const goTo = async (b, hash) => { const was = await pageId(b); await b.evaluate(`location.hash = ${JSON.stringify(hash)}`); await pageDrawn(b, was); };

// motion: false asks the page for reduced motion. While a view transition runs, clicks land on its overlay, so a test that
// clicks right after a switch of workspace would be eaten; that test turns the circle off. It stays on elsewhere, because
// reduced motion also turns off every CSS animation and some pages behave differently without them.
async function boot(t, { motion = true } = {}) {
  const dataDir = tmpDir('wb-ui-');
  const app = createApp({ dataDir, version: 'test', detect: false });
  await app.ready;
  app.settings.update({ setupSeen: true });
  const srv = createServer(app, { uiDir: path.join(ROOT, 'ui') });
  const { port, token } = await srv.listen(0);
  const b = await launch();
  t.after(async () => { b.close(); await srv.close(); app.close(); await app.settled; fs.rmSync(dataDir, { recursive: true, force: true }); });
  if (!motion) await b.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
  await b.goto(`http://127.0.0.1:${port}/?token=${token}`);
  await pageDrawn(b, '');   // the first page is drawn, not just started: a test that navigates at once would leave it in flight
  await b.waitFor(`!!document.querySelector('#main .page')`, 10000);
  return { app, b, base: `http://127.0.0.1:${port}` };
}
// opens a modal from the app's own lib.js (the same module instance the page uses)
// waits until a control stops moving (a dialog's opening animation): a click while it still slides lands beside it, which on a slow CI machine it often did
const settled = async (b, sel) => {
  let last = '';
  for (let i = 0; i < 60; i++) {
    const r = await b.evaluate(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (!e) return ''; const r = e.getBoundingClientRect(); return [r.x, r.y, r.width, r.height].map(Math.round).join(','); })()`);
    if (r && r === last) return;
    last = r; await sleep(80);
  }
};
const openModal = (b, body) => b.evaluate(`import('/lib.js').then((L) => { L.modal({ title: 'Test', body: ${JSON.stringify(body)} }); return true; })`);

test('pickers: a select inside a modal dialog can be picked from with the mouse', { skip, timeout: 60000 }, async (t) => {
  const { b } = await boot(t);
  await openModal(b, '<label class="field"><span>Who</span><select id="who"><option value="a">Ana</option><option value="b" selected>Bob</option><option value="c">Carla</option></select></label>');
  await sleep(250);   // the dialog's opening animation
  await b.clickOn('#who');
  await b.waitFor(`!!document.querySelector('.menu.picker')`);
  assert.equal(await b.evaluate(`document.querySelector('.menu.picker').parentElement.tagName`), 'DIALOG', 'the list opens inside the dialog (the top layer), not under it');
  assert.deepEqual(await b.evaluate(`(() => { const a = document.querySelector('#who'), m = document.querySelector('.menu.picker'); return [a.getAttribute('aria-expanded'), a.getAttribute('aria-haspopup'), a.getAttribute('aria-controls') === m.id && !!m.id, m.getAttribute('aria-label')]; })()`), ['true', 'listbox', true, 'Who'], 'the field says it opens a list, which one, and the list is named after the field');
  await b.clickOn('.menu.picker [data-v="c"]');
  await sleep(100);
  assert.equal(await b.evaluate(`document.querySelector('#who').value`), 'c', 'the click reached the option');
  assert.equal(await b.evaluate(`!!document.querySelector('.menu.picker')`), false, 'and closed the list');
  assert.equal(await b.evaluate(`document.querySelector('#who').getAttribute('aria-expanded')`), 'false');
  assert.equal(await b.evaluate(`!!document.querySelector('dialog[open]')`), true, 'without closing the dialog');
  assert.deepEqual(b.errors, []);
});

test('pickers: a date field opens the calendar with a click, on the page and inside a dialog', { skip, timeout: 60000 }, async (t) => {
  const { b } = await boot(t);
  // on the page: the calendar used to close on the same mousedown that opened it
  await b.evaluate(`(() => { const i = document.createElement('input'); i.type = 'date'; i.id = 'd1'; document.querySelector('#main').prepend(i); })()`);
  await b.clickOn('#d1');
  await b.waitFor(`document.querySelectorAll('.menu.datepick .dp-day:not(:disabled)').length > 10`);
  const day = await b.evaluate(`document.querySelectorAll('.menu.datepick .dp-day:not(:disabled)')[9].dataset.v`);
  await settled(b, `.menu.datepick [data-v="${day}"]`);   // the list fades in: a click while it still moves lands beside the day
  await b.clickOn(`.menu.datepick [data-v="${day}"]`);
  assert.equal(await b.evaluate(`document.querySelector('#d1').value`), day);
  // inside a dialog
  await openModal(b, '<input type="date" id="d2">');
  await settled(b, '#d2');
  await b.clickOn('#d2');
  await b.waitFor(`!!document.querySelector('dialog .menu.datepick') && document.querySelectorAll('.menu.datepick .dp-day:not(:disabled)').length > 4`);
  const day2 = await b.evaluate(`document.querySelectorAll('.menu.datepick .dp-day:not(:disabled)')[3].dataset.v`);
  await settled(b, `.menu.datepick [data-v="${day2}"]`);
  await b.clickOn(`.menu.datepick [data-v="${day2}"]`);
  assert.equal(await b.evaluate(`document.querySelector('#d2').value`), day2);
  assert.deepEqual(b.errors, []);
});

test('pickers: a popover menu opened from a button in a dialog works, and the dialog closing takes the list with it', { skip, timeout: 60000 }, async (t) => {
  const { b } = await boot(t);
  await openModal(b, '<button type="button" id="mb">More</button><select id="s"><option>1</option><option>2</option></select>');
  await sleep(250);
  await b.evaluate(`(() => { const btn = document.querySelector('#mb'); window.__ran = 0; btn.onclick = () => import('/lib.js').then((L) => L.menu(btn, [{ label: 'One', run: () => { window.__ran = 1; } }])); })()`);
  await b.clickOn('#mb');
  await b.waitFor(`!!document.querySelector('.menu [data-i="0"]')`);
  assert.equal(await b.evaluate(`document.querySelector('.menu').parentElement.tagName`), 'DIALOG');
  await b.clickOn('.menu [data-i="0"]');
  await sleep(100);
  assert.equal(await b.evaluate('window.__ran'), 1);
  // a list left open when the dialog goes is settled (its promise resolves, the select is usable again)
  await b.clickOn('#s');
  await b.waitFor(`!!document.querySelector('.menu.picker')`);
  await b.evaluate(`document.querySelector('dialog[open]').close()`);
  await sleep(100);
  assert.equal(await b.evaluate(`!!document.querySelector('.menu.picker')`), false);
  assert.equal(await b.evaluate(`document.querySelector('#s')?.dataset.open ?? 'gone'`), 'gone');
  assert.deepEqual(b.errors, []);
});

test('pickers: the Access sheet\'s "May an AI see it?" can be changed with the mouse', { skip, timeout: 60000 }, async (t) => {
  const { b } = await boot(t);
  await b.evaluate(`import('/access-sheet.js').then((m) => { window.__sheet = m.openAccessSheet({ provider: 'gmail', mode: 'connect', accounts: [{ id: 'primary', email: '' }] }); return true; })`);
  await b.waitFor(`!!document.querySelector('dialog[open] #as-reach')`);
  await sleep(250);
  await b.clickOn('#as-reach');
  await b.waitFor(`!!document.querySelector('.menu.picker [data-v="any"]')`);
  await b.clickOn('.menu.picker [data-v="any"]');
  await sleep(100);
  assert.equal(await b.evaluate(`document.querySelector('#as-reach').value`), 'any');
  assert.deepEqual(b.errors, []);
});

test('navigation: opening the Inbox again does not stack its keyboard handler (one press of A accepted twice)', { skip, timeout: 60000 }, async (t) => {
  const { b } = await boot(t);
  const before = await b.listeners('keydown');
  await b.evaluate(`location.hash = '#/inbox'`);
  await b.waitFor(`document.querySelector('#main h1')?.textContent === 'Inbox'`);
  const once = await b.listeners('keydown');
  assert.equal(once, before + 1, 'the Inbox adds its handler');
  for (const q of ['?a=1', '?a=2', '?a=3']) {
    await b.evaluate(`location.hash = '#/inbox${q}'`);
    await sleep(300);
  }
  assert.equal(await b.listeners('keydown'), once, 'still one handler after opening it three more times');
  await b.evaluate(`location.hash = '#/glossary'`);
  await b.waitFor(`document.querySelector('#main h1')?.textContent === 'Glossary'`);
  assert.equal(await b.listeners('keydown'), before, 'and none once the page is left');
  assert.deepEqual(b.errors, []);
});

test('navigation: a meeting that loads slowly does not draw over the page the user went to meanwhile', { skip, timeout: 60000 }, async (t) => {
  const { app, b } = await boot(t);
  const n = app.notes.create({ source: 'manual', title: 'Slow meeting' });
  await b.send('Fetch.enable', { patterns: [{ urlPattern: `*/api/notes/${n.id}/overview*`, requestStage: 'Request' }] });
  const paused = b.once('Fetch.requestPaused');
  await b.evaluate(`location.hash = '#/note/${n.id}'`);
  const req = await paused;   // the meeting's first answer is held back
  await b.evaluate(`location.hash = '#/glossary'`);
  await b.waitFor(`document.querySelector('#main h1')?.textContent === 'Glossary'`);
  await b.send('Fetch.continueRequest', { requestId: req.requestId }).catch(() => { /* already cancelled by leaving */ });
  await sleep(800);
  assert.equal(await b.evaluate(`document.querySelector('#main h1')?.textContent`), 'Glossary', 'the Glossary is still what is on screen');
  assert.equal(await b.evaluate(`document.querySelector('#main').textContent.includes('Slow meeting')`), false);
  assert.equal(await b.evaluate(`location.hash`), '#/glossary');
  assert.deepEqual(b.errors.filter((e) => !/AbortError|aborted/i.test(e)), []);
});

// a meeting with 40 lines from two voices, and glossary terms whose definitions name each other
function seedMeeting(app) {
  const n = app.notes.create({ source: 'recorded', title: 'Seeded' });
  app.notes.addSegments(n.id, Array.from({ length: 40 }, (_, i) => ({ speaker: 'them', speakerId: i % 2 ? 's1' : 's2', startMs: i * 4000, endMs: i * 4000 + 3000, text: `Line ${i} about Orion for ACME` })));
  for (const sid of ['s1', 's2']) app.db.prepare("INSERT OR IGNORE INTO note_speakers(note_id, speaker_id, channel, count) VALUES(?, ?, 'system', 3)").run(n.id, sid);
  app.notes.update(n.id, { status: 'done' });
  app.knowledge.upsertTerm({ term: 'Orion', definition: 'Project "Orion" <b>with</b> ACME', aliases: [], noteId: n.id });
  app.knowledge.upsertTerm({ term: 'ACME', definition: 'A customer of Orion', aliases: [], noteId: n.id });
  return n;
}

test('transcript: a voice renamed while somebody types in the search box keeps the box, the focus and the lines; terms are marked cleanly', { skip, timeout: 60000 }, async (t) => {
  const { app, b } = await boot(t);
  const n = seedMeeting(app);
  await b.evaluate(`location.hash = '#/note/${n.id}?tab=transcript'`);
  await b.waitFor(`document.querySelectorAll('#segs .seg').length === 40`);
  // glossary marks: one span per term, the definition escaped in the title, no span inside an attribute
  const first = await b.evaluate(`document.querySelector('#segs .seg .txt').innerHTML`);
  assert.equal((first.match(/<span class="term"/g) || []).length, 2, first);
  assert.equal(await b.evaluate(`document.querySelector('#segs .seg .txt').textContent`), 'Line 0 about Orion for ACME', `the words read as said: ${first}`);
  assert.deepEqual(await b.evaluate(`[...document.querySelectorAll('#segs .seg .txt')][0].querySelectorAll('.term').length && [...document.querySelector('#segs .seg .txt').querySelectorAll('.term')].map((x) => x.title)`), ['Project "Orion" <b>with</b> ACME', 'A customer of Orion']);
  await b.evaluate(`document.querySelector('#segs').__mark = 1; document.querySelector('#segs .seg').__mark = 1`);
  await b.clickOn('#tr-q');
  await b.insertText('line 1');
  await sleep(250);   // the search waits for a pause in typing
  assert.equal(await b.evaluate(`[...document.querySelectorAll('#segs .seg')].filter((x) => !x.hidden).length`), 11, 'Line 1 and Line 10-19');
  assert.equal(await b.evaluate(`document.querySelectorAll('#segs mark').length`), 11);
  app.speakers.rename(n.id, 's1', 'Ana');
  app.bus.publish('speakers.updated', { noteId: n.id });
  await b.waitFor(`[...document.querySelectorAll('#segs .who [data-rename="s1"]')].every((x) => x.textContent === 'Ana')`);
  await b.waitFor(`document.querySelector('#tr-people .chips')?.textContent.includes('Ana')`);
  assert.equal(await b.evaluate(`document.activeElement?.id`), 'tr-q', 'the search box kept the focus');
  assert.equal(await b.evaluate(`document.querySelector('#tr-q').value`), 'line 1');
  assert.equal(await b.evaluate(`document.querySelector('#segs').__mark === 1 && document.querySelector('#segs .seg').__mark === 1`), true, 'the lines were patched, not drawn again');
  assert.equal(await b.evaluate(`[...document.querySelectorAll('#segs .seg')].filter((x) => !x.hidden).length`), 11, 'the search still applies');
  await b.insertText('5');
  await sleep(250);
  assert.equal(await b.evaluate(`[...document.querySelectorAll('#segs .seg')].filter((x) => !x.hidden).map((x) => x.dataset.id).length`), 1);
  assert.deepEqual(b.errors, []);
});

test('meeting page: the side column scrolls inside itself on every tab, not only on the transcript and chat', { skip, timeout: 60000 }, async (t) => {
  const { app, b } = await boot(t);
  const n = seedMeeting(app);
  await b.evaluate(`location.hash = '#/note/${n.id}?tab=summary'`);
  await b.waitFor(`!!document.querySelector('#aside .panel')`);
  const state = `(() => {
    const a = document.querySelector('#aside'), m = document.querySelector('#main');
    return { overflow: getComputedStyle(a).overflowY, cap: a.style.getPropertyValue('--aside-max'), fits: a.getBoundingClientRect().bottom <= window.innerHeight };
  })()`;
  for (const tab of ['summary', 'notes', 'snippets', 'transcript', 'chat']) {
    await b.clickOn(`.tab[data-tab="${tab}"]`);
    await b.waitFor(`document.querySelector('.tab[aria-selected="true"]')?.dataset.tab === '${tab}'`);
    await sleep(150);
    const s = await b.evaluate(state);
    assert.equal(s.overflow, 'auto', `${tab}: the side column has its own scroll`);
    assert.notEqual(s.cap, '', `${tab}: and a height cap`);
    assert.equal(s.fits, true, `${tab}: it ends above the bottom of the window`);
  }
  assert.deepEqual(b.errors, []);
});

test('web panel: an answer that is not what was wanted can be cleared, and the panel is ready to search again', { skip, timeout: 60000 }, async (t) => {
  const { b } = await boot(t);
  await b.evaluate(`import('/web-panel.js').then((m) => {
    const root = document.createElement('div'); root.id = 'wp'; document.querySelector('#main').prepend(root);
    window.__searches = 0;
    window.__panel = m.mountWebPanel(root, { bare: true, title: 'Search the web', avail: { ok: true, provider: 'brave' }, queries: [{ id: 'q0', who: '', q: 'marl', on: true }],
      search: async () => { window.__searches++; return { provider: 'brave', asked: 1, errors: [], results: [{ title: 'Marl', uri: 'https://example.com/marl', snippet: 'A library.', who: '', q: 'marl' }] }; } });
    return true;
  })`);
  await b.clickOn('#wp [data-web-open]');
  await b.waitFor(`!!document.querySelector('#wp [data-web-go]')`);
  await b.clickOn('#wp [data-web-go]');
  await b.waitFor(`document.querySelectorAll('#wp a[href="https://example.com/marl"]').length > 0`);
  assert.equal(await b.evaluate(`!!document.querySelector('#wp [data-web-clear]')`), true, 'an answer can be cleared');
  await b.clickOn('#wp [data-web-clear]');
  assert.equal(await b.evaluate(`document.querySelectorAll('#wp a[href="https://example.com/marl"]').length`), 0, 'the results are gone');
  assert.equal(await b.evaluate(`window.__panel.answer`), null);
  assert.equal(await b.evaluate(`!!document.querySelector('#wp [data-web-clear]')`), false);
  assert.equal(await b.evaluate(`!!document.querySelector('#wp [data-web-open]')`), true, 'and the button to search is back');
  await b.clickOn('#wp [data-web-open]');
  await b.waitFor(`document.querySelector('#wp [data-wq-q]')?.value === 'marl'`);   // the searches were kept for the next try
  assert.equal(await b.evaluate('window.__searches'), 1, 'clearing did not search again');
  assert.deepEqual(b.errors, []);
});

test('long lists: a page list shows a page and "Show more" adds the next; a list in a panel gets a fixed height with its own scroll', { skip, timeout: 60000 }, async (t) => {
  const { b } = await boot(t);
  await b.evaluate(`(() => {
    const page = document.querySelector('#main .page');
    const cards = document.createElement('section'); cards.id = 'long-page';
    cards.innerHTML = '<div class="cards">' + Array.from({ length: 60 }, (_, i) => '<div class="card">Card ' + (i + 1) + '</div>').join('') + '</div>';
    const panel = document.createElement('section'); panel.className = 'panel'; panel.id = 'long-panel';
    panel.innerHTML = '<div class="list">' + Array.from({ length: 30 }, (_, i) => '<div class="li" style="padding:12px">Row ' + (i + 1) + '</div>').join('') + '</div>';
    page.append(cards, panel);
  })()`);
  await b.waitFor(`!!document.querySelector('#long-page .cap-more button')`);
  const shown = () => b.evaluate(`[...document.querySelectorAll('#long-page .card')].filter((c) => !c.classList.contains('cap-hidden')).length`);
  assert.equal(await shown(), 24, 'one page of the page list');
  await b.clickOn('#long-page .cap-more button');
  await sleep(100);
  assert.equal(await shown(), 48, 'the next page');
  await b.clickOn('#long-page .cap-more button');
  await sleep(100);
  assert.equal(await shown(), 60, 'the last rows');
  assert.equal(await b.evaluate(`document.querySelector('#long-page .cap-more').hidden`), true, 'and no button left');
  const panel = await b.evaluate(`(() => { const l = document.querySelector('#long-panel .list'); return [l.classList.contains('scroll-list'), l.clientHeight <= 441, l.scrollHeight > l.clientHeight]; })()`);
  assert.deepEqual(panel, [true, true, true], 'the panel list scrolls inside a fixed height');
  assert.deepEqual(b.errors, []);
});

test('pickers: a list that opens under the pointer takes the release without closing the dialog it is in', { skip, timeout: 60000 }, async (t) => {
  const { b } = await boot(t);
  await openModal(b, '<input type="date" id="d3">');
  await settled(b, '#d3');
  // press on the field, release over the list that opened there: the browser reports the click on the dialog itself
  const [x, y] = await b.centre('#d3');
  await b.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
  await b.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
  await b.waitFor(`!!document.querySelector('dialog .menu.datepick')`);
  await settled(b, '.menu.datepick');
  const [mx, my] = await b.centre('.menu.datepick');
  await b.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: mx, y: my, button: 'left', clickCount: 1 });
  await sleep(150);
  assert.equal(await b.evaluate(`!!document.querySelector('dialog[open]')`), true, 'the dialog is still open');
  // and a real click on the backdrop still closes it
  await b.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 3, y: 3 });
  await b.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: 3, y: 3, button: 'left', clickCount: 1 });
  await b.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: 3, y: 3, button: 'left', clickCount: 1 });
  await sleep(200);
  assert.equal(await b.evaluate(`!!document.querySelector('dialog[open]')`), false, 'a click on the backdrop closes the dialog');
});

// ---------- the two workspaces (specs/insights-workspace) ----------
function seedInsights(app) {
  const now = Date.now();
  for (let i = 0; i < 6; i++) {
    const n = app.notes.create({ title: i ? `Sync ${i}` : 'Pricing review', status: 'done', createdAt: now - i * 3 * 86400000, attendees: [{ name: 'Rui Costa', email: 'rui@x.pt' }], summary: 'We agreed to move the pricing change to February.' });
    app.knowledge.addNoteTopic(n.id, 'Pricing');
    if (i < 2) app.knowledge.addAction(n.id, { text: `Send the deck ${i}`, owner: 'Rui Costa' });
  }
}

test('workspaces: Insights from the rail, its widgets and the card draw, Studio comes back, and the choice is kept', { skip, timeout: 60000 }, async (t) => {
  const { app, b } = await boot(t, { motion: false });
  seedInsights(app);
  await clickUntil(b, '.rail .ws-door', `location.hash === '#/insights' && !!document.querySelector('.insights .ins-card .ins-card-title')`);
  assert.equal(app.settings.get('workspace'), 'insights', 'the choice is saved');
  assert.equal(await b.evaluate(`getComputedStyle(document.querySelector('#sidebar')).display`), 'none', 'no side menu in Insights');
  // every default widget drew something (no skeleton left, no error)
  await b.waitFor(`![...document.querySelectorAll('.ins-widget .ins-skel')].length`, 8000);
  const ids = await b.evaluate(`[...document.querySelectorAll('.ins-widget')].map((w) => w.dataset.widget)`);
  assert.deepEqual(ids, [...app.settings.get('insightsLayout').left, ...app.settings.get('insightsLayout').right]);
  assert.equal(await b.evaluate(`document.querySelector('[data-widget="todo"]').textContent.includes('Send the deck 0')`), true);
  assert.equal(await b.evaluate(`document.querySelector('[data-widget="topics"]').textContent.includes('Pricing')`), true);
  assert.equal(await b.evaluate(`!!document.querySelector('.ins-widget .ins-none .ic')`), false, 'no widget failed');
  // the card turns
  const first = await b.evaluate(`document.querySelector('.ins-card-title').textContent`);
  await b.clickOn('.ins-pager [data-card="1"]');
  assert.notEqual(await b.evaluate(`document.querySelector('.ins-card-title').textContent`), first);
  // back to Studio: the doors are there again
  await b.clickOn('[data-top="studio"]');
  await b.waitFor(`location.hash === '#/' && getComputedStyle(document.querySelector('#sidebar')).display !== 'none' && !!document.querySelector('.rail .door')`);
  assert.equal(app.settings.get('workspace'), 'studio');
  assert.deepEqual(b.errors, []);
});

// What is on screen the moment a view transition takes its picture of the new page and starts the circle (vt.ready), and how much
// the page moves from the click until a second after the circle has stopped (layout-shift).
const SPY = `(() => {
  window.__vt = 0; window.__snaps = []; window.__shift = 0;
  new PerformanceObserver((l) => { for (const e of l.getEntries()) if (!e.hadRecentInput) window.__shift += e.value; }).observe({ type: 'layout-shift', buffered: false });
  const f = document.startViewTransition.bind(document);
  document.startViewTransition = (cb) => {
    window.__vt++;
    const vt = f(cb);
    vt.ready.then(() => window.__snaps.push({
      insights: !!document.querySelector('.insights'), card: !!document.querySelector('.insights .ins-card-title'), skeletons: document.querySelectorAll('.ins-skel').length,
      sidebar: getComputedStyle(document.querySelector('#sidebar')).display, page: !!document.querySelector('#main .page'), widgets: document.querySelectorAll('.ins-widget').length,
    })).catch(() => {});
    window.__finished = vt.finished.then(() => true, () => true);
    return vt;
  };
})()`;

test('workspaces: Studio and Insights switch through a circle that grows from the control, and the page is drawn inside it', { skip, timeout: 60000 }, async (t) => {
  const { app, b } = await boot(t, { motion: true });
  seedInsights(app);
  await b.evaluate(SPY);
  await b.clickOn('.rail .ws-door');
  await b.waitFor(`window.__vt === 1`, 5000);   // the setting is saved first, then the circle starts: once

  await b.waitFor(`location.hash === '#/insights' && !!document.querySelector('.insights .ins-card .ins-card-title')`, 10000);
  await b.evaluate(`window.__finished`);   // the circle has finished: the page takes clicks again
  await sleep(1000);
  await b.clickOn('[data-top="studio"]');
  await b.waitFor(`location.hash === '#/' && !!document.querySelector('.rail .door')`, 10000);
  await b.evaluate(`window.__finished`);
  await sleep(1000);
  assert.equal(await b.evaluate(`window.__vt`), 2);
  assert.equal(app.settings.get('workspace'), 'studio');
  assert.deepEqual(b.errors, []);
});

test('workspaces: the circle opens on a finished page, and nothing moves once it is on screen', { skip, timeout: 60000 }, async (t) => {
  const { app, b } = await boot(t, { motion: true });
  seedInsights(app);
  await b.evaluate(SPY);
  await b.clickOn('.rail .ws-door');
  await b.waitFor(`window.__snaps.length === 1`, 10000);
  const [toInsights] = await b.evaluate(`window.__snaps`);
  assert.equal(toInsights.insights, true, 'the Insights page is what the circle opens onto, not the Studio page in the new frame');
  assert.equal(toInsights.sidebar, 'none', 'the frame is Insights too');
  assert.equal(toInsights.card, true, 'the card in the middle is drawn');
  assert.ok(toInsights.widgets > 0);
  assert.equal(toInsights.skeletons, 0, 'no widget is still a grey bar');
  await b.evaluate(`window.__finished`);
  await sleep(1000);
  await b.clickOn('[data-top="studio"]');
  await b.waitFor(`window.__snaps.length === 2`, 10000);
  const toStudio = (await b.evaluate(`window.__snaps`))[1];
  assert.equal(toStudio.page, true, 'Studio\'s page is drawn when the circle opens');
  assert.equal(toStudio.insights, false, 'Insights is gone from the new frame');
  assert.notEqual(toStudio.sidebar, 'none', 'the rail is back');
  await b.evaluate(`window.__finished`);
  await sleep(1000);
  const shift = await b.evaluate(`window.__shift`);
  assert.ok(shift < 0.02, `the page moved after the switch (layout shift ${shift.toFixed(3)})`);
  assert.deepEqual(b.errors, []);
});

test('workspaces: a second switch asked for while one runs joins it and does not start another circle', { skip, timeout: 60000 }, async (t) => {
  const { app, b } = await boot(t, { motion: true });
  seedInsights(app);
  await b.evaluate(SPY);
  await b.evaluate(`Promise.all([window.wb.setWorkspace('insights'), window.wb.setWorkspace('insights')]).then(() => true)`);
  await b.evaluate(`window.__finished`);
  assert.equal(await b.evaluate(`window.__vt`), 1);
  assert.equal(app.settings.get('workspace'), 'insights');
  assert.deepEqual(b.errors, []);
});

test('workspaces: the search bar finds as you type, opens a result with the keyboard, and Enter asks', { skip, timeout: 60000 }, async (t) => {
  const { app, b } = await boot(t);
  seedInsights(app);
  await goTo(b, '#/insights');
  await b.waitFor(`!!document.querySelector('#ins-q')`);
  await b.clickOn('#ins-q');
  await b.insertText('pricing');
  await b.waitFor(`!document.querySelector('#ins-hits').hidden && document.querySelectorAll('#ins-hits .ins-hit[data-i]').length > 0`);
  assert.equal(await b.evaluate(`document.querySelector('#ins-q').getAttribute('aria-expanded')`), 'true');
  assert.equal(await b.evaluate(`!!document.querySelector('#ins-hits [data-ask]')`), true, 'asking the AI is always offered');
  await b.press('ArrowDown', 'ArrowDown', 40);
  assert.equal(await b.evaluate(`document.querySelector('#ins-q').getAttribute('aria-activedescendant')`), 'ins-hit-0');
  const onInsights = await pageId(b);
  await b.press('Enter', 'Enter', 13);
  await b.waitFor(`location.hash.startsWith('#/note/')`);
  await pageDrawn(b, onInsights);   // the note is drawn: Insights, with its search box still holding "pricing", is gone from the screen
  // back, and Enter with nothing chosen asks: the conversation takes the middle with the question in it
  await goTo(b, '#/insights');
  await b.waitFor(`!!document.querySelector('#ins-q')`);
  await b.clickOn('#ins-q');
  await b.insertText('What did we decide?');
  await b.press('Enter', 'Enter', 13);
  await b.waitFor(`document.querySelector('.insights').dataset.stage === 'chat' && [...document.querySelectorAll('#chatlog .bubble.user')].some((x) => x.textContent === 'What did we decide?')`);
  assert.equal(await b.evaluate(`document.querySelector('#ins-q').value`), '', 'the bar is cleared for the next question');
  assert.equal(await b.evaluate(`!!document.querySelector('.ins-stagetabs:not([hidden])')`), true, 'and the way back to the card is shown');
  // no AI server runs here: the one error is that it cannot be reached (shown to the person by fail())
  assert.deepEqual(b.errors.filter((e) => !/Cannot reach the LLM server/.test(e)), []);
});

test('workspaces: every widget draws at once, the new ones with what was seeded', { skip, timeout: 60000 }, async (t) => {
  const { app, b } = await boot(t);
  seedInsights(app);
  app.tasks.add({ text: 'Book the venue', dueAt: Date.now() - 86400000 });
  app.reminders.create({ text: 'Call the bank', dueAt: Date.now() + 2 * 86400000 });
  const space = app.notes.createFolder('Customers');
  const ids = await b.evaluate(`import('/insights-layout.js').then((m) => m.WIDGET_IDS)`);
  await b.evaluate(`import('/lib.js').then(async (L) => { L.S.settings = await L.api('PUT', '/api/settings', { workspace: 'insights', insightsLayout: { left: ${JSON.stringify(ids.slice(0, 15))}, right: ${JSON.stringify(ids.slice(15))} } }); return true; })`);
  await b.evaluate(`location.hash = '#/insights'`);
  await b.waitFor(`document.querySelectorAll('.ins-widget').length === ${ids.length}`, 10000);
  await b.waitFor(`![...document.querySelectorAll('.ins-widget .ins-skel')].length`, 10000);
  assert.deepEqual(await b.evaluate(`[...document.querySelectorAll('.ins-widget')].filter((w) => w.querySelector('.ins-none .ic')).map((w) => w.dataset.widget + ': ' + w.textContent)`), [], 'no widget failed');
  const text = (id) => b.evaluate(`document.querySelector('[data-widget="${id}"]').textContent`);
  assert.match(await text('tasks'), /Book the venue/);
  assert.match(await text('reminders'), /Call the bank/);
  assert.match(await text('spaces'), new RegExp(space.name));
  assert.match(await text('weekdays'), /busiest day/, 'the seeded meetings fall on some day of the week');
  assert.match(await text('meetingtime'), /this week/);
  assert.deepEqual(b.errors, []);
});

test('workspaces: a widget is added, moved and removed, and the layout is kept', { skip, timeout: 60000 }, async (t) => {
  const { app, b } = await boot(t);
  // as the page itself saves it (the page's own copy of the settings follows)
  await b.evaluate(`import('/lib.js').then(async (L) => { L.S.settings = await L.api('PUT', '/api/settings', { workspace: 'insights', insightsLayout: { left: ['stats', 'todo'], right: [] } }); return true; })`);
  await b.evaluate(`location.hash = '#/insights'`);
  await b.waitFor(`document.querySelectorAll('.ins-widget').length === 2`);
  await b.clickOn('[data-act="customise"]');
  await b.waitFor(`!!document.querySelector('.insights.editing [data-add="right"]')`);
  await b.clickOn('[data-add="right"]');
  await b.waitFor(`!!document.querySelector('dialog[open] [data-pick="topics"]')`);
  assert.equal(await b.evaluate(`document.querySelectorAll('dialog[open] [data-pick]').length`), 28, 'the gallery offers every widget not on the page (30 known, 2 shown)');
  await settled(b, 'dialog[open] [data-pick="topics"]');
  await b.clickOn('dialog[open] [data-pick="topics"]');
  await b.waitFor(`!!document.querySelector('[data-side="right"] [data-widget="topics"]')`);
  assert.deepEqual(app.settings.get('insightsLayout'), { left: ['stats', 'todo'], right: ['topics'] });
  await b.clickOn('[data-widget="todo"] [data-move="up"]');
  await b.waitFor(`document.querySelector('[data-side="left"] .ins-widget')?.dataset.widget === 'todo'`);
  await b.clickOn('[data-widget="stats"] [data-move="across"]');
  await b.waitFor(`document.querySelector('[data-side="right"] .ins-widget')?.dataset.widget === 'stats'`);
  // dragged with the mouse: from the top of the left side to the top of the right, above stats
  await b.evaluate(`(() => {
    const dt = new DataTransfer(), w = document.querySelector('[data-widget="todo"]'), to = document.querySelector('[data-side="right"] [data-widget="stats"]');
    const r = to.getBoundingClientRect(), y = r.top + 2;
    w.dispatchEvent(new DragEvent('dragstart', { bubbles: true, dataTransfer: dt }));
    to.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt, clientY: y }));
    to.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt, clientY: y }));
    return true; })()`);
  await b.waitFor(`[...document.querySelectorAll('[data-side="right"] .ins-widget')].map((w) => w.dataset.widget).join() === 'todo,stats,topics'`);
  assert.deepEqual(app.settings.get('insightsLayout'), { left: [], right: ['todo', 'stats', 'topics'] });
  await b.clickOn('[data-widget="todo"] [data-move="across"]');
  await b.waitFor(`document.querySelector('[data-side="left"] .ins-widget')?.dataset.widget === 'todo'`);
  await b.clickOn('[data-widget="topics"] [data-remove]');
  await b.waitFor(`!document.querySelector('[data-widget="topics"]')`);
  assert.deepEqual(app.settings.get('insightsLayout'), { left: ['todo'], right: ['stats'] });
  assert.deepEqual(b.errors, []);
});

// ---------- Home: the "To do" panel is the Tasks list ----------
test('Home To do shows tasks from every source and ticking one ticks its action item', { skip, timeout: 60000 }, async (t) => {
  const { app, b } = await boot(t);
  const n = app.notes.create({ title: 'Pricing review', status: 'done' });
  const a = app.knowledge.addAction(n.id, { text: 'Send the pricing sheet' });          // nobody's: mine
  app.knowledge.addAction(n.id, { text: 'Ana sends the deck', owner: 'Ana' });           // somebody else's: not on my list
  app.tasks.add({ text: 'Buy a cable' });                                                // typed by hand
  await b.evaluate(`location.hash = '#/'`);
  await b.waitFor(`!!document.querySelector('#todos .todo')`, 10000);
  const rows = await b.evaluate(`[...document.querySelectorAll('#todos .todo .t')].map((x) => x.textContent).sort()`);
  assert.deepEqual(rows, ['Buy a cable', 'Send the pricing sheet']);
  assert.equal(await b.evaluate(`document.querySelector('#todos').closest('section').querySelector('.panel-head a').getAttribute('href')`), '#/tasks');
  await b.clickOn(`#todos .todo[data-key="action:${a.id}"] .cbx`);
  await b.waitFor(`document.querySelector('#todos .todo[data-key="action:${a.id}"]')?.classList.contains('done')`, 5000);
  assert.equal(app.knowledge.getAction(a.id).done, true, 'the action item itself is ticked');
  await b.clickOn(`#todos .todo[data-key="action:${a.id}"] .cbx`);
  await b.waitFor(`!document.querySelector('#todos .todo[data-key="action:${a.id}"]').classList.contains('done')`, 5000);
  assert.equal(app.knowledge.getAction(a.id).done, false, 'unticking reopens it');
});

// ---------- Ask AI is the middle of Insights; the widgets do things ----------
const useInsights = (b, layout) => b.evaluate(`import('/lib.js').then(async (L) => { L.S.settings = await L.api('PUT', '/api/settings', { workspace: 'insights', insightsLayout: ${JSON.stringify(layout)} }); return true; })`);
const until = async (fn, ms = 6000) => { for (let i = 0; i < ms / 50; i++) { if (await fn()) return true; await new Promise((r) => setTimeout(r, 50)); } return false; };

test('Ask AI: Insights has no second Ask tab, #/chat is the same stage, and a settings sentence is answered, applied and undone', { skip, timeout: 60000 }, async (t) => {
  const { app, b } = await boot(t);
  seedInsights(app);
  await useInsights(b, { left: ['stats'], right: [] });
  await b.evaluate(`location.hash = '#/insights'`);
  await b.waitFor(`!!document.querySelector('.insights #ins-q')`);
  assert.equal(await b.evaluate(`!!document.querySelector('.ins-tab[href="#/chat"]')`), false, 'Insights is Ask: no second tab for it');
  await b.evaluate(`location.hash = '#/chat'`);
  await b.waitFor(`!!document.querySelector('.insights.ask-only #ins-q') && !!document.querySelector('.ins-card .ins-card-title')`);
  assert.equal(await b.evaluate(`document.querySelectorAll('.ins-side').length`), 0, 'the same middle, without the widgets');
  await b.clickOn('#ins-q');
  await b.insertText('turn on the teleprompter');
  await b.press('Enter', 'Enter', 13);
  await b.waitFor(`[...document.querySelectorAll('#chatlog .bubble.assistant')].some((x) => x.textContent.includes('Teleprompter') && !!x.querySelector('[data-undo]'))`);
  assert.equal(app.settings.get('teleprompter').enabled, true, 'the setting changed');
  assert.equal(await b.evaluate(`!!document.querySelector('#chatlog .setting-line a[href*="settings/assistant"]')`), true, 'and says where it lives');
  await b.clickOn('#chatlog [data-undo]');
  assert.ok(await until(() => app.settings.get('teleprompter').enabled === false), 'Undo puts it back');
  // something that is not ours to change is only pointed to
  await b.clickOn('#ins-q');
  await b.insertText('connect Google');
  await b.press('Enter', 'Enter', 13);
  await b.waitFor(`[...document.querySelectorAll('#chatlog .bubble.assistant')].some((x) => x.querySelector('a[href="#/integrations?open=google"]'))`);
  assert.deepEqual(b.errors, []);
});

test('widgets: a day opens the calendar, a task is ticked, capture adds, and the month turns', { skip, timeout: 60000 }, async (t) => {
  const { app, b } = await boot(t);
  seedInsights(app);
  const task = app.tasks.add({ text: 'Book the venue', dueAt: Date.now() + 86400000 });
  await useInsights(b, { left: ['tasks', 'capture', 'recorder', 'sync', 'waiting'], right: ['month', 'reminders'] });
  await b.evaluate(`location.hash = '#/insights'`);
  await b.waitFor(`document.querySelectorAll('.ins-widget').length === 7 && ![...document.querySelectorAll('.ins-widget .ins-skel')].length`, 10000);
  // the month: every day is a link, the arrows turn it
  const title = () => b.evaluate(`document.querySelector('[data-widget="month"] .ins-monthname').textContent`);
  const now = await title();
  await b.clickOn('[data-widget="month"] [data-wact="next"]');
  await b.waitFor(`document.querySelector('[data-widget="month"] .ins-monthname').textContent !== ${JSON.stringify(now)}`);
  await b.clickOn('[data-widget="month"] [data-wact="now"]');
  await b.waitFor(`document.querySelector('[data-widget="month"] .ins-monthname').textContent === ${JSON.stringify(now)}`);
  const onWidgets = await pageId(b);
  await b.clickOn('[data-widget="month"] a.ins-day.today');
  await b.waitFor(`location.hash.startsWith('#/calendar?date=')`);
  await pageDrawn(b, onWidgets);   // the calendar is drawn before the test leaves it
  await goTo(b, '#/insights');
  await b.waitFor(`document.querySelectorAll('.ins-widget').length === 7 && ![...document.querySelectorAll('.ins-widget .ins-skel')].length`, 10000);
  // capture: a task typed here is a task
  // a widget repaint (wb:refresh, debounced 600 ms) can replace the input just after the click and swallow the typing; once the input has focus
  // repaints leave it alone, so type again until the text is really there
  const typed = () => b.evaluate(`document.querySelector('[data-widget="capture"] input[name="text"]').value === 'Buy milk'`);
  for (let i = 0; i < 4 && !(await typed()); i++) {
    await b.clickOn('[data-widget="capture"] input[name="text"]');
    await b.insertText('Buy milk');
  }
  assert.ok(await typed(), 'the text reached the capture box');
  await b.clickOn('[data-widget="capture"] button[type="submit"]');
  assert.ok(await until(() => app.tasks.list({ status: 'open' }).some((x) => x.title === 'Buy milk')), 'the task was added');
  await b.waitFor(`document.querySelector('[data-widget="tasks"]').textContent.includes('Buy milk')`);   // and the Tasks widget shows it without a reload
  // a tick box marks it done
  assert.ok(task);
  for (let i = 0; i < 4 && app.tasks.list({ status: 'open' }).length !== 1; i++) {   // a repaint can swallow the click: click again
    await b.clickOn('[data-widget="tasks"] .ins-check');
    await until(() => app.tasks.list({ status: 'open' }).length === 1, 1500);
  }
  assert.ok(await until(() => app.tasks.list({ status: 'open' }).length === 1), 'a task was ticked off');
  assert.deepEqual(b.errors, []);
});

test('widgets: reminders can be done or snoozed, and the recorder says when nothing is recording', { skip, timeout: 60000 }, async (t) => {
  const { app, b } = await boot(t);
  const r = app.reminders.create({ text: 'Call the bank', dueAt: Date.now() - 60000 });   // due now: the ones that can be put off
  await useInsights(b, { left: ['reminders', 'recorder'], right: [] });
  await b.evaluate(`location.hash = '#/insights'`);
  await b.waitFor(`document.querySelector('[data-widget="reminders"]')?.textContent.includes('Call the bank')`);
  assert.equal(await b.evaluate(`!!document.querySelector('[data-widget="recorder"] [data-wact="start"]')`), true, 'a way to start when nothing records');
  const before = app.reminders.get(r.id).dueAt;
  await b.clickOn('[data-widget="reminders"] [data-wact="rsnooze"]');
  assert.ok(await until(() => app.reminders.get(r.id).dueAt > before), 'snoozed');
  // the page redraws the row (no snooze for one that is not due any more): click Done only once it has, not at the old position
  await b.waitFor(`!document.querySelector('[data-widget="reminders"] [data-wact="rsnooze"]')`);
  await b.clickOn('[data-widget="reminders"] [data-wact="rdone"]');
  assert.ok(await until(() => app.reminders.get(r.id).state === 'done'), 'done');
  await b.waitFor(`!document.querySelector('[data-widget="reminders"]').textContent.includes('Call the bank')`);
  assert.deepEqual(b.errors, []);
});
