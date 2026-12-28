/**
 * Strategy Lab engine: simulated 1×/2×/3× index funds and a monthly saving plan that keeps
 * part of the money in cash (T-bills) and rebalances back to a fixed split.
 *
 * A leveraged fund is rebuilt from its index's daily moves, so it reaches back before the
 * real fund launched:
 *
 *   fund return = L × (index return + dividend yield) − (L − 1) × T-bill − fee      (daily)
 *
 * The (L − 1) × T-bill term is the cost of the borrowing behind the leverage. The dividend
 * yield is set per index so that, since each real fund launched, the simulation lands
 * within about half a point a year of it (checked on the page against the real prices);
 * the indices themselves are price-only.
 *
 * Everything here is pure: the page passes in the history from /api/strategy-lab/history.
 */

const DAY_MS = 86_400_000;

export const INDEXES = {
  ndx: {
    symbol: '^NDX', label: 'Nasdaq-100', div: 0.005,
    funds: { 1: { ticker: 'QQQ', fee: 0.002 }, 2: { ticker: 'QLD', fee: 0.0095 }, 3: { ticker: 'TQQQ', fee: 0.0084 } },
  },
  sox: {
    symbol: '^SOX', label: 'Semiconductors', div: 0.005,
    funds: { 1: { ticker: 'SOXX', fee: 0.0035 }, 2: { ticker: 'USD', fee: 0.0095 }, 3: { ticker: 'SOXL', fee: 0.0075 } },
  },
  spx: {
    symbol: '^GSPC', label: 'S&P 500', div: 0.014,
    funds: { 1: { ticker: 'SPY', fee: 0.0009 }, 2: { ticker: 'SSO', fee: 0.0089 }, 3: { ticker: 'UPRO', fee: 0.0091 } },
  },
};
export const RATE_SERIES = 'FRED:DTB3';
export const CPI_SERIES = 'FRED:CPIAUCSL'; // US consumer prices, monthly, for the real-return baseline
// The baseline a plan is measured against: every sum paid in, growing with US consumer
// prices plus this real rate a year, like money in an inflation-protected bond.
export const REAL_RATE = 0.03;

/**
 * US consumer prices on every market day, from FRED's monthly index (each value dated the
 * 1st of its month): between two months the level moves at a steady rate, and past the
 * latest published month it carries on at the average monthly rate of the past year (FRED
 * publishes a month or so late). Before the first month it holds the first value.
 */
export function cpiDaily(dates, cpiRows) {
  const n = dates.length, out = new Float64Array(n);
  const rows = (cpiRows || []).filter(r => r[1] > 0);
  if (!rows.length) return null;
  const ts = rows.map(r => Date.parse(r[0])), lv = rows.map(r => r[1]);
  const last = rows.length - 1;
  const back = Math.max(0, last - 12);
  // Average growth per day over the last 12 published months, for the months after them.
  const tailRate = last > back ? Math.log(lv[last] / lv[back]) / ((ts[last] - ts[back]) / DAY_MS) : 0;
  let j = 0;
  for (let i = 0; i < n; i++) {
    const t = Date.parse(dates[i]);
    while (j < last && ts[j + 1] <= t) j++;
    if (t <= ts[0]) out[i] = lv[0];
    else if (j >= last) out[i] = lv[last] * Math.exp(tailRate * (t - ts[last]) / DAY_MS);
    else out[i] = lv[j] * (lv[j + 1] / lv[j]) ** ((t - ts[j]) / (ts[j + 1] - ts[j]));
  }
  return out;
}

/**
 * Daily market for one index: dates, index level, the day's T-bill return, the simulated
 * value of a 1×, 2× and 3× fund (each starting at 1), which days open a month, and (given
 * `cpiRows`) US consumer prices per day (`cpi`, else null).
 * `series` maps a name to [[date, value], …]; `rates` is the T-bill rate in % a year.
 */
export function buildMarket(indexRows, rateRows, { div, funds }, cpiRows = null) {
  const firstRate = rateRows[0]?.[0] ?? '9999';
  const rows = indexRows.filter(r => r[1] > 0 && r[0] >= firstRate);
  const n = rows.length;
  const d = rows.map(r => r[0]);
  const idx = Float64Array.from(rows, r => r[1]);
  const cashR = new Float64Array(n);
  const nav = { 1: new Float64Array(n), 2: new Float64Array(n), 3: new Float64Array(n) };
  const monthStart = new Uint8Array(n);
  let j = 0, rate = 0;
  for (let i = 0; i < n; i++) {
    // The rate known at the previous close earns over the days since.
    const prevRate = rate;
    while (j < rateRows.length && rateRows[j][0] <= d[i]) { rate = rateRows[j][1] / 100; j++; }
    if (i === 0 || d[i].slice(0, 7) !== d[i - 1].slice(0, 7)) monthStart[i] = 1;
    if (i === 0) { for (const L of [1, 2, 3]) nav[L][0] = 1; continue; }
    const days = (Date.parse(d[i]) - Date.parse(d[i - 1])) / DAY_MS;
    cashR[i] = prevRate * days / 360;
    const r = idx[i] / idx[i - 1] - 1 + div * days / 365;
    for (const L of [1, 2, 3]) {
      const g = 1 + L * r - (L - 1) * cashR[i] - funds[L].fee * days / 365;
      nav[L][i] = Math.max(nav[L][i - 1] * g, 1e-12); // a fund can lose almost everything, never go below zero
    }
  }
  return { d, idx, cashR, nav, monthStart, n, cpi: cpiRows ? cpiDaily(d, cpiRows) : null };
}

/**
 * The baseline's growth on each market day (US prices plus `real` a year), worked out once
 * per market and rate: the every-start-month sections run thousands of plans over the same days.
 */
export function baseGrowth(m, real) {
  m.baseGrowthCache ||= new Map();
  let g = m.baseGrowthCache.get(real);
  if (!g) {
    g = new Float64Array(m.n).fill(1);
    for (let i = 1; i < m.n; i++) {
      g[i] = (m.cpi[i] / m.cpi[i - 1]) * (1 + real) ** ((Date.parse(m.d[i]) - Date.parse(m.d[i - 1])) / (365 * DAY_MS));
    }
    m.baseGrowthCache.set(real, g);
  }
  return g;
}

export const periodKey = (date, period) => {
  const m = +date.slice(5, 7);
  if (period === 'M') return date.slice(0, 7);
  if (period === 'Q') return `${date.slice(0, 4)}Q${Math.ceil(m / 3)}`;
  if (period === 'Y') return date.slice(0, 4);
  return null; // never
};

/**
 * Korean tax on overseas stock gains: each calendar year's realized gains, less that year's
 * realized losses, less a ₩2.5M allowance, are taxed 22% (20% national + 2% local), paid
 * the following May. Losses don't carry over to the next year. `allowance` is in the plan's
 * currency, so the page converts ₩2.5M when the amounts are in dollars.
 */
export const KR_TAX = { rate: 0.22, allowanceKrw: 2_500_000 };

/**
 * An investment plan from day `a` to day `b`: `initial` invested on day `a`, then `amount`
 * on the first trading day of each following month (with no initial sum, the first monthly
 * amount goes in on day `a`). Every sum is split `w` into the L× fund and the rest into
 * cash; on the first trading day of each period ('M', 'Q', 'Y'; 'none' = never) the
 * holdings go back to the w split — buying the fund with cash after it falls, selling it
 * into cash after it rises.
 *
 * Costs, both optional:
 *   - `fee`: the broker's commission on every buy and sell of the fund, as a fraction
 *     (0.0025 = 0.25%). It counts as part of the cost when working out a gain.
 *   - `tax`: { rate, allowance } on realized gains per calendar year (see KR_TAX), worked
 *     out at the fund's average cost. A year's tax is paid on the first trading day of the
 *     next May, from cash, selling some of the fund if the cash runs short.
 *   - `real`: a real (after-inflation) yearly rate, e.g. 0.03, for a baseline to measure the
 *     plan against: every sum paid in, growing with US consumer prices plus that rate, like
 *     money in an inflation-protected bond. Needs the market's `cpi`; the baseline is in
 *     each path point (`base`) and in `baseFinal`, and leaves the plan itself untouched.
 * `final` is what you'd keep after selling everything on day `b`: less the commission on
 * that sale, the tax on that year's gains, and any tax still owed for the year before.
 * With neither cost it is simply the holdings' value.
 *
 * Returns { paid, final, multiple, irr, maxDD, worstVsPaid, taxPaid, taxAtEnd, feesPaid }
 * and, with `path`, the value every ~week (every day with `path: 'daily'`) ({ i, fund, cash, paid }) and each rebalance
 * ({ i, amount }: + bought the fund, − sold it). `multiple` and `irr` are null when nothing
 * was invested. `taxPaid` is the tax paid during the plan, `taxAtEnd` the tax due when
 * everything is sold at the end; `feesPaid` includes the commission on that last sale.
 */
export function runPlan(m, a, b, { L, w, period, amount = 1, initial = 0, path = false, fee = 0, tax = null, real = null }) {
  const nav = m.nav[L];
  const withBase = real != null && !!m.cpi;
  const bg = withBase ? baseGrowth(m, real) : null;
  let base = 0; // the baseline: what's been paid in, grown with prices plus `real`
  let h = 0, c = 0, paid = 0, peak = 0, maxDD = 0, worst = Infinity, k = 0;
  let basis = 0, yearGain = 0, owed = 0, taxPaid = 0, feesPaid = 0;
  let lastKey = periodKey(m.d[a], period);
  const points = path ? [] : null, trades = path ? [] : null;
  const flows = []; // [month number, amount]
  // Spend `x` of cash on the fund; the commission comes out of what is bought.
  const buy = x => { h += x * (1 - fee); basis += x; feesPaid += x * fee; };
  // Sell `x` worth of the fund; returns the cash it brings in after the commission.
  const sell = x => {
    if (!(x > 0) || !(h > 0)) return 0;
    x = Math.min(x, h);
    const part = basis * (x / h), cash = x * (1 - fee);
    yearGain += cash - part; basis -= part; h -= x; feesPaid += x * fee;
    return cash;
  };
  const taxOn = gain => (tax ? Math.max(0, gain - tax.allowance) * tax.rate : 0);
  for (let i = a; i <= b; i++) {
    if (i > a) {
      h *= nav[i] / nav[i - 1]; c *= 1 + m.cashR[i];
      if (bg) base *= bg[i];
    }
    if (m.monthStart[i] || i === a) {
      if (i > a) {
        k++;
        // A new year: the year just ended is taxed, payable in May.
        if (m.d[i].slice(0, 4) !== m.d[i - 1].slice(0, 4)) { owed += taxOn(yearGain); yearGain = 0; }
        if (owed > 0 && m.d[i].slice(5, 7) === '05') {
          const fromCash = Math.min(c, owed);
          c -= fromCash;
          // Short of cash: sell enough of the fund to cover the rest after commission.
          if (owed > fromCash) c += sell((owed - fromCash) / (1 - fee)) - (owed - fromCash);
          if (c < 0) c = 0; // the fund ran out too: what couldn't be paid is dropped
          taxPaid += owed; owed = 0;
        }
      }
      const put = i === a ? (initial > 0 ? initial : amount) : amount;
      if (put > 0) { buy(w * put); c += (1 - w) * put; paid += put; base += put; flows.push([k, put]); }
      const key = periodKey(m.d[i], period);
      if (key && key !== lastKey && i > a) {
        lastKey = key;
        const tgt = w * (h + c), trade = tgt - h;
        if (Math.abs(trade) > 1e-9 * (h + c)) {
          if (trade > 0) { const x = Math.min(trade, c); c -= x; buy(x); } else c += sell(-trade);
          if (trades) trades.push({ i, amount: trade });
        }
      }
    }
    const tot = h + c;
    if (tot > peak) peak = tot; else if (peak > 0) maxDD = Math.min(maxDD, tot / peak - 1);
    if (paid > 0) worst = Math.min(worst, tot / paid);
    if (points && (path === 'daily' || (i - a) % 5 === 0 || i === b || m.monthStart[i])) points.push({ i, fund: h, cash: c, paid, base: withBase ? base : null });
  }
  // Sell everything on the last day: the commission, this year's tax, and anything still owed.
  const cashOut = c + sell(h);
  const taxAtEnd = taxOn(yearGain) + owed;
  const final = Math.max(0, cashOut - taxAtEnd);
  return {
    paid, final, multiple: paid > 0 ? final / paid : null, irr: paid > 0 ? irrFlows(flows, monthsBetween(m.d[a], m.d[b]), final) : null,
    maxDD, worstVsPaid: paid > 0 ? worst : null, points, trades, taxPaid, taxAtEnd, feesPaid,
    baseFinal: withBase ? base : null,
  };
}

/**
 * 1 invested once (no monthly saving) in a mix of `w` in the L× fund and the rest in cash,
 * reset to that split on the first trading day of each period ('M', 'Q', 'Y'; 'none' =
 * never). Starts on day `from` (default the first); returns the value on every day, 1 up
 * to and including `from`.
 */
export function mixPath(m, L, w, period, from = 0) {
  const nav = m.nav[L], out = new Float64Array(m.n).fill(1);
  let h = w, c = 1 - w, lastKey = periodKey(m.d[from], period);
  for (let i = from + 1; i < m.n; i++) {
    h *= nav[i] / nav[i - 1]; c *= 1 + m.cashR[i];
    if (m.monthStart[i]) {
      const key = periodKey(m.d[i], period);
      if (key && key !== lastKey) { lastKey = key; const tot = h + c; h = w * tot; c = tot - h; }
    }
    out[i] = h + c;
  }
  return out;
}

/** Months from one date to another, as a fraction (30.44 days each). */
export const monthsBetween = (from, to) => (Date.parse(to) - Date.parse(from)) / (DAY_MS * 365.25 / 12);

/**
 * Yearly money-weighted return: `flows` are [month number, amount] paid in, valued `months`
 * months after month 0 at `final`.
 */
export function irrFlows(flows, months, final) {
  if (!flows.length || !(final > 0)) return final > 0 ? 0 : -1;
  const fv = r => flows.reduce((v, [k, x]) => v + x * (1 + r) ** (months - k), 0);
  let lo = -0.99, hi = 1;
  for (let it = 0; it < 80; it++) { const mid = (lo + hi) / 2; if (fv(mid) > final) hi = mid; else lo = mid; }
  return (1 + lo) ** 12 - 1;
}

/** Yearly money-weighted return of `months` equal monthly payments growing to `final`. */
export function irr(months, amount, final) {
  return irrFlows(Array.from({ length: months }, (_, k) => [k, amount]), months, final);
}

/** 'YYYY-MM' plus `n` months (n may be negative). */
export function ymAdd(ym, n) {
  const k = +ym.slice(0, 4) * 12 + (+ym.slice(5, 7) - 1) + n;
  return `${Math.floor(k / 12)}-${String((k % 12) + 1).padStart(2, '0')}`;
}
/** Months from `a` to `b` ('YYYY-MM'); 0 when they're the same month. */
export const monthDiff = (a, b) => (+b.slice(0, 4) - +a.slice(0, 4)) * 12 + (+b.slice(5, 7) - +a.slice(5, 7));

/**
 * Every plan window `months` long that the history covers: [startDay, endDay] for each start
 * month. A window starting in month X runs through month X + months − 1; the last allowed
 * window ends in the latest month there is data for (which may be the current, part month).
 */
export function windowsMonths(m, months) {
  const out = [];
  const lastAllowed = ymAdd(m.d[m.n - 1].slice(0, 7), -(months - 1));
  let b = 0;
  for (let a = 0; a < m.n; a++) {
    if (!m.monthStart[a]) continue;
    const x = m.d[a].slice(0, 7);
    if (x > lastAllowed) break;
    const endDate = `${ymAdd(x, months)}-01`;
    if (b < a) b = a;
    while (b + 1 < m.n && m.d[b + 1] < endDate) b++;
    out.push([a, b]);
  }
  return out;
}

/** Every plan window of `years` that the history covers: [startDay, endDay] per start month. */
export function windows(m, years) {
  const out = [];
  const last = m.d[m.n - 1];
  for (let a = 0; a < m.n; a++) {
    if (!m.monthStart[a]) continue;
    const end = new Date(Date.parse(m.d[a]) + years * 365.25 * DAY_MS).toISOString().slice(0, 10);
    if (end > last) break;
    let b = a; while (b + 1 < m.n && m.d[b + 1] < end) b++;
    out.push([a, b]);
  }
  return out;
}

const quantile = (xs, p) => { const s = [...xs].sort((x, y) => x - y); return s.length ? s[Math.floor(p * (s.length - 1))] : null; };

/**
 * Typical, bad-case (10th percentile) and worst outcome, how often money was lost, and (for
 * results run with a baseline, runPlan's `real`) how often the plan ended below it
 * (`belowBaseShare`, null without one) and the median baseline at the end, as a multiple
 * of the money paid in (`medianBaseX`).
 */
export function summarize(results) {
  const mult = results.map(r => r.multiple), dd = results.map(r => r.maxDD);
  return {
    n: results.length,
    median: quantile(mult, 0.5),
    p10: quantile(mult, 0.1),
    worst: mult.length ? Math.min(...mult) : null,
    lossShare: results.length ? results.filter(r => r.multiple < 1).length / results.length : null,
    medianIrr: quantile(results.map(r => r.irr), 0.5),
    medianDD: quantile(dd, 0.5),
    worstDD: dd.length ? Math.min(...dd) : null,
    ...baseSummary(results),
  };
}

function baseSummary(results) {
  const withBase = results.filter(r => r.baseFinal != null && r.paid > 0);
  if (!withBase.length) return { belowBaseShare: null, medianBaseX: null };
  return {
    belowBaseShare: withBase.filter(r => r.final < r.baseFinal).length / withBase.length,
    medianBaseX: quantile(withBase.map(r => r.baseFinal / r.paid), 0.5),
  };
}

/**
 * Bull and bear markets. A bear market starts at a peak once the index has fallen
 * `threshold` (20%) from it, and runs to its lowest point. It only ends when the index
 * makes a new high above that peak, or holds a rise of `threshold` from the low for
 * `minDays` trading days (about 6 months) — so the sharp rallies inside 2000–02 or 2008
 * don't split one crash into many. Returns [{ kind: 'bull'|'bear', a, b, open }] covering
 * the whole history; the last one is still `open`.
 */
export function regimes(idx, threshold = 0.2, minDays = 126) {
  const n = idx.length;
  if (n < 2) return [];
  const turns = [0];
  let mode = 'up', ext = 0, bearPeak = 0;
  for (let i = 1; i < n; i++) {
    if (mode === 'up') {
      if (idx[i] > idx[ext]) ext = i;
      else if (idx[i] <= idx[ext] * (1 - threshold)) { turns.push(ext); bearPeak = ext; mode = 'down'; ext = i; }
    } else if (idx[i] < idx[ext]) ext = i;
    else if (idx[i] > idx[bearPeak] || (i - ext >= minDays && idx[i] >= idx[ext] * (1 + threshold))) {
      turns.push(ext); mode = 'up'; ext = i;
    }
  }
  const segs = [];
  let kind = 'bull';
  for (let k = 0; k + 1 < turns.length; k++) {
    if (turns[k + 1] > turns[k]) segs.push({ kind, a: turns[k], b: turns[k + 1], open: false });
    kind = kind === 'bull' ? 'bear' : 'bull';
  }
  const lastTurn = turns.at(-1);
  if (lastTurn < n - 1) segs.push({ kind: mode === 'up' ? 'bull' : 'bear', a: lastTurn, b: n - 1, open: true });
  return segs;
}

/** Day indices from a to b, about `max` of them, always keeping a, b and every `keep` day. */
export function sampleDays(a, b, max = 1200, keep = []) {
  const step = Math.max(1, Math.ceil((b - a + 1) / max));
  const set = new Set();
  for (let i = a; i <= b; i += step) set.add(i);
  set.add(b);
  for (const k of keep) if (k >= a && k <= b) set.add(k);
  return [...set].sort((x, y) => x - y);
}

/** Yearly growth and worst fall of a value series between two dates. */
export function growthStats(dates, values, from, to) {
  let a = dates.findIndex(d => d >= from), b = -1;
  for (let i = dates.length - 1; i >= 0; i--) if (dates[i] <= to) { b = i; break; }
  if (a < 0 || b <= a) return null;
  let peak = values[a], dd = 0;
  for (let i = a; i <= b; i++) { if (values[i] > peak) peak = values[i]; dd = Math.min(dd, values[i] / peak - 1); }
  const years = (Date.parse(dates[b]) - Date.parse(dates[a])) / (365.25 * DAY_MS);
  return { cagr: (values[b] / values[a]) ** (1 / years) - 1, maxDD: dd, from: dates[a], to: dates[b] };
}
