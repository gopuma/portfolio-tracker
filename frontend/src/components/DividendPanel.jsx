import { useEffect, useState } from 'react';
import { Link } from 'react-router';
import { api } from '../api.js';
import { t, locale } from '../i18n.jsx';

// Three figures that are easy to confuse, side by side (see the backend's
// services/dividendSummary.js): dividend yield (what it pays vs. today's price), yield on
// cost (vs. what you paid) and total return since purchase (price + FX + dividends).

function fmtMoney(n, ccy, d = 0) {
  if (n == null || isNaN(n)) return '–';
  return `${Number(n).toLocaleString(undefined, { maximumFractionDigits: d })} ${ccy || ''}`.trim();
}
function fmtNum(n, d = 4) {
  if (n == null || isNaN(n)) return '–';
  return Number(n).toLocaleString(undefined, { maximumFractionDigits: d });
}
function fmtPct(n, d = 2) {
  if (n == null || isNaN(n)) return '–';
  return `${(Number(n) * 100).toFixed(d)}%`;
}
export function fmtDate(ymd) {
  const [y, m, d] = (ymd || '').split('-').map(Number);
  if (!y) return '–';
  return new Date(y, m - 1, d).toLocaleDateString(locale(), { year: 'numeric', month: 'short', day: 'numeric' });
}
const cls = n => (n == null ? '' : n > 0 ? 'up' : n < 0 ? 'down' : '');
const dim = { color: 'var(--text-dim)' };

function Card({ label, value, color, caption, title, children }) {
  return (
    <div className="panel" title={title}>
      <div className="metric-label">{label}</div>
      <div className={`metric ${color || ''}`} style={{ fontSize: 20 }}>{value}</div>
      {caption && <div style={{ fontSize: 11, ...dim, marginTop: 4, lineHeight: 1.4 }}>{caption}</div>}
      {children && <div style={{ fontSize: 11, ...dim, marginTop: 6, lineHeight: 1.6 }}>{children}</div>}
    </div>
  );
}

// Move a summary onto the page's live prices (symbol → price), as the cards above do: the
// value and the price part of total return follow the live price; cost, income and
// dividends earned don't move intraday. Each holding is in one currency, so scaling its
// base-currency value by live ÷ stored keeps the server's exchange rate.
export function withLivePrices(data, live) {
  if (!data?.totals || !live) return data;
  let dValue = 0;
  const by_symbol = data.by_symbol.map(s => {
    const px = Number(live[s.symbol]);
    if (!(px > 0) || !(s.price > 0) || !(s.shares > 0) || px === s.price) return s;
    const value = s.market_value * (px / s.price);
    const d = value - s.market_value;
    dValue += d;
    const tr = s.total_return && {
      ...s.total_return,
      profit: s.total_return.profit + d,
      price_and_fx: s.total_return.price_and_fx + d,
      return: s.total_return.invested > 0 ? (s.total_return.profit + d) / s.total_return.invested : null,
    };
    return { ...s, price: px, market_value: value, dividend_yield: s.dividends_12m / px, total_return: tr };
  });
  if (dValue === 0) return data;
  const tot = data.totals;
  const value = tot.market_value + dValue;
  const tr = tot.total_return && {
    ...tot.total_return,
    profit: tot.total_return.profit + dValue,
    price_and_fx: tot.total_return.price_and_fx + dValue,
    return: tot.total_return.invested > 0 ? (tot.total_return.profit + dValue) / tot.total_return.invested : null,
  };
  return {
    ...data,
    by_symbol,
    totals: { ...tot, market_value: value, dividend_yield: value > 0 ? tot.annual_income / value : null, total_return: tr },
  };
}

// The summary for one portfolio, fetched once and shared by the cards (in the page's top
// card section) and the per-holding table (further down). Refetched on every reload.
export function useDividendData(portfolioId, reloadKey) {
  const [data, setData] = useState(null);
  useEffect(() => {
    let cancelled = false;
    api.portfolioDividends(portfolioId)
      .then(d => { if (!cancelled) setData(d); })
      .catch(() => { if (!cancelled) setData(null); });
    return () => { cancelled = true; };
  }, [portfolioId, reloadKey]);
  return data;
}

// Nothing to say for a portfolio that has never paid or earned a dividend.
export const hasDividends = data => !!data?.totals && (data.totals.annual_income > 0 || data.totals.earned > 0);

/** The three dividend cards, laid out as one more row of the page's top cards. */
export function DividendCards({ data }) {
  if (!hasDividends(data)) return null;
  const tot = data.totals;
  const ccy = data.base_currency;
  const tr = tot.total_return;
  return (
    <div className="grid-3">
      <Card
        label={t('Dividend Yield')}
        value={fmtPct(tot.dividend_yield)}
        caption={t('Last 12 months’ dividends ÷ today’s price. Before tax.')}
        title={t('What your holdings pay now, relative to what they are worth now. Rises when the price falls.')}
      >
        <div>{t('Yearly income')} <span style={{ color: 'var(--text)', fontWeight: 600 }}>{fmtMoney(tot.annual_income, ccy)}</span></div>
        <div>{t('After tax')} {fmtMoney(tot.annual_income_after_tax, ccy)} · {t('about {v} a month', { v: fmtMoney(tot.annual_income_after_tax / 12, ccy) })}</div>
      </Card>
      <Card
        label={t('Yield on Cost')}
        value={fmtPct(tot.yield_on_cost)}
        caption={t('Last 12 months’ dividends ÷ what you paid. Before tax.')}
        title={t('What your holdings pay relative to your average cost. Price moves after you buy do not change it; only the payout does.')}
      >
        <div>{t('Cost basis')} {fmtMoney(tot.cost_basis, ccy)}</div>
        <div>{t('Market value')} {fmtMoney(tot.market_value, ccy)}</div>
      </Card>
      <Card
        label={t('Total Return since purchase')}
        value={tr ? fmtMoney(tr.profit, ccy) : '–'}
        color={cls(tr?.profit)}
        caption={t('Price change + exchange rate + dividends after tax, since {date}.', { date: fmtDate(data.since) })}
        title={t('Each purchase counts from its own date at the price you paid. Dividends count only for shares you held before each ex-dividend date. The % is profit ÷ money put in.')}
      >
        {tr && (
          <>
            <div><span className={cls(tr.return)} style={{ fontSize: 13, fontWeight: 600 }}>{fmtPct(tr.return)}</span> {t('on money invested')}</div>
            <div>{t('Prices & FX')} {fmtMoney(tr.price_and_fx, ccy)} · {t('Dividends')} {fmtMoney(tr.dividends, ccy)}</div>
          </>
        )}
      </Card>
    </div>
  );
}

/** Per-holding dividends: yields, income, dividends earned and total return. */
// A holding that has paid nothing in the last 12 months and earned you nothing.
const paysNothing = s => !(s.payments_12m > 0) && !(s.earned > 0);

/**
 * The dividends of each holding, as the Dividends tab of the portfolio page's holdings
 * panel. Holdings that pay nothing go last, faded.
 */
export function DividendTable({ data }) {
  if (!hasDividends(data)) return null;
  const ccy = data.base_currency;
  const rows = [...data.by_symbol.filter(s => !paysNothing(s)), ...data.by_symbol.filter(paysNothing)];

  return (
    <>
      <div style={{ overflowX: 'auto' }}>
        <table>
          <thead>
            <tr>
              <th>{t('Symbol')}</th>
              <th className="num" title={t('Number of dividends with an ex-date in the last 12 months')}>{t('Payments (12m)')}</th>
              <th className="num" title={t('Dividends per share with an ex-date in the last 12 months, before tax')}>{t('Per share (12m)')}</th>
              <th className="num">{t('Last ex-date')}</th>
              <th className="num">{t('Dividend Yield')}</th>
              <th className="num">{t('Yield on Cost')}</th>
              <th className="num">{t('Yearly income ({ccy})', { ccy })}</th>
              <th className="num" title={t('Dividends for the shares you held before each ex-date, after tax')}>{t('Earned so far ({ccy})', { ccy })}</th>
              <th className="num">{t('Total return ({ccy})', { ccy })}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map(s => (
              <tr key={s.symbol} className={paysNothing(s) ? 'row-faded' : undefined}>
                <td>
                  <Link to={`/instruments/${encodeURIComponent(s.symbol)}`}>{s.symbol}</Link>
                  <div style={{ fontSize: 11, ...dim }}>{s.shares > 0 ? s.name : t('Sold')}</div>
                </td>
                <td className="num">{s.payments_12m || <span style={dim}>0</span>}</td>
                <td className="num">{s.dividends_12m > 0 ? <>{fmtNum(s.dividends_12m)} <span style={{ fontSize: 11, ...dim }}>{s.currency}</span></> : <span style={dim}>–</span>}</td>
                <td className="num" style={{ whiteSpace: 'nowrap' }}>
                  {s.last_ex_date ? <>{fmtDate(s.last_ex_date)}<div style={{ fontSize: 11, ...dim }}>{fmtNum(s.last_amount)} {s.currency}</div></> : <span style={dim}>–</span>}
                </td>
                <td className="num">{fmtPct(s.dividend_yield)}</td>
                <td className="num">{fmtPct(s.yield_on_cost)}</td>
                <td className="num">{fmtMoney(s.annual_income, ccy)}</td>
                <td className="num">{fmtMoney(s.earned, ccy)}</td>
                <td className={`num ${cls(s.total_return?.profit)}`}>
                  {s.total_return ? <>{fmtMoney(s.total_return.profit, ccy)}<div style={{ fontSize: 11 }}>{fmtPct(s.total_return.return, 1)}</div></> : '–'}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p style={{ fontSize: 12, ...dim, marginTop: 12, marginBottom: 0, lineHeight: 1.6 }}>
        {t('Yields and yearly income use the last 12 months of payouts, so they change when a fund changes its payout. A dividend is earned on its ex-dividend date for the shares you held the day before; the cash arrives a few days later. Withholding: 15% on US dividends, 15.4% on Korean ones, none in IRP, ISA and pension accounts.')}
      </p>
    </>
  );
}
