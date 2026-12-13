/**
 * A portfolio's dividend picture, in three figures that are easy to confuse:
 *
 *   dividend yield   last 12 months' dividends per share ÷ today's price
 *                    (what the holding pays now, relative to what it costs now)
 *   yield on cost    the same dividends ÷ your average cost
 *                    (what it pays relative to what you paid)
 *   total return     since your first purchase: price change + exchange rate + dividends
 *                    after tax, over the money you put in (see periodProfit)
 *
 * Yields are before tax, as funds and brokers quote them; income is shown both before and
 * after withholding. Dividends you actually earned follow the ledger: on each ex-dividend
 * date, only the shares you held before that day count, per account, so later buys and
 * sells are reflected exactly. They are counted on the ex-date; the cash arrives a few
 * days later, on the pay date.
 */
import { query } from '../db.js';
import { periodProfit, dividendTaxRate, asOf, seriesBySymbol } from './periodProfit.js';

const isCash = sym => typeof sym === 'string' && sym.startsWith('CASH:');

/** 'YYYY-MM-DD' one calendar year earlier (string bound for the trailing window). */
export const yearBefore = d => `${Number(d.slice(0, 4)) - 1}${d.slice(4)}`;

/**
 * Pure calculation. Inputs:
 *   txns      ledger rows {symbol, account, side, shares, price, currency, trade_date}, ascending
 *   holdings  current lots from computePortfolio: {symbol, account, shares, cost_price, currency,
 *             display_name, is_cash, market_value_base, cost_basis_base} (today's FX)
 *   dividends Map symbol → [{d, v}] per-share dividends by ex-date, ascending
 *   latest    Map symbol → latest close
 *   toBase    (amount, currency, date | null) → base currency; null date = today's rate;
 *             null when there is no rate (left out of the income figures)
 *   today     'YYYY-MM-DD'
 */
export function dividendSummary({ txns, holdings, dividends, latest, toBase, today, taxRate = dividendTaxRate }) {
  const trades = txns.filter(t => !isCash(t.symbol) && (t.side === 'buy' || t.side === 'sell'));
  const lots = holdings.filter(h => !h.is_cash && !isCash(h.symbol) && Number(h.shares) > 0);
  const since = trades[0]?.trade_date ?? null;
  const windowStart = yearBefore(today);

  // Total return from the first purchase: every trade at its recorded price (closes are left
  // out on purpose, so periodProfit keeps the price you typed), dividends after tax.
  const totalReturn = rows => (since == null ? null : periodProfit({
    txns: rows, start: since, end: today, closes: new Map(), dividends, latest, toBase, taxRate,
  }));

  const symbols = [...new Set([...trades.map(t => t.symbol), ...lots.map(h => h.symbol)])];
  const bySymbol = symbols.map(symbol => {
    const mine = lots.filter(h => h.symbol === symbol);
    const shares = mine.reduce((a, h) => a + Number(h.shares), 0);
    const costNative = mine.reduce((a, h) => a + Number(h.shares) * Number(h.cost_price), 0);
    const currency = mine[0]?.currency ?? trades.find(t => t.symbol === symbol)?.currency;
    const price = latest.get(symbol) ?? null;

    const recent = (dividends.get(symbol) || []).filter(x => x.d > windowStart && x.d <= today);
    const ttm = recent.reduce((a, x) => a + x.v, 0);
    const avgCost = shares > 0 ? costNative / shares : null;
    const income = mine.reduce((a, h) => a + (toBase(Number(h.shares) * ttm, h.currency, null) ?? 0), 0);
    const incomeAfterTax = mine.reduce(
      (a, h) => a + (toBase(Number(h.shares) * ttm, h.currency, null) ?? 0) * (1 - taxRate(h.currency, h.account)), 0);
    const r = totalReturn(trades.filter(t => t.symbol === symbol));

    return {
      symbol,
      name: mine[0]?.display_name || symbol,
      currency,
      shares,
      price,
      avg_cost: avgCost,
      market_value: mine.reduce((a, h) => a + (Number(h.market_value_base) || 0), 0),
      cost_basis: mine.reduce((a, h) => a + (Number(h.cost_basis_base) || 0), 0),
      payments_12m: recent.length,
      dividends_12m: ttm,
      last_ex_date: recent.at(-1)?.d ?? null,
      last_amount: recent.at(-1)?.v ?? null,
      dividend_yield: price > 0 && shares > 0 ? ttm / price : null,
      yield_on_cost: avgCost > 0 ? ttm / avgCost : null,
      annual_income: income,
      annual_income_after_tax: incomeAfterTax,
      earned: r?.dividends ?? 0,
      total_return: r && { profit: r.profit, return: r.return, price_and_fx: r.price_and_fx, invested: r.invested },
    };
  }).filter(s => s.shares > 0 || s.earned > 0)
    .sort((a, b) => b.annual_income - a.annual_income || a.symbol.localeCompare(b.symbol));

  const held = bySymbol.filter(s => s.shares > 0);
  const marketValue = held.reduce((a, s) => a + s.market_value, 0);
  const costBasis = held.reduce((a, s) => a + s.cost_basis, 0);
  const income = held.reduce((a, s) => a + s.annual_income, 0);
  const whole = totalReturn(trades);
  return {
    since,
    today,
    window_start: windowStart,
    by_symbol: bySymbol,
    totals: {
      market_value: marketValue,
      cost_basis: costBasis,
      annual_income: income,
      annual_income_after_tax: held.reduce((a, s) => a + s.annual_income_after_tax, 0),
      dividend_yield: marketValue > 0 ? income / marketValue : null,
      yield_on_cost: costBasis > 0 ? income / costBasis : null,
      payers: held.filter(s => s.dividends_12m > 0).length,
      earned: whole?.dividends ?? 0,
      total_return: whole && {
        profit: whole.profit, return: whole.return, price_and_fx: whole.price_and_fx,
        dividends: whole.dividends, invested: whole.invested, missing: whole.missing,
      },
    },
  };
}

/**
 * Load what dividendSummary needs for one portfolio. `holdings` are computePortfolio's lots
 * (the route already has them); `rates` today's { krwPerUsd, krwPerJpy }.
 */
export async function loadDividendSummary(portfolioId, base, rates, holdings, { today }) {
  const txns = await query(
    `SELECT symbol, account, side, shares, price, currency, DATE_FORMAT(trade_date,'%Y-%m-%d') AS trade_date
       FROM transactions WHERE portfolio_id = ? ORDER BY trade_date ASC, id ASC`,
    [portfolioId]
  );
  const symbols = [...new Set([
    ...txns.filter(t => !isCash(t.symbol)).map(t => t.symbol),
    ...holdings.filter(h => !h.is_cash).map(h => h.symbol),
  ])];
  if (symbols.length === 0) return null;
  const firstTrade = txns.find(t => !isCash(t.symbol))?.trade_date ?? today;
  const windowStart = yearBefore(today);
  const from = firstTrade < windowStart ? firstTrade : windowStart;

  const list = symbols.map(() => '?').join(', ');
  const [divRows, fxRows, latestRows] = await Promise.all([
    query(
      `SELECT i.symbol, DATE_FORMAT(d.ex_date,'%Y-%m-%d') AS d, d.amount AS v
         FROM dividends d JOIN instruments i ON i.id = d.instrument_id
        WHERE i.symbol IN (${list}) AND d.ex_date >= ? ORDER BY d.ex_date`,
      [...symbols, from]
    ),
    query(
      `SELECT i.symbol, DATE_FORMAT(p.trade_date,'%Y-%m-%d') AS d, p.close_px AS v
         FROM prices p JOIN instruments i ON i.id = p.instrument_id
        WHERE i.symbol IN ('KRW=X', 'JPYKRW=X') AND p.trade_date >= ? ORDER BY p.trade_date`,
      [firstTrade < today ? firstTrade : today]
    ),
    query(
      `SELECT i.symbol, lp.close_px AS v FROM instruments i
         JOIN v_latest_prices lp ON lp.instrument_id = i.id WHERE i.symbol IN (${list})`,
      symbols
    ),
  ]);
  const fx = seriesBySymbol(fxRows);
  // KRW per unit of a currency: that day's close for a dated amount, today's rate for null.
  const krwPer = (ccy, date) => {
    if (ccy === 'KRW') return 1;
    const live = ccy === 'USD' ? rates.krwPerUsd : ccy === 'JPY' ? rates.krwPerJpy : null;
    if (date == null) return live;
    return asOf(fx.get(ccy === 'USD' ? 'KRW=X' : ccy === 'JPY' ? 'JPYKRW=X' : ''), date) ?? live;
  };
  const toBase = (amount, ccy, date) => {
    if (ccy === base) return amount;
    const a = krwPer(ccy, date), b = krwPer(base, date);
    return a && b ? (amount * a) / b : null; // no rate, or an unsupported currency: not valued
  };
  return dividendSummary({
    txns,
    holdings,
    dividends: seriesBySymbol(divRows),
    latest: new Map(latestRows.map(r => [r.symbol, Number(r.v)])),
    toBase,
    today,
  });
}
