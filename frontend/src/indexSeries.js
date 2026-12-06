/**
 * Helpers for the index history chart. A series is [{ d: 'YYYY-MM-DD', v: close }],
 * oldest first.
 */

const DAY_MS = 86_400_000;

/** The trailing `days` of a series, counted back from its last date; null = all of it. */
export function sliceDays(rows, days) {
  if (!rows?.length || days == null) return rows || [];
  const cutoff = new Date(Date.parse(`${rows.at(-1).d}T00:00:00Z`) - days * DAY_MS).toISOString().slice(0, 10);
  const i = rows.findIndex(r => r.d >= cutoff);
  return i <= 0 ? rows : rows.slice(i);
}

/**
 * Change, yearly growth (for spans of a year or more), high, low and the deepest
 * peak-to-trough fall over the series.
 */
export function periodStats(rows) {
  if (!rows || rows.length < 2) return null;
  const a = rows[0], z = rows.at(-1);
  const years = (Date.parse(z.d) - Date.parse(a.d)) / (365.25 * DAY_MS);
  let high = a, low = a, peak = a, maxDD = { pct: 0, peak: a.d, trough: a.d };
  for (const r of rows) {
    if (r.v > high.v) high = r;
    if (r.v < low.v) low = r;
    if (r.v > peak.v) peak = r;
    const dd = r.v / peak.v - 1;
    if (dd < maxDD.pct) maxDD = { pct: dd, peak: peak.d, trough: r.d };
  }
  return {
    change: z.v / a.v - 1,
    years,
    cagr: years >= 1 ? (z.v / a.v) ** (1 / years) - 1 : null,
    high, low,
    fromHigh: z.v / high.v - 1,
    maxDD,
  };
}

/**
 * Thin a long series for drawing: split it into about `target / 2` buckets and keep
 * each bucket's lowest and highest point, in date order, so crashes and peaks survive.
 * The first and last points are always kept. Short series come back unchanged.
 */
export function downsample(rows, target = 1500) {
  if (!rows || rows.length <= target) return rows || [];
  const size = Math.ceil(rows.length / Math.floor(target / 2));
  const out = [rows[0]];
  for (let i = 1; i < rows.length - 1; i += size) {
    const bucket = rows.slice(i, Math.min(i + size, rows.length - 1));
    let lo = bucket[0], hi = bucket[0];
    for (const r of bucket) { if (r.v < lo.v) lo = r; if (r.v > hi.v) hi = r; }
    if (lo === hi) out.push(lo);
    else out.push(...(lo.d < hi.d ? [lo, hi] : [hi, lo]));
  }
  out.push(rows.at(-1));
  return out;
}
