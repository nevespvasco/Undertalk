'use strict';
const { PushSource } = require('../audio/source');
const { pcm16ToWav } = require('../audio/pcm');
const { apply } = require('./fixes');
const { PhraseCutter } = require('./phrases');

const MAX_MS = 5 * 60 * 1000;
const MIN_MS = 350;

// Push-to-dictate: toggle() starts listening on the microphone; toggle() again ends it. States: idle -> listening ->
// transcribing -> idle. With "type as I speak" (dictation.live, the default) each phrase is transcribed and typed into the
// focused app as soon as the person pauses (PhraseCutter), so the text appears while they talk; letting go only adds the
// last phrase. Without it, everything is transcribed at the end and pasted at once (or left on the clipboard).
// start() / stop() are the same two steps for a key that is held (keys.js). What is dictated is kept in `history`, the
// corrections the person taught are applied from `fixes`, and `vocabulary()` lists words to listen for (vocabulary.js).
class Dictation {
  constructor({ platform, engine, models, settings, bus, history = null, fixes = null, vocabulary = null, now = Date.now }) {
    Object.assign(this, { platform, engine, models, settings, bus, history, fixes, vocabulary, now });
    this.app = '';
    this.state = 'idle';
    this.source = null;
    this.chunks = [];
    this.startedAt = 0;
    this.timer = null;
    this.session = 0;
  }

  status() { return { state: this.state, rendererCapture: this.platform.capture.mic === 'renderer', holdKey: !!this.platform.keys }; }

  set(state, extra = {}) { this.state = state; this.bus.publish('dictation.state', { state, ...extra }); }

  async toggle() {
    if (this.state === 'listening') return this.finish();
    if (this.state === 'transcribing' || this.starting) return { state: this.starting ? 'starting' : this.state };
    return this.begin();
  }

  // The same as toggle(), for a key held down: nothing happens when already in that state. The key may be let go while the
  // speech engine is still loading (the first time): that is remembered and acted on as soon as listening has begun.
  async start() { return this.state === 'idle' && !this.starting ? this.begin() : { state: this.starting ? 'starting' : this.state }; }
  async stop() {
    if (this.starting) { this.after = 'stop'; return { state: 'starting' }; }
    return this.state === 'listening' ? this.finish() : { state: this.state };
  }

  async begin() {
    if (this.starting) return { state: 'starting' };
    this.starting = true;
    this.after = null;
    try { await this.listen(); } catch (e) { this.starting = false; this.after = null; throw e; }
    this.starting = false;
    const after = this.after;
    this.after = null;
    if (after === 'stop') return this.finish();
    if (after === 'cancel') { this.cancel(); return { state: 'idle' }; }
    return { state: 'listening' };
  }

  async listen() {
    const s = this.settings.all();
    const model = this.models.resolve(s.asrModel);
    if (!model) throw new Error('No speech model is installed. Download one in Settings → Transcription.');
    await this.engine.start(model, { role: 'dictation', vadPath: this.models.vadPath(), threads: s.asrThreads, language: s.asrLanguage });
    const src = this.platform.capture.mic === 'native' ? this.platform.createMicSource({ device: s.micDevice }) : new PushSource();
    this.source = src;
    this.chunks = [];
    const cfg = this.settings.get('dictation') || {};
    const session = ++this.session;
    this.live = cfg.live !== false && cfg.autoPaste !== false ? { cutter: new PhraseCutter(), parts: [], raw: [], queue: Promise.resolve(), typing: true, typed: 0, method: '', clip: undefined, bytes: 0, session } : null;
    src.on('pcm', (b) => {
      this.chunks.push(b);   // kept in live mode too: if no phrase is ever heard (a very quiet mic), the whole take is transcribed at the end
      if (!this.live) return;
      this.live.bytes += b.length;
      for (const phrase of this.live.cutter.push(b)) this.enqueue(phrase);
    });
    src.on('error', (e) => { this.bus.publish('dictation.error', { message: e.message }); this.cancel(); });
    src.start();
    this.startedAt = this.now();
    // which window the words go to: asked in the background, so listening starts at once (finish() waits for it a moment)
    this.app = '';
    this.appAsked = Promise.resolve().then(() => this.platform.activeWindowTitle?.()).then((t) => { this.app = String(t || ''); }, () => {});
    this.timer = setTimeout(() => this.finish().catch(() => {}), MAX_MS);
    this.timer.unref?.();
    this.set('listening');
    if (src instanceof PushSource) this.bus.publish('capture.request', { dictation: true, channels: ['mic'] });
  }

  // Audio from the renderer bridge (macOS/Windows).
  pushPcm(buf) {
    if (this.state === 'listening' && this.source instanceof PushSource) { this.source.push(buf); return true; }
    return false;
  }

  cancel() {
    if (this.starting) { this.after = 'cancel'; return; }
    clearTimeout(this.timer);
    try { this.source?.stop(); } catch { /* ignore */ }
    this.source = null;
    this.chunks = [];
    this.live = null;
    this.session++;
    if (this.state !== 'idle') this.set('idle');
  }

  async finish() {
    if (this.state !== 'listening') return { state: this.state };
    clearTimeout(this.timer);
    const duration = this.now() - this.startedAt;
    this.source.stop();
    this.source = null;
    const pcm = Buffer.concat(this.chunks);
    if (this.live) { this.chunks = []; return this.finishLive(duration, pcm); }
    this.chunks = [];
    if (duration < MIN_MS || pcm.length < 16000 * 2 * 0.2) { this.set('idle'); return { state: 'idle', text: '', skipped: 'too short' }; }
    this.set('transcribing');
    try {
      const cfg = this.settings.get('dictation');
      const raw = tidy(await this.engine.transcribe(pcm, { terms: this.vocabulary?.() || [] }));
      let text = raw;
      if (text && this.fixes) { const r = apply(text, this.fixes.active()); text = r.text; this.fixes.hit(r.used); }
      let paste = null;
      if (text && cfg.autoPaste) paste = await this.platform.paste(text);
      else if (text && this.platform.clipboard?.write) await this.platform.clipboard.write(text);
      let saved = null;
      if (text && this.history && cfg.history !== false) await Promise.race([this.appAsked, new Promise((r) => setTimeout(r, 400).unref?.())]);
      if (text && this.history && cfg.history !== false) {
        try { saved = this.history.add({ text, rawText: raw, durationMs: duration, app: this.app, pasted: !!paste?.ok, pasteMethod: paste?.method || (paste ? '' : 'clipboard') }); } catch (e) { this.bus.publish('dictation.error', { message: `Not saved to the history: ${e.message}` }); }
      }
      this.bus.publish('dictation.result', { text, paste, durationMs: duration, id: saved?.id ?? null });
      return { state: 'idle', text, paste, id: saved?.id ?? null };
    } catch (e) {
      this.bus.publish('dictation.error', { message: e.message });
      throw e;
    } finally {
      this.set('idle');
    }
  }

  // One phrase, in order after the ones before it: transcribe, apply the learned fixes, type it where the focus is.
  enqueue(pcm) {
    const L = this.live;
    if (!L) return;
    L.sent = (L.sent || 0) + 1;
    L.queue = L.queue.then(() => this.typePhrase(L, pcm)).catch((e) => { L.error = e; this.bus.publish('dictation.error', { message: e.message }); });
  }

  async typePhrase(L, pcm) {
    if (L.session !== this.session) return;   // cancelled meanwhile
    const raw = tidy(await this.engine.transcribe(pcm, { terms: this.vocabulary?.() || [] }));
    if (!raw || L.session !== this.session) return;
    let text = raw;
    if (this.fixes) { const r = apply(text, this.fixes.active()); text = r.text; this.fixes.hit(r.used); }
    if (!text) return;
    L.raw.push(raw);
    L.parts.push(text);
    this.bus.publish('dictation.partial', { text: L.parts.join(' ') });
    if (!L.typing) return;
    if (L.clip === undefined) L.clip = this.platform.clipboard?.read ? await this.platform.clipboard.read().catch(() => null) : null;
    const r = await this.platform.paste((L.typed ? ' ' : '') + text, { restore: false });
    if (r?.ok) { L.typed++; L.method = r.method; } else { L.typing = false; L.failed = r || { ok: false, method: 'none' }; }
  }

  async finishLive(duration, pcm) {
    const L = this.live;
    const rest = L.cutter.flush();
    if (rest && rest.length >= 16000 * 2 * 0.2) this.enqueue(rest);
    // nothing was ever heard as speech (a very quiet microphone, or speech that never paused above the noise): the whole
    // take goes to the recognizer, as without "type as I speak", so nothing said is lost
    if (!L.sent && pcm.length >= 16000 * 2 * 0.2 && duration >= MIN_MS) this.enqueue(pcm);
    if (duration < MIN_MS && !L.parts.length && !rest) { this.live = null; this.set('idle'); return { state: 'idle', text: '', skipped: 'too short' }; }
    this.set('transcribing');
    try {
      await L.queue;
      if (L.error && !L.parts.length) throw L.error;   // nothing came through: fail like a take transcribed at the end would
      const cfg = this.settings.get('dictation');
      const text = L.parts.join(' ');
      const raw = L.raw.join(' ');
      let paste = null;
      if (text && L.typing) paste = { ok: true, method: L.method };
      else if (text) {   // could not type here: the whole text goes on the clipboard instead
        await this.platform.clipboard?.write?.(text);
        paste = { ok: false, method: 'clipboard', reason: L.failed?.reason };
      }
      if (L.typed && L.clip != null) { const keep = L.clip; setTimeout(() => { this.platform.clipboard?.write?.(keep); }, 400).unref?.(); }
      let saved = null;
      if (text && this.history && cfg.history !== false) {
        await Promise.race([this.appAsked, new Promise((r) => setTimeout(r, 400).unref?.())]);
        try { saved = this.history.add({ text, rawText: raw, durationMs: duration, app: this.app, pasted: !!paste?.ok, pasteMethod: paste?.method || 'clipboard' }); } catch (e) { this.bus.publish('dictation.error', { message: `Not saved to the history: ${e.message}` }); }
      }
      this.bus.publish('dictation.result', { text, paste, durationMs: duration, id: saved?.id ?? null, live: true });
      return { state: 'idle', text, paste, id: saved?.id ?? null };
    } catch (e) {
      if (e !== L.error) this.bus.publish('dictation.error', { message: e.message });
      throw e;
    } finally {
      this.live = null;
      this.set('idle');
    }
  }
}

// Spoken text from the recognizer: normalise spacing; keep a single trailing space off.
function tidy(t) { return String(t || '').replace(/\s+/g, ' ').trim(); }

module.exports = { Dictation, tidy, MAX_MS, MIN_MS, pcm16ToWav };
