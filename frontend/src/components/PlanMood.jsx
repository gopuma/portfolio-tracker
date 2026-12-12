import { useMemo } from 'react';
import { ComposedChart, Bar, Line, Cell, XAxis, YAxis, Tooltip, ResponsiveContainer, CartesianGrid, ReferenceLine } from 'recharts';
import { t } from '../i18n.jsx';
import { runPlan } from '../strategyLab.js';
import { MOODS, UP_MOODS, DOWN_MOODS, moodOf, isUpMood, feltPath, nerveStats } from '../planMood.js';

/**
 * "How it felt along the way", under the plan chart of the Strategy Lab's one-start-date
 * section. A two-sided strip: near the high, a bar up by the plan's gain over the past year
 * (calm … euphoria); 10% or more below the high, a bar down by the drop (uneasy … despair).
 * All-in on the leveraged fund follows the same rule as a dashed line. Then, for the plan,
 * all-in and no leverage, the best and worst moments in money and time.
 *
 * The strip draws one bar per point of the plan chart above (`rows`, the sampled plan path)
 * and shares its syncId, so hovering either shows the same day in both. The values and the
 * stats come from daily paths, so a sharp low between two sampled days is not missed.
 */
// The profit side is drawn up to +150%; a bigger year runs off the top (the tooltip has it).
const UP_CAP = 150;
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

export default function PlanMood({ market: m, a, b, plan, s, fund, bench, money, rows }) {
  // Daily paths for the plan, all in the leveraged fund, and all in the 1× fund.
  const felt = useMemo(() => {
    const same = { initial: plan.initial, amount: plan.amount, fee: plan.fee, tax: plan.tax, path: 'daily' };
    const runs = {
      plan: runPlan(m, a, b, { ...plan, path: 'daily' }),
      all: runPlan(m, a, b, { L: plan.L, w: 1, period: 'none', ...same }),
      one: runPlan(m, a, b, { L: 1, w: 1, period: 'none', ...same }),
    };
    const dates = runs.plan.points.map(p => m.d[p.i]);
    const out = {};
    for (const [k, r] of Object.entries(runs)) out[k] = { path: feltPath(r.points, dates), points: r.points, stats: nerveStats(r.points, dates) };
    return out;
  }, [m, a, b, plan.L, plan.w, plan.period, plan.initial, plan.amount, plan.fee, plan.tax?.allowance]); // eslint-disable-line react-hooks/exhaustive-deps

  // One row per point of the plan chart above (same order and length, for the shared syncId).
  // `feel` is the bar: up by the year's gain on the profit side, down by the drop on the loss side.
  const feelOf = (path, k) => {
    const mood = moodOf(path.drop[k], path.yearGain[k]);
    return { mood, feel: isUpMood(mood) && path.yearGain[k] > 0 ? path.yearGain[k] * 100 : path.drop[k] * 100 };
  };
  const data = useMemo(() => rows.map(p => {
    const k = p.i - a; // the daily paths hold every day from `a`
    const pl = felt.plan.path, al = felt.all.path;
    const mine = feelOf(pl, k), all = feelOf(al, k);
    return {
      d: m.d[p.i],
      feel: mine.feel, mood: mine.mood.key,
      feelAll: all.feel, allUp: isUpMood(all.mood), allDrop: al.drop[k] * 100, allYear: al.yearGain[k] * 100,
      drop: pl.drop[k] * 100, yearGain: pl.yearGain[k] * 100, yearMoney: pl.yearMoney[k],
      value: pl.value[k], high: pl.peak[k], highOn: m.d[a + pl.peakAt[k]],
      paid: felt.plan.points[k].paid,
    };
  }), [rows, felt, m, a]); // eslint-disable-line react-hooks/exhaustive-deps

  const label = `${s.share}% ${fund}`;
  const lines = [
    ['plan', t('Your plan: {label}', { label }), 'var(--lab-mix)'],
    ['all', t('All in {fund}', { fund }), 'var(--lab-3x)'],
    ['one', t('All in {fund} (no leverage)', { fund: bench }), 'var(--lab-1x)'],
  ];

  return (
    <div className="mood">
      <h3 className="lab-sub">{t('How it felt along the way')}</h3>
      <p className="lab-note">{t('Above the line: near its high, how much your plan grew over the past year, not counting new savings. Below the line: 10% or more under its highest balance so far, how far down it was. Same days as the chart above. The colours are rules of thumb for how that feels, not measurements. The dashed line is all in {fund}.', { fund })}</p>
      <div className="mood-legend">
        <span className="mood-side">{t('Profit')} ↑</span>
        {UP_MOODS.slice().reverse().map(x => (
          <span key={x.key}><i style={{ background: MOOD_COLOR[x.key] }} />{t(x.label)} <em>{t(x.range)}</em></span>
        ))}
      </div>
      <div className="mood-legend">
        <span className="mood-side">{t('Loss')} ↓</span>
        {DOWN_MOODS.map(x => (
          <span key={x.key}><i style={{ background: MOOD_COLOR[x.key] }} />{t(x.label)} <em>{t(x.range)}</em></span>
        ))}
      </div>
      <div style={{ width: '100%', height: 190 }}>
        <ResponsiveContainer>
          <ComposedChart data={data} syncId="lab-plan" margin={{ top: 10, right: 12, bottom: 8, left: 0 }} barCategoryGap={0} barGap={0}>
            <CartesianGrid stroke="var(--border)" strokeDasharray="3 3" vertical={false} />
            <XAxis dataKey="d" hide />
            <YAxis domain={[-100, UP_CAP]} allowDataOverflow ticks={[-100, -50, 0, 50, 100, 150]}
              tickFormatter={v => (v > 0 ? `+${v}%` : `${v}%`)} stroke="var(--text-dim)" fontSize={11} width={64} />
            <ReferenceLine y={0} stroke="var(--text-dim)" />
            <Tooltip content={<MoodTip money={money} fund={fund} />} />
            <Bar dataKey="feel" isAnimationActive={false}>
              {data.map((r, k) => <Cell key={k} fill={MOOD_COLOR[r.mood]} />)}
            </Bar>
            <Line dataKey="feelAll" stroke="var(--lab-3x)" strokeOpacity={0.55} strokeDasharray="3 3" strokeWidth={1} dot={false} isAnimationActive={false} />
          </ComposedChart>
        </ResponsiveContainer>
      </div>

      <table className="lab-table mood-table">
        <thead>
          <tr>
            <th />
            <th>{t('Best 12 months')}</th>
            <th>{t('Biggest fall in money')}</th>
            <th>{t('Longest below an earlier high')}</th>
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

function MoodTip({ active, payload, money, fund }) {
  if (!active || !payload?.length) return null;
  const r = payload[0].payload;
  const mood = MOODS.find(x => x.key === r.mood);
  const signed = v => `${v >= 0 ? '+' : '−'}${Math.abs(v).toFixed(0)}%`;
  return (
    <div className="lab-tip">
      <div>{r.d}</div>
      <div><strong style={{ color: MOOD_COLOR[mood.key] }}>{t(mood.label)}</strong></div>
      {isUpMood(mood) ? (
        <>
          <div>{t('{pct} over the past year ({amount})', { pct: signed(r.yearGain), amount: `${r.yearMoney >= 0 ? '+' : '−'}${money(Math.abs(r.yearMoney))}` })}</div>
          <div>{r.drop > -0.05 ? t('At a new high') : t('{pct} below its high of {high}', { pct: `${Math.abs(r.drop).toFixed(0)}%`, high: money(r.high) })}</div>
        </>
      ) : (
        <div>{t('Down {pct} from the high of {high} on {date}', { pct: `${Math.abs(r.drop).toFixed(0)}%`, high: money(r.high), date: r.highOn })}</div>
      )}
      {r.paid > 0 && r.value < r.paid && <div className="down">{t('{amount} below what you paid in', { amount: money(r.paid - r.value) })}</div>}
      <div style={{ color: 'var(--lab-3x)' }}>
        {t('All in {fund}', { fund })}: {r.allUp ? t('{pct} over the past year', { pct: signed(r.allYear) }) : t('{pct} from its high', { pct: signed(r.allDrop) })}
      </div>
    </div>
  );
}
