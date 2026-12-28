import { useEffect, useMemo, useState } from 'react';
import { LineChart, Line, XAxis, YAxis, Tooltip, ResponsiveContainer, CartesianGrid, ReferenceLine } from 'recharts';
import { api } from '../api.js';
import { t, locale } from '../i18n.jsx';

function fmtNum(n, digits = 2) {
  if (n == null || isNaN(n)) return '–';
  return Number(n).toLocaleString(undefined, { minimumFractionDigits: digits, maximumFractionDigits: digits });
}

function fmtPct(n, digits = 2) {
  if (n == null || isNaN(n)) return '–';
  return `${(Number(n) * 100).toFixed(digits)}%`;
}

// Conventional abbreviation for the runtime's local timezone (e.g. "Korea Standard
// Time" → "KST", "Pacific Daylight Time" → "PDT"). Derived from the initials of the
// long zone name so it adapts to wherever the app runs and to DST. Falls back to the
// short name (which may be "GMT+9") if no usable long name is available.
function tzAbbrev(date = new Date()) {
  const longName = new Intl.DateTimeFormat('en-US', { timeZoneName: 'long' })
    .formatToParts(date).find(p => p.type === 'timeZoneName')?.value || '';
  if (/coordinated universal/i.test(longName)) return 'UTC';
  const initials = longName.match(/\b[A-Z]/g);
  if (initials && initials.length >= 2) return initials.join('');
  return new Intl.DateTimeFormat(undefined, { timeZoneName: 'short' })
    .formatToParts(date).find(p => p.type === 'timeZoneName')?.value || '';
}

// "Data as of" caption from a YYYY-MM-DD string. Parsed as local time
// (not UTC) so the date doesn't slip a day in negative-offset zones.
function AsOf({ date }) {
  if (!date) return null;
  const dt = new Date(`${String(date).slice(0, 10)}T00:00:00`);
  if (isNaN(dt.getTime())) return null;
  const s = dt.toLocaleDateString(locale(), { month: 'short', day: 'numeric', year: 'numeric' });
  return <span style={{ fontSize: 11, color: 'var(--text-dim)' }}>{t('Data as of {date}', { date: s })}</span>;
}

// Period presets. 'Max' asks for more history than any pair actually has, so the
// series simply starts at its first available point (KRW=X begins 2003-12-01).
const PRESETS = [
  { label: '6M', days: 180 },
  { label: '1Y', days: 365 },
  { label: '3Y', days: 1095 },
  { label: '5Y', days: 1825 },
  { label: 'Max', days: 20000 },
];

// Upper bound accepted by the custom-period input; matches MAX_PRICE_DAYS on the
// /prices route, so anything the backend will serve is reachable from the UI.
const MAX_DAYS = 20000;

// Trailing windows for the three average stats. Kept separate from MAX_DAYS —
// the 5y average must stay 5y even though we now fetch far more history than that.
const AVG_WINDOWS = { y1: 365, y3: 1095, y5: 1825 };

/**
 * FX rate card with chart, trailing averages, and a live overlay. Defaults to USD/KRW
 * (`KRW=X`, "KRW per USD") but is reusable for any FX pair — e.g. JPY/KRW via
 * symbol="JPYKRW=X", unit="KRW per JPY", pairShort="KRW/JPY".
 */
export default function FxRateCard({
  symbol = 'KRW=X',
  title = 'KRW / USD Exchange Rate',
  unit = 'KRW per USD',
  pairShort = 'KRW/USD',
  reloadKey = 0, // bumped by the Overview to re-fetch the stored series
}) {
  const [days, setDays] = useState(180); // default: last 6 months
  const [draft, setDraft] = useState('180'); // custom-period input buffer
  const [draftNote, setDraftNote] = useState(null); // why a custom period was rejected/clamped
  const [data, setData] = useState(null);
  const [history, setHistory] = useState(null); // full 5y series, for the averages
  const [err, setErr] = useState(null);
  const [loading, setLoading] = useState(true);
  const [live, setLive] = useState(null);          // { price, time, market_state } real-time quote
  const [liveLoading, setLiveLoading] = useState(false);
  const [liveErr, setLiveErr] = useState(null);

  const getLive = () => {
    setLiveLoading(true);
    setLiveErr(null);
    api.liveQuotes([symbol])
      .then(d => {
        const q = d.quotes?.[symbol];
        if (q && q.price != null) setLive(q);
        else throw new Error(t('No live quote'));
      })
      .catch(e => setLiveErr(e.message))
      .finally(() => setLiveLoading(false));
  };

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setErr(null);
    api.prices(symbol, days)
      .then(d => { if (!cancelled) setData(d); })
      .catch(e => { if (!cancelled) setErr(e.message); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [symbol, days, reloadKey]);

  // Fetch the whole series once so the 1Y/3Y/5Y averages stay fixed
  // regardless of the chart's selected period.
  useEffect(() => {
    let cancelled = false;
    api.prices(symbol, MAX_DAYS)
      .then(d => { if (!cancelled) setHistory(d.prices || []); })
      .catch(() => { /* averages just show – if this fails */ });
    return () => { cancelled = true; };
  }, [symbol, reloadKey]);

  // On load, pull the live rate automatically (live while the FX market is open, else
  // the latest close) so the card reflects the current rate without a manual click.
  useEffect(() => { getLive(); /* eslint-disable-next-line */ }, [symbol, reloadKey]);

  // Average close over the most recent N days of the 5y history.
  const averages = useMemo(() => {
    const rows = (history || [])
      .map(p => ({ t: (p.trade_date || '').slice(0, 10), v: Number(p.close_px) }))
      .filter(r => r.t && !isNaN(r.v));
    const avgOver = nDays => {
      if (rows.length === 0) return null;
      const cutoff = new Date();
      cutoff.setDate(cutoff.getDate() - nDays);
      const cut = cutoff.toISOString().slice(0, 10);
      const sel = rows.filter(r => r.t >= cut);
      if (sel.length === 0) return null;
      return sel.reduce((a, r) => a + r.v, 0) / sel.length;
    };
    return { y1: avgOver(AVG_WINDOWS.y1), y3: avgOver(AVG_WINDOWS.y3), y5: avgOver(AVG_WINDOWS.y5) };
  }, [history]);

  const chartData = useMemo(
    () => (data?.prices || []).map(p => ({
      date: (p.trade_date || '').slice(0, 10),
      rate: Number(p.close_px),
    })),
    [data]
  );

  const first = chartData[0]?.rate;
  const last = chartData.at(-1)?.rate;
  const change = first != null && last != null ? last - first : null;
  const changePct = first ? change / first : null;
  const changeColor = change == null ? '' : change > 0 ? 'up' : change < 0 ? 'down' : '';

  // Human label for the selected window: a preset name (6M/1Y/…) or "<n> days".
  const periodLabel = PRESETS.find(p => p.days === days)?.label || t(days === 1 ? '{n} day' : '{n} days', { n: days });
  // Small rates (e.g. KRW/JPY ≈ 9.5) need decimals on the Y axis; large ones (KRW/USD ≈ 1500) don't.
  const yDigits = last != null && Math.abs(last) < 100 ? 2 : 0;

  // Apply the custom period. Always reflects the accepted value back into the input and
  // says why when it differs — silently ignoring bad or over-cap input made the button
  // look broken (asking for more than MAX_DAYS while already at MAX_DAYS is a no-op
  // state-wise, so nothing refetched and nothing explained itself).
  const applyDraft = () => {
    const n = Math.round(Number(draft));
    if (!Number.isFinite(n) || n < 1) {
      setDraftNote(t('Enter a whole number of days (1 or more).'));
      return;
    }
    const clamped = Math.min(n, MAX_DAYS);
    setDraftNote(
      clamped !== n
        ? t('Capped at {n} days — the full history we hold.', { n: clamped.toLocaleString() })
        : null
    );
    setDays(clamped);
    setDraft(String(clamped));
  };

  return (
    <div className="panel">
      <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
        <h2 style={{ margin: 0 }}>{t(title)}</h2>
        <AsOf date={chartData.at(-1)?.date} />
      </div>

      <div style={{ display: 'flex', alignItems: 'center', gap: 16, marginTop: 12, flexWrap: 'wrap' }}>
        <div className="metric">
          {fmtNum(last)} <span className="unit">{t(unit)}</span>
        </div>
        {change != null && (
          <div className={changeColor} style={{ fontSize: 14 }}>
            {change > 0 ? '▲' : change < 0 ? '▼' : ''} {fmtNum(Math.abs(change))} ({fmtPct(changePct)})
            <span style={{ color: 'var(--text-dim)', marginLeft: 6 }}>{t('over {period}', { period: t(periodLabel) })}</span>
          </div>
        )}
        {/* Live-rate control grouped with its result, set apart from the period controls above. */}
        <div style={{ marginLeft: 'auto', display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
          {live && (
            <div style={{ fontSize: 13, color: '#f5a623', display: 'flex', alignItems: 'center', gap: 6 }}>
              <span style={{ display: 'inline-block', width: 18, borderTop: '2px dashed #f5a623' }} />
              {live.market_state === 'REGULAR' ? t('Live') : t('Latest close')} {fmtNum(live.price)} {pairShort}
              {live.time && <span style={{ color: 'var(--text-dim)' }}>· {new Date(live.time).toLocaleString(locale())} {tzAbbrev(new Date(live.time))}</span>}
            </div>
          )}
          {liveErr && <span style={{ fontSize: 12, color: 'var(--red)' }}>{t('Live rate failed: {err}', { err: liveErr })}</span>}
          <button className="btn" onClick={getLive} disabled={liveLoading} title={t('Fetch the current real-time {pair} rate and overlay it on the chart as a dashed line', { pair: pairShort })}>
            {liveLoading ? t('Fetching…') : t('↻ Get live rate')}
          </button>
        </div>
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 16, marginTop: 14 }}>
        <AvgStat label={t('1-Year Avg')} value={averages.y1} current={last} unit={pairShort} />
        <AvgStat label={t('3-Year Avg')} value={averages.y3} current={last} unit={pairShort} />
        <AvgStat label={t('5-Year Avg')} value={averages.y5} current={last} unit={pairShort} />
      </div>

      {/* Chart period controls — placed just above the chart they drive. */}
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'flex-end', gap: 8, flexWrap: 'wrap', marginTop: 16 }}>
        {PRESETS.map(p => (
          <button
            key={p.label}
            className={`btn ${days === p.days ? '' : 'ghost'}`} aria-pressed={days === p.days}
            onClick={() => { setDays(p.days); setDraft(String(p.days)); setDraftNote(null); }}
          >
            {t(p.label)}
          </button>
        ))}
        <input
          type="number"
          min={1}
          max={MAX_DAYS}
          value={draft}
          onChange={e => setDraft(e.target.value)}
          onKeyDown={e => { if (e.key === 'Enter') applyDraft(); }}
          style={{
            width: 80,
            background: 'var(--panel-2)',
            border: '1px solid var(--border)',
            borderRadius: 6,
            color: 'var(--text)',
            padding: '6px 8px',
            fontSize: 13,
            fontVariantNumeric: 'tabular-nums',
          }}
        />
        <span style={{ fontSize: 12, color: 'var(--text-dim)' }}>{t('days')}</span>
        <button className="btn" onClick={applyDraft}>{t('Apply')}</button>
      </div>

      {draftNote && (
        <div style={{ fontSize: 12, color: 'var(--text-dim)', textAlign: 'right', marginTop: 6 }}>
          {draftNote}
        </div>
      )}

      {loading && !data ? (
        <div className="loading">{t('Loading exchange rate…')}</div>
      ) : err ? (
        <div className="error">{t('Failed to load: {err}', { err })}</div>
      ) : chartData.length === 0 ? (
        <div className="loading">{t('No FX history yet — backfill')} <code>{symbol}</code>.</div>
      ) : (
        <div style={{ width: '100%', height: 300, marginTop: 12 }}>
          <ResponsiveContainer>
            <LineChart data={chartData}>
              <CartesianGrid stroke="var(--border)" strokeDasharray="3 3" />
              <XAxis dataKey="date" stroke="var(--text-dim)" fontSize={11} minTickGap={40} />
              <YAxis stroke="var(--text-dim)" fontSize={11} domain={['auto', 'auto']} tickFormatter={v => fmtNum(v, yDigits)} width={48} />
              <Tooltip
                contentStyle={{ background: 'var(--panel)', border: '1px solid var(--border)' }}
                formatter={v => [`${fmtNum(v)} ${pairShort}`, t('Rate')]}
              />
              <Line type="monotone" dataKey="rate" stroke="var(--accent)" dot={false} strokeWidth={2} />
              {live?.price != null && (
                // Real-time rate as a dashed horizontal line — distinct from the EOD close series.
                <ReferenceLine
                  y={live.price}
                  stroke="#f5a623"
                  strokeDasharray="6 4"
                  strokeWidth={2}
                  ifOverflow="extendDomain"
                  label={{ value: `${t('Live')} ${fmtNum(live.price)}`, position: 'insideTopRight', fill: '#f5a623', fontSize: 11 }}
                />
              )}
            </LineChart>
          </ResponsiveContainer>
        </div>
      )}
    </div>
  );
}

// One average figure, with the current rate's deviation from that average.
function AvgStat({ label, value, current, unit = 'KRW/USD' }) {
  const diffPct = value && current != null ? current / value - 1 : null;
  const color = diffPct == null ? '' : diffPct > 0 ? 'up' : diffPct < 0 ? 'down' : '';
  return (
    <div style={{ textAlign: 'left' }}>
      <div className="metric-label">{label}</div>
      <div style={{ fontSize: 18, fontWeight: 600, fontVariantNumeric: 'tabular-nums' }}>
        {fmtNum(value)} <span style={{ fontSize: 11, color: 'var(--text-dim)', fontWeight: 400 }}>{unit}</span>
      </div>
      {diffPct != null && (
        <div className={color} style={{ fontSize: 12 }}>
          {t('now {pct} vs avg', { pct: `${diffPct > 0 ? '+' : ''}${fmtPct(diffPct)}` })}
        </div>
      )}
    </div>
  );
}
