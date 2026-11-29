'use strict';
// An Electron accelerator ("CommandOrControl+Shift+Space") as the X11 keysyms that make it up, so the helper can say which
// physical keys are down. Returns { mods: [[keysym, ...], ...], key } (a modifier is satisfied by any key of its group), or
// null for a key this cannot place (the caller then falls back to press-to-start / press-to-stop).
const MODS = {
  commandorcontrol: ['Control_L', 'Control_R'], cmdorctrl: ['Control_L', 'Control_R'], control: ['Control_L', 'Control_R'], ctrl: ['Control_L', 'Control_R'],
  shift: ['Shift_L', 'Shift_R'], alt: ['Alt_L', 'Alt_R'], option: ['Alt_L', 'Alt_R'],
  super: ['Super_L', 'Super_R'], meta: ['Super_L', 'Super_R'], command: ['Super_L', 'Super_R'], cmd: ['Super_L', 'Super_R'],
};
const NAMED = {
  space: 'space', return: 'Return', enter: 'Return', tab: 'Tab', escape: 'Escape', esc: 'Escape', backspace: 'BackSpace', delete: 'Delete', insert: 'Insert',
  home: 'Home', end: 'End', pageup: 'Prior', pagedown: 'Next', up: 'Up', down: 'Down', left: 'Left', right: 'Right',
};

function toKeysyms(accelerator) {
  const parts = String(accelerator || '').split('+').map((p) => p.trim()).filter(Boolean);
  if (!parts.length) return null;
  const mods = [];
  let key = null;
  for (const p of parts) {
    const l = p.toLowerCase();
    if (MODS[l]) { if (!mods.some((m) => m[0] === MODS[l][0])) mods.push(MODS[l]); continue; }
    if (key) return null;
    if (NAMED[l]) key = NAMED[l];
    else if (/^[a-z0-9]$/.test(l)) key = l;
    else if (/^f([1-9]|1\d|2[0-4])$/.test(l)) key = l.toUpperCase();
    else return null;
  }
  return key ? { mods, key } : null;
}

// The X11 modifier mask of those modifiers (Shift 1, Control 4, Alt = Mod1 8, Super = Mod4 64), for grabbing the shortcut.
const MASK = { Shift_L: 1, Control_L: 4, Alt_L: 8, Super_L: 64 };
const modMask = (keysyms) => (keysyms?.mods || []).reduce((m, g) => m | (MASK[g[0]] || 0), 0);

module.exports = { toKeysyms, modMask };
