'use strict';
const { PushSource } = require('../audio/source');
const { pcm16ToWav } = require('../audio/pcm');
const { apply } = require('./fixes');

const MAX_MS = 5 * 60 * 1000;
const MIN_MS = 350;

// Push-to-dictate: toggle() starts listening on the microphone; toggle() again transcribes what was said and
// pastes it into the focused app (or leaves it on the clipboard). States: idle -> listening -> transcribing -> idle.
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
    src.on('pcm', (b) => { this.chunks.push(b); });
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
    if (this.state !== 'idle') this.set('idle');
  }

  async finish() {
    if (this.state !== 'listening') return { state: this.state };
    clearTimeout(this.timer);
    const duration = this.now() - this.startedAt;
    this.source.stop();
    this.source = null;
    const pcm = Buffer.concat(this.chunks);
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
}

// Spoken text from the recognizer: normalise spacing; keep a single trailing space off.
function tidy(t) { return String(t || '').replace(/\s+/g, ' ').trim(); }

module.exports = { Dictation, tidy, MAX_MS, MIN_MS, pcm16ToWav };
