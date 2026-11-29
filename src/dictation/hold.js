'use strict';
// Drives dictation from a key that is held: raw key events in (down/up with the physical keycode), start/stop/cancel out.
// The key itself comes from the platform (Linux X11: the helper's "listen"); the state machine is keys.js.
const { HoldKey } = require('./keys');

class HoldController {
  // dictation: { start(), stop(), cancel() }. codes: { key: [keycode...], mods: [[keycode...], ...], cancel: [keycode...] } (a modifier
  // group is satisfied by any of its keys; `cancel`, Esc, drops what is being dictated: nothing is typed).
  // mode 'toggle': the same key listener, but each press of the shortcut starts or stops (nothing happens on release).
  constructor({ dictation, codes, mode = 'hold', onError = () => {}, now = Date.now, setTimer = setTimeout, clearTimer = clearTimeout }) {
    Object.assign(this, { dictation, codes, mode, onError, now, setTimer, clearTimer });
    this.hk = new HoldKey();
    this.down = new Set();
    this.timer = null;
  }

  modsDown() { return this.codes.mods.every((g) => g.some((c) => this.down.has(c))); }
  keyDown() { return this.codes.key.some((c) => this.down.has(c)); }

  // One raw event from the keyboard listener.
  onKey({ down, code, repeat = false }) {
    const t = this.now();
    if (down) {
      if ((this.codes.cancel || []).includes(code)) {
        if (this.dictation.state === 'listening' || this.hk.listening) { this.dictation.cancel(); this.hk.reset(); this.arm(); }
        return;
      }
      if (repeat || this.down.has(code)) return;
      this.down.add(code);
      if (this.codes.key.includes(code) && this.modsDown()) {
        if (this.mode === 'toggle') { this.dictation.toggle().catch((e) => this.onError(e)); return; }
        this.act(this.hk.down(t));
      }
    } else {
      const wasHeld = this.keyDown() && this.modsDown();
      this.down.delete(code);
      if (this.mode === 'toggle') return;
      // let go of the key, or of a modifier it needed, while it counted as held
      if (wasHeld && !(this.keyDown() && this.modsDown())) this.act(this.hk.up(t));
    }
    this.arm();
  }

  arm() {
    this.clearTimer(this.timer); this.timer = null;
    const wait = this.hk.pending(this.now());
    if (wait != null) { this.timer = this.setTimer(() => { this.act(this.hk.tick(this.now())); this.arm(); }, wait); this.timer?.unref?.(); }
  }

  act(action) {
    if (!action) return;
    const fail = (e) => this.onError(e);
    if (action === 'start') this.dictation.start().catch(fail);
    else if (action === 'stop') this.dictation.stop().catch(fail);
    else if (action === 'cancel') this.dictation.cancel();
    else if (action === 'restart') { this.dictation.cancel(); this.dictation.start().catch(fail); }
  }

  // The settings changed or the app is closing: forget what is held.
  reset() { this.clearTimer(this.timer); this.timer = null; this.down.clear(); this.hk.reset(); }
}

module.exports = { HoldController };
