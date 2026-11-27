'use strict';
const assert = require('node:assert/strict');
const nyra = require('../script.js');

function record({ sleepH = 8, quality = 4, focus = 4, mg = 0, time = null } = {}) {
  return {
    sleepMin: Math.round(sleepH * 60), quality, conc: focus,
    caf: mg > 0 ? 'yes' : 'none', cafMg: mg, cafTime: mg > 0 ? time : null
  };
}

// Different profiles must produce meaningfully different findings and plans.
const profileA = record({ sleepH: 5.5, quality: 2, focus: 1 });
const profileB = record({ sleepH: 8.5, quality: 4, focus: 1 });
const profileC = record({ sleepH: 9, quality: 5, focus: 5 });
const profileD = record({ sleepH: 7, quality: 3, focus: 2, mg: 180, time: 16 * 60 + 30 });

assert.match(nyra.dailyFindings(profileA).combined, /thời lượng ngủ dưới 8 giờ/);
assert.match(nyra.dailyFindings(profileB).combined, /môi trường học/);
assert.match(nyra.dailyFindings(profileC).combined, /mức tích cực/);
assert.notDeepEqual(nyra.dayPlan(profileA), nyra.dayPlan(profileB));
assert.ok(nyra.dayPlan(profileA).some(x => x.id === 'sleep'));
assert.ok(nyra.dayPlan(profileB).some(x => x.id === 'focus'));
assert.ok(nyra.dayPlan(profileC).some(x => x.id === 'maintain'));
assert.ok(nyra.dayPlan(profileD).some(x => x.id === 'caffeine-amount'));
assert.ok(nyra.dayPlan(profileD).some(x => x.id === 'caffeine-time'));

// Same input must be deterministic.
assert.deepEqual(nyra.dayPlan(profileA), nyra.dayPlan(profileA));
assert.equal(nyra.dailyFindings(profileA).combined, nyra.dailyFindings(profileA).combined);

// The 7-day analysis must calculate personal medians and caffeine use descriptively.
const history = {};
for (let i = 0; i < 7; i++) {
  const d = new Date(2026, 10, 22 + i);
  const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  history[key] = record({
    sleepH: i < 4 ? 6 : 8.5,
    quality: i < 4 ? 2 : 4,
    focus: i < 4 ? 2 : 4,
    mg: i < 3 ? 120 : 0,
    time: i < 3 ? 17 * 60 : null
  });
}
const trend = nyra.assess(history, '2026-11-28');
assert.equal(trend.daysWithData, 7);
assert.equal(trend.sleepN, 7);
assert.ok(trend.findings.some(x => x.id === 'caffeine'));
assert.ok(trend.findings.some(x => x.id === 'caffeine-focus'));
assert.ok(trend.suggestions.some(x => x.id === 'sleep'));

// Older fields no longer collected by the current form are cleared on update.
const updated = nyra.buildRecord(
  { sleepH: 8, quality: 4, focus: 4, mg: 0, time: null },
  { bed: 1300, wake: 400, energy: 2, mood: 1, ctx: ['heavy'] }
);
assert.equal(updated.bed, null);
assert.equal(updated.wake, null);
assert.equal(updated.energy, null);
assert.equal(updated.mood, null);
assert.deepEqual(updated.ctx, []);

// Validation still rejects missing and invalid inputs.
assert.ok(nyra.validateEntry({ date: '2026-11-28', today: '2026-11-28', mg: 0, time: null, sleepH: 8, quality: 4, focus: 4 }).length === 0);
assert.ok(nyra.validateEntry({ date: '2026-11-28', today: '2026-11-28', mg: 0, time: null, sleepH: 8, quality: 0, focus: 6 }).length >= 2);

console.log('NYRA logic tests: PASS');
