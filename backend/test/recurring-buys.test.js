import test from 'node:test';
import assert from 'node:assert/strict';
import { replayPlan, targetDate, monthsBetween, parseAllocation, allocationSymbols } from '../src/services/recurringBuys.js';

const day = (fx, a, b) => ({ 'KRW=X': fx, AAA: a, BBB: b });

test('recurring buys: dates, weights and whole shares, with leftovers waiting in each pot', () => {
  assert.equal(targetDate('2026-02', 31), '2026-02-28');
  assert.deepEqual(monthsBetween('2025-11', '2026-02'), ['2025-11', '2025-12', '2026-01', '2026-02']);
  assert.deepEqual(parseAllocation('AAA:3,BBB:1').map(a => a.weight), [0.75, 0.25]);
  const closes = new Map([
    ['2026-01-26', day(1000, 100, 300)],          // the 25th was a Sunday
    ['2026-02-25', { 'KRW=X': 1000, AAA: 100 }],  // BBB has no close yet that day
    ['2026-02-26', day(1000, 100, 300)],
  ]);
  // $1,000 a month: AAA gets $750 (7 shares, $50 left), BBB $250 (0 shares, waits).
  const plan = { krw_amount: 1_000_000, allocation: 'AAA:3,BBB:1', day_of_month: 25, start_month: '2026-01', reinvest_dividends: 0 };
  const { events, pots, held } = replayPlan({ plan, closes, today: '2026-03-20' });
  assert.deepEqual(events.map(e => [e.key, e.date]), [['M:2026-01', '2026-01-26'], ['M:2026-02', '2026-02-26']]);
  assert.deepEqual(events[0].buys, [{ symbol: 'AAA', shares: 7, price: 100 }]);
  assert.equal(events[0].cash, 300, 'what was not spent stays as cash');
  // February: AAA pot $50 + $750 = $800 → 8 shares; BBB pot $250 + $250 = $500 → 1 share, $200 left.
  assert.deepEqual(events[1].buys, [{ symbol: 'AAA', shares: 8, price: 100 }, { symbol: 'BBB', shares: 1, price: 300 }]);
  assert.deepEqual(held, { AAA: 15, BBB: 1 });
  assert.deepEqual(pots, { AAA: 0, BBB: 200 });
});

test('recurring buys: dividends after tax, on shares held before the ex-date, split by weight; cash in cents', () => {
  const closes = new Map([
    ['2026-01-26', day(1300, 100, 300)],
    ['2026-02-10', day(1300, 100, 300)],
    ['2026-02-25', day(1300, 100, 300)],
  ]);
  const plan = { krw_amount: 1_000_000, allocation: 'AAA:3,BBB:1', day_of_month: 25, start_month: '2026-01', reinvest_dividends: 1, dividend_tax_pct: 15 };
  const dividends = { AAA: [{ date: '2026-02-10', amount: 0.333 }, { date: '2026-01-20', amount: 99 }] };
  const { events } = replayPlan({ plan, closes, dividends, today: '2026-02-28' });
  assert.deepEqual(events.map(e => e.key), ['M:2026-01', 'D:AAA:2026-02-10', 'M:2026-02'], 'no dividend before any shares were held');
  assert.equal(events[0].income, 769.23, '₩1,000,000 at 1,300 is $769.23, rounded down to the cent');
  const div = events[1];
  assert.equal(div.income, 1.41, '5 shares × $0.333, 15% withheld = $1.415 → $1.41');
  assert.deepEqual(div.buys, [], 'too little for a share: it waits');
  for (const e of events) assert.equal(e.cash, Math.round(e.cash * 100) / 100, 'cash moves in whole cents');
});

test('recurring buys: a slot switches security on a date and keeps the old shares', () => {
  const closes = new Map([
    ['2026-01-26', { 'KRW=X': 1000, OLD: 100, NEW: 50 }],
    ['2026-02-25', { 'KRW=X': 1000, NEW: 50 }], // OLD no longer needed after the switch
  ]);
  const plan = { krw_amount: 1_000_000, allocation: 'OLD>NEW@2026-02-01:1', day_of_month: 25, start_month: '2026-01', reinvest_dividends: 0 };
  assert.deepEqual(allocationSymbols(parseAllocation(plan.allocation)), ['OLD', 'NEW']);
  const { events, held } = replayPlan({ plan, closes, today: '2026-02-28' });
  assert.deepEqual(events.map(e => e.buys), [[{ symbol: 'OLD', shares: 10, price: 100 }], [{ symbol: 'NEW', shares: 20, price: 50 }]]);
  assert.deepEqual(held, { OLD: 10, NEW: 20 });
});

test('recurring buys: before a split only whole real shares, recorded in adjusted shares', () => {
  // A 3-for-1 split on 2026-03-01: before it a real share cost 3 × the adjusted $30 = $90.
  const px = { 'KRW=X': 1000, AAA: 30 };
  const closes = new Map([['2026-01-26', px], ['2026-02-25', px], ['2026-03-25', px]]);
  const plan = { krw_amount: 100_000, allocation: 'AAA', day_of_month: 25, start_month: '2026-01', reinvest_dividends: 0 };
  const splits = { AAA: [{ date: '2026-03-01', ratio: 3 }] };
  const { events, pots, held } = replayPlan({ plan, closes, splits, today: '2026-03-31' });
  // January, $100: one real share ($90) = 3 adjusted shares, $10 left (not 3.33 shares).
  assert.deepEqual(events[0].buys, [{ symbol: 'AAA', shares: 3, price: 30 }]);
  assert.equal(events[0].cash, 10);
  // February, $10 + $100 = $110: still one real share, $20 left.
  assert.deepEqual(events[1].buys, [{ symbol: 'AAA', shares: 3, price: 30 }]);
  // March, after the split, $20 + $100 = $120: 4 shares at $30, nothing left.
  assert.deepEqual(events[2].buys, [{ symbol: 'AAA', shares: 4, price: 30 }]);
  assert.equal(events[2].cash, -20, 'the cash row is what came in minus what was spent');
  assert.deepEqual(pots, { AAA: 0 });
  assert.deepEqual(held, { AAA: 10 });
});
