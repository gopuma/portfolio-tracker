import { Component, useEffect, useMemo, useState } from 'react';
import {
  ComposedChart, LineChart, AreaChart, BarChart, Line, Area, Bar, Brush, Cell, XAxis, YAxis, Tooltip, ResponsiveContainer,
  CartesianGrid, ReferenceArea, ReferenceLine, LabelList,
} from 'recharts';
import { api } from '../api.js';
import { t, isKo } from '../i18n.jsx';
import {
  INDEXES, RATE_SERIES, CPI_SERIES, REAL_RATE, KR_TAX, buildMarket, mixPath, runPlan, windowsMonths, ymAdd, monthDiff, summarize, regimes, sampleDays, growthStats,
} from '../strategyLab.js';
import PlanMood from './PlanMood.jsx'; // "How it felt along the way" under the plan chart
import ResizableHeight from './ResizableHeight.jsx'; // drag a chart taller, up to 2×

/**
 * Strategy Lab: what saving monthly into a leveraged index fund would have done, keeping
 * part of the money in cash (T-bills) and rebalancing back to a fixed split — replayed on
 * every start month since 1985. The engine is in strategyLab.js; the history comes from
 * /api/strategy-lab/history.
 */

const SETTINGS_KEY = 'strategyLab';
const DEFAULTS = { index: 'ndx', L: 3, share: 50, period: 'Q', initial: 0, amount: 1000, ccy: 'USD', start: '2000-01', end: 'today', tax: true, fee: 0.25, idxScale: 'log' };
const YM = /^\d{4}-(0[1-9]|1[0-2])$/;
/**
 * Saved settings, each checked and replaced by its default when it isn't valid: older
 * versions of the page could save a half-typed month ("0002-01", "20151-01"), and a
 * missing number is saved as null.
 */
function cleanSettings(raw) {
  const v = raw && typeof raw === 'object' ? raw : {};
  const num = (x, d) => (typeof x === 'number' && isFinite(x) && x >= 0 ? x : d);
  const ymOk = x => typeof x === 'string' && YM.test(x) && x >= '1900-01';
  const start = ymOk(v.start) ? v.start : DEFAULTS.start;
  // Settings saved before the date range had a number of years instead of an end month.
  let end = v.end === 'today' || ymOk(v.end) ? v.end : DEFAULTS.end;
  if (!v.end && Number.isInteger(v.years) && v.years > 0 && ymOk(v.start)) end = ymAdd(v.start, v.years * 12 - 1);
  return {
    index: INDEXES[v.index] ? v.index : DEFAULTS.index,
    L: v.L === 2 || v.L === 3 ? v.L : DEFAULTS.L,
    share: SHARES.includes(v.share) ? v.share : DEFAULTS.share,
    period: PERIODS.some(([k]) => k === v.period) ? v.period : DEFAULTS.period,
    initial: num(v.initial, DEFAULTS.initial),
    amount: num(v.amount, DEFAULTS.amount),
    ccy: v.ccy === 'KRW' || v.ccy === 'USD' ? v.ccy : DEFAULTS.ccy,
    start, end,
    tax: typeof v.tax === 'boolean' ? v.tax : DEFAULTS.tax,
    fee: FEES.includes(v.fee) ? v.fee : DEFAULTS.fee,
    idxScale: v.idxScale === 'nominal' || v.idxScale === 'log' ? v.idxScale : DEFAULTS.idxScale,
  };
}
function readSettings() {
  try { return cleanSettings(JSON.parse(localStorage.getItem(SETTINGS_KEY) || '{}')); } catch { return { ...DEFAULTS }; }
}
const saveSettings = s => { try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(s)); } catch { /* per-viewer convenience */ } };

const PERIODS = [['M', 'Monthly'], ['Q', 'Quarterly'], ['Y', 'Yearly'], ['none', 'Never']];
const HORIZONS = [5, 10, 15, 20];
const MIN_MONTHS = 6; // the shortest date range: six months
const SHARES = [10, 20, 30, 40, 50, 60, 70, 80, 90, 100];
// Broker commission on each buy and sell of a US fund, in %: 0.25% is Korean brokers'
// standard rate for US stocks, 0.07% and 0.1% are common discounted rates.
const FEES = [0, 0.07, 0.1, 0.25];
const USDKRW_FALLBACK = 1400; // only if the history has no exchange rate
/**
 * The costs every plan run pays: the commission as a fraction, and Korea's tax on gains
 * with its ₩2.5M allowance in the plan's currency (at the latest exchange rate for dollars).
 */
function planCosts(s, usdkrw) {
  const fx = usdkrw > 0 ? usdkrw : USDKRW_FALLBACK;
  return {
    fee: s.fee / 100,
    tax: s.tax ? { rate: KR_TAX.rate, allowance: s.ccy === 'KRW' ? KR_TAX.allowanceKrw : KR_TAX.allowanceKrw / fx } : null,
  };
}
// The parts of a plan that change its results, for memo dependencies.
const costDeps = plan => [plan.fee, plan.tax ? plan.tax.allowance : null];
const LEV_COLOR = { 1: 'var(--lab-1x)', 2: 'var(--lab-2x)', 3: 'var(--lab-3x)', mix: 'var(--lab-mix)' };
const FLOOR = 1e-3; // charts stop at −99.9%; the numbers say how much further it fell

// ---- formatting --------------------------------------------------------------------------
const fmtX = m => (m == null || !isFinite(m) ? '–' : `${m >= 100 ? m.toFixed(0) : m >= 10 ? m.toFixed(1) : m >= 0.01 ? m.toFixed(2) : m.toPrecision(1)}×`);
function fmtPct(x, d = 0) {
  if (x == null || !isFinite(x)) return '–';
  const p = x * 100;
  const digits = p <= -99 && p > -100 ? 2 : Math.abs(p) >= 1000 ? 0 : d;
  return `${p > 0 ? '+' : ''}${p.toLocaleString(undefined, { minimumFractionDigits: digits, maximumFractionDigits: digits })}%`;
}
function fmtMoney(v, ccy) {
  if (v == null || !isFinite(v)) return '–';
  const sym = ccy === 'KRW' ? '₩' : '$';
  const a = Math.abs(v);
  const [n, u] = a >= 1e9 ? [v / 1e9, 'B'] : a >= 1e6 ? [v / 1e6, 'M'] : a >= 1e3 ? [v / 1e3, 'K'] : [v, ''];
  return `${v < 0 ? '−' : ''}${sym}${Math.abs(n).toLocaleString(undefined, { maximumFractionDigits: u ? 1 : 0 })}${u}`;
}
const ym = d => d.slice(0, 7);
const amounts = s => ({ initial: Math.max(0, Number(s.initial) || 0), amount: Math.max(0, Number(s.amount) || 0) });
// Total invested over a plan `months` long: with an initial sum the monthly amounts start
// the month after.
function totalPaid(s, months) {
  const { initial, amount } = amounts(s);
  return initial > 0 ? initial + amount * (months - 1) : amount * months;
}
function fmtLength(months) {
  const y = Math.floor(months / 12), mo = months % 12;
  if (y === 1) return mo ? t('1 year {m} months', { m: mo }) : t('1 year');
  if (!mo) return t('{n} years', { n: y });
  if (!y) return t('{n} months', { n: mo });
  return t('{y} years {m} months', { y, m: mo });
}
const clampYm = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
/**
 * The date range in force for this index: { start, end, months, today, first, last, maxStart }.
 * Months are 'YYYY-MM'; `end` 'today' means the latest month there is data for. The range
 * is at least MIN_MONTHS long and inside the history.
 */
function resolveRange(m, s) {
  const first = ym(m.d[0]), last = ym(m.d[m.n - 1]);
  const maxStart = ymAdd(last, -(MIN_MONTHS - 1));
  const start = clampYm(s.start || DEFAULTS.start, first, maxStart);
  const today = !s.end || s.end === 'today';
  const end = today ? last : clampYm(s.end, ymAdd(start, MIN_MONTHS - 1), last);
  return { start, end, today: today || end === last, months: monthDiff(start, end) + 1, first, last, maxStart };
}
function planText(s) {
  const { initial, amount } = amounts(s), money = v => fmtMoney(v, s.ccy);
  if (initial > 0 && amount > 0) return t('{initial} at the start, then {monthly} a month', { initial: money(initial), monthly: money(amount) });
  if (initial > 0) return t('{initial} invested once at the start', { initial: money(initial) });
  return t('{monthly} a month', { monthly: money(amount) });
}
// A phase's dates: months, or days when it starts and ends in the same month.
const span = (m, s) => (ym(m.d[s.a]) === ym(m.d[s.b]) ? `${m.d[s.a]} → ${m.d[s.b].slice(5)}` : `${ym(m.d[s.a])} → ${ym(m.d[s.b])}`);

// Run a heavy calculation after the page paints, so the controls stay responsive. `value`
// is only ever the result for the current inputs: while a new one is being worked out it
// is null (and `stale` holds the previous result), so a panel never mixes the start months
// of one index or horizon with results computed for another.
function useLater(fn, deps) {
  const [state, setState] = useState({ value: null, deps: null });
  useEffect(() => {
    let off = false;
    const id = setTimeout(() => { const value = fn(); if (!off) setState({ value, deps }); }, 20);
    return () => { off = true; clearTimeout(id); };
  }, deps); // eslint-disable-line react-hooks/exhaustive-deps
  const fresh = state.deps != null && state.deps.length === deps.length && state.deps.every((d, i) => Object.is(d, deps[i]));
  return { value: fresh ? state.value : null, stale: state.value, busy: !fresh };
}

/**
 * If anything on the page throws, show what happened and a way out instead of a blank page:
 * resetting the saved settings fixes a page broken by a bad saved value.
 */
class LabErrorBoundary extends Component {
  constructor(props) { super(props); this.state = { error: null }; }
  static getDerivedStateFromError(error) { return { error }; }
  componentDidCatch(error) { console.error('[StrategyLab]', error); }
  render() {
    if (!this.state.error) return this.props.children;
    const reset = () => {
      try { localStorage.removeItem(SETTINGS_KEY); } catch { /* nothing saved to clear */ }
      this.setState({ error: null });
    };
    return (
      <div className="panel">
        <h2>{t('Strategy Lab')}</h2>
        <div className="error">{t('Something went wrong on this page: {err}', { err: String(this.state.error?.message || this.state.error) })}</div>
        <button className="btn" style={{ marginTop: 12 }} onClick={reset}>{t('Reset Strategy Lab settings')}</button>
      </div>
    );
  }
}

export default function StrategyLab() {
  return <LabErrorBoundary><StrategyLabPage /></LabErrorBoundary>;
}

function StrategyLabPage() {
  const [hist, setHist] = useState(null);
  const [err, setErr] = useState(null);
  const [s, setS] = useState(readSettings);
  const set = patch => setS(prev => { const next = cleanSettings({ ...prev, ...patch }); saveSettings(next); return next; });

  useEffect(() => {
    api.strategyLabHistory().then(setHist).catch(e => setErr(e.message));
  }, []);

  const ix = INDEXES[s.index] || INDEXES.ndx;
  const market = useMemo(() => (hist?.series?.[ix.symbol] && hist.series[RATE_SERIES]
    ? buildMarket(hist.series[ix.symbol], hist.series[RATE_SERIES], ix, hist.series[CPI_SERIES] || null) : null), [hist, ix]);
  const segs = useMemo(() => (market ? regimes(market.idx) : []), [market]);
  const range = useMemo(() => (market ? resolveRange(market, s) : null), [market, s.start, s.end]); // eslint-disable-line react-hooks/exhaustive-deps
  const wins = useMemo(() => (market ? windowsMonths(market, range.months) : []), [market, range?.months]); // eslint-disable-line react-hooks/exhaustive-deps
  const fund = ix.funds[s.L].ticker, bench = ix.funds[1].ticker;
  const { initial, amount } = amounts(s);
  const plan = { L: s.L, w: s.share / 100, period: s.period, initial, amount, ...planCosts(s, hist?.usdkrw) };
  const starts = useMemo(() => (market ? wins.map(([a]) => ym(market.d[a])) : []), [market, wins]);
  const win = range ? wins[Math.max(0, starts.indexOf(range.start))] : null; // the plan's own [first day, last day]
  const empty = !(initial > 0) && !(amount > 0);
  // Move the start and keep the length (a preset, or a click on "every start month").
  const moveStart = to => {
    const st = clampYm(to, range.first, range.maxStart), e = ymAdd(st, range.months - 1);
    set({ start: st, end: e >= range.last ? 'today' : e });
  };

  if (err) return <div className="panel"><div className="error">{t('Failed to load: {err}', { err })}</div></div>;
  if (!market || !win) return <div className="panel"><div className="loading">{t('Loading history…')}</div></div>;

  return (
    <>
      <Controls s={s} set={set} ix={ix} range={range} usdkrw={hist.usdkrw} />
      <p className="lab-intro">
        {isKo()
          ? <>레버리지 ETF에 매달 적립하면서 일부를 현금(미국 단기국채)으로 두고 정해진 비율로 리밸런싱했다면 어땠을지, 1985년 이후 <strong>모든 시작 월</strong>에 대해 다시 돌려 봅니다. 출시 전 기간은 지수의 일별 등락으로 펀드를 재구성했습니다(아래 "시뮬레이션 방법" 참고).</>
          : <>What saving every month into a leveraged index fund would have done, keeping part of the money in cash (US T-bills) and rebalancing back to a fixed split — replayed for <strong>every start month</strong> since the 1980s. Before each fund existed it is rebuilt from its index's daily moves (see "How the simulation works" below).</>}
      </p>
      {/* How fresh the history is, and how it gets updated. */}
      <div className="lab-fresh">{t('History through {date}. Updated every morning at 06:30 KST, or with Run under Backfill prices on the Overview.', { date: hist.through || '–' })}</div>

      <MarketPanel key={`${s.index}|${win[0]}|${win[1]}`} market={market} segs={segs} ix={ix} s={s} win={win} range={range}
        onRange={(start, end) => set({ start, end: end >= range.last ? 'today' : end })} onScale={v => set({ idxScale: v })} />
      {empty ? (
        <div className="panel"><div className="loading">{t('Enter an initial or a monthly investment to see the plan.')}</div></div>
      ) : (
        <>
          <PlanPanel market={market} segs={segs} win={win} range={range} moveStart={moveStart} s={s} plan={plan} fund={fund} bench={bench} />
          <AllStartsPanel market={market} wins={wins} range={range} moveStart={moveStart} s={s} plan={plan} fund={fund} bench={bench} />
          <SplitPanel market={market} wins={wins} range={range} s={s} set={set} plan={plan} fund={fund} bench={bench} />
        </>
      )}
      <AboutPanel hist={hist} market={market} ix={ix} />
    </>
  );
}

// ---- controls ------------------------------------------------------------------------------
function Seg({ options, value, onChange }) {
  return (
    <div className="lab-seg">
      {options.map(([v, label, title]) => (
        <button key={v} className={`btn ${value === v ? '' : 'ghost'}`} onClick={() => onChange(v)} title={title}>{label}</button>
      ))}
    </div>
  );
}

// Every setting in one card, kept in view (sticky) while scrolling: the index changes the
// whole page; the rest change the plan sections (one start date, every start month, cash).
function Controls({ s, set, ix, range, usdkrw }) {
  const fund = ix.funds[s.L].ticker;
  const fx = usdkrw > 0 ? usdkrw : USDKRW_FALLBACK;
  return (
    <div className="panel lab-sticky">
      <h2 style={{ margin: '0 0 8px' }}>{t('Strategy Lab')}</h2>
      <div className="lab-controls compact">
        <label><span>{t('Index')}</span>
          <Seg value={s.index} onChange={v => set({ index: v })}
            options={Object.entries(INDEXES).map(([k, v]) => [k, t(v.label), `${v.funds[2].ticker} · ${v.funds[3].ticker}`])} />
        </label>
        <label><span>{t('Leverage')}</span>
          <Seg value={s.L} onChange={v => set({ L: v })} options={[2, 3].map(L => [L, `${L}× ${ix.funds[L].ticker}`])} />
        </label>
        <label><span>{t('In the fund')}</span>
          <div className="lab-share">
            <input type="range" min={10} max={100} step={10} value={s.share} onChange={e => set({ share: Number(e.target.value) })} />
            <strong>{t('{share}% {fund} · {cash}% cash', { share: s.share, fund, cash: 100 - s.share })}</strong>
          </div>
        </label>
        <label><span>{t('Rebalance')}</span>
          <Seg value={s.period} onChange={v => set({ period: v })} options={PERIODS.map(([k, l]) => [k, t(l)])} />
        </label>
        <label className="lab-wide"><span>{t('Date range')}</span>
          <div className="lab-range">
            <MonthInput value={range.start} min={range.first} max={range.maxStart} label={t('From')} onCommit={v => set({ start: v })} />
            <span>→</span>
            <MonthInput value={range.end} min={ymAdd(range.start, MIN_MONTHS - 1)} max={range.last} label={t('To')}
              onCommit={v => set({ end: v >= range.last ? 'today' : v })} />
            <button className={`btn ${range.today ? '' : 'ghost'}`} onClick={() => set({ end: 'today' })}>{t('Today')}</button>
          </div>
          <div className="lab-range">
            <strong className="lab-len">{fmtLength(range.months)}</strong>
            {HORIZONS.map(y => {
              // N years from the start; when the history runs out first, the last N years
              // up to the latest month instead, so the button works from any start.
              const n = y * 12;
              const fits = ymAdd(range.start, n - 1) <= range.last;
              const st = fits ? range.start : ymAdd(range.last, -(n - 1));
              const e = fits ? ymAdd(range.start, n - 1) : range.last;
              const possible = st >= range.first;
              return (
                <button key={y} className={`btn ${range.months === n ? '' : 'ghost'}`} disabled={!possible}
                  title={!possible ? t('The history is shorter than {n} years', { n: y })
                    : fits ? undefined : t('Fewer than {n} years after {start}: shows the last {n} years, {from} to {to}', { n: y, start: range.start, from: st, to: e })}
                  onClick={() => set({ start: st, end: e >= range.last ? 'today' : e })}>{t('{n}y', { n: y })}</button>
              );
            })}
          </div>
        </label>
        <label><span>{t('Initial investment')}</span>
          <div className="lab-amount">
            <select value={s.ccy} onChange={e => set({ ccy: e.target.value })} aria-label={t('Currency')}>
              <option value="USD">$</option><option value="KRW">₩</option>
            </select>
            <AmountInput value={s.initial} onChange={v => set({ initial: v })} label={t('Initial investment')} />
          </div>
        </label>
        <label><span>{t('Monthly investment')}</span>
          <div className="lab-amount">
            <AmountInput value={s.amount} onChange={v => set({ amount: v })} label={t('Monthly investment')} />
          </div>
        </label>
        <label><span>{t('Tax on gains')}</span>
          <Seg value={s.tax} onChange={v => set({ tax: v })}
            options={[[true, t('Korea 22%'), t('22% on each year\'s gains above ₩2.5M, paid the next May')], [false, t('None')]]} />
        </label>
        <label><span>{t('Trading fee')}</span>
          <Seg value={s.fee} onChange={v => set({ fee: v })}
            options={FEES.map(f => [f, `${f}%`, t('Broker commission on each buy and sell of the fund')])} />
        </label>
      </div>
      {totalPaid(s, range.months) > 0 && (
        <div className="lab-total">
          {t('{plan} from {from} to {to} ({length}): {paid} invested in total.', { plan: planText(s), from: range.start, to: range.today ? t('today') : range.end, length: fmtLength(range.months), paid: fmtMoney(totalPaid(s, range.months), s.ccy) })}
          {amounts(s).initial > 0 && amounts(s).amount > 0 ? ` ${t('Monthly investments start the month after the initial one.')}` : ''}
        </div>
      )}
      <div className="lab-total">
        {t('The amounts, tax and trading fee apply to the plan sections; the top section shows 1 invested once, before tax and trading fees.')}
        {' '}{s.tax
          ? t('Tax: 22% of each year\'s gains from selling above ₩2.5M, paid the next May.')
          : t('Tax: off.')}
        {s.tax && s.ccy === 'USD' ? ` ${t('(₩2.5M is {usd} at ₩{fx} per dollar.)', { usd: fmtMoney(KR_TAX.allowanceKrw / fx, 'USD'), fx: Math.round(fx).toLocaleString('en-US') })}` : ''}
        {' '}{t('Trading fee: {fee}% per buy and sell.', { fee: s.fee })}
        {' '}{t('{fund}\'s {er}% yearly fee is already in its price.', { fund, er: (ix.funds[s.L].fee * 100).toFixed(2) })}
      </div>
    </div>
  );
}

/**
 * A month box that only applies a finished date. While a year is being typed the browser
 * reports in-between values (0002, 0020, 0201 …); applying those moved the range and
 * redrew the box under the cursor. A value inside min–max is applied at once; anything
 * else waits for Enter or leaving the box, then is pulled into range (or put back).
 */
function MonthInput({ value, min, max, onCommit, label }) {
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft(value), [value]);
  const whole = v => /^\d{4}-\d{2}$/.test(v);
  const finish = () => {
    if (whole(draft) && draft >= min && draft <= max) return;
    if (whole(draft) && +draft.slice(0, 4) >= 1900) onCommit(clampYm(draft, min, max));
    else setDraft(value);
  };
  return (
    <input type="month" value={draft} min={min} max={max} aria-label={label}
      onChange={e => { const v = e.target.value; setDraft(v); if (whole(v) && v >= min && v <= max && v !== value) onCommit(v); }}
      onBlur={finish} onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.blur(); }} />
  );
}

/**
 * An amount box that keeps what you type: it can be emptied (counted as 0) and never shows
 * a leading zero ("05"), which a number input bound straight to a number does. Digits only;
 * shown with thousands separators.
 */
function AmountInput({ value, onChange, label }) {
  const fmt = v => (v ? Number(v).toLocaleString('en-US') : '');
  const [text, setText] = useState(fmt(value));
  // Follow changes made elsewhere (e.g. saved settings), but not while the box says the same.
  useEffect(() => { if ((Number(text.replace(/,/g, '')) || 0) !== (Number(value) || 0)) setText(fmt(value)); }, [value]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <input type="text" inputMode="numeric" value={text} placeholder="0" aria-label={label}
      onChange={e => {
        const digits = e.target.value.replace(/[^0-9]/g, '').replace(/^0+(?=\d)/, '').slice(0, 13);
        setText(digits ? Number(digits).toLocaleString('en-US') : '');
        onChange(Number(digits) || 0);
      }} />
  );
}

// ---- 1. how each fund earns and loses as the market turns ---------------------------------
function MarketPanel({ market, segs, ix, s, win, range, onRange, onScale }) {
  const log = s.idxScale !== 'nominal'; // the scale of Growth of 1 and the index bar
  const chosen = s.L, w = s.share / 100;
  const m = market;
  const [ra, rb] = win; // the date range, as day indices
  // The bull and bear markets inside the range; one cut by the range's start or end is
  // measured from or to that edge and marked "…".
  const phases = useMemo(() => segs
    .filter(g => g.b > ra && g.a < rb)
    .map(g => ({ kind: g.kind, a: Math.max(g.a, ra), b: Math.min(g.b, rb), cutStart: g.a < ra, cutEnd: g.b > rb || g.open }))
    .filter(g => g.b - g.a >= 10 || !(g.cutStart || g.cutEnd)), [segs, ra, rb]); // drop slivers the range cuts to under two weeks
  const [view, setView] = useState(null); // index into phases, or null = the whole range (reset with the range: keyed)
  const seg = view != null ? phases[view] : null;
  // Zoom on a phase with a little of what came before and after.
  const pad = seg ? Math.max(20, Math.round((seg.b - seg.a) * 0.15)) : 0;
  const a = seg ? Math.max(0, seg.a - pad) : ra, b = seg ? Math.min(m.n - 1, seg.b + pad) : rb;
  const bounds = phases.flatMap(g => [g.a, g.b]);
  const mix = useMemo(() => mixPath(m, chosen, w, s.period, ra), [m, chosen, w, s.period, ra]);
  const mixName = t('Your mix ({share}% {fund}, {period})', { share: s.share, fund: ix.funds[chosen].ticker, period: t(PERIODS.find(p => p[0] === s.period)[1]).toLowerCase() });

  const data = useMemo(() => sampleDays(a, b, 1200, bounds).map(i => ({
    d: m.d[i],
    1: Math.max(m.nav[1][i] / m.nav[1][a], FLOOR),
    2: Math.max(m.nav[2][i] / m.nav[2][a], FLOOR),
    3: Math.max(m.nav[3][i] / m.nav[3][a], FLOOR),
    mix: Math.max(mix[i] / mix[a], FLOOR),
  })), [m, a, b, mix]); // eslint-disable-line react-hooks/exhaustive-deps

  const rows = phases.map((g, k) => {
    const mult = L => (L === 'mix' ? mix[g.b] / mix[g.a] : m.nav[L][g.b] / m.nav[L][g.a]);
    return {
      k, kind: g.kind, open: g.cutStart || g.cutEnd,
      label: `${g.cutStart ? '… ' : ''}${span(m, g)}${g.cutEnd ? ' …' : ''}`,
      v1: Math.log10(Math.max(mult(1), FLOOR)), v2: Math.log10(Math.max(mult(2), FLOOR)), v3: Math.log10(Math.max(mult(3), FLOOR)),
      vmix: Math.log10(Math.max(mult('mix'), FLOOR)),
      m1: mult(1), m2: mult(2), m3: mult(3), mmix: mult('mix'),
    };
  });
  const typical = kind => {
    const r = rows.filter(x => x.kind === kind && !x.open);
    const med = key => { const xs = r.map(x => x[key]).sort((p, q) => p - q); return xs.length ? xs[Math.floor((xs.length - 1) / 2)] : null; };
    return { n: r.length, m1: med('m1'), m2: med('m2'), m3: med('m3'), mmix: med('mmix') };
  };
  const bear = typical('bear'), bull = typical('bull');
  const worst = rows.reduce((w, x) => (x.kind === 'bear' && (!w || x.m1 < w.m1) ? x : w), null);
  const maxLog = Math.max(1, Math.ceil(Math.max(0, ...rows.map(x => Math.max(x.v3, x.vmix)))));
  const ticks = []; for (let v = -3; v <= maxLog; v++) ticks.push(v);

  return (
    <div className="panel">
      <div className="lab-head">
        <h2 style={{ margin: 0 }}>{t('How 1×, 2× and 3× funds earn and lose as the market turns')}</h2>
        {seg && <button className="btn ghost" onClick={() => setView(null)}>{t('Back to your date range')}</button>}
      </div>
      <p className="lab-note">
        {isKo()
          ? <>레버리지 펀드는 <strong>매일</strong> 지수 등락의 2배·3배를 냅니다. 상승장에서는 3배를 훨씬 넘게 벌지만, 하락장에서는 지수보다 훨씬 깊이 빠지고 <em>회복하려면 더 크게 올라야</em> 합니다(−90%는 +900%가 필요). 빨간 구간은 하락장(고점 대비 −20% 이상), 나머지는 상승장입니다. 아래 막대를 누르면 그 구간을 확대합니다.</>
          : <>A leveraged fund delivers 2× or 3× the index's move <strong>each day</strong>. In bull markets that compounds to far more than 3× the gain; in bear markets it falls much deeper than the index, and <em>climbing back takes a much bigger rise</em> (−90% needs +900%). Red bands are bear markets (a fall of 20%+ from a peak); the rest are bull markets. Click a bar below to zoom into that phase.</>}
      </p>

      <div className="lab-chips">
        {worst && (
          <div className="lab-chip bad">
            <span>{t('Worst bear market')} · {worst.label}</span>
            <strong>{t('Index')} {fmtPct(worst.m1 - 1)} · 2× {fmtPct(worst.m2 - 1)} · 3× {fmtPct(worst.m3 - 1)}</strong>
            <em>{t('Your mix')} {fmtPct(worst.mmix - 1)}</em>
          </div>
        )}
        {bear.n > 0 && (
          <div className="lab-chip bad">
            <span>{t('Median bear market ({n})', { n: bear.n })}</span>
            <strong>{t('Index')} {fmtPct(bear.m1 - 1)} · 2× {fmtPct(bear.m2 - 1)} · 3× {fmtPct(bear.m3 - 1)}</strong>
            <em>{t('Your mix')} {fmtPct(bear.mmix - 1)}</em>
          </div>
        )}
        {bull.n > 0 && (
          <div className="lab-chip good">
            <span>{t('Median bull market ({n})', { n: bull.n })}</span>
            <strong>{t('Index')} {fmtPct(bull.m1 - 1)} · 2× {fmtPct(bull.m2 - 1)} · 3× {fmtPct(bull.m3 - 1)}</strong>
            <em>{t('Your mix')} {fmtPct(bull.mmix - 1)}</em>
          </div>
        )}
      </div>

      <p className="lab-note">{t('The orange line and bars are your mix: 1 invested once in the chosen fund and cash, reset to your split at each rebalance. It follows the leverage, fund share and rebalance settings. This section covers your date range; the amounts only apply to the plan sections below.')} {t('It is before tax and trading fees; the funds\' yearly fees are included.')}</p>
      {/* One scale switch for the Growth of 1 chart and the index bar under it. */}
      <div className="lab-scale-row">
        <span>{t('Scale')}</span>
        <Seg value={log ? 'log' : 'nominal'} onChange={onScale}
          options={[['log', t('Log scale'), t('Equal percentage moves look the same size, so early years stay readable')],
            ['nominal', t('Nominal scale'), t('Values as they are, evenly spaced: recent years dominate')]]} />
      </div>
      <h3 className="lab-sub">{seg ? t('Growth of 1 during {span}', { span: rows[view].label })
        : log ? t('Growth of 1 from {from} to {to} (log scale)', { from: ym(m.d[ra]), to: ym(m.d[rb]) })
          : t('Growth of 1 from {from} to {to} (nominal scale)', { from: ym(m.d[ra]), to: ym(m.d[rb]) })}</h3>
      <Legend items={[[1, `1× ${ix.funds[1].ticker}`], [2, `2× ${ix.funds[2].ticker}`], [3, `3× ${ix.funds[3].ticker}`], ['var(--lab-mix)', mixName]]} />
      <div style={{ width: '100%', height: 340 }}>
        <ResponsiveContainer>
          <LineChart data={data} margin={{ top: 6, right: 12, bottom: 0, left: 0 }}>
            <CartesianGrid stroke="var(--border)" strokeDasharray="3 3" />
            {segs.filter(g => g.kind === 'bear' && g.b >= a && g.a <= b).map(g => (
              <ReferenceArea key={g.a} x1={m.d[Math.max(g.a, a)]} x2={m.d[Math.min(g.b, b)]} fill="var(--red)" fillOpacity={0.1} stroke="none" ifOverflow="hidden" />
            ))}
            <XAxis dataKey="d" stroke="var(--text-dim)" fontSize={11} minTickGap={48} tickFormatter={d => (b - a > 750 ? d.slice(0, 4) : d.slice(0, 7))} />
            <YAxis key={log ? 'log' : 'nominal'} scale={log ? 'log' : 'linear'} domain={log ? ['auto', 'auto'] : [0, 'auto']} allowDataOverflow stroke="var(--text-dim)" fontSize={11} width={56} tickFormatter={fmtX} />
            <ReferenceLine y={1} stroke="var(--text-dim)" strokeDasharray="2 4" />
            <Tooltip contentStyle={{ background: 'var(--panel)', border: '1px solid var(--border)' }} itemSorter={byValue}
              formatter={(v, k) => [`${fmtX(v)} (${fmtPct(v - 1)})`, k === 'mix' ? mixName : `${k}× ${ix.funds[k].ticker}`]} />
            {[1, 2, 3].map(L => <Line key={L} dataKey={String(L)} stroke={LEV_COLOR[L]} dot={false} strokeWidth={1.4} strokeOpacity={L === 1 || L === chosen ? 0.9 : 0.45} isAnimationActive={false} />)}
            <Line dataKey="mix" stroke="var(--lab-mix)" dot={false} strokeWidth={2.6} isAnimationActive={false} />
          </LineChart>
        </ResponsiveContainer>
      </div>
      <RangeBar market={m} ix={ix} range={range} onRange={onRange} log={log} />

      <h3 className="lab-sub">{t('Each bull and bear market in your date range: what 1 became')}</h3>
      <p className="lab-note">{t('Bars grow right for a gain and left for a loss, on a log scale: one step is ×10. Bear-market rows are red; "…" marks a phase cut short by your dates.')}</p>
      <div className="lab-phases">
        <ResizableHeight id="phases" base={rows.length * 52 + 40}>{() => (
          <ResponsiveContainer>
            <BarChart data={rows} layout="vertical" margin={{ top: 4, right: 70, bottom: 4, left: 4 }} barCategoryGap={6}
              onClick={e => { if (e?.activeTooltipIndex != null) setView(Number(e.activeTooltipIndex)); }}>
              <CartesianGrid stroke="var(--border)" strokeDasharray="3 3" horizontal={false} />
              <XAxis type="number" domain={[-3, maxLog]} ticks={ticks} tickFormatter={v => fmtX(10 ** v)} stroke="var(--text-dim)" fontSize={11} />
              <YAxis type="category" dataKey="label" width={150} interval={0} tick={<PhaseTick rows={rows} />} />
              <ReferenceLine x={0} stroke="var(--text-dim)" />
              <Tooltip cursor={{ fill: 'var(--hover)' }} contentStyle={{ background: 'var(--panel)', border: '1px solid var(--border)' }} itemSorter={byValue}
                formatter={(v, k, p) => { const L = k.slice(1); const mult = p.payload[`m${L}`]; return [`${fmtPct(mult - 1)} (${fmtX(mult)})`, L === 'mix' ? mixName : `${L}× ${ix.funds[L].ticker}`]; }} />
              {[1, 2, 3].map(L => (
                <Bar key={L} dataKey={`v${L}`} fill={LEV_COLOR[L]} isAnimationActive={false} style={{ cursor: 'pointer' }}>
                  {rows.map(r => <Cell key={r.k} fillOpacity={view == null || view === r.k ? 1 : 0.35} />)}
                  {L === 3 && <LabelList dataKey="m3" position="right" fontSize={10} fill="var(--text-dim)" formatter={x => fmtPct(x - 1)} />}
                </Bar>
              ))}
              <Bar dataKey="vmix" fill="var(--lab-mix)" isAnimationActive={false} style={{ cursor: 'pointer' }}>
                {rows.map(r => <Cell key={r.k} fillOpacity={view == null || view === r.k ? 1 : 0.35} />)}
                <LabelList dataKey="mmix" position="right" fontSize={10} fill="var(--lab-mix)" formatter={x => fmtPct(x - 1)} />
              </Bar>
            </BarChart>
          </ResponsiveContainer>
        )}</ResizableHeight>
      </div>
    </div>
  );
}

/**
 * The whole history of the index as a small chart with the date range as a window over it.
 * Drag a handle or the window itself; the range changes when the drag ends (snapped to
 * months, at least MIN_MONTHS long), and the card's date range follows.
 */
// The index each choice follows, by its proper name (the buttons say "Semiconductors").
const INDEX_NAME = { '^NDX': 'Nasdaq-100', '^SOX': 'PHLX Semiconductor', '^GSPC': 'S&P 500' };

function RangeBar({ market, ix, range, onRange, log }) {
  const index = INDEX_NAME[ix.symbol] || t(ix.label);
  const m = market;
  const months = useMemo(() => {
    const out = [];
    for (let i = 0; i < m.n; i++) if (m.monthStart[i]) out.push({ m: ym(m.d[i]), v: m.idx[i] });
    return out;
  }, [m]);
  const si = Math.max(0, months.findIndex(x => x.m === range.start));
  const ei = Math.max(si, months.findIndex(x => x.m === range.end) < 0 ? months.length - 1 : months.findIndex(x => x.m === range.end));
  const last = months.length - 1;
  const wide = ei - si >= 0.08 * last, atEnd = ei >= last - 0.06 * last;
  const dateLayout = wide ? ' flip-end' : atEnd ? ' flip-end shift-start' : '';
  const commit = ({ startIndex, endIndex }) => {
    let a = startIndex, b = endIndex;
    if (b - a < MIN_MONTHS - 1) { if (a + MIN_MONTHS - 1 <= months.length - 1) b = a + MIN_MONTHS - 1; else a = b - (MIN_MONTHS - 1); }
    if (a !== si || b !== ei) onRange(months[Math.max(0, a)].m, months[b].m);
  };
  return (
    // Where the date labels go (see .flip-end in styles.css): the end date inside a window wide
    // enough to hold it; in a narrow window at the right edge, inside too, with the start date
    // moved further left so the two don't collide; elsewhere both outside, beside the handles.
    <div className={`lab-rangebar${dateLayout}`}>
      {/* Drag the grip under it to make it up to 2× taller. Its scale follows the switch above Growth of 1. */}
      <ResizableHeight id="index-range" base={74}>{h => (<>
        {/* Says what the small chart is: the index, not the 1× fund drawn above. */}
        <span className="lab-rangebar-label">{log
          ? t('{index} index ({symbol}) · not a fund · monthly, log scale', { index, symbol: ix.symbol })
          : t('{index} index ({symbol}) · not a fund · monthly, nominal scale', { index, symbol: ix.symbol })}</span>
        <ResponsiveContainer>
          {/* Same plot edges as Growth of 1 above (its 56px axis on the left, 12px on the
              right), so the window lines up with the chart it sets the dates of. */}
          <LineChart data={months} margin={{ top: 0, right: 12, bottom: 0, left: 56 }}>
            <XAxis dataKey="m" hide />
            {/* Remounted when the range changes elsewhere, so the window always shows the card's dates. */}
            <Brush key={`${si}-${ei}-${months.length}-${log ? 'log' : 'nominal'}`} dataKey="m" height={h - 4} startIndex={si} endIndex={ei}
              travellerWidth={10} stroke="var(--accent)" fill="var(--panel-2)" tickFormatter={x => x} alwaysShowText
              leaveTimeOut={600000} onDragEnd={commit}>
              <AreaChart data={months}>
                <YAxis hide scale={log ? 'log' : 'linear'} domain={log ? ['auto', 'auto'] : [0, 'auto']} />
                <Area dataKey="v" stroke="var(--lab-1x)" fill="var(--lab-1x)" fillOpacity={0.25} isAnimationActive={false} />
              </AreaChart>
            </Brush>
          </LineChart>
        </ResponsiveContainer>
      </>)}</ResizableHeight>
      <p className="lab-note">{t('The small chart is the {index} index itself ({symbol}): its price only, without the dividends and fees in the {fund} line above, one point a month on {scale}. Drag the handles, or the window between them, to change the date range ({first} to {last} available).', { index, symbol: ix.symbol, fund: ix.funds[1].ticker, scale: log ? t('a log scale') : t('a nominal scale'), first: months[0]?.m, last: months.at(-1)?.m })}</p>
    </div>
  );
}

function PhaseTick({ x, y, payload, rows }) {
  const r = rows.find(q => q.label === payload.value);
  const bear = r?.kind === 'bear';
  return (
    <text x={x} y={y} dy={4} textAnchor="end" fontSize={11} fill={bear ? 'var(--red)' : 'var(--green)'}>
      {bear ? '▼ ' : '▲ '}{payload.value}
    </text>
  );
}

function Legend({ items }) {
  return (
    <div className="lab-legend">
      {items.map(([k, label, dash]) => (
        <span key={label}><i style={{ background: typeof k === 'number' ? LEV_COLOR[k] : k, ...(dash ? { height: 0, borderTop: `2px ${dash === 'dot' ? 'dotted' : 'dashed'} ${k}` } : {}) }} />{label}</span>
      ))}
    </div>
  );
}

// ---- 2. one start date: the plan over time -----------------------------------------------
function PlanPanel({ market, segs, win, range, moveStart, s, plan, fund, bench }) {
  const m = market;
  const [a, b] = win;
  const wins = [win];
  const money = v => fmtMoney(v, s.ccy);
  const runs = useMemo(() => (!wins.length ? null : {
    plan: runPlan(m, a, b, { ...plan, real: REAL_RATE, path: true }),
    all: runPlan(m, a, b, { L: plan.L, w: 1, period: 'none', initial: plan.initial, amount: plan.amount, fee: plan.fee, tax: plan.tax, path: true }),
    one: runPlan(m, a, b, { L: 1, w: 1, period: 'none', initial: plan.initial, amount: plan.amount, fee: plan.fee, tax: plan.tax, path: true }),
  }), [m, a, b, plan.L, plan.w, plan.period, plan.initial, plan.amount, ...costDeps(plan)]); // eslint-disable-line react-hooks/exhaustive-deps

  const data = useMemo(() => {
    if (!runs) return [];
    const trades = new Map(runs.plan.trades.map(x => [x.i, x.amount]));
    return runs.plan.points.map((p, j) => ({
      d: m.d[p.i], fund: p.fund, cash: p.cash, paid: p.paid, base: p.base,
      all: runs.all.points[j]?.fund, one: runs.one.points[j]?.fund,
      buy: trades.get(p.i) > 0 ? trades.get(p.i) : null, sell: trades.get(p.i) < 0 ? trades.get(p.i) : null,
    }));
  }, [runs, m]);
  if (!runs) return null;
  const snap = i => { const p = runs.plan.points.find(q => q.i >= i) || runs.plan.points.at(-1); return m.d[p.i]; };
  const bears = segs.filter(g => g.kind === 'bear' && g.b >= a && g.a <= b);
  const bought = runs.plan.trades.filter(x => x.amount > 0).reduce((x, y) => x + y.amount, 0);
  const sold = -runs.plan.trades.filter(x => x.amount < 0).reduce((x, y) => x + y.amount, 0);

  // Presets move the start and keep the length of the range.
  const latest = ymAdd(range.last, -(range.months - 1));
  const presets = [['2000-01', 'Before the dot-com crash'], ['2007-10', 'Before 2008'], ['2010-01', '2010'], [latest, 'Latest possible']]
    .filter(([d]) => d >= range.first && d <= latest);
  const label = `${s.share}% ${fund}`;
  const costly = !!plan.tax || plan.fee > 0;

  return (
    <div className="panel">
      <div className="lab-head">
        <h2 style={{ margin: 0 }}>{t('Your plan from one start date')}</h2>
        <div className="lab-seg">
          {presets.map(([d, l]) => <button key={l} className={`btn ${range.start === d ? '' : 'ghost'}`} onClick={() => moveStart(d)}>{t(l)}</button>)}
        </div>
      </div>
      <p className="lab-note">
        {t('{plan} from {from} to {to}: {paid} invested in total. Red bands are bear markets.', { plan: planText(s), from: ym(m.d[a]), to: ym(m.d[b]), paid: money(runs.plan.paid) })}
        {runs.plan.baseFinal != null && ` ${t('The dotted baseline ends at {base}: what that money would have grown to at US inflation plus {r}% a year.', { base: money(runs.plan.baseFinal), r: REAL_RATE * 100 })}`}
      </p>

      <table className="lab-table">
        <thead><tr><th /><th>{costly ? t('Value at the end, after selling') : t('Value at the end')}</th><th>{t('Per year')}</th>{costly && <th>{t('Tax paid')}</th>}{costly && <th>{t('Trading fees')}</th>}<th>{t('Worst drop')}</th><th>{t('Lowest point')}</th></tr></thead>
        <tbody>
          {[['plan', t('Your plan: {label}, rebalanced {period}', { label, period: t(PERIODS.find(p => p[0] === s.period)[1]).toLowerCase() }), 'var(--lab-mix)'],
            ['all', t('All in {fund}', { fund }), 'var(--lab-3x)'],
            ['one', t('All in {fund} (no leverage)', { fund: bench }), 'var(--lab-1x)']].map(([key, name, color]) => {
            const r = runs[key];
            return (
              <tr key={key}>
                <td><i className="lab-dot" style={{ background: color }} />{name}</td>
                <td><strong className={r.multiple >= 1 ? 'up' : 'down'}>{money(r.final)}</strong> <small>{fmtX(r.multiple)}</small></td>
                <td className={r.irr >= 0 ? 'up' : 'down'}>{fmtPct(r.irr, 1)}</td>
                {costly && (
                  <td>{money(r.taxPaid + r.taxAtEnd)}
                    {r.taxPaid + r.taxAtEnd > 0 && <small className="lab-x">{t('{during} during · {end} at the end', { during: money(r.taxPaid), end: money(r.taxAtEnd) })}</small>}
                  </td>
                )}
                {costly && <td>{money(r.feesPaid)}</td>}
                <td className="down">{fmtPct(r.maxDD)}</td>
                <td><small>{t('{pct} of what was paid in', { pct: fmtPct(r.worstVsPaid, r.worstVsPaid < 0.01 ? 2 : 0).replace('+', '') })}</small></td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {costly && <p className="lab-note">{t('The value at the end is what you would keep after selling everything on the last day: less the trading fee on that sale and the tax on that year\'s gains (plus any tax still owed for the year before). The chart shows the holdings before that sale, after the taxes paid along the way.')}</p>}

      <Legend items={[['var(--lab-mix)', t('Plan: in the fund')], ['var(--lab-cash)', t('Plan: cash')], ['var(--lab-3x)', t('All in {fund}', { fund })], ['var(--lab-1x)', t('All in {fund} (no leverage)', { fund: bench })], ['var(--text-dim)', t('Paid in'), true], ...(runs.plan.baseFinal != null ? [['var(--lab-base)', t('Baseline: paid in + inflation + {r}%', { r: REAL_RATE * 100 }), 'dot']] : [])]} />
      <ResizableHeight id="plan" base={320}>{() => (
        <ResponsiveContainer>
          <ComposedChart data={data} syncId="lab-plan" margin={{ top: 6, right: 12, bottom: 0, left: 0 }}>
            <CartesianGrid stroke="var(--border)" strokeDasharray="3 3" />
            {bears.map(g => <ReferenceArea key={g.a} x1={snap(Math.max(g.a, a))} x2={snap(Math.min(g.b, b))} fill="var(--red)" fillOpacity={0.1} stroke="none" />)}
            <XAxis dataKey="d" stroke="var(--text-dim)" fontSize={11} minTickGap={48} tickFormatter={d => d.slice(0, 7)} />
            <YAxis stroke="var(--text-dim)" fontSize={11} width={64} tickFormatter={money} />
            <Tooltip contentStyle={{ background: 'var(--panel)', border: '1px solid var(--border)' }} content={<PlanTip money={money} fund={fund} bench={bench} />} />
            <Area dataKey="cash" stackId="p" stroke="none" fill="var(--lab-cash)" fillOpacity={0.55} isAnimationActive={false} />
            <Area dataKey="fund" stackId="p" stroke="var(--lab-mix)" fill="var(--lab-mix)" fillOpacity={0.35} isAnimationActive={false} />
            <Line dataKey="all" stroke="var(--lab-3x)" dot={false} strokeWidth={1.4} isAnimationActive={false} />
            <Line dataKey="one" stroke="var(--lab-1x)" dot={false} strokeWidth={1.4} isAnimationActive={false} />
            <Line dataKey="paid" stroke="var(--text-dim)" strokeDasharray="4 4" dot={false} strokeWidth={1.2} isAnimationActive={false} />
            {/* The baseline: what was paid in, grown with prices plus REAL_RATE. */}
            <Line dataKey="base" stroke="var(--lab-base)" strokeDasharray="1 3" strokeLinecap="round" dot={false} strokeWidth={2} isAnimationActive={false} />
          </ComposedChart>
        </ResponsiveContainer>
      )}</ResizableHeight>
      <PlanMood market={m} a={a} b={b} plan={plan} s={s} fund={fund} bench={bench} money={money} rows={runs.plan.points} />

      {s.period !== 'none' && s.share < 100 && (
        <>
          <h3 className="lab-sub">{t('Rebalancing: cash put into the fund after falls, and taken back out after rises')}</h3>
          <p className="lab-note">{t('Bought {fund} with cash: {bought} in total · sold {fund} back into cash: {sold} in total.', { fund, bought: money(bought), sold: money(sold) })}</p>
          <ResizableHeight id="rebalancing" base={130}>{() => (
            <ResponsiveContainer>
              <BarChart data={data} syncId="lab-plan" margin={{ top: 4, right: 12, bottom: 0, left: 0 }} stackOffset="sign">
                <CartesianGrid stroke="var(--border)" strokeDasharray="3 3" />
                {bears.map(g => <ReferenceArea key={g.a} x1={snap(Math.max(g.a, a))} x2={snap(Math.min(g.b, b))} fill="var(--red)" fillOpacity={0.1} stroke="none" />)}
                <XAxis dataKey="d" stroke="var(--text-dim)" fontSize={11} minTickGap={48} tickFormatter={d => d.slice(0, 7)} />
                <YAxis stroke="var(--text-dim)" fontSize={11} width={64} tickFormatter={money} />
                <ReferenceLine y={0} stroke="var(--text-dim)" />
                <Tooltip contentStyle={{ background: 'var(--panel)', border: '1px solid var(--border)' }}
                  formatter={(v, k) => [money(Math.abs(v)), k === 'buy' ? t('Bought {fund} with cash', { fund }) : t('Sold {fund} into cash', { fund })]} />
                <Bar dataKey="buy" stackId="t" fill="var(--lab-mix)" barSize={4} isAnimationActive={false} />
                <Bar dataKey="sell" stackId="t" fill="var(--lab-cash)" barSize={4} isAnimationActive={false} />
              </BarChart>
            </ResponsiveContainer>
          )}</ResizableHeight>
        </>
      )}
    </div>
  );
}

// Tooltip rows, the one that earned most first.
const byValue = item => -(Number(item.value) || 0);

function PlanTip({ active, payload, label, money, fund, bench }) {
  if (!active || !payload?.length) return null;
  const p = payload[0].payload;
  return (
    <div className="lab-tip">
      <div>{label}</div>
      {[
        [p.fund + p.cash, <div key="plan"><strong>{t('Plan')}: {money(p.fund + p.cash)}</strong> <small>({t('{fund} {a} · cash {b}', { fund, a: money(p.fund), b: money(p.cash) })})</small></div>],
        [p.all, <div key="all" style={{ color: 'var(--lab-3x)' }}>{t('All in {fund}', { fund })}: {money(p.all)}</div>],
        [p.one, <div key="one" style={{ color: 'var(--lab-1x)' }}>{t('All in {fund} (no leverage)', { fund: bench })}: {money(p.one)}</div>],
      ].sort((x, y) => y[0] - x[0]).map(x => x[1])}
      <div style={{ color: 'var(--text-dim)' }}>{t('Paid in')}: {money(p.paid)}</div>
      {p.base != null && <div style={{ color: 'var(--lab-base)' }}>{t('Baseline: paid in + inflation + {r}%', { r: REAL_RATE * 100 })}: {money(p.base)}</div>}
    </div>
  );
}

// ---- 3. every start month --------------------------------------------------------------------
function AllStartsPanel({ market, wins, range, moveStart, s, plan, fund, bench }) {
  const m = market;
  const { value, busy } = useLater(() => {
    const go = o => wins.map(([a, b]) => runPlan(m, a, b, o));
    // Each run also carries its start month's baseline (the same savings grown with prices plus REAL_RATE).
    const money = { initial: plan.initial, amount: plan.amount, fee: plan.fee, tax: plan.tax, real: REAL_RATE };
    return { plan: go({ ...plan, real: REAL_RATE }), all: go({ L: plan.L, w: 1, period: 'none', ...money }), one: go({ L: 1, w: 1, period: 'none', ...money }) };
  }, [m, wins, plan.L, plan.w, plan.period, plan.initial, plan.amount, ...costDeps(plan)]);
  if (!wins.length) return null;
  // Every window invests the same amounts, so each result is shown as money: final value =
  // multiple × money invested.
  const paid = totalPaid(s, range.months);
  const length = fmtLength(range.months);
  const money = v => fmtMoney(v, s.ccy);
  const data = value ? wins.map(([a], k) => ({
    d: ym(m.d[a]),
    plan: Math.max(value.plan[k].multiple, FLOOR) * paid, all: Math.max(value.all[k].multiple, FLOOR) * paid, one: Math.max(value.one[k].multiple, FLOOR) * paid,
    base: value.plan[k].baseFinal != null ? (value.plan[k].baseFinal / value.plan[k].paid) * paid : null,
  })) : [];
  const sum = value ? { plan: summarize(value.plan), all: summarize(value.all), one: summarize(value.one) } : null;
  const label = `${s.share}% ${fund}`;
  const cell = x => <><strong>{money(x * paid)}</strong><small className="lab-x">{fmtX(x)}</small></>;

  return (
    <div className="panel">
      <div className="lab-head">
        <h2 style={{ margin: 0 }}>{t('Every start month: what {length} of investing became', { length })}</h2>
        {busy && <span className="lab-busy">{t('Calculating…')}</span>}
      </div>
      <p className="lab-note">{t('{plan} over {length}: {paid} invested. Each point is one start month and what that investment was worth at the end (the small × is the value ÷ money invested). Click a point to move your date range there.', { plan: planText(s), length, paid: money(paid) })}
        {' '}{t('The dotted line is each start month\'s baseline: the same savings grown with US inflation plus {r}% a year. It moves because inflation differed from one period to the next.', { r: REAL_RATE * 100 })}
        {wins.length < 36 ? ` ${t('Only {n} start months have {length} of history after them, so this comparison is thin.', { n: wins.length, length })}` : ''}</p>
      {sum && (
        <table className="lab-table">
          <thead><tr><th /><th>{t('Median')}</th><th>{t('Bad case (worst 10%)')}</th><th>{t('Worst')}</th><th>{t('Lost money')}</th><th title={t('Ended below the baseline: what you paid in, grown with US inflation plus {r}% a year', { r: REAL_RATE * 100 })}>{t('Below baseline')}</th><th>{t('Median worst drop')}</th></tr></thead>
          <tbody>
            {[['plan', t('Your plan: {label}', { label }), 'var(--lab-mix)'], ['all', t('All in {fund}', { fund }), 'var(--lab-3x)'], ['one', t('All in {fund} (no leverage)', { fund: bench }), 'var(--lab-1x)']].map(([key, name, color]) => (
              <tr key={key}>
                <td><i className="lab-dot" style={{ background: color }} />{name}</td>
                <td>{cell(sum[key].median)}</td>
                <td className={sum[key].p10 >= 1 ? 'up' : 'down'}>{cell(sum[key].p10)}</td>
                <td className={sum[key].worst >= 1 ? 'up' : 'down'}>{cell(sum[key].worst)}</td>
                <td className={sum[key].lossShare > 0.1 ? 'down' : ''}>{t('{pct} of start months', { pct: fmtPct(sum[key].lossShare).replace('+', '') })}</td>
                <td className={sum[key].belowBaseShare > 0.1 ? 'down' : ''}>{sum[key].belowBaseShare == null ? '–' : t('{pct} of start months', { pct: fmtPct(sum[key].belowBaseShare).replace('+', '') })}</td>
                <td className="down">{fmtPct(sum[key].medianDD)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <ResizableHeight id="every-start" base={300}>{() => (<div style={{ height: '100%', opacity: busy ? 0.5 : 1 }}>
        <ResponsiveContainer>
          <LineChart data={data} margin={{ top: 6, right: 12, bottom: 0, left: 0 }}
            onClick={e => { if (e?.activeLabel) moveStart(e.activeLabel); }}>
            <CartesianGrid stroke="var(--border)" strokeDasharray="3 3" />
            <XAxis dataKey="d" stroke="var(--text-dim)" fontSize={11} minTickGap={48} tickFormatter={d => d.slice(0, 4)} />
            <YAxis scale="log" domain={['auto', 'auto']} allowDataOverflow stroke="var(--text-dim)" fontSize={11} width={64} tickFormatter={money} />
            <ReferenceLine y={paid} stroke="var(--red)" strokeDasharray="4 4" label={{ value: t('paid in {amount}', { amount: money(paid) }), fill: 'var(--red)', fontSize: 10, position: 'insideBottomRight' }} />
            <ReferenceLine x={range.start} stroke="var(--text-dim)" />
            <Tooltip contentStyle={{ background: 'var(--panel)', border: '1px solid var(--border)' }} itemSorter={byValue}
              labelFormatter={d => t('Start {date}', { date: d })}
              formatter={(v, k) => [`${money(v)} (${fmtX(v / paid)})`, k === 'plan' ? t('Your plan: {label}', { label }) : k === 'all' ? t('All in {fund}', { fund }) : k === 'base' ? t('Baseline: paid in + inflation + {r}%', { r: REAL_RATE * 100 }) : t('All in {fund} (no leverage)', { fund: bench })]} />
            <Line dataKey="one" stroke="var(--lab-1x)" dot={false} strokeWidth={1.4} isAnimationActive={false} />
            <Line dataKey="all" stroke="var(--lab-3x)" dot={false} strokeWidth={1.4} isAnimationActive={false} />
            <Line dataKey="plan" stroke="var(--lab-mix)" dot={false} strokeWidth={2.2} isAnimationActive={false} style={{ cursor: 'pointer' }} />
            <Line dataKey="base" stroke="var(--lab-base)" strokeDasharray="1 3" strokeLinecap="round" dot={false} strokeWidth={2} isAnimationActive={false} />
          </LineChart>
        </ResponsiveContainer>
      </div>)}</ResizableHeight>
    </div>
  );
}

// ---- 4. how much to keep in cash -------------------------------------------------------------
function SplitPanel({ market, wins, range, s, set, plan, fund, bench }) {
  const m = market;
  const { value: fresh, stale, busy } = useLater(() => ({
    rows: SHARES.map(share => ({ share, ...summarize(wins.map(([a, b]) => runPlan(m, a, b, { L: s.L, w: share / 100, period: share === 100 ? 'none' : s.period, initial: plan.initial, amount: plan.amount, fee: plan.fee, tax: plan.tax, real: REAL_RATE }))) })),
    one: summarize(wins.map(([a, b]) => runPlan(m, a, b, { L: 1, w: 1, period: 'none', initial: plan.initial, amount: plan.amount, fee: plan.fee, tax: plan.tax, real: REAL_RATE }))),
  }), [m, wins, s.L, s.period, plan.initial, plan.amount, ...costDeps(plan)]);
  const value = fresh || stale;
  const paid = totalPaid(s, range.months);
  const money = v => fmtMoney(v, s.ccy);
  const data = value ? value.rows.map(r => ({ x: `${r.share}%`, share: r.share, median: r.median * paid, p10: r.p10 * paid, loss: r.lossShare * 100, short: r.belowBaseShare == null ? null : r.belowBaseShare * 100 })) : [];
  // The baseline depends only on the start months, not the split: one median line for all.
  const baseLine = value?.one?.medianBaseX != null ? value.one.medianBaseX * paid : null;
  const cell = x => <>{money(x * paid)}<small className="lab-x">{fmtX(x)}</small></>;
  const periodName = t(PERIODS.find(p => p[0] === s.period)[1]).toLowerCase();

  return (
    <div className="panel">
      <div className="lab-head">
        <h2 style={{ margin: 0 }}>{t('How much to keep in cash')}</h2>
        {busy && <span className="lab-busy">{t('Calculating…')}</span>}
      </div>
      <p className="lab-note">
        {t('Every start month again, for each share of {fund} (the rest in cash, rebalanced {period}), investing {plan} over {length} ({paid} in total). Bars: how often that lost money (red) and how often it ended below the baseline, the same savings grown with US inflation plus {r}% a year (blue). Lines: the median value at the end (half the start months ended higher, half lower), and a bad case (worst 10%). Dashed lines: {bench} with no leverage; dotted: the median baseline. Click a column to use that split.', { fund, period: periodName, length: fmtLength(range.months), bench, plan: planText(s), paid: money(paid), r: REAL_RATE * 100 })}
      </p>
      <Legend items={[['var(--accent)', t('Median')], ['var(--amber)', t('Bad case (worst 10%)')], ['var(--red)', t('Lost money (right axis)')], ['var(--lab-base)', t('Below baseline (right axis)')], ...(baseLine != null ? [['var(--lab-base)', t('Baseline (median)'), 'dot']] : [])]} />
      <ResizableHeight id="cash-share" base={300}>{() => (<div style={{ height: '100%', opacity: busy ? 0.5 : 1 }}>
        <ResponsiveContainer>
          <ComposedChart data={data} margin={{ top: 6, right: 12, bottom: 14, left: 0 }}
            onClick={e => { const p = e?.activePayload?.[0]?.payload; if (p) set({ share: p.share }); }}>
            <CartesianGrid stroke="var(--border)" strokeDasharray="3 3" />
            <XAxis dataKey="x" stroke="var(--text-dim)" fontSize={11} label={{ value: t('Share in {fund}', { fund }), position: 'insideBottom', offset: -2, fill: 'var(--text-dim)', fontSize: 11 }} height={36} />
            <YAxis yAxisId="x" stroke="var(--text-dim)" fontSize={11} width={64} tickFormatter={money} domain={[0, 'auto']} />
            <YAxis yAxisId="p" orientation="right" stroke="var(--text-dim)" fontSize={11} width={40} tickFormatter={v => `${v}%`} domain={[0, 'auto']} />
            <ReferenceLine yAxisId="x" x={`${s.share}%`} stroke="var(--text-dim)" />
            {value && <ReferenceLine yAxisId="x" y={value.one.median * paid} stroke="var(--accent)" strokeDasharray="4 4" />}
            {value && <ReferenceLine yAxisId="x" y={value.one.p10 * paid} stroke="var(--amber)" strokeDasharray="4 4" />}
            <ReferenceLine yAxisId="x" y={paid} stroke="var(--red)" strokeDasharray="2 4" label={{ value: t('paid in {amount}', { amount: money(paid) }), fill: 'var(--red)', fontSize: 10, position: 'insideTopLeft' }} />
            {baseLine != null && <ReferenceLine yAxisId="x" y={baseLine} stroke="var(--lab-base)" strokeDasharray="1 3" strokeWidth={2} label={{ value: t('baseline {amount} (median)', { amount: money(baseLine) }), fill: 'var(--lab-base)', fontSize: 10, position: 'insideTopLeft' }} />}
            <Tooltip contentStyle={{ background: 'var(--panel)', border: '1px solid var(--border)' }}
              labelFormatter={x => t('{share} in {fund}', { share: x, fund })}
              formatter={(v, k) => (k === 'loss' ? [`${v.toFixed(0)}%`, t('Lost money')] : k === 'short' ? [`${v.toFixed(0)}%`, t('Below baseline')] : [`${money(v)} (${fmtX(v / paid)})`, k === 'median' ? t('Median') : t('Bad case (worst 10%)')])} />
            <Bar yAxisId="p" dataKey="loss" fill="var(--red)" fillOpacity={0.35} isAnimationActive={false} style={{ cursor: 'pointer' }}>
              {data.map(r => <Cell key={r.share} fillOpacity={r.share === s.share ? 0.7 : 0.3} />)}
            </Bar>
            <Bar yAxisId="p" dataKey="short" fill="var(--lab-base)" isAnimationActive={false} style={{ cursor: 'pointer' }}>
              {data.map(r => <Cell key={r.share} fillOpacity={r.share === s.share ? 0.7 : 0.3} />)}
            </Bar>
            <Line yAxisId="x" dataKey="median" stroke="var(--accent)" strokeWidth={2} isAnimationActive={false} />
            <Line yAxisId="x" dataKey="p10" stroke="var(--amber)" strokeWidth={2} isAnimationActive={false} />
          </ComposedChart>
        </ResponsiveContainer>
      </div>)}</ResizableHeight>
      {value && (
        <table className="lab-table compact">
          <thead><tr><th>{t('In {fund}', { fund })}</th>{value.rows.map(r => <th key={r.share} className={r.share === s.share ? 'sel' : ''}>{r.share}%</th>)}<th>{bench}</th></tr></thead>
          <tbody>
            <tr><td>{t('Median')}</td>{value.rows.map(r => <td key={r.share} className={r.share === s.share ? 'sel' : ''}>{cell(r.median)}</td>)}<td>{cell(value.one.median)}</td></tr>
            <tr><td>{t('Bad case (worst 10%)')}</td>{value.rows.map(r => <td key={r.share} className={`${r.p10 >= 1 ? 'up' : 'down'}${r.share === s.share ? ' sel' : ''}`}>{cell(r.p10)}</td>)}<td className={value.one.p10 >= 1 ? 'up' : 'down'}>{cell(value.one.p10)}</td></tr>
            <tr><td>{t('Lost money')}</td>{value.rows.map(r => <td key={r.share} className={r.share === s.share ? 'sel' : ''}>{fmtPct(r.lossShare).replace('+', '')}</td>)}<td>{fmtPct(value.one.lossShare).replace('+', '')}</td></tr>
            {value.one.belowBaseShare != null && (
              <tr><td>{t('Below baseline')}</td>{value.rows.map(r => <td key={r.share} className={r.share === s.share ? 'sel' : ''}>{fmtPct(r.belowBaseShare).replace('+', '')}</td>)}<td>{fmtPct(value.one.belowBaseShare).replace('+', '')}</td></tr>
            )}
            <tr><td>{t('Median worst drop')}</td>{value.rows.map(r => <td key={r.share} className={`down${r.share === s.share ? ' sel' : ''}`}>{fmtPct(r.medianDD)}</td>)}<td className="down">{fmtPct(value.one.medianDD)}</td></tr>
          </tbody>
        </table>
      )}
    </div>
  );
}

// ---- 5. how the simulation works -------------------------------------------------------------
function AboutPanel({ hist, market, ix }) {
  const m = market;
  const rows = [1, 2, 3].map(L => {
    const f = ix.funds[L], real = hist.series[f.ticker];
    if (!real?.length) return { L, ticker: f.ticker };
    const from = real[0][0], to = real.at(-1)[0];
    return { L, ticker: f.ticker, from, sim: growthStats(m.d, m.nav[L], from, to), real: growthStats(real.map(x => x[0]), real.map(x => x[1]), from, to) };
  });
  return (
    <div className="panel">
      <h2>{t('How the simulation works')}</h2>
      <div className="lab-about">
        {isKo() ? (
          <ul>
            <li>펀드 일간 수익률 = 레버리지 × (지수 등락 + 배당) − (레버리지 − 1) × 단기국채 금리 − 운용보수. 앞의 금리 항이 레버리지를 위한 차입 비용입니다.</li>
            <li>배당 수익률({t(ix.label)} 연 {(ix.div * 100).toFixed(1)}%)은 실제 펀드 출시 이후 수익률에 맞도록 정했습니다. 아래 표가 출시 이후 시뮬레이션과 실제의 차이입니다.</li>
            <li>현금은 미국 3개월 국채 금리(FRED DTB3)로 불어납니다(SGOV와 비슷). 매달 첫 거래일에 적립하고, 리밸런싱은 각 기간의 첫 거래일에 합니다.</li>
            <li><strong>세금(켜면):</strong> 해외주식 양도소득세. 매년 매도 차익에서 같은 해 손실과 기본공제 250만 원을 뺀 금액의 22%(지방세 포함)를 다음 해 5월에 현금에서 냅니다(현금이 모자라면 펀드를 팝니다). 손실은 다음 해로 넘어가지 않고, 취득가는 평균 단가로 계산합니다. 리밸런싱 매도는 해마다 세금을 내고, 한 번도 팔지 않는 "전부 투자"는 끝에 모두 팔 때 한 번 냅니다. 이 계획이 그해 유일한 해외주식 매도라고 가정합니다(다른 매도가 있으면 공제를 나눠 씁니다).</li>
            <li><strong>매매 수수료:</strong> 적립·리밸런싱·마지막 매도 때마다 펀드를 사고팔 때 증권사 수수료를 뗍니다. 수수료는 취득가에 포함되어 차익을 줄입니다. 펀드 자체의 연 운용보수(TQQQ 0.84% 등)는 위 공식에 이미 들어 있습니다.</li>
            <li><strong>포함하지 않은 것:</strong> 환율 변동(실제 세금은 원화 차익으로 계산하므로 환율이 오르면 세금도 늘어납니다. 달러 금액일 때 공제는 최근 환율로 환산), 환전 수수료, 배당과 현금 이자에 붙는 15% 원천징수, 펀드 청산 위험.</li>
            <li>시작 월이 서로 겹치고 큰 폭락은 몇 번뿐이라, "손실 비율"은 확률이 아니라 과거의 기록입니다. 앞으로의 폭락은 더 클 수 있습니다.</li>
            <li>과거 백테스트 결과이며 투자 조언이 아닙니다.</li>
          </ul>
        ) : (
          <ul>
            <li>Daily fund return = leverage × (index move + dividends) − (leverage − 1) × T-bill rate − fee. The T-bill term is the cost of the borrowing behind the leverage.</li>
            <li>The dividend yield ({t(ix.label)}: {(ix.div * 100).toFixed(1)}% a year) is set so the simulation matches the real funds since they launched — the table below shows how close it is.</li>
            <li>Cash grows at the 3-month US T-bill rate (FRED DTB3), like SGOV. Savings go in on each month's first trading day; rebalancing happens on the first trading day of each period.</li>
            <li><strong>Tax (when on):</strong> Korea's tax on overseas stock gains. Each year's gains from selling, less that year's losses and the ₩2.5M allowance, are taxed 22% (local tax included) and paid from cash the next May, selling some of the fund if cash runs short. Losses don't carry over to the next year; gains use the average cost. Rebalancing sells, so the plan pays tax most years; "all in" never sells until the end, so it pays once, when everything is sold. This assumes the plan is your only overseas sale that year (other sales would share the allowance).</li>
            <li><strong>Trading fee:</strong> the broker's commission on every buy and sell of the fund (each saving, each rebalance, and the final sale). It counts as part of the cost, so it lowers the taxable gain. The fund's own yearly fee (TQQQ 0.84% and so on) is already in the formula above.</li>
            <li><strong>Not included:</strong> exchange-rate moves (the real tax is on the gain in won, so a rising dollar raises it; with dollar amounts the allowance is converted at the latest rate), currency-exchange spreads, the 15% tax withheld from dividends and cash interest, and the risk of a fund closing.</li>
            <li>Start months overlap and there have only been a handful of big crashes, so "lost money" is a record of the past, not a probability. A future crash could be worse.</li>
            <li>These are historical backtests, not investment advice.</li>
          </ul>
        )}
      </div>
      <table className="lab-table">
        <thead><tr><th>{t('Fund')}</th><th>{t('Since')}</th><th>{t('Simulated: per year · worst drop')}</th><th>{t('Real fund: per year · worst drop')}</th></tr></thead>
        <tbody>
          {rows.map(r => (
            <tr key={r.L}>
              <td><i className="lab-dot" style={{ background: LEV_COLOR[r.L] }} />{r.L}× {r.ticker}</td>
              <td>{r.from || '–'}</td>
              <td>{r.sim ? `${fmtPct(r.sim.cagr, 1)} · ${fmtPct(r.sim.maxDD)}` : '–'}</td>
              <td>{r.real ? `${fmtPct(r.real.cagr, 1)} · ${fmtPct(r.real.maxDD)}` : '–'}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {ix === INDEXES.sox && <p className="lab-note">{t('The real 2× semiconductor fund (ProShares Ultra Semiconductors, ticker USD) follows a different index, the Dow Jones U.S. Semiconductors Index, which gives the biggest chipmakers more weight than the PHLX index simulated here, so it differs more from the simulation than the others.')}</p>}
      <p className="lab-note">{t('History through {date}. Updated every morning at 06:30 KST, or with Run under Backfill prices on the Overview.', { date: hist.through || '–' })}</p>
    </div>
  );
}
