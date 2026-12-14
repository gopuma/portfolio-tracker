import test from 'node:test';
import assert from 'node:assert/strict';
import { KR_TAX, CPI_SERIES, cpiDaily, buildMarket, mixPath, ymAdd, monthDiff, windowsMonths, runPlan, windows, summarize, regimes, irr, sampleDays, growthStats } from '../src/strategyLab.js';

const funds = { 1: { fee: 0 }, 2: { fee: 0 }, 3: { fee: 0 } };
// Business-ish days: one row per calendar day keeps the arithmetic easy to check.
const days = (start, levels) => levels.map((v, k) => [new Date(Date.parse(`${start}T00:00:00Z`) + k * 86_400_000).toISOString().slice(0, 10), v]);

test('a leveraged fund moves L× the index each day, less borrowing at the T-bill rate', () => {
  const m = buildMarket(days('2020-01-01', [100, 110, 99]), [['2019-12-31', 3.6]], { div: 0, funds });
  assert.equal(m.n, 3);
  const carry = 0.036 / 360;
  assert.ok(Math.abs(m.nav[3][1] - (1 + 3 * 0.1 - 2 * carry)) < 1e-12);
  assert.ok(Math.abs(m.nav[3][2] / m.nav[3][1] - (1 + 3 * -0.1 - 2 * carry)) < 1e-12);
  assert.ok(Math.abs(m.nav[1][2] - 0.99) < 1e-12);
  // +10% then −10% leaves the index at 0.99 but a 3× fund at 1.3 × 0.7 = 0.91: daily resetting costs in choppy markets.
  assert.ok(m.nav[3][2] < 0.92);
});

test('a fund floors just above zero instead of going negative', () => {
  const m = buildMarket(days('2020-01-01', [100, 60]), [['2019-12-31', 0]], { div: 0, funds });
  assert.ok(m.nav[3][1] > 0 && m.nav[3][1] < 1e-9);
});

test('monthly saving: all in a flat fund returns exactly what was paid', () => {
  const m = buildMarket(days('2020-01-01', Array(400).fill(100)), [['2019-12-31', 0]], { div: 0, funds });
  const r = runPlan(m, 0, m.n - 1, { L: 1, w: 1, period: 'none', amount: 10 });
  assert.equal(r.paid, 14 * 10); // Jan 2020 … Feb 2021
  assert.ok(Math.abs(r.final - r.paid) < 1e-9);
  assert.ok(Math.abs(r.irr) < 1e-6);
});

test('rebalancing buys the fund after a fall and sells it after a rise', () => {
  // Index halves in February, recovers in April: a 50/50 plan rebalancing monthly should buy then sell.
  const lv = []; for (let k = 0; k < 150; k++) lv.push(k < 40 ? 100 : k < 90 ? 50 : 100);
  const m = buildMarket(days('2020-01-01', lv), [['2019-12-31', 0]], { div: 0, funds });
  const r = runPlan(m, 0, m.n - 1, { L: 1, w: 0.5, period: 'M', amount: 1, path: true });
  const bought = r.trades.filter(t => t.amount > 0), sold = r.trades.filter(t => t.amount < 0);
  assert.ok(bought.length && sold.length);
  assert.ok(m.d[bought[0].i] < m.d[sold[0].i]);
  // Buying low and selling high beats never rebalancing the same split.
  assert.ok(r.final > runPlan(m, 0, m.n - 1, { L: 1, w: 0.5, period: 'none', amount: 1 }).final);
});

test('windows start each month and stop where the history runs out', () => {
  const m = buildMarket(days('2020-01-01', Array(800).fill(100)), [['2019-12-31', 0]], { div: 0, funds });
  const w = windows(m, 1);
  assert.equal(m.d[w[0][0]], '2020-01-01');
  assert.ok(m.d[w[0][1]] < '2021-01-01' && m.d[w[0][1]] >= '2020-12-30');
  assert.ok(m.d[w.at(-1)[1]] <= m.d[m.n - 1]);
});

test('summarize: median, 10th percentile, worst and share that lost money', () => {
  const s = summarize([0.5, 1.5, 2, 3, 4].map(multiple => ({ multiple, maxDD: -multiple / 10, irr: 0 })));
  assert.equal(s.median, 2);
  assert.equal(s.worst, 0.5);
  assert.equal(s.lossShare, 0.2);
  assert.equal(s.worstDD, -0.4);
});

test('regimes: a 20% fall from a peak starts a bear market, a 20% rise from the trough ends it', () => {
  const s = regimes(Float64Array.from([100, 120, 90, 95, 80, 100, 130, 125]));
  assert.deepEqual(s.map(x => [x.kind, x.a, x.b]), [['bull', 0, 1], ['bear', 1, 4], ['bull', 4, 7]]);
  assert.equal(s.at(-1).open, true);
});

test('irr of a doubling over one year of monthly payments', () => {
  assert.ok(Math.abs(irr(12, 1, 12)) < 1e-6);
  assert.ok(irr(12, 1, 13) > 0.1);
});

test('sampleDays keeps both ends and the days asked for', () => {
  const s = sampleDays(0, 9999, 100, [4321]);
  assert.ok(s.length <= 102 && s[0] === 0 && s.at(-1) === 9999 && s.includes(4321));
});

test('growthStats: yearly growth and worst fall between two dates', () => {
  const g = growthStats(['2020-01-01', '2021-01-01', '2022-01-01'], [100, 50, 400], '2020-01-01', '2022-01-01');
  assert.ok(Math.abs(g.cagr - 1) < 0.01);
  assert.equal(g.maxDD, -0.5);
});

test('mixPath: all in follows the fund, none in follows cash, and a cash share survives a wipe-out', () => {
  const lv = []; for (let k = 0; k < 120; k++) lv.push(k < 50 ? 100 : 50);
  const m = buildMarket(days('2020-01-01', lv), [['2019-12-31', 3.6]], { div: 0, funds });
  const all = mixPath(m, 3, 1, 'Q'), none = mixPath(m, 3, 0, 'Q');
  assert.ok(Math.abs(all[m.n - 1] - m.nav[3][m.n - 1]) < 1e-12);
  let cash = 1; for (let i = 1; i < m.n; i++) cash *= 1 + m.cashR[i];
  assert.ok(Math.abs(none[m.n - 1] - cash) < 1e-12);
  const half = mixPath(m, 3, 0.5, 'M');
  assert.ok(half[m.n - 1] > 0.4 && m.nav[3][m.n - 1] < 1e-9); // the 3× fund is gone, half the money isn't
});

test('a lump sum goes in on the start day and monthly amounts from the next month', () => {
  const m = buildMarket(days('2020-01-01', Array(400).fill(100)), [['2019-12-31', 0]], { div: 0, funds });
  const r = runPlan(m, 0, m.n - 1, { L: 1, w: 1, period: 'none', initial: 1000, amount: 10 });
  assert.equal(r.paid, 1000 + 13 * 10); // Jan 2020 lump sum, then Feb 2020 … Feb 2021
  assert.ok(Math.abs(r.final - r.paid) < 1e-9);
  const lump = runPlan(m, 0, m.n - 1, { L: 1, w: 1, period: 'none', initial: 1000, amount: 0 });
  assert.equal(lump.paid, 1000);
  const none = runPlan(m, 0, m.n - 1, { L: 1, w: 1, period: 'none', initial: 0, amount: 0 });
  assert.equal(none.multiple, null);
});

test('a lump sum doubling in a year returns about 100% a year', () => {
  const lv = Array.from({ length: 366 }, (_, k) => 100 * 2 ** (k / 365));
  const m = buildMarket(days('2021-01-01', lv), [['2020-12-31', 0]], { div: 0, funds });
  const r = runPlan(m, 0, m.n - 1, { L: 1, w: 1, period: 'none', initial: 100, amount: 0 });
  assert.ok(Math.abs(r.multiple - 2) < 0.01);
  assert.ok(Math.abs(r.irr - 1) < 0.1);
});

test('month arithmetic', () => {
  assert.equal(ymAdd('2000-01', 11), '2000-12');
  assert.equal(ymAdd('2000-12', 1), '2001-01');
  assert.equal(ymAdd('2001-01', -13), '1999-12');
  assert.equal(monthDiff('2000-03', '2010-02'), 119);
});

test('windowsMonths: each start month runs whole months, the last ends in the latest data month', () => {
  const m = buildMarket(days('2020-01-01', Array(400).fill(100)), [['2019-12-31', 0]], { div: 0, funds }); // to 2021-02-03
  const w = windowsMonths(m, 12);
  assert.deepEqual([m.d[w[0][0]], m.d[w[0][1]]], ['2020-01-01', '2020-12-31']);
  assert.equal(m.d[w.at(-1)[0]], '2020-03-01'); // Mar 2020 + 12 months ends Feb 2021, the last month with data
  assert.equal(m.d[w.at(-1)[1]], m.d[m.n - 1]);
});

test('mixPath can start on a later day', () => {
  const lv = []; for (let k = 0; k < 100; k++) lv.push(100 + k);
  const m = buildMarket(days('2020-01-01', lv), [['2019-12-31', 0]], { div: 0, funds });
  const p = mixPath(m, 1, 1, 'none', 50);
  assert.equal(p[50], 1);
  assert.ok(Math.abs(p[99] - m.nav[1][99] / m.nav[1][50]) < 1e-12);
});

const krTax = { rate: KR_TAX.rate, allowance: KR_TAX.allowanceKrw };
const close = (x, y, tol = 1e-6) => assert.ok(Math.abs(x - y) < tol, `${x} ≠ ${y}`);

test('tax: selling at the end pays 22% of the gain above the ₩2.5M allowance', () => {
  const m = buildMarket(days('2020-01-01', [100, 200]), [['2019-12-31', 0]], { div: 0, funds });
  const r = runPlan(m, 0, 1, { L: 1, w: 1, period: 'none', initial: 10_000_000, amount: 0, tax: krTax });
  close(r.taxAtEnd, (10_000_000 - 2_500_000) * 0.22);
  close(r.final, 20_000_000 - 1_650_000);
  assert.equal(r.taxPaid, 0);
  // A gain inside the allowance is not taxed.
  const small = runPlan(m, 0, 1, { L: 1, w: 1, period: 'none', initial: 2_000_000, amount: 0, tax: krTax });
  assert.equal(small.taxAtEnd, 0);
  close(small.final, 4_000_000);
});

test('trading fee: taken on the buy and on the final sale, and a loss after fees is not taxed', () => {
  const m = buildMarket(days('2020-01-01', [100, 100]), [['2019-12-31', 0]], { div: 0, funds });
  const r = runPlan(m, 0, 1, { L: 1, w: 1, period: 'none', initial: 100, amount: 0, fee: 0.01, tax: { rate: 0.22, allowance: 0 } });
  close(r.final, 100 * 0.99 * 0.99);
  close(r.feesPaid, 1 + 0.99);
  assert.equal(r.taxAtEnd, 0);
});

test('tax: rebalancing gains are taxed each year and paid from cash the next May', () => {
  // The index doubles during 2020 and stays flat after: quarterly rebalancing sells at a gain in 2020.
  const lv = Array.from({ length: 700 }, (_, k) => (k < 366 ? 100 * 2 ** (k / 365) : 200));
  const m = buildMarket(days('2020-01-01', lv), [['2019-12-31', 0]], { div: 0, funds });
  const noTax = { L: 1, w: 0.5, period: 'Q', initial: 100_000_000, amount: 0, path: true };
  const free = runPlan(m, 0, m.n - 1, noTax);
  const taxed = runPlan(m, 0, m.n - 1, { ...noTax, tax: krTax });
  assert.ok(taxed.taxPaid > 0);
  // Nothing is paid before May 2021, and holdings drop by the tax then.
  const at = date => taxed.points.find(p => m.d[p.i] >= date);
  const before = at('2021-04-30'), after = at('2021-05-01');
  const freeAt = date => free.points.find(p => m.d[p.i] >= date);
  close(before.fund + before.cash, freeAt('2021-04-30').fund + freeAt('2021-04-30').cash, 1e-3);
  close((freeAt('2021-05-01').fund + freeAt('2021-05-01').cash) - (after.fund + after.cash), taxed.taxPaid, 1);
  assert.ok(taxed.final < free.final);
});

test('tax: a year with no gain sold pays nothing; gains sold the next year are taxed the May after', () => {
  // 2020: the fund halves and quarterly rebalancing buys more; 2021: it recovers and the sales realize gains.
  const lv = Array.from({ length: 900 }, (_, k) => (k < 200 ? 100 : k < 366 ? 50 : 100)); // to mid-2022
  const m = buildMarket(days('2020-01-01', lv), [['2019-12-31', 0]], { div: 0, funds });
  const r = runPlan(m, 0, m.n - 1, { L: 1, w: 0.5, period: 'Q', initial: 100_000_000, amount: 0, tax: { rate: 0.22, allowance: 0 }, path: true });
  // No sale happened at a gain in 2020 (only buys after the fall), so nothing is due in May 2021.
  const may21 = r.points.find(p => m.d[p.i] >= '2021-05-01'), apr21 = r.points.findLast(p => m.d[p.i] < '2021-05-01');
  close(may21.fund + may21.cash, apr21.fund + apr21.cash, 1);
  assert.ok(r.taxPaid > 0); // 2021's sales after the recovery were taxed in May 2022
});

test('no tax and no fee leave the result unchanged', () => {
  const lv = []; for (let k = 0; k < 400; k++) lv.push(100 + 30 * Math.sin(k / 20));
  const m = buildMarket(days('2020-01-01', lv), [['2019-12-31', 2]], { div: 0, funds });
  const o = { L: 3, w: 0.6, period: 'M', initial: 500, amount: 100 };
  const r = runPlan(m, 0, m.n - 1, o), z = runPlan(m, 0, m.n - 1, { ...o, fee: 0, tax: null });
  close(r.final, z.final, 1e-9);
  assert.equal(z.taxPaid + z.taxAtEnd + z.feesPaid, 0);
});

test('CPI per day: steady between months, the past year\'s pace after the last one', () => {
  const rows = [['2020-01-01', 100], ['2020-02-01', 110]];
  const c = cpiDaily(['2019-12-15', '2020-01-01', '2020-01-16T12:00:00Z'.slice(0, 10), '2020-02-01', '2020-03-02'], rows);
  assert.equal(c[0], 100); // before the first month: held
  assert.equal(c[1], 100);
  assert.ok(c[2] > 100 && c[2] < 110);
  assert.equal(c[3], 110);
  assert.ok(c[4] > 110); // after the last month: carries on rising
  assert.equal(cpiDaily(['2020-01-01'], []), null);
  assert.equal(CPI_SERIES, 'FRED:CPIAUCSL');
});

test('baseline: money paid in grows with prices plus the real rate; the plan is untouched', () => {
  // Flat prices and a flat index over one year (366 days): the baseline grows by 3% alone.
  const m = buildMarket(days('2021-01-01', Array(366).fill(100)), [['2020-12-31', 0]], { div: 0, funds }, [['2020-01-01', 100], ['2022-01-01', 100]]);
  const r = runPlan(m, 0, m.n - 1, { L: 1, w: 1, period: 'none', initial: 1000, amount: 0, real: 0.03, path: true });
  assert.ok(Math.abs(r.baseFinal - 1000 * 1.03) < 1e-6);
  assert.ok(Math.abs(r.final - 1000) < 1e-9);
  assert.equal(r.points[0].base, 1000);
  // Prices up 10% over the year: the baseline keeps up with them, plus 3%.
  const m2 = buildMarket(days('2021-01-01', Array(366).fill(100)), [['2020-12-31', 0]], { div: 0, funds }, [['2021-01-01', 100], ['2022-01-01', 110]]);
  const r2 = runPlan(m2, 0, m2.n - 1, { L: 1, w: 1, period: 'none', initial: 1000, amount: 0, real: 0.03 });
  assert.ok(Math.abs(r2.baseFinal - 1000 * 1.10 * 1.03) < 1e-6);
  // Without `real`, no baseline.
  assert.equal(runPlan(m, 0, m.n - 1, { L: 1, w: 1, period: 'none', initial: 1000, amount: 0 }).baseFinal, null);
});

test('summarize: how often a plan ended below its baseline, and the median baseline', () => {
  const s = summarize([
    { multiple: 1.5, final: 150, paid: 100, baseFinal: 120, maxDD: 0, irr: 0 },
    { multiple: 1.1, final: 110, paid: 100, baseFinal: 125, maxDD: 0, irr: 0 },
    { multiple: 0.9, final: 90, paid: 100, baseFinal: 130, maxDD: 0, irr: 0 },
  ]);
  assert.ok(Math.abs(s.belowBaseShare - 2 / 3) < 1e-12);
  assert.ok(Math.abs(s.medianBaseX - 1.25) < 1e-12);
  // Run without a baseline: nothing to say.
  assert.equal(summarize([{ multiple: 1, maxDD: 0, irr: 0 }]).belowBaseShare, null);
});
