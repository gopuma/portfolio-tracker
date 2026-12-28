import test from 'node:test';
import assert from 'node:assert/strict';
import { parseTickers, isStale, MAX_TICKERS } from '../src/services/labTickers.js';
import { dividendYields } from '../src/services/scenarioHistory.js';

test('lab tickers: cleaned, de-duplicated, and only symbols Yahoo could have', () => {
  assert.deepEqual(parseTickers(' qqq, schd ,QQQ,005930.ks,brk-b,^gspc'), ['QQQ', 'SCHD', '005930.KS', 'BRK-B', '^GSPC']);
  assert.throws(() => parseTickers(''), /at least one/);
  assert.throws(() => parseTickers('FRED:DTB3'), /Not a ticker/);
  assert.throws(() => parseTickers('A B'), /Not a ticker/);
  assert.throws(() => parseTickers(Array.from({ length: MAX_TICKERS + 1 }, (_, i) => `T${i}`).join(',')), /At most/);
});

test('lab tickers: topped up when more than a long weekend behind', () => {
  assert.equal(isStale(null, '2026-12-28'), true);
  assert.equal(isStale('2026-12-24', '2026-12-28'), false);
  assert.equal(isStale('2026-12-18', '2026-12-28'), true);
});

test('lab tickers: a dividend as a share of the close the day before it went ex', () => {
  const bars = [
    { trade_date: '2026-03-20', close_px: 100 },
    { trade_date: '2026-03-23', close_px: 80 },
    { trade_date: '2026-03-24', close_px: 79 },
    { trade_date: '2026-06-22', close_px: 90 },
  ];
  assert.deepEqual(dividendYields(bars, [
    { ex_date: '2026-03-20', amount: 1 },   // no close before it in the window: left out
    { ex_date: '2026-03-24', amount: 0.8 }, // 0.8 ÷ 80
    { ex_date: '2026-06-23', amount: 0.45 }, // 0.45 ÷ 90
  ]), [{ date: '2026-03-24', value: 0.01 }, { date: '2026-06-23', value: 0.005 }]);
});
