#!/usr/bin/env node
'use strict';
// Renders the app icon to PNG without any image library, and the page icon (ui/icon.svg) from the same numbers. It is the
// Undertalk mark (ui/icons.js MARK, the site's Logo.astro): two nested "U" sound arcs around a point of voice. On the icon
// the arcs are white and the point is lilac, on a near-black rounded square, as the site's favicon.
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');

// ui/icons.js MARK, on its 26-unit box (viewBox 3 3 26 26)
const MARK = { arcs: ['M5.5 5v11a10.5 10.5 0 0 0 21 0V5', 'M11 5v11a5 5 0 0 0 10 0V5'], point: { cx: 16, cy: 16.5, r: 2.1 } };
const INK = [0x0c, 0x0c, 0x10], WHITE = [0xff, 0xff, 0xff], LILAC = [0xb3, 0xa8, 0xff]; // --ink, white, --accent-3
const RADIUS = 0.25;  // corner of the square, as a share of its side (the favicon: 8 on 32)
const BOX = [5.5 - 1.3, 5 - 1.3, 26.5 + 1.3, 26.5 + 1.3]; // the mark's extent with its stroke, in mark units

// SVG path (M L H V C S A, absolute or relative; A only as circular arcs) -> line segments [x1, y1, x2, y2] in path units
function segments(d, steps = 32) {
  const tok = d.match(/[a-zA-Z]|-?(?:\d+\.?\d*|\.\d+)(?:e-?\d+)?/g);
  const ARGS = { M: 2, L: 2, H: 1, V: 1, C: 6, S: 4, A: 7 };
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
  // SVG's endpoint arc, for a circle (rx = ry, no rotation): find the centre, then walk the angle
  const arc = (r, large, sweep, ex, ey) => {
    const sx = x, sy = y, mx = (sx - ex) / 2, my = (sy - ey) / 2;
    const d2 = mx * mx + my * my;
    r = Math.max(r, Math.sqrt(d2));
    const f = (large === sweep ? -1 : 1) * Math.sqrt(Math.max(0, (r * r - d2) / d2));
    const cx = (sx + ex) / 2 + f * my, cy = (sy + ey) / 2 - f * mx;
    const a0 = Math.atan2(sy - cy, sx - cx);
    let da = Math.atan2(ey - cy, ex - cx) - a0;
    if (sweep && da < 0) da += 2 * Math.PI;
    if (!sweep && da > 0) da -= 2 * Math.PI;
    for (let k = 1; k <= steps; k++) line(cx + r * Math.cos(a0 + (da * k) / steps), cy + r * Math.sin(a0 + (da * k) / steps));
    x = ex; y = ey;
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
    else if (C === 'A') {
      if (a[0] !== a[1] || a[2] !== 0) throw new Error('only circular arcs are supported');
      arc(a[0], a[3], a[4], a[5] + ox, a[6] + oy);
    }
    else { const r = prev ? [2 * x - prev[0], 2 * y - prev[1]] : [x, y]; cubic(r[0], r[1], a[0] + ox, a[1] + oy, a[2] + ox, a[3] + oy); }
  }
  return segs;
}
const ARCS = MARK.arcs.flatMap((d) => segments(d));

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

// How big the mark sits on the square, and how thick: on the app icon the outer arc spans half the square (the favicon);
// a ~22 px panel icon needs a bigger, bolder mark or the inner arc fills in. Mark units in, pixels out.
function layout(size, tile, large = size >= 128) {
  const span = tile ? (large ? 0.5 : 0.64) : 0.9; // the outer arc's width (21 units) as a share of the side
  const k = (size * span) / 21;
  const stroke = (large ? 2.9 : 3.2) * k;
  const cx = (5.5 + 26.5) / 2, cy = (BOX[1] + BOX[3]) / 2; // centre the mark, stroke included
  return { k, half: stroke / 2, ox: size / 2 - cx * k, oy: size / 2 - cy * k };
}

// tile: the near-black square with white arcs and a lilac point (app and panel icons); otherwise the mark alone in black
// on nothing (macOS template image: only its alpha counts).
function render(size, { tile = true } = {}) {
  const px = Buffer.alloc(size * size * 4);
  const { k, half, ox, oy } = layout(size, tile);
  const segs = ARCS.map(([a, b, c, d]) => [a * k + ox, b * k + oy, c * k + ox, d * k + oy]);
  const pcx = MARK.point.cx * k + ox, pcy = MARK.point.cy * k + oy, pr = MARK.point.r * k * (size >= 128 ? 1 : 1.15);
  const box = [BOX[0] * k + ox, BOX[1] * k + oy, BOX[2] * k + ox, BOX[3] * k + oy];
  const r = size * RADIUS;
  const inRound = (x, y) => {
    const dx = Math.max(r - x, x - (size - r), 0), dy = Math.max(r - y, y - (size - r), 0);
    return dx * dx + dy * dy <= r * r;
  };
  const inArc = (x, y) => x >= box[0] && x <= box[2] && y >= box[1] && y <= box[3] && distance(x, y, segs) <= half;
  const inPoint = (x, y) => (x - pcx) ** 2 + (y - pcy) ** 2 <= pr * pr;
  const N = size >= 128 ? 3 : 5;
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    let bg = 0, arcs = 0, point = 0;
    for (let sy = 0; sy < N; sy++) for (let sx = 0; sx < N; sx++) {
      const fx = x + (sx + 0.5) / N, fy = y + (sy + 0.5) / N;
      if (tile && !inRound(fx, fy)) continue;
      bg++;
      if (inArc(fx, fy)) arcs++; else if (inPoint(fx, fy)) point++;
    }
    const o = (y * size + x) * 4;
    if (!tile) { px[o + 3] = Math.round(((arcs + point) / (N * N)) * 255); continue; }
    const fa = bg ? arcs / bg : 0, fp = bg ? point / bg : 0;
    for (let c = 0; c < 3; c++) px[o + c] = Math.round(INK[c] * (1 - fa - fp) + WHITE[c] * fa + LILAC[c] * fp);
    px[o + 3] = Math.round((bg / (N * N)) * 255);
  }
  return px;
}

// ui/icon.svg: the same drawing as the 512 px icon, as SVG
function svg() {
  const size = 64, { k, half, ox, oy } = layout(size, true, true);
  const n = (v) => Number(v.toFixed(3));
  const tr = `translate(${n(ox)} ${n(oy)}) scale(${n(k)})`;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size} ${size}"><rect width="${size}" height="${size}" rx="${size * RADIUS}" fill="#0c0c10"/>`
    + `<g transform="${tr}" fill="none" stroke="#fff" stroke-width="${n((half * 2) / k)}" stroke-linecap="round">${MARK.arcs.map((d) => `<path d="${d}"/>`).join('')}</g>`
    + `<circle transform="${tr}" cx="${MARK.point.cx}" cy="${MARK.point.cy}" r="${MARK.point.r}" fill="#b3a8ff"/></svg>\n`;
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
  const root = path.join(__dirname, '..');
  fs.mkdirSync(path.join(root, 'build'), { recursive: true });
  fs.writeFileSync(path.join(root, 'build', 'icon.png'), png(512, render(512)));
  fs.writeFileSync(path.join(root, 'ui', 'icon.svg'), svg());
  fs.mkdirSync(path.join(root, 'resources'), { recursive: true });
  // Panel icons are ~22 px on Linux/Windows and 16-18 pt on macOS: anything bigger is drawn oversized.
  fs.writeFileSync(path.join(root, 'resources', 'tray.png'), png(22, render(22)));
  fs.writeFileSync(path.join(root, 'resources', 'tray@2x.png'), png(44, render(44)));
  fs.writeFileSync(path.join(root, 'resources', 'trayTemplate.png'), png(18, render(18, { tile: false })));
  fs.writeFileSync(path.join(root, 'resources', 'trayTemplate@2x.png'), png(36, render(36, { tile: false })));
  console.log('wrote build/icon.png, ui/icon.svg, resources/tray.png (+@2x) and resources/trayTemplate.png (+@2x)');
}

if (require.main === module) main();
module.exports = { MARK, segments, render, svg, png };
