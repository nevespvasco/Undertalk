#!/usr/bin/env node
'use strict';
// Renders the app icon to PNG without any image library. It is the same mark as the logo inside the app (the sidebar's
// .brand .logo in ui/styles.css with ui/icons.js `logo`): a white waveform line on a lavender rounded square, lighter at
// the top left and deeper at the bottom right. ui/icon.svg (the page icon) draws the same thing as SVG.
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');

const LOGO = 'M4 13.5c1.5 0 1.5-3 3-3s1.5 6 3 6 1.5-9 3-9 1.5 7 3 7 1.5-3 3-3h1'; // ui/icons.js `logo`, 24x24 units
const LIGHT = [0x8a, 0x7a, 0xf0], DEEP = [0x64, 0x50, 0xcb]; // --accent-2 and --accent (light theme)
const RADIUS = 0.3; // 9 px corners on the 30 px sidebar tile
const GLYPH = 0.6;  // an 18 px line icon on the 30 px tile

// SVG path (M L H V C S, absolute or relative) -> line segments [x1, y1, x2, y2] in path units
function segments(d, steps = 32) {
  const tok = d.match(/[a-zA-Z]|-?(?:\d+\.?\d*|\.\d+)(?:e-?\d+)?/g);
  const ARGS = { M: 2, L: 2, H: 1, V: 1, C: 6, S: 4 };
  const segs = [];
  let x = 0, y = 0, c2 = null, cmd = null, i = 0;
  const line = (nx, ny) => { segs.push([x, y, nx, ny]); x = nx; y = ny; };
  const cubic = (x1, y1, x2, y2, ex, ey) => {
    const sx = x, sy = y;
    for (let k = 1; k <= steps; k++) {
      const t = k / steps, u = 1 - t;
      line(u * u * u * sx + 3 * u * u * t * x1 + 3 * u * t * t * x2 + t * t * t * ex, u * u * u * sy + 3 * u * u * t * y1 + 3 * u * t * t * y2 + t * t * t * ey);
    }
    c2 = [x2, y2];
  };
  while (i < tok.length) {
    if (/[a-zA-Z]/.test(tok[i])) cmd = tok[i++];
    const C = cmd.toUpperCase(), rel = cmd !== C;
    if (!ARGS[C]) throw new Error(`path command ${cmd} not supported`);
    const a = tok.slice(i, i + ARGS[C]).map(Number); i += ARGS[C];
    const ox = rel ? x : 0, oy = rel ? y : 0;
    const prev = c2; c2 = null;
    if (C === 'M') { x = a[0] + ox; y = a[1] + oy; cmd = rel ? 'l' : 'L'; }
    else if (C === 'L') line(a[0] + ox, a[1] + oy);
    else if (C === 'H') line(a[0] + ox, y);
    else if (C === 'V') line(x, a[0] + oy);
    else if (C === 'C') cubic(a[0] + ox, a[1] + oy, a[2] + ox, a[3] + oy, a[4] + ox, a[5] + oy);
    else { const r = prev ? [2 * x - prev[0], 2 * y - prev[1]] : [x, y]; cubic(r[0], r[1], a[0] + ox, a[1] + oy, a[2] + ox, a[3] + oy); }
  }
  return segs;
}
const LINE = segments(LOGO);

function distance(px, py, segs) {
  let best = Infinity;
  for (const [x1, y1, x2, y2] of segs) {
    const dx = x2 - x1, dy = y2 - y1, len = dx * dx + dy * dy;
    const t = len ? Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * dy) / len)) : 0;
    const ex = px - x1 - t * dx, ey = py - y1 - t * dy;
    best = Math.min(best, ex * ex + ey * ey);
  }
  return Math.sqrt(best);
}

// tile: the lavender square with a white line (app and panel icons); otherwise a black line on nothing (macOS template).
// Small sizes get a bigger, thicker line: 1.8 units is a hairline at 22 px.
function render(size, { tile = true } = {}) {
  const px = Buffer.alloc(size * size * 4);
  const glyph = !tile ? 1 : size >= 128 ? GLYPH : 0.8; // a panel icon is ~22 px: at 0.6 the line is a smudge
  const k = (size * glyph) / 24, off = (size - 24 * k) / 2;
  const half = ((size >= 128 ? 1.8 : tile ? 2.4 : 2.2) * k) / 2;
  const segs = LINE.map(([a, b, c, d]) => [a * k + off, b * k + off, c * k + off, d * k + off]);
  const box = segs.reduce((m, [a, b, c, d]) => [Math.min(m[0], a, c), Math.min(m[1], b, d), Math.max(m[2], a, c), Math.max(m[3], b, d)], [Infinity, Infinity, -Infinity, -Infinity]);
  const r = size * RADIUS;
  const inRound = (x, y) => {
    const dx = Math.max(r - x, x - (size - r), 0), dy = Math.max(r - y, y - (size - r), 0);
    return dx * dx + dy * dy <= r * r;
  };
  const inLine = (x, y) => x >= box[0] - half && x <= box[2] + half && y >= box[1] - half && y <= box[3] + half && distance(x, y, segs) <= half;
  const N = size >= 128 ? 3 : 5;
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    let bg = 0, fg = 0;
    for (let sy = 0; sy < N; sy++) for (let sx = 0; sx < N; sx++) {
      const fx = x + (sx + 0.5) / N, fy = y + (sy + 0.5) / N;
      if (tile ? inRound(fx, fy) : true) { bg++; if (inLine(fx, fy)) fg++; }
    }
    const o = (y * size + x) * 4;
    if (!tile) { px[o + 3] = Math.round((fg / (N * N)) * 255); continue; }
    const t = (x + y + 1) / (2 * size), f = bg ? fg / bg : 0;
    for (let c = 0; c < 3; c++) px[o + c] = Math.round((LIGHT[c] * (1 - t) + DEEP[c] * t) * (1 - f) + 255 * f);
    px[o + 3] = Math.round((bg / (N * N)) * 255);
  }
  return px;
}

function png(size, rgba) {
  const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const crc = (buf) => { let c = 0xffffffff; for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type), data]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([len, td, c]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4); ihdr[8] = 8; ihdr[9] = 6;
  const raw = Buffer.alloc((size * 4 + 1) * size);
  for (let y = 0; y < size; y++) { raw[y * (size * 4 + 1)] = 0; rgba.copy(raw, y * (size * 4 + 1) + 1, y * size * 4, (y + 1) * size * 4); }
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
}

function main() {
  const out = path.join(__dirname, '..', 'build');
  fs.mkdirSync(out, { recursive: true });
  fs.writeFileSync(path.join(out, 'icon.png'), png(512, render(512)));
  fs.mkdirSync(path.join(__dirname, '..', 'resources'), { recursive: true });
  // Panel icons are ~22 px on Linux/Windows and 16-18 pt on macOS: anything bigger is drawn oversized.
  fs.writeFileSync(path.join(__dirname, '..', 'resources', 'tray.png'), png(22, render(22)));
  fs.writeFileSync(path.join(__dirname, '..', 'resources', 'tray@2x.png'), png(44, render(44)));
  fs.writeFileSync(path.join(__dirname, '..', 'resources', 'trayTemplate.png'), png(18, render(18, { tile: false })));
  fs.writeFileSync(path.join(__dirname, '..', 'resources', 'trayTemplate@2x.png'), png(36, render(36, { tile: false })));
  console.log('wrote build/icon.png, resources/tray.png (+@2x) and resources/trayTemplate.png (+@2x)');
}

if (require.main === module) main();
module.exports = { LOGO, segments, render, png };
