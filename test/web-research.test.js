'use strict';
// Internet research in the meeting brief (src/search/web.js): the "Research on the internet" button's providers,
// de-duplication, errors and the brief/facts integration. All network is a fake fetch; the AI server is a fake client.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { WebResearch } = require('../src/search/web');
const { Settings } = require('../src/core/settings');
const { AccessLog } = require('../src/access/log');
const { Briefs, factsOf } = require('../src/brain/brief');
const { DatabaseSync } = require('node:sqlite');
const { tmpDir, allowAll } = require('./helpers');
const { createApp } = require('../src/server/app');
const { createServer } = require('../src/server/http');

const fakePlatform = () => ({
  id: 'fake', session: 'test', capture: { mic: 'renderer', system: 'renderer' },
  async capabilities() { return { platform: 'fake', mic: true, systemAudio: true, paste: false, notes: [] }; },
  async listMics() { return []; }, createMicSource() { return null; }, async createSystemSource() { return null; },
  async micActivity() { return { supported: false, active: false, apps: [] }; }, async paste() { return { ok: false }; }, clipboard: null,
});

const res = (body, { status = 200, html = false } = {}) => ({
  ok: status >= 200 && status < 300,
  status,
  json: async () => (typeof body === 'string' ? JSON.parse(body) : body),
  text: async () => (typeof body === 'string' ? body : JSON.stringify(body)),
});

const makeSettings = (dataDir, patch = {}) => {
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT)');
  const s = new Settings(db, null);
  // the Wikipedia fallback is off unless a test turns it on: the older tests are about the chosen service alone
  s.update({ ...patch, webSearch: { provider: 'duckduckgo', braveApiKey: '', wikipediaFallback: false, ...patch.webSearch } });
  return s;
};

const event = {
  title: 'Pombal AI Talks #1',
  start: Date.now() + 3600_000,
  attendees: [{ name: 'Ana Silva', email: 'ana@example.com' }, { name: 'Rui Costa', email: 'rui@example.com' }],
};

test('Brave: asks with the subscription token and no date filter, normalises results', async (t) => {
  const dataDir = tmpDir('wb-web-'); t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  const seen = [];
  const fetchImpl = async (url, init) => {
    seen.push({ url, init });
    return res({ web: { results: [
      { title: 'Pombal AI Talks', url: 'https://pombal.example/talks', description: 'A meetup about AI.', age: '3 days ago' },
      { title: 'Ana Silva — talks', url: 'https://conf.example/ana', description: 'Speaker profile.' },
    ] } });
  };
  const wr = new WebResearch({ settings: makeSettings(dataDir, { webSearch: { provider: 'brave', braveApiKey: 'BSA-key' } }), fetchImpl });
  assert.deepEqual(wr.available(), { provider: 'brave', ok: true, label: 'Brave Search' });
  const out = await wr.research(event);
  assert.equal(out.results.length, 2, 'the same two pages found for every question collapse into one each');
  assert.ok(seen.every((s) => s.init.headers['X-Subscription-Token'] === 'BSA-key'), 'the key goes as the token header');
  assert.ok(seen.every((s) => !s.url.includes('freshness')), 'no date filter: the page about an event is often older than a month');
  assert.equal(seen.length, 3, 'one question for the title plus one per person');
  assert.equal(out.results[0].uri, 'https://pombal.example/talks');
  assert.equal(out.results[0].snippet, 'A meetup about AI.');
});

test('Brave without a key is not available; research says so instead of asking', async (t) => {
  const dataDir = tmpDir('wb-web-'); t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  let calls = 0;
  const wr = new WebResearch({ settings: makeSettings(dataDir, { webSearch: { provider: 'brave', braveApiKey: '' } }), fetchImpl: async () => { calls++; return res({}); } });
  assert.equal(wr.available().ok, false);
  const out = await wr.research(event);
  assert.equal(out.results.length, 0);
  assert.match(out.error, /key/i);
  assert.equal(calls, 0, 'no question goes out without a key');
});

test('DuckDuckGo: needs no key, parses the html answer, unwraps the redirect links', async (t) => {
  const dataDir = tmpDir('wb-web-'); t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  const page = `<html><body>
    <a class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fpombal.example%2Ftalks">Pombal AI Talks #1</a>
    <a class="result__snippet">A meetup about AI in Pombal.</a>
    <a class="result__a" href="https://conf.example/ana">Ana Silva</a>
    <a class="result__snippet">Speaker profile at Conf.</a>
  </body></html>`;
  const wr = new WebResearch({ settings: makeSettings(dataDir), fetchImpl: async () => res(page, { html: true }) });
  assert.deepEqual(wr.available(), { provider: 'duckduckgo', ok: true, label: 'DuckDuckGo' });
  const out = await wr.research(event);
  assert.equal(out.results[0].uri, 'https://pombal.example/talks', 'the redirect is unwrapped');
  assert.equal(out.results[0].title, 'Pombal AI Talks #1');
  assert.equal(out.results[0].snippet, 'A meetup about AI in Pombal.');
  assert.equal(out.results[1].uri, 'https://conf.example/ana');
});

test('DuckDuckGo holding back automated questions (HTTP 202) is a clear error line, not empty results', async (t) => {
  const dataDir = tmpDir('wb-web-'); t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  const wr = new WebResearch({ settings: makeSettings(dataDir), fetchImpl: async () => res('<html></html>', { status: 202 }) });
  const out = await wr.research({ title: 'Pombal AI Talks #1', attendees: [] });
  assert.equal(out.results.length, 0);
  assert.equal(out.errors.length, 1);
  assert.match(out.errors[0].error, /202|holding back/);
  assert.equal(out.asked, 1, 'how many questions went out, so the brief can tell that none got an answer');
});

test('the same link found for the title and a person is one result; at most five questions go out', async (t) => {
  const dataDir = tmpDir('wb-web-'); t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  let calls = 0;
  const fetchImpl = async () => { calls++; return res({ web: { results: [{ title: 'Same', url: 'https://x.example/same', description: 'same' }] } }); };
  const wr = new WebResearch({ settings: makeSettings(dataDir, { webSearch: { provider: 'brave', braveApiKey: 'k' } }), fetchImpl });
  const many = { title: 'T', attendees: [1, 2, 3, 4, 5, 6].map((i) => ({ name: `Person ${i}`, email: `p${i}@x.com` })) };
  const out = await wr.research(many);
  assert.equal(calls, 5, 'title plus at most four people');
  assert.equal(out.results.length, 1, 'duplicates collapse');
});

test('the AI server as provider: only OpenRouter, xAI and the OpenAI API can search; the right switch goes in the request', async (t) => {
  const dataDir = tmpDir('wb-web-'); t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  const settings = makeSettings(dataDir, { webSearch: { provider: 'llm' } });
  const client = { bodies: [], async complete(messages, opts) { this.bodies.push(opts); return JSON.stringify([{ title: 'Ana Silva keynote', uri: 'https://conf.example/ana', snippet: 'About her talk.' }]); } };

  settings.update({ llm: { provider: 'openrouter', baseUrl: 'https://openrouter.ai/api/v1', model: 'some/model' } });
  const wr = new WebResearch({ settings, llm: () => client });
  assert.equal(wr.available().ok, true);
  const out = await wr.research({ title: 'T', attendees: [{ name: 'Ana Silva', email: 'a@x.com' }] });
  assert.ok(client.bodies.every((o) => o.extra?.plugins?.[0]?.id === 'web'), 'OpenRouter gets the web plugin');
  assert.equal(out.results[0].uri, 'https://conf.example/ana');

  settings.update({ llm: { provider: 'xai', baseUrl: 'https://api.x.ai/v1', model: 'grok-4' } });
  client.bodies = [];
  await wr.research({ title: 'T', attendees: [] });
  assert.equal(client.bodies[0].extra?.search_parameters?.mode, 'on', 'xAI gets live search');

  settings.update({ llm: { provider: 'openai-api', baseUrl: 'https://api.openai.com/v1', model: 'gpt-5' } });
  client.bodies = [];
  await wr.research({ title: 'T', attendees: [] });
  assert.ok(client.bodies[0].extra?.web_search_options, 'the OpenAI API gets web_search_options');

  settings.update({ llm: { provider: 'ollama', baseUrl: 'http://127.0.0.1:11434/v1' } });
  assert.equal(wr.available().ok, false, 'a local model cannot search the web');
  const blocked = await wr.research({ title: 'T', attendees: [] });
  assert.equal(blocked.results.length, 0);
  assert.match(blocked.error, /cannot search/i);
});

test('a provider that fails is an error line, not an exception; the access log records the question, never the words', async (t) => {
  const dataDir = tmpDir('wb-web-'); t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE access_log (id INTEGER PRIMARY KEY, at INTEGER, source_id TEXT, op TEXT, detail TEXT)');
  const log = new AccessLog(db);
  const wr = new WebResearch({
    settings: makeSettings(dataDir, { webSearch: { provider: 'brave', braveApiKey: 'k' } }),
    accessLog: log,
    // each page names what was asked, so none is hidden as off-topic
    fetchImpl: async (url) => (url.includes('Ana') ? res({}, { status: 429 }) : res({ web: { results: [{ title: new URL(url).searchParams.get('q'), url: `https://x.example/${encodeURIComponent(url).length}`, description: 'd' }] } })),
  });
  const out = await wr.research(event);
  assert.equal(out.results.length, 2, 'what succeeded is still shown');
  assert.equal(out.errors.length, 1, 'the failed question is named');
  const entries = log.list();
  assert.equal(entries.length, 3, 'one log line per question asked');
  assert.ok(entries.every((e) => e.op === 'web.search' && !/Ana|Pombal/.test(e.detail)), 'never the words');
});

test('the brief: build({ web: true }) adds the web section and its facts cite their pages', async () => {
  const briefs = new Briefs({ notes: { get: () => null }, entities: { refresh() {}, resolve: () => null, itemsOf: () => [] }, assertions: { meId: () => 'me', list: () => [] }, index: null, access: allowAll() });
  const without = await briefs.build({ title: 'T', attendees: [] });
  assert.equal(without.web, undefined, 'nothing goes out without the flag');
  briefs.web = new WebResearch({
    settings: { get: () => ({ provider: 'brave', braveApiKey: 'k' }) },
    fetchImpl: async () => res({ web: { results: [{ title: 'Pombal AI Talks', url: 'https://pombal.example/talks', description: 'A meetup.' }] } }),
  });
  const b = await briefs.build({ title: 'Pombal AI Talks #1', attendees: [{ name: 'Ana Silva', email: 'a@x.com' }] }, { web: true });
  assert.equal(b.web.results[0].uri, 'https://pombal.example/talks');
  const facts = factsOf(b);
  const f = facts.find((x) => x.ref?.kind === 'web');
  assert.ok(f, 'a web line is a numbered fact');
  assert.equal(f.ref.uri, 'https://pombal.example/talks', 'the citation opens the page');
});

test('over HTTP: the availability endpoint and POST /api/brief { web: true } (the button) against a stubbed Brave', async (t) => {
  const dataDir = tmpDir('wb-web-'); t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url) => (String(url).includes('api.search.brave.com')
    ? res({ web: { results: [{ title: 'Pombal AI Talks', url: 'https://pombal.example/talks', description: 'A meetup about AI.' }] } })
    : realFetch(url));
  t.after(() => { globalThis.fetch = realFetch; });
  const app = createApp({ dataDir, platform: fakePlatform(), version: 'test' });
  t.after(() => app.close());
  await app.ready;
  await app.runner.stop();
  app.settings.update({ webSearch: { provider: 'brave', braveApiKey: 'BSA-key' } });
  const server = createServer(app);
  t.after(() => server.close());
  const { url, token } = await server.listen(0);
  const call = (method, path, body) => realFetch(`${url}${path}`, { method, headers: { 'Content-Type': 'application/json', 'x-wb-token': token }, body: body ? JSON.stringify(body) : undefined }).then((r) => r.json());

  const avail = await call('GET', '/api/web-search');
  assert.deepEqual(avail, { provider: 'brave', ok: true, label: 'Brave Search', fallback: 'Wikipedia', llmSearch: false }, 'Wikipedia is the fallback by default, so the hint can say so');

  const plain = await call('POST', '/api/brief', { title: 'Pombal AI Talks #1', attendees: [{ name: 'Ana Silva', email: 'a@x.com' }] });
  assert.equal(plain.web, undefined, 'opening a brief never searches the web by itself');

  const brief = await call('POST', '/api/brief', { title: 'Pombal AI Talks #1', attendees: [{ name: 'Ana Silva', email: 'a@x.com' }], web: true });
  assert.equal(brief.web.provider, 'brave');
  assert.equal(brief.web.results[0].uri, 'https://pombal.example/talks');
  const log = app.accessLog.list().filter((e) => e.op === 'web.search');
  assert.ok(log.length >= 2 && log.every((e) => !/Ana|Pombal/.test(e.detail)), 'the questions are logged, never the words');

  assert.deepEqual(plain.webSuggest.map((x) => x.q), ['"Pombal AI Talks"', '"Ana Silva" (x.com OR site:linkedin.com/in OR site:github.com OR site:x.com OR site:twitter.com OR site:bsky.app)'], 'the composer gets the suggested searches with the brief');
  const mine = await call('POST', '/api/brief', { title: 'Pombal AI Talks #1', location: 'Pombal', attendees: [], web: true, queries: [{ who: 'Pombal AI Talks #1', q: '"Pombal AI Talks" Leiria' }, { who: 'x', q: 'unticked', on: false }, 'junk'] });
  assert.deepEqual(mine.web.queries, [{ who: 'Pombal AI Talks #1', q: '"Pombal AI Talks" Leiria' }], 'exactly your searches went out');
  assert.equal(mine.location, 'Pombal');

  const key = JSON.parse(app.db.prepare("SELECT value FROM settings WHERE key = 'webSearch'").get().value);
  assert.equal(key.braveApiKey.startsWith('sealed:') || key.braveApiKey === 'BSA-key', true, 'stored once, as a secret when a keystore exists');
  assert.equal(app.settings.publicView().webSearch.braveApiKey, '********', 'masked to the UI');
});

// ---- Free providers with no key: a SearXNG of your own, Wikipedia, and Wikipedia when the chosen one does not answer ----

const wikiPage = (pages) => res({ pages });
const fetchErr = (code) => Object.assign(new TypeError('fetch failed'), { cause: Object.assign(new Error(code), { code }) });

test('settings: SearXNG and Wikipedia are providers; the SearXNG address and the Wikipedia fallback have defaults', (t) => {
  const dataDir = tmpDir('wb-web-'); t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT)');
  const s = new Settings(db, null);
  assert.equal(s.get('webSearch').provider, 'duckduckgo');
  assert.equal(s.get('webSearch').searxngUrl, 'http://localhost:8080');
  assert.equal(s.get('webSearch').wikipediaFallback, true);
  s.update({ webSearch: { provider: 'searxng' } });
  assert.equal(s.get('webSearch').provider, 'searxng');
  s.update({ webSearch: { provider: 'wikipedia' } });
  assert.equal(s.get('webSearch').provider, 'wikipedia');
  s.update({ webSearch: { provider: 'nonsense' } });
  assert.equal(s.get('webSearch').provider, 'duckduckgo', 'an unknown provider is corrected, not refused');
});

test('SearXNG: asks your own instance for JSON, needs no key, keeps only web links', async (t) => {
  const dataDir = tmpDir('wb-web-'); t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  const urls = [];
  const fetchImpl = async (url) => {
    urls.push(url);
    return res({ results: [
      { url: 'https://pombal.example/talks', title: 'Pombal AI Talks', content: 'A meetup about AI.', engine: 'bing' },
      { url: 'javascript:alert(1)', title: 'bad', content: '' },
    ] });
  };
  const wr = new WebResearch({ settings: makeSettings(dataDir, { webSearch: { provider: 'searxng', searxngUrl: 'http://localhost:8888/' } }), fetchImpl });
  const avail = wr.available();
  assert.equal(avail.ok, true);
  assert.equal(avail.provider, 'searxng');
  assert.match(avail.label, /SearXNG/);
  assert.match(avail.label, /localhost:8888/, 'the hint says where the names go');
  const out = await wr.research({ title: 'Pombal AI Talks #1', attendees: [] });
  assert.equal(urls[0], 'http://localhost:8888/search?q=%22Pombal%20AI%20Talks%22&format=json', 'one slash, the JSON format, the title as an exact phrase as an exact phrase');
  assert.deepEqual(out.results, [{ title: 'Pombal AI Talks', uri: 'https://pombal.example/talks', snippet: 'A meetup about AI.', who: 'Pombal AI Talks #1', q: '"Pombal AI Talks"' }]);
});

test('SearXNG: no address or not a web address is not available; refusals say what to change', async (t) => {
  const dataDir = tmpDir('wb-web-'); t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  const off = {};
  const none = new WebResearch({ settings: makeSettings(dataDir, { webSearch: { provider: 'searxng', searxngUrl: '', ...off } }) });
  assert.equal(none.available().ok, false);
  assert.match(none.available().reason, /SearXNG/);
  const ftp = new WebResearch({ settings: makeSettings(dataDir, { webSearch: { provider: 'searxng', searxngUrl: 'ftp://box', ...off } }) });
  assert.equal(ftp.available().ok, false);

  const settings = makeSettings(dataDir, { webSearch: { provider: 'searxng', searxngUrl: 'http://localhost:8080', ...off } });
  const json403 = await new WebResearch({ settings, fetchImpl: async () => res('Forbidden', { status: 403 }) }).research({ title: 'T', attendees: [] });
  assert.match(json403.errors[0].error, /json/i, 'a 403 is the JSON format being off');
  assert.match(json403.errors[0].error, /settings\.yml/);
  const limited = await new WebResearch({ settings, fetchImpl: async () => res('', { status: 429 }) }).research({ title: 'T', attendees: [] });
  assert.match(limited.errors[0].error, /429|limit/i);
  const down = await new WebResearch({ settings, fetchImpl: async () => { throw fetchErr('ECONNREFUSED'); } }).research({ title: 'T', attendees: [] });
  assert.match(down.errors[0].error, /Could not reach SearXNG at http:\/\/localhost:8080/);
  assert.match(down.errors[0].error, /running/);
});

test('Wikipedia: the official API, no key, a User-Agent that names the app; pages link to the article, excerpts lose their tags', async (t) => {
  const dataDir = tmpDir('wb-web-'); t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  const calls = [];
  const fetchImpl = async (url, opts) => {
    calls.push({ url, ua: opts?.headers?.['User-Agent'] || '' });
    return wikiPage([{ key: 'Pombal,_Portugal', title: 'Pombal, Portugal', excerpt: 'a city in <span class="searchmatch">Pombal</span> &amp; more', description: 'Municipality in Portugal' }]);
  };
  const wr = new WebResearch({ settings: makeSettings(dataDir, { webSearch: { provider: 'wikipedia' } }), fetchImpl });
  assert.deepEqual(wr.available(), { provider: 'wikipedia', ok: true, label: 'Wikipedia' });
  const out = await wr.research({ title: 'Pombal', attendees: [] });
  assert.match(calls[0].url, /^https:\/\/en\.wikipedia\.org\/w\/rest\.php\/v1\/search\/page\?q=%22Pombal%22&limit=5$/);
  assert.match(calls[0].ua, /^Undertalk\/\d+\.\d+\.\d+ \(https:\/\/github\.com\/nevespvasco\/Undertalk\)/);
  assert.deepEqual(out.results[0], { title: 'Pombal, Portugal', uri: 'https://en.wikipedia.org/wiki/Pombal%2C_Portugal', snippet: 'Municipality in Portugal · a city in Pombal & more', who: 'Pombal', q: '"Pombal"' });
});

test('Wikipedia: in Portuguese it asks pt.wikipedia first and English only when that found nothing', async (t) => {
  const dataDir = tmpDir('wb-web-'); t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  const hosts = [];
  const fetchImpl = async (url) => {
    const host = new URL(url).host; hosts.push(host);
    return host.startsWith('pt.') ? wikiPage([]) : wikiPage([{ key: 'Ana_Silva', title: 'Ana Silva', excerpt: '', description: '' }]);
  };
  const wr = new WebResearch({ settings: makeSettings(dataDir, { language: 'pt', webSearch: { provider: 'wikipedia' } }), fetchImpl });
  const out = await wr.research({ title: '', attendees: [{ name: 'Ana Silva' }] });
  assert.deepEqual(hosts, ['pt.wikipedia.org', 'en.wikipedia.org']);
  assert.equal(out.results[0].uri, 'https://en.wikipedia.org/wiki/Ana_Silva');
});

test('fallback: a question the chosen service did not answer goes to Wikipedia; the failure is kept and marked as covered', async (t) => {
  const dataDir = tmpDir('wb-web-'); t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE access_log (id INTEGER PRIMARY KEY, at INTEGER, source_id TEXT, op TEXT, detail TEXT)');
  const log = new AccessLog(db);
  const fetchImpl = async (url) => (url.includes('duckduckgo')
    ? res('<html></html>', { status: 202 })
    : wikiPage([{ key: 'Pombal', title: 'Pombal', excerpt: 'town', description: '' }]));
  const wr = new WebResearch({ settings: makeSettings(dataDir, { webSearch: { wikipediaFallback: true } }), fetchImpl, accessLog: log });
  assert.equal(wr.available().fallback, 'Wikipedia', 'the hint can say who is asked when the chosen one does not answer');
  const out = await wr.research({ title: 'Pombal', attendees: [] });
  assert.equal(out.fallback, 'Wikipedia');
  assert.equal(out.results.length, 1);
  assert.equal(out.results[0].via, 'Wikipedia');
  assert.equal(out.errors.length, 1, 'DuckDuckGo not answering is still said');
  assert.equal(out.errors[0].fallback, true, '…but Wikipedia answered that question');
  assert.match(out.errors[0].error, /202/);
  assert.ok(log.list().some((e) => /wikipedia: 1 results \(fallback\)/.test(e.detail)), 'the fallback question is logged too');
  assert.ok(log.list().every((e) => !/Pombal/.test(e.detail)), 'never the words');
});

test('fallback: off asks only the chosen service; Wikipedia failing too leaves the first reason; no fallback from Wikipedia itself', async (t) => {
  const dataDir = tmpDir('wb-web-'); t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  const urls = [];
  const held = async (url) => { urls.push(url); return url.includes('duckduckgo') ? res('', { status: 202 }) : res('', { status: 503 }); };

  const off = new WebResearch({ settings: makeSettings(dataDir, { webSearch: { provider: 'duckduckgo', wikipediaFallback: false } }), fetchImpl: held });
  assert.equal(off.available().fallback, undefined);
  const a = await off.research({ title: 'T', attendees: [] });
  assert.ok(urls.every((u) => !u.includes('wikipedia')), 'Wikipedia is never asked when the fallback is off');
  assert.equal(a.errors[0].fallback, undefined);

  urls.length = 0;
  const both = await new WebResearch({ settings: makeSettings(dataDir, { webSearch: { wikipediaFallback: true } }), fetchImpl: held }).research({ title: 'T', attendees: [] });
  assert.ok(urls.some((u) => u.includes('wikipedia')));
  assert.match(both.errors[0].error, /202/, 'the reason shown is the chosen service’s');
  assert.equal(both.errors[0].fallback, undefined, 'nothing covered it');

  urls.length = 0;
  const wiki = new WebResearch({ settings: makeSettings(dataDir, { webSearch: { provider: 'wikipedia', wikipediaFallback: true } }), fetchImpl: held });
  assert.equal(wiki.available().fallback, undefined);
  await wiki.research({ title: 'T', attendees: [] });
  assert.equal(urls.length, 1, 'Wikipedia is not asked twice');
});

// ---- What is searched: sharp default searches you can see and change, and results that are not about them hidden ----

const { suggestQueries } = require('../src/search/web');

test('suggested searches: the title loses its numbering and is searched as an exact phrase, with the place and the year', () => {
  const start = Date.UTC(2026, 11, 2, 18);
  const [m] = suggestQueries({ title: 'Pombal AI Talks #1', location: 'Biblioteca Municipal, 3100 Pombal, Portugal', start, attendees: [] });
  assert.equal(m.q, '"Pombal AI Talks" 2026', 'Pombal is already in the title, so the place adds nothing; year when the start is known');
  assert.equal(m.who, 'Pombal AI Talks #1', 'grouped under the meeting');
  assert.equal(m.on, true);
  const [x] = suggestQueries({ title: 'Invitation: Founders Breakfast — Ep. 3 🚀', location: 'Rua do Ouro 12, 1100-060 Lisboa, Portugal', start, attendees: [] });
  assert.equal(x.q, '"Founders Breakfast" Lisboa 2026');
  const [y] = suggestQueries({ title: 'Data Night (2/4)', location: 'https://meet.google.com/abc-defg-hij', start, attendees: [] });
  assert.equal(y.q, '"Data Night" 2026', 'a call link is not a place');
  const [z] = suggestQueries({ title: 'Design review', location: 'Zoom', attendees: [] });
  assert.equal(z.q, '"Design review"', 'no start, no year; Zoom is not a place');
  assert.deepEqual(suggestQueries({ title: '#1', attendees: [] }), [], 'nothing left of the title, nothing to search for it');
  const known = suggestQueries({
    title: 'Pombal AI Talks #1', start, attendees: [],
    url: 'https://www.meetup.com/pombal-ai-talks/events/317259039/?recId=abc&utm_source=share',
  });
  assert.equal(known[0].q, '"Pombal AI Talks" 2026', 'with the event page known, no Meetup lean');
});

test('suggested searches: a person is their exact name, their company, and a lean towards public profiles; an email alone is not ticked', () => {
  const out = suggestQueries({ title: '', attendees: [
    { name: 'Ana Silva', email: 'ana@acme.pt' },
    { name: 'Rui Costa', email: 'rui.costa@gmail.com' },
    { name: '', email: 'jsmith@corp.example' },
    { name: 'me', email: 'me@x.com' },
  ] }, { skip: (a) => a.email === 'me@x.com' });
  assert.deepEqual(out.map((s) => [s.who, s.q, s.on]), [
    ['Ana Silva', '"Ana Silva" (acme.pt OR site:linkedin.com/in OR site:github.com OR site:x.com OR site:twitter.com OR site:bsky.app)', true],
    ['Rui Costa', '"Rui Costa" (site:linkedin.com/in OR site:github.com OR site:x.com OR site:twitter.com OR site:bsky.app)', true],
    ['jsmith', 'jsmith corp.example', false],
  ]);
  assert.ok(out[2].why, 'says why it is not ticked');
  assert.ok(out.every((s) => s.id), 'each has an id for the composer');
});

test('suggested searches: at most four people', () => {
  const out = suggestQueries({ title: 'T', attendees: [1, 2, 3, 4, 5, 6].map((i) => ({ name: `Person ${i}`, email: `p${i}@x.com` })) });
  assert.equal(out.length, 5);
});

test('research with your own searches: exactly those go out, ticked ones only, at most five, each trimmed and capped', async (t) => {
  const dataDir = tmpDir('wb-web-'); t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  const seen = [];
  const fetchImpl = async (url) => { seen.push(decodeURIComponent(new URL(url).searchParams.get('q'))); return res({ web: { results: [] } }); };
  const wr = new WebResearch({ settings: makeSettings(dataDir, { webSearch: { provider: 'brave', braveApiKey: 'k' } }), fetchImpl });
  const out = await wr.research(event, { queries: [
    { who: 'Pombal AI Talks #1', q: '  "Pombal AI Talks" Leiria  ' },
    { who: 'Ana Silva', q: 'not sent', on: false },
    ...[1, 2, 3, 4, 5].map((i) => ({ who: '', q: `extra ${i}` })),
    { who: 'long', q: 'x'.repeat(500) },
  ] });
  assert.deepEqual(seen.sort(), ['"Pombal AI Talks" Leiria', 'extra 1', 'extra 2', 'extra 3', 'extra 4'].sort());
  assert.equal(out.asked, 5);
  assert.deepEqual(out.queries[0], { who: 'Pombal AI Talks #1', q: '"Pombal AI Talks" Leiria' }, 'the exact words sent, to show beside the results');
});

test('relevance: a result that does not mention the quoted words is hidden, not shown; accents and case do not matter', async (t) => {
  const dataDir = tmpDir('wb-web-'); t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  const fetchImpl = async () => res({ web: { results: [
    { title: 'What Happened to the China-US AI Talks?', url: 'https://thediplomat.example/ai-talks', description: 'Both sides agreed…' },
    { title: 'Pombal AI Talks: the first edition', url: 'https://cm-pombal.example/news', description: 'A meetup.' },
    { title: 'Agenda', url: 'https://example.org/pombal-ai-talks', description: 'Talks about AI in Pombal.' },
    { title: 'João Gonçalves', url: 'https://conf.example/joao', description: 'Speaker.' },
  ] } });
  const wr = new WebResearch({ settings: makeSettings(dataDir, { webSearch: { provider: 'brave', braveApiKey: 'k' } }), fetchImpl });
  const out = await wr.research({ title: 'x' }, { queries: [{ who: 'Pombal AI Talks #1', q: '"Pombal AI Talks" 2026' }] });
  assert.deepEqual(out.results.map((r) => r.uri), ['https://cm-pombal.example/news', 'https://example.org/pombal-ai-talks'], 'the words in the link count too');
  assert.deepEqual(out.hidden.map((r) => r.uri), ['https://thediplomat.example/ai-talks', 'https://conf.example/joao']);
  assert.equal(out.hidden[0].q, '"Pombal AI Talks" 2026');
  const p = await wr.research({ title: 'x' }, { queries: [{ who: 'João', q: '"joao goncalves"' }] });
  assert.deepEqual(p.results.map((r) => r.uri), ['https://conf.example/joao'], 'accents and case do not matter');
  const free = await wr.research({ title: 'x' }, { queries: [{ who: '', q: 'ai talks' }] });
  assert.equal(free.results.length, 4, 'a search with no quoted words is not filtered');
  assert.equal(free.hidden.length, 0);
});

test('Brave and SearXNG snippets lose their markup (Brave wraps matches in <strong>)', async (t) => {
  const dataDir = tmpDir('wb-web-'); t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  const fetchImpl = async () => res({ web: { results: [{ title: 'Clark <strong>AI</strong> hub', url: 'https://x.example/a', description: '<strong>The proposed</strong> hub &amp; more' }] } });
  const wr = new WebResearch({ settings: makeSettings(dataDir, { webSearch: { provider: 'brave', braveApiKey: 'k' } }), fetchImpl });
  const out = await wr.research({ title: '' }, { queries: [{ who: '', q: 'clark' }] });
  assert.equal(out.results[0].title, 'Clark AI hub');
  assert.equal(out.results[0].snippet, 'The proposed hub & more');
});

test('the brief offers the suggested searches with no question going out, and leaves you out of them', async () => {
  let calls = 0;
  const briefs = new Briefs({
    notes: { get: () => null }, entities: { refresh() {}, resolve: ({ email }) => (email === 'me@x.com' ? 'me' : null), itemsOf: () => [] },
    assertions: { meId: () => 'me', list: () => [] }, index: null, access: allowAll(),
    web: new WebResearch({ settings: { get: () => ({ provider: 'brave', braveApiKey: 'k' }) }, fetchImpl: async () => { calls++; return res({}); } }),
  });
  const b = await briefs.build({ title: 'Pombal AI Talks #1', location: 'Pombal', attendees: [{ name: 'Me', email: 'me@x.com' }, { name: 'Ana Silva', email: 'ana@acme.pt' }] });
  assert.equal(calls, 0, 'suggesting is local');
  assert.deepEqual(b.webSuggest.map((s) => s.q), ['"Pombal AI Talks"', '"Ana Silva" (acme.pt OR site:linkedin.com/in OR site:github.com OR site:x.com OR site:twitter.com OR site:bsky.app)']);
});

test('suggested searches: a huge title from someone else’s invite is cleaned in linear time (no regex backtracking)', () => {
  const t0 = Date.now();
  const [m] = suggestQueries({ title: `a${' -'.repeat(40000)}b ${'( 1 '.repeat(20000)}${'['.repeat(40000)}`, attendees: [] });
  assert.ok(Date.now() - t0 < 300, `took ${Date.now() - t0} ms`);
  assert.ok(m.q.startsWith('"a -'));
  assert.equal(suggestQueries({ title: ' -- Data Night (2/4) | ', attendees: [] })[0].q, '"Data Night"', 'separators at both ends still go');
  assert.equal(suggestQueries({ title: '[External] Data Night', attendees: [] })[0].q, '"Data Night"', 'a [tag] still goes');
});

test('suggested searches: a very long name stays within the cap by dropping the social lean', () => {
  const name = 'A'.repeat(180);
  const [s] = suggestQueries({ title: '', attendees: [{ name, email: 'a@acme.pt' }] });
  assert.equal(s.q, `"${name}" acme.pt`);
  assert.ok(s.q.length <= 200);
  assert.equal(s.on, true);
});

test('people: likely profiles, posts and namesakes are told apart from the pages that came back', async (t) => {
  const dataDir = tmpDir('wb-web-'); t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  const fetchImpl = async (url) => {
    const q = new URL(url).searchParams.get('q');
    if (q.startsWith('"Pombal')) {
      return res({ web: { results: [
        { title: 'Ana Silva at Pombal AI Talks', url: 'https://www.linkedin.com/in/ana-silva?utm_source=share', description: 'Engineer at Acme', page_age: '2026-11-01T00:00:00.000Z' },
        { title: 'Pombal AI Talks notes', url: 'https://unknown.example/in/ana', description: 'Somewhere else.' },
      ] } });
    }
    // five kept per search: the profile again (so the two searches count as one page), a namesake, a post, a page, GitHub
    return res({ web: { results: [
      { title: 'Ana Silva - Engineer at Acme | LinkedIn', url: 'https://pt.linkedin.com/in/Ana-Silva', description: 'Acme builds tools.' },
      { title: 'Ana Silva | LinkedIn', url: 'https://www.linkedin.com/in/ana-silva-2', description: 'Teacher in Lisbon' },
      { title: 'Shipping the talk', url: 'https://twitter.com/ana-silva/status/99?s=20', description: 'Ana Silva on shipping', page_age: '2026-11-29T12:00:00.000Z' },
      { title: 'Ana Silva joins Acme', url: 'https://news.example/acme', description: 'The company announced it.' },
      { title: 'Ana Silva', url: 'https://github.com/AnaSilva', description: 'Repos' },
    ] } });
  };
  const wr = new WebResearch({ settings: makeSettings(dataDir, { webSearch: { provider: 'brave', braveApiKey: 'k' } }), fetchImpl });
  const event = { title: 'Pombal AI Talks #1', attendees: [{ name: 'Ana Silva', email: 'ana@acme.pt' }] };
  const out = await wr.research(event, { queries: [
    { who: 'Pombal AI Talks #1', q: '"Pombal AI Talks"' },
    { who: 'Ana Silva', q: '"Ana Silva" (acme.pt OR site:linkedin.com/in OR site:github.com)' },
  ] });
  const byUri = Object.fromEntries(out.results.map((r) => [r.uri, r]));
  const profile = byUri['https://linkedin.com/in/ana-silva'];
  assert.ok(profile, 'www, a country host and a tracking parameter are one profile');
  assert.equal(profile.who, 'Ana Silva', 'it is shown under her, even though the meeting search found it first');
  assert.equal(profile.kind, 'profile');
  assert.equal(profile.confidence, 'high');
  assert.deepEqual(profile.signals, ['Name in the title', 'The address is their name', 'Their company is mentioned', 'Found through more than one search']);
  assert.equal(profile.published, '2026-11-01T00:00:00.000Z');
  assert.equal(profile.account, 'linkedin:ana-silva', 'a likely profile says which account "This is them" would keep');
  assert.equal(byUri['https://linkedin.com/in/ana-silva-2'].account, undefined, 'a namesake is not offered for keeping');
  const namesake = byUri['https://linkedin.com/in/ana-silva-2'];
  assert.equal(namesake.confidence, undefined, 'the same name on LinkedIn, without her company or her address, is not called hers');
  assert.equal(namesake.kind, undefined);
  const post = byUri['https://x.com/ana-silva/status/99'];
  assert.equal(post.kind, 'post');
  assert.equal(post.theirs, true);
  assert.equal(post.published, '2026-11-29T12:00:00.000Z');
  assert.equal(post.confidence, undefined, 'a post is not a profile');
  const news = byUri['https://news.example/acme'];
  assert.equal(news.kind, undefined, 'a page that mentions the company is still a page');
  assert.equal(news.confidence, undefined);
  const github = byUri['https://github.com/AnaSilva'];
  assert.equal(github.confidence, 'high', 'the address is her name and the title says so');
  assert.deepEqual(github.signals, ['Name in the title', 'The address is their name']);
  assert.equal(byUri['https://unknown.example/in/ana'].kind, undefined, 'an unknown site is a page, never an error');
  const facts = factsOf({ people: [], owe: [], waiting: [], decisions: [], related: [], web: { results: [profile, namesake] } });
  assert.match(facts[0].text, /Very likely the same person\.$/);
  assert.doesNotMatch(facts[1].text, /same person/);

  const urls = [];
  const failing = new WebResearch({
    settings: makeSettings(dataDir, { webSearch: { provider: 'brave', braveApiKey: 'k' } }),
    fetchImpl: async (url) => {
      const q = new URL(url).searchParams.get('q');
      if (q.startsWith('"Pombal')) throw new Error('timeout');
      urls.push(q);
      return res({ web: { results: [
        { title: 'Ana Silva - Engineer at Acme | LinkedIn', url: 'https://linkedin.com/in/ana-silva', description: 'At Acme.' },
      ] } });
    },
  });
  const part = await failing.research(event, { queries: [
    { who: 'Pombal AI Talks #1', q: '"Pombal AI Talks"' },
    { who: 'Ana Silva', q: '"Ana Silva"' },
  ] });
  assert.equal(part.errors.length, 1, 'the search that failed is named');
  assert.equal(part.results.length, 1, 'the search that worked is kept');
  assert.equal(part.results[0].confidence, 'high');
  assert.ok(!part.results[0].signals.includes('Found through more than one search'));
  assert.deepEqual(urls, ['"Ana Silva"']);
});

test('people: likely profiles are kept when the meeting alone would fill the result cap', async (t) => {
  const dataDir = tmpDir('wb-web-'); t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  const fetchImpl = async (url) => {
    const q = new URL(url).searchParams.get('q') || '';
    if (q.includes('Meet day')) {
      return res({ web: { results: Array.from({ length: 5 }, (_, i) => ({ title: `Meet ${i}`, url: `https://m.example/${i}`, description: 'Meet day' })) } });
    }
    return res({ web: { results: [
      { title: 'Ana Silva - Acme | LinkedIn', url: 'https://www.linkedin.com/in/ana-silva', description: 'At Acme.' },
      { title: 'Other', url: 'https://news.example/a', description: 'Ana Silva mentioned' },
    ] } });
  };
  const wr = new WebResearch({
    settings: makeSettings(dataDir, { webSearch: { provider: 'brave', braveApiKey: 'k' } }),
    fetchImpl, total: 5,
  });
  const out = await wr.research({ title: 'Meet day', attendees: [{ name: 'Ana Silva', email: 'ana@acme.pt' }] }, {
    queries: [
      { who: 'Meet day', q: '"Meet day"' },
      { who: 'Ana Silva', q: '"Ana Silva" acme.pt' },
    ],
  });
  assert.equal(out.results.length, 5);
  assert.ok(out.results.some((r) => r.uri === 'https://linkedin.com/in/ana-silva' && r.confidence === 'high'),
    'her profile is not dropped to keep a fifth meeting page');
  assert.ok(out.results.some((r) => r.who === 'Meet day'), 'the meeting still has a row');
});

test('people: GitHub ?tab= and X ?lang= fold into the clean profile address', async (t) => {
  const dataDir = tmpDir('wb-web-'); t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  const fetchImpl = async () => res({ web: { results: [
    { title: 'Nuno Maduro', url: 'https://github.com/nunomaduro?tab=stars', description: 'Stars' },
    { title: 'Nuno Maduro', url: 'https://github.com/nunomaduro', description: 'Profile' },
    { title: 'Nuno Maduro (@nunomaduro)', url: 'https://x.com/nunomaduro?lang=en', description: 'Tweets' },
  ] } });
  const wr = new WebResearch({ settings: makeSettings(dataDir, { webSearch: { provider: 'brave', braveApiKey: 'k' } }), fetchImpl });
  const out = await wr.research({ title: '', attendees: [{ name: 'Nuno Maduro', email: 'n@x.pt' }] }, {
    queries: [{ who: 'Nuno Maduro', q: '"Nuno Maduro"' }],
  });
  const uris = out.results.map((r) => r.uri);
  assert.ok(uris.includes('https://github.com/nunomaduro'), 'tab=stars is the same profile');
  assert.ok(!uris.some((u) => u.includes('tab=') || u.includes('lang=')), 'UI chrome on the address is gone');
  assert.equal(out.results.find((r) => r.uri === 'https://github.com/nunomaduro').confidence, 'high');
  assert.ok(uris.includes('https://x.com/nunomaduro'), 'lang= folds away');
});

const { eventPageUrl, cleanMeetupEventUrl, peopleFromMeetupHtml, isMeetupDirectory, meetupSlugFromTitle, pickMeetupEventUrl } = require('../src/search/web');

test('Meetup event URL: tracking stripped; found in url or description', () => {
  const dirty = 'https://www.meetup.com/pombal-ai-talks/events/317259039/?recId=d73ce9b0-e37d-4ef4-91dc-4bb15e1bcf1c&recSource=ml-popular-events-nearby-offline&searchId=3f1d9266-def0-48f5-911c-ff38b0605109&eventOrigin=find_page%24all&utm_source=share';
  assert.equal(cleanMeetupEventUrl(dirty), 'https://www.meetup.com/pombal-ai-talks/events/317259039');
  assert.equal(eventPageUrl({ url: dirty }), 'https://www.meetup.com/pombal-ai-talks/events/317259039');
  assert.equal(eventPageUrl({ description: `Join us!\n${dirty}\nSee you there.` }), 'https://www.meetup.com/pombal-ai-talks/events/317259039');
  assert.equal(eventPageUrl({ url: 'https://www.meetup.com/find/portugal/' }), '');
  assert.equal(isMeetupDirectory('https://www.meetup.com/find/portugal/'), true);
  assert.equal(isMeetupDirectory('https://www.meetup.com/topics/webdesign/'), true, 'topic indexes are not the event');
  assert.equal(isMeetupDirectory('https://www.meetup.com/mindstone-lisbon-ai-meetup/'), true, 'another group home is not the event');
  assert.equal(isMeetupDirectory('https://www.meetup.com/pombal-ai-talks/events/317259039'), false);
  assert.equal(meetupSlugFromTitle('Pombal AI Talks #1'), 'pombal-ai-talks');
  assert.equal(meetupSlugFromTitle('Standup'), '', 'one word is too vague to open a group');
  assert.equal(
    pickMeetupEventUrl(`See <a href="https://www.meetup.com/other/events/1">x</a> and https://www.meetup.com/pombal-ai-talks/events/317259039`, 'Pombal AI Talks #1'),
    'https://www.meetup.com/pombal-ai-talks/events/317259039',
  );
});

test('Meetup HTML: hosts come from __NEXT_DATA__ eventHosts; group Organization is skipped', () => {
  const html = `<script id="__NEXT_DATA__" type="application/json">${JSON.stringify({
    props: { pageProps: { event: { eventHosts: [{ name: 'Nuno Maduro', memberId: '1' }], name: 'Pombal AI Talks #1' } } },
  })}</script>
  <script type="application/ld+json">${JSON.stringify({
    '@type': 'Event', name: 'Pombal AI Talks #1',
    organizer: { '@type': 'Organization', name: 'Pombal AI Talks' },
    performer: { '@type': 'Person', name: 'Ana Silva' },
  })}</script>`;
  assert.deepEqual(peopleFromMeetupHtml(html, { skip: ['Pombal AI Talks #1', 'Pombal AI Talks'] }), ['Nuno Maduro', 'Ana Silva']);
});

test('Meetup: directory hits are hidden; calendar event page is opened and hosts searched in remaining slots', async (t) => {
  const dataDir = tmpDir('wb-web-'); t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE access_log (id INTEGER PRIMARY KEY, at INTEGER, source_id TEXT, op TEXT, detail TEXT)');
  const log = new AccessLog(db);
  const seen = [];
  const page = 'https://www.meetup.com/pombal-ai-talks/events/317259039';
  const fetchImpl = async (url) => {
    seen.push(String(url));
    if (String(url).includes('api.search.brave.com')) {
      return res({ web: { results: [
        { title: 'Find Events in Portugal — Pombal AI Talks #1', url: 'https://www.meetup.com/find/portugal/', description: 'Pombal AI Talks #1 and more' },
        { title: 'Casa Varela', url: 'https://maps.example/pombal', description: 'Venue' },
      ] } });
    }
    if (String(url).startsWith('https://www.meetup.com/')) {
      return res(`<script id="__NEXT_DATA__" type="application/json">${JSON.stringify({
        props: { pageProps: { event: { eventHosts: [{ name: 'Nuno Maduro' }, { name: 'Ana Speaker' }] } } },
      })}</script>`, { html: true });
    }
    return res({});
  };
  const wr = new WebResearch({
    settings: makeSettings(dataDir, { webSearch: { provider: 'brave', braveApiKey: 'k' } }),
    accessLog: log, fetchImpl,
  });
  const out = await wr.research({
    title: 'Pombal AI Talks #1',
    url: `${page}/?recId=x&utm_source=share`,
    attendees: [],
  }, { queries: [{ who: 'Pombal AI Talks #1', q: '"Pombal AI Talks"' }] });
  assert.equal(out.eventPage, page);
  assert.ok(!out.results.some((r) => r.uri.includes('/find/')), 'directory never shown');
  assert.ok(!out.hidden.some((r) => r.uri.includes('/find/')), 'directory dropped, not listed as left out');
  assert.ok(out.results.some((r) => r.uri === page), 'the event page is shown under the meeting');
  assert.ok(seen.some((u) => u.startsWith(page)), 'the Meetup page was fetched');
  assert.ok(seen.some((u) => decodeURIComponent(u).includes('"Nuno Maduro"')), 'host was searched');
  assert.ok(seen.some((u) => decodeURIComponent(u).includes('"Ana Speaker"')));
  assert.equal(out.asked, 3, 'meeting + two hosts');
  assert.ok(out.queries.some((q) => q.who === 'Nuno Maduro'));
  const fetches = log.list().filter((e) => e.op === 'web.fetch');
  assert.equal(fetches.length, 1);
  assert.match(fetches[0].detail, /meetup\.com: ok/);
  assert.doesNotMatch(fetches[0].detail, /317259039|Nuno/);
});

test('Meetup: when Brave only returns directories, the group slug from the title finds the event and hosts', async (t) => {
  const dataDir = tmpDir('wb-web-'); t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE access_log (id INTEGER PRIMARY KEY, at INTEGER, source_id TEXT, op TEXT, detail TEXT)');
  const log = new AccessLog(db);
  const seen = [];
  const page = 'https://www.meetup.com/pombal-ai-talks/events/317259039';
  const fetchImpl = async (url) => {
    const u = String(url);
    seen.push(u);
    if (u.includes('api.search.brave.com')) {
      return res({ web: { results: [
        { title: 'Find Events in Portugal', url: 'https://www.meetup.com/find/portugal/', description: 'Pombal AI Talks' },
        { title: 'Web Design Meetups', url: 'https://www.meetup.com/topics/webdesign/', description: 'Topics' },
      ] } });
    }
    if (u === 'https://www.meetup.com/pombal-ai-talks/') {
      return res(`Group home mentions ${page}`, { html: true });
    }
    if (u.startsWith(page)) {
      return res(`<script id="__NEXT_DATA__" type="application/json">${JSON.stringify({
        props: { pageProps: { event: { eventHosts: [{ name: 'Nuno Maduro' }] } } },
      })}</script>`, { html: true });
    }
    return res({});
  };
  const wr = new WebResearch({
    settings: makeSettings(dataDir, { webSearch: { provider: 'brave', braveApiKey: 'k' } }),
    accessLog: log, fetchImpl,
  });
  const out = await wr.research({
    title: 'Pombal AI Talks #1',
    attendees: [],
  }, { queries: [{ who: 'Pombal AI Talks #1', q: '"Pombal AI Talks" 2026' }] });
  assert.equal(out.eventPage, page);
  assert.ok(seen.includes('https://www.meetup.com/pombal-ai-talks/'), 'group page opened from the title slug');
  assert.ok(seen.some((u) => u.startsWith(page)), 'event page opened after discovery');
  assert.ok(out.results.some((r) => r.uri === page));
  assert.ok(out.queries.some((q) => q.who === 'Nuno Maduro'));
  assert.ok(!out.results.some((r) => r.uri.includes('/find/') || r.uri.includes('/topics/')));
  const fetches = log.list().filter((e) => e.op === 'web.fetch');
  assert.equal(fetches.length, 2, 'group discovery + event hosts');
  assert.ok(fetches.every((e) => /meetup\.com: ok/.test(e.detail)));
});

test('Meetup: no slug discovery when search never hit Meetup', async (t) => {
  const dataDir = tmpDir('wb-web-'); t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  const seen = [];
  const fetchImpl = async (url) => {
    seen.push(String(url));
    if (String(url).includes('api.search.brave.com')) {
      return res({ web: { results: [{ title: 'Notes', url: 'https://example.org/pombal-ai-talks', description: 'Pombal AI Talks' }] } });
    }
    return res('should not fetch meetup', { html: true });
  };
  const wr = new WebResearch({
    settings: makeSettings(dataDir, { webSearch: { provider: 'brave', braveApiKey: 'k' } }),
    fetchImpl,
  });
  const out = await wr.research({ title: 'Pombal AI Talks #1', attendees: [] }, { queries: [{ who: 'Pombal AI Talks #1', q: '"Pombal AI Talks"' }] });
  assert.equal(out.eventPage, undefined);
  assert.ok(!seen.some((u) => u.includes('meetup.com')));
});

test('Meetup: hosts beyond the five-query budget become suggestedPeople', async (t) => {
  const dataDir = tmpDir('wb-web-'); t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  const page = 'https://www.meetup.com/pombal-ai-talks/events/1';
  const fetchImpl = async (url) => {
    if (String(url).includes('api.search.brave.com')) return res({ web: { results: [] } });
    return res(`<script id="__NEXT_DATA__">${JSON.stringify({
      props: { pageProps: { event: { eventHosts: [1, 2, 3, 4, 5].map((i) => ({ name: `Host ${i}` })) } } },
    })}</script>`, { html: true });
  };
  const wr = new WebResearch({ settings: makeSettings(dataDir, { webSearch: { provider: 'brave', braveApiKey: 'k' } }), fetchImpl });
  const out = await wr.research({
    title: 'T', url: page,
    attendees: [1, 2, 3, 4].map((i) => ({ name: `Person ${i}`, email: `p${i}@x.com` })),
  });
  assert.equal(out.asked, 5, 'budget already full with meeting + four people');
  assert.ok(out.suggestedPeople?.length >= 1, 'hosts with no slot are offered for Edit searches');
  assert.equal(out.suggestedPeople[0].why, 'Named on the Meetup event page');
});

test('over HTTP: url and description reach the brief and surface webEventPage', async (t) => {
  const dataDir = tmpDir('wb-web-'); t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  const app = createApp({ dataDir, platform: fakePlatform(), version: 'test' });
  t.after(() => app.close());
  await app.ready;
  await app.runner.stop();
  const server = createServer(app);
  t.after(() => server.close());
  const { url, token } = await server.listen(0);
  const call = (method, path, body) => fetch(`${url}${path}`, { method, headers: { 'Content-Type': 'application/json', 'x-wb-token': token }, body: body ? JSON.stringify(body) : undefined }).then((r) => r.json());
  const page = 'https://www.meetup.com/pombal-ai-talks/events/317259039/?recId=x';
  const brief = await call('POST', '/api/brief', { title: 'Pombal AI Talks #1', url: page, description: 'See you there', attendees: [] });
  assert.equal(brief.webEventPage, 'https://www.meetup.com/pombal-ai-talks/events/317259039');
  assert.equal(brief.url, page.slice(0, 500));
});

test('over HTTP: eventUid fills the Meetup page from the calendar when the note has no Linked URL', async (t) => {
  const dataDir = tmpDir('wb-web-'); t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  const app = createApp({ dataDir, platform: fakePlatform(), version: 'test' });
  t.after(() => app.close());
  await app.ready;
  await app.runner.stop();
  const page = 'https://www.meetup.com/pombal-ai-talks/events/317259039';
  const start = Date.UTC(2026, 11, 10, 18);
  app.calendar.events = async () => ({ events: [{
    uid: 'meetup-invite@google.com', start, end: start + 3600000, summary: 'Pombal AI Talks #1',
    url: '', description: `See you there!\n${page}/?utm=1\n`, attendees: [],
  }], errors: [] });
  const server = createServer(app);
  t.after(() => server.close());
  const { url, token } = await server.listen(0);
  const call = (method, path, body) => fetch(`${url}${path}`, { method, headers: { 'Content-Type': 'application/json', 'x-wb-token': token }, body: body ? JSON.stringify(body) : undefined }).then((r) => r.json());
  const sug = await call('POST', '/api/web/suggest', { title: 'Pombal AI Talks #1', start, eventUid: 'meetup-invite@google.com', attendees: [] });
  assert.equal(sug.eventPage, page, 'description on the calendar invite is enough');
});
