import test from 'node:test';
import assert from 'node:assert/strict';
import { MOODS, UP_MOODS, DOWN_MOODS, moodOf, isUpMood, feltPath, nerveStats } from '../src/planMood.js';

// A daily path from balances and money paid in (all held in the fund, for simplicity).
const path = (values, paid) => values.map((v, k) => ({ fund: v, cash: 0, paid: Array.isArray(paid) ? paid[k] : paid }));
const dates = n => Array.from({ length: n }, (_, k) => new Date(Date.parse('2020-01-01T00:00:00Z') + k * 86_400_000).toISOString().slice(0, 10));

test('moods by how far the balance is from the baseline: calm within 10%, then up or down', () => {
  assert.deepEqual([0, 0.09, -0.09, 0.1, 0.45, 0.8, 1.5].map(v => moodOf(v).key), ['calm', 'calm', 'calm', 'optimism', 'excitement', 'thrill', 'euphoria']);
  assert.deepEqual([-0.1, -0.3, -0.6, -0.9].map(v => moodOf(v).key), ['uneasy', 'fear', 'panic', 'despair']);
  assert.equal(isUpMood(moodOf(0.5)), true);
  assert.equal(isUpMood(moodOf(-0.5)), false);
  assert.equal(MOODS.length, UP_MOODS.length + DOWN_MOODS.length);
});

test('baseline: the balance against it, falling back to what was paid in when a path has none', () => {
  const f = feltPath([{ fund: 150, cash: 0, paid: 100, base: 120 }, { fund: 60, cash: 0, paid: 100, base: 121 }, { fund: 90, cash: 0, paid: 100 }], dates(3));
  assert.ok(Math.abs(f.vsBase[0] - (150 / 120 - 1)) < 1e-12);
  assert.ok(Math.abs(f.vsBase[1] - (60 / 121 - 1)) < 1e-12);
  assert.equal(f.base[2], 100); // no baseline on the point: the money paid in
  assert.ok(Math.abs(f.vsBase[2] + 0.1) < 1e-12);
});

test('longest below the baseline, apart from below what was paid in', () => {
  // Paid 100; the baseline creeps up past the balance, which stays at the 100 paid in. A
  // balance 1% under the baseline (100 vs 101) is already past the 0.5% tolerance.
  const pts = [100, 101, 102, 103, 104, 110].map((base, k) => ({ fund: [100, 100, 100, 100, 100, 120][k], cash: 0, paid: 100, base }));
  const s = nerveStats(pts, dates(6));
  assert.equal(s.belowPaid, null);
  assert.deepEqual([s.belowBase.from, s.belowBase.to, s.belowBase.recovered], ['2020-01-02', '2020-01-06', true]);
  assert.equal(s.shareBelowBase, 4 / 6);
});

test('year gain: growth over the past 12 months, new deposits not counted as profit', () => {
  // Daily for two years: flat at 100 for a year, then +100 paid in, then the fund doubles.
  const n = 731, d = dates(n);
  const pts = [];
  for (let k = 0; k < n; k++) {
    const paid = k < 400 ? 100 : 200;
    const v = k < 400 ? 100 : k < 600 ? 200 : 400;
    pts.push({ fund: v, cash: 0, paid });
  }
  const f = feltPath(pts, d);
  assert.equal(f.yearGain[399], 0); // flat for a year
  assert.ok(Math.abs(f.yearGain[450]) < 1e-12); // the deposit is not a gain
  assert.ok(Math.abs(f.yearGain[700] - 1) < 1e-12); // doubled within the past year
  // A year before day 700 is day 335: balance 100, 100 paid in. Now 400 with 200 paid in:
  // the balance rose 300, of which 100 was new money, so the year's profit is 200.
  assert.equal(f.yearMoney[700], (400 - 100) - (200 - 100));
});

test('drop from the high: the balance against the highest balance so far', () => {
  const f = feltPath(path([100, 120, 90, 60, 130], 100), dates(5));
  assert.deepEqual([...f.peak], [100, 120, 120, 120, 130]);
  assert.deepEqual([...f.peakAt], [0, 1, 1, 1, 4]);
  assert.ok(Math.abs(f.drop[3] - (60 / 120 - 1)) < 1e-12);
  assert.equal(f.drop[4], 0);
});

test('nerve stats: biggest fall in money, longest below a high, longest below what was paid in', () => {
  // Paid in 100 up front; the balance rises to 120, falls to 60, and gets back above 120 on day 6.
  const v = [100, 120, 100, 80, 60, 90, 125, 110];
  const s = nerveStats(path(v, 100), dates(v.length));
  assert.equal(s.maxDrop.amount, 60);
  assert.deepEqual([s.maxDrop.from, s.maxDrop.to], ['2020-01-02', '2020-01-05']);
  // Below the day-1 high of 120 from Jan 2 until Jan 7, when it reached 125.
  assert.deepEqual([s.underHigh.from, s.underHigh.to, s.underHigh.recovered], ['2020-01-02', '2020-01-07', true]);
  // Below the 100 paid in on days 3–5 (80, 60, 90), back above on day 6.
  assert.deepEqual([s.belowPaid.from, s.belowPaid.to, s.belowPaid.recovered], ['2020-01-04', '2020-01-07', true]);
  assert.equal(s.shareBelowPaid, 3 / 8);
  // Under a year old: the best stretch since the start is from day 0 (100) to day 6 (125).
  assert.equal(s.bestYear.amount, 25);
});

test('a fall still unrecovered at the end is reported as such', () => {
  const v = [100, 150, 70];
  const s = nerveStats(path(v, 100), dates(3));
  assert.equal(s.underHigh.recovered, false);
  assert.equal(s.underHigh.to, '2020-01-03');
  assert.equal(s.belowPaid.recovered, false);
});

test('deposits count as paid in, and a commission-sized shortfall is not "below what was paid"', () => {
  // Saving 100 a step: the balance trails the money paid in only by a commission's worth.
  const paid = [100, 200, 300];
  const s = nerveStats(path([99.9, 199.8, 299.7], paid), dates(3));
  assert.equal(s.belowPaid, null);
  assert.equal(s.shareBelowPaid, 0);
});

test('a plan that only rises never falls', () => {
  const s = nerveStats(path([100, 110, 121], 100), dates(3));
  assert.equal(s.maxDrop, null);
  assert.equal(s.underHigh, null);
  assert.equal(s.belowPaid, null);
  assert.ok(Math.abs(s.bestYear.amount - 21) < 1e-9);
  assert.ok(Math.abs(s.bestYear.pct - 0.21) < 1e-12);
});
