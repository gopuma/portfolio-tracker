import { useMemo } from 'react';
import { ComposedChart, Bar, Line, Cell, XAxis, YAxis, Tooltip, ResponsiveContainer, CartesianGrid, ReferenceLine } from 'recharts';
import { t } from '../i18n.jsx';
import ResizableHeight from './ResizableHeight.jsx';
import { runPlan, REAL_RATE } from '../strategyLab.js';
import { MOODS, UP_MOODS, DOWN_MOODS, moodOf, feltPath, nerveStats } from '../planMood.js';

/**
 * "How it felt along the way", under the plan chart of the Strategy Lab's one-start-date
 * section: a strip comparing the plan's balance with a baseline, everything paid in grown
 * with US consumer prices plus REAL_RATE a year (the dotted line on the plan chart). Ahead
 * of it, a bar up coloured calm … euphoria; behind it, a bar down coloured uneasy … despair.
 * The scale is in multiples of the baseline (×2 up is as far as −50% down), so decades of
 * compounding don't flatten the early years. All-in on the leveraged fund follows the same
 * rule as a dashed line. Then, for the plan, all-in and no leverage, the best and worst
 * moments in money and time.
 *
 * The strip draws one bar per point of the plan chart above (`rows`, the sampled plan path)
 * and shares its syncId, so hovering either shows the same day in both. The values and the
 * stats come from daily paths, so a sharp low between two sampled days is not missed.
 *
 * MoodStrip is the strip and table on their own, for any set of daily runs (the Portfolio
 * tab uses it with its own plans); PlanMood feeds it the Leverage tab's three.
 */
// Strip scale: log2 of balance ÷ baseline, from ×0.1 (−90%) up to at most ×32.
const LOG_FLOOR = Math.log2(0.1), LOG_CAP = 5;
const toLog = vs => Math.max(LOG_FLOOR, Math.log2(Math.max(1 + vs, 1e-6)));
function fmtLogTick(v) {
  if (Math.abs(v) < 1e-9) return t('baseline');
  const x = 2 ** v;
  return v > 0 ? `×${Math.round(x)}` : `−${Math.round((1 - x) * 100)}%`;
}
const MOOD_COLOR = Object.fromEntries(MOODS.map(x => [x.key, `var(--mood-${x.key})`]));

function fmtMonths(months) {
  const total = Math.max(0, Math.round(months));
  const y = Math.floor(total / 12), mo = total % 12;
  if (!y) return t('{n} months', { n: mo });
  if (y === 1) return mo ? t('1 year {m} months', { m: mo }) : t('1 year');
  return mo ? t('{y} years {m} months', { y, m: mo }) : t('{n} years', { n: y });
}
const pct = x => `${(x * 100).toFixed(0)}%`;
// An amount as months of the plan's monthly saving; past two years, in years.
function asSaving(amount, monthly) {
  const months = Math.round(amount / monthly);
  return months < 24 ? t('= {n} months of saving', { n: months }) : t('= {n} years of saving', { n: Math.round(months / 12).toLocaleString() });
}

/** Daily runs ({ key: run with points every day from `a` }) → their felt paths and stats. */
export function feltOf(m, runs) {
  const dates = runs.plan.points.map(p => m.d[p.i]);
  const out = {};
  for (const [k, r] of Object.entries(runs)) out[k] = { path: feltPath(r.points, dates), points: r.points, stats: nerveStats(r.points, dates) };
  return out;
}

export default function PlanMood({ market: m, a, b, plan, s, fund, bench, money, rows }) {
  // Daily paths for the plan, all in the leveraged fund, and all in the 1× fund.
  const felt = useMemo(() => {
    const same = { initial: plan.initial, amount: plan.amount, fee: plan.fee, tax: plan.tax, real: REAL_RATE, path: 'daily' };
    return feltOf(m, {
      plan: runPlan(m, a, b, { ...plan, real: REAL_RATE, path: 'daily' }),
      all: runPlan(m, a, b, { L: plan.L, w: 1, period: 'none', ...same }),
      one: runPlan(m, a, b, { L: 1, w: 1, period: 'none', ...same }),
    });
  }, [m, a, b, plan.L, plan.w, plan.period, plan.initial, plan.amount, plan.fee, plan.tax?.allowance]); // eslint-disable-line react-hooks/exhaustive-deps
  const label = `${s.share}% ${fund}`;
  const lines = [
    ['plan', t('Your plan: {label}', { label }), 'var(--lab-mix)'],
    ['all', t('All in {fund}', { fund }), 'var(--lab-3x)'],
    ['one', t('All in {fund} (no leverage)', { fund: bench }), 'var(--lab-1x)'],
  ];
  return (
    <MoodStrip market={m} a={a} rows={rows} felt={felt} lines={lines} money={money} monthly={plan.amount} syncId="lab-plan"
      dashed="all" dashedName={t('All in {fund}', { fund })} dashedColor="var(--lab-3x)"
      note={t('Each bar compares your balance with the baseline, the dotted line in the chart above: everything you paid in, grown with US consumer prices plus {r}% a year, like money in an inflation-protected bond. Up means ahead of it, down behind it, on a scale where ×2 up is as far as −50% down. The colours are rules of thumb for how that feels, not measurements. The dashed line is all in {fund}.', { fund, r: REAL_RATE * 100 })} />
  );
}

/**
 * The strip and the table for `felt` (feltOf): bars for felt.plan, a dashed line for
 * felt[dashed] if given, and a table row per entry of `lines` ([key, name, colour]).
 */
export function MoodStrip({ market: m, a, rows, felt, lines, money, monthly, syncId, note, dashed, dashedName, dashedColor, heightId = 'mood' }) {
  // One row per point of the plan chart above (same order and length, for the shared syncId).
  // `feel` is the bar: log2 of balance ÷ baseline (0 = level with it, 1 = twice it, −1 = half).
  const data = useMemo(() => rows.map(p => {
    const k = p.i - a; // the daily paths hold every day from `a`
    const pl = felt.plan.path, al = dashed ? felt[dashed]?.path : null;
    return {
      d: m.d[p.i],
      feel: toLog(pl.vsBase[k]), mood: moodOf(pl.vsBase[k]).key, vsBase: pl.vsBase[k],
      feelAll: al ? toLog(al.vsBase[k]) : null, allVs: al ? al.vsBase[k] : null,
      value: pl.value[k], base: pl.base[k], paid: felt.plan.points[k].paid,
      drop: pl.drop[k] * 100, high: pl.peak[k], highOn: m.d[a + pl.peakAt[k]],
    };
  }), [rows, felt, m, a, dashed]);
  const top = Math.min(LOG_CAP, Math.max(1, Math.ceil(Math.max(...data.map(r => r.feel)))));
  const ticks = [-3, -2, -1, 0]; for (let v = 1; v <= top; v++) ticks.push(v);
  const hasDashed = !!(dashed && felt[dashed]);
  const plan = { amount: monthly };

  return (
    <div className="mood">
      <h3 className="lab-sub">{t('How it felt along the way')}</h3>
      <p className="lab-note">{note}</p>
      <div className="mood-legend">
        <span className="mood-side">{t('Ahead')} ↑</span>
        {UP_MOODS.slice().reverse().map(x => (
          <span key={x.key}><i style={{ background: MOOD_COLOR[x.key] }} />{t(x.label)} <em>{t(x.range)}</em></span>
        ))}
      </div>
      <div className="mood-legend">
        <span className="mood-side">{t('Behind')} ↓</span>
        {DOWN_MOODS.map(x => (
          <span key={x.key}><i style={{ background: MOOD_COLOR[x.key] }} />{t(x.label)} <em>{t(x.range)}</em></span>
        ))}
      </div>
      <ResizableHeight id={heightId} base={190}>{() => (
        <ResponsiveContainer>
          <ComposedChart data={data} syncId={syncId} margin={{ top: 10, right: 12, bottom: 8, left: 0 }} barCategoryGap={0} barGap={0}>
            <CartesianGrid stroke="var(--border)" strokeDasharray="3 3" vertical={false} />
            <XAxis dataKey="d" hide />
            <YAxis domain={[LOG_FLOOR, top]} allowDataOverflow ticks={ticks}
              tickFormatter={fmtLogTick} stroke="var(--text-dim)" fontSize={11} width={64} />
            <ReferenceLine y={0} stroke="var(--text-dim)" />
            <Tooltip content={<MoodTip money={money} dashedName={hasDashed ? dashedName : null} dashedColor={dashedColor} />} />
            <Bar dataKey="feel" isAnimationActive={false}>
              {data.map((r, k) => <Cell key={k} fill={MOOD_COLOR[r.mood]} />)}
            </Bar>
            {hasDashed && <Line dataKey="feelAll" stroke={dashedColor} strokeOpacity={0.55} strokeDasharray="3 3" strokeWidth={1} dot={false} isAnimationActive={false} />}
          </ComposedChart>
        </ResponsiveContainer>
      )}</ResizableHeight>

      <table className="lab-table mood-table">
        <thead>
          <tr>
            <th />
            <th>{t('Best 12 months')}</th>
            <th>{t('Biggest fall in money')}</th>
            <th>{t('Longest below an earlier high')}</th>
            <th>{t('Longest below the baseline')}</th>
            <th>{t('Longest below what you paid in')}</th>
          </tr>
        </thead>
        <tbody>
          {lines.map(([key, name, color]) => {
            const st = felt[key].stats;
            const drop = st.maxDrop, best = st.bestYear;
            return (
              <tr key={key}>
                <td><i className="lab-dot" style={{ background: color }} />{name}</td>
                <td>
                  {best ? (
                    <>
                      <strong className="up">+{money(best.amount)}</strong>
                      <small className="lab-x">{t('{from} → {to}: up {pct}', { from: best.from.slice(0, 7), to: best.to.slice(0, 7), pct: pct(best.pct) })}</small>
                      {plan.amount > 0 && <small className="lab-x">{asSaving(best.amount, plan.amount)}</small>}
                    </>
                  ) : t('Never')}
                </td>
                <td>
                  {drop ? (
                    <>
                      <strong className="down">−{money(drop.amount)}</strong>
                      <small className="lab-x">{t('{from} → {to}: {high} fell to {low}', { from: drop.from.slice(0, 7), to: drop.to.slice(0, 7), high: money(drop.peakValue), low: money(drop.lowValue) })}</small>
                      {plan.amount > 0 && <small className="lab-x">{asSaving(drop.amount, plan.amount)}</small>}
                    </>
                  ) : t('Never fell')}
                </td>
                <td>
                  {st.underHigh ? (
                    <>
                      <strong>{fmtMonths(st.underHigh.months)}</strong>
                      <small className="lab-x">{st.underHigh.recovered
                        ? t('{from} → back on {to}', { from: st.underHigh.from.slice(0, 7), to: st.underHigh.to.slice(0, 7) })
                        : t('since {from}, still below', { from: st.underHigh.from.slice(0, 7) })}</small>
                    </>
                  ) : t('Never')}
                </td>
                <td>
                  {st.belowBase ? (
                    <>
                      <strong>{fmtMonths(st.belowBase.months)}</strong>
                      <small className="lab-x">{st.belowBase.recovered
                        ? t('{from} → back on {to}', { from: st.belowBase.from.slice(0, 7), to: st.belowBase.to.slice(0, 7) })
                        : t('since {from}, still below', { from: st.belowBase.from.slice(0, 7) })}</small>
                      <small className="lab-x">{t('{pct} of all days', { pct: pct(st.shareBelowBase) })}</small>
                    </>
                  ) : t('Never')}
                </td>
                <td>
                  {st.belowPaid ? (
                    <>
                      <strong>{fmtMonths(st.belowPaid.months)}</strong>
                      <small className="lab-x">{st.belowPaid.recovered
                        ? t('{from} → back on {to}', { from: st.belowPaid.from.slice(0, 7), to: st.belowPaid.to.slice(0, 7) })
                        : t('since {from}, still below', { from: st.belowPaid.from.slice(0, 7) })}</small>
                      <small className="lab-x">{t('{pct} of all days', { pct: pct(st.shareBelowPaid) })}</small>
                    </>
                  ) : t('Never')}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function MoodTip({ active, payload, money, dashedName, dashedColor }) {
  if (!active || !payload?.length) return null;
  const r = payload[0].payload;
  const mood = MOODS.find(x => x.key === r.mood);
  const vs = v => (v >= 0 ? t('{pct} above the baseline', { pct: `${(v * 100).toFixed(0)}%` }) : t('{pct} below the baseline', { pct: `${Math.abs(v * 100).toFixed(0)}%` }));
  return (
    <div className="lab-tip">
      <div>{r.d}</div>
      <div><strong style={{ color: MOOD_COLOR[mood.key] }}>{t(mood.label)}</strong> · {vs(r.vsBase)}</div>
      <div>{t('Balance {value} · baseline {base}', { value: money(r.value), base: money(r.base) })}</div>
      {r.drop < -0.5 && <div style={{ color: 'var(--text-dim)' }}>{t('{pct} below its high of {high} on {date}', { pct: `${Math.abs(r.drop).toFixed(0)}%`, high: money(r.high), date: r.highOn })}</div>}
      {r.paid > 0 && r.value < r.paid && <div className="down">{t('{amount} below what you paid in', { amount: money(r.paid - r.value) })}</div>}
      {dashedName && r.allVs != null && <div style={{ color: dashedColor }}>{dashedName}: {vs(r.allVs)}</div>}
    </div>
  );
}
