'use strict';
// A quick text model for the small jobs (title, term card, rule, ordering excerpts): chosen only when it is safe, explained, and
// never in the way of the live assistant. Pure decisions, then the scheduler and the client with fakes. No server is contacted.
const test = require('node:test');
const assert = require('node:assert/strict');
const { llmAdvice, quickFor, QUICK_TASKS } = require('../src/llm/advice');
const { LlmScheduler } = require('../src/llm/scheduler');
const { LlmClient } = require('../src/llm/client');

const M = (name, sizeMB, extra = {}) => ({ name, sizeMB, params: '', quant: '', family: '', embedding: false, ...extra });
const LOCAL = { ollama: true, local: true };
const MODELS = [M('llama3.1:8b', 4900), M('llama3.2:3b', 2000), M('llama3.2:1b', 1300), M('nomic-embed-text', 270, { embedding: true }), M('qwen3:30b', 18000)];
const base = (over = {}) => ({ server: LOCAL, main: 'llama3.1:8b', models: MODELS, stats: [], settings: { llm: { quickModel: 'auto' } }, ...over });

test('the largest model that is at most half the main one wins, and the reason says the numbers', () => {
  const a = llmAdvice(base());
  assert.equal(a.quick.pick, 'llama3.2:3b', '2000 MB is at most half of 4900 MB; the 18 GB one and the embedding model are out');
  assert.equal(a.quick.source, 'auto');
  assert.deepEqual(a.quick.reason, { code: 'smaller', quick: 'llama3.2:3b', quickMB: 2000, main: 'llama3.1:8b', mainMB: 4900 });
  assert.equal(a.candidates.find((c) => c.name === 'llama3.2:1b').verdict, 'ok');
  assert.equal(a.candidates.find((c) => c.name === 'qwen3:30b').why.code, 'not-much-smaller');
  assert.equal(a.quick.differs, false);
});

test('an embedding model is never a candidate', () => {
  const a = llmAdvice(base({ models: [M('llama3.1:8b', 4900), M('nomic-embed-text', 270, { embedding: true }), M('mxbai-embed-large', 670, { embedding: true })] }));
  assert.equal(a.quick.pick, null);
  assert.equal(a.quick.reason.code, 'one-model', 'nothing suitable: one model for everything, and it says so');
  assert.ok(a.candidates.every((c) => c.why.code === 'embedding-model'));
});

test('a model that was cut off while thinking is never a candidate', () => {
  const a = llmAdvice(base({ stats: [{ task: 'title', model: 'llama3.2:3b', runs: 5, failed: 2, cutoffs: 2, avgMs: 900 }] }));
  assert.equal(a.quick.pick, 'llama3.2:1b', 'the next one down');
  assert.equal(a.candidates.find((c) => c.name === 'llama3.2:3b').why.code, 'thinking-cutoff');
});

test('only an Ollama server on this computer is judged; anything else is left to the person, silently and with a reason', () => {
  for (const server of [{ ollama: false, local: true }, { ollama: true, local: false }, { ollama: false, local: false }]) {
    const a = llmAdvice(base({ server }));
    assert.equal(a.quick.pick, null);
    assert.equal(a.quick.reason.code, 'manual-only');
  }
  assert.equal(llmAdvice(base({ models: null })).quick.reason.code, 'cannot-list');
});

test('without a main model chosen (an empty setting means "the server\'s first") nothing is guessed', () => {
  const a = llmAdvice(base({ main: '' }));
  assert.equal(a.quick.pick, null);
  assert.equal(a.quick.reason.code, 'no-main-model');
  assert.equal(llmAdvice(base({ main: 'not-on-the-server' })).quick.reason.code, 'main-unknown');
});

test('a choice by hand wins: a name, or "" for the main model on everything; "only suggest" applies nothing by itself', () => {
  assert.equal(llmAdvice(base({ settings: { llm: { quickModel: 'qwen3:30b' } } })).quick.pick, 'qwen3:30b', 'even one the adviser would not pick');
  assert.equal(llmAdvice(base({ settings: { llm: { quickModel: 'qwen3:30b' } } })).quick.source, 'manual');
  const same = llmAdvice(base({ settings: { llm: { quickModel: '' } } }));
  assert.equal(same.quick.pick, null);
  assert.equal(same.quick.reason.code, 'same-as-main');
  const suggest = llmAdvice(base({ settings: { modelChoice: 'suggest', llm: { quickModel: 'auto' } } }));
  assert.equal(suggest.quick.pick, null, 'not applied');
  assert.equal(suggest.quick.auto, 'llama3.2:3b', 'but shown');
  assert.equal(suggest.quick.differs, true, 'so the page can offer to apply it');
  assert.equal(suggest.quick.source, 'suggest');
});

test('only the four small tasks ever use a quick model', () => {
  assert.deepEqual(QUICK_TASKS, ['title', 'term-card', 'rules', 'rerank']);
  const a = llmAdvice(base());
  for (const t of QUICK_TASKS) assert.equal(quickFor(t, a), 'llama3.2:3b');
  for (const t of ['enhance', 'chat', 'insights', 'decisions', 'assistant', 'assistant-answer', 'live-summary', 'translation', 'speaker-names', 'vision', 'meeting-brief', 'reply-draft', 'topic-brief', '']) assert.equal(quickFor(t, a), null, `${t} stays on the main model`);
  assert.equal(quickFor('title', null), null);
});

// ---- the scheduler ----
const ask = (q) => [{ role: 'user', content: q }];
function recorder(over = {}) {
  const calls = [];
  return { calls, getConfig: () => ({ baseUrl: 'http://127.0.0.1:11434/v1', model: 'llama3.1:8b' }), async *stream(m, opts) { calls.push(opts.model || '(main)'); if (over.fail?.(opts)) throw over.fail(opts); opts.onModel?.(opts.model || 'llama3.1:8b'); yield 'ok'; } };
}

test('scheduler: a quick task runs on the quick model, everything else on the main one, and the ledger says which', async () => {
  const llm = recorder(), runs = [];
  const s = new LlmScheduler(llm, { concurrency: 1, onRun: (r) => runs.push(r), modelFor: (task) => quickFor(task, llmAdvice(base())) });
  await s.client('summary').complete(ask('t'), { task: 'title' });
  await s.client('summary').complete(ask('t'), { task: 'enhance' });
  await s.client('chat').complete(ask('t'));
  assert.deepEqual(llm.calls, ['llama3.2:3b', '(main)', '(main)']);
  assert.equal(runs[0].config.model, 'llama3.2:3b');
  assert.equal(runs[1].config.model, 'llama3.1:8b');
});

test('scheduler: while the live assistant holds the queue, a quick task runs on the main model (no model swap behind a live answer)', async () => {
  const llm = recorder();
  const s = new LlmScheduler(llm, { concurrency: 1, modelFor: () => 'llama3.2:3b' });
  const release = s.hold();
  await s.client('summary').complete(ask('t'), { task: 'title', live: true });
  release();
  await s.client('summary').complete(ask('t'), { task: 'title' });
  assert.deepEqual(llm.calls, ['(main)', 'llama3.2:3b']);
});

test('scheduler: a quick model the server does not have is dropped once: the call is asked again on the main model', async () => {
  const gone = Object.assign(new Error('model not found'), { status: 404 });
  const llm = recorder({ fail: (o) => (o.model ? gone : null) }), runs = [];
  const s = new LlmScheduler(llm, { concurrency: 1, onRun: (r) => runs.push(r), modelFor: () => 'removed:model' });
  assert.equal(await s.client('summary').complete(ask('t'), { task: 'title' }), 'ok');
  assert.deepEqual(llm.calls, ['removed:model', '(main)']);
  assert.equal(runs[0].ok, false);
  assert.equal(runs[0].code, 'quick-missing');
  assert.equal(runs[1].ok, true);
  const main404 = recorder({ fail: () => gone });
  const s2 = new LlmScheduler(main404, { concurrency: 1 });
  await assert.rejects(s2.client('summary').complete(ask('t'), { task: 'title' }), /not found/, 'a 404 from the main model is a real error');
});

test('scheduler: no hook, or a hook that throws or answers null, means the main model; a model asked for by the caller is kept', async () => {
  const llm = recorder();
  const none = new LlmScheduler(llm, { concurrency: 1 });
  await none.client('summary').complete(ask('t'), { task: 'title' });
  const throws = new LlmScheduler(llm, { concurrency: 1, modelFor: () => { throw new Error('x'); } });
  await throws.client('summary').complete(ask('t'), { task: 'title' });
  const nulls = new LlmScheduler(llm, { concurrency: 1, modelFor: () => null });
  await nulls.client('summary').complete(ask('t'), { task: 'title' });
  const own = new LlmScheduler(llm, { concurrency: 1, modelFor: () => 'quick' });
  await own.client('summary').complete(ask('t'), { task: 'title', model: 'mine' });
  assert.deepEqual(llm.calls, ['(main)', '(main)', '(main)', 'mine']);
});

// ---- the client ----
const json = (body, ok = true) => ({ ok, status: ok ? 200 : 500, json: async () => body });
const ollamaCfg = { provider: 'ollama', baseUrl: 'http://127.0.0.1:11434/v1', model: 'llama3.1:8b', apiKey: '' };

test('client: describeModels lists what an Ollama server has, marks the embedding models, and caches the answer', async () => {
  let asked = 0;
  const fetch = async (url) => {
    asked++;
    assert.equal(url, 'http://127.0.0.1:11434/api/tags');
    return json({ models: [
      { name: 'llama3.1:8b', size: 4_900_000_000, details: { parameter_size: '8B', quantization_level: 'Q4_K_M', family: 'llama' } },
      { name: 'nomic-embed-text:latest', size: 274_000_000, details: { family: 'nomic-bert' } },
      { name: 'weird', size: 0, details: {} },
    ] });
  };
  const c = new LlmClient(() => ollamaCfg, { fetchImpl: fetch });
  const list = await c.describeModels();
  assert.equal(list[0].sizeMB, Math.round(4_900_000_000 / 1048576));
  assert.equal(list[0].params, '8B');
  assert.equal(list[0].embedding, false);
  assert.equal(list[1].embedding, true);
  assert.equal(list[2].sizeMB, null, 'unknown size is said, not made up');
  await c.describeModels();
  assert.equal(asked, 1, 'asked once for a minute');
});

test('client: another kind of server, or a failure, gives null and never throws', async () => {
  const other = new LlmClient(() => ({ provider: 'openai', baseUrl: 'https://api.example.com/v1', model: 'm', apiKey: 'k' }), { fetchImpl: async () => { throw new Error('no network call for this'); } });
  assert.equal(await other.describeModels(), null);
  const down = new LlmClient(() => ollamaCfg, { fetchImpl: async () => { throw new Error('refused'); } });
  assert.equal(await down.describeModels(), null);
  const bad = new LlmClient(() => ollamaCfg, { fetchImpl: async () => json({}, false) });
  assert.equal(await bad.describeModels(), null);
});

test('client: a model asked for in the call is the one sent to the server, not the one in the settings', async () => {
  const sent = [];
  const fetch = async (url, init) => {
    sent.push(JSON.parse(init.body).model);
    return { ok: true, status: 200, headers: { get: () => 'text/event-stream' }, body: new ReadableStream({ start(c) { const e = new TextEncoder(); c.enqueue(e.encode('data: {"choices":[{"delta":{"content":"hi"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n')); c.close(); } }) };
  };
  const c = new LlmClient(() => ollamaCfg, { fetchImpl: fetch });
  let seen = '';
  for await (const d of c.stream(ask('x'), { model: 'llama3.2:3b', onModel: (m) => { seen = m; } })) void d;
  for await (const d of c.stream(ask('x'))) void d;
  assert.deepEqual(sent, ['llama3.2:3b', 'llama3.1:8b']);
  assert.equal(seen, 'llama3.2:3b');
});
