/**
 * Any ticker's long daily history for the Strategy Lab's portfolio simulation: Yahoo's
 * adjusted close (dividends and splits folded in, so it reads as total return), cached in
 * `scenario_history` like the lab's own funds. A ticker seen for the first time is loaded
 * back to 1985 (or its launch); a stored one is topped up when it is more than a few days
 * behind. One fetch per ticker at a time, however many pages ask.
 */
import { query } from '../db.js';
import { loadYahooHistory, topUpDays, divSeries, splitSeries } from './scenarioHistory.js';
import { LAB_RATE, LAB_CPI } from './strategyLab.js';
import { todayLocal } from '../validation.js';

export const MAX_TICKERS = 12;
// Yahoo's symbol characters: letters, digits and . - ^ = (005930.KS, BRK-B, ^GSPC, KRW=X).
const SYMBOL = /^[A-Z0-9][A-Z0-9.^=-]{0,19}$|^\^[A-Z0-9.=-]{1,19}$/;
// Series in scenario_history that are not Yahoo symbols: built here or loaded from elsewhere.
// They can be read but never re-fetched from Yahoo, which would overwrite them.
const NOT_YAHOO = new Set(['TBILL', 'KRX-GOLD-SPOT', 'UPBIT-KRW-BTC']);
const STALE_DAYS = 4; // a weekend and a holiday
const DAY_MS = 86_400_000;

/** 'qqq, schd ,qqq' → ['QQQ', 'SCHD']; throws on a symbol that can't be one, or too many. */
export function parseTickers(raw) {
  const list = [...new Set(String(raw || '').split(',').map(s => s.trim().toUpperCase()).filter(Boolean))];
  if (!list.length) throw Object.assign(new Error('Give at least one ticker.'), { status: 400 });
  if (list.length > MAX_TICKERS) throw Object.assign(new Error(`At most ${MAX_TICKERS} tickers.`), { status: 400 });
  const bad = list.filter(s => !SYMBOL.test(s));
  if (bad.length) throw Object.assign(new Error(`Not a ticker: ${bad.join(', ')}`), { status: 400 });
  return list;
}

/** Whether a series whose latest stored day is `latest` needs a top-up on `today`. */
export function isStale(latest, today) {
  if (!latest) return true;
  return (Date.parse(`${today}T00:00:00Z`) - Date.parse(`${latest}T00:00:00Z`)) / DAY_MS > STALE_DAYS;
}

const inFlight = new Map();
// A ticker stored before dividends and splits were kept (no DIV:/SPLIT: series yet) is
// fetched again in full.
function ensureOne(symbol, latest, today, hasDivs) {
  if (NOT_YAHOO.has(symbol) || (!isStale(latest, today) && hasDivs)) return Promise.resolve();
  if (!inFlight.has(symbol)) {
    inFlight.set(symbol, loadYahooHistory(symbol, topUpDays(hasDivs ? latest : null, today)).finally(() => inFlight.delete(symbol)));
  }
  return inFlight.get(symbol);
}

/**
 * { series: { [ticker]: [[date, value], …] }, divs: { [ticker]: [[ex-date, yield], …] },
 * splits: { [ticker]: [[date, new shares per old], …] },
 * failed: { [ticker]: reason }, rate, cpi, usdkrw }: each ticker's adjusted closes, oldest
 * first, and its dividends as a share of the price (already inside the adjusted closes;
 * kept apart to show and tax them), plus the T-bill rate (% a year) and US consumer prices
 * for the cash part and the inflation baseline, and the latest KRW per USD.
 */
export async function labTickers(tickers, today = todayLocal()) {
  const list = (n) => tickers.map(() => '?').join(', ') || n;
  const latestRows = await query(
    `SELECT series, DATE_FORMAT(MAX(trade_date), '%Y-%m-%d') AS d FROM scenario_history WHERE series IN (${list()}) GROUP BY series`,
    tickers
  );
  const latest = Object.fromEntries(latestRows.map(r => [r.series, r.d]));
  const divNames = tickers.map(divSeries), splitNames = tickers.map(splitSeries);
  const markerNames = [...divNames, ...splitNames];
  const divRows = await query(`SELECT DISTINCT series FROM scenario_history WHERE series IN (${markerNames.map(() => '?').join(', ')})`, markerNames);
  const marked = new Set(divRows.map(r => r.series));
  const failed = {};
  await Promise.all(tickers.map(async s => {
    try { await ensureOne(s, latest[s] || null, today, marked.has(divSeries(s)) && marked.has(splitSeries(s))); } catch (e) {
      // A failed top-up still leaves the stored history to use; only a ticker with none fails.
      if (!latest[s]) failed[s] = String(e.message || e).slice(0, 120);
    }
  }));
  const names = [...tickers, ...divNames, ...splitNames, LAB_RATE, LAB_CPI];
  const rows = await query(
    `SELECT series, DATE_FORMAT(trade_date, '%Y-%m-%d') AS d, value FROM scenario_history
      WHERE series IN (${names.map(() => '?').join(', ')}) ORDER BY series, trade_date`,
    names
  );
  const all = {};
  for (const r of rows) (all[r.series] ||= []).push([r.d, Number(r.value)]);
  const series = {}, divs = {}, splits = {};
  for (const s of tickers) {
    if (all[s]?.length >= 2) series[s] = all[s];
    else failed[s] ||= 'No price history found for this ticker.';
    divs[s] = (all[divSeries(s)] || []).filter(r => r[1] > 0);
    splits[s] = (all[splitSeries(s)] || []).filter(r => r[1] > 0);
  }
  const [fx] = await query(`SELECT value FROM scenario_history WHERE series = 'FRED:DEXKOUS' ORDER BY trade_date DESC LIMIT 1`);
  return { series, divs, splits, failed, rate: all[LAB_RATE] || [], cpi: all[LAB_CPI] || [], usdkrw: fx ? Number(fx.value) : null };
}
