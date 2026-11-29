'use strict';
// The dictation key as a person uses it (Settings → Dictation → "hold"):
//   hold the key        listen while it is down, stop (and type the words) when it is let go
//   tap twice quickly   keep listening without holding; the next press of the key stops
//   one short tap       nothing: a slip of the finger records nothing and types nothing
// Pure: feed it down()/up()/tick() with the time of each event and it answers what to do:
//   'start' | 'stop' | 'cancel' | 'restart' (cancel what is listening, then start again) | null.
// Timers are the caller's: pending() says when to call tick() if nothing else happens (a tap that no second tap followed).

const HOLD_MS = 300;        // a press shorter than this is a tap
const DOUBLE_MS = 350;      // the second tap must come within this long after the first one is let go

class HoldKey {
  constructor({ holdMs = HOLD_MS, doubleMs = DOUBLE_MS } = {}) {
    this.holdMs = holdMs; this.doubleMs = doubleMs;
    this.reset();
  }

  reset() {
    this.state = 'idle';   // idle | holding | tapped (let go quickly, a second tap may follow) | locked (listening, key up) | pressed (key down again)
    this.stopping = false; // the 'pressed' key will end the listening (and must not lock it again when let go)
    this.downAt = 0; this.upAt = 0;
  }

  // The key went down. Repeats of a key that is still held must not reach this (the caller drops them).
  down(t) {
    switch (this.state) {
      case 'idle': this.state = 'holding'; this.downAt = t; return 'start';
      case 'tapped':
        if (t - this.upAt <= this.doubleMs) { this.state = 'pressed'; this.stopping = false; return null; }   // second tap: keeps listening
        this.state = 'holding'; this.downAt = t; return 'restart';                                            // too late: this is a new press
      case 'locked': this.state = 'pressed'; this.stopping = true; return 'stop';
      default: return null;
    }
  }

  up(t) {
    switch (this.state) {
      case 'holding':
        if (t - this.downAt >= this.holdMs) { this.state = 'idle'; return 'stop'; }
        this.state = 'tapped'; this.upAt = t; return null;   // maybe the first half of a double tap; tick() settles it
      case 'pressed': this.state = this.stopping ? 'idle' : 'locked'; this.stopping = false; return null;
      default: return null;
    }
  }

  // Time has passed: a lone short tap is over.
  tick(t) {
    if (this.state === 'tapped' && t - this.upAt > this.doubleMs) { this.state = 'idle'; return 'cancel'; }
    return null;
  }

  // When tick() should be called, in ms from `t`, or null when nothing is waiting.
  pending(t) { return this.state === 'tapped' ? Math.max(0, this.upAt + this.doubleMs - t) + 1 : null; }

  get listening() { return this.state !== 'idle'; }
}

module.exports = { HoldKey, HOLD_MS, DOUBLE_MS };
