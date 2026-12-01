'use strict';
// The provider table (src/llm/providers.js) and what follows from it: settings, request quirks, the router, privacy, quick model.
const test = require('node:test');
const assert = require('node:assert/strict');
const { open } = require('../src/core/db');
const { Bus } = require('../src/core/events');
const { Settings } = require('../src/core/settings');
const { PROVIDERS, getProvider, providerOf, isCli, isCloud } = require('../src/llm/providers');
const { LlmClient } = require('../src/llm/client');
const { createLlm } = require('../src/llm');
const { llmAdvice } = require('../src/llm/advice');
const { LlmScheduler } = require('../src/llm/scheduler');
const { LlmEmbedder } = require('../src/search/embedder');
const { isThisComputer, isLocalUrl } = require('../src/core/policy');
const { startFakeLlm } = require('./fake-llm');

const settings = () => new Settings(open(':memory:'), new Bus());

test('the table: every provider has what the screen and the client read from it', () => {
  const ids = new Set();
  for (const p of PROVIDERS) {
    assert.ok(!ids.has(p.id), `${p.id} twice`); ids.add(p.id);
    assert.ok(['local', 'builtin', 'key', 'subscription'].includes(p.group), p.id);
    assert.ok(['http', 'cli'].includes(p.kind), p.id);
    if (p.kind === 'cli') assert.ok(p.bin && p.installHint && p.loginHint && p.baseUrl === `cli://${p.id}`, p.id);
    if (p.group === 'key') assert.match(p.baseUrl, /^https:\/\//, p.id);
  }
  for (const id of ['ollama', 'openai', 'anthropic', 'openai-api', 'gemini', 'xai', 'openrouter', 'groq', 'claude-code', 'codex', 'gemini-cli']) assert.ok(getProvider(id), id);
  assert.equal(providerOf({ provider: 'nonsense' }).id, 'ollama');
  assert.equal(isCli({ provider: 'codex' }), true);
  assert.equal(isCloud({ provider: 'xai' }), true);
  assert.equal(isCloud({ provider: 'ollama' }), false);
});

test('settings: an unknown provider reads as Ollama, a subscription has no URL or key of its own', () => {
  const s = settings();
  s.update({ llm: { provider: 'something-old' } });
  assert.equal(s.get('llm').provider, 'ollama');
  s.update({ llm: { provider: 'claude-code', apiKey: 'sk-should-not-stay', baseUrl: 'https://elsewhere.example/v1' } });
  assert.equal(s.get('llm').baseUrl, 'cli://claude-code');
  assert.equal(s.get('llm').apiKey, '');
  s.update({ llm: { provider: 'ollama' } });   // back to a server: a cli:// address does not stay behind
  assert.ok(!/^cli:/.test(s.get('llm').baseUrl));
});

test('privacy: a subscription program counts as leaving this computer, and the managed "local only" rule refuses it', () => {
  assert.equal(isThisComputer('cli://claude-code'), false);
  assert.equal(isLocalUrl('cli://claude-code'), false);
  assert.equal(isThisComputer('https://api.anthropic.com/v1'), false);
  assert.equal(isThisComputer(''), true, 'no AI set: nothing leaves');
});

test('OpenAI\'s reasoning models get max_completion_tokens and no temperature; others keep both quirks off', async () => {
  const fake = await startFakeLlm(() => 'ok');
  try {
    const run = async (provider, model) => { const c = new LlmClient(() => ({ provider, baseUrl: fake.url, model, apiKey: 'k', temperature: 0.2 })); await c.complete([{ role: 'user', content: 'hi' }]); return fake.requests.at(-1); };
    const r5 = await run('openai-api', 'gpt-5-mini');
    assert.equal(r5.max_completion_tokens, 4096); assert.ok(!('max_tokens' in r5)); assert.ok(!('temperature' in r5));
    const r4 = await run('openai-api', 'gpt-4o-mini');
    assert.equal(r4.max_completion_tokens, 4096); assert.equal(r4.temperature, 0.2);
    const rg = await run('groq', 'llama-3.3-70b');
    assert.equal(rg.max_tokens, 4096); assert.equal(rg.temperature, 0.2); assert.ok(!('max_completion_tokens' in rg));
    const ro = await run('ollama', 'llama3.2');
    assert.equal(ro.max_tokens, 4096);
  } finally { await fake.close(); }
});

test('a company\'s cloud asks for a model instead of taking the first one the server lists', async () => {
  const fake = await startFakeLlm(() => 'ok', { models: ['zzz-first', 'good'] });
  try {
    const c = new LlmClient(() => ({ provider: 'anthropic', baseUrl: fake.url, model: '', apiKey: 'k', temperature: 0.2 }));
    await assert.rejects(() => c.complete([{ role: 'user', content: 'hi' }]), (e) => e.code === 'no-model' && /Claude/.test(e.message));
    const local = new LlmClient(() => ({ provider: 'ollama', baseUrl: fake.url, model: '', temperature: 0.2 }));
    assert.equal(await local.complete([{ role: 'user', content: 'hi' }]), 'ok', 'a local server still uses its first model');
  } finally { await fake.close(); }
});

test('the router follows the provider in the settings on every call', async () => {
  const fake = await startFakeLlm(() => 'from the server');
  let cfg = { provider: 'ollama', baseUrl: fake.url, model: 'm', temperature: 0.2 };
  const calls = [];
  const cli = { complete: async () => 'from the program', listModels: async () => ['sonnet'], getConfig: () => cfg, calls };
  try {
    const llm = createLlm(() => cfg, { cli });
    assert.equal(await llm.complete([{ role: 'user', content: 'hi' }]), 'from the server');
    cfg = { ...cfg, provider: 'claude-code', baseUrl: 'cli://claude-code' };
    assert.equal(await llm.complete([{ role: 'user', content: 'hi' }]), 'from the program');
    assert.deepEqual(await llm.listModels(), ['sonnet']);
  } finally { await fake.close(); }
});

test('the queue runs one subscription request at a time', () => {
  const sched = (cfg) => new LlmScheduler({ getConfig: () => cfg });
  assert.equal(sched({ baseUrl: 'cli://claude-code' }).concurrency(), 1);
  assert.equal(sched({ baseUrl: 'https://api.x.ai/v1' }).concurrency(), 2);
  assert.equal(sched({ baseUrl: 'http://127.0.0.1:11434/v1' }).concurrency(), 1);
});

test('quick model: a company that names a small fast model of its own uses it; the main model is left alone', () => {
  const server = { ollama: false, local: false, provider: getProvider('anthropic') };
  const a = llmAdvice({ server, main: 'claude-sonnet-5-5', settings: { llm: { quickModel: 'auto' } } });
  assert.equal(a.quick.pick, 'claude-haiku-5-5');
  assert.equal(a.quick.reason.code, 'provider-quick');
  assert.equal(llmAdvice({ server, main: 'claude-haiku-5-5', settings: { llm: { quickModel: 'auto' } } }).quick.pick, null, 'already the small one');
  assert.equal(llmAdvice({ server, main: 'claude-sonnet-5-5', settings: { llm: { quickModel: 'auto' }, modelChoice: 'suggest' } }).quick.pick, null, 'only suggest: nothing applied');
  assert.equal(llmAdvice({ server: { ollama: false, local: false, provider: getProvider('groq') }, main: 'x', settings: { llm: { quickModel: 'auto' } } }).quick.reason.code, 'manual-only');
});

test('embeddings: a provider that has none uses Ollama on this computer, never the cloud one', () => {
  const emb = (llm) => new LlmEmbedder({ getConfig: () => llm, getModel: () => 'embeddinggemma' });
  assert.equal(emb({ provider: 'anthropic', baseUrl: 'https://api.anthropic.com/v1', apiKey: 'sk' }).target().baseUrl, 'http://127.0.0.1:11434/v1');
  assert.equal(emb({ provider: 'anthropic', baseUrl: 'https://api.anthropic.com/v1', apiKey: 'sk' }).target().apiKey, '', 'the key never goes along');
  assert.equal(emb({ provider: 'claude-code', baseUrl: 'cli://claude-code', apiKey: '' }).target().baseUrl, 'http://127.0.0.1:11434/v1');
  assert.equal(emb({ provider: 'openai-api', baseUrl: 'https://api.openai.com/v1', apiKey: 'sk' }).target().baseUrl, 'https://api.openai.com/v1');
});
