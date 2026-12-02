'use strict';
// The brief's web card (ui/brief-web.js): the searches before they go out, and what it says when the search worked, found
// nothing, or could not ask at all. A search that never got an answer must not read as "nothing found" or "found by".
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
const QM = '"Pombal AI Talks" 2026';
const QA = '"Ana Silva" acme.pt';

test('brief web: every search failed the same way → one warning with the reason once, retry, edit and settings', async () => {
  const { webSection } = await load();
  const html = webSection({ provider: 'duckduckgo', asked: 2, results: [], errors: [{ who: MEETING, q: QM, error: HELD }, { who: 'Ana', q: QA, error: HELD }] }, h);
  assert.doesNotMatch(html, /Nothing about this|Nothing turned up/, 'the web was never asked, so it cannot have found nothing');
  assert.doesNotMatch(html, /Searched with/, 'nothing was searched, so nothing is credited to anyone');
  assert.equal(html.match(/holding back/g).length, 1, 'the same reason is said once');
  assert.match(html, /class="banner warn web-problem"/);
  assert.match(html, /Could not search the web/);
  assert.match(html, /data-web-retry/);
  assert.match(html, /data-web-edit/);
  assert.match(html, /data-web-settings/);
});

test('brief web: every search failed in different ways → one line per reason, naming who (the meeting as "This meeting")', async () => {
  const { webSection } = await load();
  const html = webSection({ asked: 2, results: [], errors: [{ who: MEETING, q: QM, error: 'timeout' }, { who: 'Ana', q: QA, error: HELD }] }, h);
  assert.doesNotMatch(html, /Nothing about this|Searched with/);
  assert.match(html, /This meeting: timeout/);
  assert.match(html, /Ana: DuckDuckGo/);
});

test('brief web: some answered with nothing, some failed → each search says which, the failures once with a retry', async () => {
  const { webSection } = await load();
  const html = webSection({ asked: 3, queries: [{ who: MEETING, q: QM }, { who: 'Rui', q: '"Rui"' }, { who: 'Ana', q: QA }], results: [],
    errors: [{ who: 'Rui', q: '"Rui"', error: HELD }, { who: 'Ana', q: QA, error: HELD }] }, h);
  assert.match(html, /This meeting[\s\S]*Nothing about this on the public web/);
  assert.match(html, /Some searches did not go through/);
  assert.match(html, /Rui, Ana: DuckDuckGo/);
  assert.match(html, /Not searched: the service did not answer/);
  assert.match(html, /data-web-retry/);
  assert.match(html, /Searched with DuckDuckGo\./);
  assert.doesNotMatch(html, /nothing is kept/, 'nothing was found, so there is nothing to not keep');
});

test('brief web: results are grouped by search, each showing the exact words sent, then the site and the snippet', async () => {
  const { webSection } = await load();
  const html = webSection({ asked: 2, queries: [{ who: MEETING, q: QM }, { who: 'Ana', q: QA }], results: [
    { title: 'Talk', uri: 'https://www.pombal.example/t', snippet: 'A meetup.', who: MEETING, q: QM },
    { title: 'Ana Silva', uri: 'https://conf.example/ana', snippet: '', who: 'Ana', q: QA },
  ], errors: [] }, h);
  assert.match(html, /This meeting[\s\S]*&quot;Pombal AI Talks&quot; 2026[\s\S]*href="https:\/\/www\.pombal\.example\/t"[\s\S]*Ana[\s\S]*&quot;Ana Silva&quot; acme\.pt[\s\S]*href="https:\/\/conf\.example\/ana"/, 'the meeting first, then each person, each with its words');
  assert.match(html, /<span class="web-host">pombal\.example<\/span> · A meetup\./, 'the site, without www, before the snippet');
  assert.match(html, /target="_blank" rel="noopener noreferrer"/);
  assert.match(html, /Searched with DuckDuckGo\. Links open in your browser; nothing is kept\./);
  assert.doesNotMatch(html, /web-problem|Nothing about this/);
});

test('brief web: results that do not mention the quoted words are left out behind a count, and shown on request', async () => {
  const { webSection } = await load();
  const web = { asked: 1, queries: [{ who: MEETING, q: QM }], results: [], hidden: [
    { title: 'What Happened to the China-US AI Talks?', uri: 'https://thediplomat.example/a', snippet: '', who: MEETING, q: QM },
    { title: 'COP31', uri: 'https://news.example/b', snippet: '', who: MEETING, q: QM },
  ], errors: [] };
  const closed = webSection(web, h);
  assert.match(closed, /2 results that do not mention “Pombal AI Talks” were left out · Show/);
  assert.match(closed, /Nothing about this on the public web/);
  assert.doesNotMatch(closed, /thediplomat/, 'hidden until asked');
  const shown = webSection(web, { ...h, showHidden: true });
  assert.match(shown, /class="web-hit off"[^>]*href="https:\/\/thediplomat\.example\/a"|href="https:\/\/thediplomat\.example\/a"/);
  assert.match(shown, /· Hide/);
});

test('brief web: results and a failure → both, the failure as a warning with a retry', async () => {
  const { webSection } = await load();
  const html = webSection({ asked: 2, results: [{ title: 'Talk', uri: 'https://x.example/t', snippet: 's', who: MEETING, q: QM }], errors: [{ who: 'Ana', q: QA, error: 'timeout' }] }, h);
  assert.match(html, /href="https:\/\/x\.example\/t"/);
  assert.match(html, /Some searches did not go through[\s\S]*Ana: timeout/);
});

test('brief web: what came from the web is escaped, and a link that is not http(s) never becomes one', async () => {
  const { webSection } = await load();
  const html = webSection({ asked: 1, results: [{ title: '<b>x</b>', uri: 'javascript:alert(1)', snippet: '<img src=x>', who: '<Ana>', q: '<q>' }], errors: [] }, h);
  assert.doesNotMatch(html, /<b>x<\/b>|<img|javascript:|<Ana>|<q>/);
  assert.match(html, /&lt;Ana&gt;/);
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
  assert.doesNotMatch(html, /Nothing about this|Searched with/);
  assert.match(html, /Could not search the web/);
});

test('brief web: searches Wikipedia answered for the chosen service are not "could not search"; the note says so once', async () => {
  const { webSection } = await load();
  const html = webSection({ provider: 'duckduckgo', asked: 2, fallback: 'Wikipedia', results: [
    { title: 'Pombal', uri: 'https://en.wikipedia.org/wiki/Pombal', snippet: 'town', who: MEETING, q: QM, via: 'Wikipedia' },
  ], errors: [{ who: MEETING, q: QM, error: HELD, fallback: true }, { who: 'Ana', q: QA, error: HELD, fallback: true }] }, h);
  assert.doesNotMatch(html, /Could not search the web|Some searches did not go through|Not searched/);
  assert.equal(html.match(/holding back/g).length, 1, 'the reason once');
  assert.match(html, /DuckDuckGo did not answer, so Wikipedia was asked instead\./);
  assert.match(html, /data-web-retry/, 'DuckDuckGo can still be tried again');
  assert.match(html, /Searched with Wikipedia\. Links open in your browser; nothing is kept\./, 'credit goes to who answered');
});

test('brief web: some from the chosen service, some from Wikipedia → both credited', async () => {
  const { webSection } = await load();
  const html = webSection({ provider: 'duckduckgo', asked: 2, fallback: 'Wikipedia', results: [
    { title: 'Talk', uri: 'https://pombal.example/t', snippet: '', who: MEETING, q: QM },
    { title: 'Ana', uri: 'https://en.wikipedia.org/wiki/Ana', snippet: '', who: 'Ana', q: QA, via: 'Wikipedia' },
  ], errors: [{ who: 'Ana', q: QA, error: HELD, fallback: true }] }, h);
  assert.match(html, /Searched with DuckDuckGo and Wikipedia\./);
});

test('brief web: Wikipedia answered with nothing → "nothing about this", not a failure', async () => {
  const { webSection } = await load();
  const html = webSection({ provider: 'duckduckgo', asked: 1, fallback: 'Wikipedia', queries: [{ who: MEETING, q: QM }], results: [], errors: [{ who: MEETING, q: QM, error: HELD, fallback: true }] }, h);
  assert.doesNotMatch(html, /Could not search the web/);
  assert.match(html, /Nothing about this on the public web/);
  assert.match(html, /Searched with Wikipedia\./);
});

// ---- the composer: what will be searched, shown and editable before anything is sent ----

test('brief web composer: one row per search with its tick, who and the words in a field; says where it goes and when', async () => {
  const { webComposer } = await load();
  const html = webComposer([
    { id: 'meeting', who: MEETING, q: QM, on: true },
    { id: 'p1', who: 'Ana Silva', q: QA, on: true },
    { id: 'p2', who: 'jsmith', q: 'jsmith corp.example', on: false, why: 'Only an email address: too vague to search on its own.' },
  ], { ...h, fallback: 'Wikipedia' });
  assert.equal(html.match(/data-wq-on=/g).length, 3);
  assert.match(html, /data-wq-on="0" checked/);
  assert.doesNotMatch(html, /data-wq-on="2" checked/, 'an email alone is not ticked');
  assert.match(html, /This meeting[\s\S]*&quot;Pombal AI Talks&quot; 2026/);
  assert.match(html, /too vague/);
  assert.match(html, /Sent to DuckDuckGo only when you press Search\. Nothing is kept\. If it does not answer, Wikipedia is asked instead\./);
  assert.match(html, /data-web-go >[\s\S]*Search \(2\)/, 'the button counts the ticked searches');
  assert.match(html, /data-wq-add/);
  assert.doesNotMatch(html, /data-wq-del/, 'suggested searches are unticked, not removed');
});

test('brief web: likely profiles sit above the other links, with why, and a post says how long ago', async () => {
  const { webSection } = await load();
  const html = webSection({ asked: 1, queries: [{ who: 'Ana Silva', q: QA }], results: [
    { title: 'Other Ana', uri: 'https://linkedin.com/in/ana-silva-2', snippet: 'Teacher', who: 'Ana Silva', q: QA },
    { title: 'Ana Silva', uri: 'https://linkedin.com/in/ana-silva', snippet: 'Acme', who: 'Ana Silva', q: QA, kind: 'profile', confidence: 'high', signals: ['Name in the title', 'The address is their name', 'Their company is mentioned'] },
    { title: 'Shipping', uri: 'https://x.com/ana-silva/status/99', snippet: 'A note', who: 'Ana Silva', q: QA, kind: 'post', theirs: true, published: '2026-11-29T12:00:00.000Z' },
    { title: 'Maybe', uri: 'https://github.com/maybe-ana', snippet: 'Works at Acme', who: 'Ana Silva', q: QA, kind: 'profile', confidence: 'possible', signals: ['Their company is mentioned'] },
    { title: 'A thread', uri: 'https://x.com/someone/status/1', snippet: 'Ana Silva is mentioned', who: 'Ana Silva', q: QA, kind: 'post' },
    { title: 'News', uri: 'https://news.example/a', snippet: 'Joins', who: 'Ana Silva', q: QA },
  ], errors: [] }, { ...h, now: Date.UTC(2026, 11, 2, 12) });
  const at = (uri) => html.indexOf(`href="${uri}"`);
  assert.ok(at('https://linkedin.com/in/ana-silva') < at('https://github.com/maybe-ana'), 'very likely before possibly');
  assert.ok(at('https://github.com/maybe-ana') < at('https://linkedin.com/in/ana-silva-2'), 'likely profiles before the other links');
  assert.ok(at('https://linkedin.com/in/ana-silva-2') < at('https://x.com/ana-silva/status/99'));
  assert.ok(at('https://x.com/ana-silva/status/99') < at('https://news.example/a'));
  assert.match(html, /Likely profiles/);
  assert.match(html, /Very likely the same person · Name in the title · The address is their name · Their company is mentioned/);
  assert.match(html, /Possibly the same person · Their company is mentioned/);
  assert.match(html, /Their post · 3 days ago/);
  assert.match(html, /class="web-kind">Post</);
  const namesake = html.slice(at('https://linkedin.com/in/ana-silva-2'), at('https://x.com/ana-silva/status/99'));
  assert.doesNotMatch(namesake, /web-why|same person/);
  assert.doesNotMatch(html.slice(at('https://news.example/a')), /web-kind|web-why/);
});

test('brief web composer: nothing ticked → Search is disabled; an added search can be removed; what you typed is escaped', async () => {
  const { webComposer } = await load();
  const html = webComposer([{ id: 'a', who: '', q: '"><script>', on: false, added: true }], h);
  assert.match(html, /data-web-go disabled/);
  assert.match(html, /data-wq-del="0"/);
  assert.match(html, /Your search/);
  assert.doesNotMatch(html, /"><script>/);
});
