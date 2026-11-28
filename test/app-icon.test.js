'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const { LOGO, segments, render } = require('../scripts/make-icons');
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

test('the app icon draws the same waveform as the logo inside the app, and the page icon too', () => {
  const icons = fs.readFileSync(path.join(ROOT, 'ui/icons.js'), 'utf8');
  assert.ok(icons.includes(`logo: '<path d="${LOGO}"/>'`), 'scripts/make-icons.js LOGO must be ui/icons.js `logo`');
  assert.ok(fs.readFileSync(path.join(ROOT, 'ui/icon.svg'), 'utf8').includes(`d="${LOGO}"`), 'ui/icon.svg draws the same line');
  const segs = segments(LOGO);
  assert.deepEqual(segs[0].slice(0, 2), [4, 13.5]);
  assert.deepEqual(segs.at(-1).slice(2), [20, 11.5], 'the path ends where the relative moves add up to (curves, then h1)');
});

test('the committed icons are what the script draws now (run node scripts/make-icons.js after changing it)', () => {
  const icon = pixels(path.join(ROOT, 'build/icon.png'));
  assert.equal(icon.size, 512);
  const fresh = render(512);
  for (const [x, y] of [[256, 256], [40, 40], [470, 470], [0, 0], [150, 270]]) assert.deepEqual(icon.at(x, y), [...fresh.subarray((y * 512 + x) * 4, (y * 512 + x) * 4 + 4)], `pixel ${x},${y}`);
  assert.equal(icon.at(0, 0)[3], 0, 'rounded corner is transparent');
  const [r, g, b] = icon.at(60, 60), [r2, g2, b2] = icon.at(450, 450);
  assert.ok(b > r && b > g && r > r2 && b > b2, 'lavender, lighter at the top left');
  assert.deepEqual(icon.at(270, 200).slice(0, 3), [255, 255, 255], 'the white line crosses the middle');
  assert.equal(pixels(path.join(ROOT, 'resources/tray.png')).size, 22);
});
