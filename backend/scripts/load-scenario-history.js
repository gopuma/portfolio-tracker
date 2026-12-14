/**
 * Load the long daily history the stress test's historical replay runs on, into
 * `scenario_history` (migration 009). Nothing in `prices` is touched.
 *
 *   - Yahoo, adjusted close back to 1985: every non-cash holding in any portfolio, every
 *     proxy in services/historicalReplay.js, and the USD/KRW and JPY/KRW rates
 *   - FRED: DEXKOUS (KRW per USD, from 1981) and DEXJPUS (JPY per USD) to carry the
 *     exchange rates back before Yahoo's start in Dec 2003; DTB3 (3-month T-bill rate);
 *     CPIAUCSL (US consumer prices, for the Strategy Lab's inflation baseline)
 *   - TBILL: a total-return index built from DTB3, for T-bill funds
 *   - the Strategy Lab's indices and real leveraged funds (services/strategyLab.js)
 *   - KRX-GOLD-SPOT and UPBIT-KRW-BTC aren't on Yahoo, so their rows are copied from `prices`
 *
 * Safe to re-run: rows are upserted. The daily job keeps the Strategy Lab series and FRED
 * current on its own (services/scenarioHistory.js); run this after adding a holding, and
 * now and then to extend the replay's other series to the latest date.
 *
 * Usage:
 *   node scripts/load-scenario-history.js            # everything
 *   node scripts/load-scenario-history.js NVDA ^SOX  # just these series
 *   npm run history:load
 */
import '../src/env.js';
import { pool, query } from '../src/db.js';
import { referenceSeries } from '../src/services/historicalReplay.js';
import { LAB_INDEXES, LAB_FUNDS } from '../src/services/strategyLab.js';
import { upsertHistory, loadYahooHistory, loadFredHistory, fullHistoryDays } from '../src/services/scenarioHistory.js';

// Symbols whose history lives in `prices` (from Naver and Upbit), not on Yahoo.
const FROM_PRICES = ['KRX-GOLD-SPOT', 'UPBIT-KRW-BTC'];
const NOT_ON_YAHOO = new Set([...FROM_PRICES, 'TBILL']);
const DAYS = fullHistoryDays();

async function copyFromPrices(symbol) {
  const rows = await query(
    `SELECT DATE_FORMAT(p.trade_date, '%Y-%m-%d') AS date, p.close_px AS value
       FROM prices p JOIN instruments i ON i.id = p.instrument_id
      WHERE i.symbol = ? ORDER BY p.trade_date`,
    [symbol]
  );
  return upsertHistory(symbol, rows.map(r => ({ date: r.date, value: Number(r.value) })));
}

async function run() {
  const wanted = process.argv.slice(2);
  const held = (await query(
    `SELECT DISTINCT symbol FROM portfolio_holdings WHERE symbol NOT LIKE 'CASH:%' ORDER BY symbol`
  )).map(r => r.symbol);
  const yahoo = [...new Set([...held, ...referenceSeries(), ...LAB_INDEXES, ...LAB_FUNDS])]
    .filter(s => !s.startsWith('FRED:') && !NOT_ON_YAHOO.has(s))
    .filter(s => !wanted.length || wanted.includes(s));

  const report = [];
  for (const s of yahoo) {
    try { report.push({ series: s, rows: (await loadYahooHistory(s, DAYS)).rows }); }
    catch (e) { report.push({ series: s, rows: 0, error: String(e.message).slice(0, 60) }); }
  }

  if (!wanted.length || wanted.some(w => w.startsWith('FRED:') || w === 'TBILL')) {
    try { report.push(...await loadFredHistory()); }
    catch (e) { report.push({ series: 'FRED', rows: 0, error: String(e.message).slice(0, 60) }); }
  }

  // Copied whether or not they're held yet: a few thousand rows each, and the replay needs
  // them to measure a holding's beta the day it's added.
  for (const s of FROM_PRICES) {
    if (!wanted.length || wanted.includes(s)) {
      report.push({ series: s, rows: await copyFromPrices(s) });
    }
  }

  const cov = await query(
    `SELECT series, DATE_FORMAT(MIN(trade_date), '%Y-%m-%d') AS first, DATE_FORMAT(MAX(trade_date), '%Y-%m-%d') AS last, COUNT(*) AS n
       FROM scenario_history GROUP BY series ORDER BY first, series`
  );
  const bySeries = new Map(report.map(r => [r.series, r]));
  console.table(cov.map(c => ({ ...c, error: bySeries.get(c.series)?.error || '' })));
  const failed = report.filter(r => r.error);
  if (failed.length) console.table(failed);
}

run()
  .catch(err => { console.error(err); process.exitCode = 1; })
  .finally(() => pool.end());
