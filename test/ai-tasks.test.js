'use strict';
// Every AI call says which feature asked (task) and how a failed one ended (code), so what a model did at each task can be
// read from the ledger, and a call that was only interrupted is never held against the model.
const test = require('node:test');
const assert = require('node:assert/strict');
const { LlmScheduler } = require('../src/llm/scheduler');
const { AiRuns } = require('../src/audit/ai-runs');
const { open, MIGRATIONS } = require('../src/core/db');

const ask = (q) => [{ role: 'user', content: q }];
const CFG = { baseUrl: 'http://127.0.0.1:11434/v1', model: 'llama3.2' };

test('the scheduler hands the task and a code to the ledger, and does not pass the task on to the client', async () => {
  const runs = [], seen = [];
  const llm = { getConfig: () => CFG, async *stream(m, opts) { seen.push(opts); yield 'ok'; } };
  const s = new LlmScheduler(llm, { concurrency: 1, onRun: (r) => runs.push(r) });
  assert.equal(await s.client('summary').complete(ask('t'), { task: 'title', maxTokens: 40 }), 'ok');
  assert.equal(runs[0].task, 'title');
  assert.equal(runs[0].code, '', 'a call that worked has no code');
  assert.equal('task' in seen[0], false, 'the client never sees it');
  assert.equal(seen[0].maxTokens, 40, 'and the other options still arrive');
  await s.client('chat').complete(ask('q'));
  assert.equal(runs[1].task, '', 'a call with no task is recorded without one');
});

test('a failure says how it ended: its own code, "aborted" for a cancel, "error" otherwise', async () => {
  const runs = [];
  const fail = (e) => ({ getConfig: () => CFG, async *stream() { throw e; } });
  const cutoff = Object.assign(new Error('cut off while thinking'), { code: 'thinking-cutoff' });
  for (const [e, expected] of [[cutoff, 'thinking-cutoff'], [new Error('server down'), 'error']]) {
    const s = new LlmScheduler(fail(e), { concurrency: 1, onRun: (r) => runs.push(r) });
    await assert.rejects(s.client('background').complete(ask('x'), { task: 'insights' }));
    assert.equal(runs.at(-1).ok, false);
    assert.equal(runs.at(-1).code, expected);
    assert.equal(runs.at(-1).task, 'insights');
  }
  const ctl = new AbortController();
  const abortable = { getConfig: () => CFG, async *stream(m, { signal }) { await new Promise((r, rej) => { signal.addEventListener('abort', () => rej(Object.assign(new Error('aborted'), { name: 'AbortError' }))); setImmediate(() => ctl.abort()); }); yield 'x'; } };
  const s = new LlmScheduler(abortable, { concurrency: 1, onRun: (r) => runs.push(r) });
  await assert.rejects(s.client('chat').complete(ask('x'), { task: 'chat', signal: ctl.signal }));
  assert.equal(runs.at(-1).code, 'aborted');
});

test('a call paused for the live assistant and asked again is marked "preempted", not counted as a failure of the model', async () => {
  const runs = [];
  let started = 0, release;
  const gate = new Promise((r) => { release = r; });
  const llm = {
    getConfig: () => CFG,
    async *stream(m, { signal }) {
      started++;
      if (started === 1) { await new Promise((res, rej) => { signal.addEventListener('abort', () => rej(Object.assign(new Error('x'), { name: 'AbortError' }))); gate.then(res); }); }
      yield 'done';
    },
  };
  const s = new LlmScheduler(llm, { concurrency: 1, onRun: (r) => runs.push(r) });
  const background = s.client('background').complete(ask('insights'), { task: 'insights' });
  await new Promise((r) => setImmediate(r)); await new Promise((r) => setImmediate(r));
  const assistant = s.client('assistant').complete(ask('q'), { task: 'assistant' });
  assert.equal(await assistant, 'done');
  assert.equal(await background, 'done', 'and the paused one finished after being asked again');
  const first = runs.find((r) => r.task === 'insights' && !r.ok);
  assert.ok(first, 'the interrupted attempt is in the ledger');
  assert.equal(first.code, 'preempted');
  release();
});

test('the ledger keeps the task and the code, and says how each model did at each task without counting interruptions', () => {
  const db = open(':memory:');
  let t = Date.now();
  const runs = new AiRuns(db, { now: () => t });
  const rec = (o) => runs.record({ lane: 'summary', config: CFG, messages: ask('x'.repeat(100)), charsOut: 10, ms: 1000, ...o });
  rec({ task: 'title', ms: 800 });
  rec({ task: 'title', ms: 1200 });
  rec({ task: 'title', ms: 50000, ok: false, error: 'Paused for the live assistant; asked again.', code: 'preempted' });
  rec({ task: 'title', ms: 10, ok: false, error: 'cancelled', code: 'aborted' });
  rec({ task: 'insights', ms: 4000, ok: false, error: 'cut', code: 'thinking-cutoff', config: { ...CFG, model: 'qwen3' } });
  rec({ task: '', ms: 100 });
  const list = runs.list();
  assert.equal(list.find((r) => r.code === 'preempted').task, 'title');
  assert.equal(list.length, 6);
  const stats = runs.stats();
  const title = stats.find((x) => x.task === 'title' && x.model === 'llama3.2');
  assert.equal(title.runs, 2, 'the paused and the cancelled attempt are not runs of the model');
  assert.equal(title.failed, 0);
  assert.equal(title.avgMs, 1000);
  const insights = stats.find((x) => x.task === 'insights');
  assert.equal(insights.model, 'qwen3');
  assert.equal(insights.cutoffs, 1, 'a model that gets cut off while thinking is on record');
  assert.equal(stats.some((x) => x.task === ''), false, 'calls with no task are not part of the per-task view');
  t += 40 * 86_400_000;
  assert.equal(runs.stats(30).length, 0, 'only the days asked for');
});

test('migration 35 adds the two columns and leaves existing rows with them empty', () => {
  assert.ok(MIGRATIONS.length >= 35);
  const db = open(':memory:');
  const cols = db.prepare('PRAGMA table_info(ai_runs)').all().map((c) => c.name);
  assert.ok(cols.includes('task') && cols.includes('code'));
  db.prepare("INSERT INTO ai_runs (at, lane, model, host, local, chars_in, chars_out, ms, ok) VALUES (1, 'chat', 'm', 'h', 1, 1, 1, 1, 1)").run();
  const row = db.prepare('SELECT task, code FROM ai_runs').get();
  assert.deepEqual({ ...row }, { task: '', code: '' });
});
