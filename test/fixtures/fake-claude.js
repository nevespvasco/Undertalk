'use strict';
// A stand-in for the `claude` program: reads the prompt on standard input and prints what `claude -p --output-format stream-json`
// prints. FAKE_MODE: ok | login | slow | echo.  FAKE_PID: a file to write this process's id to.
const fs = require('node:fs');
const mode = process.env.FAKE_MODE || 'ok';
if (process.env.FAKE_PID) fs.writeFileSync(process.env.FAKE_PID, String(process.pid));
let input = '';
process.stdin.on('data', (d) => { input += d; });
process.stdin.on('end', () => {
  const out = (o) => process.stdout.write(`${JSON.stringify(o)}\n`);
  const delta = (text) => out({ type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } } });
  out({ type: 'system', subtype: 'init' });
  if (mode === 'login') return out({ type: 'result', subtype: 'success', is_error: true, result: 'Not logged in · Please run /login' });
  if (mode === 'slow') { delta('first '); return setInterval(() => {}, 1000); }
  if (mode === 'echo') {
    const a = process.argv.slice(2), at = a.indexOf('--system-prompt-file');
    const text = JSON.stringify({ args: a, stdin: input, system: at >= 0 ? fs.readFileSync(a[at + 1], 'utf8') : null, cwd: process.cwd(), files: fs.readdirSync(process.cwd()) });
    delta(text);
    return out({ type: 'result', subtype: 'success', is_error: false, result: text });
  }
  delta('Hel'); delta('lo <think>hid'); delta('den</think> wor'); delta('ld');
  out({ type: 'stream_event', event: { type: 'message_delta', delta: { stop_reason: 'end_turn' } } });
  out({ type: 'result', subtype: 'success', is_error: false, result: 'Hello world' });
});
