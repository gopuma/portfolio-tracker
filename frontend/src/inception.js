/**
 * Annualized return since the first purchase, money-weighted: the yearly rate at which
 * every purchase (positive) and sale (negative) in `flows` ([['YYYY-MM-DD', amount]]) grows
 * to `endValue` on `endDate`. Each amount counts only from its own date, so a portfolio
 * built up month by month isn't judged as if it was all invested on day one.
 * Null for less than a year of history (a few months' return, annualized, says little),
 * when nothing is invested, or when no rate between −99% and +1,000% fits.
 */
const YEAR_MS = 365.25 * 24 * 3600 * 1000;

export function annualizedReturn(flows, endDate, endValue) {
  if (!flows?.length || !(endValue >= 0)) return null;
  const end = Date.parse(endDate);
  const years = flows.map(([d]) => (end - Date.parse(d)) / YEAR_MS);
  if (!(years[0] >= 1)) return null;
  const fv = r => flows.reduce((v, [, x], i) => v + x * (1 + r) ** years[i], 0);
  let lo = -0.99, hi = 10;
  const f = r => fv(r) - endValue;
  if (f(lo) > 0 || f(hi) < 0) return null;
  for (let it = 0; it < 100; it++) { const mid = (lo + hi) / 2; if (f(mid) > 0) hi = mid; else lo = mid; }
  return (lo + hi) / 2;
}
