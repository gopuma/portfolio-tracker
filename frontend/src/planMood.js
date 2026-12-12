/**
 * How a plan felt along the way: its balance against the highest balance so far (the
 * drop you'd see in your account), a mood for each depth of drop, and the moments that
 * test nerves, in money and time. Pure: it reads a daily plan path from runPlan
 * (`path: 'daily'`) and the market's dates.
 *
 * The drop is measured on the balance, deposits included, because that is the number an
 * investor watches; money paid in during a fall softens it. The moods are rules of thumb
 * for how deep a fall feels, not measured feelings.
 */

const DAY_MS = 86_400_000;

// Mood by the drop from the highest balance so far: `above` is the shallowest drop that
// still counts as the next mood down (a drop of exactly 10% is already uneasy).
export const MOODS = [
  { key: 'calm', label: 'Calm', range: 'under 10% down', above: -0.10 },
  { key: 'uneasy', label: 'Uneasy', range: '10–25% down', above: -0.25 },
  { key: 'fear', label: 'Fear', range: '25–50% down', above: -0.50 },
  { key: 'panic', label: 'Panic', range: '50–75% down', above: -0.75 },
  { key: 'despair', label: 'Despair', range: 'over 75% down', above: -Infinity },
];

/** The mood for a drop from the high (0 at a high, −0.4 for 40% below it). */
export function moodOf(drop) {
  return MOODS.find(x => drop > x.above) || MOODS.at(-1);
}

// A balance within this share of what was paid in counts as level with it: the broker's
// commission alone puts a new plan a fraction of a percent below its money on day one.
const PAID_TOLERANCE = 0.005;

/**
 * Per day of a daily plan path ([{ fund, cash, paid }]): the balance, the highest balance
 * so far and the day it was reached (index into the path), and the drop from it (≤ 0).
 */
export function feltPath(points) {
  const n = points.length;
  const value = new Float64Array(n), peak = new Float64Array(n), drop = new Float64Array(n);
  const peakAt = new Int32Array(n);
  let hi = -Infinity, hiAt = 0;
  for (let k = 0; k < n; k++) {
    const v = points[k].fund + points[k].cash;
    value[k] = v;
    if (v >= hi) { hi = v; hiAt = k; }
    peak[k] = hi; peakAt[k] = hiAt;
    drop[k] = hi > 0 ? v / hi - 1 : 0;
  }
  return { value, peak, peakAt, drop };
}

const monthsBetween = (from, to) => (Date.parse(to) - Date.parse(from)) / (DAY_MS * 365.25 / 12);

/**
 * The moments that test nerves, from a daily plan path and its dates ('YYYY-MM-DD' per point):
 *   - maxDrop: the biggest fall in money from a high to a later low:
 *     { amount, from, to, peakValue, lowValue } (from/to are dates), or null if it never fell.
 *   - underHigh: the longest time below an earlier high, from that high until the balance
 *     first got back to it: { months, from, to, recovered } (to = the last day if it never did).
 *   - belowPaid: the longest stretch with the balance below the money paid in so far:
 *     { months, from, to, recovered }, or null if it never was; and `shareBelowPaid`,
 *     the share of days below it.
 */
export function nerveStats(points, dates) {
  const n = points.length;
  if (!n) return { maxDrop: null, underHigh: null, belowPaid: null, shareBelowPaid: 0 };
  const f = feltPath(points);

  let maxDrop = null;
  for (let k = 0; k < n; k++) {
    const amount = f.peak[k] - f.value[k];
    if (amount > 0 && (!maxDrop || amount > maxDrop.amount)) {
      maxDrop = { amount, fromK: f.peakAt[k], toK: k, peakValue: f.peak[k], lowValue: f.value[k] };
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

  let belowPaid = null, below = 0;
  start = -1;
  const closePaid = (end, recovered) => {
    const months = monthsBetween(dates[start], dates[end]);
    if (!belowPaid || months > belowPaid.months) belowPaid = { months, from: dates[start], to: dates[end], recovered };
  };
  for (let k = 0; k < n; k++) {
    const paid = points[k].paid;
    const under = paid > 0 && f.value[k] < paid * (1 - PAID_TOLERANCE);
    if (under) { below++; if (start < 0) start = k; }
    else if (start >= 0) { closePaid(k, true); start = -1; }
  }
  if (start >= 0) closePaid(n - 1, false);

  return {
    maxDrop: maxDrop && { amount: maxDrop.amount, from: dates[maxDrop.fromK], to: dates[maxDrop.toK], peakValue: maxDrop.peakValue, lowValue: maxDrop.lowValue },
    underHigh,
    belowPaid,
    shareBelowPaid: below / n,
  };
}
