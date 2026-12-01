'use strict';
// Downloads and keeps the built-in text AI (ADR 0010): the llama.cpp server program and one or more GGUF models, under
// <data>/models/text. Resumable (a half-finished file is kept as `.part` and continued with a Range request), checked against
// the SHA-256 pinned in catalog.js before it is used, and removed again with `remove()`, which frees the disk.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { Readable } = require('node:stream');
const { pipeline } = require('node:stream/promises');
const { spawn } = require('node:child_process');
const { TEXT_MODELS, runtimeFor } = require('./catalog');

const sha256File = (file) => new Promise((resolve, reject) => {
  const h = crypto.createHash('sha256');
  fs.createReadStream(file).on('data', (c) => h.update(c)).on('error', reject).on('end', () => resolve(h.digest('hex')));
});

// Fetch `url` into `dest`, continuing `dest + '.part'` if there is one. -> the SHA-256 of the finished file.
async function downloadResumable(url, dest, { signal, onProgress, expectedSha256 } = {}) {
  const part = dest + '.part';
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  let have = fs.existsSync(part) ? fs.statSync(part).size : 0;
  const res = await fetch(url, { signal, redirect: 'follow', headers: have ? { Range: `bytes=${have}-` } : {} });
  if (res.status === 416) { have = 0; fs.rmSync(part, { force: true }); return downloadResumable(url, dest, { signal, onProgress, expectedSha256 }); }   // the part is longer than the file: start over
  if (!res.ok) throw new Error(`download failed (${res.status}) for ${url}`);
  const resumed = res.status === 206;
  if (!resumed) have = 0;                                  // the server ignored the Range: it sends the whole file
  const rest = Number(res.headers.get('content-length')) || 0;
  const total = rest ? have + rest : 0;
  let got = have;
  const out = fs.createWriteStream(part, { flags: resumed ? 'a' : 'w' });
  const body = Readable.fromWeb(res.body);
  body.on('data', (c) => { got += c.length; if (total && onProgress) onProgress(Math.min(0.99, got / total)); });
  await pipeline(body, out);
  const sha = await sha256File(part);
  if (expectedSha256 && sha !== expectedSha256) { fs.rmSync(part, { force: true }); throw new Error(`checksum mismatch: got ${sha}`); }
  fs.renameSync(part, dest);
  return sha;
}

function extract(archive, cwd) {
  return new Promise((resolve, reject) => {
    // bsdtar (macOS, Windows 10+) and GNU tar both read .tar.gz; bsdtar also reads .zip. GNU tar cannot read a zip: Linux ships tar.gz.
    const p = spawn('tar', ['-xf', archive, '-C', cwd], { stdio: ['ignore', 'ignore', 'pipe'] }); // NOSONAR the system tar on PATH, as for the speech models
    let err = '';
    p.stderr.on('data', (d) => { err += d; });
    p.on('error', reject);
    p.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`unpacking failed (${code}): ${err.trim()}`))));
  });
}

function findFile(dir, name) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) { const hit = findFile(p, name); if (hit) return hit; } else if (e.name === name) return p;
  }
  return null;
}

class TextModels {
  // models: the catalog (tests pass fakes). runtime: the server archive for this system (null = none for it).
  constructor(dir, { bus, models = TEXT_MODELS, runtime = runtimeFor() } = {}) {
    this.dir = path.join(dir, 'text');
    Object.assign(this, { bus, catalog: models, runtimeEntry: runtime });
    this.downloads = new Map();   // id -> { progress, abort }; 'runtime' for the server program
    fs.mkdirSync(this.dir, { recursive: true });
  }

  entry(id) { return this.catalog.find((m) => m.id === id) || null; }
  modelPath(id) { const m = this.entry(id); return m ? path.join(this.dir, id, m.file) : null; }
  isInstalled(id) { const p = this.modelPath(id); return !!p && fs.existsSync(p); }
  runtimeDir() { return path.join(this.dir, `runtime-${this.runtimeEntry?.build || 'none'}`); }
  binPath() { const f = path.join(this.runtimeDir(), '.bin'); try { const p = fs.readFileSync(f, 'utf8').trim(); return fs.existsSync(p) ? p : null; } catch { return null; } }
  runtimeInstalled() { return !!this.binPath(); }
  supported() { return !!this.runtimeEntry; }
  installedIds() { return this.catalog.filter((m) => this.isInstalled(m.id)).map((m) => m.id); }
  // the model to run: the one asked for if installed, else the recommended one, else any that is installed
  resolve(pref = 'auto') {
    if (pref !== 'auto') return this.isInstalled(pref) ? pref : null;
    const ids = this.installedIds();
    return (this.catalog.find((m) => m.recommended && ids.includes(m.id)) || this.catalog.find((m) => ids.includes(m.id)))?.id || null;
  }

  // what Setup shows next to the speech models. `measured` is what "Measure on this computer" kept (bench()).
  list() {
    return this.catalog.map((m) => ({
      id: m.id, name: m.name, note: m.note, languages: m.languages, role: m.role, recommended: !!m.recommended,
      sizeMB: m.sizeMB, ramMB: m.ramMB, license: m.license, ctx: m.ctx,
      runtimeMB: this.runtimeInstalled() ? 0 : (this.runtimeEntry?.sizeMB ?? 0),
      installed: this.isInstalled(m.id), supported: this.supported(), measured: this.bench(m.id),
      downloading: this.downloads.get(m.id)?.progress ?? null,
    }));
  }

  bench(id) {
    try { const b = JSON.parse(fs.readFileSync(path.join(this.dir, id, '.bench.json'), 'utf8')); return Number.isFinite(b?.genTps) ? b : null; } catch { return null; }
  }
  saveBench(id, result) {
    if (!this.isInstalled(id)) return false;
    fs.writeFileSync(path.join(this.dir, id, '.bench.json'), JSON.stringify(result));
    return true;
  }

  async installRuntime(ctl) {
    const r = this.runtimeEntry;
    if (!r) throw new Error('The built-in AI has no program for this system yet. Use Ollama or an API key.');
    if (this.runtimeInstalled()) return;
    const dest = this.runtimeDir();
    const tmp = `${dest}.tmp-${process.pid}`;
    try {
      fs.rmSync(tmp, { recursive: true, force: true });
      fs.mkdirSync(tmp, { recursive: true });
      const archive = path.join(this.dir, r.file);
      await downloadResumable(r.url, archive, { signal: ctl.abort.signal, expectedSha256: r.sha256 });
      await extract(archive, tmp);
      fs.rmSync(archive, { force: true });
      const bin = findFile(tmp, r.bin);
      if (!bin) throw new Error(`the archive has no ${r.bin}`);
      fs.rmSync(dest, { recursive: true, force: true });
      fs.renameSync(tmp, dest);
      const final = path.join(dest, path.relative(tmp, bin));
      if (process.platform !== 'win32') fs.chmodSync(final, 0o755);
      fs.writeFileSync(path.join(dest, '.bin'), final + '\n');
    } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
  }

  async install(id) {
    const m = this.entry(id);
    if (!m) throw new Error(`unknown model: ${id}`);
    if (this.downloads.has(id)) throw new Error(`${id} is already downloading`);
    const ctl = { progress: 0, abort: new AbortController(), pending: true };
    this.downloads.set(id, ctl);
    let shown = -1;
    const report = (p) => {
      ctl.progress = p;
      const pct = Math.floor(p * 100);
      if (pct !== shown) { shown = pct; this.bus?.publish('model.progress', { id, progress: p }); }
    };
    try {
      await this.installRuntime(ctl);
      ctl.pending = false;
      const dest = this.modelPath(id);
      await downloadResumable(m.url, dest, { signal: ctl.abort.signal, onProgress: report, expectedSha256: m.sha256 });
      report(1);
      this.bus?.publish('model.installed', { id });
    } finally { this.downloads.delete(id); }
  }

  // Stops a download; what was fetched stays as `.part` and is continued by the next install()
  cancel(id) { this.downloads.get(id)?.abort.abort(); }

  // Deletes the model, and the server program too when no model is left: removing the AI frees all of its disk.
  remove(id) {
    this.cancel(id);
    fs.rmSync(path.join(this.dir, id), { recursive: true, force: true });
    if (!this.installedIds().length && !this.downloads.size) for (const n of fs.readdirSync(this.dir)) if (n.startsWith('runtime-') || /\.(tar\.gz|zip)(\.part)?$/.test(n)) fs.rmSync(path.join(this.dir, n), { recursive: true, force: true });
    this.bus?.publish('model.removed', { id });
  }
}

module.exports = { TextModels, downloadResumable, sha256File };
