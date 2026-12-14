/**
 * How a plan felt along the way, both ways, against a baseline: everything paid in, grown
 * with US consumer prices plus a real rate (3%: runPlan's `real`), like money in an
 * inflation-protected bond. Ahead of it is the profit side (calm … euphoria), behind it the
 * loss side (uneasy … despair). Pure: it reads a daily plan path from runPlan
 * (`path: 'daily'`, each point with its `base`) and its dates.
 *
 * Also, for the table: the biggest fall from a high and the best 12 months in money (the
 * year's growth not counting new deposits, so saving more never looks like profit), and the
 * longest stretches below an earlier high, the baseline and the money paid in.
 *
 * The moods are rules of thumb for how such a lead or shortfall feels, not measured feelings.
 */

const DAY_MS = 86_400_000;

// Within this of the baseline is calm; 10% or more behind it is the loss side.
export const CALM_FLOOR = -0.10;
// Ahead of the baseline by `from` or more (as a fraction: 0.3 = 30% ahead); calm is
// anything less, down to (not including) CALM_FLOOR.
export const UP_MOODS = [
  { key: 'euphoria', label: 'Euphoria', range: 'over 2× the baseline', from: 1.00 },
  { key: 'thrill', label: 'Thrill', range: '60–100% above', from: 0.60 },
  { key: 'excitement', label: 'Excitement', range: '30–60% above', from: 0.30 },
  { key: 'optimism', label: 'Optimism', range: '10–30% above', from: 0.10 },
  { key: 'calm', label: 'Calm', range: 'within 10% of the baseline', from: -Infinity },
];
// Behind the baseline: `above` is the smallest shortfall for the next mood down.
export const DOWN_MOODS = [
  { key: 'uneasy', label: 'Uneasy', range: '10–25% below the baseline', above: -0.25 },
  { key: 'fear', label: 'Fear', range: '25–50% below', above: -0.50 },
  { key: 'panic', label: 'Panic', range: '50–75% below', above: -0.75 },
  { key: 'despair', label: 'Despair', range: 'over 75% below', above: -Infinity },
];
export const MOODS = [...UP_MOODS, ...DOWN_MOODS];

/** The mood for a balance this far from the baseline (0.5 = 50% ahead, −0.4 = 40% behind). */
export function moodOf(vsBase) {
  if (vsBase > CALM_FLOOR) return UP_MOODS.find(x => vsBase >= x.from);
  return DOWN_MOODS.find(x => vsBase > x.above) || DOWN_MOODS.at(-1);
}
export const isUpMood = mood => UP_MOODS.includes(mood);

// A balance within this share of what was paid in counts as level with it: the broker's
// commission alone puts a new plan a fraction of a percent below its money on day one.
const PAID_TOLERANCE = 0.005;

/** Index of the latest day at least a year before day k (0 while the plan is younger); `from` resumes a forward scan. */
function yearAgo(dates, k, from) {
  const cut = Date.parse(dates[k]) - 365 * DAY_MS;
  let j = from;
  while (j < k && Date.parse(dates[j + 1]) <= cut) j++;
  return j;
}

/**
 * Per day of a daily plan path ([{ fund, cash, paid, base }]) and its dates: the balance,
 * the baseline (`base`; what was paid in when the path has none) and how far the balance
 * is from it (`vsBase`: 0.5 = 50% ahead), the highest balance so far and the day it was
 * reached (index into the path), the drop from it (≤ 0), the growth index (1 on the first
 * day; moves with the plan's gains and losses, not its deposits), and the gain over the
 * past 12 months, as a fraction and in money (both since the start while the plan is
 * under a year old).
 */
export function feltPath(points, dates) {
  const n = points.length;
  const value = new Float64Array(n), peak = new Float64Array(n), drop = new Float64Array(n);
  const growth = new Float64Array(n), yearGain = new Float64Array(n), yearMoney = new Float64Array(n);
  const base = new Float64Array(n), vsBase = new Float64Array(n);
  const peakAt = new Int32Array(n);
  let hi = -Infinity, hiAt = 0, j = 0;
  for (let k = 0; k < n; k++) {
    const v = points[k].fund + points[k].cash;
    value[k] = v;
    if (v >= hi) { hi = v; hiAt = k; }
    peak[k] = hi; peakAt[k] = hiAt;
    drop[k] = hi > 0 ? v / hi - 1 : 0;
    base[k] = points[k].base ?? points[k].paid;
    vsBase[k] = base[k] > 0 ? v / base[k] - 1 : 0;
    if (k === 0) growth[k] = 1;
    else {
      const deposit = points[k].paid - points[k - 1].paid;
      const prev = value[k - 1];
      growth[k] = prev > 0 ? growth[k - 1] * ((v - deposit) / prev) : growth[k - 1];
    }
    j = dates ? yearAgo(dates, k, j) : 0;
    yearGain[k] = growth[j] > 0 ? growth[k] / growth[j] - 1 : 0;
    yearMoney[k] = (v - value[j]) - (points[k].paid - points[j].paid);
  }
  return { value, peak, peakAt, drop, growth, yearGain, yearMoney, base, vsBase };
}

const monthsBetween = (from, to) => (Date.parse(to) - Date.parse(from)) / (DAY_MS * 365.25 / 12);

/**
 * The moments that test nerves, and the ones that thrill, from a daily plan path and its
 * dates ('YYYY-MM-DD' per point):
 *   - maxDrop: the biggest fall in money from a high to a later low:
 *     { amount, from, to, peakValue, lowValue } (from/to are dates), or null if it never fell.
 *   - bestYear: the biggest profit in money over 12 months (new deposits not counted):
 *     { amount, pct, from, to }, or null if no 12 months made money. Only full years count
 *     once the plan is a year old.
 *   - underHigh: the longest time below an earlier high, from that high until the balance
 *     first got back to it: { months, from, to, recovered } (to = the last day if it never did).
 *   - belowPaid: the longest stretch with the balance below the money paid in so far:
 *     { months, from, to, recovered }, or null if it never was; and `shareBelowPaid`,
 *     the share of days below it.
 *   - belowBase, shareBelowBase: the same against the baseline.
 */
export function nerveStats(points, dates) {
  const n = points.length;
  if (!n) return { maxDrop: null, bestYear: null, underHigh: null, belowPaid: null, shareBelowPaid: 0, belowBase: null, shareBelowBase: 0 };
  const f = feltPath(points, dates);

  let maxDrop = null;
  for (let k = 0; k < n; k++) {
    const amount = f.peak[k] - f.value[k];
    if (amount > 0 && (!maxDrop || amount > maxDrop.amount)) {
      maxDrop = { amount, fromK: f.peakAt[k], toK: k, peakValue: f.peak[k], lowValue: f.value[k] };
    }
  }

  // Once a full year has passed, only full 12-month windows compete for the best year.
  const yearOld = Date.parse(dates[n - 1]) - Date.parse(dates[0]) >= 365 * DAY_MS;
  let bestYear = null, j = 0;
  for (let k = 0; k < n; k++) {
    j = yearAgo(dates, k, j);
    if (yearOld && Date.parse(dates[k]) - Date.parse(dates[0]) < 365 * DAY_MS) continue;
    const amount = f.yearMoney[k];
    if (amount > 0 && (!bestYear || amount > bestYear.amount)) {
      bestYear = { amount, pct: f.yearGain[k], from: dates[j], to: dates[k] };
    }
  }

  // Stretches below a high: each starts at the high's day and ends the first day back at it.
  let underHigh = null;
  let start = -1;
  const closeHigh = (end, recovered) => {
    const months = monthsBetween(dates[start], dates[end]);
    if (!underHigh || months > underHigh.months) underHigh = { months, from: dates[start], to: dates[end], recovered };
  };
  for (let k = 0; k < n; k++) {
    if (f.value[k] < f.peak[k]) { if (start < 0) start = f.peakAt[k]; }
    else if (start >= 0) { closeHigh(k, true); start = -1; }
  }
  if (start >= 0) closeHigh(n - 1, false);

  // Longest stretch below a moving line (the money paid in, or the baseline): a balance
  // within PAID_TOLERANCE of it counts as level, so a commission alone doesn't count.
  const longestBelow = line => {
    let best = null, below = 0, from = -1;
    const close = (end, recovered) => {
      const months = monthsBetween(dates[from], dates[end]);
      if (!best || months > best.months) best = { months, from: dates[from], to: dates[end], recovered };
    };
    for (let k = 0; k < n; k++) {
      const under = line[k] > 0 && f.value[k] < line[k] * (1 - PAID_TOLERANCE);
      if (under) { below++; if (from < 0) from = k; }
      else if (from >= 0) { close(k, true); from = -1; }
    }
    if (from >= 0) close(n - 1, false);
    return { stretch: best, share: below / n };
  };
  const paidLine = points.map(p => p.paid);
  const bp = longestBelow(paidLine), bb = longestBelow(f.base);

  return {
    maxDrop: maxDrop && { amount: maxDrop.amount, from: dates[maxDrop.fromK], to: dates[maxDrop.toK], peakValue: maxDrop.peakValue, lowValue: maxDrop.lowValue },
    bestYear,
    underHigh,
    belowPaid: bp.stretch,
    shareBelowPaid: bp.share,
    belowBase: bb.stretch,
    shareBelowBase: bb.share,
  };
}
