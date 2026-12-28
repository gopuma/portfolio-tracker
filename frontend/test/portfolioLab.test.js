import test from 'node:test';
import assert from 'node:assert/strict';
import { buildMarket, runPlan, KR_TAX } from '../src/strategyLab.js';
import { buildPortfolioMarket, runPortfolio, portfolioIndex, yearlyReturns, weightsOn, DIV_TAX } from '../src/portfolioLab.js';

// Business days from 2019-01-01 for `n` days, with a wobbly price path per seed.
function days(n) {
  const out = []; let t = Date.parse('2019-01-01');
  while (out.length < n) { const d = new Date(t); if (d.getUTCDay() % 6) out.push(d.toISOString().slice(0, 10)); t += 86_400_000; }
  return out;
}
const D = days(900);
const path = (seed, drift) => D.map((d, i) => [d, 100 * Math.exp(drift * i + 0.08 * Math.sin(i / (7 + seed)) + 0.03 * Math.sin(i * seed))]);
const RATE = [['2018-12-01', 2], ['2020-03-01', 0.1]];

test('portfolio market: from the oldest fund; a younger one is NaN until it starts', () => {
  const late = path(2, 0.0004).slice(100);
  const m = buildPortfolioMarket({ AAA: path(1, 0.0003), BBB: late }, ['AAA', 'BBB'], RATE);
  assert.equal(m.d[0], D[0]);
  assert.equal(m.n, 900);
  assert.equal(m.oldest, 'AAA');
  assert.equal(m.youngest, 'BBB');
  assert.equal(m.start.BBB, 100);
  assert.ok(Number.isNaN(m.nav.BBB[99]) && m.nav.BBB[100] > 0);
  assert.ok(m.monthStart[0] === 1 && m.cashR[1] > 0);
});

test('portfolio plan: before a younger fund starts, its weight is held in the others', () => {
  const late = path(2, 0.0004).slice(300);
  const m = buildPortfolioMarket({ AAA: path(1, 0.0003), BBB: late, CCC: path(4, 0.0002) }, ['AAA', 'BBB', 'CCC'], RATE);
  const w = { AAA: 0.5, BBB: 0.3, CCC: 0.2 };
  assert.deepEqual(weightsOn(m, ['AAA', 'BBB', 'CCC'], w, 0).map(x => +x.toFixed(6)), [0.714286, 0, 0.285714]);
  assert.deepEqual(weightsOn(m, ['AAA', 'BBB', 'CCC'], w, 300), [0.5, 0.3, 0.2]);
  // One old fund and one young: until the young one starts it's all in the old one.
  const two = buildPortfolioMarket({ AAA: path(1, 0.0003), BBB: late }, ['AAA', 'BBB'], RATE);
  const v = portfolioIndex(two, { AAA: 0.5, BBB: 0.5 }, 'none', 0, two.n - 1);
  assert.ok(Math.abs(v[299] - two.nav.AAA[299] / two.nav.AAA[0]) < 1e-9, 'all AAA before BBB');
  const r = runPortfolio(two, 0, two.n - 1, { w: { AAA: 0.5, BBB: 0.5 }, period: 'none', amount: 100, path: true });
  const before = r.points.find(p => p.i === 295), after = r.points.find(p => p.i >= 300);
  assert.equal(before.parts[1], 0);
  assert.ok(Math.abs(after.parts[0] - after.parts[1]) < 0.02 * after.parts[0], 'split 50/50 the day BBB starts');
  assert.ok(r.final > 0 && !Number.isNaN(r.final));
});

test('portfolio plan: one fund plus cash matches the Leverage tab’s 1× plan exactly', () => {
  // A 1× fund with no dividend or fee is the index itself, so both engines see the same prices.
  const idx = path(3, 0.0003);
  const lev = buildMarket(idx, RATE, { div: 0, funds: { 1: { fee: 0 }, 2: { fee: 0 }, 3: { fee: 0 } } });
  const pm = buildPortfolioMarket({ X: idx }, ['X'], RATE);
  const opts = { period: 'Q', initial: 5000, amount: 300, fee: 0.0025, tax: { rate: KR_TAX.rate, allowance: 500 } };
  const a = 0, b = pm.n - 1;
  const r1 = runPlan(lev, a, b, { L: 1, w: 0.6, ...opts });
  const r2 = runPortfolio(pm, a, b, { w: { X: 0.6 }, ...opts });
  for (const k of ['paid', 'final', 'taxPaid', 'taxAtEnd', 'feesPaid', 'maxDD', 'irr']) assert.ok(Math.abs(r1[k] - r2[k]) < 1e-6 * Math.max(1, Math.abs(r1[k])), `${k}: ${r1[k]} vs ${r2[k]}`);
});

test('portfolio plan: two funds held at their weights, rebalanced back', () => {
  const m = buildPortfolioMarket({ AAA: path(1, 0.001), BBB: path(5, -0.0005) }, ['AAA', 'BBB'], RATE);
  const r = runPortfolio(m, 0, m.n - 1, { w: { AAA: 0.5, BBB: 0.5 }, period: 'M', amount: 100, path: true });
  const p = r.points.at(-1);
  // Right after a month's rebalance the two parts are equal; by the end they drift a little.
  const reb = r.points.find(q => q.i > 30 && m.monthStart[q.i]);
  assert.ok(Math.abs(reb.parts[0] - reb.parts[1]) < 1e-6 * reb.parts[0]);
  assert.equal(r.paid, 100 * new Set(m.d.map(d => d.slice(0, 7))).size);
  assert.ok(r.turnover > 0 && p.cash === 0 && r.final > 0);
  // Never rebalanced: the fund that rose drifts to a bigger share than with rebalancing.
  const never = runPortfolio(m, 0, m.n - 1, { w: { AAA: 0.5, BBB: 0.5 }, period: 'none', amount: 100, path: true });
  const ratio = q => q.parts[0] / q.parts[1];
  assert.ok(ratio(never.points.at(-1)) > 1.3 && ratio(never.points.at(-1)) > ratio(p));
  assert.equal(never.turnover, 0);
});

test('portfolio index and calendar years: 1 grows with the funds and cash', () => {
  const m = buildPortfolioMarket({ AAA: path(1, 0.0003) }, ['AAA'], RATE);
  const v = portfolioIndex(m, { AAA: 1 }, 'none', 0, m.n - 1);
  assert.ok(Math.abs(v.at(-1) - m.nav.AAA[m.n - 1] / m.nav.AAA[0]) < 1e-9);
  const ys = yearlyReturns(m.d, v, 0);
  assert.deepEqual(ys.map(y => y.year), ['2019', '2020', '2021', '2022']);
  const total = ys.reduce((x, y) => x * (1 + y.ret), 1);
  assert.ok(Math.abs(total - v.at(-1)) < 1e-9, 'the years chain to the whole');
  assert.equal(ys.at(-1).part, true);
  // All cash: grows at the T-bill rate only.
  const cash = portfolioIndex(m, {}, 'none', 0, 250);
  assert.ok(cash.at(-1) > 1.015 && cash.at(-1) < 1.025);
});

test('portfolio plan: dividends counted on the ex-date, 15% taken with tax on, the rest added to cost', () => {
  const p = path(1, 0.0003);
  const divs = { AAA: [[D[100], 0.01], [D[400], 0.01]] };
  const m = buildPortfolioMarket({ AAA: p }, ['AAA'], RATE, null, divs);
  assert.equal(m.divY.AAA[100], 0.01);
  const none = runPortfolio(m, 0, m.n - 1, { w: { AAA: 1 }, amount: 100 });
  const taxed = runPortfolio(m, 0, m.n - 1, { w: { AAA: 1 }, amount: 100, tax: { rate: 0.22, allowance: 1e12 } });
  assert.ok(none.dividends > 0 && none.divTax === 0);
  assert.ok(Math.abs(taxed.divTax - DIV_TAX * taxed.dividends) < 1e-9);
  assert.ok(taxed.final < none.final, 'the tax on dividends costs something');
  // Without dividends listed, nothing is counted and the result is the same as before.
  const plain = runPortfolio(buildPortfolioMarket({ AAA: p }, ['AAA'], RATE), 0, m.n - 1, { w: { AAA: 1 }, amount: 100 });
  assert.equal(plain.dividends, 0);
  assert.ok(Math.abs(plain.final - none.final) < 1e-6);
});

test('portfolio market: price only takes each dividend back out of the adjusted close', () => {
  const p = path(1, 0.0003);
  const divs = { AAA: [[D[100], 0.02], [D[400], 0.01]] };
  const total = buildPortfolioMarket({ AAA: p }, ['AAA'], RATE, null, divs);
  const price = buildPortfolioMarket({ AAA: p }, ['AAA'], RATE, null, divs, { priceOnly: true });
  assert.equal(price.nav.AAA[99], total.nav.AAA[99]);
  assert.ok(Math.abs(price.nav.AAA[100] / total.nav.AAA[100] - 0.98) < 1e-12);
  assert.ok(Math.abs(price.nav.AAA.at(-1) / total.nav.AAA.at(-1) - 0.98 * 0.99) < 1e-12);
  assert.equal(price.divY.AAA[100], 0);
  assert.equal(runPortfolio(price, 0, price.n - 1, { w: { AAA: 1 }, amount: 100 }).dividends, 0);
});

test('portfolio plan: dividends wait as cash until they buy a whole share, split by weight', () => {
  const p = path(1, 0.0003);
  // Small dividends: never enough for a share, so all of it is still waiting at the end.
  const small = buildPortfolioMarket({ AAA: p }, ['AAA'], RATE, null, { AAA: [[D[100], 0.003], [D[400], 0.003]] });
  const r1 = runPortfolio(small, 0, small.n - 1, { w: { AAA: 1 }, amount: 1000, pxScale: { AAA: 1 } });
  assert.ok(r1.dividends > 0);
  assert.ok(Math.abs(r1.pendingEnd - r1.dividends) < 1e-9, 'nothing bought');
  // A big one buys whole shares; what's left is less than one share's price.
  const big = buildPortfolioMarket({ AAA: p }, ['AAA'], RATE, null, { AAA: [[D[400], 0.05]] });
  const r2 = runPortfolio(big, 0, big.n - 1, { w: { AAA: 1 }, amount: 1000, pxScale: { AAA: 1 } });
  assert.ok(r2.pendingEnd < big.px.AAA[400] && r2.pendingEnd < r2.dividends);
  // Two funds at 75/25: AAA's dividend is split 75/25 into the two pots.
  const two = buildPortfolioMarket({ AAA: p, BBB: path(3, 0.0002) }, ['AAA', 'BBB'], RATE, null, { AAA: [[D[400], 0.001]] });
  const r3 = runPortfolio(two, 0, two.n - 1, { w: { AAA: 0.75, BBB: 0.25 }, amount: 1000, pxScale: { AAA: 1, BBB: 1 }, path: true });
  assert.ok(Math.abs(r3.pendingEnd - r3.dividends) < 1e-9);
  // The real price undoes later dividends and splits: before a 3-for-1 split a share cost 3×.
  const split = buildPortfolioMarket({ AAA: p }, ['AAA'], RATE, null, {}, { splits: { AAA: [[D[500], 3]] } });
  assert.ok(Math.abs(split.px.AAA[499] / p[499][1] - 3) < 1e-9 && Math.abs(split.px.AAA[500] / p[500][1] - 1) < 1e-9);
});
