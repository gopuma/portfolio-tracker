/**
 * Recurring buys (migration 018): `krw_amount` won every month on the plan's day, split
 * across US-listed securities by weight and spent on whole shares only.
 *
 * The allocation is a list of slots, `SYMBOL:weight`. A slot can move to another security
 * from a date, `OLD>NEW@YYYY-MM-DD:weight` (QQQ>QQQM@2020-10-13:3): before that day its money
 * buys OLD, from then on NEW, and the OLD shares already bought are kept.
 *
 * Each slot has its own pot of dollars. Every month its weight's share of the won, converted
 * at that day's KRW per USD (to the cent, rounded down, as a bank would), goes into its pot;
 * with reinvest_dividends, every dividend (after dividend_tax_pct is withheld, to the cent)
 * is split by the same weights into the pots. Whenever a pot holds the price of at least one
 * share, as many whole shares as it can pay for are bought at that day's close. "Whole"
 * means whole on that day: stored prices are split-adjusted, so before a split a real share
 * cost the adjusted close times the split ratio (see the splits table), and the ledger
 * records the adjusted share count (3 per real share before a 3-for-1 split). What is left
 * in a pot waits for the next month or dividend.
 *
 * The month's buy day is the plan's day (the month's last day when it is shorter), or the
 * next day with a close for every security being bought when the market was shut; it is
 * booked once that close is stored. A dividend is paid on the shares held before its
 * ex-date, credited and reinvested at that day's close (in reality it arrives a few days later).
 *
 * The plan is replayed from its start over stored closes, dividends, splits and exchange
 * rates on every run, and only events not yet in recurring_buy_fills are booked. Each event
 * books its buys and one cash row: the money that came in minus what was spent, in cents, so
 * the portfolio's USD cash is the sum of the pots.
 */
import { query, withTransaction } from '../db.js';
import { rederivePortfolioHoldings, findOversell } from './ledgerService.js';
import { todayLocal } from '../validation.js';

const FX = 'KRW=X';
const CASH = 'CASH:USD';
const pad = n => String(n).padStart(2, '0');
const round8 = n => Math.round(n * 1e8) / 1e8;

/** 'YYYY-MM' months from `start` through `end`, inclusive. */
export function monthsBetween(start, end) {
  const out = [];
  let [y, m] = start.split('-').map(Number);
  const [ey, em] = end.split('-').map(Number);
  while (y < ey || (y === ey && m <= em)) {
    out.push(`${y}-${pad(m)}`);
    if (++m > 12) { m = 1; y++; }
  }
  return out;
}

/** The plan's day in `month` ('YYYY-MM'), clamped to the month's length. */
export function targetDate(month, day) {
  const [y, m] = month.split('-').map(Number);
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return `${month}-${pad(Math.min(day, last))}`;
}

/**
 * 'SCHD:5,QQQ>QQQM@2020-10-13:3,SGOV:2' → [{ symbol, next, from, weight }], weights summing
 * to 1. A bare symbol weighs 1; `next`/`from` are null for a slot that never switches.
 */
export function parseAllocation(s) {
  const SLOT = /^([A-Z0-9.=^-]+)(?:>([A-Z0-9.=^-]+)@(\d{4}-\d{2}-\d{2}))?(?::(\d+(?:\.\d+)?))?$/;
  const slots = String(s || '').split(',').map(p => p.trim().toUpperCase()).filter(Boolean).map(p => {
    const m = SLOT.exec(p);
    if (!m) throw new Error(`bad allocation slot: ${p}`);
    return { symbol: m[1], next: m[2] || null, from: m[3] || null, weight: m[4] == null ? 1 : Number(m[4]) };
  });
  const total = slots.reduce((t, p) => t + p.weight, 0);
  if (!slots.length || !(total > 0) || slots.some(p => !(p.weight > 0))) throw new Error(`bad allocation: ${s}`);
  return slots.map(p => ({ ...p, weight: p.weight / total }));
}

/** Every security a plan's allocation can hold. */
export const allocationSymbols = alloc => [...new Set(alloc.flatMap(a => (a.next ? [a.symbol, a.next] : [a.symbol])))];

/** The security a slot buys on `date`. */
const slotSymbol = (slot, date) => (slot.next && date >= slot.from ? slot.next : slot.symbol);

const cents = n => Math.round(n * 100) / 100;
const floorCents = n => Math.floor(n * 100 + 1e-6) / 100;

/**
 * Replay a plan through `today`. Pure: `closes` maps 'YYYY-MM-DD' → { SYMBOL: close } (with
 * KRW=X, split-adjusted like the stored prices), `dividends` maps SYMBOL → [{ date, amount }]
 * (per adjusted share, before tax), `splits` maps SYMBOL → [{ date, ratio }]. Returns the
 * events in order, each { key, date, kind: 'month' | 'dividend', fx?, income, buys:
 * [{ symbol, shares, price }], cash } where `income` and `cash` (income − spent) are USD to
 * the cent and `shares`/`price` are split-adjusted, plus the pots and shares at the end.
 */
export function replayPlan({ plan, closes, dividends = {}, splits = {}, today }) {
  const alloc = parseAllocation(plan.allocation);
  const symbols = allocationSymbols(alloc);
  const dates = [...closes.keys()].filter(d => d <= today).sort();
  const buyable = d => alloc.every(a => closes.get(d)?.[slotSymbol(a, d)] > 0);
  const fxOn = date => { let fx = null; for (const d of dates) { if (d > date) break; if (closes.get(d)[FX] > 0) fx = closes.get(d)[FX]; } return fx; };
  // Adjusted shares per real share on `date`: every split that took effect after it.
  const perShare = (sym, date) => (splits[sym] || []).reduce((f, x) => (x.date > date ? f * Number(x.ratio) : f), 1);
  const keep = 1 - Number(plan.dividend_tax_pct ?? 0) / 100;

  // Every money-in event, by the day it is invested.
  const pending = [];
  for (const month of monthsBetween(plan.start_month, today.slice(0, 7))) {
    const target = targetDate(month, plan.day_of_month);
    const date = dates.find(d => d >= target && buyable(d));
    const fx = date && fxOn(date);
    if (date && fx > 0) pending.push({ key: `M:${month}`, date, kind: 'month', fx, order: 1 });
  }
  if (plan.reinvest_dividends) {
    for (const s of symbols) for (const dv of dividends[s] || []) {
      if (dv.date < `${plan.start_month}-01`) continue;
      const date = dates.find(d => d >= dv.date && buyable(d));
      if (date) pending.push({ key: `D:${s}:${dv.date}`, date, kind: 'dividend', symbol: s, exDate: dv.date, amount: Number(dv.amount), order: 0 });
    }
  }
  // Same day: dividends first (they belong to shares already held), then the month.
  pending.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.order - b.order || (a.key < b.key ? -1 : 1)));

  const pots = alloc.map(() => 0);
  const held = Object.fromEntries(symbols.map(s => [s, 0]));
  const lots = []; // [{ date, symbol, shares }] to know what was held before an ex-date
  const heldBefore = (s, date) => lots.reduce((n, l) => (l.symbol === s && l.date < date ? n + l.shares : n), 0);
  const events = [];
  for (const ev of pending) {
    const income = ev.kind === 'month'
      ? floorCents(Number(plan.krw_amount) / ev.fx)
      : floorCents(heldBefore(ev.symbol, ev.exDate) * ev.amount * keep);
    if (!(income > 0)) continue;
    alloc.forEach((a, i) => { pots[i] += income * a.weight; });
    const buys = [];
    let spent = 0;
    alloc.forEach((a, i) => {
      const symbol = slotSymbol(a, ev.date);
      const price = Math.round(closes.get(ev.date)[symbol] * 10000) / 10000;
      const per = perShare(symbol, ev.date);
      const real = Math.floor((pots[i] + 1e-9) / (price * per));
      if (real < 1) return;
      const shares = real * per;
      const cost = cents(shares * price);
      pots[i] -= cost;
      spent += cost;
      held[symbol] += shares;
      lots.push({ date: ev.date, symbol, shares });
      buys.push({ symbol, shares, price });
    });
    events.push({ key: ev.key, date: ev.date, kind: ev.kind, fx: ev.fx, income, buys, cash: cents(income - spent) });
  }
  return { events, pots: Object.fromEntries(alloc.map((a, i) => [a.next ? `${a.symbol}>${a.next}` : a.symbol, cents(pots[i])])), held };
}

let running = false;

/** Book every active plan's new events. Returns [{ plan, key, date }] booked. */
export async function runRecurringBuys(today = todayLocal()) {
  if (running) return [];
  running = true;
  const booked = [];
  try {
    const plans = await query(`SELECT * FROM recurring_buys WHERE active = 1`);
    for (const plan of plans) {
      const symbols = allocationSymbols(parseAllocation(plan.allocation));
      const wanted = [...symbols, FX];
      const from = `${plan.start_month}-01`;
      // One placeholder per symbol: prepared statements don't expand a list.
      const list = wanted.map(() => '?').join(', ');
      const symList = symbols.map(() => '?').join(', ');
      const [rows, divRows, splitRows, fills] = await Promise.all([
        query(
          `SELECT DATE_FORMAT(p.trade_date, '%Y-%m-%d') AS d, i.symbol, p.close_px
             FROM prices p JOIN instruments i ON i.id = p.instrument_id
            WHERE i.symbol IN (${list}) AND p.trade_date >= ?`,
          [...wanted, from]
        ),
        query(
          `SELECT DATE_FORMAT(d.ex_date, '%Y-%m-%d') AS d, i.symbol, d.amount
             FROM dividends d JOIN instruments i ON i.id = d.instrument_id
            WHERE i.symbol IN (${symList}) AND d.ex_date >= ? ORDER BY d.ex_date`,
          [...symbols, from]
        ),
        query(
          `SELECT DATE_FORMAT(x.split_date, '%Y-%m-%d') AS d, i.symbol, x.ratio
             FROM splits x JOIN instruments i ON i.id = x.instrument_id
            WHERE i.symbol IN (${symList})`,
          symbols
        ),
        query(`SELECT event_key FROM recurring_buy_fills WHERE plan_id = ?`, [plan.id]),
      ]);
      const closes = new Map();
      for (const r of rows) {
        if (!closes.has(r.d)) closes.set(r.d, {});
        closes.get(r.d)[r.symbol] = Number(r.close_px);
      }
      const dividends = {};
      for (const r of divRows) (dividends[r.symbol] ||= []).push({ date: r.d, amount: Number(r.amount) });
      const splits = {};
      for (const r of splitRows) (splits[r.symbol] ||= []).push({ date: r.d, ratio: Number(r.ratio) });
      const done = new Set(fills.map(f => f.event_key));
      const { events } = replayPlan({ plan, closes, dividends, splits, today });
      for (const ev of events) {
        if (done.has(ev.key)) continue;
        await withTransaction(async q => {
          await q(`SELECT id FROM portfolios WHERE id = ? FOR UPDATE`, [plan.portfolio_id]);
          // The fill row first: its primary key stops a second run booking the same event.
          await q(`INSERT INTO recurring_buy_fills (plan_id, event_key, trade_date) VALUES (?, ?, ?)`, [plan.id, ev.key, ev.date]);
          const add = (symbol, side, shares, price) => q(
            `INSERT INTO transactions (portfolio_id, symbol, account, side, shares, price, currency, trade_date)
             VALUES (?, ?, '', ?, ?, ?, 'USD', ?)`,
            [plan.portfolio_id, symbol, side, shares, price, ev.date]
          );
          if (ev.cash > 0) await add(CASH, 'deposit', ev.cash, 1);
          if (ev.cash < 0) await add(CASH, 'withdraw', -ev.cash, 1);
          for (const b of ev.buys) await add(b.symbol, 'buy', b.shares, b.price);
          const { txns } = await rederivePortfolioHoldings(plan.portfolio_id, q);
          if (findOversell(txns)) throw new Error('ledger check failed');
        });
        booked.push({ plan: plan.id, key: ev.key, date: ev.date });
      }
      if (booked.length) console.log(`[recurring] plan ${plan.id}: booked ${booked.length} event(s), latest ${booked.at(-1).key} on ${booked.at(-1).date}`);
    }
  } catch (e) {
    console.error('[recurring] failed:', e.message);
  } finally {
    running = false;
  }
  return booked;
}
