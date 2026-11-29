'use strict';
// The AI as the person's own subscription (src/llm/cli-client.js): a fake `claude` program stands in for the real one.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { CliLlmClient, toPrompt, findBinary } = require('../src/llm/cli-client');

const FAKE = path.join(__dirname, 'fixtures', 'fake-claude.js');
const cfg = { provider: 'claude-code', baseUrl: 'cli://claude-code', apiKey: '', model: '', temperature: 0.2 };
const make = (c = cfg) => new CliLlmClient(() => c, { find: () => FAKE, spawnImpl: (bin, args, o) => spawn(process.execPath, [bin, ...args], o) });
const withMode = async (mode, fn, extra = {}) => {
  const old = { ...process.env };
  Object.assign(process.env, { FAKE_MODE: mode, ...extra });
  try { return await fn(); } finally { for (const k of ['FAKE_MODE', ...Object.keys(extra)]) { if (k in old) process.env[k] = old[k]; else delete process.env[k]; } }
};

test('a reply streams in pieces and a <think> block never reaches the caller', () => withMode('ok', async () => {
  const pieces = [];
  let finish = null;
  for await (const d of make().stream([{ role: 'user', content: 'hi' }], { onFinish: (r) => { finish = r; } })) pieces.push(d);
  assert.equal(pieces.join(''), 'Hello world');
  assert.ok(pieces.length > 1, 'in pieces');
  assert.equal(finish, 'stop');
  assert.equal(await make().complete([{ role: 'user', content: 'hi' }]), 'Hello world');
}));

test('the program is run with its tools off, in an empty folder, the system prompt in a file and the prompt on standard input', () => withMode('echo', async () => {
  const reply = JSON.parse(await make().complete([{ role: 'system', content: 'Be brief.' }, { role: 'user', content: 'Summarise this.' }], { model: 'haiku' }));
  const a = reply.args;
  assert.equal(a[a.indexOf('--tools') + 1], '', 'no tools');
  assert.ok(a.includes('--strict-mcp-config') && a.includes('--no-session-persistence') && a.includes('--disable-slash-commands'));
  assert.equal(a[a.indexOf('--model') + 1], 'haiku');
  assert.equal(reply.stdin, 'Summarise this.');
  assert.equal(reply.system, 'Be brief.');
  assert.deepEqual(reply.files, ['system.txt'], 'nothing in the folder but the system prompt');
  assert.ok(!fs.existsSync(reply.cwd), 'the folder is removed afterwards');
}));

test('a sign-in problem and a missing program are said plainly', async () => {
  await withMode('login', async () => {
    await assert.rejects(() => make().complete([{ role: 'user', content: 'hi' }]), (e) => e.code === 'unauthorized' && /run `claude`/.test(e.message));
  });
  const none = new CliLlmClient(() => cfg, { find: () => null });
  await assert.rejects(() => none.complete([{ role: 'user', content: 'hi' }]), (e) => e.code === 'not-installed' && /npm install -g @anthropic-ai\/claude-code/.test(e.message));
  assert.equal((await none.test()).ok, false);
  assert.equal(none.status().installed, false);
});

test('cancelling ends the program', () => withMode('slow', async () => {
  const pidFile = path.join(os.tmpdir(), `fake-claude-${process.pid}.pid`);
  process.env.FAKE_PID = pidFile;
  const ctl = new AbortController();
  const it = make().stream([{ role: 'user', content: 'hi' }], { signal: ctl.signal })[Symbol.asyncIterator]();
  assert.equal((await it.next()).value, 'first ');
  ctl.abort();
  await assert.rejects(() => it.next(), (e) => e.name === 'AbortError');
  const pid = Number(fs.readFileSync(pidFile, 'utf8'));
  await new Promise((r) => setTimeout(r, 200));
  assert.throws(() => process.kill(pid, 0), 'the process is gone');
  fs.rmSync(pidFile, { force: true });
}));

test('a program that stops sending is stopped', () => withMode('slow', async () => {
  await assert.rejects(async () => { for await (const d of make().stream([{ role: 'user', content: 'hi' }], { idleMs: 300 })) void d; }, (e) => e.code === 'timeout');
}));

test('messages become one prompt: a single question as it is, a longer exchange turn by turn; images are refused', () => {
  assert.deepEqual(toPrompt([{ role: 'system', content: 'S' }, { role: 'user', content: 'Q' }]), { system: 'S', prompt: 'Q' });
  assert.equal(toPrompt([{ role: 'user', content: 'a' }, { role: 'assistant', content: 'b' }, { role: 'user', content: 'c' }]).prompt, 'User:\na\n\nAssistant:\nb\n\nUser:\nc\n\nAssistant:');
  assert.throws(() => toPrompt([{ role: 'user', content: [{ type: 'text', text: 'x' }, { type: 'image_url', image_url: { url: 'data:' } }] }]), (e) => e.code === 'unsupported');
});

test('findBinary looks in the folders given, and says null when the program is not there', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fb-'));
  const exe = path.join(dir, process.platform === 'win32' ? 'tool.exe' : 'tool');
  fs.writeFileSync(exe, '#!/bin/sh\n', { mode: 0o755 });
  assert.equal(findBinary('tool', { dirs: [dir] }), exe);
  assert.equal(findBinary('nothing-here', { dirs: [dir] }), null);
  fs.rmSync(dir, { recursive: true, force: true });
});
