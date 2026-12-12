import express from 'express';
import { query, getInstrument } from '../db.js';
import { fetchQuotes } from '../services/priceFetcher.js';
import { UPBIT_MARKETS, fetchLiveUpbit } from '../services/upbitFetcher.js';

export const pricesRouter = express.Router();

// Upper bound on ?days for the history endpoint (~109y) — past the oldest series Yahoo
// publishes (S&P 500 from 1927), so it bounds the response without truncating one.
export const MAX_PRICE_DAYS = 40000;

/**
 * Batch live quotes for several symbols in one Yahoo call. `?symbols=^GSPC,^DJI,...`
 * Returns { quotes: { SYM: { price, currency, time, market_state, previous_close,
 * change, change_percent } } }. `market_state === 'REGULAR'` means the market is open
 * and `price` is live; otherwise `price` is the latest close. Defined before /:symbol
 * so the literal path isn't swallowed by the symbol param.
 */
pricesRouter.get('/quotes', async (req, res, next) => {
  try {
    const symbols = String(req.query.symbols || '').split(',').map(s => s.trim()).filter(Boolean);
    if (symbols.length === 0) return res.json({ quotes: {} });
    const quotes = await fetchQuotes(symbols);

    // Won bitcoin isn't on Yahoo: its live price is Upbit's last trade. Bitcoin trades
    // around the clock, so the market is always open.
    await Promise.all(symbols.filter(s => UPBIT_MARKETS[s]).map(async s => {
      try {
        const t = await fetchLiveUpbit(UPBIT_MARKETS[s]);
        quotes[s] = {
          price: t.price, currency: 'KRW', time: t.traded_at, market_state: 'REGULAR',
          previous_close: t.price - t.change, change: t.change, change_percent: t.change_pct * 100,
        };
      } catch { /* falls back to the stored close below */ }
    }));

    // Fall back to the latest stored close for any symbol Yahoo didn't price (offline /
    // throttled) so the cards still render the last known value with market_state 'CLOSED'.
    const missing = symbols.filter(s => quotes[s]?.price == null);
    if (missing.length) {
      const placeholders = missing.map(() => '?').join(',');
      const rows = await query(
        `SELECT i.symbol, i.currency, lp.close_px, lp.trade_date,
                (SELECT close_px FROM prices p FORCE INDEX (uniq_instrument_date) WHERE p.instrument_id = i.id AND p.trade_date < lp.trade_date ORDER BY p.trade_date DESC LIMIT 1) AS prev_close
           FROM instruments i
           JOIN v_latest_prices lp ON lp.instrument_id = i.id
          WHERE i.symbol IN (${placeholders})`,
        missing
      );
      for (const r of rows) {
        const price = Number(r.close_px);
        const prev = r.prev_close != null ? Number(r.prev_close) : null;
        quotes[r.symbol] = {
          price, currency: r.currency || null, time: r.trade_date || null,
          market_state: 'CLOSED', previous_close: prev,
          change: prev != null ? price - prev : null,
          change_percent: prev ? ((price - prev) / prev) * 100 : null,
          stored: true,
        };
      }
    }
    res.json({ quotes });
  } catch (e) { next(e); }
});

/** Real-time quote for a symbol straight from Yahoo (not the stored EOD close). */
pricesRouter.get('/:symbol/live', async (req, res, next) => {
  try {
    const symbol = req.params.symbol;
    const quotes = await fetchQuotes([symbol]);
    const hit = quotes[symbol];
    if (!hit || hit.price == null) return res.status(404).json({ error: `No live quote for ${symbol}` });
    res.json({
      symbol,
      price: Number(hit.price),
      currency: hit.currency || null,
      time: hit.time || null,
      market_state: hit.market_state || null,
      previous_close: hit.previous_close ?? null,
      change: hit.change ?? null,
      change_percent: hit.change_percent ?? null,
    });
  } catch (e) { next(e); }
});

pricesRouter.get('/:symbol', async (req, res, next) => {
  try {
    const inst = await getInstrument(req.params.symbol);
    if (!inst) return res.status(404).json({ error: 'Instrument not found' });
    // Cap generously rather than at 5y — the FX pairs carry ~22y of history and the
    // card lets you ask for all of it. Falls back to 90 on a non-numeric `days`
    // (bare Number() would yield NaN and blow up the INTERVAL below).
    const requested = Number(req.query.days);
    const days = Math.min(Number.isFinite(requested) && requested >= 1 ? Math.floor(requested) : 90, MAX_PRICE_DAYS);
    const rows = await query(
      `SELECT trade_date, open_px, high_px, low_px, close_px, volume
       FROM prices
       WHERE instrument_id = ?
         AND trade_date >= DATE_SUB(CURDATE(), INTERVAL ? DAY)
       ORDER BY trade_date ASC`,
      [inst.id, days]
    );
    res.json({
      symbol: inst.symbol,
      display_name: inst.display_name,
      currency: inst.currency,
      days,
      count: rows.length,
      prices: rows,
    });
  } catch (e) { next(e); }
});
