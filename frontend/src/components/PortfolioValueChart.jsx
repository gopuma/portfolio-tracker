import { useEffect, useMemo, useState } from 'react';
import { ComposedChart, Bar, Line, XAxis, YAxis, Tooltip, ResponsiveContainer, CartesianGrid, LabelList, ReferenceArea, ReferenceLine } from 'recharts';
import { api } from '../api.js';
import { t, locale, isKo } from '../i18n.jsx';

function fmtMoney(n, ccy, d = 0) {
  if (n == null || isNaN(n)) return '–';
  return `${Number(n).toLocaleString(undefined, { maximumFractionDigits: d })} ${ccy || ''}`.trim();
}
// Compact labels for the axis, where a rough scale is all that's wanted: 1_250_000 -> "1.3M".
function fmtCompact(n) {
  if (n == null || isNaN(n)) return '';
  return Number(n).toLocaleString(undefined, { notation: 'compact', maximumFractionDigits: 1 });
}
// Compact with an extra digit, for the on-bar total: 1_163_146 -> "1.16M". One decimal
// rounded neighbouring months to the same "1.2M" and made them look identical when they
// differ by tens of thousands. `minimumFractionDigits` keeps the width steady across bars.
function fmtCompact2(n) {
  if (n == null || isNaN(n)) return '';
  return Number(n).toLocaleString(undefined, {
    notation: 'compact', minimumFractionDigits: 2, maximumFractionDigits: 2,
  });
}
function fmtPct(n, d = 1) {
  if (n == null || isNaN(n)) return '';
  return `${(Number(n) * 100).toFixed(d)}%`;
}
// KRW-per-USD rate: "1,384" (no decimals — the rate is always in the thousands).
function fmtFx(n) {
  if (n == null || isNaN(n)) return '';
  return Number(n).toLocaleString(undefined, { maximumFractionDigits: 0 });
}
// 'YYYY-MM' -> "Jan '24". Built as local time so the month doesn't slip.
function fmtMonth(ym) {
  const [y, m] = (ym || '').split('-');
  if (!y || !m) return ym;
  return new Date(Number(y), Number(m) - 1, 1).toLocaleDateString(locale(), { month: 'short', year: '2-digit' });
}
// 'YYYY-MM-DD' -> "Jun 29". Built as local time so the day doesn't slip.
function fmtDay(ymd) {
  const [y, m, d] = (ymd || '').split('-');
  if (!y || !m || !d) return ymd;
  return new Date(Number(y), Number(m) - 1, Number(d)).toLocaleDateString(locale(), { month: 'short', day: 'numeric' });
}
// Sortable label of a point regardless of granularity (daily 'date' or monthly 'month').
const pointTs = p => p.date || `${p.month}-01`;
// 'YYYY-MM-DD' minus n calendar months, returned as 'YYYY-MM-DD'.
function minusMonths(ymd, n) {
  const [y, m, d] = (ymd || '').split('-').map(Number);
  const dt = new Date(y, (m - 1) - n, d || 1);
  return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`;
}

// Cash series carry the reserved symbol CASH:<CCY>. Labelled "Cash held in KRW" rather
// than "Cash (KRW)" — the currency names where the money sits, NOT the unit of the plotted
// value, which is always the chart's display currency.
const prettySym = s => (typeof s === 'string' && s.startsWith('CASH:') ? t('Cash held in {ccy}', { ccy: s.slice(5) }) : s);

const GREEN = 'var(--green)';
const RED = 'var(--red)';
const DIM = 'var(--text-dim)';
// The FX overlay reads as an annotation, not another holding — kept off the stack palette.
const FX_COLOR = '#e8b64c';
// Distinct stack colors; cycles if a portfolio has more holdings than colors.
const PALETTE = [
  '#4a9eff', '#34d399', '#fbbf24', '#f87171', '#a78bfa', '#22d3ee', '#fb923c', '#f472b6',
  '#60a5fa', '#4ade80', '#facc15', '#fca5a5', '#c084fc', '#67e8f9', '#fdba74', '#f9a8d4',
  '#38bdf8', '#86efac', '#fde047', '#e879f9', '#2dd4bf', '#fbbf24', '#93c5fd', '#bef264',
];
const colorAt = i => PALETTE[i % PALETTE.length];
// Cash is ONE section, not three colours competing with the holdings: a single neutral
// stone ramp, dark at the base and lightening upward, so the block reads as one unit whose
// currencies are still separable. Steps are fixed per currency (never reassigned by size)
// and the backend stacks them in the same order, so a shade always means the same money.
//
// Validated as a sequential ramp against this panel (#1a1f29): strictly monotonic in
// lightness, adjacent separation ΔE 18.2 normal / 18.1 protan, and every step clears 3:1
// contrast. Neutral on purpose — the 23-colour holdings palette covers nearly every vivid
// hue, so low chroma is what keeps a cash band from reading as a stock.
const CASH_RAMP = { KRW: '#776c60', USD: '#b0a294', JPY: '#e8e0d6' };
// Glyph stamped inside a cash band. KRW has none — its band is the largest and reads
// cleaner unmarked; the ramp position, legend name and tooltip still identify it.
const CASH_GLYPH = { USD: '$', JPY: '¥' };
// Most bars on screen that still leave room for the cash-band hairline (~6px+ per bar at
// typical panel widths). Beyond this the stroke would swallow the fill.
const HAIRLINE_MAX_BARS = 150;
const isCashSym = s => typeof s === 'string' && s.startsWith('CASH:');
const cashCcyOf = s => (isCashSym(s) ? s.slice(5) : null);
const seriesColor = (symbol, i) => (isCashSym(symbol) ? (CASH_RAMP[cashCcyOf(symbol)] || '#8b8378') : colorAt(i));

// Hypothetical pre-history start: the opening position is carried back to here and valued
// at each day's real close and FX. Nothing is written to the ledger, and the server ignores
// it for any portfolio whose own history already reaches this far back.
const BACKFILL_FROM = '2024-01-01';

// Trailing-window presets (in months). `months: null` = show all available months.
const PRESETS = [
  { label: '6M', months: 6 },
  { label: '1Y', months: 12 },
  { label: '3Y', months: 36 },
  { label: 'All', months: null },
];
// The window the chart opens on: the 1Y preset.
const DEFAULT_RANGE_MONTHS = 12;

const inputStyle = {
  width: 72,
  background: 'var(--panel-2)',
  border: '1px solid var(--border)',
  borderRadius: 6,
  color: 'var(--text)',
  padding: '6px 8px',
  fontSize: 13,
  fontVariantNumeric: 'tabular-nums',
};

// Single sliding toggle between USD and KRW. The knob slides to the active side and the
// active label brightens. Clicking anywhere flips it.
function CurrencyToggle({ value, onChange }) {
  const isKrw = value === 'KRW';
  return (
    <div
      role="switch"
      aria-checked={isKrw}
      aria-label={t('Display currency')}
      title={t('Slide to switch chart currency (USD ⟷ KRW)')}
      onClick={() => onChange(isKrw ? 'USD' : 'KRW')}
      style={{
        position: 'relative', display: 'inline-flex', alignItems: 'center',
        width: 100, height: 28, borderRadius: 14, cursor: 'pointer', userSelect: 'none',
        background: 'var(--panel-2)', border: '1px solid var(--border)',
        marginRight: 4, flexShrink: 0,
      }}
    >
      {/* Sliding knob under the active label. */}
      <span
        style={{
          position: 'absolute', top: 2, left: isKrw ? 50 : 2, width: 48, height: 24,
          borderRadius: 12, background: 'var(--accent, #4a9eff)',
          transition: 'left 160ms ease',
        }}
      />
      {['USD', 'KRW'].map(c => {
        const on = value === c;
        return (
          <span
            key={c}
            style={{
              position: 'relative', zIndex: 1, flex: 1, textAlign: 'center',
              fontSize: 12, fontWeight: on ? 700 : 500,
              color: on ? '#fff' : 'var(--text-dim)',
            }}
          >
            {c}
          </span>
        );
      })}
    </div>
  );
}

// What the chart measures. The same holdings, flipped between what they're worth, what you
// paid for them, and how many shares you own.
const METRICS = [
  { id: 'value', label: 'Value', title: 'What your holdings are worth' },
  { id: 'invested', label: 'Invested', title: 'What you paid for the holdings you had then (cost basis), each trade at its own day’s exchange rate' },
  { id: 'shares', label: 'Shares', title: 'How many shares of each holding you owned' },
];
function MetricToggle({ value, onChange }) {
  return (
    <div
      role="radiogroup" aria-label={t('Chart shows')}
      style={{
        display: 'inline-flex', padding: 2, borderRadius: 14, flexShrink: 0,
        background: 'var(--panel-2)', border: '1px solid var(--border)',
      }}
    >
      {METRICS.map(m => {
        const on = value === m.id;
        return (
          <button
            key={m.id} type="button" role="radio" aria-checked={on} title={t(m.title)}
            onClick={() => onChange(m.id)}
            style={{
              border: 0, borderRadius: 12, padding: '3px 10px', fontSize: 12, cursor: 'pointer',
              fontWeight: on ? 700 : 500, color: on ? '#fff' : 'var(--text-dim)',
              background: on ? 'var(--accent, #4a9eff)' : 'transparent',
            }}
          >
            {t(m.label)}
          </button>
        );
      })}
    </div>
  );
}

// A share count: whole shares as integers, a fraction of a coin with its decimals.
function fmtShares(n) {
  if (n == null || isNaN(n)) return '–';
  return Number(n).toLocaleString(undefined, { maximumFractionDigits: Math.abs(n) < 10 ? 4 : 0 });
}
// The invested line sits over the stack in the text colour: a reference, not a holding.
const INVESTED_COLOR = 'var(--text)';

// One breakdown line in the tooltip: swatch, name, value. `compact` is the two-column
// variant — the name ellipsises rather than pushing the value out of its column.
function Row({ s, ccy, hoverKey, compact, fmt }) {
  const on = hoverKey === s.key;
  const ccyOf = cashCcyOf(s.symbol);
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 6, lineHeight: 1.45, minWidth: 0, opacity: hoverKey && !on ? 0.5 : 1 }}>
      <span
        style={{
          width: 9, height: 9, borderRadius: 2, background: s.color, flexShrink: 0,
          display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
          fontSize: 7, fontWeight: 700, color: '#0d1117', lineHeight: 1,
        }}
      >
        {ccyOf ? (CASH_GLYPH[ccyOf] || '') : ''}
      </span>
      <span
        style={{
          color: 'var(--text-dim)', flex: 1, minWidth: 0, fontWeight: on ? 700 : 400,
          overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
        }}
      >
        {prettySym(s.symbol)}
      </span>
      {/* For cash held in another currency, show the balance in its own unit and the
          converted figure, so it's never unclear which number the bar is drawn from. */}
      {!compact && s.native != null && ccyOf !== ccy && (
        <span style={{ color: DIM, fontSize: 11, flexShrink: 0 }}>{fmtMoney(s.native, ccyOf)} →</span>
      )}
      <span style={{ color: 'var(--text)', fontWeight: on ? 700 : 400, flexShrink: 0 }}>{fmt ? fmt(s.value) : fmtMoney(s.value, ccy)}</span>
    </div>
  );
}

// Tooltip: per-stock breakdown for the hovered period, plus total and period-over-period
// change. `hoverKey` bolds the actively-hovered stock's row. `daily` switches the label.
function ChartTooltip({ active, payload, ccy, symbols, hoverKey, daily, metric = 'value' }) {
  if (!active || !payload?.length) return null;
  const row = payload[0].payload;
  const label = daily ? fmtDay(row.date) : fmtMonth(row.month);
  const isBackfill = !!row.backfill;
  const deltaSuffix = daily ? t('DoD') : t('MoM');
  const meta = new Map(symbols.map(s => [s.key, s.symbol]));
  const order = new Map(symbols.map((s, i) => [s.key, i])); // server stack order
  const shares = metric === 'shares';
  const fmtRow = shares ? fmtShares : null;
  // Value and invested of the holdings on screen, side by side (see chartData).
  const value = row.valueShown;
  const invested = row.investedLine;
  const gain = value != null && invested != null ? value - invested : null;
  const segs = payload
    // The FX and invested lines ride on the same tooltip payload but aren't holdings — drop
    // them here and show them on their own rows instead.
    .filter(p => p.dataKey !== 'fx' && p.dataKey !== 'investedLine' && p.value != null && p.value > 0)
    .map(p => ({
      key: p.dataKey, symbol: meta.get(p.dataKey) || p.dataKey, value: p.value, color: p.stroke || p.color,
      // Cash only, and only for value: the balance in its own currency → its converted worth.
      native: metric === 'value' ? (row.native?.[p.dataKey] ?? null) : null,
    }))
    // Cash stays one block here too, in the same order it's stacked; securities by size.
    .sort((a, b) => {
      const ac = isCashSym(a.symbol), bc = isCashSym(b.symbol);
      if (ac !== bc) return ac ? -1 : 1;
      if (ac) return order.get(a.key) - order.get(b.key);
      return b.value - a.value;
    });
  const cashCount = segs.filter(s => isCashSym(s.symbol)).length;
  const cashTotal = segs.reduce((t, s) => t + (isCashSym(s.symbol) ? s.value : 0), 0);
  // A recharts tooltip tracks the cursor, so it can never be scrolled or clicked — the mouse
  // can't reach it. Everything therefore has to FIT on screen. Every holding is listed; the
  // securities switch to two columns once there are enough that one column would run past
  // the plot area.
  const cashRows = segs.slice(0, cashCount);
  const secRows = segs.slice(cashCount);
  const secCols = secRows.length > 9 ? 2 : 1;
  const momColor = row.mom == null ? DIM : row.mom > 0 ? GREEN : row.mom < 0 ? RED : DIM;
  // A stronger won (higher KRW/USD) inflates a KRW-denominated total, so colour the FX
  // move the same way as the value move: up = green.
  const fxColor = row.fxPct == null ? DIM : row.fxPct > 0 ? GREEN : row.fxPct < 0 ? RED : DIM;
  return (
    <div style={{ background: 'var(--panel)', border: '1px solid var(--border)', borderRadius: 6, padding: '8px 10px', fontSize: 12 }}>
      <div style={{ color: DIM, marginBottom: 4, display: 'flex', alignItems: 'center', gap: 6 }}>
        {label}
        {/* Say it plainly on every hypothetical period — these were never traded. */}
        {isBackfill && (
          <span style={{ color: '#0d1117', background: DIM, borderRadius: 3, padding: '0 4px', fontSize: 10, fontWeight: 700 }}>
            {t('BACKFILLED')}
          </span>
        )}
      </div>
      {!shares && row.total != null && (
        <div style={{ color: 'var(--text)', fontWeight: 600, marginBottom: 2 }}>
          {metric === 'invested' ? t('Invested') : t('Total')} {fmtMoney(row.total, ccy)}
        </div>
      )}
      {!shares && row.mom != null && (
        <div style={{ color: momColor, marginBottom: 6 }}>
          {row.mom > 0 ? '▲' : row.mom < 0 ? '▼' : ''} {fmtMoney(Math.abs(row.mom), ccy)}
          {row.momPct != null ? ` (${fmtPct(Math.abs(row.momPct))})` : ''} {deltaSuffix}
        </div>
      )}
      {/* Invested next to the value: the gap is the gain on the money put in. */}
      {!shares && gain != null && (
        <div style={{ marginBottom: 6, paddingBottom: 6, borderBottom: '1px solid var(--border)', lineHeight: 1.5 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            {metric === 'value' && <span style={{ width: 9, height: 0, borderTop: `2px solid ${INVESTED_COLOR}`, flexShrink: 0 }} />}
            <span style={{ color: DIM, flex: 1 }}>{metric === 'invested' ? t('Value') : t('Invested')}</span>
            <span style={{ color: 'var(--text)' }}>{fmtMoney(metric === 'invested' ? value : invested, ccy)}</span>
          </div>
          <div style={{ display: 'flex', gap: 6 }}>
            {metric === 'value' && <span style={{ width: 9, flexShrink: 0 }} />}
            <span style={{ color: DIM, flex: 1 }}>{t('Gain')}</span>
            <span style={{ color: gain > 0 ? GREEN : gain < 0 ? RED : DIM }}>
              {gain > 0 ? '+' : gain < 0 ? '−' : ''}{fmtMoney(Math.abs(gain), ccy)}
              {invested > 0 ? ` (${gain >= 0 ? '+' : '−'}${fmtPct(Math.abs(gain / invested))})` : ''}
            </span>
          </div>
        </div>
      )}
      {shares && <div style={{ color: DIM, marginBottom: 4 }}>{t('Shares held')}</div>}
      {/* The rate this period was valued at — part of the move whenever the display
          currency differs from a holding's own currency. */}
      {row.fx != null && !shares && (
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 6, paddingBottom: 6, borderBottom: '1px solid var(--border)' }}>
          <span style={{ width: 9, height: 9, borderRadius: 2, background: FX_COLOR, flexShrink: 0 }} />
          <span style={{ color: 'var(--text-dim)', flex: 1 }}>USD/KRW</span>
          <span style={{ color: 'var(--text)' }}>₩{fmtFx(row.fx)}</span>
          {row.fxPct != null && (
            <span style={{ color: fxColor }}>
              {row.fxPct > 0 ? '▲' : row.fxPct < 0 ? '▼' : ''}{fmtPct(Math.abs(row.fxPct))}
            </span>
          )}
        </div>
      )}
      {/* Cash block: full width, since each row carries a native → converted pair. */}
      {cashRows.map(s => <Row key={s.symbol} s={s} ccy={ccy} hoverKey={hoverKey} />)}
      {cashRows.length > 0 && (
        <div style={{ display: 'flex', gap: 6, lineHeight: 1.45, paddingBottom: 4, marginBottom: 4, borderBottom: '1px solid var(--border)' }}>
          <span style={{ width: 9, flexShrink: 0 }} />
          <span style={{ color: DIM, flex: 1 }}>{t('Cash subtotal')}</span>
          <span style={{ color: DIM }}>{fmtMoney(cashTotal, ccy)}</span>
        </div>
      )}
      {/* Securities: every one of them. Past a handful they go two-up, which halves the
          height — the only way to show them all, since this popup can't be scrolled. */}
      <div style={{ display: 'grid', gridTemplateColumns: `repeat(${secCols}, minmax(0, 1fr))`, columnGap: 14 }}>
        {secRows.map(s => <Row key={s.symbol} s={s} ccy={ccy} hoverKey={hoverKey} compact={secCols > 1} fmt={fmtRow} />)}
      </div>
    </div>
  );
}

// Tooltip for the bought/sold bars: the period's money in and out, then each holding's.
/**
 * Tooltip of the bought-and-sold chart. `symbols` are the holdings with flows in view;
 * `colorOf` gives a holding the colour its bars have. `hot` ({ key, side: 'buy'|'sell' }) is
 * the segment under the pointer: its row and amount are highlighted.
 */
function FlowTooltip({ active, payload, ccy, symbols, colorOf, daily, hot }) {
  if (!active || !payload?.length) return null;
  const row = payload[0].payload;
  const label = daily ? fmtDay(row.date) : fmtMonth(row.month);
  const items = symbols
    .map(s => ({ s, buy: row[`b_${s.key}`] || 0, sell: -(row[`x_${s.key}`] || 0) }))
    .filter(x => x.buy > 0 || x.sell > 0)
    .sort((a, b) => (b.buy + b.sell) - (a.buy + a.sell));
  if (items.length === 0) return null;
  const net = row.bought - row.sold;
  return (
    <div style={{ background: 'var(--panel)', border: '1px solid var(--border)', borderRadius: 6, padding: '8px 10px', fontSize: 12, minWidth: 200 }}>
      <div style={{ color: DIM, marginBottom: 4 }}>{label}</div>
      {row.bought > 0 && <div style={{ color: GREEN }}>{t('Purchases')} {fmtMoney(row.bought, ccy)}</div>}
      {row.sold > 0 && <div style={{ color: RED }}>{t('Sales')} {fmtMoney(row.sold, ccy)}</div>}
      {row.bought > 0 && row.sold > 0 && (
        <div style={{ color: 'var(--text)' }}>{t('Net')} {net >= 0 ? '+' : '−'}{fmtMoney(Math.abs(net), ccy)}</div>
      )}
      <div style={{ marginTop: 6, paddingTop: 6, borderTop: '1px solid var(--border)' }}>
        {items.map(({ s, buy, sell }) => {
          const on = hot?.key === s.key;
          const val = side => (on && hot.side === side ? { fontWeight: 700, textDecoration: 'underline', textUnderlineOffset: 2 } : null);
          return (
            <div key={s.key} className={`flow-tip-row${on ? ' hot' : ''}`}>
              <span style={{ width: 9, height: 9, borderRadius: 2, background: colorOf(s), flexShrink: 0 }} />
              <span className="flow-tip-name">{s.symbol}</span>
              {buy > 0 && <span style={{ color: GREEN, ...val('buy') }}>+{fmtMoney(buy, ccy)}</span>}
              {sell > 0 && <span style={{ color: RED, ...val('sell') }}>−{fmtMoney(sell, ccy)}</span>}
            </div>
          );
        })}
      </div>
    </div>
  );
}

// Label drawn above the top of each stacked bar: the period's total value with its
// period-over-period change beneath (DoD in daily view, MoM in monthly). Attached to
// the top series so y is the stack top. Bars too narrow to fit legible text are skipped.
function makeTotalLabel(data) {
  return function TotalLabel({ x, y, width, index }) {
    const d = data[index];
    if (!d || x == null || y == null) return null;
    if (width != null && width < 12) return null;
    const cx = x + width / 2;
    let momText = '';
    let momColor = DIM;
    if (d.mom != null) {
      momColor = d.mom > 0 ? GREEN : d.mom < 0 ? RED : DIM;
      const arrow = d.mom > 0 ? '▲' : d.mom < 0 ? '▼' : '';
      momText = `${arrow} ${d.momPct != null ? fmtPct(Math.abs(d.momPct)) : fmtCompact(Math.abs(d.mom))}`;
    }
    return (
      <g>
        <text x={cx} y={y - 16} textAnchor="middle" fontSize={11} fontWeight={600} fill="var(--text)">{fmtCompact2(d.total)}</text>
        {momText && <text x={cx} y={y - 4} textAnchor="middle" fontSize={10} fill={momColor}>{momText}</text>}
      </g>
    );
  };
}

// Label drawn inside the foot of each bar: the KRW/USD rate that period was valued at,
// with its period-over-period change beneath, on a translucent plate so it stays legible
// over any stack colour. Attached to the BOTTOM series, so y + height is the shared
// baseline and the label is drawn upward from there.
//
// It must stay within that bottom segment: recharts paints each Bar's labels with that
// Bar, so anything spilling above would be covered by the segments stacked on top.
// Segments too small for the plate are skipped — the overlay line and tooltip still
// carry the rate for those periods. Tight bars drop the change line and keep the rate.
const FX_PLATE_W = 46;
const FX_PLATE_H = 27;
const FX_PLATE_H_TIGHT = 16; // rate only, no change line
function makeFxLabel(data) {
  return function FxLabel({ x, y, width, height, index }) {
    const d = data[index];
    if (!d || d.fx == null || x == null || y == null) return null;
    if (width != null && width < FX_PLATE_W) return null; // too narrow to read
    // The plate has to fit inside this segment; drop the change line if only the rate fits.
    const full = height > FX_PLATE_H + 5;
    if (!full && !(height > FX_PLATE_H_TIGHT + 5)) return null;
    const plateH = full ? FX_PLATE_H : FX_PLATE_H_TIGHT;
    const cx = x + width / 2;
    const base = y + height; // baseline of the stack
    const pct = d.fxPct;
    const pctColor = pct == null ? 'var(--text)' : pct > 0 ? GREEN : pct < 0 ? RED : DIM;
    return (
      <g>
        <rect
          x={cx - FX_PLATE_W / 2} y={base - plateH - 3} width={FX_PLATE_W} height={plateH}
          rx={4} fill="#0d1117" fillOpacity={0.72}
        />
        <text x={cx} y={base - (full ? 18 : 7)} textAnchor="middle" fontSize={10} fontWeight={600} fill={FX_COLOR}>
          ₩{fmtFx(d.fx)}
        </text>
        {full && pct != null && (
          <text x={cx} y={base - 7} textAnchor="middle" fontSize={9} fill={pctColor}>
            {pct > 0 ? '▲' : pct < 0 ? '▼' : ''}{fmtPct(Math.abs(pct))}
          </text>
        )}
      </g>
    );
  };
}

// Share count printed inside a bar segment. Only drawn when few enough holdings are
// selected that the segments are tall enough to read — with a full stack of 17 the bands
// are a few pixels each and the numbers would be a smear.
const VOL_FONT = 9;
function makeVolumeLabel(data, key) {
  return function VolumeLabel({ x, y, width, height, index }) {
    const n = data[index]?.shares?.[key];
    if (n == null || x == null || y == null) return null;
    // A monthly bar is only ~24-30px wide across a couple of years, so the thresholds have
    // to be sized to that, not to a comfortable one. Falls back to a compact form ("3.2K")
    // when the full count won't fit rather than letting it spill into the next bar.
    if (!(height > 11) || !(width > 18)) return null;
    // A fraction of a coin (0.05 BTC) keeps its decimals rather than rounding to 0.
    const full = Number(n).toLocaleString(undefined, { maximumFractionDigits: Math.abs(n) < 10 ? 4 : 0 });
    const fits = full.length * VOL_FONT * 0.58 <= width;
    return (
      <text
        x={x + width / 2} y={y + height / 2} textAnchor="middle" dominantBaseline="central"
        fontSize={VOL_FONT} fontWeight={700} fill="#0d1117" fillOpacity={0.85} pointerEvents="none"
      >
        {fits ? full : fmtCompact(n)}
      </text>
    );
  };
}

// Currency glyph centred in a cash segment — the secondary encoding that keeps the $ and
// ¥ bands separable without relying on colour (CVD, print, or simply a busy stack). Drawn
// only where the band is big enough to hold it legibly; the legend and tooltip always name it.
function makeCashLabel(ccy) {
  const glyph = CASH_GLYPH[ccy];
  return function CashLabel({ x, y, width, height }) {
    if (!glyph || x == null || y == null || !(height > 13) || !(width > 20)) return null;
    return (
      <text
        x={x + width / 2} y={y + height / 2} textAnchor="middle" dominantBaseline="central"
        fontSize={11} fontWeight={700} fill="#0d1117" fillOpacity={0.75} pointerEvents="none"
      >
        {glyph}
      </text>
    );
  };
}

// Monthly AVERAGE total asset value, stacked by stock. The backend reconstructs the
// holdings you actually held each month from the holding change log and averages their
// value across the month's trading days — so this is your real month-over-month record,
// updating automatically as you edit holdings. `reloadKey` changing forces a refetch
// (e.g. right after a holding is added, edited, or removed).
export default function PortfolioValueChart({ portfolioId, base, reloadKey }) {
  const [resp, setResp] = useState(null);
  const [err, setErr] = useState(null);
  const [loading, setLoading] = useState(true);
  // Stock currently hovered (in the chart or legend); highlights it everywhere.
  const [hoverKey, setHoverKey] = useState(null);
  // The bought-and-sold segment under the pointer: { key, side: 'buy'|'sell' }.
  const [flowHot, setFlowHot] = useState(null);
  // Trailing window in months to display (null = all available). Opens on the last year.
  const [rangeMonths, setRangeMonths] = useState(DEFAULT_RANGE_MONTHS);
  const [draft, setDraft] = useState(String(DEFAULT_RANGE_MONTHS));
  // 'monthly' = each bar is the month's average; 'daily' = each bar is a day's close.
  const [granularity, setGranularity] = useState('monthly');
  const daily = granularity === 'daily';
  // Display currency for the chart. Opens in USD whatever the portfolio's base; the backend
  // re-denominates using each day's FX rate (historically accurate).
  const [displayCcy, setDisplayCcy] = useState('USD');
  // Show the KRW/USD rate each period was valued at: on the bars and as an overlay line.
  const [showFx, setShowFx] = useState(true);
  // What the chart measures: 'value' (worth), 'invested' (cost basis) or 'shares' (count).
  const [metric, setMetric] = useState('value');
  const shares = metric === 'shares';
  // Which series are shown. null = all (the default); otherwise a Set of series keys.
  // Kept as keys rather than symbols so it survives a currency switch.
  const [picked, setPicked] = useState(null);
  const [filterOpen, setFilterOpen] = useState(false);
  // Cash balances are always folded into the stack, so the bars show total assets and match
  // the Market Value card.
  const showCash = true;

  const applyDraft = () => {
    const n = Math.round(Number(draft));
    if (!n || n < 1) return;
    setRangeMonths(n);
  };

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setErr(null);
    setHoverKey(null);
    api.portfolioValueHistory(portfolioId, granularity, displayCcy, BACKFILL_FROM, showCash)
      .then(d => { if (!cancelled) setResp(d); })
      .catch(e => { if (!cancelled) setErr(e.message); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [portfolioId, reloadKey, granularity, displayCcy, showCash]);

  const ccy = resp?.base_currency || base;
  const symbols = resp?.symbols || [];
  // Attach period-over-period change (absolute and %) to each point for label/tooltip —
  // for the total, and for the FX rate that valued it.
  //
  // Each series key carries the chosen measure: its value (as sent), its cost basis, or its
  // share count. `value` keeps the worth per key alongside, for the tooltip's gain.
  const data = useMemo(() => {
    const raw = resp?.points || [];
    const pts = raw.map(p => {
      if (metric === 'value') return { ...p, value: p };
      const src = metric === 'invested' ? p.cost : p.shares;
      const q = { ...p, value: p, total: metric === 'invested' ? (p.invested ?? null) : null };
      for (const s of symbols) delete q[s.key];
      if (src) for (const [k, v] of Object.entries(src)) q[k] = v;
      return q;
    });
    return pts.map((p, i) => {
      const prev = i > 0 ? pts[i - 1].total : null;
      const mom = prev != null && p.total != null ? p.total - prev : null;
      const momPct = mom != null && prev !== 0 ? mom / prev : null;
      const prevFx = i > 0 ? pts[i - 1].fx : null;
      const fxPct = prevFx != null && prevFx !== 0 && p.fx != null ? (p.fx - prevFx) / prevFx : null;
      return { ...p, mom, momPct, fxPct };
    });
  }, [resp, metric, symbols]);
  // Any FX at all to show? (A USD-only portfolio still gets rates; a gap in FX history won't.)
  const hasFx = useMemo(() => data.some(p => p.fx != null), [data]);
  // The series actually drawn. A null pick means everything.
  const shown = useMemo(
    () => (picked == null ? symbols : symbols.filter(x => picked.has(x.key))),
    [symbols, picked]
  );
  // With only a few holdings on screen the segments are tall enough to carry their share
  // count; past that the numbers overlap into noise. Cash is excluded from the count and
  // from the labels — a balance isn't a share count.
  const showVolume = shown.filter(x => !isCashSym(x.symbol)).length < 5;
  // Which end of the selection we're at, for the All / None buttons' active state.
  const allOn = symbols.length > 0 && shown.length === symbols.length;
  const noneOn = shown.length === 0;
  const isFiltered = picked != null && shown.length !== symbols.length;
  const toggleKey = (key) => setPicked(prev => {
    const next = new Set(prev == null ? symbols.map(x => x.key) : prev);
    if (next.has(key)) next.delete(key); else next.add(key);
    if (next.size === symbols.length) return null; // back to "all"
    return next;
  });
  // Did the server actually backfill? It declines a start date the ledger already covers.
  const backfilled = resp?.backfill_from || null;

  // Trailing window for display: keep points within `rangeMonths` calendar months of the
  // latest one (works for both daily and monthly). The change on each point is already
  // relative to its true previous point (computed on the full series), so this is safe.
  const visible = useMemo(() => {
    if (rangeMonths == null || data.length === 0) return data;
    const cutoff = minusMonths(pointTs(data.at(-1)), rangeMonths);
    return data.filter(p => pointTs(p) > cutoff);
  }, [data, rangeMonths]);

  // Value and invested of the holdings on screen (all of them, or just those picked): the
  // invested line, and the tooltip's gain, always compare the same holdings.
  const chartData = useMemo(() => visible.map(p => {
    const v = p.value;
    let valueShown = v.total, investedLine = v.invested ?? null;
    if (isFiltered) {
      valueShown = shown.reduce((a, s) => a + (v[s.key] || 0), 0);
      investedLine = v.cost ? shown.reduce((a, s) => a + (v.cost[s.key] || 0), 0) : null;
    }
    return { ...p, valueShown, investedLine };
  }), [visible, shown, isFiltered]);
  const hasInvested = chartData.some(p => p.investedLine != null);
  // The FX rate means nothing for a share count.
  const fxOn = showFx && hasFx && !shares;

  // Shares can't be stacked across holdings (10 of one fund and 3,000 of another add up to
  // nothing), so they're drawn as one line each. When the counts span more than 100×, a log
  // scale keeps the small ones off the floor.
  const shownSec = useMemo(() => shown.filter(s => !isCashSym(s.symbol)), [shown]);
  const sharesLog = useMemo(() => {
    if (!shares) return false;
    let lo = Infinity, hi = 0;
    for (const p of chartData) for (const s of shownSec) {
      const n = p[s.key];
      if (n > 0) { lo = Math.min(lo, n); hi = Math.max(hi, n); }
    }
    return hi > 0 && hi / lo > 100;
  }, [shares, chartData, shownSec]);

  // Money into and out of each holding per period: buys up, sells (proceeds) down. Only the
  // holdings on screen, and only those that traded in the visible window, get bars.
  const flowData = useMemo(() => chartData.map(p => {
    const v = p.value;
    const row = { month: p.month, date: p.date, bought: 0, sold: 0 };
    for (const s of shownSec) {
      const b = v.buy?.[s.key], x = v.sell?.[s.key];
      if (b) { row[`b_${s.key}`] = b; row.bought += b; }
      if (x) { row[`x_${s.key}`] = -x; row.sold += x; }
    }
    return row;
  }), [chartData, shownSec]);
  const flowSyms = useMemo(
    () => shownSec.filter(s => flowData.some(r => r[`b_${s.key}`] || r[`x_${s.key}`])),
    [shownSec, flowData]
  );

  // Category range to shade as hypothetical. The band scale places a category at its
  // band's left edge, so the shading ends at the first REAL period — that's exactly the
  // right edge of the last backfilled bar.
  const backfillBand = useMemo(() => {
    const key = daily ? 'date' : 'month';
    const first = visible.find(p => p.backfill);
    if (!first) return null;
    const firstReal = visible.find(p => !p.backfill);
    return { x1: first[key], x2: (firstReal || visible.at(-1))[key] };
  }, [visible, daily]);

  return (
    <div className="panel">
      <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', flexWrap: 'wrap', gap: 12 }}>
        <h2 style={{ margin: '0 0 4px' }}>
          {metric === 'invested'
            ? (daily ? t('Invested by Day') : t('Monthly Average Invested'))
            : shares
              ? (daily ? t('Shares Held by Day') : t('Shares Held at Month End'))
              : (daily ? t('Daily Close Trend') : t('Monthly Average Asset Value'))}
        </h2>
        {/* marginLeft:auto + flex-end keeps the controls on the right edge even when the
            row wraps under the heading, or when the controls wrap among themselves. */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', marginLeft: 'auto', justifyContent: 'flex-end' }}>
          {/* Display-currency slide toggle. Re-denominates every bar (backend converts with
              each day's FX rate); KRW cash — when shown — is added at face value, not reconverted. */}
          <MetricToggle value={metric} onChange={setMetric} />
          <CurrencyToggle value={displayCcy} onChange={setDisplayCcy} />
          {PRESETS.map(p => (
            <button
              key={p.label}
              className={`btn ${rangeMonths === p.months ? '' : 'ghost'}`} aria-pressed={rangeMonths === p.months}
              onClick={() => { setRangeMonths(p.months); setDraft(p.months == null ? '' : String(p.months)); }}
            >
              {t(p.label)}
            </button>
          ))}
          <input
            type="number" min={1} value={draft}
            onChange={e => setDraft(e.target.value)}
            onKeyDown={e => { if (e.key === 'Enter') applyDraft(); }}
            placeholder="#"
            style={inputStyle}
          />
          <span style={{ fontSize: 12, color: 'var(--text-dim)' }}>{t('months')}</span>
          <button className="btn" onClick={applyDraft}>{t('Apply')}</button>
          {/* Toggle daily ↔ monthly. Label names the view you'll switch TO. */}
          <button
            className="btn"
            style={{ marginLeft: 4 }}
            onClick={() => setGranularity(g => (g === 'daily' ? 'monthly' : 'daily'))}
            title={daily ? t('Switch to the monthly-average view') : t('Switch to the daily-close view')}
          >
            {daily ? t('Monthly') : t('Daily')}
          </button>
          {/* Multi-select over the holdings shown in the stack. */}
          <div style={{ position: 'relative' }}>
            <button
              className={`btn ${isFiltered ? '' : 'ghost'}`}
              onClick={() => setFilterOpen(o => !o)}
              title={t('Choose which holdings the chart shows')}
            >
              {isFiltered ? t('{n}/{total} holdings', { n: shown.length, total: symbols.length }) : t('All holdings')} ▾
            </button>
            {filterOpen && (
              <>
                {/* Click-away layer, so the panel closes without a document listener. */}
                <div onClick={() => setFilterOpen(false)} style={{ position: 'fixed', inset: 0, zIndex: 30 }} />
                <div
                  style={{
                    position: 'absolute', zIndex: 31, right: 0, marginTop: 4, width: 260,
                    maxHeight: 320, overflowY: 'auto', textAlign: 'left',
                    background: 'var(--panel-2)', border: '1px solid var(--border)',
                    borderRadius: 6, boxShadow: '0 8px 24px rgba(0,0,0,0.45)', padding: 6,
                  }}
                >
                  {/* Whichever end of the range you're at is filled rather than ghosted, so
                      the buttons read as the current state and not just as two actions. */}
                  <div style={{ display: 'flex', gap: 6, padding: '2px 4px 6px' }}>
                    <button
                      className={`btn ${allOn ? '' : 'ghost'}`} aria-pressed={allOn} style={{ flex: 1 }}
                      onClick={() => setPicked(null)}
                    >
                      {t('All')}
                    </button>
                    <button
                      className={`btn ${noneOn ? '' : 'ghost'}`} aria-pressed={noneOn} style={{ flex: 1 }}
                      onClick={() => setPicked(new Set())}
                    >
                      {t('None')}
                    </button>
                  </div>
                  {symbols.map((sy) => {
                    const i = symbols.findIndex(x => x.key === sy.key);
                    const on = picked == null || picked.has(sy.key);
                    return (
                      <label
                        key={sy.key}
                        onMouseEnter={() => setHoverKey(sy.key)}
                        onMouseLeave={() => setHoverKey(null)}
                        style={{
                          display: 'flex', alignItems: 'center', gap: 8, padding: '4px 4px',
                          fontSize: 12, cursor: 'pointer', borderRadius: 4,
                          background: hoverKey === sy.key ? 'var(--panel)' : 'transparent',
                        }}
                      >
                        <input type="checkbox" checked={on} onChange={() => toggleKey(sy.key)} />
                        <span style={{ width: 10, height: 10, borderRadius: 2, background: seriesColor(sy.symbol, i), flexShrink: 0 }} />
                        <span style={{ color: 'var(--text)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                          {prettySym(sy.symbol)}
                        </span>
                      </label>
                    );
                  })}
                </div>
              </>
            )}
          </div>
          {/* FX rate: on-bar figure + overlay line on the right axis. */}
          <button
            className={`btn ${showFx ? '' : 'ghost'}`} aria-pressed={showFx}
            style={{ marginLeft: 4 }}
            disabled={shares}
            onClick={() => setShowFx(v => !v)}
            title={showFx ? t('Hide the USD/KRW rate') : t('Show the USD/KRW rate each period was valued at')}
          >
            ₩/$ FX
          </button>
        </div>
      </div>
      {metric === 'invested' ? (
        <p style={{ margin: '0 0 12px', fontSize: 12, color: 'var(--text-dim)', lineHeight: 1.6 }}>
          {t('Each bar is what you paid for the holdings you had then (cost basis, in {ccy}), stacked by holding. A buy adds what it cost at that day’s exchange rate, a sale takes out its share of the average cost, and cash counts at the amount deposited. Money you withdraw lowers it.', { ccy })}
          {!daily && ` ${t('Like the value bars, securities are averaged over the month and cash is the month-end balance.')}`}
          {' '}{t('Hover a bar to compare it with what the holdings were worth.')}
        </p>
      ) : shares ? (
        <p style={{ margin: '0 0 12px', fontSize: 12, color: 'var(--text-dim)', lineHeight: 1.6 }}>
          {t('One line per holding: how many shares you owned at the end of each period. Each line steps up on a buy and down on a sale. Use All holdings to pick a few.')}
          {sharesLog && ` ${t('The counts differ by more than 100×, so the scale is logarithmic: each gridline is a multiple, not a fixed step.')}`}
        </p>
      ) : daily ? (
        <p style={{ margin: '0 0 12px', fontSize: 12, color: 'var(--text-dim)', lineHeight: 1.6 }}>
          {isKo() ? (
            <>
              각 지점은 해당 <strong style={{ color: 'var(--text)' }}>거래일 종가</strong> 기준 포트폴리오 총 가치({ccy})이며, 그날 실제 보유한 종목을 종가로 평가해 종목별로 나눠 보여줍니다.
              막대 위 숫자는 그날의 총액이고, 아래는 전일 대비 변화입니다.
              {showFx && hasFx && ' 각 막대 아래(그리고 오른쪽 축의 점선)에는 평가에 쓰인 원/달러 환율이 표시됩니다.'}
              {showCash && ` 현금이 포함되며 모든 구간은 ${ccy}로 표시됩니다 — 다른 통화로 보유한 잔액은 그날 환율로 환산합니다(마우스를 올리면 두 금액 모두 보입니다).`}
              {' '}지점에 마우스를 올리면 종목별 내역이 보입니다. 월별 평균은 <strong style={{ color: 'var(--text)' }}>월별</strong>로 전환하세요.
            </>
          ) : (
            <>
              Each point is your portfolio's total value at that <strong style={{ color: 'var(--text)' }}>trading day's close</strong>
              {' '}(in {ccy}), broken down by stock — the holdings you actually held that day valued at its closing prices.
              The figure on top is that day’s total, with its day-over-day change beneath.
              {showFx && hasFx && ' At the foot of each bar (and on the dashed right-axis line) is the USD/KRW rate that valued it.'}
              {showCash && ` Cash is included and every band is plotted in ${ccy} — a balance held in another currency is converted at that day's rate (hover to see both figures).`}
              {' '}Hover any point for the
              per-stock breakdown. Switch back to <strong style={{ color: 'var(--text)' }}>Monthly</strong> for each month's average.
            </>
          )}
        </p>
      ) : (
        <p style={{ margin: '0 0 12px', fontSize: 12, color: 'var(--text-dim)', lineHeight: 1.6 }}>
          {isKo() ? (
            <>
              각 지점은 해당 월 포트폴리오 총 가치의 <strong style={{ color: 'var(--text)' }}>평균</strong>입니다 — 그달 실제 보유한 종목을 매 영업일 종가({ccy})로 평가해 평균했으며, 종목별로 나눠 보여줍니다.
              막대 위 숫자는 그달 평균이고, 아래는 전월 대비 변화입니다.
              {showFx && hasFx && ' 각 막대 아래(그리고 오른쪽 축의 점선)에는 그달 평균 원/달러 환율이 표시됩니다 — 원화로 볼 때는 변화의 일부가 주가가 아니라 환율 때문입니다.'}
              {showCash && ` 현금은 각 막대 맨 아래에 한 덩어리로 ${ccy} 기준으로 표시됩니다. 위의 증권과 달리 잔액은 평균이 아닌 월말 금액을 그날 환율로 환산해 보여주므로, 월중에 입금한 금액도 전액으로 표시됩니다. 마우스를 올리면 각 잔액의 원래 통화 금액과 환산 금액이 함께 보입니다.`}
              {' '}매일의 종가 기준 총액을 보려면 <strong style={{ color: 'var(--text)' }}>일별</strong>로 전환하세요.
            </>
          ) : (
            <>
              Each point is your portfolio's <strong style={{ color: 'var(--text)' }}>average</strong> total value across that month —
              the holdings you actually held then, valued at every business day's close (in {ccy}) and averaged, broken down by stock.
              The figure on top is the month’s average, with its month-over-month change beneath.
              {showFx && hasFx && ` At the foot of each bar (and on the dashed right-axis line) is the month's average USD/KRW rate —
                when the bars are read in KRW, part of every move is the currency, not the stocks.`}
              {showCash && ` Cash sits as one block at the base of each bar, plotted in ${ccy}: unlike the securities above it, a balance is
                shown as the month's closing figure rather than an average, converted at that day's rate — a deposit made mid-month reads at
                its full size. Hover to see each balance in its own currency alongside the converted figure.`}
              {' '}Switch to{' '}
              <strong style={{ color: 'var(--text)' }}>Daily</strong> to see each day's closing total.
            </>
          )}
        </p>
      )}
      {metric === 'value' && hasInvested && (
        <p style={{ margin: '-6px 0 12px', fontSize: 12, color: 'var(--text-dim)', lineHeight: 1.6 }}>
          {t('The solid line is what you had invested in the same holdings: the gap between it and the top of a bar is your gain or loss.')}
        </p>
      )}
      {isFiltered && !shares && (
        <p style={{ margin: '-6px 0 12px', fontSize: 12, color: 'var(--amber, #f5a623)', lineHeight: 1.6 }}>
          {t('Showing {n} of {total} holdings — the bars are a partial total, so the on-bar figure is hidden.', { n: shown.length, total: symbols.length })}
          {showVolume && ` ${t('The number inside each band is the shares held that month.')}`}
        </p>
      )}
      {/* Only when the server actually reconstructed something — a portfolio whose own
          history already reaches back that far has nothing hypothetical to disclaim. */}
      {backfilled && !loading && !err && (
        <p style={{ margin: '-6px 0 12px', fontSize: 12, color: 'var(--text-dim)', lineHeight: 1.6 }}>
          {isKo() ? (
            <>
              <strong style={{ color: 'var(--text)' }}>{fmtMonth(backfilled.slice(0, 7))}</strong>부터 첫 거래 기록 전까지의 음영 구간은 <strong style={{ color: 'var(--text)' }}>가상</strong>입니다:
              처음 보유한 포지션을 같은 수량으로 유지했다고 보고 매일의 실제 종가와 환율로 평가한 값입니다. 실제 거래가 아니므로
              거래 내역, 매입 원가, 손익, 현금에는 영향을 주지 않습니다. 아직 상장되지 않았던 종목은 그 이전 달에는 표시되지 않습니다.
            </>
          ) : (
            <>
              The shaded periods from <strong style={{ color: 'var(--text)' }}>{fmtMonth(backfilled.slice(0, 7))}</strong> up to
              your first recorded trade are <strong style={{ color: 'var(--text)' }}>hypothetical</strong>: the position you opened
              with, held at those same share counts and valued at each day's real close and exchange rate. They come from no
              transaction of yours — your ledger, cost basis, gains and cash are untouched by this. A holding that hadn't listed
              yet is simply absent from the months before it existed.
            </>
          )}
        </p>
      )}
      {loading ? (
        <div className="loading">{daily ? t('Loading daily value…') : t('Loading monthly value…')}</div>
      ) : err ? (
        <div className="error">{t('Failed to load: {err}', { err })}</div>
      ) : data.length === 0 ? (
        <div className="loading">{daily ? t('Not enough price history yet to chart daily value.') : t('Not enough price history yet to chart monthly value.')}</div>
      ) : metric === 'invested' && !hasInvested ? (
        // Every period on screen is backfilled (before the first recorded trade), so what was
        // paid isn't known: say so instead of drawing empty bars on a meaningless scale.
        <div className="loading">{t('No cost basis for these periods: they come before your first recorded trade, so what you paid is not known. Pick a range that includes your trades, or switch to Value.')}</div>
      ) : (
        <>
          <div style={{ width: '100%', height: 340 }}>
            <ResponsiveContainer>
              <ComposedChart data={chartData} margin={{ top: 28, right: 12, left: 0, bottom: 0 }}>
                <CartesianGrid stroke="var(--border)" strokeDasharray="3 3" />
                {/* Everything left of your first recorded trade is reconstructed, not lived. */}
                {backfillBand && (
                  <ReferenceArea
                    x1={backfillBand.x1} x2={backfillBand.x2}
                    fill="var(--text-dim)" fillOpacity={0.09} stroke="none"
                    label={{ value: t('backfilled'), position: 'insideTopLeft', fill: DIM, fontSize: 10 }}
                  />
                )}
                <XAxis dataKey={daily ? 'date' : 'month'} tickFormatter={daily ? fmtDay : fmtMonth} stroke="var(--text-dim)" fontSize={11} minTickGap={20} scale="band" />
                {sharesLog ? (
                  <YAxis
                    key="log" stroke="var(--text-dim)" fontSize={11} width={52} tickFormatter={fmtCompact}
                    scale="log" domain={['auto', 'auto']} allowDataOverflow
                  />
                ) : (
                  <YAxis
                    key="linear" stroke="var(--text-dim)" fontSize={11} width={52} tickFormatter={fmtCompact}
                    // Headroom so the on-bar total labels aren't clipped.
                    domain={[0, max => (max > 0 ? max * (shares ? 1.05 : 1.18) : 1)]}
                  />
                )}
                {/* Right-hand scale for the FX overlay, zoomed to the rate's own range so
                    its swings are visible next to the much larger value scale. */}
                {fxOn && (
                  <YAxis
                    yAxisId="fx" orientation="right" stroke={FX_COLOR} fontSize={10} width={46}
                    tickFormatter={fmtFx}
                    domain={[min => (min > 0 ? min * 0.97 : 0), max => (max > 0 ? max * 1.03 : 1)]}
                  />
                )}
                <Tooltip cursor={false} content={<ChartTooltip ccy={ccy} symbols={symbols} hoverKey={hoverKey} daily={daily} metric={metric} />} />
                {/* Shares: one stepped line per holding, never stacked. */}
                {shares && shownSec.map((s) => {
                  const i = symbols.findIndex(x => x.key === s.key);
                  const dim = hoverKey && hoverKey !== s.key;
                  return (
                    <Line
                      key={s.key} dataKey={s.key} name={s.symbol} type="stepAfter"
                      stroke={seriesColor(s.symbol, i)} strokeWidth={hoverKey === s.key ? 3 : 1.75}
                      strokeOpacity={dim ? 0.2 : 1} dot={false} activeDot={{ r: 3 }}
                      isAnimationActive={false}
                      onMouseEnter={() => setHoverKey(s.key)}
                      onMouseLeave={() => setHoverKey(null)}
                    />
                  );
                })}
                {!shares && shown.map((s) => {
                  const i = symbols.findIndex(x => x.key === s.key);
                  const isTop = s.key === shown[shown.length - 1].key;
                  const dim = hoverKey && hoverKey !== s.key;
                  const cashCcy = cashCcyOf(s.symbol);
                  return (
                    <Bar
                      key={s.key} dataKey={s.key} name={s.symbol} stackId="v"
                      fill={seriesColor(s.symbol, i)} maxBarSize={72} fillOpacity={dim ? 0.25 : 1}
                      radius={isTop ? [2, 2, 0, 0] : [0, 0, 0, 0]}
                      // A hairline in the panel colour separates touching segments, so the
                      // cash bands read as their own blocks rather than one mass. Skipped
                      // when the bars are too thin for it: a daily view over a couple of years
                      // is ~1px per bar, and a 1px stroke would paint the whole band dark.
                      stroke="var(--panel)" strokeWidth={cashCcy && visible.length <= HAIRLINE_MAX_BARS ? 1 : 0}
                      onMouseEnter={() => setHoverKey(s.key)}
                      onMouseLeave={() => setHoverKey(null)}
                    >
                      {/* Currency glyph inside each cash band — identity without colour. */}
                      {cashCcy && CASH_GLYPH[cashCcy] && <LabelList content={makeCashLabel(cashCcy)} />}
                      {/* Shares held, inside the segment, when the stack is short enough. */}
                      {!cashCcy && showVolume && <LabelList content={makeVolumeLabel(chartData, s.key)} />}
                      {/* On-bar total value + period-over-period % change (DoD daily, MoM monthly). */}
                      {isTop && !isFiltered && <LabelList content={makeTotalLabel(chartData)} />}
                      {/* The FX rate that valued this bar, at its foot (bottom segment only). */}
                      {s.key === shown[0].key && fxOn && <LabelList content={makeFxLabel(chartData)} />}
                    </Bar>
                  );
                })}
                {/* What you had invested in the holdings on screen, over the value bars:
                    the gap to the top of each bar is the gain. */}
                {metric === 'value' && hasInvested && (
                  <Line
                    dataKey="investedLine" name={t('Invested')} type="linear"
                    stroke={INVESTED_COLOR} strokeWidth={2}
                    dot={chartData.length <= 40 ? { r: 2, fill: INVESTED_COLOR, strokeWidth: 0 } : false}
                    activeDot={{ r: 3, fill: INVESTED_COLOR }}
                    isAnimationActive={false}
                  />
                )}
                {/* USD/KRW overlay on the right axis — declared last so it draws over the
                    bars. Shows how much of the trend is the currency rather than the stocks. */}
                {fxOn && (
                  <Line
                    yAxisId="fx" dataKey="fx" name="USD/KRW" type="monotone"
                    stroke={FX_COLOR} strokeWidth={1.5} strokeDasharray="4 3"
                    dot={false} activeDot={{ r: 3, fill: FX_COLOR }}
                    isAnimationActive={false}
                    connectNulls
                  />
                )}
              </ComposedChart>
            </ResponsiveContainer>
          </div>

          {/* Money in and out: what was bought (up) and sold (down) each period, stacked by
              holding in the same colours, on the same time axis as the chart above. */}
          {flowSyms.length > 0 && (
            <>
              <div style={{ fontSize: 12, color: 'var(--text-dim)', margin: '10px 0 2px 52px' }}>
                {daily ? t('Bought and sold each day ({ccy})', { ccy }) : t('Bought and sold each month ({ccy})', { ccy })}
                <span style={{ marginLeft: 8, fontSize: 11 }}>
                  {t('Buys at cost above the line, sales at their proceeds below. Deposits and withdrawals of cash are not included.')}
                </span>
              </div>
              <div style={{ width: '100%', height: 130 }}>
                <ResponsiveContainer>
                  <ComposedChart data={flowData} stackOffset="sign" margin={{ top: 4, right: fxOn ? 58 : 12, left: 0, bottom: 0 }}>
                    <CartesianGrid stroke="var(--border)" strokeDasharray="3 3" vertical={false} />
                    <XAxis dataKey={daily ? 'date' : 'month'} hide />
                    <YAxis stroke="var(--text-dim)" fontSize={10} width={52} tickFormatter={fmtCompact} />
                    <ReferenceLine y={0} stroke="var(--text-dim)" />
                    <Tooltip cursor={{ fill: 'var(--panel-2)', fillOpacity: 0.5 }} content={<FlowTooltip ccy={ccy} symbols={flowSyms} daily={daily} hot={flowHot}
                      colorOf={s => seriesColor(s.symbol, symbols.findIndex(x => x.key === s.key))} />} />
                    {flowSyms.flatMap(s => {
                      const i = symbols.findIndex(x => x.key === s.key);
                      const dim = hoverKey && hoverKey !== s.key;
                      const common = {
                        stackId: 'flow', fill: seriesColor(s.symbol, i), fillOpacity: dim ? 0.2 : 1, maxBarSize: 72,
                        isAnimationActive: false,
                        onMouseLeave: () => { setHoverKey(null); setFlowHot(null); },
                      };
                      const enter = side => () => { setHoverKey(s.key); setFlowHot({ key: s.key, side }); };
                      return [
                        <Bar key={`b_${s.key}`} dataKey={`b_${s.key}`} name={s.symbol} {...common} onMouseEnter={enter('buy')} />,
                        <Bar key={`x_${s.key}`} dataKey={`x_${s.key}`} name={s.symbol} {...common} onMouseEnter={enter('sell')} />,
                      ];
                    })}
                  </ComposedChart>
                </ResponsiveContainer>
              </div>
            </>
          )}

          {/* Scrollable, interactive legend. Hovering an item highlights that stock's
              segments in the chart (and vice-versa) via the shared hoverKey. */}
          <div
            style={{
              display: 'flex', flexWrap: 'wrap', gap: '4px 14px',
              maxHeight: 92, overflowY: 'auto', marginTop: 10, paddingTop: 8,
              borderTop: '1px solid var(--border)',
            }}
          >
            {metric === 'value' && hasInvested && (
              <div
                title={t('What you had invested in the holdings on screen')}
                style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11, cursor: 'default' }}
              >
                <span style={{ width: 10, height: 0, borderTop: `2px solid ${INVESTED_COLOR}`, flexShrink: 0 }} />
                <span style={{ color: 'var(--text)' }}>{t('Invested')}</span>
              </div>
            )}
            {fxOn && (
              <div
                title={t('USD/KRW rate used to value each period (right axis)')}
                style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11, cursor: 'default' }}
              >
                <span style={{ width: 10, height: 0, borderTop: `2px dashed ${FX_COLOR}`, flexShrink: 0 }} />
                <span style={{ color: 'var(--text)' }}>USD/KRW</span>
              </div>
            )}
            {symbols.filter(s => !shares || !isCashSym(s.symbol)).map((s) => {
              const i = symbols.findIndex(x => x.key === s.key);
              const on = hoverKey === s.key;
              const off = picked != null && !picked.has(s.key); // filtered out
              const dim = off || (hoverKey && !on);
              return (
                <div
                  key={s.key}
                  onMouseEnter={() => setHoverKey(s.key)}
                  onMouseLeave={() => setHoverKey(null)}
                  onClick={() => toggleKey(s.key)}
                  title={off ? t('Click to show {name}', { name: s.symbol }) : t('Click to hide {name}', { name: s.symbol })}
                  style={{
                    display: 'flex', alignItems: 'center', gap: 6, fontSize: 11, cursor: 'pointer',
                    userSelect: 'none',
                    fontWeight: on ? 700 : 400, opacity: dim ? 0.4 : 1,
                    textDecoration: off ? 'line-through' : 'none',
                  }}
                >
                  {/* Cash swatches carry the same glyph drawn on the bar, so the legend
                      and the segment are matched by shape as well as colour. */}
                  <span
                    style={{
                      width: 10, height: 10, borderRadius: 2, flexShrink: 0,
                      background: seriesColor(s.symbol, i),
                      display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
                      fontSize: 8, fontWeight: 700, color: '#0d1117', lineHeight: 1,
                    }}
                  >
                    {cashCcyOf(s.symbol) ? (CASH_GLYPH[cashCcyOf(s.symbol)] || '') : ''}
                  </span>
                  <span style={{ color: 'var(--text)' }}>{prettySym(s.symbol)}</span>
                </div>
              );
            })}
          </div>
        </>
      )}
    </div>
  );
}
