/**
 * Data for the Strategy Lab page: the long daily history its leveraged-ETF simulation
 * runs on, read from `scenario_history` (loaded by scripts/load-scenario-history.js).
 *
 * The simulation itself runs in the browser (frontend/src/strategyLab.js). It builds each
 * 1×/2×/3× fund from its index's daily moves, so it reaches back before the real funds
 * launched (TQQQ 2010, QLD 2006, SOXL 2010); the real funds' adjusted closes come along
 * so the page can show how close the simulation tracks them since launch.
 */
import { query } from '../db.js';

// Underlying indices (price only), the 3-month T-bill rate (FRED, % a year), and the real
// funds for the since-launch comparison (adjusted close: dividends folded in).
export const LAB_INDEXES = ['^NDX', '^SOX', '^GSPC'];
export const LAB_RATE = 'FRED:DTB3';
// US consumer prices (monthly index), for the plan's inflation + real-return baseline.
export const LAB_CPI = 'FRED:CPIAUCSL';
export const LAB_FUNDS = ['QQQ', 'QLD', 'TQQQ', 'SOXX', 'USD', 'SOXL', 'SPY', 'SSO', 'UPRO'];
export const LAB_SERIES = [...LAB_INDEXES, LAB_RATE, LAB_CPI, ...LAB_FUNDS];

/**
 * { through, series: { [name]: [[date, value], …] }, usdkrw }, oldest first. `usdkrw` is the
 * latest KRW per USD (FRED DEXKOUS), so the page can turn Korea's ₩2.5M yearly tax
 * allowance into dollars when the plan is in dollars; null when it isn't loaded.
 */
export async function labHistory() {
  const rows = await query(
    `SELECT series, DATE_FORMAT(trade_date, '%Y-%m-%d') AS d, value
       FROM scenario_history WHERE series IN (${LAB_SERIES.map(() => '?').join(', ')})
      ORDER BY series, trade_date`,
    LAB_SERIES
  );
  const series = {};
  for (const r of rows) (series[r.series] ||= []).push([r.d, Number(r.value)]);
  const through = LAB_INDEXES.map(s => series[s]?.at(-1)?.[0]).filter(Boolean).sort()[0] || null;
  const [fx] = await query(
    `SELECT value FROM scenario_history WHERE series = 'FRED:DEXKOUS' ORDER BY trade_date DESC LIMIT 1`
  );
  return { through, series, usdkrw: fx ? Number(fx.value) : null };
}
