import test from 'node:test';
import assert from 'node:assert/strict';
import { annualizedReturn } from '../src/inception.js';

test('annualized: one purchase growing 10% a year for two years', () => {
  const r = annualizedReturn([['2024-01-01', 1000]], '2026-01-01', 1210);
  assert.ok(Math.abs(r - 0.1) < 0.001, String(r));
});

test('annualized: money paid in later counts only from its own date', () => {
  // $1,000 now and $1,000 a year later, worth $2,310 two years in: 10% a year on both.
  const r = annualizedReturn([['2024-01-01', 1000], ['2025-01-01', 1000]], '2026-01-01', 1000 * 1.21 + 1000 * 1.1);
  assert.ok(Math.abs(r - 0.1) < 0.002, String(r));
});

test('annualized: a sale takes money out; losses come out negative', () => {
  const r = annualizedReturn([['2024-01-01', 1000], ['2025-01-01', -500]], '2026-01-01', 300);
  assert.ok(r < 0, String(r));
});

test('annualized: none under a year of history, or with nothing invested', () => {
  assert.equal(annualizedReturn([['2025-06-01', 1000]], '2026-01-01', 1100), null);
  assert.equal(annualizedReturn([], '2026-01-01', 0), null);
  assert.equal(annualizedReturn(undefined, '2026-01-01', 0), null);
});
