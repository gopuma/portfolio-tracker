/**
 * What the Strategy Lab's tabs share: the plan inputs (rebalance, date range, amounts, tax,
 * trading fee), their formatting and the small controls they're made of.
 */
import { useEffect, useState } from 'react';
import { t } from '../i18n.jsx';
import { KR_TAX, ymAdd, monthDiff } from '../strategyLab.js';

export const PERIODS = [['M', 'Monthly'], ['Q', 'Quarterly'], ['Y', 'Yearly'], ['none', 'Never']];
export const HORIZONS = [5, 10, 15, 20];
export const MIN_MONTHS = 6; // the shortest date range: six months

// Broker commission on each buy and sell of a US fund, in %: 0.25% is Korean brokers'
// standard rate for US stocks, 0.07% and 0.1% are common discounted rates.
export const FEES = [0, 0.07, 0.1, 0.25];
export const USDKRW_FALLBACK = 1400; // only if the history has no exchange rate
/**
 * The costs every plan run pays: the commission as a fraction, and Korea's tax on gains
 * with its ₩2.5M allowance in the plan's currency (at the latest exchange rate for dollars).
 */
export function planCosts(s, usdkrw) {
  const fx = usdkrw > 0 ? usdkrw : USDKRW_FALLBACK;
  return {
    fee: s.fee / 100,
    tax: s.tax ? { rate: KR_TAX.rate, allowance: s.ccy === 'KRW' ? KR_TAX.allowanceKrw : KR_TAX.allowanceKrw / fx } : null,
  };
}
// The parts of a plan that change its results, for memo dependencies.
export const costDeps = plan => [plan.fee, plan.tax ? plan.tax.allowance : null];
export const LEV_COLOR = { 1: 'var(--lab-1x)', 2: 'var(--lab-2x)', 3: 'var(--lab-3x)', mix: 'var(--lab-mix)' };

export const FLOOR = 1e-3; // charts stop at −99.9%; the numbers say how much further it fell

// ---- formatting --------------------------------------------------------------------------
export const fmtX = m => (m == null || !isFinite(m) ? '–' : `${m >= 100 ? m.toFixed(0) : m >= 10 ? m.toFixed(1) : m >= 0.01 ? m.toFixed(2) : m.toPrecision(1)}×`);
export function fmtPct(x, d = 0) {
  if (x == null || !isFinite(x)) return '–';
  const p = x * 100;
  const digits = p <= -99 && p > -100 ? 2 : Math.abs(p) >= 1000 ? 0 : d;
  return `${p > 0 ? '+' : ''}${p.toLocaleString(undefined, { minimumFractionDigits: digits, maximumFractionDigits: digits })}%`;
}
export function fmtMoney(v, ccy) {
  if (v == null || !isFinite(v)) return '–';
  const sym = ccy === 'KRW' ? '₩' : '$';
  const a = Math.abs(v);
  const [n, u] = a >= 1e9 ? [v / 1e9, 'B'] : a >= 1e6 ? [v / 1e6, 'M'] : a >= 1e3 ? [v / 1e3, 'K'] : [v, ''];
  return `${v < 0 ? '−' : ''}${sym}${Math.abs(n).toLocaleString(undefined, { maximumFractionDigits: u ? 1 : 0 })}${u}`;
}
export const ym = d => d.slice(0, 7);
export const amounts = s => ({ initial: Math.max(0, Number(s.initial) || 0), amount: Math.max(0, Number(s.amount) || 0) });
// Total invested over a plan `months` long: with an initial sum the monthly amounts start
// the month after.
export function totalPaid(s, months) {
  const { initial, amount } = amounts(s);
  return initial > 0 ? initial + amount * (months - 1) : amount * months;
}
export function fmtLength(months) {
  const y = Math.floor(months / 12), mo = months % 12;
  if (y === 1) return mo ? t('1 year {m} months', { m: mo }) : t('1 year');
  if (!mo) return t('{n} years', { n: y });
  if (!y) return t('{n} months', { n: mo });
  return t('{y} years {m} months', { y, m: mo });
}
export const clampYm = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);

/**
 * The date range in force for this index: { start, end, months, today, first, last, maxStart }.
 * Months are 'YYYY-MM'; `end` 'today' means the latest month there is data for. The range
 * is at least MIN_MONTHS long and inside the history.
 */
export function resolveRange(m, s) {
  const first = ym(m.d[0]), last = ym(m.d[m.n - 1]);
  const maxStart = ymAdd(last, -(MIN_MONTHS - 1));
  const start = clampYm(s.start || first, first, maxStart);
  const today = !s.end || s.end === 'today';
  const end = today ? last : clampYm(s.end, ymAdd(start, MIN_MONTHS - 1), last);
  return { start, end, today: today || end === last, months: monthDiff(start, end) + 1, first, last, maxStart };
}
export function planText(s) {
  const { initial, amount } = amounts(s), money = v => fmtMoney(v, s.ccy);
  if (initial > 0 && amount > 0) return t('{initial} at the start, then {monthly} a month', { initial: money(initial), monthly: money(amount) });
  if (initial > 0) return t('{initial} invested once at the start', { initial: money(initial) });
  return t('{monthly} a month', { monthly: money(amount) });
}

// Run a heavy calculation after the page paints, so the controls stay responsive. `value`
// is only ever the result for the current inputs: while a new one is being worked out it
// is null (and `stale` holds the previous result), so a panel never mixes the start months
// of one index or horizon with results computed for another.
export function useLater(fn, deps) {
  const [state, setState] = useState({ value: null, deps: null });
  useEffect(() => {
    let off = false;
    const id = setTimeout(() => { const value = fn(); if (!off) setState({ value, deps }); }, 20);
    return () => { off = true; clearTimeout(id); };
  }, deps); // eslint-disable-line react-hooks/exhaustive-deps
  const fresh = state.deps != null && state.deps.length === deps.length && state.deps.every((d, i) => Object.is(d, deps[i]));
  return { value: fresh ? state.value : null, stale: state.value, busy: !fresh };
}


export function Seg({ options, value, onChange, label }) {
  return (
    <div className="lab-seg" role="group" aria-label={label}>
      {options.map(([v, text, title]) => (
        <button key={v} type="button" className={`btn ${value === v ? '' : 'ghost'}`} aria-pressed={value === v} onClick={() => onChange(v)} title={title}>{text}</button>
      ))}
    </div>
  );
}


/**
 * A month box that only applies a finished date. While a year is being typed the browser
 * reports in-between values (0002, 0020, 0201 …); applying those moved the range and
 * redrew the box under the cursor. A value inside min–max is applied at once; anything
 * else waits for Enter or leaving the box, then is pulled into range (or put back).
 */
export function MonthInput({ value, min, max, onCommit, label }) {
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
export function AmountInput({ value, onChange, label }) {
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


export function Legend({ items }) {
  return (
    <div className="lab-legend">
      {items.map(([k, label, dash]) => (
        <span key={label}><i style={{ background: typeof k === 'number' ? LEV_COLOR[k] : k, ...(dash ? { height: 0, borderTop: `2px ${dash === 'dot' ? 'dotted' : 'dashed'} ${k}` } : {}) }} />{label}</span>
      ))}
    </div>
  );
}


// Tooltip rows, the one that earned most first.
export const byValue = item => -(Number(item.value) || 0);



/**
 * The date range: two month boxes, Today, and 5/10/15/20-year buttons. `range` comes from
 * resolveRange; `set` takes { start, end } with end 'today' for the latest month.
 */
export function DateRangeControl({ range, set, bare = false }) {
  const body = (
    <>
      <div className="lab-range">
        <MonthInput value={range.start} min={range.first} max={range.maxStart} label={t('From')} onCommit={v => set({ start: v })} />
        <span>→</span>
        <MonthInput value={range.end} min={ymAdd(range.start, MIN_MONTHS - 1)} max={range.last} label={t('To')}
          onCommit={v => set({ end: v >= range.last ? 'today' : v })} />
        <button className={`btn ${range.today ? '' : 'ghost'}`} aria-pressed={range.today} onClick={() => set({ end: 'today' })}>{t('Today')}</button>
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
            <button key={y} className={`btn ${range.months === n ? '' : 'ghost'}`} aria-pressed={range.months === n} disabled={!possible}
              title={!possible ? t('The history is shorter than {n} years', { n: y })
                : fits ? undefined : t('Fewer than {n} years after {start}: shows the last {n} years, {from} to {to}', { n: y, start: range.start, from: st, to: e })}
              onClick={() => set({ start: st, end: e >= range.last ? 'today' : e })}>{t('{n}y', { n: y })}</button>
          );
        })}
      </div>
    </>
  );
  return bare ? body : <label className="lab-wide"><span>{t('Date range')}</span>{body}</label>;
}

/**
 * The lab's controls, the same on both tabs: one grid of four columns that every row shares,
 * so fields line up down the card and the columns spread across its width. Each field is a
 * small-caps label over its control.
 *
 *   row 1  `lead`: what is simulated ([label, control, columns], tab-specific)
 *   row 2  the date range (2 columns) · initial investment · monthly investment
 *   row 3  Rebalance · `rules` ([label, control], tab-specific) · Tax on gains · Trading fee
 *
 * The card's own width (a container query) drops it to two columns, then one.
 * Without a `range` yet, the date field says `waiting`.
 */
export function LabControls({ s, set, range, waiting = '–', lead = [], rules = [] }) {
  const field = (label, control, span = 1, key = label) => (
    <div key={key} className={`lc-field${span > 1 ? ` lc-span-${span}` : ''}`}>
      <span className="lc-label">{label}</span>
      {control}
    </div>
  );
  return (
    <div className="lc-wrap">
      <div className="lc-grid">
        {lead.map(([label, control, span]) => field(label, control, span))}
        {lead.length > 0 && <div className="lc-rule" aria-hidden="true" />}
        {field(t('Date range'), range ? <DateRangeControl range={range} set={set} bare /> : <em className="lab-x">{waiting}</em>, 2)}
        {field(t('Initial investment'), (
          <div className="lab-amount">
            <select value={s.ccy} onChange={e => set({ ccy: e.target.value })} aria-label={t('Currency')}>
              <option value="USD">$</option><option value="KRW">₩</option>
            </select>
            <AmountInput value={s.initial} onChange={v => set({ initial: v })} label={t('Initial investment')} />
          </div>
        ))}
        {field(t('Monthly investment'), (
          <div className="lab-amount"><AmountInput value={s.amount} onChange={v => set({ amount: v })} label={t('Monthly investment')} /></div>
        ))}
        {field(t('Rebalance'), <Seg label={t('Rebalance')} value={s.period} onChange={v => set({ period: v })} options={PERIODS.map(([k, l]) => [k, t(l)])} />)}
        {rules.map(([label, control]) => field(label, control))}
        {field(t('Tax on gains'), (
          <Seg label={t('Tax on gains')} value={s.tax} onChange={v => set({ tax: v })}
            options={[[true, t('Korea 22%'), t('22% on each year\'s gains above ₩2.5M, paid the next May')], [false, t('None')]]} />
        ))}
        {field(t('Trading fee'), <Seg label={t('Trading fee')} value={s.fee} onChange={v => set({ fee: v })} options={FEES.map(f => [f, `${f}%`, t('Broker commission on each buy and sell of the fund')])} />)}
      </div>
    </div>
  );
}

/** The page title with the Leverage | Portfolio tabs beside it. */
export function LabTitle({ tabs }) {
  return (
    <div className="lab-title">
      <h2>{t('Strategy Lab')}</h2>
      {tabs}
    </div>
  );
}
