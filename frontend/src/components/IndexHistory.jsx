import { useEffect, useMemo, useRef, useState } from 'react';
import { LineChart, Line, XAxis, YAxis, Tooltip, ResponsiveContainer, CartesianGrid } from 'recharts';
import { api } from '../api.js';
import { t, locale } from '../i18n.jsx';
import { sliceDays, periodStats, downsample } from '../indexSeries.js';

// Asks for every stored close: S&P 500 history starts in 1927. Matches MAX_PRICE_DAYS
// in routes/prices.js.
const ALL_DAYS = 40000;

const PRESETS = [
  { label: '1M', days: 30 },
  { label: '6M', days: 180 },
  { label: '1Y', days: 365 },
  { label: '5Y', days: 1825 },
  { label: '10Y', days: 3650 },
  { label: '20Y', days: 7300 },
  { label: 'Max', days: null },
];

const LOG_KEY = 'indexHistoryLog';
const readLog = () => { try { return localStorage.getItem(LOG_KEY) === '1'; } catch { return false; } };
const saveLog = v => { try { localStorage.setItem(LOG_KEY, v ? '1' : '0'); } catch { /* per-viewer convenience */ } };

// Every symbol's full history, fetched once per page load: switching periods is instant.
const cache = new Map();

function fmtNum(n, d = 2) {
  if (n == null || isNaN(n)) return '–';
  return Number(n).toLocaleString(undefined, { minimumFractionDigits: d, maximumFractionDigits: d });
}
function fmtPct(n, d = 1) {
  if (n == null || isNaN(n)) return '–';
  const pct = n * 100;
  const digits = Math.abs(pct) >= 1000 ? 0 : d; // +39,030%, not +39030.2%
  return `${n > 0 ? '+' : ''}${pct.toLocaleString(undefined, { minimumFractionDigits: digits, maximumFractionDigits: digits })}%`;
}
function fmtDate(s, long = true) {
  if (!s) return '';
  const dt = new Date(`${s}T00:00:00`);
  return isNaN(dt.getTime()) ? s : dt.toLocaleDateString(locale(), long ? { year: 'numeric', month: 'short', day: 'numeric' } : { year: 'numeric', month: 'short' });
}

/** Long-run price chart for one index, opened by clicking its card. */
export default function IndexHistory({ symbol, label, unit, onClose }) {
  const [rows, setRows] = useState(cache.get(symbol) || null);
  const [err, setErr] = useState(null);
  const [days, setDays] = useState(1825);
  const [log, setLog] = useState(readLog);
  const ref = useRef(null);

  useEffect(() => {
    let cancelled = false;
    setErr(null);
    if (cache.has(symbol)) { setRows(cache.get(symbol)); return undefined; }
    setRows(null);
    api.prices(symbol, ALL_DAYS)
      .then(d => {
        const r = (d.prices || [])
          .map(p => ({ d: String(p.trade_date).slice(0, 10), v: Number(p.close_px) }))
          .filter(p => p.v > 0);
        cache.set(symbol, r);
        if (!cancelled) setRows(r);
      })
      .catch(e => { if (!cancelled) setErr(e.message); });
    return () => { cancelled = true; };
  }, [symbol]);

  // Bring the chart into view when a card opens it.
  useEffect(() => { ref.current?.scrollIntoView?.({ behavior: 'smooth', block: 'nearest' }); }, [symbol]);

  const first = rows?.[0]?.d;
  const spanDays = rows?.length ? (Date.parse(rows.at(-1).d) - Date.parse(first)) / 86_400_000 : 0;
  // A preset at least as long as the history is the same as Max: hide it.
  const presets = PRESETS.filter(p => p.days == null || p.days < spanDays);
  const active = days != null && days >= spanDays ? null : days;

  const view = useMemo(() => (rows ? sliceDays(rows, active) : []), [rows, active]);
  const stats = useMemo(() => periodStats(view), [view]);
  const chart = useMemo(() => downsample(view, 1500), [view]);
  const longRange = view.length > 1 && (Date.parse(view.at(-1).d) - Date.parse(view[0].d)) / 86_400_000 > 3 * 365;

  const color = stats?.change > 0 ? 'up' : stats?.change < 0 ? 'down' : '';

  return (
    <div className="panel ix-history" ref={ref}>
      <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', flexWrap: 'wrap', gap: 12 }}>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
          <h2 style={{ margin: 0 }}>{t('{name} — history', { name: t(label) })} <span style={{ fontSize: 11, textTransform: 'none', letterSpacing: 0 }}>{symbol}</span></h2>
          {first && <span style={{ fontSize: 11, color: 'var(--text-dim)' }}>{t('Data from {from} to {to}', { from: fmtDate(first), to: fmtDate(rows.at(-1).d) })}</span>}
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          {presets.map(p => (
            <button key={p.label} className={`btn ${active === p.days ? '' : 'ghost'}`} aria-pressed={active === p.days} onClick={() => setDays(p.days)}
              title={p.days == null && first ? t('All history, from {date}', { date: fmtDate(first) }) : undefined}>
              {t(p.label)}
            </button>
          ))}
          <label className="ix-log" title={t('Equal distances mean equal percentage moves, so old and recent swings compare fairly')}>
            <input type="checkbox" checked={log} onChange={e => { setLog(e.target.checked); saveLog(e.target.checked); }} /> {t('Log scale')}
          </label>
          <button className="btn ghost" onClick={onClose} aria-label={t('Close chart')} title={t('Close chart')}>✕</button>
        </div>
      </div>

      {err ? (
        <div className="error">{t('Failed to load: {err}', { err })}</div>
      ) : !rows ? (
        <div className="loading">{t('Loading history…')}</div>
      ) : view.length < 2 ? (
        <div className="loading">{t('No data — backfill')} <code>{symbol}</code>.</div>
      ) : (
        <>
          <div className="ix-stats">
            <div>
              <span>{t('Change over period')}</span>
              <strong className={color}>{fmtPct(stats.change)}</strong>
              <small>{fmtNum(view[0].v)} → {fmtNum(view.at(-1).v)} {unit}</small>
            </div>
            {stats.cagr != null && (
              <div>
                <span>{t('Per year (CAGR)')}</span>
                <strong className={stats.cagr >= 0 ? 'up' : 'down'}>{fmtPct(stats.cagr)}</strong>
                <small>{t('{n} years', { n: stats.years.toFixed(1) })}</small>
              </div>
            )}
            <div>
              <span>{t('Period high')}</span>
              <strong>{fmtNum(stats.high.v)}</strong>
              <small>{fmtDate(stats.high.d)} · {t('now {pct}', { pct: fmtPct(stats.fromHigh) })}</small>
            </div>
            <div>
              <span>{t('Period low')}</span>
              <strong>{fmtNum(stats.low.v)}</strong>
              <small>{fmtDate(stats.low.d)}</small>
            </div>
            <div>
              <span>{t('Max Drawdown')}</span>
              <strong className="down">{fmtPct(stats.maxDD.pct)}</strong>
              <small>{fmtDate(stats.maxDD.peak, false)} → {fmtDate(stats.maxDD.trough, false)}</small>
            </div>
          </div>

          <div style={{ width: '100%', height: 320, marginTop: 12 }}>
            <ResponsiveContainer>
              <LineChart data={chart} margin={{ top: 4, right: 8, bottom: 0, left: 0 }}>
                <CartesianGrid stroke="var(--border)" strokeDasharray="3 3" />
                <XAxis dataKey="d" stroke="var(--text-dim)" fontSize={11} minTickGap={48}
                  tickFormatter={d => (longRange ? d.slice(0, 4) : d.slice(2, 10))} />
                <YAxis stroke="var(--text-dim)" fontSize={11} width={60}
                  scale={log ? 'log' : 'auto'} domain={['auto', 'auto']} allowDataOverflow={false}
                  tickFormatter={v => Number(v).toLocaleString(undefined, { maximumFractionDigits: v < 100 ? 1 : 0 })} />
                <Tooltip contentStyle={{ background: 'var(--panel)', border: '1px solid var(--border)' }}
                  labelFormatter={d => fmtDate(d)} formatter={v => [`${fmtNum(v)} ${unit}`, t(label)]} />
                <Line type="monotone" dataKey="v" stroke="var(--accent)" dot={false} strokeWidth={1.6} isAnimationActive={false} />
              </LineChart>
            </ResponsiveContainer>
          </div>
        </>
      )}
    </div>
  );
}
