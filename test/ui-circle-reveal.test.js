'use strict';
// ui/circle-reveal.js: the theme change and the Studio/Insights switch grow from the clicked button as a circle (View Transitions), and falls back to an
// instant switch when the browser lacks the API, the user asked for reduced motion, or the page would look the same.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const load = () => import(path.join(__dirname, '..', 'ui', 'circle-reveal.js'));

// Fake just enough browser: the current theme, whether the OS is dark / wants less motion, and a spy on startViewTransition.
function fakeBrowser({ current = 'light', osDark = false, reduce = false, vt = true } = {}) {
  const calls = { vt: 0, animate: [] };
  const root = { dataset: { theme: current }, animate: (...a) => { calls.animate.push(a); return {}; } };
  const doc = { documentElement: root };
  if (vt) doc.startViewTransition = (cb) => {
    calls.vt++;
    const done = Promise.resolve().then(cb);
    return { ready: Promise.resolve(), updateCallbackDone: done, finished: done };
  };
  globalThis.document = doc;
  globalThis.matchMedia = (q) => ({ matches: q.includes('reduced-motion') ? reduce : q.includes('dark') ? osDark : false });
  return calls;
}
test.afterEach(() => { delete globalThis.document; delete globalThis.matchMedia; });

test('circleRadius: distance to the farthest viewport corner', async () => {
  const { circleRadius } = await load();
  assert.equal(circleRadius(0, 0, 300, 400), 500);
  assert.equal(circleRadius(300, 400, 300, 400), 500);
  assert.equal(circleRadius(150, 0, 300, 400), Math.hypot(150, 400));
});

test('swapTheme: animates with a view transition when the look changes', async () => {
  const { swapTheme } = await load();
  const calls = fakeBrowser({ current: 'light' });
  let ran = 0;
  await swapTheme('dark', { x: 10, y: 20 }, () => { ran++; });
  assert.equal(calls.vt, 1);
  assert.equal(ran, 1);
});

test('swapTheme: no animation without the API, with reduced motion, or when the look is unchanged', async () => {
  const { swapTheme } = await load();
  for (const opts of [{ vt: false }, { reduce: true }, { current: 'system', osDark: false }]) {
    const calls = fakeBrowser({ current: 'light', ...opts });
    let ran = 0;
    await swapTheme(opts.current === 'system' ? 'light' : 'dark', { x: 0, y: 0 }, () => { ran++; });
    assert.equal(calls.vt, 0, JSON.stringify(opts));
    assert.equal(ran, 1, JSON.stringify(opts));
  }
});

test('swapTheme: a failing update reaches the caller', async () => {
  const { swapTheme } = await load();
  fakeBrowser({ current: 'light' });
  await assert.rejects(swapTheme('dark', { x: 0, y: 0 }, () => { throw new Error('save failed'); }), /save failed/);
  fakeBrowser({ current: 'light', reduce: true });
  await assert.rejects(swapTheme('dark', { x: 0, y: 0 }, async () => { throw new Error('save failed'); }), /save failed/);
});

test('centreOf: the middle of an element, or of the window when there is none', async () => {
  const { centreOf } = await load();
  globalThis.innerWidth = 800; globalThis.innerHeight = 600;
  try {
    assert.deepEqual(centreOf({ getBoundingClientRect: () => ({ left: 10, top: 20, width: 100, height: 40 }) }), { x: 60, y: 40 });
    assert.deepEqual(centreOf(null), { x: 400, y: 300 });
  } finally { delete globalThis.innerWidth; delete globalThis.innerHeight; }
});

test('circleReveal: animates by default, is instant without the API or with reduced motion, and passes a failure on', async () => {
  const { circleReveal } = await load();
  let calls = fakeBrowser();
  let ran = 0;
  await circleReveal({ x: 1, y: 2 }, () => { ran++; });
  assert.equal(calls.vt, 1); assert.equal(ran, 1);
  for (const opts of [{ vt: false }, { reduce: true }]) {
    calls = fakeBrowser(opts); ran = 0;
    await circleReveal({ x: 1, y: 2 }, () => { ran++; });
    assert.equal(calls.vt, 0, JSON.stringify(opts)); assert.equal(ran, 1);
  }
  fakeBrowser();
  await assert.rejects(circleReveal({ x: 0, y: 0 }, async () => { throw new Error('boom'); }), /boom/);
});

test('circleReveal: the theme keeps its slow-then-fast circle from nothing; a caller can pass its own motion', async () => {
  const { circleReveal, WORKSPACE_MOTION } = await load();
  globalThis.innerWidth = 800; globalThis.innerHeight = 600;
  try {
    let calls = fakeBrowser();
    await circleReveal({ x: 10, y: 20 }, () => {});
    await Promise.resolve();
    let [kf, opts] = calls.animate[0];
    assert.equal(kf.clipPath[0], 'circle(0px at 10px 20px)');
    assert.equal(opts.duration, 600);
    assert.equal(opts.easing, 'cubic-bezier(.7, 0, .84, 0)');

    calls = fakeBrowser();
    await circleReveal({ x: 10, y: 20 }, () => {}, WORKSPACE_MOTION);
    await Promise.resolve();
    [kf, opts] = calls.animate[0];
    assert.equal(kf.clipPath[0], `circle(${WORKSPACE_MOTION.from}px at 10px 20px)`, 'it starts as big as the control, not as a hidden dot');
    assert.equal(opts.duration, WORKSPACE_MOTION.duration);
    assert.match(opts.easing, /^cubic-bezier\(\.2, ?\.6, ?\.3, ?1\)$/, 'ease-out: the circle is already moving fast on the first frame');
    assert.ok(WORKSPACE_MOTION.duration <= 520, 'about half a second');
  } finally { delete globalThis.innerWidth; delete globalThis.innerHeight; }
});

test('circleReveal: resolves with the transition, so a caller can wait for the circle to finish', async () => {
  const { circleReveal } = await load();
  fakeBrowser();
  const vt = await circleReveal({ x: 0, y: 0 }, () => {});
  assert.ok(vt && 'finished' in vt);
});
