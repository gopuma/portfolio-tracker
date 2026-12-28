import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ComposedChart, LineChart, AreaChart, Line, Area, Brush, XAxis, YAxis, Tooltip, ResponsiveContainer, CartesianGrid, ReferenceLine, ReferenceArea,
} from 'recharts';
import { api } from '../api.js';
import { t, isKo } from '../i18n.jsx';
import { REAL_RATE, KR_TAX, windowsMonths, summarize, growthStats, ymAdd, regimes, sampleDays } from '../strategyLab.js';
import { buildPortfolioMarket, runPortfolio, portfolioIndex, yearlyReturns, weightsOn, DIV_TAX } from '../portfolioLab.js';
import {
  LabControls, LabTitle, PERIODS, MIN_MONTHS, FEES, USDKRW_FALLBACK, planCosts, costDeps, FLOOR,
  fmtX, fmtPct, fmtMoney, ym, amounts, totalPaid, fmtLength, clampYm, resolveRange, planText, useLater, Seg, AmountInput, Legend, byValue,
} from './labShared.jsx';
import ResizableHeight from './ResizableHeight.jsx';
import { MoodStrip, feltOf } from './PlanMood.jsx'; // "How it felt along the way" under the plan chart

/**
 * Strategy Lab, Portfolio tab: build portfolios from any tickers at chosen weights (the rest
 * in cash) and replay a saving plan in them over their whole shared history, with the same
 * inputs as the Leverage tab. The engine is in portfolioLab.js; each ticker's adjusted-close
 * history comes from /api/strategy-lab/tickers (loaded from Yahoo the first time). The
 * portfolios and settings are kept in this browser.
 */

export const PORTFOLIO_KEY = 'strategyLabPortfolio';
const MAX_HOLDINGS = 12;
// The same shape the server accepts (services/labTickers.js), so a typo never reaches it.
const TICKER = /^[A-Z0-9][A-Z0-9.^=-]{0,19}$|^\^[A-Z0-9.=-]{1,19}$/;
const COLORS = ['#4a9eff', '#34d399', '#fbbf24', '#f87171', '#a78bfa', '#22d3ee', '#fb923c', '#f472b6', '#60a5fa', '#4ade80', '#facc15', '#c084fc'];
const colorOf = (holdings, sym) => COLORS[Math.max(0, holdings.findIndex(h => h.symbol === sym)) % COLORS.length];
const PLAN_COLOR = 'var(--lab-mix)';

const FIRST = { id: 'p1', name: 'Educational', holdings: [{ symbol: 'SCHD', weight: 50 }, { symbol: 'QQQM', weight: 30 }, { symbol: 'SGOV', weight: 20 }] };
const DEFAULTS = { portfolios: [FIRST], selected: 'p1', period: 'Q', initial: 0, amount: 1000, ccy: 'USD', start: '2000-01', end: 'today', tax: true, fee: 0.25, idxScale: 'log', divs: true };
const YM = /^\d{4}-(0[1-9]|1[0-2])$/;

/** Saved settings, each part checked and replaced by its default when it isn't valid. */
function cleanSettings(raw) {
  const v = raw && typeof raw === 'object' ? raw : {};
  const num = (x, d) => (typeof x === 'number' && isFinite(x) && x >= 0 ? x : d);
  const ymOk = x => typeof x === 'string' && YM.test(x) && x >= '1900-01';
  const portfolios = (Array.isArray(v.portfolios) ? v.portfolios : [])
    .filter(p => p && typeof p.id === 'string' && p.id)
    .slice(0, 30)
    .map(p => ({
      id: p.id,
      name: typeof p.name === 'string' ? p.name.slice(0, 40) : '',
      holdings: (Array.isArray(p.holdings) ? p.holdings : []).slice(0, MAX_HOLDINGS).map(h => ({
        symbol: typeof h?.symbol === 'string' ? h.symbol.toUpperCase().slice(0, 20) : '',
        weight: Math.min(100, Math.max(0, Math.round(num(h?.weight, 0)))),
      })),
    }));
  const list = portfolios.length ? portfolios : DEFAULTS.portfolios;
  return {
    portfolios: list,
    selected: list.some(p => p.id === v.selected) ? v.selected : list[0].id,
    period: PERIODS.some(([k]) => k === v.period) ? v.period : DEFAULTS.period,
    initial: num(v.initial, DEFAULTS.initial),
    amount: num(v.amount, DEFAULTS.amount),
    ccy: v.ccy === 'KRW' || v.ccy === 'USD' ? v.ccy : DEFAULTS.ccy,
    start: ymOk(v.start) ? v.start : DEFAULTS.start,
    end: v.end === 'today' || ymOk(v.end) ? v.end : DEFAULTS.end,
    tax: typeof v.tax === 'boolean' ? v.tax : DEFAULTS.tax,
    fee: FEES.includes(v.fee) ? v.fee : DEFAULTS.fee,
    idxScale: v.idxScale === 'nominal' || v.idxScale === 'log' ? v.idxScale : DEFAULTS.idxScale,
    divs: typeof v.divs === 'boolean' ? v.divs : DEFAULTS.divs,
  };
}
function readSettings() {
  try { return cleanSettings(JSON.parse(localStorage.getItem(PORTFOLIO_KEY) || '{}')); } catch { return cleanSettings({}); }
}
const saveSettings = s => { try { localStorage.setItem(PORTFOLIO_KEY, JSON.stringify(s)); } catch { /* per-viewer convenience */ } };
const newId = () => `p${Date.now().toString(36)}${Math.floor(Math.random() * 1e4)}`;

/**
 * A portfolio's holdings, checked: the tickers to simulate (a weight above 0) with their
 * weights as fractions, the cash share, and what stops a simulation (a bad or repeated
 * ticker, weights over 100%, nothing invested).
 */
function checkHoldings(holdings) {
  const filled = holdings.filter(h => h.symbol);
  const seen = new Map();
  for (const h of filled) seen.set(h.symbol, (seen.get(h.symbol) || 0) + 1);
  const total = holdings.reduce((x, h) => x + (h.symbol ? h.weight : 0), 0);
  const active = filled.filter(h => h.weight > 0 && TICKER.test(h.symbol));
  return {
    total, cash: Math.max(0, 100 - total),
    active, w: Object.fromEntries(active.map(h => [h.symbol, h.weight / 100])),
    bad: filled.filter(h => !TICKER.test(h.symbol)).map(h => h.symbol),
    repeated: [...seen].filter(([, n]) => n > 1).map(([sym]) => sym),
    loadable: [...new Set(filled.filter(h => TICKER.test(h.symbol)).map(h => h.symbol))],
  };
}

export default function PortfolioLab({ tabs }) {
  const [s, setS] = useState(readSettings);
  const set = patch => setS(prev => { const next = cleanSettings({ ...prev, ...patch }); saveSettings(next); return next; });
  const pf = s.portfolios.find(p => p.id === s.selected) || s.portfolios[0];
  const setPf = patch => set({ portfolios: s.portfolios.map(p => (p.id === pf.id ? { ...p, ...patch } : p)) });
  const chk = checkHoldings(pf.holdings);

  // Each ticker's history, loaded once per page visit and kept for every portfolio.
  const [data, setData] = useState({ series: {}, divs: {}, splits: {}, failed: {}, rate: null, cpi: null, usdkrw: null });
  const [loadErr, setLoadErr] = useState(null);
  const asked = useRef(new Set());
  const missing = chk.loadable.filter(x => !asked.current.has(x));
  const missingKey = missing.join(',');
  useEffect(() => {
    if (!missing.length) return;
    for (const x of missing) asked.current.add(x);
    api.strategyLabTickers(missing)
      .then(r => setData(d => ({
        series: { ...d.series, ...r.series }, divs: { ...d.divs, ...(r.divs || {}) }, splits: { ...d.splits, ...(r.splits || {}) }, failed: { ...d.failed, ...r.failed },
        rate: r.rate?.length ? r.rate : d.rate, cpi: r.cpi?.length ? r.cpi : d.cpi, usdkrw: r.usdkrw ?? d.usdkrw,
      })))
      .catch(e => { for (const x of missing) asked.current.delete(x); setLoadErr(e.message); });
  }, [missingKey]); // eslint-disable-line react-hooks/exhaustive-deps
  const loading = chk.loadable.some(x => !data.series[x] && !data.failed[x]);

  const syms = chk.active.map(h => h.symbol);
  const symKey = syms.join(',');
  const failed = syms.filter(x => data.failed[x]);
  const ready = syms.length > 0 && !loading && !failed.length && data.rate && syms.every(x => data.series[x]);
  const market = useMemo(
    () => (ready ? buildPortfolioMarket(data.series, syms, data.rate, data.cpi, data.divs, { priceOnly: !s.divs, splits: data.splits }) : null),
    [ready, symKey, data.series, data.divs, data.splits, data.rate, data.cpi, s.divs], // eslint-disable-line react-hooks/exhaustive-deps
  );
  const tooShort = market && (market.n < 2 || new Set(market.d.map(ym)).size < MIN_MONTHS);
  const range = useMemo(() => (market && !tooShort ? resolveRange(market, s) : null), [market, tooShort, s.start, s.end]); // eslint-disable-line react-hooks/exhaustive-deps
  const wins = useMemo(() => (range ? windowsMonths(market, range.months) : []), [market, range?.months]); // eslint-disable-line react-hooks/exhaustive-deps
  const starts = useMemo(() => (market ? wins.map(([a]) => ym(market.d[a])) : []), [market, wins]);
  const win = range ? wins[Math.max(0, starts.indexOf(range.start))] : null;
  const { initial, amount } = amounts(s);
  // Share prices in the plan's currency, so dividends buy whole shares only: Korean tickers
  // trade in won, the rest in dollars, converted at today's rate.
  const fx = data.usdkrw || USDKRW_FALLBACK;
  const pxScale = Object.fromEntries(Object.keys(chk.w).map(x => {
    const krw = /\.(KS|KQ)$/.test(x);
    return [x, s.ccy === 'KRW' ? (krw ? 1 : fx) : (krw ? 1 / fx : 1)];
  }));
  const plan = { w: chk.w, period: s.period, initial, amount, ...planCosts(s, data.usdkrw), pxScale, pxKey: `${s.ccy}:${fx}` };
  const moveStart = to => {
    const st = clampYm(to, range.first, range.maxStart), e = ymAdd(st, range.months - 1);
    set({ start: st, end: e >= range.last ? 'today' : e });
  };

  // Why there are no results yet, if there aren't.
  let blocker = null;
  if (chk.bad.length) blocker = t('Not a ticker: {list}. Use the symbol as Yahoo Finance writes it (QQQ, 005930.KS, BRK-B).', { list: chk.bad.join(', ') });
  else if (chk.repeated.length) blocker = t('{list} is listed more than once: keep one row per ticker.', { list: chk.repeated.join(', ') });
  else if (chk.total > 100) blocker = t('The weights add up to {total}%. Bring them to 100% or less; anything under 100% stays in cash.', { total: chk.total });
  else if (!syms.length) blocker = t('Add a ticker with a weight above 0% to simulate this portfolio.');
  else if (failed.length) blocker = t('Couldn\'t load {list}: {why}. Check the symbol or remove it.', { list: failed.join(', '), why: data.failed[failed[0]] });
  else if (loadErr && !ready) blocker = t('Failed to load: {err}', { err: loadErr });
  else if (tooShort) blocker = t('These tickers have less than {n} months of history.', { n: MIN_MONTHS });
  else if (!(initial > 0) && !(amount > 0)) blocker = t('Enter an initial or a monthly investment to see the plan.');

  return (
    <>
      <div className="panel lab-sticky">
        <LabTitle tabs={tabs} />
        <LabControls s={s} set={set} range={range} waiting={loading ? t('Loading history…') : '–'}
          lead={[[t('Portfolios'), (
            <div className="lab-seg" role="group" aria-label={t('Portfolios')}>
              {s.portfolios.map(p => (
                <button key={p.id} type="button" className={`btn ${p.id === pf.id ? '' : 'ghost'}`} aria-pressed={p.id === pf.id} onClick={() => set({ selected: p.id })}>{p.name || t('Untitled')}</button>
              ))}
              <button type="button" className="btn ghost lc-add" onClick={() => {
                const id = newId();
                set({ portfolios: [...s.portfolios, { id, name: t('Portfolio {n}', { n: s.portfolios.length + 1 }), holdings: [{ symbol: '', weight: 100 }] }], selected: id });
              }}>{t('+ New portfolio')}</button>
            </div>
          ), 4]]}
          rules={[[t('Dividends'), (
            <Seg label={t('Dividends')} value={s.divs ? 'in' : 'out'} onChange={v => set({ divs: v === 'in' })}
              options={[['in', t('Included'), t('Each ticker\'s total return: dividends paid, then reinvested in whole shares by weight')],
                ['out', t('Excluded'), t('Price moves only, as if no dividends were ever paid')]]} />
          )]]} />
        {range && totalPaid(s, range.months) > 0 && (
          <div className="lab-total">
            {t('{plan} from {from} to {to} ({length}): {paid} invested in total.', { plan: planText(s), from: range.start, to: range.today ? t('today') : range.end, length: fmtLength(range.months), paid: fmtMoney(totalPaid(s, range.months), s.ccy) })}
            {initial > 0 && amount > 0 ? ` ${t('Monthly investments start the month after the initial one.')}` : ''}
            {' '}{s.tax ? t('Tax: 22% of each year\'s gains from selling above ₩2.5M, paid the next May.') : t('Tax: off.')}
            {s.tax && s.ccy === 'USD' ? ` ${t('(₩2.5M is {usd} at ₩{fx} per dollar.)', { usd: fmtMoney(KR_TAX.allowanceKrw / (data.usdkrw || USDKRW_FALLBACK), 'USD'), fx: Math.round(data.usdkrw || USDKRW_FALLBACK).toLocaleString('en-US') })}` : ''}
            {' '}{t('Trading fee: {fee}% per buy and sell.', { fee: s.fee })}
            {' '}{s.divs ? t('Dividends: reinvested.') : t('Dividends: left out (price moves only).')}
          </div>
        )}
      </div>

      <HoldingsPanel key={pf.id} pf={pf} setPf={setPf} chk={chk} data={data} market={market}
        canDelete={s.portfolios.length > 1}
        onDelete={() => { const rest = s.portfolios.filter(p => p.id !== pf.id); set({ portfolios: rest, selected: rest[0].id }); }} />

      {blocker || !win ? (
        <div className="panel"><div className={blocker && !loading ? 'error' : 'loading'}>{blocker || (loading ? t('Loading history…') : t('Loading history…'))}</div></div>
      ) : (
        <>
          <GrowthPanel market={market} win={win} range={range} s={s} set={set} plan={plan} holdings={pf.holdings} name={pf.name} />
          <PlanPanel market={market} win={win} range={range} moveStart={moveStart} s={s} plan={plan} holdings={pf.holdings} name={pf.name} />
          <StartsPanel market={market} wins={wins} range={range} moveStart={moveStart} s={s} plan={plan} holdings={pf.holdings} name={pf.name} />
          <YearsPanel market={market} win={win} s={s} plan={plan} holdings={pf.holdings} />
        </>
      )}
      <AboutPanel />
    </>
  );
}

// ---- the portfolio's tickers and weights ---------------------------------------------------
function HoldingsPanel({ pf, setPf, chk, data, market, canDelete, onDelete }) {
  const [sure, setSure] = useState(false);
  const rows = pf.holdings;
  const put = (i, patch) => setPf({ holdings: rows.map((h, k) => (k === i ? { ...h, ...patch } : h)) });
  const equal = () => {
    const n = rows.length, each = Math.floor(100 / n);
    setPf({ holdings: rows.map((h, k) => ({ ...h, weight: each + (k < 100 - each * n ? 1 : 0) })) });
  };
  return (
    <div className="panel">
      <div className="lab-head">
        <h2 style={{ margin: 0 }}>{t('Portfolio')}</h2>
        <input className="pf-name" value={pf.name} maxLength={40} placeholder={t('Name')} aria-label={t('Portfolio name')}
          onChange={e => setPf({ name: e.target.value })} />
        {canDelete && (sure
          ? <span className="lab-seg"><button className="btn ghost" style={{ color: 'var(--red)', borderColor: 'var(--red)' }} onClick={onDelete}>{t('Delete {name}', { name: pf.name || t('Untitled') })}</button><button className="btn ghost" onClick={() => setSure(false)}>{t('Cancel')}</button></span>
          : <button className="btn ghost" onClick={() => setSure(true)}>{t('Delete portfolio')}</button>)}
      </div>
      <table className="pf-holdings">
        <thead><tr><th>{t('Ticker')}</th><th>{t('Weight')}</th><th>{t('History')}</th><th /></tr></thead>
        <tbody>
          {rows.map((h, i) => {
            const sym = h.symbol;
            const status = !sym ? null
              : !TICKER.test(sym) ? <span className="down">{t('Not a ticker')}</span>
                : data.failed[sym] ? <span className="down">{data.failed[sym]}</span>
                  : data.series[sym] ? <span>{t('since {date}', { date: data.series[sym][0][0] })}{market && market.start[sym] > 0 && chk.active.length > 1 ? <strong className="pf-youngest"> · {t('before then, its weight is held in the older tickers')}</strong> : null}</span>
                    : <span className="lab-busy">{t('Loading…')}</span>;
            return (
              <tr key={`${i}-${sym}`}>
                <td><i className="lab-dot" style={{ background: COLORS[i % COLORS.length] }} />
                  <TickerInput value={sym} onCommit={v => put(i, { symbol: v })} /></td>
                <td><span className="pf-weight"><AmountInput value={h.weight} onChange={v => put(i, { weight: Math.min(100, v) })} label={t('Weight')} />%</span></td>
                <td className="pf-status">{status}</td>
                <td><button className="btn ghost" title={t('Remove')} aria-label={t('Remove {ticker}', { ticker: sym || t('row') })}
                  onClick={() => setPf({ holdings: rows.filter((_, k) => k !== i) })}>×</button></td>
              </tr>
            );
          })}
          <tr className="pf-cash">
            <td><i className="lab-dot" style={{ background: 'var(--lab-cash)' }} />{t('Cash (US T-bills)')}</td>
            <td className={chk.total > 100 ? 'down' : ''}>{chk.total > 100 ? t('{total}% in total', { total: chk.total }) : `${chk.cash}%`}</td>
            <td className="pf-status">{t('the rest, at the 3-month T-bill rate')}</td><td />
          </tr>
        </tbody>
      </table>
      <div className="lab-seg">
        <button className="btn ghost" disabled={rows.length >= MAX_HOLDINGS} onClick={() => setPf({ holdings: [...rows, { symbol: '', weight: Math.max(0, 100 - chk.total) }] })}>{t('+ Add ticker')}</button>
        <button className="btn ghost" disabled={!rows.length} onClick={equal}>{t('Equal weights')}</button>
      </div>
      <p className="lab-note">{t('Any ticker on Yahoo Finance: US funds and stocks (QQQ, SCHD, AAPL), Korean ones with .KS or .KQ (005930.KS). Its history is loaded the first time, with dividends reinvested. The simulation reaches back to the oldest ticker: until a younger one starts trading, its weight is shared among the tickers that already exist (SCHD 50 / QQQM 30 / SGOV 20 is all SCHD before 2020), and the day it starts the portfolio moves to the full weights.')}</p>
    </div>
  );
}

/** A ticker box that applies on Enter or leaving it, in capitals. */
function TickerInput({ value, onCommit }) {
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft(value), [value]);
  const finish = () => { const v = draft.trim().toUpperCase(); if (v !== value) onCommit(v); else setDraft(value); };
  return (
    <input className="pf-ticker" value={draft} placeholder={t('e.g. QQQ')} aria-label={t('Ticker')} maxLength={20} spellCheck={false}
      onChange={e => setDraft(e.target.value.toUpperCase())} onBlur={finish}
      onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.blur(); }} />
  );
}

const median = xs => { const v = xs.filter(Number.isFinite).sort((p, q) => p - q); if (!v.length) return 0; const k = (v.length - 1) / 2; return (v[Math.floor(k)] + v[Math.ceil(k)]) / 2; };

// ---- growth of 1, and the date range over the whole history ------------------------------
function GrowthPanel({ market, win, range, s, set, plan, holdings, name }) {
  const m = market;
  const [a, b] = win;
  const log = s.idxScale !== 'nominal';
  const syms = Object.keys(plan.w);
  const wKey = syms.map(x => `${x}:${plan.w[x]}`).join(',');
  const periodName = t(PERIODS.find(p => p[0] === s.period)[1]).toLowerCase();
  const full = useMemo(() => portfolioIndex(m, plan.w, s.period, 0, m.n - 1), [m, wKey, s.period]); // eslint-disable-line react-hooks/exhaustive-deps
  const bears = useMemo(() => regimes(full).filter(g => g.kind === 'bear' && g.b >= a && g.a <= b), [full, a, b]);
  // Each ticker on its own, from the range's start or, for a younger one, from the day it
  // started at the portfolio's value then: what moving everything into it would have done.
  const data = useMemo(() => sampleDays(a, b, 1200, syms.map(x => m.start[x])).map(i => {
    const row = { d: m.d[i], plan: Math.max(full[i] / full[a], FLOOR) };
    for (const x of syms) {
      const a0 = Math.max(a, m.start[x]);
      row[x] = i >= a0 ? Math.max((full[a0] / full[a]) * (m.nav[x][i] / m.nav[x][a0]), FLOOR) : null;
    }
    return row;
  }), [m, a, b, full, wKey]); // eslint-disable-line react-hooks/exhaustive-deps
  const stats = growthStats(m.d.slice(a, b + 1), Array.from(full.slice(a, b + 1)), m.d[a], m.d[b]);
  const label = k => (k === 'plan' ? t('{name} (rebalanced {period})', { name: name || t('Your portfolio'), period: periodName }) : t('All in {fund}', { fund: k }));
  const legendName = x => (m.start[x] > a ? `${x} (${t('from {date}', { date: m.first[x] })})` : x);
  return (
    <div className="panel">
      <h2 style={{ marginTop: 0 }}>{t('How the portfolio grew')}</h2>
      <p className="lab-note">
        {s.divs ? t('1 invested once at the weights, rebalanced {period}, with dividends reinvested, before tax and trading fees; and each ticker on its own.', { period: periodName }) : t('1 invested once at the weights, rebalanced {period}, on price moves alone (dividends left out), before tax and trading fees; and each ticker on its own.', { period: periodName })}{' '}{t('A ticker that started later begins at the portfolio’s value on its first day. Red bands are the portfolio’s bear markets (a fall of 20% or more).')}
        {stats && ` ${t('Over your date range the portfolio grew {cagr} a year; its worst drop was {dd}.', { cagr: fmtPct(stats.cagr, 1), dd: fmtPct(stats.maxDD) })}`}
      </p>
      <div className="lab-scale-row">
        <span>{t('Scale')}</span>
        <Seg value={log ? 'log' : 'nominal'} onChange={v => set({ idxScale: v })}
          options={[['log', t('Log scale'), t('Equal percentage moves look the same size, so early years stay readable')],
            ['nominal', t('Nominal scale'), t('Values as they are, evenly spaced: recent years dominate')]]} />
      </div>
      <h3 className="lab-sub">{log ? t('Growth of 1 from {from} to {to} (log scale)', { from: ym(m.d[a]), to: ym(m.d[b]) }) : t('Growth of 1 from {from} to {to} (nominal scale)', { from: ym(m.d[a]), to: ym(m.d[b]) })}</h3>
      <Legend items={[...syms.map(x => [colorOf(holdings, x), legendName(x)]), [PLAN_COLOR, label('plan')]]} />
      <div style={{ width: '100%', height: 340 }}>
        <ResponsiveContainer>
          <LineChart data={data} margin={{ top: 6, right: 12, bottom: 0, left: 0 }}>
            <CartesianGrid stroke="var(--border)" strokeDasharray="3 3" />
            {bears.map(g => <ReferenceArea key={g.a} x1={m.d[Math.max(g.a, a)]} x2={m.d[Math.min(g.b, b)]} fill="var(--red)" fillOpacity={0.1} stroke="none" ifOverflow="hidden" />)}
            <XAxis dataKey="d" stroke="var(--text-dim)" fontSize={11} minTickGap={48} tickFormatter={d => (b - a > 2000 ? d.slice(0, 4) : d.slice(0, 7))} />
            <YAxis key={log ? 'log' : 'nominal'} scale={log ? 'log' : 'linear'} domain={log ? ['auto', 'auto'] : [0, 'auto']} allowDataOverflow stroke="var(--text-dim)" fontSize={11} width={56} tickFormatter={fmtX} />
            <ReferenceLine y={1} stroke="var(--text-dim)" strokeDasharray="2 4" />
            <Tooltip contentStyle={{ background: 'var(--panel)', border: '1px solid var(--border)' }} itemSorter={byValue}
              formatter={(v, k) => [`${fmtX(v)} (${fmtPct(v - 1)})`, label(k)]} />
            {syms.map(x => <Line key={x} dataKey={x} stroke={colorOf(holdings, x)} dot={false} strokeWidth={1.4} strokeOpacity={0.85} isAnimationActive={false} />)}
            <Line dataKey="plan" stroke={PLAN_COLOR} dot={false} strokeWidth={2.6} isAnimationActive={false} />
          </LineChart>
        </ResponsiveContainer>
      </div>
      <PortfolioRangeBar market={m} full={full} range={range} log={log} name={name}
        onRange={(start, end) => set({ start, end: end >= range.last ? 'today' : end })} />
    </div>
  );
}

/**
 * The portfolio's whole history as a small chart with the date range as a window over it,
 * like the Leverage tab's: drag a handle or the window; the range follows when the drag ends
 * (snapped to months, at least MIN_MONTHS long).
 */
function PortfolioRangeBar({ market, full, range, log, name, onRange }) {
  const m = market;
  const months = useMemo(() => {
    const out = [];
    for (let i = 0; i < m.n; i++) if (m.monthStart[i]) out.push({ m: ym(m.d[i]), v: full[i] });
    return out;
  }, [m, full]);
  const si = Math.max(0, months.findIndex(x => x.m === range.start));
  const found = months.findIndex(x => x.m === range.end);
  const ei = Math.max(si, found < 0 ? months.length - 1 : found);
  const last = months.length - 1;
  const wide = ei - si >= 0.08 * last, atEnd = ei >= last - 0.06 * last;
  const dateLayout = wide ? ' flip-end' : atEnd ? ' flip-end shift-start' : '';
  const commit = ({ startIndex, endIndex }) => {
    let lo = startIndex, hi = endIndex;
    if (hi - lo < MIN_MONTHS - 1) { if (lo + MIN_MONTHS - 1 <= last) hi = lo + MIN_MONTHS - 1; else lo = hi - (MIN_MONTHS - 1); }
    if (lo !== si || hi !== ei) onRange(months[Math.max(0, lo)].m, months[hi].m);
  };
  const who = name || t('Your portfolio');
  return (
    <div className={`lab-rangebar${dateLayout}`}>
      <ResizableHeight id="portfolio-range" base={74}>{h => (<>
        <span className="lab-rangebar-label">{log
          ? t('{name}, whole history · monthly, log scale', { name: who })
          : t('{name}, whole history · monthly, nominal scale', { name: who })}</span>
        <ResponsiveContainer>
          <LineChart data={months} margin={{ top: 0, right: 12, bottom: 0, left: 56 }}>
            <XAxis dataKey="m" hide />
            <Brush key={`${si}-${ei}-${months.length}-${log ? 'log' : 'nominal'}`} dataKey="m" height={h - 4} startIndex={si} endIndex={ei}
              travellerWidth={10} stroke="var(--accent)" fill="var(--panel-2)" tickFormatter={x => x} alwaysShowText
              leaveTimeOut={600000} onDragEnd={commit}>
              <AreaChart data={months}>
                <YAxis hide scale={log ? 'log' : 'linear'} domain={log ? ['auto', 'auto'] : [0, 'auto']} />
                <Area dataKey="v" stroke="var(--lab-mix)" fill="var(--lab-mix)" fillOpacity={0.25} isAnimationActive={false} />
              </AreaChart>
            </Brush>
          </LineChart>
        </ResponsiveContainer>
      </>)}</ResizableHeight>
      <p className="lab-note">{t('The small chart is the portfolio’s growth over its whole history ({first} to {last}), one point a month. Drag the handles, or the window between them, to change the date range.', { first: months[0]?.m, last: months.at(-1)?.m })}</p>
    </div>
  );
}

// ---- one start date: the plan over time ----------------------------------------------------
function PlanPanel({ market, win, range, moveStart, s, plan, holdings, name }) {
  const m = market;
  const [a, b] = win;
  const money = v => fmtMoney(v, s.ccy);
  const syms = Object.keys(plan.w);
  const wKey = syms.map(x => `${x}:${plan.w[x]}`).join(',');
  const runs = useMemo(() => {
    const opts = { initial: plan.initial, amount: plan.amount, fee: plan.fee, tax: plan.tax, pxScale: plan.pxScale };
    return {
      plan: runPortfolio(m, a, b, { ...plan, real: REAL_RATE, path: true }),
      // Only the tickers that already traded on the first day can be held alone over the range.
      alone: syms.filter(x => m.start[x] <= a).map(x => ({ sym: x, r: runPortfolio(m, a, b, { w: { [x]: 1 }, period: 'none', ...opts }) })),
    };
  }, [m, a, b, wKey, plan.period, plan.initial, plan.amount, ...costDeps(plan), plan.pxKey]); // eslint-disable-line react-hooks/exhaustive-deps
  const data = useMemo(() => runs.plan.points.map(p => {
    const row = { d: m.d[p.i], cash: p.cash, pending: p.pending, paid: p.paid, base: p.base };
    runs.plan.syms.forEach((x, j) => { row[x] = p.parts[j]; });
    return row;
  }), [runs, m]);
  // Daily paths for "How it felt along the way": the plan and each ticker held alone.
  const felt = useMemo(() => {
    const same = { initial: plan.initial, amount: plan.amount, fee: plan.fee, tax: plan.tax, real: REAL_RATE, path: 'daily', pxScale: plan.pxScale };
    const daily = { plan: runPortfolio(m, a, b, { ...plan, ...same }) };
    for (const x of syms) if (m.start[x] <= a) daily[x] = runPortfolio(m, a, b, { w: { [x]: 1 }, period: 'none', ...same });
    return feltOf(m, daily);
  }, [m, a, b, wKey, plan.period, plan.initial, plan.amount, ...costDeps(plan), plan.pxKey]); // eslint-disable-line react-hooks/exhaustive-deps
  const costly = !!plan.tax || plan.fee > 0;
  const later = syms.filter(x => m.start[x] > a);
  // Bear markets (a 20%+ fall) of the portfolio itself, over the whole history.
  const bears = useMemo(() => regimes(portfolioIndex(m, plan.w, s.period, 0, m.n - 1)).filter(g => g.kind === 'bear' && g.b >= a && g.a <= b),
    [m, a, b, wKey, s.period]); // eslint-disable-line react-hooks/exhaustive-deps
  const snap = i => { const p = runs.plan.points.find(q => q.i >= i) || runs.plan.points.at(-1); return m.d[p.i]; };
  // Presets move the start and keep the length of the range.
  const latest = ymAdd(range.last, -(range.months - 1));
  const presets = [['2000-01', 'Before the dot-com crash'], ['2007-10', 'Before 2008'], ['2010-01', '2010'], [latest, 'Latest possible']]
    .filter(([d]) => d >= range.first && d <= latest);
  const periodName = t(PERIODS.find(p => p[0] === s.period)[1]).toLowerCase();
  const cashPct = Math.round((1 - syms.reduce((x, k) => x + plan.w[k], 0)) * 100);
  const hasCash = cashPct > 0 || runs.plan.points.some(p => p.cash > 0.005);
  const mix = syms.map(x => `${x} ${Math.round(plan.w[x] * 100)}%`).concat(cashPct > 0 ? [t('cash {pct}%', { pct: cashPct })] : []).join(' · ');
  const top = syms.length > 1 || cashPct > 0 ? syms.filter(x => m.start[x] <= a).sort((x, y) => plan.w[y] - plan.w[x])[0] ?? null : null;
  const rows = [
    { key: 'plan', name: t('{name}: {mix}, rebalanced {period}', { name: name || t('Your portfolio'), mix, period: periodName }), color: PLAN_COLOR, r: runs.plan, bold: true },
    ...(syms.length > 1 || cashPct > 0 ? runs.alone.map(x => ({ key: x.sym, name: t('All in {fund}', { fund: x.sym }), color: colorOf(holdings, x.sym), r: x.r })) : []),
  ];

  return (
    <div className="panel">
      <div className="lab-head">
        <h2 style={{ margin: 0 }}>{t('Your plan from one start date')}</h2>
        <div className="lab-seg">
          {presets.map(([d, l]) => <button key={l} className={range.start === d ? 'btn' : 'btn ghost'} aria-pressed={range.start === d} onClick={() => moveStart(d)}>{t(l)}</button>)}
        </div>
      </div>
      <p className="lab-note">
        {t('{plan} from {from} to {to}: {paid} invested in total.', { plan: planText(s), from: ym(m.d[a]), to: ym(m.d[b]), paid: money(runs.plan.paid) })}
        {' '}{t('Red bands are the portfolio’s own bear markets (a fall of 20% or more).')}
        {runs.plan.baseFinal != null && ` ${t('The dotted baseline ends at {base}: what that money would have grown to at US inflation plus {r}% a year.', { base: money(runs.plan.baseFinal), r: REAL_RATE * 100 })}`}
      </p>
      <table className="lab-table">
        <thead><tr><th /><th>{costly ? t('Value at the end, after selling') : t('Value at the end')}</th><th>{t('Per year')}</th>{s.divs && <th title={t('Dividends paid out over the period, all reinvested')}>{t('Dividends')}</th>}{costly && <th>{t('Tax paid')}</th>}{costly && <th>{t('Trading fees')}</th>}<th>{t('Worst drop')}</th><th>{t('Lowest point')}</th></tr></thead>
        <tbody>
          {rows.map(({ key, name: label, color, r, bold }) => (
            <tr key={key}>
              <td style={{ textAlign: 'left' }}><i className="lab-dot" style={{ background: color }} />{bold ? <strong>{label}</strong> : label}</td>
              <td><strong className={r.multiple >= 1 ? 'up' : 'down'}>{money(r.final)}</strong> <small>{fmtX(r.multiple)}</small></td>
              <td className={r.irr >= 0 ? 'up' : 'down'}>{fmtPct(r.irr, 1)}</td>
              {s.divs && <td>{money(r.dividends)}
                {r.final > 0 && r.dividends > 0 && <small className="lab-x">{t('{pct} of the end value', { pct: fmtPct(r.dividends / r.final, 0).replace('+', '') })}</small>}
                {r.pendingEnd > 0.005 && <small className="lab-x">{t('{amount} still waiting as cash', { amount: money(r.pendingEnd) })}</small>}
              </td>}
              {costly && (
                <td>{money(r.taxPaid + r.taxAtEnd + r.divTax)}
                  {r.taxPaid + r.taxAtEnd > 0 && <small className="lab-x">{t('{during} during · {end} at the end', { during: money(r.taxPaid), end: money(r.taxAtEnd) })}</small>}
                  {r.divTax > 0 && <small className="lab-x">{t('{amount} withheld from dividends', { amount: money(r.divTax) })}</small>}
                </td>
              )}
              {costly && <td>{money(r.feesPaid)}</td>}
              <td className="down">{fmtPct(r.maxDD)}</td>
              <td><small>{t('{pct} of what was paid in', { pct: fmtPct(r.worstVsPaid, r.worstVsPaid < 0.01 ? 2 : 0).replace('+', '') })}</small></td>
            </tr>
          ))}
        </tbody>
      </table>
      {later.length > 0 && <p className="lab-note">{t('{list} started trading after {from}, so there is no all-in comparison for it over this range; until then its weight was held in the older tickers.', { list: later.map(x => `${x} (${m.first[x]})`).join(', '), from: ym(m.d[a]) })}</p>}
      <p className="lab-note">{!s.divs ? t('Dividends are left out: each ticker follows its price alone, as if it paid none. Switch Dividends to Included for the total return.') : <>{t('Dividends are paid as cash on the day they go ex and split across the tickers by their weights, one pot each. A pot buys only whole shares, as soon as it holds the price of one (the real share price that day); until then the money waits as cash.')}{plan.tax ? ` ${t('With Korean tax on, {pct}% of each dividend is withheld first (the US rate for Korean residents, which also settles Korea\'s own tax below ₩20M a year of financial income).', { pct: DIV_TAX * 100 })}` : ''}</>}</p>
      {costly && <p className="lab-note">{t('The value at the end is what you would keep after selling everything on the last day: less the trading fee on that sale and the tax on that year\'s gains (plus any tax still owed for the year before). The chart shows the holdings before that sale, after the taxes paid along the way.')}</p>}

      <h3 className="lab-sub">{t('What the portfolio held, stacked')}</h3>
      <Legend items={[
        ...runs.plan.syms.map(x => [colorOf(holdings, x), x]),
        ...(hasCash ? [['var(--lab-cash)', cashPct > 0 ? t('Cash') : t('Cash (dividends waiting)')]] : []),
        ['var(--text-dim)', t('Paid in'), true],
        ...(runs.plan.baseFinal != null ? [['var(--lab-base)', t('Baseline: paid in + inflation + {r}%', { r: REAL_RATE * 100 }), 'dot']] : []),
      ]} />
      <ResizableHeight id="portfolio-plan" base={320}>{() => (
        <ResponsiveContainer>
          <ComposedChart data={data} syncId="pf-plan" margin={{ top: 6, right: 12, bottom: 0, left: 0 }}>
            <CartesianGrid stroke="var(--border)" strokeDasharray="3 3" />
            {bears.map(g => <ReferenceArea key={g.a} x1={snap(Math.max(g.a, a))} x2={snap(Math.min(g.b, b))} fill="var(--red)" fillOpacity={0.1} stroke="none" />)}
            <XAxis dataKey="d" stroke="var(--text-dim)" fontSize={11} minTickGap={48} tickFormatter={d => d.slice(0, 7)} />
            <YAxis stroke="var(--text-dim)" fontSize={11} width={64} tickFormatter={money} />
            <Tooltip content={<StackTip money={money} syms={runs.plan.syms} holdings={holdings} cash={hasCash} />} />
            {hasCash && <Area dataKey="cash" stackId="p" stroke="none" fill="var(--lab-cash)" fillOpacity={0.5} isAnimationActive={false} />}
            {runs.plan.syms.map(x => (
              <Area key={x} dataKey={x} stackId="p" stroke={colorOf(holdings, x)} strokeWidth={1} fill={colorOf(holdings, x)} fillOpacity={0.45} isAnimationActive={false} />
            ))}
            <Line dataKey="paid" stroke="var(--text-dim)" strokeDasharray="4 4" dot={false} strokeWidth={1.2} isAnimationActive={false} />
            <Line dataKey="base" stroke="var(--lab-base)" strokeDasharray="1 3" strokeLinecap="round" dot={false} strokeWidth={2} isAnimationActive={false} />
          </ComposedChart>
        </ResponsiveContainer>
      )}</ResizableHeight>
      {s.period !== 'none' && (syms.length > 1 || cashPct > 0) && (
        <p className="lab-note">{t('Rebalancing moved {amount} between the holdings over the whole period (sold above their weight, bought below it).', { amount: money(runs.plan.turnover) })}</p>
      )}
      <MoodStrip market={m} a={a} rows={runs.plan.points} felt={felt} money={money} monthly={plan.amount} syncId="pf-plan" heightId="portfolio-mood"
        lines={[['plan', rows[0].name, PLAN_COLOR], ...rows.slice(1).map(r => [r.key, r.name, r.color])]}
        dashed={top} dashedName={top ? t('All in {fund}', { fund: top }) : null} dashedColor={top ? colorOf(holdings, top) : null}
        note={t('Each bar compares your balance with the baseline, the dotted line in the chart above: everything you paid in, grown with US consumer prices plus {r}% a year, like money in an inflation-protected bond. Up means ahead of it, down behind it, on a scale where ×2 up is as far as −50% down. The colours are rules of thumb for how that feels, not measurements.', { r: REAL_RATE * 100 })
          + (top ? ` ${t('The dashed line is all in {fund}, the largest holding.', { fund: top })}` : '')} />
    </div>
  );
}

function StackTip({ active, payload, label, money, syms, holdings, cash }) {
  if (!active || !payload?.length) return null;
  const p = payload[0].payload;
  const total = syms.reduce((x, k) => x + (p[k] || 0), 0) + (p.cash || 0);
  return (
    <div className="lab-tip">
      <div>{label}</div>
      <div><strong>{t('Total')}: {money(total)}</strong></div>
      {[...syms].sort((x, y) => (p[y] || 0) - (p[x] || 0)).map(k => (
        <div key={k} style={{ color: colorOf(holdings, k) }}>{k}: {money(p[k])} <small>({fmtPct(total > 0 ? p[k] / total : null).replace('+', '')})</small></div>
      ))}
      {cash && <div style={{ color: 'var(--lab-cash)' }}>{t('Cash')}: {money(p.cash)}{p.pending > 0.005 && <small> · {t('{amount} from dividends, waiting for a whole share', { amount: money(p.pending) })}</small>}</div>}
      <div style={{ color: 'var(--text-dim)' }}>{t('Paid in')}: {money(p.paid)}</div>
      {p.base != null && <div style={{ color: 'var(--lab-base)' }}>{t('Baseline: paid in + inflation + {r}%', { r: REAL_RATE * 100 })}: {money(p.base)}</div>}
    </div>
  );
}

// ---- every start month -----------------------------------------------------------------------
function StartsPanel({ market, wins, range, moveStart, s, plan, holdings, name }) {
  const m = market;
  const syms = Object.keys(plan.w);
  const wKey = syms.map(x => `${x}:${plan.w[x]}`).join(',');
  // A ticker can only be held alone from every start month if it traded from the first one.
  const alone = wins.length ? syms.filter(x => m.start[x] <= wins[0][0]) : [];
  const { value, busy } = useLater(() => {
    const opts = { initial: plan.initial, amount: plan.amount, fee: plan.fee, tax: plan.tax, real: REAL_RATE, pxScale: plan.pxScale };
    return {
      plan: wins.map(([a, b]) => runPortfolio(m, a, b, { ...plan, real: REAL_RATE })),
      alone: Object.fromEntries(alone.map(x => [x, wins.map(([a, b]) => runPortfolio(m, a, b, { w: { [x]: 1 }, period: 'none', ...opts }))])),
    };
  }, [m, wins, wKey, plan.period, plan.initial, plan.amount, ...costDeps(plan), plan.pxKey]);
  if (!wins.length) return null;
  const paid = totalPaid(s, range.months);
  const length = fmtLength(range.months);
  const money = v => fmtMoney(v, s.ccy);
  const showAlone = alone.length > 0 && (syms.length > 1 || syms.some(x => plan.w[x] < 1));
  const data = value ? wins.map(([a], k) => {
    const row = { d: ym(m.d[a]), plan: Math.max(value.plan[k].multiple, FLOOR) * paid, base: value.plan[k].baseFinal != null ? (value.plan[k].baseFinal / value.plan[k].paid) * paid : null };
    if (showAlone) for (const x of alone) row[x] = Math.max(value.alone[x][k].multiple, FLOOR) * paid;
    return row;
  }) : [];
  // Summary plus the median dividends (and the median share of the end value, and tax).
  const sumOf = rs => ({ ...summarize(rs), div: rs.some(r => r.dividends > 0) ? { amount: median(rs.map(r => r.dividends)), share: median(rs.map(r => (r.final > 0 ? r.dividends / r.final : 0))), tax: median(rs.map(r => r.divTax)) } : null });
  const rows = value ? [
    { key: 'plan', label: name || t('Your portfolio'), color: PLAN_COLOR, sum: sumOf(value.plan) },
    ...(showAlone ? alone.map(x => ({ key: x, label: t('All in {fund}', { fund: x }), color: colorOf(holdings, x), sum: sumOf(value.alone[x]) })) : []),
  ] : [];
  const cell = x => <><strong>{money(x * paid)}</strong><small className="lab-x">{fmtX(x)}</small></>;
  const label = k => (k === 'plan' ? name || t('Your portfolio') : k === 'base' ? t('Baseline: paid in + inflation + {r}%', { r: REAL_RATE * 100 }) : t('All in {fund}', { fund: k }));

  return (
    <div className="panel">
      <div className="lab-head">
        <h2 style={{ margin: 0 }}>{t('Every start month: what {length} of investing became', { length })}</h2>
        {busy && <span className="lab-busy">{t('Calculating…')}</span>}
      </div>
      <p className="lab-note">{t('{plan} over {length}: {paid} invested. Each point is one start month and what that investment was worth at the end (the small × is the value ÷ money invested). Click a point to move your date range there.', { plan: planText(s), length, paid: money(paid) })}
        {' '}{t('The dotted line is each start month\'s baseline: the same savings grown with US inflation plus {r}% a year. It moves because inflation differed from one period to the next.', { r: REAL_RATE * 100 })}
        {wins.length < 36 ? ` ${t('Only {n} start months have {length} of history after them, so this comparison is thin. A shorter date range (the 5y or 10y buttons) gives more.', { n: wins.length, length })}` : ''}
        {showAlone && syms.length > alone.length ? ` ${t('Tickers that started later ({list}) have no all-in line here.', { list: syms.filter(x => !alone.includes(x)).join(', ') })}` : ''}</p>
      {value && (
        <table className="lab-table">
          <thead><tr><th /><th>{t('Median')}</th><th>{t('Per year (median)')}</th>{s.divs && <th title={t('Dividends paid out over each run, all reinvested: the median across start months')}>{t('Dividends (median)')}</th>}<th>{t('Bad case (worst 10%)')}</th><th>{t('Worst')}</th><th>{t('Lost money')}</th><th title={t('Ended below the baseline: what you paid in, grown with US inflation plus {r}% a year', { r: REAL_RATE * 100 })}>{t('Below baseline')}</th><th>{t('Median worst drop')}</th></tr></thead>
          <tbody>
            {rows.map(({ key, label: l, color, sum }) => (
              <tr key={key}>
                <td style={{ textAlign: 'left' }}><i className="lab-dot" style={{ background: color }} />{key === 'plan' ? <strong>{l}</strong> : l}</td>
                <td>{cell(sum.median)}</td>
                <td className={sum.medianIrr >= 0 ? 'up' : 'down'}>{fmtPct(sum.medianIrr, 1)}</td>
                {s.divs && <td>{sum.div ? <><strong>{money(sum.div.amount)}</strong><small className="lab-x">{t('{pct} of the end value', { pct: fmtPct(sum.div.share, 0).replace('+', '') })}</small>{sum.div.tax > 0 && <small className="lab-x">{t('{amount} withheld', { amount: money(sum.div.tax) })}</small>}</> : '–'}</td>}
                <td className={sum.p10 >= 1 ? 'up' : 'down'}>{cell(sum.p10)}</td>
                <td className={sum.worst >= 1 ? 'up' : 'down'}>{cell(sum.worst)}</td>
                <td className={sum.lossShare > 0.1 ? 'down' : ''}>{t('{pct} of start months', { pct: fmtPct(sum.lossShare).replace('+', '') })}</td>
                <td className={sum.belowBaseShare > 0.1 ? 'down' : ''}>{sum.belowBaseShare == null ? '–' : t('{pct} of start months', { pct: fmtPct(sum.belowBaseShare).replace('+', '') })}</td>
                <td className="down">{fmtPct(sum.medianDD)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {wins.length >= 2 && <ResizableHeight id="portfolio-starts" base={300}>{() => (<div style={{ height: '100%', opacity: busy ? 0.5 : 1 }}>
        <ResponsiveContainer>
          <LineChart data={data} margin={{ top: 6, right: 12, bottom: 0, left: 0 }} onClick={e => { if (e?.activeLabel) moveStart(e.activeLabel); }}>
            <CartesianGrid stroke="var(--border)" strokeDasharray="3 3" />
            <XAxis dataKey="d" stroke="var(--text-dim)" fontSize={11} minTickGap={48} tickFormatter={d => d.slice(0, 4)} />
            <YAxis scale="log" domain={['auto', 'auto']} allowDataOverflow stroke="var(--text-dim)" fontSize={11} width={64} tickFormatter={money} />
            <ReferenceLine y={paid} stroke="var(--red)" strokeDasharray="4 4" label={{ value: t('paid in {amount}', { amount: money(paid) }), fill: 'var(--red)', fontSize: 10, position: 'insideBottomRight' }} />
            <ReferenceLine x={range.start} stroke="var(--text-dim)" />
            <Tooltip contentStyle={{ background: 'var(--panel)', border: '1px solid var(--border)' }} itemSorter={byValue}
              labelFormatter={d => t('Start {date}', { date: d })} formatter={(v, k) => [`${money(v)} (${fmtX(v / paid)})`, label(k)]} />
            {showAlone && alone.map(x => <Line key={x} dataKey={x} stroke={colorOf(holdings, x)} dot={false} strokeWidth={1.2} strokeOpacity={0.8} isAnimationActive={false} />)}
            <Line dataKey="plan" stroke={PLAN_COLOR} dot={false} strokeWidth={2.4} isAnimationActive={false} style={{ cursor: 'pointer' }} />
            <Line dataKey="base" stroke="var(--lab-base)" strokeDasharray="1 3" strokeLinecap="round" dot={false} strokeWidth={2} isAnimationActive={false} />
          </LineChart>
        </ResponsiveContainer>
      </div>)}</ResizableHeight>}
    </div>
  );
}

// ---- year by year ----------------------------------------------------------------------------
function YearsPanel({ market, win, s, plan, holdings }) {
  const m = market;
  const [a, b] = win;
  const syms = Object.keys(plan.w);
  const wKey = syms.map(x => `${x}:${plan.w[x]}`).join(',');
  const cols = useMemo(() => {
    const series = [
      { key: 'plan', label: t('Portfolio'), color: PLAN_COLOR, v: portfolioIndex(m, plan.w, s.period, a, b) },
      ...syms.filter(x => m.start[x] < b).map(x => {
        const a0 = Math.max(a, m.start[x]);
        return { key: x, label: x, color: colorOf(holdings, x), a0, v: Array.from(m.nav[x].slice(a0, b + 1), y => y / m.nav[x][a0]) };
      }),
    ];
    // Each year's dividends as a share of the price: summed per ticker, and for the
    // portfolio weighted by the weights in force that day.
    const active = Object.keys(plan.w);
    const divYear = key => {
      const out = {};
      for (let i = a + 1; i <= b; i++) {
        let y = 0;
        if (key === 'plan') { const wt = weightsOn(m, active, plan.w, i); active.forEach((x, j) => { y += wt[j] * (m.divY[x]?.[i] || 0); }); }
        else y = m.divY[key]?.[i] || 0;
        if (y > 0) { const yr = m.d[i].slice(0, 4); out[yr] = (out[yr] || 0) + y; }
      }
      return out;
    };
    return series.map(c => {
      const a0 = c.a0 ?? a, ds = m.d.slice(a0, b + 1);
      const div = divYear(c.key), years = (ds.length - 1) / 252;
      const total = Object.values(div).reduce((x, y) => x + y, 0);
      return { ...c, years: Object.fromEntries(yearlyReturns(m.d, c.v, a0).map(y => [y.year, y])), stats: growthStats(ds, c.v, ds[0], ds.at(-1)), div, divAvg: years > 0 ? total / years : null };
    });
  }, [m, a, b, wKey, s.period]); // eslint-disable-line react-hooks/exhaustive-deps
  const years = Object.values(cols[0].years);
  return (
    <div className="panel">
      <h2 style={{ marginTop: 0 }}>{t('Year by year')}</h2>
      <p className="lab-note">{s.divs
        ? t('Each calendar year\'s return in your date range: the portfolio rebalanced {period}, and each ticker on its own, with dividends reinvested, before tax and trading fees. Under each return, “div” is the part of it paid as dividends (as a share of the price, before tax). A year marked … is cut short by the dates or by when the ticker started; – is before it existed.', { period: t(PERIODS.find(p => p[0] === s.period)[1]).toLowerCase() })
        : t('Each calendar year\'s return in your date range on price moves alone (dividends left out): the portfolio rebalanced {period}, and each ticker on its own, before tax and trading fees. A year marked … is cut short by the dates or by when the ticker started; – is before it existed.', { period: t(PERIODS.find(p => p[0] === s.period)[1]).toLowerCase() })}</p>
      <div className="pf-years">
        <table className="lab-table compact">
          <thead><tr><th style={{ textAlign: 'left' }}>{t('Year')}</th>{cols.map(c => <th key={c.key}><i className="lab-dot" style={{ background: c.color }} />{c.label}</th>)}</tr></thead>
          <tbody>
            {years.map(y => (
              <tr key={y.year}>
                <td style={{ textAlign: 'left' }}>{y.year}{y.part ? ' …' : ''}</td>
                {cols.map(c => { const yr = c.years[y.year], dv = c.div[y.year]; return <td key={c.key} className={yr ? (yr.ret >= 0 ? 'up' : 'down') : ''}>{yr ? `${fmtPct(yr.ret, 1)}${yr.part && !y.part ? ' …' : ''}` : '–'}{yr && dv > 0 && <small className="pf-div">{t('div {pct}', { pct: `${(dv * 100).toFixed(1)}%` })}</small>}</td>; })}
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr><td style={{ textAlign: 'left' }}><strong>{t('Per year')}</strong></td>{cols.map(c => <td key={c.key} className={c.stats?.cagr >= 0 ? 'up' : 'down'}><strong>{fmtPct(c.stats?.cagr, 1)}</strong></td>)}</tr>
            {s.divs && <tr><td style={{ textAlign: 'left' }}>{t('Dividends a year')}</td>{cols.map(c => <td key={c.key}>{c.divAvg > 0 ? `${(c.divAvg * 100).toFixed(1)}%` : '–'}</td>)}</tr>}
            <tr><td style={{ textAlign: 'left' }}>{t('Worst drop')}</td>{cols.map(c => <td key={c.key} className="down">{fmtPct(c.stats?.maxDD)}</td>)}</tr>
            <tr><td style={{ textAlign: 'left' }}>{t('Down years')}</td>{cols.map(c => { const ys = Object.values(c.years); return <td key={c.key}>{ys.filter(y => y.ret < 0).length} / {ys.length}</td>; })}</tr>
          </tfoot>
        </table>
      </div>
    </div>
  );
}

// ---- how it works ----------------------------------------------------------------------------
function AboutPanel() {
  return (
    <div className="panel">
      <h2>{t('How the simulation works')}</h2>
      <div className="lab-about">
        {isKo() ? (
          <ul>
            <li>각 종목은 Yahoo Finance의 수정 종가(배당 재투자, 분할 반영)를 그대로 따릅니다. 재구성하지 않으므로 기간은 <strong>가장 오래된 종목</strong>부터 시작합니다. 늦게 상장한 종목이 거래를 시작하기 전까지는 그 비중을 이미 있는 종목들이 비중대로 나눠 가지고, 거래가 시작되는 날 원래 비중으로 맞춥니다.</li>
            <li>매달 첫 거래일에 적립금을 비중대로 나눠 사고, 100%에 못 미치는 나머지는 현금(미국 3개월 국채 금리)으로 둡니다. 리밸런싱 때는 비중을 넘은 종목을 먼저 팔고, 그 현금으로 모자란 종목을 삽니다.</li>
            <li><strong>세금(켜면):</strong> 레버리지 탭과 같습니다. 모든 종목의 그해 매도 차익과 손실을 합친 뒤 기본공제 250만 원을 넘는 부분의 22%를 다음 해 5월에 현금에서 내고, 현금이 모자라면 모든 종목을 비율대로 팝니다. 취득가는 종목별 평균 단가입니다.</li>
            <li><strong>매매 수수료:</strong> 적립·리밸런싱·세금 납부·마지막 매도 때 사고파는 금액마다 뗍니다. 펀드 자체의 운용보수는 가격에 이미 들어 있습니다.</li>
            <li><strong>포함하지 않은 것:</strong> 환율 변동(금액의 통화는 표시와 세금 공제에만 쓰이고, 수익률은 각 종목 자체 통화 기준), 환전 수수료, 한국 상장 종목의 국내 세제.</li>
            <li><strong>배당:</strong> 배당락일에 현금으로 받아(한국 세금을 켜면 먼저 15% 원천징수) 티커별 비중대로 나눠 모읍니다. 모인 돈이 그날의 실제 1주 가격(이후 배당과 분할을 되돌린 가격)에 닿으면 온주만 사고, 그때까지는 현금으로 기다립니다. 원화로 볼 때 미국 티커 주가는 오늘 환율로 바꿉니다. 배당을 '제외'로 하면 가격 변동만 봅니다.</li>
            <li>과거 백테스트 결과이며 투자 조언이 아닙니다.</li>
          </ul>
        ) : (
          <ul>
            <li>Each ticker follows its adjusted close from Yahoo Finance (dividends reinvested, splits folded in). Nothing is rebuilt, so the history reaches back to the <strong>oldest ticker</strong>: until a younger one starts trading, its weight is shared among those that already exist, in proportion to their weights, and the day it starts the portfolio moves to the full weights.</li>
            <li>Savings go in on each month's first trading day, split by the weights; what's under 100% stays in cash at the 3-month US T-bill rate. A rebalance sells the holdings above their weight first, then the cash buys the ones below.</li>
            <li><strong>Tax (when on):</strong> as on the Leverage tab: each year's gains less losses from selling, across all tickers, above the ₩2.5M allowance, taxed 22% and paid from cash the next May, selling every holding in proportion if cash runs short. Gains use each ticker's average cost.</li>
            <li><strong>Trading fee:</strong> charged on every buy and sell (each saving, rebalance, tax payment and the final sale). A fund's own yearly fee is already in its price.</li>
            <li><strong>Not included:</strong> exchange-rate moves (the currency only labels the amounts and converts the tax allowance; returns are in each ticker's own currency), currency-exchange spreads, and Korea's domestic rules for Korean-listed tickers.</li>
            <li><strong>Dividends:</strong> paid as cash on the ex-date (with Korean tax on, 15% withheld first) and split across the tickers by their weights, one pot each. A pot buys only whole shares, once it holds the real price of one that day (the adjusted close with later dividends and splits taken back out); until then the money waits as cash. In won, US share prices are converted at today's rate. With Dividends set to Excluded, only price moves count.</li>
            <li>These are historical backtests, not investment advice.</li>
          </ul>
        )}
      </div>
    </div>
  );
}
