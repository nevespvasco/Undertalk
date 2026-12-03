'use strict';
// xAI Responses client (src/agents/xai-responses.js): request shape, tool calls, citations, cost, error mapping.
// Never talks to the real service: fetch is faked.
const test = require('node:test');
const assert = require('node:assert/strict');
const { XaiResponses, XaiError } = require('../src/agents/xai-responses');

const reply = (body, status = 200) => ({ ok: status >= 200 && status < 300, status, json: async () => body, text: async () => JSON.stringify(body) });
const fake = (...replies) => { const calls = []; const f = async (url, opts) => { calls.push({ url, opts, body: JSON.parse(opts.body) }); return replies.shift(); }; f.calls = calls; return f; };

test('posts to /v1/responses with the key, model, store and flat tool shape', async () => {
  const f = fake(reply({ id: 'r1', output: [{ type: 'message', content: [{ type: 'output_text', text: 'Hi' }] }], citations: [], usage: {} }));
  const c = new XaiResponses({ apiKey: 'k', fetchImpl: f });
  const tools = [{ type: 'web_search' }, { type: 'function', name: 'propose_task', description: 'd', parameters: { type: 'object', properties: {} } }];
  const r = await c.respond({ model: 'grok-4.7', input: [{ role: 'user', content: 'hello' }], tools });
  assert.equal(f.calls[0].url, 'https://api.x.ai/v1/responses');
  assert.equal(f.calls[0].opts.headers.Authorization, 'Bearer k');
  assert.equal(f.calls[0].body.model, 'grok-4.7');
  assert.equal(f.calls[0].body.store, true);
  assert.deepEqual(f.calls[0].body.tools, tools);
  assert.equal(f.calls[0].body.previous_response_id, undefined);
  assert.equal(r.id, 'r1');
  assert.equal(r.text, 'Hi');
  assert.deepEqual(r.calls, []);
});

test('returns function calls with parsed arguments and continues with previous_response_id', async () => {
  const f = fake(
    reply({ id: 'r1', output: [{ type: 'function_call', call_id: 'c1', name: 'propose_task', arguments: '{"text":"Send the budget"}' }], usage: {} }),
    reply({ id: 'r2', output: [{ type: 'message', content: [{ type: 'output_text', text: 'Done' }] }], usage: {} }),
  );
  const c = new XaiResponses({ apiKey: 'k', fetchImpl: f });
  const first = await c.respond({ model: 'm', input: [{ role: 'user', content: 'x' }] });
  assert.deepEqual(first.calls, [{ callId: 'c1', name: 'propose_task', args: { text: 'Send the budget' } }]);
  await c.respond({ model: 'm', previousResponseId: first.id, input: [{ type: 'function_call_output', call_id: 'c1', output: 'ok' }] });
  assert.equal(f.calls[1].body.previous_response_id, 'r1');
  assert.deepEqual(f.calls[1].body.input, [{ type: 'function_call_output', call_id: 'c1', output: 'ok' }]);
});

test('bad JSON in function arguments becomes an empty object with a flag, not a crash', async () => {
  const f = fake(reply({ id: 'r1', output: [{ type: 'function_call', call_id: 'c1', name: 'propose_task', arguments: '{oops' }], usage: {} }));
  const r = await new XaiResponses({ apiKey: 'k', fetchImpl: f }).respond({ model: 'm', input: [] });
  assert.deepEqual(r.calls[0].args, {});
  assert.equal(r.calls[0].badArguments, true);
});

test('collects citations (urls) and the cost in dollars from ticks', async () => {
  const f = fake(reply({ id: 'r1', output: [{ type: 'message', content: [{ type: 'output_text', text: 'A' }, { type: 'output_text', text: 'B' }] }], citations: ['https://a.example', 'https://b.example'], usage: { cost_in_usd_ticks: 25_000_000 } }));
  const r = await new XaiResponses({ apiKey: 'k', fetchImpl: f }).respond({ model: 'm', input: [] });
  assert.equal(r.text, 'AB');
  assert.deepEqual(r.citations, ['https://a.example', 'https://b.example']);
  assert.equal(r.costTicks, 25_000_000);
});

test('no key → not-configured, and nothing is sent', async () => {
  const f = fake();
  await assert.rejects(new XaiResponses({ apiKey: '', fetchImpl: f }).respond({ model: 'm', input: [] }), (e) => e instanceof XaiError && e.code === 'not-configured' && e.status === 412);
  assert.equal(f.calls.length, 0);
});

test('maps 401 and 429 and other failures to readable errors with codes', async () => {
  const run = (status, body = { error: 'x' }) => new XaiResponses({ apiKey: 'k', fetchImpl: fake(reply(body, status)) }).respond({ model: 'm', input: [] });
  await assert.rejects(run(401), (e) => e.code === 'bad-key' && e.status === 401);
  await assert.rejects(run(429), (e) => e.code === 'rate-limited' && e.status === 429);
  await assert.rejects(run(500, { error: 'boom' }), (e) => e.code === 'upstream' && /boom/.test(e.message));
});

test('a network failure is an upstream error, not an unhandled rejection', async () => {
  const f = async () => { throw new Error('ECONNRESET'); };
  await assert.rejects(new XaiResponses({ apiKey: 'k', fetchImpl: f }).respond({ model: 'm', input: [] }), (e) => e instanceof XaiError && e.code === 'upstream');
});

test('the key never appears in an error message', async () => {
  const f = fake(reply({ error: 'bad key sk-SECRET' }, 401));
  await assert.rejects(new XaiResponses({ apiKey: 'sk-SECRET', fetchImpl: f }).respond({ model: 'm', input: [] }), (e) => !e.message.includes('sk-SECRET'));
});
