/**
 * Loading `scenario_history` (migration 009): the long daily history behind the stress
 * test's historical replay and the Strategy Lab. Three callers:
 *
 *   - scripts/load-scenario-history.js (`npm run history:load`) loads everything back to
 *     1985 on demand: every holding, every replay proxy, the Strategy Lab series, FRED.
 *   - the daily job calls refreshLabHistory() after storing prices, so the Strategy Lab's
 *     indices, funds, T-bill rate and exchange rate stay current without anyone having to
 *     remember the script.
 *   - the Overview's Backfill (Run) does the same top-up after its prices.
 */
import { query } from '../db.js';
import { fetchDailyBars } from './priceFetcher.js';
import { HISTORY_FROM, tbillIndex } from './historicalReplay.js';
import { LAB_INDEXES, LAB_FUNDS } from './strategyLab.js';

// CPIAUCSL (US consumer prices, monthly) is for the Strategy Lab's inflation baseline.
export const FRED_SERIES = ['DEXKOUS', 'DEXJPUS', 'DTB3', 'CPIAUCSL'];
const DAY_MS = 86_400_000;

/** Days from HISTORY_FROM to today, plus a margin: a request for the whole history. */
export const fullHistoryDays = (now = Date.now()) => Math.ceil((now - Date.parse(`${HISTORY_FROM}T00:00:00Z`)) / DAY_MS) + 7;

// Each daily top-up re-reads at least a month, like the price refresh: one request either
// way, and it fills any day an earlier run missed.
export const TOP_UP_DAYS = 31;
const GAP_MARGIN_DAYS = 3;

/**
 * Days to fetch to bring a series up to `today` ('YYYY-MM-DD') from its latest stored date
 * ('YYYY-MM-DD' or null): a month normally, back past the last stored day after a longer
 * gap, and the whole history when nothing is stored yet.
 */
export function topUpDays(latest, today) {
  if (!latest) return fullHistoryDays(Date.parse(`${today}T00:00:00Z`));
  const gap = Math.round((Date.parse(`${today}T00:00:00Z`) - Date.parse(`${latest}T00:00:00Z`)) / DAY_MS);
  return Math.max(TOP_UP_DAYS, gap + GAP_MARGIN_DAYS);
}

// Below this, a stored and a fetched adjusted close for the same day count as equal:
// rounding (8 decimals stored) and Yahoo's own float noise, far smaller than any dividend.
const REBASE_TOLERANCE = 2e-5;

/**
 * Yahoo re-bases a fund's whole adjusted-close history after each dividend or split: every
 * earlier close is scaled down so the series reads as total return. A top-up that fetches
 * only recent days gets the new basis while the rows stored before it keep the old one,
 * which would put a false step at the join. Returns the factor to bring the stored rows onto
 * the new basis (fetched ÷ stored for a day both hold), or null when they already agree.
 */
export function rebaseFactor(stored, fetched) {
  if (!(stored > 0) || !(fetched > 0)) return null;
  const r = fetched / stored;
  return Math.abs(r - 1) > REBASE_TOLERANCE ? r : null;
}

/** Upsert [{ date, value }] for one series, 1,000 rows a statement. Returns the row count. */
export async function upsertHistory(series, rows) {
  let written = 0;
  for (let i = 0; i < rows.length; i += 1000) {
    const chunk = rows.slice(i, i + 1000);
    await query(
      `INSERT INTO scenario_history (series, trade_date, value) VALUES ${chunk.map(() => '(?, ?, ?)').join(',')}
       ON DUPLICATE KEY UPDATE value = VALUES(value)`,
      chunk.flatMap(x => [series, x.date, x.value])
    );
    written += chunk.length;
  }
  return written;
}

/** The series holding a symbol's dividend yields (see dividendYields). */
export const divSeries = symbol => `DIV:${symbol}`;
/** The series holding a symbol's splits: the ratio (new shares per old) on the day it took effect. */
export const splitSeries = symbol => `SPLIT:${symbol}`;

/**
 * Each dividend as a share of the price it was paid on: [{ date: ex-date, value: amount ÷
 * the close of the trading day before }]. Yahoo's close and dividend amounts are both
 * split-adjusted (not dividend-adjusted), so the ratio holds across splits. A dividend with
 * no earlier close in the window is left out.
 */
export function dividendYields(bars, dividends) {
  const out = [];
  let k = 0, prev = null;
  for (const d of dividends) {
    while (k < bars.length && bars[k].trade_date < d.ex_date) { if (Number(bars[k].close_px) > 0) prev = Number(bars[k].close_px); k++; }
    if (prev > 0 && d.amount > 0) out.push({ date: d.ex_date, value: Number((d.amount / prev).toFixed(8)) });
  }
  return out;
}

/**
 * Fetch `days` of a Yahoo symbol's adjusted closes and store them, first rescaling the
 * rows stored before the fetched window when Yahoo has re-based the series since (see
 * rebaseFactor). Its dividends in the window go to `DIV:<symbol>` as yields (see
 * dividendYields) and its splits to `SPLIT:<symbol>`; the first time, a 0 on the first day
 * marks each of those series as loaded, so a fund that pays nothing (or never split) isn't
 * fetched again for them. Returns { rows, rebased } (rebased:
 * the factor applied, or null).
 */
export async function loadYahooHistory(symbol, days) {
  const { bars, dividends = [], splits = [] } = await fetchDailyBars(symbol, days);
  const rows = bars
    .map(b => ({ date: b.trade_date, value: Number(b.adj_close ?? b.close_px) }))
    .filter(r => r.date >= HISTORY_FROM && Number.isFinite(r.value) && r.value > 0);
  if (!rows.length) return { rows: 0, rebased: null };
  // The first day of the fetched window that is also stored (normally its very first day).
  const [stored] = await query(
    `SELECT DATE_FORMAT(trade_date, '%Y-%m-%d') AS d, value FROM scenario_history
      WHERE series = ? AND trade_date BETWEEN ? AND ? ORDER BY trade_date LIMIT 1`,
    [symbol, rows[0].date, rows.at(-1).date]
  );
  const same = stored && rows.find(r => r.date === stored.d);
  const rebased = same ? rebaseFactor(Number(stored.value), same.value) : null;
  if (rebased) {
    await query(
      `UPDATE scenario_history SET value = value * ? WHERE series = ? AND trade_date < ?`,
      [rebased, symbol, rows[0].date]
    );
  }
  const yields = dividendYields(bars, dividends).filter(r => r.date >= HISTORY_FROM);
  const [marked] = await query('SELECT 1 AS x FROM scenario_history WHERE series = ? LIMIT 1', [divSeries(symbol)]);
  if (!marked) yields.unshift({ date: rows[0].date, value: 0 });
  if (yields.length) await upsertHistory(divSeries(symbol), yields);
  const ratios = splits.filter(x => x.split_date >= HISTORY_FROM).map(x => ({ date: x.split_date, value: Number(x.ratio.toFixed(8)) }));
  const [splitMarked] = await query('SELECT 1 AS x FROM scenario_history WHERE series = ? LIMIT 1', [splitSeries(symbol)]);
  if (!splitMarked) ratios.unshift({ date: rows[0].date, value: 0 });
  if (ratios.length) await upsertHistory(splitSeries(symbol), ratios);
  return { rows: await upsertHistory(symbol, rows), rebased };
}

/** A FRED series as [{ date, value }], from its CSV download (the whole series, one request). */
export async function fetchFred(id) {
  const res = await fetch(`https://fred.stlouisfed.org/graph/fredgraph.csv?id=${id}`, { signal: AbortSignal.timeout(30_000) });
  if (!res.ok) throw new Error(`FRED ${id}: HTTP ${res.status}`);
  const rows = [];
  for (const line of (await res.text()).split('\n').slice(1)) {
    const [date, v = ''] = line.trim().split(',');
    // FRED leaves market holidays blank (older files used '.'); Number('') would read as 0.
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || v.trim() === '' || v === '.') continue;
    const value = Number(v);
    if (Number.isFinite(value)) rows.push({ date, value });
  }
  return rows;
}

/**
 * Store the FRED series (and TBILL, the total-return index built from DTB3). FRED's CSV is
 * always the whole series; `since` ('YYYY-MM-DD' or null) limits what is written to the
 * recent part, so a daily top-up doesn't rewrite forty years of rows. TBILL is still built
 * from the whole DTB3 series, so its level matches a full load. Returns [{ series, rows }].
 */
export async function loadFredHistory({ since = null } = {}) {
  const out = [];
  for (const id of FRED_SERIES) {
    const rows = (await fetchFred(id)).filter(r => r.date >= '1980-01-01');
    const recent = list => (since ? list.filter(r => r.date >= since) : list);
    out.push({ series: `FRED:${id}`, rows: await upsertHistory(`FRED:${id}`, recent(rows)) });
    if (id === 'DTB3') out.push({ series: 'TBILL', rows: await upsertHistory('TBILL', recent(tbillIndex(rows))) });
  }
  return out;
}

/** Latest stored date per series: { [series]: 'YYYY-MM-DD' }. */
async function latestDates(series) {
  const rows = await query(
    `SELECT series, DATE_FORMAT(MAX(trade_date), '%Y-%m-%d') AS d
       FROM scenario_history WHERE series IN (${series.map(() => '?').join(',')}) GROUP BY series`,
    series
  );
  return Object.fromEntries(rows.map(r => [r.series, r.d]));
}

const shiftDays = (date, n) => new Date(Date.parse(`${date}T00:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10);

/**
 * The top-up behind the daily job and the Overview's Backfill: the Strategy Lab's indices
 * and real funds from Yahoo, then the FRED series (T-bill rate, exchange rates). Each series
 * fetches back to its latest stored day (at least a month, and at least `minDays`). One
 * failing series is reported and the rest carry on. Returns
 * [{ series, rows, latest?, rebased?, error? }].
 */
export async function refreshLabHistory(today, { minDays = 0 } = {}) {
  const yahoo = [...LAB_INDEXES, ...LAB_FUNDS];
  const fred = [...FRED_SERIES.map(id => `FRED:${id}`), 'TBILL'];
  const latest = await latestDates([...yahoo, ...fred]);
  const report = [];
  for (const symbol of yahoo) {
    try {
      const r = await loadYahooHistory(symbol, Math.max(minDays, topUpDays(latest[symbol] || null, today)));
      report.push({ series: symbol, ...r });
    } catch (e) {
      report.push({ series: symbol, rows: 0, error: String(e.message).slice(0, 80) });
    }
  }
  try {
    // From a month before the oldest of the FRED series' latest days (all of it if one is empty).
    const known = fred.map(s => latest[s]).filter(Boolean);
    const since = known.length === fred.length ? shiftDays(known.sort()[0], -TOP_UP_DAYS) : null;
    report.push(...await loadFredHistory({ since }));
  } catch (e) {
    report.push({ series: 'FRED', rows: 0, error: String(e.message).slice(0, 80) });
  }
  const now = await latestDates([...yahoo, ...fred]);
  return report.map(r => ({ ...r, latest: now[r.series] || null }));
}

/**
 * A top-up's report in brief: { ok, total, through (the Yahoo series' oldest latest day;
 * FRED publishes with a lag of its own), failed, rebased: ['QQQ×0.99850', …] }.
 */
export function summarizeLabHistory(report) {
  const failed = report.filter(r => r.error);
  const yahoo = new Set([...LAB_INDEXES, ...LAB_FUNDS]);
  const through = report.filter(r => !r.error && r.latest && yahoo.has(r.series)).map(r => r.latest).sort()[0] || null;
  return {
    ok: report.length - failed.length, total: report.length, through, failed,
    rebased: report.filter(r => r.rebased).map(r => `${r.series}×${r.rebased.toFixed(5)}`),
  };
}
