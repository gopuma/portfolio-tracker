/**
 * The daily top-up of scenario_history: how far back each series fetches, and when the
 * stored rows must be re-based onto Yahoo's newest adjusted closes.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { topUpDays, rebaseFactor, fullHistoryDays, TOP_UP_DAYS } from '../src/services/scenarioHistory.js';

test('top-up window: a month normally, past the last stored day after a gap, everything when empty', () => {
  assert.equal(topUpDays('2026-12-04', '2026-12-07'), TOP_UP_DAYS);
  assert.equal(topUpDays('2026-09-01', '2026-12-07'), 97 + 3); // 97 days off, plus the margin
  assert.equal(topUpDays(null, '2026-12-07'), fullHistoryDays(Date.parse('2026-12-07T00:00:00Z')));
  assert.ok(fullHistoryDays(Date.parse('2026-12-07T00:00:00Z')) > 365 * 41); // back to 1985
});

test('rebase: a dividend since the last load scales the stored rows; rounding does not', () => {
  // QQQ-like: a 0.15% quarterly dividend re-bases every earlier adjusted close.
  assert.ok(Math.abs(rebaseFactor(650.99, 650.99 * 0.9985) - 0.9985) < 1e-12);
  // Stored with 8 decimals vs Yahoo's float: the same price.
  assert.equal(rebaseFactor(650.99000000, 650.98999023), null);
  assert.equal(rebaseFactor(26726.390625, 26726.390625), null); // an index: never re-based
  // Nothing to compare against.
  assert.equal(rebaseFactor(0, 10), null);
  assert.equal(rebaseFactor(10, NaN), null);
});

test('summary: "through" is the oldest Yahoo series date; FRED lags on its own and failures are listed', async () => {
  const { summarizeLabHistory } = await import('../src/services/scenarioHistory.js');
  const s = summarizeLabHistory([
    { series: '^NDX', rows: 20, latest: '2026-12-04' },
    { series: 'TQQQ', rows: 20, latest: '2026-12-03', rebased: 0.9985 },
    { series: 'SOXL', rows: 0, error: 'Too Many Requests', latest: '2026-11-27' },
    { series: 'FRED:DEXKOUS', rows: 24, latest: '2026-11-23' },
  ]);
  assert.equal(s.through, '2026-12-03');
  assert.deepEqual([s.ok, s.total], [3, 4]);
  assert.deepEqual(s.failed.map(f => f.series), ['SOXL']);
  assert.deepEqual(s.rebased, ['TQQQ×0.99850']);
});
