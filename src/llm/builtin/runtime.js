'use strict';
// Runs the built-in text AI (ADR 0010): the llama.cpp server as a child process on 127.0.0.1. Started by the first request
// (`ensure()`), stopped after the idle time the person chose ("Keep ready", same words as for dictation), and never started
// while the computer is short of memory for it plus the speech engine.
//
// What keeps other things out: it listens on loopback only, on one fixed port (the Settings → AI address has to stay the same),
// and every request needs a secret key that only this app knows (`--api-key`). A web page cannot send that header across sites
// and another program on this computer does not have the key, so a foreign Host or Origin never gets an answer.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const net = require('node:net');
const { spawn } = require('node:child_process');

const DEFAULT_PORT = 11437;                            // Ollama is 11434; the app's own server picks a free port
const KEEP_MS = { always: 0, recent: 10 * 60 * 1000, never: 30 * 1000 };   // as src/dictation/dictation.js
const SPEECH_MB = 2500;                                // what the speech engine and the app need to stay comfortable while recording
const START_TIMEOUT_MS = 120_000;

class TextRuntimeError extends Error { constructor(message, code) { super(message); this.code = code; } }

const portFree = (port) => new Promise((resolve) => {
  const s = net.createServer();
  s.once('error', () => resolve(false));
  s.listen(port, '127.0.0.1', () => s.close(() => resolve(true)));
});

class TextRuntime {
  // textModels: TextModels. settings: the settings store (textAi.keepReady / .model). isRecording: () => true during a recording
  // or dictation (more memory is kept free for the speech engine then). `spawnFn`, `freeMemMB`, `port` exist for tests.
  constructor({ textModels, settings, bus, isRecording = () => false, spawnFn = spawn, freeMemMB = () => os.freemem() / 1048576, port = DEFAULT_PORT, startTimeoutMs = START_TIMEOUT_MS }) {
    Object.assign(this, { textModels, settings, bus, isRecording, spawnFn, freeMemMB, port, startTimeoutMs });
    this.keyFile = path.join(textModels.dir, '.key');
    this.child = null; this.modelId = null; this.want = null; this.starting = null; this.timer = null; this.lastError = null;
  }

  get baseUrl() { return `http://127.0.0.1:${this.port}/v1`; }
  // The secret every request carries. Created once and kept in the data folder (mode 600); not a user setting.
  get apiKey() {
    try { const k = fs.readFileSync(this.keyFile, 'utf8').trim(); if (k) return k; } catch { /* first use */ }
    const k = crypto.randomBytes(24).toString('hex');
    fs.mkdirSync(path.dirname(this.keyFile), { recursive: true });
    fs.writeFileSync(this.keyFile, k + '\n', { mode: 0o600 });
    return k;
  }
  running() { return !!this.child && this.child.exitCode === null && !this.child.killed; }
  status() { return { running: this.running(), model: this.running() ? this.modelId : null, starting: !!this.starting, error: this.lastError }; }
  keepMs() { return KEEP_MS[(this.settings.get('textAi') || {}).keepReady] ?? KEEP_MS.recent; }

  // The memory this model needs, plus what the speech engine keeps while a recording runs. Throws, with the words the person sees.
  checkMemory(entry) {
    const need = entry.ramMB + (this.isRecording() ? SPEECH_MB : 0);
    const free = this.freeMemMB();
    const gb = (mb) => Math.round(mb / 102.4) / 10;
    if (free < need) throw new TextRuntimeError(`Not enough free memory for the built-in AI (${gb(need)} GB needed, ${gb(free)} GB free${this.isRecording() ? ' while recording' : ''}). Try again after the recording, close other programs, or pick a smaller model.`, 'low-memory');
  }

  // Starts the server if it is not running, and resolves { baseUrl, apiKey } once it answers. Concurrent calls share one start.
  // `modelId`: a particular installed model (the quick-task role asks for the small one); the program is restarted on it when another
  // model is running. Nothing asks for a model while the person's main AI is this one (they would swap on every call).
  async ensure(modelId = null) {
    if (modelId && this.running() && this.modelId !== modelId) { await this.starting?.catch(() => {}); this.stop(); }
    if (modelId) this.want = modelId;
    if (!this.running()) {
      this.starting ??= this.start().finally(() => { this.starting = null; });
      await this.starting;
    }
    this.touch();
    return { baseUrl: this.baseUrl, apiKey: this.apiKey };
  }

  async start() {
    this.lastError = null;
    const bin = this.textModels.binPath();
    const id = this.textModels.resolve(this.want || (this.settings.get('textAi') || {}).model || 'auto');
    if (!bin || !id) throw new TextRuntimeError('The built-in AI is not downloaded. Download it in Settings → Models & performance.', 'not-installed');
    const entry = this.textModels.entry(id);
    try {
      this.checkMemory(entry);
      if (!(await portFree(this.port))) throw new TextRuntimeError(`Port ${this.port} on this computer is in use by another program, so the built-in AI cannot start.`, 'port-busy');
      const args = ['-m', this.textModels.modelPath(id), '-c', String(entry.ctx), '--host', '127.0.0.1', '--port', String(this.port),
        '--no-webui', '-np', '1', '--api-key', this.apiKey, '--alias', id];
      const env = { ...process.env, LD_LIBRARY_PATH: [path.dirname(bin), process.env.LD_LIBRARY_PATH].filter(Boolean).join(':') };
      const child = this.spawnFn(bin, args, { stdio: ['ignore', 'ignore', 'pipe'], env, windowsHide: true });
      let tail = '';
      child.stderr?.on('data', (d) => { tail = (tail + d).slice(-2000); });
      child.on('exit', (code) => {
        if (this.child !== child) return;
        this.child = null; this.modelId = null; clearTimeout(this.timer);
        if (code) this.lastError = `The built-in AI stopped (exit ${code}). ${tail.split('\n').filter(Boolean).slice(-2).join(' ')}`.trim();
        this.bus?.publish('textai.stopped', { code });
      });
      this.child = child; this.modelId = id;
      await this.waitReady(child);
      this.bus?.publish('textai.started', { model: id });
    } catch (e) {
      if (this.child) { this.child.kill(); this.child = null; this.modelId = null; }
      this.lastError = e.message;
      throw e;
    }
  }

  async waitReady(child) {
    const t0 = Date.now();
    for (;;) {
      if (child.exitCode !== null) throw new TextRuntimeError('The built-in AI program stopped while starting.', 'crashed');
      try { if ((await fetch(`http://127.0.0.1:${this.port}/health`, { signal: AbortSignal.timeout(2000) })).ok) return; } catch { /* not listening yet, or still loading the model */ }
      if (Date.now() - t0 > this.startTimeoutMs) throw new TextRuntimeError('The built-in AI did not start in time.', 'timeout');
      await new Promise((r) => setTimeout(r, 100));
    }
  }

  // Each request resets the idle clock; `always` never stops it.
  touch() {
    clearTimeout(this.timer);
    const ms = this.keepMs();
    if (!ms || !this.running()) return;
    this.timer = setTimeout(() => this.stop(), ms);
    this.timer.unref?.();
  }

  stop() {
    clearTimeout(this.timer);
    const c = this.child;
    this.child = null; this.modelId = null;
    if (c && c.exitCode === null) c.kill();
  }

  // The context, in tokens, the running program really uses (its /props), else the one the catalog starts the model with. A request
  // for the size does not start the program. null when no model is installed. Never throws.
  async contextLength() {
    const id = this.modelId || this.textModels.resolve((this.settings.get('textAi') || {}).model || 'auto');
    const catalogCtx = this.textModels.entry(id)?.ctx || null;
    if (!this.running()) return catalogCtx;
    try {
      const r = await fetch(`http://127.0.0.1:${this.port}/props`, { headers: { authorization: `Bearer ${this.apiKey}` }, signal: AbortSignal.timeout(3000) });
      const n = Number((await r.json())?.default_generation_settings?.n_ctx);
      return n > 0 ? n : catalogCtx;
    } catch { return catalogCtx; }
  }

  // Speed on this computer: one short generation. -> { genTps, promptTps, loadMs, ctx, at }; kept next to the model.
  async measure() {
    const t0 = Date.now();
    const wasRunning = this.running();
    const { baseUrl, apiKey } = await this.ensure();
    const loadMs = wasRunning ? 0 : Date.now() - t0;
    const r = await fetch(`${baseUrl}/chat/completions`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${apiKey}` },
      body: JSON.stringify({ messages: [{ role: 'user', content: 'Write a short paragraph about a team meeting that ran late. Plain text.' }], max_tokens: 120, temperature: 0.2 }) });
    const j = await r.json();
    if (!r.ok) throw new Error(j?.error?.message || `the built-in AI answered ${r.status}`);
    const tm = j.timings || {};
    const out = { genTps: Math.round((tm.predicted_per_second || 0) * 10) / 10, promptTps: Math.round((tm.prompt_per_second || 0) * 10) / 10, loadMs, ctx: this.textModels.entry(this.modelId)?.ctx, at: Date.now() };
    if (!(out.genTps > 0)) throw new Error('the built-in AI did not report its speed');
    this.textModels.saveBench(this.modelId, out);
    return { id: this.modelId, ...out };
  }
}

module.exports = { TextRuntime, TextRuntimeError, DEFAULT_PORT, KEEP_MS };
