'use strict';
// The web panel's renderer (ui/web-results.js), shared by the brief, a meeting note and a person's page: the searches before they
// go out, and what it says when the search worked, found nothing, or could not ask at all. A search that never got an answer must not read as "nothing found" or "found by".
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const load = () => import(pathToFileURL(path.join(__dirname, '..', 'ui', 'web-results.js')).href);
const t = (s, vars) => (vars ? Object.entries(vars).reduce((out, [k, v]) => out.replaceAll(`{${k}}`, String(v)), s) : s);
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const safeUrl = (u) => (/^https?:\/\//i.test(u) ? u : '#');
const icon = (name) => `<i data-icon="${name}"></i>`;
const MEETING = 'Pombal AI Talks #1';
const h = { t, esc, safeUrl, icon, label: 'DuckDuckGo', meeting: MEETING };
const HELD = 'DuckDuckGo is holding back automated questions right now (HTTP 202).';
const QM = '"Pombal AI Talks" 2026';
const QA = '"Ana Silva" acme.pt';

test('web results: every search failed the same way → one warning with the reason once, retry, edit and settings', async () => {
  const { webResults } = await load();
  const html = webResults({ provider: 'duckduckgo', asked: 2, results: [], errors: [{ who: MEETING, q: QM, error: HELD }, { who: 'Ana', q: QA, error: HELD }] }, h);
  assert.doesNotMatch(html, /Nothing about this|Nothing turned up/, 'the web was never asked, so it cannot have found nothing');
  assert.doesNotMatch(html, /Searched with/, 'nothing was searched, so nothing is credited to anyone');
  assert.equal(html.match(/holding back/g).length, 1, 'the same reason is said once');
  assert.match(html, /class="banner warn web-problem"/);
  assert.match(html, /Could not search the web/);
  assert.match(html, /data-web-retry/);
  assert.match(html, /data-web-edit/);
  assert.match(html, /data-web-settings/);
});

test('web results: every search failed in different ways → one line per reason, naming who (the meeting as "This meeting")', async () => {
  const { webResults } = await load();
  const html = webResults({ asked: 2, results: [], errors: [{ who: MEETING, q: QM, error: 'timeout' }, { who: 'Ana', q: QA, error: HELD }] }, h);
  assert.doesNotMatch(html, /Nothing about this|Searched with/);
  assert.match(html, /This meeting: timeout/);
  assert.match(html, /Ana: DuckDuckGo/);
});

test('web results: some answered with nothing, some failed → each search says which, the failures once with a retry', async () => {
  const { webResults } = await load();
  const html = webResults({ asked: 3, queries: [{ who: MEETING, q: QM }, { who: 'Rui', q: '"Rui"' }, { who: 'Ana', q: QA }], results: [],
    errors: [{ who: 'Rui', q: '"Rui"', error: HELD }, { who: 'Ana', q: QA, error: HELD }] }, h);
  assert.match(html, /This meeting[\s\S]*Nothing about this on the public web/);
  assert.match(html, /Some searches did not go through/);
  assert.match(html, /Rui, Ana: DuckDuckGo/);
  assert.match(html, /Not searched: the service did not answer/);
  assert.match(html, /data-web-retry/);
  assert.match(html, /Searched with DuckDuckGo\./);
  assert.doesNotMatch(html, /nothing is kept/, 'nothing was found, so there is nothing to not keep');
});

test('web results: one tab per subject with its count; only the chosen one is open; the words sent are one click away', async () => {
  const { webResults } = await load();
  const html = webResults({ asked: 2, queries: [{ who: MEETING, q: QM }, { who: 'Ana', q: QA }], results: [
    { title: 'Talk', uri: 'https://www.pombal.example/t', snippet: 'A meetup.', who: MEETING, q: QM },
    { title: 'Ana Silva', uri: 'https://conf.example/ana', snippet: '', who: 'Ana', q: QA },
    { title: 'Ana talks', uri: 'https://conf.example/ana2', snippet: '', who: 'Ana', q: QA },
  ], errors: [] }, h);
  assert.match(html, /role="tablist"/);
  assert.match(html, /role="tab"[^>]*aria-selected="true"[^>]*data-web-tab="0"[\s\S]*?This meeting<span class="web-count">1<\/span>/, 'plain pages only: the meeting first, with its count');
  assert.match(html, /role="tab"[^>]*aria-selected="false"[^>]*data-web-tab="1"[\s\S]*?Ana<span class="web-count">2<\/span>/);
  assert.equal(html.match(/role="tabpanel"/g).length, 2);
  assert.match(html, /id="web-panel-1"[^>]*hidden/, 'the other subject is there but closed');
  assert.doesNotMatch(html.slice(0, html.indexOf('id="web-panel-0"')), /Pombal AI Talks/, 'the words are not a heading');
  assert.match(html, /<details class="web-how"[^>]*>[\s\S]*?<code class="web-qtext"[^>]*>&quot;Pombal AI Talks&quot; 2026<\/code>/, 'the exact words, inside "How this was searched"');
  assert.match(html, /How this was searched/);
  assert.match(html, /<span class="web-host">pombal\.example<\/span> · A meetup\./, 'the site, without www, before the snippet');
  assert.match(html, /target="_blank" rel="noopener noreferrer"/);
  assert.match(html, /Searched with DuckDuckGo\. Links open in your browser; nothing is kept\./);
  assert.doesNotMatch(html, /web-problem|Nothing about this/);
});

test('web results: a person with likely profiles opens first, not the meeting tab', async () => {
  const { webResults } = await load();
  const html = webResults({ asked: 2, queries: [{ who: MEETING, q: QM }, { who: 'Nuno Maduro', q: '"Nuno"' }], results: [
    { title: 'Event', uri: 'https://www.meetup.com/g/events/1', snippet: 'Meetup', who: MEETING, q: QM },
    { title: 'Nuno Maduro', uri: 'https://linkedin.com/in/nunomaduro', snippet: 'Laravel', who: 'Nuno Maduro', q: '"Nuno"', kind: 'profile', confidence: 'high', account: 'linkedin:nunomaduro', signals: ['The address is their name'] },
  ], errors: [] }, h);
  assert.match(html, /aria-selected="true"[^>]*data-web-tab="1"|data-web-tab="1"[^>]*aria-selected="true"/, 'his profiles are what you came for');
  assert.match(html, /data-web-tab="1"[^>]*has-profiles|has-profiles[^>]*data-web-tab="1"/);
  assert.match(html, /class="web-prof"/);
  assert.match(html, /web-chip high[\s\S]*nunomaduro/);
  assert.match(html, /id="web-panel-0"[^>]*hidden/, 'the meeting is one click away');
});

test('web results: one subject → no tabs (a person\'s own page); the first subject with results opens first', async () => {
  const { webResults } = await load();
  const one = webResults({ asked: 1, queries: [{ who: 'Ana', q: QA }], results: [{ title: 'A', uri: 'https://a.example/', snippet: '', who: 'Ana', q: QA }], errors: [] }, h);
  assert.doesNotMatch(one, /role="tablist"|role="tab"/);
  const two = webResults({ asked: 2, queries: [{ who: MEETING, q: QM }, { who: 'Ana', q: QA }], results: [{ title: 'A', uri: 'https://a.example/', snippet: '', who: 'Ana', q: QA }], errors: [] }, h);
  assert.match(two, /aria-selected="true"[^>]*data-web-tab="1"/, 'the meeting found nothing, so Ana opens first');
  assert.match(two, /class="web-tab empty"[^>]*data-web-tab="0"|data-web-tab="0"[^>]*class="web-tab empty"|class="web-tab empty"/, 'a tab with nothing is dimmed');
  const chosen = webResults({ asked: 2, queries: [{ who: MEETING, q: QM }, { who: 'Ana', q: QA }], results: [{ title: 'A', uri: 'https://a.example/', snippet: '', who: 'Ana', q: QA }], errors: [] }, { ...h, selected: 0 });
  assert.match(chosen, /aria-selected="true"[^>]*data-web-tab="0"/, 'what you chose stays chosen');
});

test('web results: results that do not mention the quoted words are left out behind a count, and shown on request', async () => {
  const { webResults } = await load();
  const web = { asked: 1, queries: [{ who: MEETING, q: QM }], results: [], hidden: [
    { title: 'What Happened to the China-US AI Talks?', uri: 'https://thediplomat.example/a', snippet: '', who: MEETING, q: QM },
    { title: 'COP31', uri: 'https://news.example/b', snippet: '', who: MEETING, q: QM },
  ], errors: [] };
  const closed = webResults(web, h);
  assert.match(closed, /2 results that do not mention “Pombal AI Talks” were left out · Show/);
  assert.match(closed, /Nothing about this on the public web/);
  assert.doesNotMatch(closed, /thediplomat/, 'hidden until asked');
  const shown = webResults(web, { ...h, showHidden: true });
  assert.match(shown, /class="web-hit off"[^>]*href="https:\/\/thediplomat\.example\/a"|href="https:\/\/thediplomat\.example\/a"/);
  assert.match(shown, /· Hide/);
});

test('web results: results and a failure → both, the failure as a warning with a retry', async () => {
  const { webResults } = await load();
  const html = webResults({ asked: 2, results: [{ title: 'Talk', uri: 'https://x.example/t', snippet: 's', who: MEETING, q: QM }], errors: [{ who: 'Ana', q: QA, error: 'timeout' }] }, h);
  assert.match(html, /href="https:\/\/x\.example\/t"/);
  assert.match(html, /Some searches did not go through[\s\S]*Ana: timeout/);
});

test('web results: what came from the web is escaped, and a link that is not http(s) never becomes one', async () => {
  const { webResults } = await load();
  const html = webResults({ asked: 2, results: [{ title: '<b>x</b>', uri: 'javascript:alert(1)', snippet: '<img src=x>', who: '<Ana>', q: '<q>' }, { title: 'ok', uri: 'https://ok.example/', snippet: '', who: 'Bo', q: 'bo' }], errors: [] }, h);
  assert.doesNotMatch(html, /<b>x<\/b>|<img|javascript:|<Ana>|<q>/);
  assert.match(html, /&lt;Ana&gt;/);
});

test('web results: the provider was not available → its reason in a warning, with the settings', async () => {
  const { webResults } = await load();
  const html = webResults({ results: [], errors: [], error: 'Add a key <first>' }, h);
  assert.match(html, /Add a key &lt;first&gt;/);
  assert.match(html, /data-web-settings/);
  assert.doesNotMatch(html, /data-web-retry/, 'trying again cannot help until the settings change');
});

test('web results: an older answer without "asked" and only failures is still read as "could not search"', async () => {
  const { webResults } = await load();
  const html = webResults({ results: [], errors: [{ who: 'T', error: HELD }] }, h);
  assert.doesNotMatch(html, /Nothing about this|Searched with/);
  assert.match(html, /Could not search the web/);
});

test('web results: searches Wikipedia answered for the chosen service are not "could not search"; the note says so once', async () => {
  const { webResults } = await load();
  const html = webResults({ provider: 'duckduckgo', asked: 2, fallback: 'Wikipedia', results: [
    { title: 'Pombal', uri: 'https://en.wikipedia.org/wiki/Pombal', snippet: 'town', who: MEETING, q: QM, via: 'Wikipedia' },
  ], errors: [{ who: MEETING, q: QM, error: HELD, fallback: true }, { who: 'Ana', q: QA, error: HELD, fallback: true }] }, h);
  assert.doesNotMatch(html, /Could not search the web|Some searches did not go through|Not searched/);
  assert.equal(html.match(/holding back/g).length, 1, 'the reason once');
  assert.match(html, /DuckDuckGo did not answer, so Wikipedia was asked instead\./);
  assert.match(html, /data-web-retry/, 'DuckDuckGo can still be tried again');
  assert.match(html, /Searched with Wikipedia\. Links open in your browser; nothing is kept\./, 'credit goes to who answered');
});

test('web results: some from the chosen service, some from Wikipedia → both credited', async () => {
  const { webResults } = await load();
  const html = webResults({ provider: 'duckduckgo', asked: 2, fallback: 'Wikipedia', results: [
    { title: 'Talk', uri: 'https://pombal.example/t', snippet: '', who: MEETING, q: QM },
    { title: 'Ana', uri: 'https://en.wikipedia.org/wiki/Ana', snippet: '', who: 'Ana', q: QA, via: 'Wikipedia' },
  ], errors: [{ who: 'Ana', q: QA, error: HELD, fallback: true }] }, h);
  assert.match(html, /Searched with DuckDuckGo and Wikipedia\./);
});

test('web results: Wikipedia answered with nothing → "nothing about this", not a failure', async () => {
  const { webResults } = await load();
  const html = webResults({ provider: 'duckduckgo', asked: 1, fallback: 'Wikipedia', queries: [{ who: MEETING, q: QM }], results: [], errors: [{ who: MEETING, q: QM, error: HELD, fallback: true }] }, h);
  assert.doesNotMatch(html, /Could not search the web/);
  assert.match(html, /Nothing about this on the public web/);
  assert.match(html, /Searched with Wikipedia\./);
});

// ---- the composer: what will be searched, shown and editable before anything is sent ----

test('web results composer: one row per search with its tick, who and the words in a field; says where it goes and when', async () => {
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

test('web results composer: shows the Meetup event page note when known', async () => {
  const { webComposer } = await load();
  const html = webComposer([{ id: 'meeting', who: MEETING, q: QM, on: true }], {
    ...h, eventPage: 'https://www.meetup.com/pombal-ai-talks/events/317259039',
  });
  assert.match(html, /Event page on Meetup — opened only when you press Search\./);
  assert.match(html, /href="https:\/\/www\.meetup\.com\/pombal-ai-talks\/events\/317259039"/);
  assert.match(html, /meetup\.com/);
});

const ANA = [
  { title: 'Other Ana', uri: 'https://linkedin.com/in/ana-silva-2', snippet: 'Teacher', who: 'Ana Silva', q: QA, kind: 'profile' },
  { title: 'Ana Silva', uri: 'https://linkedin.com/in/ana-silva', snippet: 'Acme', who: 'Ana Silva', q: QA, kind: 'profile', confidence: 'high', account: 'linkedin:ana-silva', signals: ['Name in the title', 'The address is their name', 'Their company is mentioned'] },
  { title: 'Shipping', uri: 'https://x.com/ana-silva/status/99', snippet: 'A note', who: 'Ana Silva', q: QA, kind: 'post', theirs: true, published: '2026-11-29T12:00:00.000Z' },
  { title: 'Maybe', uri: 'https://github.com/maybe-ana', snippet: 'Works at Acme', who: 'Ana Silva', q: QA, kind: 'profile', confidence: 'possible', account: 'github:maybe-ana', signals: ['Their company is mentioned'] },
  { title: 'A thread', uri: 'https://x.com/someone/status/1', snippet: 'Ana Silva is mentioned', who: 'Ana Silva', q: QA, kind: 'post' },
  { title: 'News', uri: 'https://news.example/a', snippet: 'Joins', who: 'Ana Silva', q: QA },
];
const anaWeb = { asked: 1, queries: [{ who: 'Ana Silva', q: QA }], results: ANA, errors: [] };

test('web results: likely profiles are chips (platform, handle, how sure), best first; the why is on the chip, not a line of text', async () => {
  const { webResults } = await load();
  const html = webResults(anaWeb, { ...h, now: Date.UTC(2026, 11, 2, 12) });
  const chips = html.slice(html.indexOf('web-chips'), html.indexOf('web-sec', html.indexOf('web-chips') + 10));
  assert.ok(chips.indexOf('linkedin.com/in/ana-silva"') < chips.indexOf('github.com/maybe-ana'), 'very likely before possibly');
  assert.match(chips, /class="web-chip high"[\s\S]*<span class="web-plat">in<\/span><span class="web-handle">ana-silva<\/span>[\s\S]*Very likely/);
  assert.match(chips, /class="web-chip possible"[\s\S]*<span class="web-plat">GH<\/span><span class="web-handle">maybe-ana<\/span>[\s\S]*Possibly/);
  assert.match(chips, /title="Very likely the same person · Name in the title · The address is their name · Their company is mentioned"/);
  assert.match(chips, /title="Possibly the same person · Their company is mentioned"/);
  assert.doesNotMatch(chips, /ana-silva-2|web-hit/, 'a namesake is not a chip');
  assert.doesNotMatch(html, /web-why/, 'no line of signals under each result');
  assert.match(html, /web-sub">Profiles</);
});

test('web results: posts and pages are their own sections; a post says whose and how long ago; a namesake is only a page', async () => {
  const { webResults } = await load();
  const html = webResults(anaWeb, { ...h, now: Date.UTC(2026, 11, 2, 12) });
  const posts = html.slice(html.indexOf('web-sub">Posts<'), html.indexOf('web-sub">Pages<'));
  assert.match(posts, /Their post · 3 days ago/);
  assert.match(posts, /class="web-kind">Post</);
  assert.ok(posts.indexOf('x.com/ana-silva/status/99') < posts.indexOf('x.com/someone/status/1'));
  const pages = html.slice(html.indexOf('web-sub">Pages<'), html.indexOf('<details'));
  assert.match(pages, /linkedin\.com\/in\/ana-silva-2/);
  assert.match(pages, /news\.example\/a/);
  assert.doesNotMatch(pages, /same person/);
});

test('web results: a long list of pages shows three, then "Show N more" (and "Show fewer" once open)', async () => {
  const { webResults } = await load();
  const rows = Array.from({ length: 6 }, (_, i) => ({ title: `Page ${i}`, uri: `https://p${i}.example/`, snippet: '', who: 'Ana', q: QA }));
  const web = { asked: 1, queries: [{ who: 'Ana', q: QA }], results: rows, errors: [] };
  const closed = webResults(web, h);
  assert.match(closed, /p2\.example/);
  assert.doesNotMatch(closed, /p3\.example/);
  assert.match(closed, /data-web-more="0:pages"[^>]*>Show 3 more</);
  const open = webResults(web, { ...h, expanded: new Set(['0:pages']) });
  assert.match(open, /p5\.example/);
  assert.match(open, /data-web-more="0:pages"[^>]*>Show fewer</);
});

test('web results: "This is them" only where the host allows it; once kept it says so, with a way back', async () => {
  const { webResults } = await load();
  const none = webResults(anaWeb, h);
  assert.doesNotMatch(none, /data-web-save/, 'a host that cannot keep profiles shows no button');
  const can = webResults(anaWeb, { ...h, canSave: (who) => who === 'Ana Silva', savedFor: () => new Set() });
  assert.equal(can.match(/data-web-save=/g).length, 2, 'one per likely profile, never for a namesake');
  assert.match(can, /data-web-save="https:\/\/linkedin\.com\/in\/ana-silva" data-web-who="Ana Silva"[^>]*>[\s\S]*?This is them/);
  const kept = webResults(anaWeb, { ...h, canSave: () => true, savedFor: () => new Set(['linkedin:ana-silva']) });
  assert.equal(kept.match(/data-web-save=/g).length, 1, 'only the other one can still be kept');
  assert.match(kept, /web-saved[\s\S]*Saved/);
  assert.match(kept, /data-web-unsave="linkedin:ana-silva" data-web-who="Ana Silva"/);
  assert.doesNotMatch(webResults(anaWeb, { ...h, canSave: () => false }), /data-web-save/, 'the meeting itself is not a person');
});

test('web results: a profile the server says is already someone\'s is "Saved" for them, and a note for anyone else', async () => {
  const { webResults } = await load();
  const rows = ANA.map((r) => (r.account === 'linkedin:ana-silva' ? { ...r, keptBy: 'Ana Silva' } : r.account === 'github:maybe-ana' ? { ...r, keptBy: 'Someone Else' } : r));
  const html = webResults({ ...anaWeb, results: rows }, { ...h, canSave: () => true });
  assert.doesNotMatch(html, /data-web-save/, 'neither is offered again');
  assert.match(html, /data-web-unsave="linkedin:ana-silva"/, 'hers: Saved, with a way back');
  assert.match(html, /Already Someone Else&#39;s|Already Someone Else's/, 'someone else\'s: said, not offered');
  assert.doesNotMatch(html, /data-web-unsave="github:maybe-ana"/, 'we do not offer to take it off a person it is not on');
});

test('web results: the Meetup event page leads the meeting\'s tab', async () => {
  const { webResults } = await load();
  const html = webResults({ asked: 1, queries: [{ who: MEETING, q: QM }], results: [], errors: [] }, { ...h, eventPage: 'https://www.meetup.com/pombal-ai-talks/events/1/' });
  assert.match(html, /class="web-event"[^>]*href="https:\/\/www\.meetup\.com\/pombal-ai-talks\/events\/1\/"[\s\S]*Event page[\s\S]*meetup\.com/);
});

test('web results composer: nothing ticked → Search is disabled; an added search can be removed; what you typed is escaped', async () => {
  const { webComposer } = await load();
  const html = webComposer([{ id: 'a', who: '', q: '"><script>', on: false, added: true }], h);
  assert.match(html, /data-web-go disabled/);
  assert.match(html, /data-wq-del="0"/);
  assert.match(html, /Your search/);
  assert.doesNotMatch(html, /"><script>/);
});
