'use strict';
// Cuts dictated speech into phrases as it comes in, so each one can be transcribed while the person keeps talking and
// letting go of the key leaves only the last one to read. Input: 16 kHz mono 16-bit PCM in any chunk size.
//
// Nothing is ever thrown away: every sample goes into one phrase or the next. Loudness (30 ms frames against a noise floor
// that follows the room) only decides WHERE to cut, at a pause after some speech, so a wrong guess about what is speech
// (a quiet microphone, a noisy room) can move a cut but cannot lose words. A long stretch with no pause is cut at a short
// dip, or at a hard limit; a long stretch with no speech at all is cut too, so speech never starts right before a limit.

const RATE = 16000;
const FRAME = 480;                 // 30 ms
const FRAME_BYTES = FRAME * 2;
const FRAME_MS = (FRAME / RATE) * 1000;
const FLOOR_RISE = 1.001;         // per 30 ms frame: about 3% a second

class PhraseCutter {
  constructor({ pauseMs = 500, minSpeechMs = 300, softMaxMs = 9000, shortPauseMs = 200, hardMaxMs = 18000 } = {}) {
    Object.assign(this, { pauseMs, minSpeechMs, softMaxMs, shortPauseMs, hardMaxMs });
    this.frames = [];              // audio since the last cut, as 30 ms frames
    this.bytes = 0;
    this.seq = 0;                  // which phrase is open: goes up at every cut
    this.pending = Buffer.alloc(0); // bytes not yet a whole frame
    this.floor = null;             // noise floor (RMS)
    this.speechMs = 0;             // speech heard since the last cut
    this.quietMs = 0;              // silence right now
    this.started = false;          // speech has begun in this phrase
    this.level = 0;                // loudness of the last frame (RMS), for a meter
    this.levels = [];              // loudness of each frame since the last cut
    this.settled = false;          // the room has been heard at least once (a frame quieter than the first estimate)
  }

  // How much of the audio since the last cut stands out of the room (ms), judged now, with the room as it is known at the end
  // of the phrase. Infinity until the room has been heard at all: then nothing can be called silence.
  voiceMs() {
    if (!this.settled) return Infinity;
    const over = this.floor * 3;
    let n = 0;
    for (const l of this.levels) if (l > over) n++;
    return n * FRAME_MS;
  }

  // Feed audio; returns the phrases completed by it (Buffers of PCM, each with .seq), usually none or one.
  push(chunk) {
    const out = [];
    this.pending = this.pending.length ? Buffer.concat([this.pending, chunk]) : chunk;
    let off = 0;
    for (; off + FRAME_BYTES <= this.pending.length; off += FRAME_BYTES) {
      const frame = Buffer.from(this.pending.subarray(off, off + FRAME_BYTES));
      this.frames.push(frame); this.bytes += frame.length;
      const cut = this.frame(rms(frame));
      if (cut) out.push(cut);
    }
    this.pending = this.pending.subarray(off);
    return out;
  }

  frame(level) {
    this.level = level;
    this.levels.push(level);
    if (this.floor === null) this.floor = Math.min(level, 200);
    else if (level < this.floor) this.settled = true;   // the person may start talking at once: never start the floor at speech level
    const speech = level > Math.max(this.floor * 3, 80);   // 80: above the hiss of a quiet microphone, below a soft voice on one
    // The room's noise is the quietest the microphone gets: the estimate drops at once toward anything quieter and otherwise
    // only creeps up (about 3% a second, for a room that really gets louder). It never follows what is merely "not speech":
    // the softer parts of a voice are under the speech threshold too, and following them raised the "room" to the level of
    // the voice itself within a minute of talking (measured: a room at 19 estimated at 300), so soft speech counted as silence.
    this.floor = level < this.floor ? this.floor * 0.5 + level * 0.5 : Math.max(this.floor, 2) * FLOOR_RISE;
    if (speech) { this.started = true; this.speechMs += FRAME_MS; this.quietMs = 0; } else this.quietMs += FRAME_MS;
    const lenMs = (this.bytes / 2 / RATE) * 1000;
    if (!this.started) return lenMs >= this.softMaxMs ? this.cut() : null;   // a long quiet stretch: closed while nothing is being said
    const enough = this.speechMs >= this.minSpeechMs;
    if (enough && this.quietMs >= this.pauseMs) return this.cut();
    if (enough && lenMs >= this.softMaxMs && this.quietMs >= this.shortPauseMs) return this.cut();
    if (lenMs >= this.hardMaxMs) return this.cut();
    return null;
  }

  cut() {
    const out = Buffer.concat(this.frames);
    out.seq = this.seq;
    out.speechMs = this.speechMs;
    out.voiceMs = this.voiceMs();
    this.frames = []; this.bytes = 0; this.seq++; this.levels = [];
    this.speechMs = 0; this.quietMs = 0; this.started = false;
    return out;
  }

  // The phrase being said right now, so far (null before any speech in it): what is read while the person talks.
  snapshot() { return this.started ? Buffer.concat(this.frames) : null; }

  // What is left when the person stops: everything since the last cut (null only when there is no audio at all).
  flush() {
    const rest = Buffer.concat([...this.frames, this.pending]);
    rest.seq = this.seq;
    rest.speechMs = this.speechMs;
    rest.voiceMs = this.voiceMs();
    this.frames = []; this.bytes = 0; this.seq++; this.levels = [];
    this.pending = Buffer.alloc(0); this.speechMs = 0; this.quietMs = 0; this.started = false;
    return rest.length ? rest : null;
  }
}

function rms(frame) {
  let sum = 0;
  const n = frame.length >> 1;
  for (let i = 0; i < n; i++) { const v = frame.readInt16LE(i * 2); sum += v * v; }
  return Math.sqrt(sum / Math.max(1, n));
}

module.exports = { PhraseCutter, rms, RATE };
