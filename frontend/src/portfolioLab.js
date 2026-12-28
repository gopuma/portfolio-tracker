/**
 * Strategy Lab, Portfolio tab: a saving plan across several funds held at fixed weights, the
 * rest in cash (US T-bills), rebalanced back to the weights every period. Each fund follows
 * its own adjusted close (dividends reinvested, before any tax on them), so nothing is
 * simulated.
 *
 * The history reaches back to the oldest fund. Until a younger one starts trading, its
 * weight is shared among the funds that already exist, in proportion to their weights (the
 * cash share stays as it is): SCHD 50 / QQQM 30 / SGOV 20 is all SCHD before 2020. On the
 * day a fund starts, the portfolio moves to the new weights.
 *
 * Same rules as the Leverage tab's runPlan (strategyLab.js): savings on each month's first
 * trading day, the broker's commission on every buy and sale, and Korea's tax on each year's
 * realized gains (above the allowance, across all funds together) paid the next May.
 *
 * Dividends are already inside each fund's adjusted close (reinvested on the ex-date).
 * `divs` gives them separately as a share of the price, so a plan can count what it was
 * paid and, with tax on, take DIV_TAX of each one (the 15% the US withholds from a Korean
 * resident's dividends, which settles Korea's tax too below ₩20M a year of financial
 * income). Given real share prices (`pxScale`), what's left is split across the funds by
 * their weights into one cash pot each, and a pot buys whole shares only, once it holds the
 * price of one (see runPortfolio); without them, it goes straight back into the same fund.
 * Everything here is pure.
 */
/** Tax on each dividend when tax is on: the 15% US withholding (see the top of this file). */
export const DIV_TAX = 0.15;

import { cpiDaily, irrFlows, monthsBetween, baseGrowth, periodKey } from './strategyLab.js';

/**
 * Every day from the oldest fund's first (and once the T-bill rate is known) on which any
 * fund traded: each fund's adjusted close (NaN before it started, the last close carried
 * over a day its market was shut), the cash return per day, which days open a month, and US
 * consumer prices per day. `series` maps a ticker to [[date, value], …]; `rateRows` is the
 * T-bill rate in % a year. `start` is the day index each fund begins, `first` its first date,
 * and `oldest`/`youngest` the funds with the longest and shortest history.
 *
 * `divs` ({ ticker: [[ex-date, yield], …] }) become `divY`, each fund's dividend yield by
 * day. With `priceOnly`, dividends are taken out instead: on each ex-date the fund's return
 * is cut by its yield (Yahoo's adjusted close had added exactly that), so it follows the
 * price alone, and no dividends are counted.
 *
 * `px` is each fund's real share price on each day, in its own currency: the adjusted close
 * with every later dividend and split taken back out (`splits`: { ticker: [[date, new shares
 * per old], …] }), i.e. what one share cost on the day.
 */
export function buildPortfolioMarket(series, symbols, rateRows, cpiRows = null, divs = {}, { priceOnly = false, splits = {} } = {}) {
  const firstRate = rateRows[0]?.[0] ?? '9999';
  const rows = Object.fromEntries(symbols.map(s => [s, (series[s] || []).filter(r => r[1] > 0 && r[0] >= firstRate)]));
  const first = Object.fromEntries(symbols.map(s => [s, rows[s][0]?.[0] ?? null]));
  const known = symbols.filter(s => first[s]);
  const oldest = known.reduce((o, s) => (o == null || first[s] < first[o] ? s : o), null);
  const youngest = known.reduce((y, s) => (y == null || first[s] > first[y] ? s : y), null);
  const from = oldest ? first[oldest] : '9999';
  const d = [...new Set(known.flatMap(s => rows[s].map(r => r[0])))].filter(x => x >= from).sort();
  const n = d.length;
  const nav = {}, start = {};
  for (const s of symbols) {
    const byDate = new Map(rows[s]);
    const out = new Float64Array(n).fill(NaN);
    let last = NaN;
    for (let i = 0; i < n; i++) { const v = byDate.get(d[i]); if (v > 0) last = v; out[i] = last; }
    nav[s] = out;
    start[s] = first[s] ? d.indexOf(first[s]) : n;
  }
  const cashR = new Float64Array(n), monthStart = new Uint8Array(n);
  let j = 0, rate = 0;
  for (let i = 0; i < n; i++) {
    const prevRate = rate;
    while (j < rateRows.length && rateRows[j][0] <= d[i]) { rate = rateRows[j][1] / 100; j++; }
    if (i === 0 || d[i].slice(0, 7) !== d[i - 1].slice(0, 7)) monthStart[i] = 1;
    if (i > 0) cashR[i] = prevRate * ((Date.parse(d[i]) - Date.parse(d[i - 1])) / 86_400_000) / 360;
  }
  // Each dividend on its ex-date (the next day any fund traded, if that one wasn't).
  const divY = {}, px = {};
  for (const s of symbols) {
    const out = new Float64Array(n);
    let i = 0;
    for (const [date, y] of divs?.[s] || []) {
      while (i < n && d[i] < date) i++;
      if (i < n && i > start[s] && y > 0) out[i] += y;
    }
    // Back from today: a dividend lowered every earlier adjusted close by its yield, a split
    // divided every earlier price by its ratio.
    const splitAt = new Float64Array(n);
    let q = 0;
    for (const [date, r] of splits?.[s] || []) { while (q < n && d[q] < date) q++; if (q < n && r > 0) splitAt[q] = (splitAt[q] || 1) * r; }
    const real = new Float64Array(n);
    let fd = 1, fs = 1;
    for (let k = n - 1; k >= 0; k--) {
      real[k] = (nav[s][k] / fd) * fs;
      if (out[k] > 0) fd *= 1 - out[k];
      if (splitAt[k] > 0) fs *= splitAt[k];
    }
    px[s] = real;
    if (priceOnly) {
      let f = 1;
      for (let k = 0; k < n; k++) { if (out[k] > 0) f *= 1 - out[k]; nav[s][k] *= f; }
      out.fill(0);
    }
    divY[s] = out;
  }
  return { d, n, nav, start, cashR, monthStart, symbols, first, oldest, youngest, divY, px, cpi: cpiRows?.length && n ? cpiDaily(d, cpiRows) : null };
}

/**
 * The weights in force on day `i`: each fund that has started keeps its weight plus a share
 * of the weight of those that haven't, in proportion; the cash share is unchanged. In the
 * order of `syms`.
 */
export function weightsOn(m, syms, w, i) {
  const all = syms.map(s => w[s]);
  const invested = all.reduce((x, y) => x + y, 0);
  const live = all.map((x, j) => (m.start[syms[j]] <= i ? x : 0));
  const sum = live.reduce((x, y) => x + y, 0);
  return sum > 0 ? live.map(x => (x / sum) * invested) : live;
}

/**
 * A plan from day `a` to day `b`: `initial` on day `a`, then `amount` on the first trading
 * day of each following month (with no initial sum, the first monthly amount goes in on day
 * `a`). Each sum is split by `w` ({ ticker: fraction }, adding up to 1 or less; the rest is
 * cash; see weightsOn for funds that haven't started yet), and on the first trading day of
 * each period ('M', 'Q', 'Y'; 'none' = never) the holdings go back to those weights: funds
 * above their weight are sold first, then the cash buys the ones below. The day a fund
 * starts trading, the holdings move to the new weights the same way.
 *
 * `fee` (a fraction) is charged on every buy and sale and counts as cost. `tax` ({ rate,
 * allowance }) is on each calendar year's realized gains less losses across all funds, at
 * each fund's average cost, paid the next May from cash, selling every fund in proportion
 * if cash runs short. `real` adds runPlan's baseline (paid in, grown with US prices plus
 * that rate). `final` is what's left after selling everything on day `b`.
 *
 * Returns { paid, final, multiple, irr, maxDD, worstVsPaid, taxPaid, taxAtEnd, feesPaid,
 * baseFinal, turnover, dividends (paid out, before tax), divTax (taken from them), divBy (per
 * fund), pendingEnd (dividend cash still waiting for a whole share) } and, with `path`, points every ~week (every day with `path: 'daily'`): { i, fund (all funds), parts: [value per fund in
 * `w` order], cash, paid, base }.
 */
export function runPortfolio(m, a, b, { w, period = 'none', amount = 1, initial = 0, path = false, fee = 0, tax = null, real = null, pxScale = null }) {
  const syms = Object.keys(w).filter(s => w[s] > 0);
  let wt = weightsOn(m, syms, w, a);
  const cashW = Math.max(0, 1 - syms.reduce((x, s) => x + w[s], 0));
  const navs = syms.map(s => m.nav[s]);
  const joins = new Set(syms.map(s => m.start[s]).filter(i => i > a && i <= b));
  const k0 = syms.length;
  const h = new Float64Array(k0), basis = new Float64Array(k0);
  const withBase = real != null && !!m.cpi;
  const bg = withBase ? baseGrowth(m, real) : null;
  let c = 0, paid = 0, base = 0, peak = 0, maxDD = 0, worst = Infinity, month = 0;
  let yearGain = 0, owed = 0, taxPaid = 0, feesPaid = 0, turnover = 0, dividends = 0, divTax = 0;
  const divBy = new Float64Array(k0);
  const divYs = syms.map(s => m.divY?.[s]);
  const dTax = tax ? DIV_TAX : 0;
  // Whole shares from dividends: one pot of cash per fund, filled by each dividend split by
  // weight, spent only on whole shares at the day's real price (in the plan's currency).
  const whole = !!(pxScale && m.px);
  const pxs = syms.map(s => (whole ? m.px[s] : null));
  const scale = syms.map(s => pxScale?.[s] ?? 1);
  const pot = new Float64Array(k0);
  const pending = () => { let v = 0; for (let j = 0; j < k0; j++) v += pot[j]; return v; };
  const fillPots = () => {
    for (let j = 0; j < k0; j++) {
      if (!(pot[j] > 0) || !pxs[j]) continue;
      const price = pxs[j][i] * scale[j];
      if (!(price > 0)) continue;
      const shares = Math.floor((pot[j] * (1 - fee)) / price + 1e-9);
      if (shares >= 1) { const x = Math.min(pot[j], (shares * price) / (1 - fee)); pot[j] -= x; buy(j, x); }
    }
  };
  let i = a;
  let lastKey = periodKey(m.d[a], period);
  const points = path ? [] : null;
  const flows = [];
  const buy = (j, x) => { if (!(x > 0)) return; h[j] += x * (1 - fee); basis[j] += x; feesPaid += x * fee; };
  const sell = (j, x) => {
    if (!(x > 0) || !(h[j] > 0)) return 0;
    x = Math.min(x, h[j]);
    const part = basis[j] * (x / h[j]), cash = x * (1 - fee);
    yearGain += cash - part; basis[j] -= part; h[j] -= x; feesPaid += x * fee;
    return cash;
  };
  const held = () => { let v = 0; for (let j = 0; j < k0; j++) v += h[j]; return v; };
  const taxOn = gain => (tax ? Math.max(0, gain - tax.allowance) * tax.rate : 0);
  // Back to the weights: funds above theirs are sold first, then the cash buys those below.
  const rebalance = () => {
    const tot = held() + c;
    for (let j = 0; j < k0; j++) { const over = h[j] - wt[j] * tot; if (over > 1e-9 * tot) { turnover += over; c += sell(j, over); } }
    const need = [];
    let want = 0;
    for (let j = 0; j < k0; j++) { const under = wt[j] * tot - h[j]; need[j] = under > 1e-9 * tot ? under : 0; want += need[j]; }
    // Cash may fall a little short of the targets (commissions, a cash weight of 0).
    const scale = want > c ? c / want : 1;
    for (let j = 0; j < k0; j++) if (need[j] > 0) { const x = need[j] * scale; c -= x; buy(j, x); turnover += x; }
    if (c < 0) c = 0;
  };
  for (i = a; i <= b; i++) {
    if (i > a) {
      for (let j = 0; j < k0; j++) {
        if (!(h[j] > 0)) continue;
        // A dividend: its share of yesterday's value, already inside today's adjusted close.
        const dv = divYs[j] ? h[j] * divYs[j][i] : 0;
        h[j] *= navs[j][i] / navs[j][i - 1];
        if (dv > 0) {
          dividends += dv; divBy[j] += dv;
          const cut = dv * dTax;
          divTax += cut;
          if (whole) {
            // Paid out as cash (no shares sold, so the cost stays), split into the pots by weight.
            h[j] -= dv;
            const sumW = wt.reduce((x, y) => x + y, 0);
            for (let k = 0; k < k0; k++) if (sumW > 0) pot[k] += ((dv - cut) * wt[k]) / sumW;
          } else { h[j] -= cut; basis[j] += dv - cut; }
        }
      }
      if (whole) fillPots();
      c *= 1 + m.cashR[i];
      if (bg) base *= bg[i];
      // A fund starts trading: its share moves into it.
      if (joins.has(i)) { wt = weightsOn(m, syms, w, i); rebalance(); }
    }
    if (m.monthStart[i] || i === a) {
      if (i > a) {
        month++;
        if (m.d[i].slice(0, 4) !== m.d[i - 1].slice(0, 4)) { owed += taxOn(yearGain); yearGain = 0; }
        if (owed > 0 && m.d[i].slice(5, 7) === '05') {
          const fromCash = Math.min(c, owed);
          c -= fromCash;
          const short = owed - fromCash, inFunds = held();
          if (short > 0 && inFunds > 0) {
            // Sell every fund in proportion for what cash couldn't cover, after commission.
            const gross = Math.min(inFunds, short / (1 - fee));
            const share = gross / inFunds;
            let got = 0;
            for (let j = 0; j < k0; j++) got += sell(j, h[j] * share);
            c += got - short;
          }
          if (c < 0) c = 0;
          taxPaid += owed; owed = 0;
        }
      }
      const put = i === a ? (initial > 0 ? initial : amount) : amount;
      if (put > 0) {
        for (let j = 0; j < k0; j++) buy(j, wt[j] * put);
        c += cashW * put; paid += put; base += put; flows.push([month, put]);
      }
      const key = periodKey(m.d[i], period);
      if (key && key !== lastKey && i > a) { lastKey = key; rebalance(); }
    }
    const tot = held() + c + pending();
    if (tot > peak) peak = tot; else if (peak > 0) maxDD = Math.min(maxDD, tot / peak - 1);
    if (paid > 0) worst = Math.min(worst, tot / paid);
    if (points && (path === 'daily' || (i - a) % 5 === 0 || i === b || m.monthStart[i])) points.push({ i, parts: Array.from(h), fund: held(), cash: c + pending(), pending: pending(), paid, base: withBase ? base : null });
  }
  const pendingEnd = pending();
  let cashOut = c + pendingEnd;
  for (let j = 0; j < k0; j++) cashOut += sell(j, h[j]);
  const taxAtEnd = taxOn(yearGain) + owed;
  const final = Math.max(0, cashOut - taxAtEnd);
  return {
    syms, paid, final, multiple: paid > 0 ? final / paid : null,
    irr: paid > 0 ? irrFlows(flows, monthsBetween(m.d[a], m.d[b]), final) : null,
    maxDD, worstVsPaid: paid > 0 ? worst : null, points, taxPaid, taxAtEnd, feesPaid,
    baseFinal: withBase ? base : null, turnover, dividends, divTax, divBy: Array.from(divBy), pendingEnd,
  };
}

/**
 * 1 invested on day `a` at the weights (the rest in cash), rebalanced every period and
 * whenever a fund starts trading, before tax and trading fees: its value on every day from
 * `a` to `b` (1 on day `a`).
 */
export function portfolioIndex(m, w, period, a, b) {
  const syms = Object.keys(w).filter(s => w[s] > 0);
  const cashW = Math.max(0, 1 - syms.reduce((x, s) => x + w[s], 0));
  let wt = weightsOn(m, syms, w, a);
  const h = wt.slice();
  let c = cashW, lastKey = periodKey(m.d[a], period);
  const joins = new Set(syms.map(s => m.start[s]).filter(i => i > a && i <= b));
  const out = new Float64Array(b - a + 1);
  out[0] = 1;
  for (let i = a + 1; i <= b; i++) {
    for (let j = 0; j < syms.length; j++) if (h[j] > 0) h[j] *= m.nav[syms[j]][i] / m.nav[syms[j]][i - 1];
    c *= 1 + m.cashR[i];
    const tot = h.reduce((x, y) => x + y, 0) + c;
    let reset = false;
    if (joins.has(i)) { wt = weightsOn(m, syms, w, i); reset = true; }
    if (m.monthStart[i]) {
      const key = periodKey(m.d[i], period);
      if (key && key !== lastKey) { lastKey = key; reset = true; }
    }
    if (reset) { for (let j = 0; j < syms.length; j++) h[j] = wt[j] * tot; c = cashW * tot; }
    out[i - a] = tot;
  }
  return out;
}

/**
 * Calendar-year returns of a value series over days a…b (`values[k]` is day a + k): each
 * year from its first day in range (or the previous year's last day) to its last.
 * [{ year, ret, part }] where `part` marks a year the range cuts short.
 */
export function yearlyReturns(dates, values, a) {
  const out = [];
  let startK = 0;
  for (let k = 1; k <= values.length; k++) {
    const end = k === values.length || dates[a + k].slice(0, 4) !== dates[a + k - 1].slice(0, 4);
    if (!end) continue;
    const y = dates[a + k - 1].slice(0, 4);
    out.push({ year: y, ret: values[k - 1] / values[startK] - 1, part: startK === 0 && dates[a].slice(5) > '01-07' || (k === values.length && dates[a + k - 1].slice(5) < '12-24') });
    startK = k - 1;
  }
  return out;
}
