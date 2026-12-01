'use strict';
const { EventEmitter } = require('node:events');
const { PushSource } = require('../audio/source');
const { pcm16ToWav } = require('../audio/pcm');
const { apply } = require('./fixes');
const { PhraseCutter, rms } = require('./phrases');

const MAX_MS = 5 * 60 * 1000;
const MIN_MS = 350;
const TAIL_MS = 100;                            // keep listening this long after the key is let go: the end of the last word
const MIN_READ_BYTES = 16000 * 2 * 1.5;         // the recognizer (Parakeet TDT) reads nothing, or nonsense, from less than 1.5 s:
                                                // a shorter stretch is filled up with silence, so a short word is heard too
const READ_EVERY_BYTES = 16000 * 2 * 0.25;      // read the phrase again after this much new audio (a quarter of a second)...
const READ_REST = 1.5;                          // ...and never sooner than this many times what the last reading took: at most ~40% of the time is spent reading
const READ_MIN_SPEECH_MS = 600;                 // ...once this much of it is speech (from less, the recognizer answers nothing or "Yeah.")
const MIN_VOICE_MS = 100;                       // a finished phrase in which less than this stands out of the room is not read:
                                                // the recognizer invents a word for silence ("Yeah.", "Fine."), and it was typed
const TRACE = process.env.WB_DICTATION_TRACE || '';   // a recorded test: every meter reading is also emitted with what it was made from;
                                                    // when it is a folder, each take's audio and every reading of it are saved there
const TRACE_DIR = TRACE.includes('/') ? TRACE : '';
const METER_RANGE_DB = 28;                      // the meter shows the top 28 dB under the loudest recent speech
const METER_START_DB = 30;                      // where its top starts, above the room's noise, before anyone has spoken
const METER_FALL_DB_S = 1.5;                    // how fast the top comes back down
const LEVEL_EVERY_MS = 25;                      // how often the loudness is told to the indicator
const TYPING = ['phrases', 'words', 'end'];
// How long the speech engine may sit idle in memory (dictation.keepReady): 'recent' is the default, 'always' never unloads.
const KEEP_MS = { always: 0, recent: 10 * 60 * 1000, never: 30 * 1000 };

// Push-to-dictate: toggle() starts listening on the microphone; toggle() again ends it. States: idle -> listening ->
// transcribing -> idle. start() / stop() are the same two steps for a key that is held (keys.js).
//
// Nothing said is lost and nothing waits for the speech engine: the microphone opens first (the engine loads beside it, the
// audio is kept meanwhile), every sample goes into a phrase (phrases.js cuts at pauses, never drops), and the microphone
// stays open a moment after the key is let go. Each phrase is transcribed as soon as it ends, in the background, so letting
// go leaves only the last one to read however long the dictation was.
//
// While the person talks, the phrase so far is read again several times a second: that is the live text of the indicator
// (`dictation.partial`), and `level` events carry the loudness for its meter. When the words reach the focused app is the
// person's choice (dictation.typing):
//   phrases  each phrase when it ends, at a pause (its whole text, read with all of its context)        [default]
//   words    while still talking: the words two readings in a row agree on, never the last one (it may still change);
//            what was typed is not changed afterwards
//   end      everything at once when they stop
// Where nothing can be typed, or with auto-paste off, the whole text is put on the clipboard at the end.
// What is dictated is kept in `history`, the corrections the person taught are applied from `fixes`, and `vocabulary()`
// lists words to listen for (vocabulary.js).
class Dictation extends EventEmitter {
  // chooser() -> { model, live }: the speech model dictation uses and the one the meeting's worker holds (src/asr/choice.js). Without
  // one, dictation uses the meetings' model, as before.
  constructor({ platform, engine, models, settings, bus, history = null, fixes = null, vocabulary = null, chooser = null, ideas = null, now = Date.now, tailMs = TAIL_MS }) {
    super();
    Object.assign(this, { platform, engine, models, settings, bus, history, fixes, vocabulary, chooser, ideas, now, tailMs });
    this.app = '';
    this.state = 'idle';
    this.source = null;
    this.take = null;
    this.startedAt = 0;
    this.timer = null;
    this.session = 0;
    this.ending = false;
  }

  status() { return { state: this.state, rendererCapture: this.platform.capture.mic === 'renderer', holdKey: !!this.platform.keys }; }

  set(state, extra = {}) { this.state = state; this.bus.publish('dictation.state', { state, ...extra }); }

  // Load the speech engine ahead of the first dictation (it takes a second or two), so the first one is as quick as the rest.
  async warm() {
    const s = this.settings.all();
    const { model, live } = this.pick(s);
    if (!model) return false;
    this.keep(s);
    await this.engine.start(model, { role: 'dictation', liveModel: live || model, vadPath: this.models.vadPath(), threads: s.asrThreads, language: s.asrLanguage });
    return true;
  }

  // The model for this dictation and the one the live worker holds (the same unless dictation has a model of its own).
  pick(s) {
    const meetings = this.models.resolve(s.asrModel);
    if (!this.chooser) return { model: meetings, live: meetings };
    try { const c = this.chooser(); if (c?.model) return { model: c.model, live: c.live || meetings || c.model }; } catch { /* the meetings' model below */ }
    return { model: meetings, live: meetings };
  }

  // How long the engine may stay in memory after a dictation (Settings → Models & performance).
  keep(s) {
    const keep = (s.dictation || this.settings.get('dictation') || {}).keepReady;
    this.engine.setIdle?.('dictation', KEEP_MS[keep] ?? KEEP_MS.recent);
  }

  async toggle({ target = 'text' } = {}) {
    if (this.state === 'listening') return this.mine(target) ? this.finish() : { state: this.state };
    if (this.state === 'transcribing' || this.starting) return { state: this.starting ? 'starting' : this.state };
    return this.begin({ target });
  }

  // The same as toggle(), for a key held down: nothing happens when already in that state.
  async start({ target = 'text' } = {}) { return this.state === 'idle' && !this.starting ? this.begin({ target }) : { state: this.starting ? 'starting' : this.state }; }
  async stop({ target = 'text' } = {}) {
    if (this.starting) { if (this.startTarget === target) this.after = 'stop'; return { state: 'starting' }; }
    return this.state === 'listening' && this.mine(target) ? this.finish() : { state: this.state };
  }

  // Is the take that is running (or starting) one this key began? The idea key must not end a dictation, nor the other way round.
  mine(target) { return (this.take?.target ?? this.startTarget ?? 'text') === target; }

  // The same object as the Dictation itself for a second key: what it starts is saved as an idea (target 'idea') instead of typed.
  // HoldController (hold.js) drives it exactly as it drives the dictation key.
  as(target) {
    const d = this;
    return {
      get state() { return d.mine(target) ? d.state : 'busy'; },
      start: () => d.start({ target }), stop: () => d.stop({ target }), toggle: () => d.toggle({ target }),
      cancel: () => { if (d.mine(target)) d.cancel(); },
    };
  }

  async begin({ target = 'text' } = {}) {
    if (this.starting) return { state: 'starting' };
    this.starting = true;
    this.startTarget = target;
    this.after = null;
    try { await this.listen({ target }); } catch (e) { this.starting = false; this.startTarget = null; this.after = null; throw e; }
    this.starting = false;
    this.startTarget = null;
    const after = this.after;
    this.after = null;
    if (after === 'stop') return this.finish();
    if (after === 'cancel') { this.cancel(); return { state: 'idle' }; }
    return { state: 'listening' };
  }

  typingMode(cfg) {
    if (cfg.autoPaste === false) return 'end';
    if (TYPING.includes(cfg.typing)) return cfg.typing;
    return cfg.live === false ? 'end' : 'phrases';   // `live` was the earlier on/off form of this setting
  }

  async listen({ target = 'text' } = {}) {
    const s = this.settings.all();
    const { model, live } = this.pick(s);
    if (!model) throw new Error('No speech model is installed. Download one in Settings → Transcription.');
    const cfg = this.settings.get('dictation') || {};
    if (target === 'idea' && !this.ideas) throw new Error('Ideas are not available.');
    this.keep(s);
    const session = ++this.session;
    // the engine loads beside the microphone; whatever is read waits for it, the audio does not
    const ready = Promise.resolve().then(() => this.engine.start(model, { role: 'dictation', liveModel: live || model, vadPath: this.models.vadPath(), threads: s.asrThreads, language: s.asrLanguage }));
    ready.catch(() => { /* told when the take is read */ });
    const src = this.platform.capture.mic === 'native' ? this.platform.createMicSource({ device: s.micDevice, lowLatency: true }) : new PushSource();
    this.source = src;
    const T = this.take = {
      session, ready, target, cutter: new PhraseCutter(), typing: target === 'idea' ? 'end' : this.typingMode(cfg), canType: target !== 'idea' && cfg.autoPaste !== false,
      parts: [], raw: [], queue: Promise.resolve(), pasted: 0, method: '', clip: undefined, failed: null, error: null,
      phrase: null, reading: false, readAt: 0, readSeq: -1, readNext: 0, levelAt: 0, peak: 0,
    };
    if (TRACE_DIR) T.dbg = { pcm: [], ev: [], cut: 0, t0: Date.now() };
    src.on('pcm', (b) => {
      if (this.take !== T) return;
      T.dbg?.pcm.push(b);
      for (const phrase of T.cutter.push(b)) { if (T.dbg) { phrase.at = T.dbg.cut; T.dbg.cut += phrase.length; } this.enqueue(T, phrase); }
      this.readSoFar(T);
      this.meter(T, b);
    });
    src.on('error', (e) => { this.bus.publish('dictation.error', { message: e.message }); this.cancel(); });
    src.start();
    this.startedAt = this.now();
    this.ending = false;
    // which window the words go to: asked in the background, so listening starts at once (finish() waits for it a moment)
    // (for an idea only when the person allowed it: otherwise the window is not even asked about)
    this.app = '';
    const wantApp = target !== 'idea' || cfg.ideaSaveApp === true;
    this.appAsked = wantApp ? Promise.resolve().then(() => this.platform.activeWindowTitle?.()).then((t) => { this.app = String(t || ''); }, () => {}) : Promise.resolve();
    this.timer = setTimeout(() => this.finish().catch(() => {}), MAX_MS);
    this.timer.unref?.();
    this.set('listening', { typing: T.typing, target });
    if (src instanceof PushSource) this.bus.publish('capture.request', { dictation: true, channels: ['mic'] });
  }

  // Audio from the renderer bridge (macOS/Windows).
  pushPcm(buf) {
    if (this.state === 'listening' && this.source instanceof PushSource) { this.source.push(buf); return true; }
    return false;
  }

  // The loudness of what is being said, for the indicator's meter: 0..1, about 30 times a second. In decibels above the room's
  // own noise (the cutter's floor), shown on a window of METER_RANGE_DB whose top follows the loudest speech of this take
  // (and comes down slowly). So the meter moves with the voice on any microphone: on a quiet one (noise at 15, speech at 400)
  // and on one where speech is 45 dB above the room, where a fixed scale sat at the top and the bars stood still at full height.
  meter(T, buf) {
    T.peak = Math.max(T.peak, rms(buf));
    const t = Date.now();
    if (t - T.levelAt < LEVEL_EVERY_MS) return;
    const dt = T.levelAt ? (t - T.levelAt) / 1000 : 0;
    T.levelAt = t;
    const base = Math.max(20, (T.cutter.floor || 0) * 1.5);   // under this it is the room, not the voice
    const room = 20 * Math.log10(base), db = 20 * Math.log10(Math.max(1, T.peak));
    // the top of the scale: the loudest recent sound, coming down slowly, never less than the window above the room. Kept in
    // absolute decibels: the room's estimate creeps up during a long phrase and must not drag the scale with it.
    T.top = Math.max(db, (T.top ?? room + METER_START_DB) - METER_FALL_DB_S * dt, room + METER_RANGE_DB);
    const level = T.peak <= base ? 0 : Math.max(0, Math.min(1, (db - (T.top - METER_RANGE_DB)) / METER_RANGE_DB));
    this.emit('level', level);
    if (TRACE) this.emit('meter', { at: t, rms: Math.round(T.peak), room: Math.round(base), top: Math.round(T.top), level });   // for a recorded test
    T.peak = 0;
  }

  cancel() {
    if (this.starting) { this.after = 'cancel'; return; }
    clearTimeout(this.timer);
    try { this.source?.stop(); } catch { /* ignore */ }
    this.source = null;
    this.take = null;
    this.ending = false;
    this.session++;
    if (this.state !== 'idle') this.set('idle');
  }

  // ---- reading while the person talks ----

  // The words of a phrase typed so far, and its last reading. One phrase at a time: a new number starts a new one.
  phraseOf(T, seq) {
    if (!T.phrase || T.phrase.seq !== seq) T.phrase = { seq, words: [], prev: null };
    return T.phrase;
  }

  transcribe(T, pcm, kind = 'phrase') {
    const audio = pcm.length < MIN_READ_BYTES ? Buffer.concat([pcm, Buffer.alloc(MIN_READ_BYTES - pcm.length)]) : pcm;
    const read = T.ready.then(() => this.engine.transcribe(audio, { terms: this.vocabulary?.() || [] })).then(tidy);
    if (!T.dbg) return read;
    const asked = Date.now(), ev = { kind, askedMs: asked - T.dbg.t0, at: pcm.at ?? T.dbg.cut, bytes: pcm.length, speechMs: Math.round(pcm.speechMs ?? T.cutter.speechMs), seq: pcm.seq ?? T.cutter.seq };
    return read.then((text) => { T.dbg.ev.push({ ...ev, readMs: Date.now() - asked, text }); return text; });
  }

  // Read the phrase so far (never two readings at once): the indicator's live text, and in 'words' mode what gets typed.
  readSoFar(T) {
    const c = T.cutter;
    if (T.reading || !c.started || c.speechMs < READ_MIN_SPEECH_MS || Date.now() < T.readNext) return;
    if (T.readSeq !== c.seq) { T.readSeq = c.seq; T.readAt = 0; }
    if (c.bytes - T.readAt < READ_EVERY_BYTES) return;
    const seq = c.seq, pcm = c.snapshot();
    T.readAt = c.bytes;
    T.reading = true;
    const began = Date.now();
    T.queue = T.queue.then(() => this.typeSoFar(T, seq, pcm)).catch(() => { /* a reading that failed: the next one, or the phrase's end, says it */ })
      .then(() => { T.reading = false; T.readNext = Date.now() + (Date.now() - began) * READ_REST; });   // a long phrase takes longer to read: it is read less often
  }

  async typeSoFar(T, seq, pcm) {
    if (T.session !== this.session || seq !== T.cutter.seq) return;   // cancelled, or the phrase has ended: its whole text is coming
    const text = this.fixed(await this.transcribe(T, pcm, 'so-far'));
    if (T.session !== this.session || seq !== T.cutter.seq || !text) return;
    const words = text.split(' ');
    const P = this.phraseOf(T, seq);
    const prev = P.prev;
    P.prev = words;
    this.preview(T, text);
    if (T.typing !== 'words' || !prev) return;
    // how far this reading says the same words as the one before (commas and capitals may still move: they are not compared)
    let same = 0;
    while (same < prev.length && same < words.length && bare(prev[same]) === bare(words[same])) same++;
    // the last word of a reading is never typed yet: the next sound may still change it, or the comma after it
    await this.type(T, P, words.slice(typedUpTo(P.words, words), Math.min(same, words.length - 1)));
  }

  // What the indicator shows: the phrases done, then the one being said as it reads now.
  preview(T, current = '') {
    const text = [...T.parts, current].filter(Boolean).join(' ');
    if (text) this.bus.publish('dictation.partial', { text });
  }

  // The learned corrections applied to a reading; `count` only for the final text of a phrase.
  fixed(text, count = false) {
    if (!text || !this.fixes) return text;
    const r = apply(text, this.fixes.active());
    if (count) this.fixes.hit(r.used);
    return r.text;
  }

  // These words belong to the phrase; in 'words' and 'phrases' mode they are typed where the focus is now (a space first when
  // something was typed before). A failure stops the typing: everything ends up on the clipboard instead.
  async type(T, P, words) {
    if (!words.length) return;
    T.dbg?.ev.push({ kind: 'typed', askedMs: Date.now() - T.dbg.t0, seq: P.seq, text: words.join(' ') });
    if (T.canType && T.typing !== 'end') {
      if (T.clip === undefined) T.clip = this.platform.clipboard?.read ? await Promise.resolve().then(() => this.platform.clipboard.read()).catch(() => null) : null;
      const r = await this.platform.paste((T.pasted ? ' ' : '') + words.join(' '), { restore: false });
      if (r?.ok) { T.pasted++; T.method = r.method; } else { T.canType = false; T.failed = r || { ok: false, method: 'none' }; }
    }
    P.words.push(...words);
  }

  // A phrase that has ended, in order after what came before it: its whole text (of which 'words' mode types only what was
  // not typed while it was being said).
  enqueue(T, pcm) {
    const seq = pcm.seq ?? -1;
    T.queue = T.queue.then(() => this.typePhrase(T, seq, pcm)).catch((e) => { T.error = e; this.bus.publish('dictation.error', { message: e.message }); });
  }

  async typePhrase(T, seq, pcm) {
    if (T.session !== this.session) return;   // cancelled meanwhile
    if (pcm.voiceMs < MIN_VOICE_MS) {         // only the room: there is nothing to read (see PhraseCutter.voiceMs for when this can be said)
      T.dbg?.ev.push({ kind: 'silent', askedMs: Date.now() - T.dbg.t0, at: pcm.at, bytes: pcm.length, seq, text: '' });
      this.closePhrase(T);
      return;
    }
    const raw = await this.transcribe(T, pcm);
    if (T.session !== this.session) return;
    const text = this.fixed(raw, true);
    const P = this.phraseOf(T, seq);
    let words = text ? text.split(' ') : [];
    // The last reading made while the phrase was being said can say more than the one made at its end: the same speech, read
    // once more, can come back shorter and without the words just typed (seen: "...zero. Oitenta e" typed, then "...zero." and
    // the "nove" was lost). What was typed is not in the final reading but is in the earlier one: that reading is the one that
    // is continued, so the words after the typed ones are not lost.
    if (P.words.length && typedUpTo(P.words, words, true) < 0 && P.prev && typedUpTo(P.words, P.prev, true) >= 0) words = P.prev;
    await this.type(T, P, words.slice(typedUpTo(P.words, words)));
    this.closePhrase(T, raw);
    this.preview(T);
  }

  // The phrase is over: its words are its text.
  closePhrase(T, raw = '') {
    const P = T.phrase;
    T.phrase = null;
    if (!P?.words.length) return;
    T.parts.push(P.words.join(' '));
    T.raw.push(raw || P.words.join(' '));
  }

  // An idea take ends here: the text goes to Ideas (origin voice), never to the focused app, the clipboard or the Dictations history.
  // The window title comes with it only when the person allowed that (dictation.ideaSaveApp). The app is told, to show it with Undo.
  async saveIdea(T, text, cfg) {
    if (!text) return { state: 'idle', text: '', skipped: 'nothing heard' };
    let sourceApp = '';
    if (cfg.ideaSaveApp === true) { await Promise.race([this.appAsked, new Promise((r) => setTimeout(r, 400).unref?.())]); sourceApp = this.app; }
    const idea = this.ideas.add({ text, origin: 'voice', sourceApp });
    this.bus.publish('dictation.idea', { id: idea.id, text: idea.text });
    return { state: 'idle', text: idea.text, idea };
  }

  // ---- the end ----

  async finish() {
    if (this.state !== 'listening' || this.ending) return { state: this.state };
    this.ending = true;
    clearTimeout(this.timer);
    const T = this.take, session = this.session;
    const duration = this.now() - this.startedAt;
    // the end of the last word is still on its way from the microphone: a moment more, then stop
    if (this.tailMs > 0 && duration >= MIN_MS) await new Promise((r) => setTimeout(r, this.tailMs));
    if (this.session !== session || this.take !== T) return { state: this.state };   // cancelled during that moment
    this.source.stop();
    this.source = null;
    const cuts = T.cutter.seq;   // phrases that already ended (some may still be waiting to be read)
    const rest = T.cutter.flush();
    if (T.dbg && rest) rest.at = T.dbg.cut;
    const heard = T.parts.length || T.phrase || cuts > 0 || (rest && rest.length >= 16000 * 2 * 0.2);
    if (duration < MIN_MS || !heard) { this.take = null; this.ending = false; this.set('idle'); return { state: 'idle', text: '', skipped: 'too short' }; }
    if (rest && rest.length >= 16000 * 2 * 0.1) this.enqueue(T, rest);
    this.set('transcribing');
    try {
      await T.queue;
      this.closePhrase(T);   // words typed of a last phrase that never became one
      if (T.error && !T.parts.length) throw T.error;   // nothing came through: the take failed
      const cfg = this.settings.get('dictation') || {};
      const text = T.parts.join(' ');
      const raw = T.raw.join(' ');
      if (T.target === 'idea') return await this.saveIdea(T, text, cfg);
      let paste = null;
      if (text && T.canType && T.typing === 'end') paste = await this.platform.paste(text);
      else if (text && T.canType) paste = { ok: true, method: T.method };
      else if (text) {   // nothing can be typed here (or auto-paste is off): the whole text goes on the clipboard
        await this.platform.clipboard?.write?.(text);
        if (cfg.autoPaste !== false) paste = { ok: false, method: 'clipboard', reason: T.failed?.reason };
      }
      if (T.pasted && T.clip != null) { const keep = T.clip; setTimeout(() => { this.platform.clipboard?.write?.(keep); }, 400).unref?.(); }
      let saved = null;
      if (text && this.history && cfg.history !== false) {
        await Promise.race([this.appAsked, new Promise((r) => setTimeout(r, 400).unref?.())]);
        try { saved = this.history.add({ text, rawText: raw, durationMs: duration, app: this.app, pasted: !!paste?.ok, pasteMethod: paste?.method || (paste ? '' : 'clipboard') }); } catch (e) { this.bus.publish('dictation.error', { message: `Not saved to the history: ${e.message}` }); }
      }
      this.bus.publish('dictation.result', { text, paste, durationMs: duration, id: saved?.id ?? null });
      return { state: 'idle', text, paste, id: saved?.id ?? null };
    } catch (e) {
      if (e !== T.error) this.bus.publish('dictation.error', { message: e.message });
      throw e;
    } finally {
      if (T.dbg) saveTrace(T);
      this.take = null;
      this.ending = false;
      this.set('idle');
    }
  }
}

// A recorded test (WB_DICTATION_TRACE=<folder>): the take's audio and every reading of it, to replay what was heard.
function saveTrace(T) {
  try {
    const fs = require('node:fs'), path = require('node:path');
    fs.mkdirSync(TRACE_DIR, { recursive: true });
    const name = path.join(TRACE_DIR, `take-${T.dbg.t0}`);
    fs.writeFileSync(`${name}.wav`, pcm16ToWav(Buffer.concat(T.dbg.pcm)));
    fs.writeFileSync(`${name}.json`, JSON.stringify({ t0: T.dbg.t0, typing: T.typing, parts: T.parts, events: T.dbg.ev }, null, 1));
  } catch { /* a test aid: never in the way of the take */ }
}

// A word as it sounds: no capitals, no punctuation.
const bare = (w) => w.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');

// Where, in a new reading of a phrase, the words already typed end: found by the last words typed (a reading may split or
// join a word, "any more" / "anymore", so counting words is not enough), near where they are expected. Falls back to the count,
// or with `strict` says -1 when they are not in the reading.
function typedUpTo(typed, words, strict = false) {
  if (!typed.length) return 0;
  const T = typed.map(bare), F = words.map(bare);
  for (let n = Math.min(3, T.length); n >= 1; n--) {
    let best = -1;
    for (let j = n; j <= F.length; j++) {
      let hit = true;
      for (let i = 0; i < n && hit; i++) hit = F[j - n + i] === T[T.length - n + i];
      if (hit && (best < 0 || Math.abs(j - T.length) < Math.abs(best - T.length))) best = j;
    }
    if (best >= 0 && Math.abs(best - T.length) <= 3) return best;
  }
  if (strict) return -1;   // the caller wants to know whether the typed words are in this reading at all
  return Math.min(T.length, F.length);
}

// Spoken text from the recognizer: normalise spacing; keep a single trailing space off.
function tidy(t) { return String(t || '').replace(/\s+/g, ' ').trim(); }

module.exports = { Dictation, tidy, typedUpTo, MAX_MS, MIN_MS, TAIL_MS, TYPING, pcm16ToWav };
