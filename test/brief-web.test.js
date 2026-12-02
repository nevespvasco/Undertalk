'use strict';
// The brief's "From the internet" section (ui/brief-web.js): what it says when the search worked, found nothing, or
// could not ask at all. A search that never got an answer must not read as "nothing found" or "found by".
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const load = () => import(pathToFileURL(path.join(__dirname, '..', 'ui', 'brief-web.js')).href);
const t = (s, vars) => (vars ? Object.entries(vars).reduce((out, [k, v]) => out.replaceAll(`{${k}}`, String(v)), s) : s);
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const safeUrl = (u) => (/^https?:\/\//i.test(u) ? u : '#');
const icon = (name) => `<i data-icon="${name}"></i>`;
const MEETING = 'Pombal AI Talks #1';
const h = { t, esc, safeUrl, icon, label: 'DuckDuckGo', meeting: MEETING };
const HELD = 'DuckDuckGo is holding back automated questions right now (HTTP 202).';

test('brief web: every question failed the same way → one warning with the reason once, a retry and the settings', async () => {
  const { webSection } = await load();
  const html = webSection({ provider: 'duckduckgo', asked: 2, results: [], errors: [{ who: MEETING, error: HELD }, { who: 'Ana', error: HELD }] }, h);
  assert.doesNotMatch(html, /Nothing turned up|Nothing found/, 'the web was never asked, so it cannot have found nothing');
  assert.doesNotMatch(html, /Searched with|Found by/, 'nothing was searched, so nothing is credited to anyone');
  assert.equal(html.match(/holding back/g).length, 1, 'the same reason is said once');
  assert.match(html, /class="banner warn web-problem"/);
  assert.match(html, /Could not search the web/);
  assert.match(html, /data-web-retry/);
  assert.match(html, /data-web-settings/);
});

test('brief web: every question failed in different ways → one line per reason, naming who (the meeting as "this meeting")', async () => {
  const { webSection } = await load();
  const html = webSection({ asked: 2, results: [], errors: [{ who: MEETING, error: 'timeout' }, { who: 'Ana', error: HELD }] }, h);
  assert.doesNotMatch(html, /Nothing turned up|Searched with/);
  assert.match(html, /this meeting: timeout/);
  assert.match(html, /Ana: DuckDuckGo/);
});

test('brief web: some answered with nothing, some failed → "nothing turned up", the failures grouped with a retry', async () => {
  const { webSection } = await load();
  const html = webSection({ asked: 3, results: [], errors: [{ who: 'Rui', error: HELD }, { who: 'Ana', error: HELD }] }, h);
  assert.match(html, /Nothing turned up on the public web/);
  assert.match(html, /Some searches did not go through/);
  assert.match(html, /Rui, Ana: DuckDuckGo/);
  assert.match(html, /data-web-retry/);
  assert.match(html, /Searched with DuckDuckGo\./);
  assert.doesNotMatch(html, /nothing is kept/, 'nothing was found, so there is nothing to not keep');
});

test('brief web: results are grouped under who they are about, each a row with the site and the snippet', async () => {
  const { webSection } = await load();
  const html = webSection({ asked: 2, results: [
    { title: 'Talk', uri: 'https://www.pombal.example/t', snippet: 'A meetup.', who: MEETING },
    { title: 'Ana Silva', uri: 'https://conf.example/ana', snippet: '', who: 'Ana' },
  ], errors: [] }, h);
  assert.match(html, /About this meeting[\s\S]*href="https:\/\/www\.pombal\.example\/t"[\s\S]*About Ana[\s\S]*href="https:\/\/conf\.example\/ana"/, 'the meeting first, then each person');
  assert.match(html, /<span class="web-host">pombal\.example<\/span> · A meetup\./, 'the site, without www, before the snippet');
  assert.match(html, /target="_blank" rel="noopener noreferrer"/);
  assert.match(html, /Searched with DuckDuckGo\. Links open in your browser; nothing is kept\./);
  assert.doesNotMatch(html, /web-problem|Nothing turned up/);
});

test('brief web: results and a failure → both, the failure as a warning with a retry', async () => {
  const { webSection } = await load();
  const html = webSection({ asked: 2, results: [{ title: 'Talk', uri: 'https://x.example/t', snippet: 's', who: MEETING }], errors: [{ who: 'Ana', error: 'timeout' }] }, h);
  assert.match(html, /href="https:\/\/x\.example\/t"/);
  assert.match(html, /Some searches did not go through[\s\S]*Ana: timeout/);
});

test('brief web: what came from the web is escaped, and a link that is not http(s) never becomes one', async () => {
  const { webSection } = await load();
  const html = webSection({ asked: 1, results: [{ title: '<b>x</b>', uri: 'javascript:alert(1)', snippet: '<img src=x>', who: '<Ana>' }], errors: [] }, h);
  assert.doesNotMatch(html, /<b>x<\/b>|<img|javascript:|<Ana>/);
  assert.match(html, /About &lt;Ana&gt;/);
});

test('brief web: the provider was not available → its reason in a warning, with the settings', async () => {
  const { webSection } = await load();
  const html = webSection({ results: [], errors: [], error: 'Add a key <first>' }, h);
  assert.match(html, /Add a key &lt;first&gt;/);
  assert.match(html, /data-web-settings/);
  assert.doesNotMatch(html, /data-web-retry/, 'trying again cannot help until the settings change');
});

test('brief web: an older answer without "asked" and only failures is still read as "could not search"', async () => {
  const { webSection } = await load();
  const html = webSection({ results: [], errors: [{ who: 'T', error: HELD }] }, h);
  assert.doesNotMatch(html, /Nothing turned up|Searched with/);
  assert.match(html, /Could not search the web/);
});

test('brief web: questions Wikipedia answered for the chosen service are not "could not search"; the note says so once', async () => {
  const { webSection } = await load();
  const html = webSection({ provider: 'duckduckgo', asked: 2, fallback: 'Wikipedia', results: [
    { title: 'Pombal', uri: 'https://en.wikipedia.org/wiki/Pombal', snippet: 'town', who: MEETING, via: 'Wikipedia' },
  ], errors: [{ who: MEETING, error: HELD, fallback: true }, { who: 'Ana', error: HELD, fallback: true }] }, h);
  assert.doesNotMatch(html, /Could not search the web|Some searches did not go through/);
  assert.equal(html.match(/holding back/g).length, 1, 'the reason once');
  assert.match(html, /DuckDuckGo did not answer, so Wikipedia was asked instead\./);
  assert.match(html, /data-web-retry/, 'DuckDuckGo can still be tried again');
  assert.match(html, /Searched with Wikipedia\. Links open in your browser; nothing is kept\./, 'credit goes to who answered');
});

test('brief web: some from the chosen service, some from Wikipedia → both credited', async () => {
  const { webSection } = await load();
  const html = webSection({ provider: 'duckduckgo', asked: 2, fallback: 'Wikipedia', results: [
    { title: 'Talk', uri: 'https://pombal.example/t', snippet: '', who: MEETING },
    { title: 'Ana', uri: 'https://en.wikipedia.org/wiki/Ana', snippet: '', who: 'Ana', via: 'Wikipedia' },
  ], errors: [{ who: 'Ana', error: HELD, fallback: true }] }, h);
  assert.match(html, /Searched with DuckDuckGo and Wikipedia\./);
});

test('brief web: Wikipedia answered with nothing → "nothing turned up", not a failure', async () => {
  const { webSection } = await load();
  const html = webSection({ provider: 'duckduckgo', asked: 1, fallback: 'Wikipedia', results: [], errors: [{ who: MEETING, error: HELD, fallback: true }] }, h);
  assert.doesNotMatch(html, /Could not search the web/);
  assert.match(html, /Nothing turned up on the public web/);
  assert.match(html, /Searched with Wikipedia\./);
});
