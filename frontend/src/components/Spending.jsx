import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Bar, BarChart, CartesianGrid, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { api } from '../api.js';
import { t } from '../i18n.jsx';
import { GROUPS, REST, applySubsidies, colorOf, cost, counts, groupOf, isFixed, monthOf, summarize } from '../spending.js';

/**
 * Spending: a year of card and pay-app transactions (imported from statements, stored one
 * row per transaction), what they add up to, where the money went month by month and by
 * category, the shops it went to most, and every item, with its category open to change.
 */

const won = n => (n == null ? '–' : `₩${Math.round(n).toLocaleString('ko-KR')}`);
const wonShort = n => {
  const a = Math.abs(n);
  if (a >= 1e6) return `₩${(n / 1e6).toFixed(a >= 1e8 ? 0 : 1)}M`;
  if (a >= 1e3) return `₩${Math.round(n / 1e3)}K`;
  return `₩${Math.round(n)}`;
};

// Labels are literal t() calls so the translation check can see them.
function catLabel(c) {
  switch (c) {
    case 'dining': return t('Dining out');
    case 'cafe': return t('Cafés & bakeries');
    case 'groceries': return t('Groceries & convenience');
    case 'shopping': return t('Shopping');
    case 'health': return t('Health & medical');
    case 'education': return t('Education & lessons');
    case 'transport': return t('Transport & car');
    case 'travel': return t('Travel');
    case 'housing': return t('Rent & housing');
    case 'utilities': return t('Utilities');
    case 'bills': return t('Insurance & fees');
    case 'subscriptions': return t('Subscriptions');
    case 'leisure': return t('Leisure');
    case 'personal': return t('Personal care');
    case 'points': return t('Card points');
    case REST: return t('Everything else');
    default: return t('Other');
  }
}
// A chart group: housing stands for rent and utilities together.
const groupLabel = g => (g === 'housing' ? t('Rent & utilities') : catLabel(g));
function sourceLabel(s) {
  if (s === 'fixed') return t('Fixed monthly');
  if (s === 'nh') return t('NH Card');
  if (s === 'hyundai') return t('Hyundai Card');
  if (s === 'kb') return t('KB Kookmin Card');
  if (s === 'naverpay') return t('Naver Pay');
  return s;
}
function monthLabel(m) {
  return [t('Jan'), t('Feb'), t('Mar'), t('Apr'), t('May'), t('Jun'), t('Jul'), t('Aug'), t('Sep'), t('Oct'), t('Nov'), t('Dec')][m];
}

// The company's share in the chart: hatched rather than a ninth hue.
const HATCH = 'repeating-linear-gradient(45deg, var(--text-dim) 0 1.5px, transparent 1.5px 4px)';
function HatchSwatch() {
  return <span className="spend-swatch" style={{ background: HATCH, outline: '1px solid var(--text-dim)', outlineOffset: -1 }} aria-hidden="true" />;
}

function Swatch({ color }) {
  return <span className="spend-swatch" style={{ background: color }} aria-hidden="true" />;
}

function Tile({ label, value, sub }) {
  return (
    <div className="panel">
      <div className="metric-label">{label}</div>
      <div className="metric" style={{ fontSize: 20 }}>{value}</div>
      {sub && <div style={{ fontSize: 12, color: 'var(--text-dim)', marginTop: 4, lineHeight: 1.4 }}>{sub}</div>}
    </div>
  );
}

/** A month's breakdown; `hot` is the segment under the pointer, whose line is highlighted. */
function MonthTip({ active, payload, label, series, hot }) {
  if (!active || !payload?.length) return null;
  const row = payload[0].payload;
  const parts = series.filter(x => row[x.key]).sort((a, b) => row[b.key] - row[a.key]);
  return (
    <div className="spend-tip">
      <div className="spend-tip-head"><span>{monthLabel(label)}</span><strong>{won(row.total)}</strong></div>
      {parts.map(x => (
        <div key={x.key} className={`spend-tip-row${hot === x.key ? ' hot' : ''}`}><Swatch color={x.color} /><span>{x.label}</span><span className="num">{won(row[x.key])}</span></div>
      ))}
      {row.company > 0 && (
        <div className={`spend-tip-row spend-tip-company${hot === 'company' ? ' hot' : ''}`}><HatchSwatch /><span>{t('Paid by the company')}</span><span className="num">{won(row.company)}</span></div>
      )}
    </div>
  );
}

/**
 * A dropdown of checkboxes, one per category, with All and None. `hidden` is the set of
 * unchecked categories. Closes on a click outside or Escape.
 */
function CategoryPicker({ categories, hidden, setHidden }) {
  const [open, setOpen] = useState(false);
  const box = useRef(null);
  useEffect(() => {
    if (!open) return undefined;
    const away = e => { if (box.current && !box.current.contains(e.target)) setOpen(false); };
    const esc = e => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('mousedown', away);
    document.addEventListener('keydown', esc);
    return () => { document.removeEventListener('mousedown', away); document.removeEventListener('keydown', esc); };
  }, [open]);
  const shown = categories.filter(c => !hidden.has(c.category));
  const flip = c => setHidden(h => { const n = new Set(h); n.has(c) ? n.delete(c) : n.add(c); return n; });
  const label = shown.length === categories.length ? t('All categories')
    : shown.length === 0 ? t('No categories')
    : shown.length === 1 ? catLabel(shown[0].category)
    : t('{n} of {m} categories', { n: shown.length, m: categories.length });
  return (
    <div className="spend-dd" ref={box}>
      <button type="button" className="spend-dd-button" aria-haspopup="true" aria-expanded={open} onClick={() => setOpen(o => !o)}>
        {shown.length === 1 && <Swatch color={colorOf(shown[0].category)} />}{label}<span className="spend-dd-caret" aria-hidden="true">▾</span>
      </button>
      {open && (
        <div className="spend-dd-menu" role="group" aria-label={t('Categories shown')}>
          <div className="spend-dd-actions">
            <button type="button" className="spend-pick-all" onClick={() => setHidden(new Set())} disabled={shown.length === categories.length}>{t('All')}</button>
            <button type="button" className="spend-pick-all" onClick={() => setHidden(new Set(categories.map(c => c.category)))} disabled={!shown.length}>{t('None')}</button>
          </div>
          {categories.map(c => (
            <label key={c.category} className="spend-dd-item">
              <input type="checkbox" checked={!hidden.has(c.category)} onChange={() => flip(c.category)} />
              <Swatch color={colorOf(c.category)} /><span>{catLabel(c.category)}</span>
              <span className="spend-dd-amount">{wonShort(c.total)}</span>
            </label>
          ))}
        </div>
      )}
    </div>
  );
}

/**
 * Spending per month with the monthly average as a dashed line, stacked by category, for the
 * categories checked in the dropdown. Clicking a month lists its items below.
 */
function MonthlyChart({ s, onPick, picked }) {
  // Unchecked categories, so a category new to the list (another year, the company switch)
  // starts out checked.
  const [hidden, setHidden] = useState(() => new Set());
  const shown = s.categories.filter(c => !hidden.has(c.category));
  const all = shown.length === s.categories.length;
  let view;
  if (all) {
    view = {
      rows: s.months,
      series: GROUPS.filter(g => s.months.some(r => r[g])).map(g => ({ key: g, label: groupLabel(g), color: colorOf(g) })),
      total: s.total, company: s.company, perMonth: s.perMonth,
    };
  } else {
    // The checked categories, summed into their colour groups (one category alone keeps its own name).
    const groups = GROUPS.map(g => ({ g, cats: shown.filter(c => groupOf(c.category) === g) })).filter(x => x.cats.length);
    const total = shown.reduce((a, c) => a + c.total, 0);
    view = {
      rows: s.months.map(r => {
        const row = { m: r.m, total: 0, company: 0 };
        for (const { g, cats } of groups) {
          row[g] = cats.reduce((a, c) => a + c.months[r.m], 0);
          row.total += row[g];
          row.company += cats.reduce((a, c) => a + c.company[r.m], 0);
        }
        return row;
      }),
      series: groups.map(({ g, cats }) => ({ key: g, label: cats.length === 1 ? catLabel(cats[0].category) : groupLabel(g), color: colorOf(g) })),
      total,
      company: shown.reduce((a, c) => a + c.company.reduce((x, v) => x + v, 0), 0),
      perMonth: shown.length && s.monthsCounted ? total / s.monthsCounted : null,
    };
  }
  const { rows, series } = view;
  const company = view.company > 0;
  const [hot, setHot] = useState(null);   // the series whose segment is under the pointer
  // Clicking a month with one category checked lists just that category's items.
  const pickCategory = all ? undefined : shown.length === 1 ? shown[0].category : '';
  // Round ticks: a step of 1, 2 or 5 × a power of ten, about four of them.
  const top = Math.max(...rows.map(r => r.total + r.company), view.perMonth || 0, 1);
  const mag = 10 ** Math.floor(Math.log10(top / 4));
  const step = [1, 2, 5, 10].map(k => k * mag).find(v => top / v <= 5);
  const ticks = Array.from({ length: Math.ceil(top / step) + 1 }, (_, i) => i * step);
  return (
    <div className="panel">
      <div className="spend-chart-head">
        <h2>{t('Spending by month')}</h2>
        <CategoryPicker categories={s.categories} hidden={hidden} setHidden={setHidden} />
        {!all && shown.length > 0 && (
          <span className="spend-count" style={{ marginLeft: 0 }}>{t('{total} this year · {share} of all spending', { total: won(view.total), share: `${(view.total / s.total * 100).toFixed(1)}%` })}</span>
        )}
      </div>
      {shown.length > 0 && (
        <div className="spend-legend">
          {series.length > 1 && series.map(x => <span key={x.key}><Swatch color={x.color} />{x.label}</span>)}
          {company && <span><HatchSwatch />{t('Paid by the company')}</span>}
          <span><span className="spend-dash" aria-hidden="true" />{t('Monthly average')}</span>
        </div>
      )}
      {!shown.length && <p className="spend-note">{t('No category checked: pick one or more from the menu above, or All.')}</p>}
      <div style={{ height: 320, display: shown.length ? undefined : 'none' }}>
        <ResponsiveContainer>
          <BarChart data={rows} margin={{ top: 16, right: 12, bottom: 0, left: 8 }} barCategoryGap="22%"
            onClick={e => e?.activeLabel != null && onPick(picked === e.activeLabel ? null : e.activeLabel, pickCategory)}>
            <defs>
              <pattern id="spend-hatch" width="5" height="5" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
                <line x1="0" y1="0" x2="0" y2="5" stroke="var(--text-dim)" strokeWidth="1.5" />
              </pattern>
            </defs>
            <CartesianGrid vertical={false} stroke="var(--border)" />
            <XAxis dataKey="m" tickFormatter={monthLabel} tick={{ fill: 'var(--text-dim)', fontSize: 12 }} axisLine={{ stroke: 'var(--border)' }} tickLine={false} />
            <YAxis tickFormatter={wonShort} ticks={ticks} domain={[0, ticks.at(-1)]} tick={{ fill: 'var(--text-dim)', fontSize: 12 }} axisLine={false} tickLine={false} width={56} />
            <Tooltip content={<MonthTip series={series} hot={hot} />} cursor={{ fill: 'var(--panel-2)' }} />
            {series.map((x, i) => (
              <Bar key={x.key} dataKey={x.key} stackId="m" fill={x.color} stroke="var(--panel)" strokeWidth={2}
                radius={i === series.length - 1 && !company ? [4, 4, 0, 0] : 0} isAnimationActive={false} cursor="pointer"
                onMouseEnter={() => setHot(x.key)} onMouseLeave={() => setHot(null)} />
            ))}
            {company && (
              <Bar dataKey="company" stackId="m" fill="url(#spend-hatch)" stroke="var(--text-dim)" strokeWidth={1}
                radius={[4, 4, 0, 0]} isAnimationActive={false} cursor="pointer"
                onMouseEnter={() => setHot('company')} onMouseLeave={() => setHot(null)} />
            )}
            {view.perMonth != null && (
              <ReferenceLine y={view.perMonth} stroke="var(--text-dim)" strokeDasharray="4 4"
                label={{ value: t('average {v}', { v: wonShort(view.perMonth) }), position: 'insideTopRight', fill: 'var(--text-dim)', fontSize: 11 }} />
            )}
          </BarChart>
        </ResponsiveContainer>
      </div>
      {shown.length > 0 && <p className="spend-note">{t('Click a month to list its items below.')}</p>}
      <details className="spend-table-view" style={{ display: shown.length ? undefined : 'none' }}>
        <summary>{t('Show the figures as a table')}</summary>
        <div style={{ overflowX: 'auto' }}>
          <table>
            <thead><tr><th>{t('Category')}</th>{rows.map(r => <th key={r.m} className="num">{monthLabel(r.m)}</th>)}<th className="num">{t('Total')}</th></tr></thead>
            <tbody>
              {series.map(x => (
                <tr key={x.key}>
                  <td><Swatch color={x.color} />{x.label}</td>
                  {rows.map(r => <td key={r.m} className="num">{r[x.key] ? wonShort(r[x.key]) : ''}</td>)}
                  <td className="num">{wonShort(rows.reduce((a, r) => a + r[x.key], 0))}</td>
                </tr>
              ))}
              {company && (
                <tr><td><HatchSwatch />{t('Paid by the company')}</td>{rows.map(r => <td key={r.m} className="num">{r.company ? wonShort(r.company) : ''}</td>)}<td className="num">{wonShort(view.company)}</td></tr>
              )}
              <tr className="spend-total-row"><td>{company ? t('You paid') : t('Total')}</td>{rows.map(r => <td key={r.m} className="num">{wonShort(r.total)}</td>)}<td className="num">{wonShort(view.total)}</td></tr>
            </tbody>
          </table>
        </div>
      </details>
    </div>
  );
}

/** Each category's total as a bar against the largest, with its share and count. */
function CategoryTable({ s, onPick, picked }) {
  const max = Math.max(...s.categories.map(c => c.total), 1);
  return (
    <div className="panel">
      <h2>{t('Where it went')}</h2>
      <table className="spend-cats">
        <thead><tr><th>{t('Category')}</th><th style={{ width: '40%' }} /><th className="num">{t('Amount')}</th><th className="num">{t('Share')}</th><th className="num">{t('Items')}</th></tr></thead>
        <tbody>
          {s.categories.map(c => (
            <tr key={c.category} className={picked === c.category ? 'picked' : ''} onClick={() => onPick(picked === c.category ? null : c.category)} style={{ cursor: 'pointer' }}>
              <td><Swatch color={colorOf(c.category)} />{catLabel(c.category)}</td>
              <td><div className="spend-bar-bg"><div className="spend-bar" style={{ width: `${Math.max(c.total, 0) / max * 100}%`, background: colorOf(c.category) }} /></div></td>
              <td className="num">{won(c.total)}</td>
              <td className="num">{(c.share * 100).toFixed(1)}%</td>
              <td className="num">{c.count}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="spend-note">{t('Click a category to list its items below.')}</p>
    </div>
  );
}

function MerchantTables({ s }) {
  return (
    <div className="grid-2">
      <div className="panel">
        <h2>{t('Most money')}</h2>
        <table>
          <thead><tr><th>{t('Shop')}</th><th className="num">{t('Visits')}</th><th className="num">{t('Amount')}</th></tr></thead>
          <tbody>
            {s.merchants.slice(0, 12).map(b => (
              <tr key={b.name}><td><Swatch color={colorOf(b.category)} />{b.name}</td><td className="num">{b.count}</td><td className="num">{won(b.total)}</td></tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="panel">
        <h2>{t('Most often')}</h2>
        <table>
          <thead><tr><th>{t('Shop')}</th><th className="num">{t('Visits')}</th><th className="num">{t('Per visit')}</th><th className="num">{t('Amount')}</th></tr></thead>
          <tbody>
            {s.frequent.slice(0, 12).map(b => (
              <tr key={b.name}><td><Swatch color={colorOf(b.category)} />{b.name}</td><td className="num">{b.count}</td><td className="num">{won(b.total / b.count)}</td><td className="num">{won(b.total)}</td></tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function BigTable({ items }) {
  return (
    <table>
      <tbody>
        {items.map(x => (
          <tr key={x.id}>
            <td className="spend-date" style={{ width: 110 }}>{x.spent_at.slice(0, 10)}</td>
            <td><Swatch color={colorOf(x.category)} />{x.merchant}</td>
            <td style={{ color: 'var(--text-dim)', width: 190 }}>{catLabel(x.category)}</td>
            <td className="num" style={{ width: 120 }}>{won(cost(x))}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function statusPill(x) {
  if (x.status === 'cancelled') return <span className="pill">{t('cancelled')}</span>;
  if (x.status === 'unbilled') return <span className="pill amber" title={t('Approved, but the card statement shows no billing date for it.')}>{t('not billed')}</span>;
  if (x.kind === 'refund') return <span className="pill green">{t('refund')}</span>;
  if (x.kind === 'credit') return <span className="pill green">{t('points')}</span>;
  return null;
}

/** Every item, filterable, with its category open to change (kept through re-imports). */
function ItemTable({ items, categories, filter, setFilter, onCategory }) {
  const shown = useMemo(() => {
    const q = filter.q.trim().toLowerCase();
    return items.filter(x =>
      (filter.month == null || monthOf(x) === filter.month)
      && (!filter.category || x.category === filter.category)
      && (!filter.source || x.source === filter.source)
      && (!q || x.merchant.toLowerCase().includes(q))
    ).sort((a, b) => (filter.sort === 'amount' ? cost(b) - cost(a) : a.spent_at < b.spent_at ? 1 : -1));
  }, [items, filter]);
  const total = shown.filter(counts).reduce((a, x) => a + cost(x), 0);
  const sources = [...new Set(items.map(x => x.source))];
  const set = patch => setFilter(f => ({ ...f, ...patch }));
  return (
    <div className="panel" id="spend-items">
      <h2>{t('All items')}</h2>
      <div className="spend-filters">
        <select value={filter.month ?? ''} onChange={e => set({ month: e.target.value === '' ? null : Number(e.target.value) })} aria-label={t('Month')}>
          <option value="">{t('All months')}</option>
          {Array.from({ length: 12 }, (_, m) => <option key={m} value={m}>{monthLabel(m)}</option>)}
        </select>
        <select value={filter.category} onChange={e => set({ category: e.target.value })} aria-label={t('Category')}>
          <option value="">{t('All categories')}</option>
          {categories.map(c => <option key={c} value={c}>{catLabel(c)}</option>)}
        </select>
        <select value={filter.source} onChange={e => set({ source: e.target.value })} aria-label={t('Paid with')}>
          <option value="">{t('All cards')}</option>
          {sources.map(s => <option key={s} value={s}>{sourceLabel(s)}</option>)}
        </select>
        <input type="search" value={filter.q} onChange={e => set({ q: e.target.value })} placeholder={t('Search shops')} aria-label={t('Search shops')} />
        <select value={filter.sort} onChange={e => set({ sort: e.target.value })} aria-label={t('Sort')}>
          <option value="date">{t('Newest first')}</option>
          <option value="amount">{t('Largest first')}</option>
        </select>
        {(filter.month != null || filter.category || filter.source || filter.q) && (
          <button className="btn ghost" onClick={() => set({ month: null, category: '', source: '', q: '' })}>{t('Clear filters')}</button>
        )}
        <span className="spend-count">{t('{n} items · {total}', { n: shown.length, total: won(total) })}</span>
      </div>
      <div className="spend-items-scroll">
        <table>
          <thead><tr><th>{t('Date')}</th><th>{t('Shop')}</th><th>{t('Category')}</th><th>{t('Paid with')}</th><th className="num">{t('Amount')}</th></tr></thead>
          <tbody>
            {shown.map(x => (
              <tr key={x.id} className={x.status !== 'ok' ? 'spend-off' : x.kind === 'credit' ? 'spend-credit' : ''}>
                <td className="spend-date">{isFixed(x) ? x.spent_at.slice(0, 7) : x.spent_at}</td>
                <td>
                  <span title={x.merchant_type || undefined}>{x.merchant}</span> {statusPill(x)}
                </td>
                <td>
                  {isFixed(x) ? (
                    <span className="spend-cat-fixed" style={{ borderLeftColor: colorOf(x.category) }} title={t('Set in Fixed monthly costs below')}>{catLabel(x.category)}</span>
                  ) : (
                    <select className="spend-cat-select" value={x.category} onChange={e => onCategory(x, e.target.value)}
                      style={{ borderLeftColor: colorOf(x.category) }} title={x.category_locked ? t('Set by you') : t('Set by rule')}>
                      {categories.map(c => <option key={c} value={c}>{catLabel(c)}</option>)}
                    </select>
                  )}
                </td>
                <td style={{ color: 'var(--text-dim)' }}>{sourceLabel(x.source)}</td>
                <td className="num">{won(cost(x))}{x.discount ? <div className="spend-sub">{t('{d} off', { d: won(x.discount) })}</div> : null}{x.subsidy ? <div className="spend-sub">{t('company pays {c}', { c: won(x.subsidy) })}</div> : null}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

/** One fixed monthly cost, editable in place: saved on Save, gone on Remove. */
function FixedRow({ rule, categories, onSave, onRemove }) {
  const blank = { label: rule.label, category: rule.category, amount: rule.amount, starts_on: rule.starts_on, ends_on: rule.ends_on || '' };
  const [v, setV] = useState(blank);
  useEffect(() => { setV(blank); }, [rule.label, rule.category, rule.amount, rule.starts_on, rule.ends_on]); // eslint-disable-line react-hooks/exhaustive-deps
  const dirty = Object.keys(blank).some(k => String(blank[k]) !== String(v[k]));
  const set = patch => setV(x => ({ ...x, ...patch }));
  return (
    <tr>
      <td><input value={v.label} onChange={e => set({ label: e.target.value })} aria-label={t('Name')} maxLength={64} style={{ width: '100%', boxSizing: 'border-box' }} /></td>
      <td>
        <select className="spend-cat-select" value={v.category} onChange={e => set({ category: e.target.value })} style={{ borderLeftColor: colorOf(v.category) }} aria-label={t('Category')}>
          {categories.map(c => <option key={c} value={c}>{catLabel(c)}</option>)}
        </select>
      </td>
      <td className="num"><input type="number" min="1" step="1000" value={v.amount} onChange={e => set({ amount: e.target.value })} aria-label={t('Amount per month')} style={{ width: 110, textAlign: 'right' }} /></td>
      <td><input type="month" value={v.starts_on} onChange={e => set({ starts_on: e.target.value })} aria-label={t('From')} /></td>
      <td><input type="month" value={v.ends_on} onChange={e => set({ ends_on: e.target.value })} aria-label={t('Until')} /></td>
      <td style={{ whiteSpace: 'nowrap', textAlign: 'right' }}>
        {dirty && <button className="btn" onClick={() => onSave({ ...v, amount: Number(v.amount), ends_on: v.ends_on || null })}>{t('Save')}</button>}
        {' '}
        {onRemove && <button className="btn ghost" onClick={onRemove}>{t('Remove')}</button>}
      </td>
    </tr>
  );
}

/**
 * Costs paid every month by transfer (rent, utilities), which no card statement shows.
 * Each counts once a month from its first month to its last (blank: still paying).
 */
function FixedPanel({ rules, categories, onChange }) {
  const [err, setErr] = useState(null);
  const [adding, setAdding] = useState(false);
  const thisMonth = new Date().toISOString().slice(0, 7);
  const run = async call => {
    setErr(null);
    try { await call; onChange(); return true; } catch (e) { setErr(e.message); return false; }
  };
  const now = rules.filter(r => r.starts_on <= thisMonth && (!r.ends_on || r.ends_on >= thisMonth)).reduce((a, r) => a + r.amount, 0);
  return (
    <div className="panel">
      <h2>{t('Fixed monthly costs')}</h2>
      <p className="spend-note" style={{ marginTop: 0 }}>{t('Paid by transfer, so no card statement shows them. Each counts once a month, from its first month to its last; leave Until blank while you are still paying.')}</p>
      <table className="spend-fixed">
        <thead><tr><th>{t('Name')}</th><th>{t('Category')}</th><th className="num">{t('Amount per month')}</th><th>{t('From')}</th><th>{t('Until')}</th><th /></tr></thead>
        <tbody>
          {rules.map(r => (
            <FixedRow key={r.id} rule={r} categories={categories}
              onSave={body => run(api.updateFixedCost(r.id, body))}
              onRemove={() => run(api.deleteFixedCost(r.id))} />
          ))}
          {adding && (
            <FixedRow rule={{ label: '', category: 'bills', amount: '', starts_on: thisMonth, ends_on: null }} categories={categories}
              onSave={async body => { if (await run(api.addFixedCost(body))) setAdding(false); }}
              onRemove={() => setAdding(false)} />
          )}
        </tbody>
      </table>
      <div className="spend-filters" style={{ marginTop: 8 }}>
        {!adding && <button className="btn ghost" onClick={() => setAdding(true)}>{t('Add a fixed cost')}</button>}
        <span className="spend-count">{t('{amount} a month now', { amount: won(now) })}</span>
      </div>
      {err && <div className="error" style={{ marginTop: 8 }}>{err}</div>}
    </div>
  );
}

/** One subsidy rule, editable in place. */
function SubsidyRow({ rule, onSave, onRemove }) {
  const blank = { keyword: rule.keyword, share_pct: rule.share_pct };
  const [v, setV] = useState(blank);
  useEffect(() => { setV(blank); }, [rule.keyword, rule.share_pct]); // eslint-disable-line react-hooks/exhaustive-deps
  const dirty = String(v.keyword) !== String(blank.keyword) || String(v.share_pct) !== String(blank.share_pct);
  return (
    <tr>
      <td><input value={v.keyword} onChange={e => setV(x => ({ ...x, keyword: e.target.value }))} maxLength={64} aria-label={t('Shop name contains')} style={{ width: '100%', boxSizing: 'border-box' }} /></td>
      <td className="num"><input type="number" min="1" max="100" step="1" value={v.share_pct} onChange={e => setV(x => ({ ...x, share_pct: e.target.value }))} aria-label={t('Company pays (%)')} style={{ width: 70, textAlign: 'right' }} /> %</td>
      <td className="num">{rule.matched != null ? won(rule.matched) : ''}</td>
      <td style={{ whiteSpace: 'nowrap', textAlign: 'right' }}>
        {dirty && <button className="btn" onClick={() => onSave({ keyword: v.keyword, share_pct: Number(v.share_pct) })}>{t('Save')}</button>}
        {' '}
        <button className="btn ghost" onClick={onRemove}>{t('Remove')}</button>
      </td>
    </tr>
  );
}

/** What the company pays back: rules matching a shop name, each with a percentage. */
function SubsidyPanel({ rules, paidBy, onChange }) {
  const [err, setErr] = useState(null);
  const [adding, setAdding] = useState(false);
  const run = async call => {
    setErr(null);
    try { await call; onChange(); return true; } catch (e) { setErr(e.message); return false; }
  };
  return (
    <div className="panel">
      <h2>{t('Paid back by the company')}</h2>
      <p className="spend-note" style={{ marginTop: 0 }}>{t('Any item whose shop name contains the text is partly or fully paid by the company. Fixed monthly costs match on their name. The switch at the top takes these shares off every figure.')}</p>
      <table className="spend-fixed">
        <thead><tr><th>{t('Shop name contains')}</th><th className="num">{t('Company pays (%)')}</th><th className="num">{t('This year')}</th><th /></tr></thead>
        <tbody>
          {rules.map(r => (
            <SubsidyRow key={r.id} rule={{ ...r, matched: paidBy[r.id] || 0 }}
              onSave={body => run(api.updateSubsidy(r.id, body))} onRemove={() => run(api.deleteSubsidy(r.id))} />
          ))}
          {adding && (
            <SubsidyRow rule={{ keyword: '', share_pct: 100 }}
              onSave={async body => { if (await run(api.addSubsidy(body))) setAdding(false); }} onRemove={() => setAdding(false)} />
          )}
        </tbody>
      </table>
      {!adding && <div className="spend-filters" style={{ marginTop: 8 }}><button className="btn ghost" onClick={() => setAdding(true)}>{t('Add a rule')}</button></div>}
      {err && <div className="error" style={{ marginTop: 8 }}>{err}</div>}
    </div>
  );
}

/** Paste an NH Card, Hyundai Card or Naver Pay statement, or upload KB Kookmin Card's .xls. */
function ImportPanel({ onDone }) {
  const [text, setText] = useState('');
  const [year, setYear] = useState(new Date().getFullYear());
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState(null);
  const run = async body => {
    setBusy(true); setMsg(null);
    try {
      const r = await api.importSpending(body);
      setMsg({ ok: true, text: t('{source}: {added} new, {already} already stored ({from} – {to})', { source: sourceLabel(r.format), added: r.added, already: r.already, from: r.from, to: r.to }) });
      setText('');
      onDone();
    } catch (e) {
      setMsg({ ok: false, text: e.message });
    } finally { setBusy(false); }
  };
  const onFile = e => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => run({ xls: String(reader.result).split(',')[1] || '' });
    reader.readAsDataURL(file);
    e.target.value = '';
  };
  return (
    <details className="panel spend-import">
      <summary><h2 style={{ display: 'inline' }}>{t('Add a statement')}</h2></summary>
      <p className="spend-note">{t('Paste NH Card’s 이용내역 or Naver Pay’s 결제내역 as copied from the page, or Hyundai Card’s 이용내역 rows copied out of its Excel file, or upload KB Kookmin Card’s 과거이용내역 .xls. Each transaction is stored once, so overlapping statements are fine.')}</p>
      <textarea value={text} onChange={e => setText(e.target.value)} rows={8} placeholder={t('Paste a statement here')} />
      <div className="spend-filters">
        <label>{t('Year of the newest Naver Pay line')} <input type="number" value={year} onChange={e => setYear(Number(e.target.value))} style={{ width: 80 }} /></label>
        <button className="btn" disabled={busy || !text.trim()} onClick={() => run({ text, year })}>{busy ? t('Importing…') : t('Import pasted text')}</button>
        <label className="btn ghost">{t('Upload KB .xls')}<input type="file" accept=".xls" onChange={onFile} hidden /></label>
      </div>
      {msg && <div className={msg.ok ? 'spend-ok' : 'error'} style={{ marginTop: 8 }}>{msg.text}</div>}
    </details>
  );
}

export default function Spending() {
  const [year, setYear] = useState(new Date().getFullYear());
  const [data, setData] = useState(null);
  const [err, setErr] = useState(null);
  const [filter, setFilter] = useState({ month: null, category: '', source: '', q: '', sort: 'date' });

  const load = useCallback(() => {
    api.spending(year).then(setData).catch(e => setErr(e.message));
  }, [year]);
  useEffect(() => { load(); }, [load]);

  // The company's share: shown as paid back (taken off every figure) or left in. Remembered.
  const [netOfCompany, setNetOfCompany] = useState(() => localStorage.getItem('spending.netOfCompany') === '1');
  const toggleCompany = () => setNetOfCompany(v => { localStorage.setItem('spending.netOfCompany', v ? '0' : '1'); return !v; });
  const subsidies = data?.subsidies || [];
  const items = useMemo(() => (data ? applySubsidies(data.items, netOfCompany ? subsidies : []) : []), [data, netOfCompany]); // eslint-disable-line react-hooks/exhaustive-deps
  const s = useMemo(() => (data ? summarize(items, data.year) : null), [data, items]);
  // What each rule is worth this year, whether or not the switch is on.
  const paidBy = useMemo(() => {
    const out = {};
    for (const r of subsidies) {
      out[r.id] = applySubsidies(data.items, [r]).reduce((a, x) => a + (x.subsidy || 0), 0);
    }
    return out;
  }, [data]); // eslint-disable-line react-hooks/exhaustive-deps

  const pick = patch => {
    setFilter(f => ({ ...f, ...patch }));
    document.getElementById('spend-items')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };
  const onCategory = async (x, category) => {
    setData(d => ({ ...d, items: d.items.map(i => (i.id === x.id ? { ...i, category, category_locked: true } : i)) }));
    try { await api.updateSpending(x.id, { category }); } catch (e) { setErr(e.message); load(); }
  };

  if (err) return <div className="error">{t('Failed to load: {err}', { err })}</div>;
  if (!data || !s) return <div className="loading">{t('Loading…')}</div>;

  const years = data.years.length ? data.years : [year];
  const top = s.categories[0];
  return (
    <div className="spending">
      <div className="spend-head">
        <h1>{t('Spending')}</h1>
        <select value={year} onChange={e => setYear(Number(e.target.value))} aria-label={t('Year')}>
          {[...new Set([...years, year])].sort((a, b) => b - a).map(y => <option key={y} value={y}>{y}</option>)}
        </select>
        {subsidies.length > 0 && (
          <button type="button" role="switch" aria-checked={netOfCompany} className="spend-switch" onClick={toggleCompany}
            title={t('Take the share the company pays back off every figure')}>
            <span className="spend-switch-track" aria-hidden="true"><span className="spend-switch-knob" /></span>
            {t('Subtract what the company pays')}
          </button>
        )}
      </div>

      {data.items.length === 0 ? (
        <div className="panel">{t('Nothing stored for {year} yet. Add a statement below.', { year })}</div>
      ) : (
        <>
          <div className="grid-4">
            <Tile label={t('Spent in {year}', { year })} value={won(s.total)}
              sub={t('{n} purchases · {sources}', { n: s.purchases, sources: Object.entries(s.bySource).map(([k, v]) => `${sourceLabel(k)} ${wonShort(v)}`).join(' · ') })} />
            <Tile label={t('Per month')} value={won(s.perMonth)}
              sub={s.fixed
                ? t('{fixed} fixed + {rest} on cards and Naver Pay, over {n} months', { fixed: wonShort(s.fixed / s.monthsCounted), rest: wonShort((s.total - s.fixed) / s.monthsCounted), n: s.monthsCounted })
                : t('over {n} months', { n: s.monthsCounted })} />
            <Tile label={t('Largest category')} value={top ? catLabel(top.category) : '–'}
              sub={top && t('{amount} · {share} of the total', { amount: won(top.total), share: `${(top.share * 100).toFixed(0)}%` })} />
            {netOfCompany && s.company > 0 ? (
              <Tile label={t('Back to you')} value={won(s.company + s.refunds + s.points)}
                sub={t('{company} from the company (already taken off) · {refunds} refunds · {points} card points', { company: won(s.company), refunds: won(s.refunds), points: won(s.points) })} />
            ) : (
              <Tile label={t('Back to you')} value={won(s.refunds + s.points)}
                sub={t('{refunds} refunds · {points} card points (not counted as spending)', { refunds: won(s.refunds), points: won(s.points) })} />
            )}
          </div>

          <MonthlyChart s={s} picked={filter.month} onPick={(m, c) => pick({ month: m, ...(c !== undefined ? { category: c } : {}) })} />
          <CategoryTable s={s} picked={filter.category} onPick={c => pick({ category: c || '' })} />
          <MerchantTables s={s} />

          {s.big.length > 0 && (
            <div className="panel">
              <h2>{t('Big purchases (₩200,000 or more)')}</h2>
              <BigTable items={s.big.slice(0, 10)} />
              {s.big.length > 10 && (
                <details className="spend-table-view">
                  <summary>{t('{n} more', { n: s.big.length - 10 })}</summary>
                  <BigTable items={s.big.slice(10)} />
                </details>
              )}
              <p className="spend-note">{t('{n} purchases, {total}: {share} of the year.', {
                n: s.big.length, total: won(s.big.reduce((a, x) => a + cost(x), 0)),
                share: `${(s.big.reduce((a, x) => a + cost(x), 0) / s.total * 100).toFixed(0)}%`,
              })}</p>
            </div>
          )}

          {(s.cancelled.count > 0 || s.unbilled.count > 0) && (
            <p className="spend-note">
              {t('Not counted: {c} cancelled approvals ({ct}, mostly fuel pre-authorisations) and {u} approvals the card never billed ({ut}).', {
                c: s.cancelled.count, ct: won(s.cancelled.total), u: s.unbilled.count, ut: won(s.unbilled.total),
              })}
            </p>
          )}

          <ItemTable items={items} categories={data.categories} filter={filter} setFilter={setFilter} onCategory={onCategory} />
        </>
      )}
      <FixedPanel rules={data.fixed || []} categories={data.categories.filter(c => c !== 'points')} onChange={load} />
      <SubsidyPanel rules={subsidies} paidBy={paidBy} onChange={load} />
      <ImportPanel onDone={load} />
    </div>
  );
}

