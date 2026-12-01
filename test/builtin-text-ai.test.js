'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');
const { TextModels } = require('../src/llm/builtin/install');
const { TextRuntime } = require('../src/llm/builtin/runtime');
const { runtimeFor, TEXT_MODELS, RUNTIMES } = require('../src/llm/builtin/catalog');
const { buildSetup } = require('../src/platform/setup');
const { Bus } = require('../src/core/events');
const { tmpDir } = require('./helpers');

const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');

// A fake llama-server (a Node script): answers /health and /v1/chat/completions on --host/--port, and refuses a request that
// lacks the --api-key. Packed in a tar.gz like the real release. No network beyond 127.0.0.1.
const FAKE_BIN = `#!/usr/bin/env node
const a = process.argv.slice(2), g = (f) => a[a.indexOf(f) + 1];
const key = g('--api-key');
require('node:http').createServer((req, res) => {
  if (req.url === '/health') { res.writeHead(200); return res.end('{"status":"ok"}'); }
  if (req.headers.authorization !== 'Bearer ' + key) { res.writeHead(401); return res.end('{"error":{"message":"no"}}'); }
  res.writeHead(200, { 'content-type': 'application/json' });
  res.end(JSON.stringify({ choices: [{ message: { content: 'hi' } }], timings: { predicted_per_second: 12.34, prompt_per_second: 99 }, args: a }));
}).listen(Number(g('--port')), g('--host'));
`;

async function servers(t) {
  const work = tmpDir('wb-textai-');
  const root = path.join(work, 'pkg', 'llama-bFAKE');
  fs.mkdirSync(root, { recursive: true });
  fs.writeFileSync(path.join(root, 'llama-server'), FAKE_BIN, { mode: 0o755 });
  const archive = path.join(work, 'rt.tar.gz');
  assert.equal(spawnSync('tar', ['-czf', archive, '-C', path.join(work, 'pkg'), 'llama-bFAKE']).status, 0);
  const rt = fs.readFileSync(archive);
  const gguf = crypto.randomBytes(200_000);
  const seen = [];
  const srv = http.createServer((req, res) => {
    seen.push({ url: req.url, range: req.headers.range || null });
    if (req.url === '/rt.tar.gz') { res.writeHead(200, { 'content-length': rt.length }); return res.end(rt); }
    if (req.url === '/m.gguf') {
      const m = /bytes=(\d+)-/.exec(req.headers.range || '');
      if (m) { const from = Number(m[1]); res.writeHead(206, { 'content-length': gguf.length - from }); return res.end(gguf.subarray(from)); }
      res.writeHead(200, { 'content-length': gguf.length }); return res.end(gguf);
    }
    res.writeHead(404); res.end();
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  t.after(() => { srv.closeAllConnections(); srv.close(); fs.rmSync(work, { recursive: true, force: true }); });
  const base = `http://127.0.0.1:${srv.address().port}`;
  const model = { id: 'fake', name: 'Fake', file: 'fake.gguf', url: `${base}/m.gguf`, sizeMB: 1, ramMB: 100, ctx: 2048, license: 'Apache-2.0', sha256: sha(gguf), recommended: true, role: 'main', languages: ['en'], note: '' };
  const runtime = { file: 'rt.tar.gz', url: `${base}/rt.tar.gz`, sha256: sha(rt), bin: 'llama-server', build: 'bFAKE', sizeMB: 1 };
  return { work, gguf, model, runtime, seen };
}
const freePort = () => new Promise((r) => { const s = require('node:net').createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });
const settingsOf = (textAi = {}) => ({ get: (k) => (k === 'textAi' ? { keepReady: 'recent', model: 'auto', ...textAi } : null) });

test('the catalog pins a checksum and a licence for every model and every system', () => {
  for (const m of TEXT_MODELS) { assert.match(m.sha256, /^[0-9a-f]{64}$/); assert.ok(m.license && m.sizeMB && m.ramMB && m.note, m.id); assert.match(m.url, /^https:\/\//); }
  assert.equal(TEXT_MODELS.filter((m) => m.recommended).length, 1);
  for (const [k, r] of Object.entries(RUNTIMES)) assert.match(r.sha256, /^[0-9a-f]{64}$/, k);
  assert.equal(runtimeFor('linux', 'x64').bin, 'llama-server');
  assert.equal(runtimeFor('freebsd', 'x64'), null);
});

test('install downloads the program and the model, checks both, and stores them under the data folder', async (t) => {
  const s = await servers(t);
  const bus = new Bus(); const events = []; bus.subscribe((e) => events.push(e.type));
  const tm = new TextModels(path.join(s.work, 'models'), { bus, models: [s.model], runtime: s.runtime });
  assert.equal(tm.isInstalled('fake'), false);
  assert.equal(tm.list()[0].runtimeMB, 1);
  await tm.install('fake');
  assert.ok(tm.isInstalled('fake') && tm.runtimeInstalled());
  assert.ok(fs.readFileSync(tm.modelPath('fake')).equals(s.gguf));
  assert.ok(fs.statSync(tm.binPath()).mode & 0o100);
  assert.ok(events.includes('model.installed'));
  assert.equal(tm.list()[0].runtimeMB, 0);
  assert.equal(tm.resolve('auto'), 'fake');
  // removing the only model frees everything
  tm.remove('fake');
  assert.equal(tm.isInstalled('fake'), false);
  assert.equal(tm.runtimeInstalled(), false);
  assert.deepEqual(fs.readdirSync(tm.dir), []);
});

test('a download that fails its checksum is refused and leaves nothing to use', async (t) => {
  const s = await servers(t);
  const tm = new TextModels(path.join(s.work, 'models'), { models: [{ ...s.model, sha256: '0'.repeat(64) }], runtime: s.runtime });
  await assert.rejects(tm.install('fake'), /checksum mismatch/);
  assert.equal(tm.isInstalled('fake'), false);
  assert.equal(fs.existsSync(tm.modelPath('fake') + '.part'), false);
});

test('a cut download continues from the bytes already on disk', async (t) => {
  const s = await servers(t);
  const tm = new TextModels(path.join(s.work, 'models'), { models: [s.model], runtime: s.runtime });
  fs.mkdirSync(path.dirname(tm.modelPath('fake')), { recursive: true });
  fs.writeFileSync(tm.modelPath('fake') + '.part', s.gguf.subarray(0, 50_000));
  await tm.install('fake');
  assert.ok(s.seen.some((r) => r.url === '/m.gguf' && r.range === 'bytes=50000-'));
  assert.ok(fs.readFileSync(tm.modelPath('fake')).equals(s.gguf));
});

test('the runtime starts on first use on loopback with a secret key, and refuses requests without it', async (t) => {
  const s = await servers(t);
  const tm = new TextModels(path.join(s.work, 'models'), { models: [s.model], runtime: s.runtime });
  await tm.install('fake');
  const port = await freePort();
  const rt = new TextRuntime({ textModels: tm, settings: settingsOf(), port, freeMemMB: () => 8000 });
  t.after(() => rt.stop());
  assert.equal(rt.running(), false);
  const { baseUrl, apiKey } = await rt.ensure();
  assert.equal(baseUrl, `http://127.0.0.1:${port}/v1`);
  assert.ok(rt.running());
  const ok = await (await fetch(`${baseUrl}/chat/completions`, { method: 'POST', headers: { authorization: `Bearer ${apiKey}` }, body: '{}' })).json();
  assert.ok(ok.args.includes('127.0.0.1') && ok.args.includes('--no-webui'));
  assert.equal(ok.args[ok.args.indexOf('-c') + 1], '2048');
  for (const headers of [{}, { origin: 'https://evil.example' }, { authorization: 'Bearer wrong', host: 'evil.example' }]) {
    assert.equal((await fetch(`${baseUrl}/chat/completions`, { method: 'POST', headers, body: '{}' })).status, 401);
  }
  assert.equal(fs.statSync(rt.keyFile).mode & 0o077, 0, 'the key file is private');
  rt.stop();
  assert.equal(rt.running(), false);
});

test('"Measure on this computer" times the text model and keeps the result next to it', async (t) => {
  const s = await servers(t);
  const tm = new TextModels(path.join(s.work, 'models'), { models: [s.model], runtime: s.runtime });
  await tm.install('fake');
  const rt = new TextRuntime({ textModels: tm, settings: settingsOf(), port: await freePort(), freeMemMB: () => 8000 });
  t.after(() => rt.stop());
  const r = await rt.measure();
  assert.equal(r.genTps, 12.3);
  assert.equal(tm.bench('fake').genTps, 12.3);
  assert.equal(tm.list()[0].measured.promptTps, 99);
});

test('it is not started while the computer is short of memory, and asks for more while recording', async (t) => {
  const s = await servers(t);
  const tm = new TextModels(path.join(s.work, 'models'), { models: [s.model], runtime: s.runtime });
  await tm.install('fake');
  let recording = false, free = 50;
  const rt = new TextRuntime({ textModels: tm, settings: settingsOf(), port: await freePort(), freeMemMB: () => free, isRecording: () => recording });
  t.after(() => rt.stop());
  await assert.rejects(rt.ensure(), (e) => e.code === 'low-memory' && /Not enough free memory/.test(e.message));   // 100 MB needed, 50 free
  assert.equal(rt.running(), false);
  free = 1000; recording = true;                                  // enough for the model, not for the model plus the speech engine
  await assert.rejects(rt.ensure(), (e) => e.code === 'low-memory' && /while recording/.test(e.message));
  recording = false;
  await rt.ensure();
  assert.ok(rt.running());
});

test('it stops by itself after the idle time ("Keep ready"), and "always" never stops it', async (t) => {
  const s = await servers(t);
  const tm = new TextModels(path.join(s.work, 'models'), { models: [s.model], runtime: s.runtime });
  await tm.install('fake');
  const rt = new TextRuntime({ textModels: tm, settings: settingsOf({ keepReady: 'never' }), port: await freePort(), freeMemMB: () => 8000 });
  t.after(() => rt.stop());
  rt.keepMs = () => 150;
  await rt.ensure();
  assert.ok(rt.running());
  await new Promise((r) => setTimeout(r, 500));
  assert.equal(rt.running(), false);
  assert.equal(new TextRuntime({ textModels: tm, settings: settingsOf({ keepReady: 'always' }) }).keepMs(), 0);
  assert.equal(new TextRuntime({ textModels: tm, settings: settingsOf({ keepReady: 'never' }) }).keepMs(), 30_000);
  assert.equal(new TextRuntime({ textModels: tm, settings: settingsOf() }).keepMs(), 600_000);
});

test('not downloaded: starting says where to get it', async (t) => {
  const s = await servers(t);
  const tm = new TextModels(path.join(s.work, 'models'), { models: [s.model], runtime: s.runtime });
  const rt = new TextRuntime({ textModels: tm, settings: settingsOf(), port: await freePort() });
  await assert.rejects(rt.ensure(), (e) => e.code === 'not-installed');
});

test('Setup offers the built-in AI as one click when nothing answers, and only where it can run and is not downloaded', async () => {
  const base = { platform: 'linux', caps: { session: 'x11' }, has: async () => false, models: { speech: true, vad: true, speaker: true } };
  const builtin = { supported: true, installed: false, id: 'qwen3-4b-instruct-2507', sizeMB: 2400 };
  const ai = async (llm) => (await buildSetup({ ...base, llm })).items.find((i) => i.id === 'ai');
  const missing = await ai({ baseUrl: 'http://127.0.0.1:11434/v1', reachable: false, builtin });
  assert.equal(missing.status, 'missing');
  assert.deepEqual(missing.fix.action, { kind: 'install-text-model', id: 'qwen3-4b-instruct-2507', label: 'Download the built-in AI (2.4 GB)' });
  assert.equal((await ai({ baseUrl: '', builtin })).fix.action.kind, 'install-text-model');
  assert.equal((await ai({ baseUrl: 'http://127.0.0.1:11434/v1', reachable: false, builtin: { ...builtin, supported: false } })).fix.action, undefined);
  assert.equal((await ai({ baseUrl: 'http://127.0.0.1:11434/v1', reachable: false, builtin: { ...builtin, installed: true } })).fix.action, undefined);
  assert.equal((await ai({ baseUrl: 'http://127.0.0.1:11434/v1', reachable: false })).fix.action, undefined);
});
