import test from 'node:test';
import assert from 'node:assert/strict';
import { dividendSummary, yearBefore } from '../src/services/dividendSummary.js';

const series = obj => new Map(Object.entries(obj).map(([sym, pts]) => [sym, Object.entries(pts).map(([d, v]) => ({ d, v }))]));
const usd = (amount) => amount; // single-currency portfolio
const buy = (d, n, price, account = '') => ({ symbol: 'J', account, side: 'buy', shares: n, price, currency: 'USD', trade_date: d });
const sell = (d, n, price, account = '') => ({ ...buy(d, n, price, account), side: 'sell' });
const lot = (shares, cost, account = '') => ({
  symbol: 'J', account, shares, cost_price: cost, currency: 'USD', display_name: 'J fund',
  market_value_base: shares * 50, cost_basis_base: shares * cost,
});
const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} ≠ ${b}`);

test('yearBefore moves the date back one calendar year', () => {
  assert.equal(yearBefore('2026-12-12'), '2025-12-12');
});

test('yields use the last 12 months of dividends; earned dividends follow buys and sells', () => {
  // $0.50 a month. Before the window: 2025-12-01 (excluded from the 12-month sum).
  const dividends = series({ J: {
    '2025-12-01': 0.5, '2026-01-02': 0.5, '2026-02-02': 0.5, '2026-03-02': 0.5, '2026-04-01': 0.5,
    '2026-05-01': 0.5, '2026-06-01': 0.5, '2026-07-01': 0.5, '2026-08-03': 0.5, '2026-09-01': 0.5,
    '2026-10-01': 0.5, '2026-11-02': 0.5, '2026-12-01': 0.5,
  } });
  const txns = [
    buy('2026-03-01', 100, 40),  // in time for Mar 2 onward
    sell('2026-06-01', 60, 45),  // sold ON the May→Jun ex-date: Jun 1 still paid on 100
    buy('2026-09-01', 60, 48),   // bought ON the Sep 1 ex-date: misses Sep 1
  ];
  // After the trades: 100 shares, average cost (40·40 + 60·48)/100 = 44.8.
  const r = dividendSummary({
    txns, holdings: [lot(100, 44.8)], dividends, latest: new Map([['J', 50]]),
    toBase: usd, today: '2026-12-12', taxRate: () => 0.15,
  });
  const j = r.by_symbol[0];
  near(j.dividends_12m, 6);          // 12 payments in (2025-12-12, 2026-12-12]
  assert.equal(j.payments_12m, 12);
  near(j.dividend_yield, 6 / 50);
  near(j.yield_on_cost, 6 / 44.8);
  near(j.annual_income, 600);
  near(j.annual_income_after_tax, 510);
  // Held: Mar 2–Jun 1 (4 ex-dates × 100), Jul 1–Sep 1 (3 × 40), Oct 1–Dec 1 (3 × 100).
  const earnedPreTax = 0.5 * (4 * 100 + 3 * 40 + 3 * 100);
  near(j.earned, earnedPreTax * 0.85);
  // Total return: value now − buys + sells + dividends after tax, over money put in.
  const invested = 100 * 40 + 60 * 48;
  const profit = 100 * 50 - invested + 60 * 45 + earnedPreTax * 0.85;
  near(j.total_return.profit, profit);
  near(j.total_return.return, profit / invested);
  near(r.totals.dividend_yield, 600 / 5000);
  near(r.totals.yield_on_cost, 600 / 4480);
  near(r.totals.total_return.profit, profit);
});

test('each account is taxed on its own, and tax-deferred accounts pay no withholding', () => {
  const dividends = series({ J: { '2026-06-01': 1 } });
  const txns = [buy('2026-01-05', 10, 50, 'Kiwoom'), buy('2026-01-05', 10, 50, 'IRP')];
  const r = dividendSummary({
    txns, holdings: [lot(10, 50, 'Kiwoom'), lot(10, 50, 'IRP')], dividends,
    latest: new Map([['J', 50]]), toBase: usd, today: '2026-12-12',
  });
  near(r.by_symbol[0].annual_income, 20);
  near(r.by_symbol[0].annual_income_after_tax, 10 * 0.85 + 10);
  near(r.totals.earned, 10 * 0.85 + 10);
});

test('a holding bought after the latest ex-date has a yield but no dividends earned yet', () => {
  const dividends = series({ J: { '2026-12-01': 0.6 } });
  const r = dividendSummary({
    txns: [buy('2026-12-11', 3000, 52.21)], holdings: [lot(3000, 52.21)], dividends,
    latest: new Map([['J', 52.21]]), toBase: usd, today: '2026-12-12',
  });
  near(r.by_symbol[0].dividend_yield, 0.6 / 52.21);
  near(r.by_symbol[0].annual_income, 1800);
  near(r.totals.earned, 0);
  near(r.totals.total_return.profit, 0);
});

test('a fully sold holding stays listed for the dividends it earned, without a yield', () => {
  const dividends = series({ J: { '2026-03-02': 0.5 } });
  const r = dividendSummary({
    txns: [buy('2026-01-05', 100, 40), sell('2026-04-01', 100, 45)], holdings: [], dividends,
    latest: new Map([['J', 50]]), toBase: usd, today: '2026-12-12', taxRate: () => 0,
  });
  assert.equal(r.by_symbol.length, 1);
  assert.equal(r.by_symbol[0].dividend_yield, null);
  near(r.by_symbol[0].earned, 50);
  near(r.totals.annual_income, 0);
  near(r.totals.total_return.profit, 100 * 5 + 50);
});
