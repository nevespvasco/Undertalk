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
const { tmpDir } = require('./helpers');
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
  s.update({ webSearch: { provider: 'duckduckgo', braveApiKey: '' }, ...patch });
  return s;
};

const event = {
  title: 'Pombal AI Talks #1',
  start: Date.now() + 3600_000,
  attendees: [{ name: 'Ana Silva', email: 'ana@example.com' }, { name: 'Rui Costa', email: 'rui@example.com' }],
};

test('Brave: asks with the subscription token and the last-month freshness, normalises results', async (t) => {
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
  assert.ok(seen.every((s) => s.url.includes('freshness=pm')), 'the last month only');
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
    fetchImpl: async (url) => (url.includes('Ana') ? res({}, { status: 429 }) : res({ web: { results: [{ title: 'T', url: `https://x.example/${encodeURIComponent(url).length}`, description: 'd' }] } })),
  });
  const out = await wr.research(event);
  assert.equal(out.results.length, 2, 'what succeeded is still shown');
  assert.equal(out.errors.length, 1, 'the failed question is named');
  const entries = log.list();
  assert.equal(entries.length, 3, 'one log line per question asked');
  assert.ok(entries.every((e) => e.op === 'web.search' && !/Ana|Pombal/.test(e.detail)), 'never the words');
});

test('the brief: build({ web: true }) adds the web section and its facts cite their pages', async () => {
  const briefs = new Briefs({ notes: { get: () => null }, entities: { refresh() {}, resolve: () => null, itemsOf: () => [] }, assertions: { meId: () => 'me', list: () => [] }, index: null });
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
  assert.deepEqual(avail, { provider: 'brave', ok: true, label: 'Brave Search', llmSearch: false });

  const plain = await call('POST', '/api/brief', { title: 'Pombal AI Talks #1', attendees: [{ name: 'Ana Silva', email: 'a@x.com' }] });
  assert.equal(plain.web, undefined, 'opening a brief never searches the web by itself');

  const brief = await call('POST', '/api/brief', { title: 'Pombal AI Talks #1', attendees: [{ name: 'Ana Silva', email: 'a@x.com' }], web: true });
  assert.equal(brief.web.provider, 'brave');
  assert.equal(brief.web.results[0].uri, 'https://pombal.example/talks');
  const log = app.accessLog.list().filter((e) => e.op === 'web.search');
  assert.ok(log.length >= 2 && log.every((e) => !/Ana|Pombal/.test(e.detail)), 'the questions are logged, never the words');

  const key = JSON.parse(app.db.prepare("SELECT value FROM settings WHERE key = 'webSearch'").get().value);
  assert.equal(key.braveApiKey.startsWith('sealed:') || key.braveApiKey === 'BSA-key', true, 'stored once, as a secret when a keystore exists');
  assert.equal(app.settings.publicView().webSearch.braveApiKey, '********', 'masked to the UI');
});
