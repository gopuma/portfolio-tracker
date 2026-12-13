/**
 * Transaction ledger: transactions are the source of truth. Current holdings, cash
 * balances, and the value-chart composition are all DERIVED from them (average-cost).
 *
 *  - buy:      +shares to the lot; new avg cost = (oldSh·oldAvg + buySh·price)/(oldSh+buySh).
 *  - sell:     −shares; avg cost unchanged (avg-cost method).
 *  - deposit:  +amount of cash in (currency, account)  [symbol CASH:<CCY>, shares=amount, price=1]
 *  - withdraw: −amount of cash.
 *
 * Cash is managed MANUALLY via deposit/withdraw only — buys and sells do NOT move cash.
 * Cash may go negative (via withdraw) — allowed, surfaced with a warning at the route.
 */
import { query } from '../db.js';

const EPS = 1e-9;
const isCashSide = side => side === 'deposit' || side === 'withdraw';

// Every DB helper takes an optional executor `q` (defaults to the pool) so a route can run
// the ledger write and the re-derive on one transaction's connection — see withTransaction.
export async function loadTransactions(portfolioId, q = query) {
  return q(
    `SELECT id, symbol, account, side, shares, price, currency,
            DATE_FORMAT(trade_date,'%Y-%m-%d') AS trade_date
       FROM transactions WHERE portfolio_id = ? ORDER BY trade_date ASC, id ASC`,
    [portfolioId]
  );
}

/**
 * Derive current securities holdings (net shares + average cost) and cash balances from a
 * portfolio's transactions (must be ordered by trade_date, id). Returns
 * { holdings:[{symbol,account,shares,cost_price,currency}], cashLots:[{symbol:'CASH:<CCY>',…}] }.
 */
export function deriveState(txns) {
  const sec = new Map();   // `${symbol}|${account}` -> { symbol, account, currency, shares, cost }
  const cash = new Map();  // `${ccy}|${account}` -> amount
  const bumpCash = (ccy, acct, delta) => {
    const k = `${ccy}|${acct}`;
    cash.set(k, (cash.get(k) || 0) + delta);
  };

  for (const t of txns) {
    const shares = Number(t.shares);
    const price = Number(t.price);
    const acct = t.account || '';

    if (isCashSide(t.side)) {
      const ccy = t.currency || (String(t.symbol).startsWith('CASH:') ? String(t.symbol).slice(5) : 'USD');
      bumpCash(ccy, acct, (t.side === 'deposit' ? 1 : -1) * shares * (price || 1));
      continue;
    }

    // buy / sell — update the lot and its cash leg.
    const k = `${t.symbol}|${acct}`;
    const h = sec.get(k) || { symbol: t.symbol, account: acct, currency: t.currency, shares: 0, cost: 0 };
    if (t.side === 'buy') {
      h.shares += shares;
      h.cost += shares * price;
    } else { // sell — reduce basis at the current average
      const avg = h.shares > EPS ? h.cost / h.shares : 0;
      h.shares -= shares;
      h.cost -= shares * avg;
    }
    h.currency = t.currency || h.currency;
    sec.set(k, h);
    // Cash is managed manually — buys/sells do not move cash.
  }

  const holdings = [];
  for (const h of sec.values()) {
    if (Math.abs(h.shares) < EPS) continue;
    holdings.push({
      symbol: h.symbol, account: h.account, shares: h.shares,
      cost_price: h.cost / h.shares, currency: h.currency,
    });
  }
  const cashLots = [];
  for (const [key, amt] of cash) {
    if (Math.abs(amt) < EPS) continue;
    const [ccy, acct] = key.split('|');
    cashLots.push({ symbol: `CASH:${ccy}`, account: acct, shares: amt, cost_price: 1, currency: ccy });
  }
  return { holdings, cashLots };
}

/**
 * Re-derive the `portfolio_holdings` cache from the ledger (called after any transaction
 * write). Existing reads (computePortfolio, analytics, MPT) keep working off this cache.
 */
export async function rederivePortfolioHoldings(portfolioId, q = query) {
  const txns = await loadTransactions(portfolioId, q);
  const { holdings, cashLots } = deriveState(txns);
  const all = [...holdings, ...cashLots];

  // Upsert by (portfolio_id, symbol, account) so a lot keeps a STABLE id across re-derives
  // (a DELETE+INSERT would churn ids and break the Holdings-table edit/remove, which
  // references holdings by id).
  for (const h of all) {
    await q(
      `INSERT INTO portfolio_holdings (portfolio_id, symbol, account, shares, cost_price, currency)
       VALUES (?, ?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE shares = VALUES(shares), cost_price = VALUES(cost_price), currency = VALUES(currency)`,
      [portfolioId, h.symbol, h.account, h.shares, h.cost_price, h.currency]
    );
  }
  // Drop lots that no longer exist (fully sold / withdrawn).
  const keep = new Set(all.map(h => `${h.symbol}|${h.account}`));
  const existing = await q(`SELECT id, symbol, account FROM portfolio_holdings WHERE portfolio_id = ?`, [portfolioId]);
  for (const e of existing) {
    if (!keep.has(`${e.symbol}|${e.account || ''}`)) {
      await q(`DELETE FROM portfolio_holdings WHERE id = ?`, [e.id]);
    }
  }
  return { holdings, cashLots, txns };
}

/**
 * The factor to multiply every buy price of one lot by so its DERIVED average cost (the one
 * deriveState gives, which weights later buys by the shares still held after sells) becomes
 * `target`. `lotTxns` are that lot's buys and sells in trade order. Exact, because the
 * derived cost is linear in the buy prices: sells take cost out at the running average, so
 * scaling every buy by k scales every running cost, and the final average, by k.
 *
 * Returns null when there is no usable average to scale (the lot is fully sold, or every
 * buy was at zero): the caller then sets the buys flat to the target.
 */
export function avgCostScale(lotTxns, target) {
  const [h] = deriveState(lotTxns.filter(t => !isCashSide(t.side))).holdings;
  return h && h.shares > EPS && h.cost_price > 0 ? target / h.cost_price : null;
}

/**
 * First point in the ledger's history where a securities lot holds negative shares, or
 * null. Walks in trade order (txns ordered by trade_date, id), so it catches more than a
 * negative end balance: deleting an early buy, or back-dating a sell ahead of the buy
 * that funds it, leaves a lot short for a stretch even when the final count is fine.
 * Cash is exempt — a negative balance there is allowed (margin) and only warned about.
 * Returns { symbol, account, trade_date, shares }.
 */
export function findOversell(txns) {
  const running = new Map();
  for (const t of txns) {
    if (isCashSide(t.side)) continue;
    const k = `${t.symbol}|${t.account || ''}`;
    const next = (running.get(k) || 0) + (t.side === 'buy' ? 1 : -1) * Number(t.shares);
    running.set(k, next);
    if (next < -EPS) return { symbol: t.symbol, account: t.account || '', trade_date: t.trade_date, shares: next };
  }
  return null;
}

/**
 * Convert a portfolio's transactions into the change-log "events" the value chart consumes
 * (see walkDailyValues): one `set` per trade with the lot's CUMULATIVE shares as of its
 * trade_date (`delete` when it reaches 0). Each distinct (symbol, account) gets a stable
 * synthetic lot id.
 *
 * Cash sides are skipped unless `includeCash` — the chart is securities-only by default, so
 * an idle cash band doesn't dominate the trend. Included, a deposit/withdraw becomes a
 * running balance on the reserved `CASH:<CCY>` symbol, which the walk values at face (1)
 * in its own currency and converts like any other cross-currency lot.
 */
export function transactionsToEvents(txns, nameBySymbol = {}, instrumentIdBySymbol = {}, includeCash = false) {
  const lotId = new Map();
  const cum = new Map(); // lotKey -> running shares
  const events = [];
  for (const t of txns) {
    const cash = isCashSide(t.side);
    if (cash && !includeCash) continue;
    const key = `${t.symbol}|${t.account || ''}`;
    if (!lotId.has(key)) lotId.set(key, lotId.size + 1);
    const prev = cum.get(key) || 0;
    const sign = (t.side === 'buy' || t.side === 'deposit') ? 1 : -1;
    const next = prev + sign * Number(t.shares);
    cum.set(key, next);
    events.push({
      id: t.id,
      holding_id: lotId.get(key),
      symbol: t.symbol,
      instrument_id: cash ? null : (instrumentIdBySymbol[t.symbol] ?? null),
      currency: t.currency,
      shares: next,
      // The trade itself, for the chart's cost basis and money in/out: signed share change
      // and the price it traded at (cash moves at face, like deriveState).
      delta: sign * Number(t.shares),
      price: cash ? (Number(t.price) || 1) : Number(t.price),
      name: cash ? null : (nameBySymbol[t.symbol] || null),
      action: Math.abs(next) < EPS ? 'delete' : 'set',
      effective_date: t.trade_date,
    });
  }
  return events;
}
