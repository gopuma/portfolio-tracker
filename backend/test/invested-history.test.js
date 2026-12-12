/**
 * The value chart's invested line, cost-per-holding bars and bought/sold bars: cost basis
 * replayed from the ledger (average cost on a sell, each trade at its own day's FX), rolled
 * up by the same rules as the value so value − invested is the gain.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { monthlyAverageValues, dailyValues } from '../src/routes/portfolios.js';
import { transactionsToEvents } from '../src/services/ledgerService.js';

const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} ≠ ${b}`);
let id = 0;
const tx = (side, trade_date, shares, price, symbol = 'A', currency = 'USD') =>
  ({ id: ++id, symbol, account: '', side, shares, price, currency, trade_date });
const events = txns => transactionsToEvents(txns, {}, { A: 1, B: 2 }, true);
const px = (instrument_id, date, close) => ({ instrument_id, date, close });
const keyOf = (res, sym) => res.symbols.find(s => s.symbol === sym).key;

test('daily: invested adds each buy at cost and takes a sell out at the average', () => {
  const txns = [tx('buy', '2026-01-05', 10, 100), tx('buy', '2026-01-06', 10, 120), tx('sell', '2026-01-07', 5, 150)];
  const prices = [px(1, '2026-01-05', 100), px(1, '2026-01-06', 120), px(1, '2026-01-07', 150)];
  const res = dailyValues(events(txns), prices, [], 'USD');
  const a = keyOf(res, 'A');
  assert.deepEqual(res.points.map(p => p.invested), [1000, 2200, 2200 * 15 / 20]);
  near(res.points[2].cost[a], 1650);
  near(res.points[0].buy[a], 1000);
  near(res.points[1].buy[a], 1200);
  near(res.points[2].sell[a], 750); // proceeds: 5 × 150
  assert.equal(res.points[2].buy, undefined);
  // value − invested = gain: 15 × 150 − 1650
  near(res.points[2].total - res.points[2].invested, 600);
});

test('monthly: invested is averaged like the value; buys land in their own month', () => {
  // 10 shares from Jan 5, 10 more on Jan 7: invested 1000, 1000, 2000 over three closes.
  const txns = [tx('buy', '2026-01-05', 10, 100), tx('buy', '2026-01-07', 10, 100), tx('buy', '2026-01-31', 1, 100)];
  const prices = [px(1, '2026-01-05', 100), px(1, '2026-01-06', 100), px(1, '2026-01-07', 100), px(1, '2026-02-02', 100)];
  const res = monthlyAverageValues(events(txns), prices, [], 'USD');
  const a = keyOf(res, 'A');
  const [jan, feb] = res.points;
  near(jan.invested, (1000 + 1000 + 2000) / 3);
  near(jan.invested, jan.total); // flat price: no gain
  // The Jan 31 (Saturday) buy first counts on Feb 2's close, but it is January's money.
  near(jan.buy[a], 2100);
  assert.equal(feb.buy, undefined);
  near(feb.invested, 2100);
});

test('each trade converts at its own day\'s rate, and cash counts at face', () => {
  const txns = [
    tx('buy', '2026-01-05', 10, 100),                        // $1,000 at ₩1,400
    { ...tx('deposit', '2026-01-05', 500000, 1, 'CASH:KRW', 'KRW') },
  ];
  const prices = [px(1, '2026-01-05', 100), px(1, '2026-01-06', 100)];
  const fx = [{ date: '2026-01-05', fx: 1400 }, { date: '2026-01-06', fx: 1500 }];
  const res = dailyValues(events(txns), prices, fx, 'KRW');
  // Value moves with the won; invested stays at what the money was worth when it went in.
  near(res.points[0].invested, 1_400_000 + 500_000);
  near(res.points[1].invested, 1_400_000 + 500_000);
  near(res.points[1].total, 1_500_000 + 500_000);
  // Deposits are not buys.
  assert.deepEqual(Object.keys(res.points[0].buy), [keyOf(res, 'A')]);
});

test('backfilled periods have no invested figure', () => {
  const txns = [tx('buy', '2026-03-02', 10, 100)];
  const prices = [px(1, '2026-01-05', 90), px(1, '2026-03-02', 100)];
  const res = monthlyAverageValues(events(txns), prices, [], 'USD', '2026-01-01');
  assert.equal(res.points[0].backfill, true);
  assert.equal(res.points[0].invested, null);
  near(res.points.at(-1).invested, 1000);
});
