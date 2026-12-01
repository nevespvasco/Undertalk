'use strict';
// The "Built-in (on this computer)" AI provider (#81): selection, privacy classification, context budget, fresh-install default,
// and the quick-task role. The program itself is faked; nothing leaves 127.0.0.1.
const test = require('node:test');
const assert = require('node:assert/strict');
const { open } = require('../src/core/db');
const { Bus } = require('../src/core/events');
const { Settings } = require('../src/core/settings');
const { getProvider, providerOf, isBuiltin, isCloud, isCli } = require('../src/llm/providers');
const { createLlm } = require('../src/llm');
const { LlmScheduler } = require('../src/llm/scheduler');
const { AiRuns } = require('../src/audit/ai-runs');
const { isThisComputer } = require('../src/core/policy');
const { shouldAdoptBuiltin } = require('../src/llm/builtin/adopt');
const { buildSetup } = require('../src/platform/setup');

const settings = () => new Settings(open(':memory:'), new Bus());
const sse = (text) => new TextEncoder().encode(`data: ${JSON.stringify({ choices: [{ delta: { content: text } }] })}\n\ndata: [DONE]\n\n`);

// a runtime that records what was asked of it, and a fetch that records where requests went
function rig({ cfg }) {
  const calls = { ensure: [], touch: 0, fetches: [] };
  const runtime = { baseUrl: 'http://127.0.0.1:19999/v1', apiKey: 'secret-key', ensure: async (id) => { calls.ensure.push(id ?? null); }, touch: () => { calls.touch++; }, contextLength: async () => 16384 };
  const fetchImpl = async (url, init) => {
    calls.fetches.push({ url, auth: init.headers?.authorization || init.headers?.Authorization || null, body: JSON.parse(init.body || '{}') });
    return { ok: true, body: (async function* () { yield sse('hello'); })() };
  };
  const llm = createLlm(() => cfg, { fetchImpl, builtin: { runtime } });
  return { llm, calls, runtime };
}
const msg = [{ role: 'user', content: 'hi' }];
const drain = async (it) => { let s = ''; for await (const d of it) s += d; return s; };

test('selection: "builtin" is a provider of its own, with the app\'s address, no key of the person\'s', () => {
  const p = getProvider('builtin');
  assert.equal(p.group, 'builtin');
  assert.equal(p.baseUrl, 'http://127.0.0.1:11437/v1');
  assert.equal(isBuiltin({ provider: 'builtin' }), true);
  assert.equal(isBuiltin({ provider: 'ollama' }), false);
  assert.equal(providerOf({ provider: 'builtin' }).id, 'builtin');
  const s = settings();
  s.update({ llm: { provider: 'builtin', baseUrl: 'https://evil.example/v1', apiKey: 'leaked' } });
  const l = s.get('llm');
  assert.equal(l.provider, 'builtin');
  assert.equal(l.baseUrl, 'http://127.0.0.1:11437/v1', 'the address cannot be pointed elsewhere');
  assert.equal(l.apiKey, '');
});

test('existing users see no change: the default stays Ollama, and an Ollama or a key is never switched', () => {
  assert.equal(settings().get('llm').provider, 'ollama');
  const factory = settings().get('llm');
  assert.equal(shouldAdoptBuiltin(factory, { ollamaReachable: true }), false);           // Ollama running
  assert.equal(shouldAdoptBuiltin({ ...factory, model: 'llama3.2' }, { ollamaReachable: false }), false);  // chose a model
  assert.equal(shouldAdoptBuiltin({ ...factory, provider: 'anthropic', baseUrl: 'https://api.anthropic.com/v1', apiKey: 'k' }, { ollamaReachable: false }), false);
  assert.equal(shouldAdoptBuiltin({ ...factory, baseUrl: 'http://127.0.0.1:1234/v1' }, { ollamaReachable: false }), false);  // LM Studio
});

test('fresh install: the factory settings with nothing answering take the built-in model once it is downloaded', () => {
  assert.equal(shouldAdoptBuiltin(settings().get('llm'), { ollamaReachable: false }), true);
});

test('it counts as this computer for every rule that asks, and is not a cloud or a subscription', () => {
  const cfg = { ...settings().get('llm'), provider: 'builtin', baseUrl: getProvider('builtin').baseUrl };
  assert.equal(isThisComputer(cfg.baseUrl), true);
  assert.equal(isCloud(cfg), false);
  assert.equal(isCli(cfg), false);
});

test('a request goes to the program with its key, starts it first, and asks for no thinking', async () => {
  const { llm, calls } = rig({ cfg: { provider: 'builtin', baseUrl: 'http://127.0.0.1:11437/v1', apiKey: '', model: 'm', temperature: 0.2 } });
  assert.equal(await drain(llm.stream(msg)), 'hello');
  assert.deepEqual(calls.ensure, [null]);
  const f = calls.fetches[0];
  assert.equal(f.url, 'http://127.0.0.1:19999/v1/chat/completions');
  assert.equal(f.auth, 'Bearer secret-key');
  assert.deepEqual(f.body.chat_template_kwargs, { enable_thinking: false });
  assert.ok(calls.touch >= 1);
});

test('the AI-run ledger records a built-in call as one that did not leave this computer', async () => {
  const cfg = { provider: 'builtin', baseUrl: 'http://127.0.0.1:11437/v1', apiKey: '', model: 'm', temperature: 0.2 };
  const { llm } = rig({ cfg });
  const db = open(':memory:');
  const runs = new AiRuns(db);
  const scheduler = new LlmScheduler(llm, { onRun: (r) => runs.record(r) });
  await drain(scheduler.client('chat').stream(msg, { task: 'chat' }));
  const [r] = runs.list(5);
  assert.equal(r.local, true);
  assert.equal(r.host, '127.0.0.1:11437');
});

test('the context budget is read from the running program, so long meetings are split to fit', async () => {
  const { llm } = rig({ cfg: { provider: 'builtin', baseUrl: 'http://127.0.0.1:11437/v1', model: 'm' } });
  assert.equal(await llm.contextLength(), 16384);
  const ollama = rig({ cfg: { provider: 'ollama', baseUrl: 'http://127.0.0.1:11434/v1', model: 'm' } });
  assert.equal(await ollama.llm.contextLength(), null, 'other servers are unchanged');
  assert.deepEqual(ollama.calls.ensure, [], 'the program is never started for another provider');
});

test('quick-task role: "builtin:<id>" runs on the built-in model while a bigger model on another provider does the rest', async () => {
  const cfg = { provider: 'anthropic', baseUrl: 'https://api.anthropic.com/v1', apiKey: 'sk', model: 'claude-sonnet-5-5', temperature: 0.2 };
  const { llm, calls } = rig({ cfg });
  await drain(llm.stream(msg, { model: 'builtin:qwen3-1.7b' }));
  assert.deepEqual(calls.ensure, ['qwen3-1.7b']);
  assert.equal(calls.fetches[0].url, 'http://127.0.0.1:19999/v1/chat/completions', 'to the local program, not the company');
  assert.equal(calls.fetches[0].auth, 'Bearer secret-key');
  assert.equal(calls.fetches[0].body.model, 'qwen3-1.7b');
  await drain(llm.stream(msg));   // the main model: unchanged
  assert.equal(calls.fetches[1].url, 'https://api.anthropic.com/v1/chat/completions');
  assert.equal(calls.fetches[1].auth, 'Bearer sk');
  assert.equal(calls.ensure.length, 1);
});

test('the ledger records a built-in quick task as local even when the main AI is a company\'s cloud', async () => {
  const cfg = { provider: 'anthropic', baseUrl: 'https://api.anthropic.com/v1', apiKey: 'sk', model: 'claude-sonnet-5-5', temperature: 0.2 };
  const { llm } = rig({ cfg });
  const runs = new AiRuns(open(':memory:'));
  const scheduler = new LlmScheduler(llm, { onRun: (r) => runs.record(r), modelFor: () => 'builtin:qwen3-1.7b' });
  await drain(scheduler.client('chat').stream(msg, { task: 'title' }));
  await drain(scheduler.client('chat').stream(msg, { task: 'chat-main', model: 'claude-sonnet-5-5' }));
  const rows = runs.list(5).reverse();
  assert.equal(rows[0].local, true);
  assert.equal(rows[1].local, false);
});

test('Setup: with the built-in AI selected, ready when downloaded, otherwise the download is one click', async () => {
  const base = { platform: 'linux', caps: { session: 'x11' }, has: async () => false, models: { speech: true, vad: true, speaker: true } };
  const ai = async (llm) => (await buildSetup({ ...base, llm })).items.find((i) => i.id === 'ai');
  const builtin = { supported: true, installed: false, id: 'qwen3-4b-instruct-2507', sizeMB: 2400 };
  assert.equal((await ai({ provider: 'builtin', baseUrl: 'http://127.0.0.1:11437/v1', reachable: true, builtin: { ...builtin, installed: true } })).status, 'ok');
  const missing = await ai({ provider: 'builtin', baseUrl: 'http://127.0.0.1:11437/v1', reachable: false, builtin });
  assert.equal(missing.status, 'missing');
  assert.equal(missing.fix.action.kind, 'install-text-model');
});

test('app wiring: after the built-in model is downloaded, a fresh install uses it; an install that already has an AI does not change', async (t) => {
  const fs = require('node:fs'); const { tmpDir } = require('./helpers'); const { createApp } = require('../src/server/app');
  const model = { id: 'fake', name: 'Fake', file: 'f.gguf', url: 'http://127.0.0.1:9/f', sizeMB: 1, ramMB: 1, ctx: 2048, license: 'x', sha256: '0'.repeat(64), role: 'main', languages: ['en'], note: '' };
  const make = (ollama) => {
    const dir = tmpDir('wb-adopt-');
    const app = createApp({ dataDir: dir, version: 'test', builtinCatalog: { models: [model], runtime: null }, builtinRuntime: { ollamaAnswers: async () => ollama } });
    t.after(() => { app.close(); fs.rmSync(dir, { recursive: true, force: true }); });
    return app;
  };
  const fresh = make(false), withOllama = make(true);
  const settle = () => new Promise((r) => setTimeout(r, 100));
  fresh.bus.publish('model.installed', { id: 'fake' });
  withOllama.bus.publish('model.installed', { id: 'fake' });
  await settle();
  assert.equal(fresh.settings.get('llm').provider, 'builtin');
  assert.equal(withOllama.settings.get('llm').provider, 'ollama');
  fresh.bus.publish('model.installed', { id: 'silero-vad' });   // a speech model: nothing to do with it
  await settle();
  assert.equal(fresh.settings.get('llm').provider, 'builtin');
});
