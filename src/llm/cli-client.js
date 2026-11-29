'use strict';
// The AI as the person's own subscription (Claude, ChatGPT, Gemini): the company's command-line program, installed and signed in on
// this computer, is run once per request. Same surface as LlmClient (src/llm/client.js), so the scheduler and every feature take it
// unchanged. A plan is not an API key: the program holds the sign-in, this app never sees it.
//
// What is sent: the prompt on the program's standard input, and the system prompt in a file inside a fresh empty folder where the
// program runs (so it finds no project to read). The program is started with its tools off wherever it has the option: it must only
// answer, never read files or run commands on behalf of text found in a transcript.
//
// Verified against the real program: Claude Code (stream-json). Codex and Gemini CLI follow their documented non-interactive modes
// (plain text on standard output) and have not been run here.

const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { LlmError, ThinkFilter, IDLE_MS, FIRST_BYTE_MS } = require('./client');
const { providerOf } = require('./providers');

// The programs' own folders: an app started from the menu has a short PATH that lacks them.
function searchDirs(env = process.env) {
  const home = os.homedir();
  const dirs = String(env.PATH || '').split(path.delimiter).filter(Boolean);
  dirs.push(path.join(home, '.local', 'bin'), '/usr/local/bin', '/opt/homebrew/bin', path.join(home, '.npm-global', 'bin'), path.join(home, '.bun', 'bin'), path.join(home, '.volta', 'bin'), path.join(home, '.claude', 'local'));
  if (env.APPDATA) dirs.push(path.join(env.APPDATA, 'npm'));
  return [...new Set(dirs)];
}

// The full path of a program, or null when it is not installed.
function findBinary(name, { env = process.env, dirs = searchDirs(env) } = {}) {
  const exts = process.platform === 'win32' ? ['.cmd', '.exe', '.bat', ''] : [''];
  for (const d of dirs) for (const e of exts) {
    const p = path.join(d, name + e);
    try { if (fs.statSync(p).isFile()) { fs.accessSync(p, fs.constants.X_OK); return p; } } catch { /* not here */ }
  }
  return null;
}

// How each program is run. args(): the command line (never the prompt: that goes on standard input). parse: how its output reads.
const TOOLS = {
  'claude-code': {
    parse: 'claude',
    args: ({ model, systemFile }) => ['-p', '--output-format', 'stream-json', '--verbose', '--include-partial-messages', '--tools', '', '--strict-mcp-config', '--mcp-config', '{"mcpServers":{}}', '--no-session-persistence', '--disable-slash-commands', '--setting-sources', '', '--system-prompt-file', systemFile, ...(model ? ['--model', model] : [])],
  },
  codex: {
    parse: 'text', systemInPrompt: true,
    args: ({ model }) => ['exec', '--skip-git-repo-check', '--sandbox', 'read-only', ...(model ? ['--model', model] : []), '-'],
  },
  'gemini-cli': {
    parse: 'text', systemInPrompt: true,
    args: ({ model }) => ['-p', 'Follow the instructions in the input.', ...(model ? ['--model', model] : [])],   // the whole prompt is on standard input, which Gemini CLI reads as the input to -p
  },
};

const textOf = (content) => (typeof content === 'string' ? content : Array.isArray(content) ? content.filter((p) => p?.type === 'text').map((p) => p.text).join('\n') : '');
const hasImage = (content) => Array.isArray(content) && content.some((p) => p && p.type !== 'text');

// messages -> { system, prompt }. One user message is sent as it is; a longer exchange is written out turn by turn.
function toPrompt(messages) {
  const system = [], turns = [];
  for (const m of messages) {
    if (hasImage(m.content)) throw new LlmError('This needs an AI that can read images. Your subscription program only reads text here: pick another AI in Settings → AI.', { code: 'unsupported' });
    const text = textOf(m.content);
    if (m.role === 'system') system.push(text); else turns.push({ role: m.role === 'assistant' ? 'assistant' : 'user', text });
  }
  if (turns.length === 1 && turns[0].role === 'user') return { system: system.join('\n\n'), prompt: turns[0].text };
  const prompt = `${turns.map((t) => `${t.role === 'user' ? 'User' : 'Assistant'}:\n${t.text}`).join('\n\n')}\n\nAssistant:`;
  return { system: system.join('\n\n'), prompt };
}

function explain(provider, text, code) {
  const t = String(text || '');
  if (/not logged in|please run \/?login|log ?in|sign ?in|authenticat|unauthori[sz]ed|credentials|api key/i.test(t)) return new LlmError(`${provider.name} is not signed in on this computer. Open a terminal, run \`${provider.loginHint}\`, sign in, then try again.`, { code: 'unauthorized' });
  if (/rate.?limit|usage limit|quota|limit reached|too many requests|overloaded|credit/i.test(t)) return new LlmError(`Your plan's limit was reached (${t.slice(0, 160)}). Try again later or pick another AI in Settings → AI.`, { code: 'limit' });
  return new LlmError(`${provider.name} failed${code != null ? ` (exit ${code})` : ''}: ${t.slice(0, 300) || 'no message'}`, { code: 'cli' });
}

class CliLlmClient {
  // getConfig: () => settings.llm. opts.spawnImpl / opts.findBinary: for tests.
  constructor(getConfig, { spawnImpl = spawn, find = findBinary } = {}) { this.getConfig = getConfig; this.spawn = spawnImpl; this.find = find; }

  provider() { return providerOf(this.getConfig()); }
  binary() {
    const p = this.provider();
    const bin = this.find(p.bin);
    if (!bin) throw new LlmError(`${p.name} is not installed on this computer. Install it with \`${p.installHint}\`, sign in once (\`${p.loginHint}\`), then try again.`, { code: 'not-installed' });
    return bin;
  }
  // Is the program there? { installed, path } for the settings screen; never starts it.
  status() { const p = this.provider(); const bin = this.find(p.bin); return { id: p.id, installed: !!bin, path: bin || null }; }

  async listModels() { return [...(this.provider().models || [])]; }
  async describeModels() { return null; }
  async contextLength() { return null; }
  async resolveModel(cfg) { return cfg.model || ''; }   // '' = the program's own default model

  async *stream(messages, { signal, model: asked, idleMs = IDLE_MS, firstByteMs = FIRST_BYTE_MS, onStart, onProgress, onFinish, onModel } = {}) {
    onStart?.();
    const cfg = this.getConfig();
    const provider = providerOf(cfg);
    const tool = TOOLS[provider.id];
    if (!tool) throw new LlmError(`${provider.name} is not supported.`, { code: 'not-configured' });
    const bin = this.binary();
    const model = asked || cfg.model || '';
    try { onModel?.(model || provider.id); } catch { /* a caller's hook */ }
    const { system, prompt } = toPrompt(messages);
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'undertalk-cli-'));
    const systemFile = path.join(dir, 'system.txt');
    let child, timer = null, timedOut = 0, stderr = '', onAbort = null;
    const filter = new ThinkFilter();
    let yielded = false, finish = null;
    try {
      let input = prompt;
      if (tool.systemInPrompt && system) input = `${system}\n\n${prompt}`;
      else fs.writeFileSync(systemFile, system || 'You are a helpful assistant.');
      const args = tool.args({ model, systemFile });
      child = this.spawn(bin, args, { cwd: dir, stdio: ['pipe', 'pipe', 'pipe'], env: { ...process.env, NO_COLOR: '1' }, shell: process.platform === 'win32' && /\.(cmd|bat)$/i.test(bin), windowsHide: true });
      const exited = new Promise((resolve) => { child.once('close', (code) => resolve(code)); child.once('error', (e) => resolve(e)); });
      const kill = () => { try { child.kill('SIGTERM'); } catch { /* gone */ } setTimeout(() => { try { child.kill('SIGKILL'); } catch { /* gone */ } }, 3000).unref?.(); };
      onAbort = () => kill();
      if (signal?.aborted) onAbort(); else signal?.addEventListener('abort', onAbort, { once: true });
      const arm = (ms) => { clearTimeout(timer); timer = setTimeout(() => { timedOut = ms; kill(); }, ms); timer.unref?.(); };
      child.stderr.on('data', (d) => { stderr = (stderr + d).slice(-4000); });
      child.stdin.on('error', () => { /* the program ended before reading it all: its exit says why */ });
      child.stdin.end(input);
      arm(firstByteMs);

      const decoder = new TextDecoder();
      let buf = '', resultError = null, resultText = null;
      const lines = [];   // text pieces found in what the program printed, in order
      const take = (piece) => { const t = filter.push(piece); if (t && (yielded || t.trim())) lines.push(t); };
      for await (const chunk of child.stdout) {
        arm(idleMs);
        try { onProgress?.(); } catch { /* a caller's hook */ }
        if (tool.parse === 'text') { take(decoder.decode(chunk, { stream: true })); }
        else {
          buf += decoder.decode(chunk, { stream: true });
          let nl;
          while ((nl = buf.indexOf('\n')) >= 0) {
            const line = buf.slice(0, nl).trim(); buf = buf.slice(nl + 1);
            if (!line.startsWith('{')) continue;
            let j; try { j = JSON.parse(line); } catch { continue; }
            if (j.type === 'stream_event' && j.event?.type === 'content_block_delta' && j.event.delta?.type === 'text_delta') take(j.event.delta.text || '');
            else if (j.type === 'stream_event' && j.event?.type === 'message_delta' && j.event.delta?.stop_reason) finish = j.event.delta.stop_reason === 'max_tokens' ? 'length' : 'stop';
            else if (j.type === 'result') { if (j.is_error) resultError = j.result || j.subtype || 'error'; else resultText = typeof j.result === 'string' ? j.result : null; }
          }
        }
        while (lines.length) { yielded = true; yield lines.shift(); }
      }
      clearTimeout(timer);
      const tail = filter.flush();
      if (tail.trim() || (yielded && tail)) { yielded = true; yield tail; }
      const code = await exited;
      if (code instanceof Error) {
        throw code.code === 'ENOENT' ? new LlmError(`${provider.name} could not be started (${bin}).`, { code: 'not-installed' }) : explain(provider, code.message);
      }
      if (signal?.aborted) { const e = new Error('Aborted'); e.name = 'AbortError'; throw e; }
      if (timedOut) throw new LlmError(`${provider.name} stopped answering: nothing for ${Math.round(timedOut / 1000)} s, so the request was stopped.`, { code: 'timeout' });
      if (resultError) throw explain(provider, resultError);
      if (code !== 0 && !yielded) throw explain(provider, stderr, code);
      if (!yielded && resultText) { yielded = true; yield resultText; }   // a program that printed only its final answer
      if (!yielded) throw explain(provider, stderr || 'The reply was empty.', code);
      try { onFinish?.(finish || 'stop'); } catch { /* a caller's hook */ }
    } finally {
      clearTimeout(timer);
      if (onAbort) signal?.removeEventListener('abort', onAbort);
      if (child && child.exitCode == null && child.signalCode == null) { try { child.kill('SIGKILL'); } catch { /* gone */ } }
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }

  async complete(messages, opts) {
    let out = '';
    for await (const d of this.stream(messages, opts)) out += d;
    return out.trim();
  }

  async test() {
    const cfg = this.getConfig();
    const p = providerOf(cfg);
    try {
      this.binary();
      const reply = await this.complete([{ role: 'user', content: 'Reply with the single word: ok' }], { reasoning: 'off' });
      return { ok: true, model: cfg.model || p.name, models: await this.listModels(), reply: reply.slice(0, 40) };
    } catch (e) {
      return { ok: false, error: e.message, code: e.code };
    }
  }
}

module.exports = { CliLlmClient, findBinary, searchDirs, toPrompt, TOOLS };
