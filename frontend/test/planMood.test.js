import test from 'node:test';
import assert from 'node:assert/strict';
import { MOODS, moodOf, feltPath, nerveStats } from '../src/planMood.js';

// A daily path from balances and money paid in (all held in the fund, for simplicity).
const path = (values, paid) => values.map((v, k) => ({ fund: v, cash: 0, paid: Array.isArray(paid) ? paid[k] : paid }));
const dates = n => Array.from({ length: n }, (_, k) => new Date(Date.parse('2020-01-01T00:00:00Z') + k * 86_400_000).toISOString().slice(0, 10));

test('moods by depth: under 10% calm, then uneasy, fear, panic, despair', () => {
  assert.deepEqual([0, -0.05, -0.1, -0.3, -0.6, -0.9].map(d => moodOf(d).key), ['calm', 'calm', 'uneasy', 'fear', 'panic', 'despair']);
  assert.equal(MOODS.length, 5);
});

test('drop from the high: the balance against the highest balance so far', () => {
  const f = feltPath(path([100, 120, 90, 60, 130], 100));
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
});
