'use strict';
// Cheap fixes for work the Electron main process does over and over (the HTTP server, settings and the state call all live in it):
// reading one setting copies only that setting, the UI files are served from memory with a validator, and the platform's capability
// check (a few spawned shells on Linux) is not repeated for every /api/state.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createApp } = require('../src/server/app');
const { createServer } = require('../src/server/http');
const { open } = require('../src/core/db');
const { Settings } = require('../src/core/settings');
const { tmpDir, ROOT } = require('./helpers');

// ---- Settings.get(key) ----

test('settings.get hands out a copy of the one setting, and all() a copy of everything', () => {
  const s = new Settings(open(':memory:'), null);
  s.get('llm').baseUrl = 'http://changed.example';
  assert.notEqual(s.get('llm').baseUrl, 'http://changed.example', 'changing what get() returned does not change the settings');
  s.all().llm.baseUrl = 'http://changed.example';
  assert.notEqual(s.get('llm').baseUrl, 'http://changed.example', 'nor does changing what all() returned');
  const a = s.get('llm'), b = s.get('llm');
  assert.notEqual(a, b, 'every call gets its own copy');
  assert.deepEqual(a, b);
});

test('settings.get does not copy every setting to read one', () => {
  const s = new Settings(open(':memory:'), null);
  s.get('llm');                                  // fills the cache
  const real = globalThis.structuredClone;
  let bytes = 0;
  globalThis.structuredClone = (v, o) => { bytes += JSON.stringify(v)?.length || 0; return real(v, o); };
  try {
    for (let i = 0; i < 50; i++) s.get('language');   // a plain value
    assert.equal(bytes, 0, 'a plain value is returned as it is');
    const before = bytes;
    s.get('llm');
    assert.ok(bytes - before < JSON.stringify(s.all().llm).length * 2, 'an object is copied alone, not with the other settings');
  } finally { globalThis.structuredClone = real; }
});

// ---- the UI files ----

const fakePlatform = (counter) => ({
  id: 'fake', session: 'test', capture: { mic: 'renderer', system: 'renderer' },
  async capabilities() { counter.n++; return { platform: 'fake', mic: true, systemAudio: true, paste: false, notes: [] }; },
  async listMics() { return []; }, createMicSource() { return null; }, async createSystemSource() { return null; },
  async micActivity() { return { supported: false, active: false, apps: [] }; },
  async paste() { return { ok: false }; }, clipboard: null,
});
async function boot(t) {
  const dataDir = tmpDir('wb-data-');
  const counter = { n: 0 };
  const app = createApp({ dataDir, platform: fakePlatform(counter), version: 'test' });
  const srv = createServer(app, { uiDir: path.join(ROOT, 'ui') });
  const { port, token } = await srv.listen(0);
  t.after(async () => { await srv.close(); app.close(); fs.rmSync(dataDir, { recursive: true, force: true }); });
  const base = `http://127.0.0.1:${port}`;
  const call = (p, headers = {}) => fetch(base + p, { headers: { Cookie: `wb_token=${token}`, ...headers } });
  return { app, call, counter };
}

test('UI files carry an ETag, and a repeat request with it gets 304 and no body', async (t) => {
  const s = await boot(t);
  const first = await s.call('/app.js');
  assert.equal(first.status, 200);
  const etag = first.headers.get('etag');
  assert.match(etag, /^"[^"]+"$/);
  assert.equal(first.headers.get('cache-control'), 'no-cache', 'still revalidated on every load, so an update is never missed');
  assert.equal(await first.text(), fs.readFileSync(path.join(ROOT, 'ui', 'app.js'), 'utf8'));
  const again = await s.call('/app.js', { 'If-None-Match': etag });
  assert.equal(again.status, 304);
  assert.equal((await again.text()).length, 0);
  assert.ok(again.headers.get('content-security-policy'), 'the 304 keeps the security headers');
  const other = await s.call('/app.js', { 'If-None-Match': '"something-else"' });
  assert.equal(other.status, 200);
});

test('a UI file that changes on disk is served new, with a new ETag', async (t) => {
  const ui = tmpDir('wb-ui-', t);
  fs.writeFileSync(path.join(ui, 'x.js'), 'export const a = 1;');
  const dataDir = tmpDir('wb-data-', t);
  const app = createApp({ dataDir, platform: fakePlatform({ n: 0 }), version: 'test' });
  const srv = createServer(app, { uiDir: ui });
  const { port, token } = await srv.listen(0);
  t.after(async () => { await srv.close(); app.close(); });
  const get = (h = {}) => fetch(`http://127.0.0.1:${port}/x.js`, { headers: { Cookie: `wb_token=${token}`, ...h } });
  const one = await get();
  const etag = one.headers.get('etag');
  assert.equal(await one.text(), 'export const a = 1;');
  fs.writeFileSync(path.join(ui, 'x.js'), 'export const a = 22222;');
  const two = await get({ 'If-None-Match': etag });
  assert.equal(two.status, 200);
  assert.equal(await two.text(), 'export const a = 22222;');
  assert.notEqual(two.headers.get('etag'), etag);
  fs.rmSync(path.join(ui, 'x.js'));
  assert.equal((await get()).status, 404, 'a file that is gone is not served from memory');
});

// ---- capabilities ----

test('/api/state does not run the platform check again within a short while; the Setup check does', async (t) => {
  const s = await boot(t);
  await s.call('/api/state'); await s.call('/api/state'); await s.call('/api/state');
  assert.equal(s.counter.n, 1, 'three state calls, one check');
  await s.call('/api/setup');
  assert.equal(s.counter.n, 2, 'the Setup check looks again (the person has just installed something)');
  await s.call('/api/state');
  assert.equal(s.counter.n, 2, 'and what it found is what state shows from then on');
});
