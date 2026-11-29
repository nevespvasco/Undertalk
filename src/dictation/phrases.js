'use strict';
// Cuts dictated speech into phrases as it comes in, so each one can be transcribed and typed while the person keeps
// talking (instead of everything at the end). Input: 16 kHz mono 16-bit PCM in any chunk size. A phrase ends at a pause
// after some speech; a long stretch with no pause is cut at a short dip, or at a hard limit. Loudness is measured in 30 ms
// frames against a noise floor that follows the room, so a fan or a quiet mic does not count as speech.

const RATE = 16000;
const FRAME = 480;                 // 30 ms
const FRAME_BYTES = FRAME * 2;

class PhraseCutter {
  constructor({ pauseMs = 550, minSpeechMs = 300, softMaxMs = 9000, shortPauseMs = 200, hardMaxMs = 18000, keepMs = 240 } = {}) {
    Object.assign(this, { pauseMs, minSpeechMs, softMaxMs, shortPauseMs, hardMaxMs, keepMs });
    this.buf = Buffer.alloc(0);    // audio since the last cut
    this.pending = Buffer.alloc(0); // bytes not yet a whole frame
    this.floor = null;             // noise floor (RMS)
    this.speechMs = 0;             // speech heard since the last cut
    this.quietMs = 0;              // silence right now
    this.started = false;          // speech has begun in this phrase
  }

  // Feed audio; returns the phrases completed by it (Buffers of PCM), usually none or one.
  push(chunk) {
    const out = [];
    this.pending = this.pending.length ? Buffer.concat([this.pending, chunk]) : chunk;
    let off = 0;
    for (; off + FRAME_BYTES <= this.pending.length; off += FRAME_BYTES) {
      const frame = this.pending.subarray(off, off + FRAME_BYTES);
      this.buf = this.buf.length ? Buffer.concat([this.buf, frame]) : Buffer.from(frame);
      const cut = this.frame(rms(frame));
      if (cut) out.push(cut);
    }
    this.pending = this.pending.subarray(off);
    return out;
  }

  frame(level) {
    const ms = (FRAME / RATE) * 1000;
    if (this.floor === null) this.floor = Math.min(level, 200);   // the person may start talking at once: never start the floor at speech level
    const speech = level > Math.max(this.floor * 3, 250);
    // the floor follows quiet frames quickly and loud ones very slowly (a long phrase must not become the "floor")
    this.floor = speech ? this.floor * 0.9998 + level * 0.0002 : this.floor * 0.95 + level * 0.05;
    if (speech) { this.started = true; this.speechMs += ms; this.quietMs = 0; } else this.quietMs += ms;
    if (!this.started) {
      // nothing said yet: keep only a little lead-in, so a long silence before speaking is not sent to the recognizer
      const keep = Math.round((this.keepMs / 1000) * RATE) * 2;
      if (this.buf.length > keep) this.buf = this.buf.subarray(this.buf.length - keep);
      return null;
    }
    const lenMs = (this.buf.length / 2 / RATE) * 1000;
    const enough = this.speechMs >= this.minSpeechMs;
    if (enough && this.quietMs >= this.pauseMs) return this.cut();
    if (enough && lenMs >= this.softMaxMs && this.quietMs >= this.shortPauseMs) return this.cut();
    if (lenMs >= this.hardMaxMs) return this.cut();
    return null;
  }

  cut() {
    const out = this.buf;
    this.buf = Buffer.alloc(0);
    this.speechMs = 0; this.quietMs = 0; this.started = false;
    return out;
  }

  // What is left when the person stops: the last phrase, or null if nothing was said in it.
  flush() {
    const rest = this.pending.length ? Buffer.concat([this.buf, this.pending]) : this.buf;
    const said = this.started && this.speechMs >= 120;
    this.buf = Buffer.alloc(0); this.pending = Buffer.alloc(0); this.speechMs = 0; this.quietMs = 0; this.started = false;
    return said ? rest : null;
  }
}

function rms(frame) {
  let sum = 0;
  const n = frame.length >> 1;
  for (let i = 0; i < n; i++) { const v = frame.readInt16LE(i * 2); sum += v * v; }
  return Math.sqrt(sum / Math.max(1, n));
}

module.exports = { PhraseCutter, rms, RATE };
