'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const { MARK, segments, render, svg } = require('../scripts/make-icons');
const { ROOT } = require('./helpers');

// the PNG's pixels back (8-bit RGBA, filter 0 rows, as png() writes them)
function pixels(file) {
  const buf = fs.readFileSync(file);
  const size = buf.readUInt32BE(16);
  const chunks = [];
  for (let o = 8; o < buf.length;) { const len = buf.readUInt32BE(o); if (buf.toString('latin1', o + 4, o + 8) === 'IDAT') chunks.push(buf.subarray(o + 8, o + 8 + len)); o += 12 + len; }
  const raw = zlib.inflateSync(Buffer.concat(chunks));
  return { size, at: (x, y) => [...raw.subarray(y * (size * 4 + 1) + 1 + x * 4, y * (size * 4 + 1) + 5 + x * 4)] };
}

test('the app icon draws the same mark as the logo inside the app, and the page icon too', () => {
  const icons = fs.readFileSync(path.join(ROOT, 'ui/icons.js'), 'utf8');
  const literal = `export const MARK = { arcs: [${MARK.arcs.map((d) => `'${d}'`).join(', ')}], point: { cx: ${MARK.point.cx}, cy: ${MARK.point.cy}, r: ${MARK.point.r} } };`;
  assert.ok(icons.includes(literal), 'scripts/make-icons.js MARK must be ui/icons.js MARK');
  assert.equal(fs.readFileSync(path.join(ROOT, 'ui/icon.svg'), 'utf8'), svg(), 'ui/icon.svg is what the script draws now');
  // each arc is a U: down the left side, round the bottom, up the right side, ending level with where it started
  for (const d of MARK.arcs) {
    const segs = segments(d);
    const [x0, y0] = segs[0], [, , x1, y1] = segs.at(-1);
    assert.equal(y0, y1);
    assert.ok(x1 > x0);
    const bottom = Math.max(...segs.map((q) => q[3]));
    assert.ok(Math.abs(bottom - (16 + (x1 - x0) / 2)) < 1e-9, 'a half circle under the straight sides');
  }
});

test('the committed icons are what the script draws now (run node scripts/make-icons.js after changing it)', () => {
  const icon = pixels(path.join(ROOT, 'build/icon.png'));
  assert.equal(icon.size, 512);
  const fresh = render(512);
  for (const [x, y] of [[256, 256], [40, 40], [470, 470], [0, 0], [150, 270]]) assert.deepEqual(icon.at(x, y), [...fresh.subarray((y * 512 + x) * 4, (y * 512 + x) * 4 + 4)], `pixel ${x},${y}`);
  assert.equal(icon.at(0, 0)[3], 0, 'rounded corner is transparent');
  assert.deepEqual(icon.at(60, 60), [0x0c, 0x0c, 0x10, 255], 'a near-black square');
  const [r, g, b] = icon.at(256, 264);
  assert.ok(b > r && r > g && b > 200, 'a lilac point in the middle');
  assert.deepEqual(icon.at(128, 160).slice(0, 3), [255, 255, 255], 'the white outer arc on the left');
  assert.equal(pixels(path.join(ROOT, 'resources/tray.png')).size, 22);
});
