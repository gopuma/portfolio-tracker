/** Bare Korean codes resolve to KOSPI (.KS) or KOSDAQ (.KQ), not always .KS. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { koreanCandidates, pickListing } from '../src/services/instrumentService.js';

test('koreanCandidates: a six-digit code tries KOSPI, then KOSDAQ', () => {
  assert.deepEqual(koreanCandidates('005930'), ['005930.KS', '005930.KQ']);
  assert.deepEqual(koreanCandidates(' 247540 '), ['247540.KS', '247540.KQ']);
});

test('koreanCandidates: newer codes with a letter count too', () => {
  assert.deepEqual(koreanCandidates('0074k0'), ['0074K0.KS', '0074K0.KQ']);
});

test('koreanCandidates: full symbols pass through untouched', () => {
  for (const s of ['AAPL', '005930.KS', '247540.KQ', 'KRW=X', '^KS11', 'BRK-B', 'KRX-GOLD-SPOT']) {
    assert.deepEqual(koreanCandidates(s), [s]);
  }
});

test('pickListing: the listing that traded most recently wins, not the first one found', () => {
  // What Yahoo really answers for EcoPro BM (KOSDAQ): a stale .KS quote and the live .KQ one.
  const found = [
    { symbol: '247540.KS', meta: { price: 194000, time: '2024-07-19T20:00:00.000Z' } },
    { symbol: '247540.KQ', meta: { price: 93300, time: '2026-12-11T06:30:24.000Z' } },
  ];
  assert.equal(pickListing(found).symbol, '247540.KQ');
  // And Samsung (KOSPI): live .KS, stale .KQ.
  assert.equal(pickListing([
    { symbol: '005930.KS', meta: { time: '2026-12-11T06:30:12.000Z' } },
    { symbol: '005930.KQ', meta: { time: '2024-07-19T20:00:00.000Z' } },
  ]).symbol, '005930.KS');
});

test('pickListing: one found, none found, or no times', () => {
  assert.equal(pickListing([{ symbol: 'A.KS', meta: null }, { symbol: 'A.KQ', meta: { time: null } }]).symbol, 'A.KQ');
  assert.equal(pickListing([{ symbol: 'A.KS', meta: null }, { symbol: 'A.KQ', meta: null }]), null);
  assert.equal(pickListing([{ symbol: 'A.KS', meta: {} }, { symbol: 'A.KQ', meta: {} }]).symbol, 'A.KS');
});
