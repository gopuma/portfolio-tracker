/**
 * Ensure a ticker is tracked in the instruments table with backfilled price history,
 * so downstream features (returns, risk metrics) have data to work with.
 * Used when a user registers a ticker into a portfolio.
 */
import { query, getInstrument } from '../db.js';
import { fetchAndStorePrices, fetchQuoteMeta } from './priceFetcher.js';

const BACKFILL_DAYS = 1825; // ~5 years so 5-year returns work out of the box

/**
 * Yahoo symbols to try for a bare Korean code, KOSPI (.KS) first, then KOSDAQ (.KQ). Codes
 * are six characters: six digits, or (for listings since 2024) digits with one letter, like
 * 0074K0. Anything else is already a full symbol and is returned as the only candidate.
 */
export function koreanCandidates(raw) {
  const symbol = (raw || '').trim();
  return /^\d{4}[0-9A-Z]\d$/i.test(symbol)
    ? [`${symbol.toUpperCase()}.KS`, `${symbol.toUpperCase()}.KQ`]
    : [symbol];
}

/**
 * Of the Yahoo quotes found for one Korean code's candidates ([{ symbol, meta }], meta null
 * when Yahoo had nothing), the live listing: the one that traded most recently. Yahoo still
 * answers for the wrong suffix with a stale quote (247540.KS, a KOSDAQ stock, last traded
 * July 2024 at more than twice today's price), so "the first one found" isn't enough. A tie
 * keeps the earlier candidate (KOSPI). Returns null when none was found.
 */
export function pickListing(found) {
  const when = m => (m?.time ? new Date(m.time).getTime() || 0 : 0);
  let best = null;
  for (const f of found) if (f.meta && (!best || when(f.meta) > when(best.meta))) best = f;
  return best;
}

/**
 * Resolve a symbol the way a person types it. A bare Korean code becomes whichever of .KS
 * or .KQ is already tracked, or else the one Yahoo shows trading (see pickListing): always
 * appending .KS left KOSDAQ stocks not found, or worse, priced from a stale listing.
 * Returns { symbol, meta }, meta being the Yahoo quote when one was looked up (null when the
 * instrument was already tracked or nothing matched; then symbol is the first candidate,
 * so a "not found" names it).
 */
export async function resolveSymbol(raw) {
  const candidates = koreanCandidates(raw);
  if (candidates.length === 1) return { symbol: candidates[0], meta: null };
  for (const c of candidates) if (await getInstrument(c)) return { symbol: c, meta: null };
  const found = [];
  for (const c of candidates) found.push({ symbol: c, meta: await fetchQuoteMeta(c) });
  return pickListing(found) || { symbol: candidates[0], meta: null };
}

// Infer market/currency from the symbol and Yahoo metadata.
function inferMarket(symbol, meta) {
  if (/\.K[SQ]$/i.test(symbol) || meta?.currency === 'KRW') return { market: 'KR', currency: meta?.currency || 'KRW' };
  return { market: 'US', currency: meta?.currency || 'USD' };
}

/**
 * @returns {Promise<{instrument: object, created: boolean, latest_close: number|null}>}
 */
export async function ensureTrackedInstrument(rawSymbol) {
  if (!(rawSymbol || '').trim()) throw Object.assign(new Error('symbol is required'), { status: 400 });
  // Bare Korean codes → .KS or .KQ, whichever exists.
  const { symbol, meta: looked } = await resolveSymbol(rawSymbol);

  let inst = await getInstrument(symbol);
  let created = false;

  if (!inst) {
    const meta = looked || await fetchQuoteMeta(symbol);
    if (!meta) throw Object.assign(new Error(`Ticker "${symbol}" not found on Yahoo Finance`), { status: 404 });
    const { market, currency } = inferMarket(symbol, meta);
    // watchlist=0 — registered for a portfolio, not shown on the Overview market tables.
    const result = await query(
      `INSERT INTO instruments (symbol, display_name, asset_class, currency, market, category, watchlist)
       VALUES (?, ?, 'STOCK', ?, ?, 'portfolio', 0)`,
      [symbol, meta.name || symbol, currency, market]
    );
    inst = { id: result.insertId, symbol, display_name: meta.name || symbol, asset_class: 'STOCK', currency, market };
    created = true;
    try { await fetchAndStorePrices(inst, BACKFILL_DAYS); } catch { /* best-effort backfill */ }
  }

  const latest = await query(`SELECT close_px FROM v_latest_prices WHERE instrument_id = ?`, [inst.id]);
  return { instrument: inst, created, latest_close: latest[0] ? Number(latest[0].close_px) : null };
}
