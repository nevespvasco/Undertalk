'use strict';
// ui/meter.js: the recording bar's level meter has six states (0 to 5 bars). The audio level arrives about 8 times a second; the bar is
// redrawn (HTML built, parsed and compared) only when the bars would change.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const load = () => import(path.join(__dirname, '..', 'ui', 'meter.js'));

test('meterBars: silence is 0, a loud signal is capped at 5, and it never throws on a missing level', async () => {
  const { meterBars } = await load();
  assert.equal(meterBars(0), 0);
  assert.equal(meterBars(undefined), 0);
  assert.equal(meterBars(null), 0);
  assert.equal(meterBars(1), 5);
  assert.equal(meterBars(50), 5);
  for (let v = 0; v <= 1; v += 0.01) assert.ok([0, 1, 2, 3, 4, 5].includes(meterBars(v)));
  assert.ok(meterBars(0.04) < meterBars(0.25), 'louder draws more bars');
});

test('sameBars: tiny changes in level do not need a redraw, a change of bars does', async () => {
  const { meterBars, sameBars } = await load();
  assert.equal(sameBars({ mic: 0.1000, system: 0 }, { mic: 0.1004, system: 0.00001 }), true);
  assert.equal(sameBars({ mic: 0.01, system: 0.2 }, { mic: 0.2, system: 0.2 }), false);
  assert.equal(sameBars({ mic: 0.2, system: 0.01 }, { mic: 0.2, system: 0.25 }), false);
  assert.equal(sameBars(undefined, { mic: 0, system: 0 }), true, 'no level yet is silence');
  const a = { mic: 0.3, system: 0.05 };
  assert.equal(sameBars(a, a), true);
  assert.equal(meterBars(a.mic), 5 - (meterBars(1) - meterBars(a.mic)), 'consistent with meterBars');
});
