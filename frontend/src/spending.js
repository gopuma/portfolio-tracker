/**
 * The Spending page's arithmetic, kept apart from the page so it can be tested.
 *
 * Items come from /api/spending: { spent_at 'YYYY-MM-DD HH:MM', merchant, amount, discount,
 * kind 'spend'|'refund'|'credit', status 'ok'|'cancelled'|'unbilled', category, source }.
 * What counts as spending: status 'ok' and not a points credit. A refund (negative amount)
 * counts against its own category, so a cancelled order nets out. The card's instant
 * discount is already off the bill, so an item costs amount − discount. Fixed monthly costs
 * (source 'fixed', one item per month) count in every total but not as purchases, shops or
 * big purchases: they are not things bought. With applySubsidies first, every figure is what
 * you pay after the company's share, and `company` / months[].company hold that share.
 */

// The eight chart groups that get a colour of their own, in the palette's checked order
// (adjacent pairs stay apart for colour-blind readers). Rent and utilities share one group,
// housing, which takes the eighth hue and sits at the bottom of each stacked bar, where the
// fixed part of every month belongs; the order was re-checked with it there. Everything else
// shares one grey: a ninth hue could not be told apart.
export const COLOR_SLOTS = ['education', 'shopping', 'dining', 'groceries', 'transport', 'health', 'travel', 'housing'];
export const REST = 'rest';
const GROUP_OF = { utilities: 'housing' };
export const groupOf = cat => {
  const g = GROUP_OF[cat] || cat;
  return COLOR_SLOTS.includes(g) ? g : REST;
};
export const colorOf = cat => {
  const i = COLOR_SLOTS.indexOf(groupOf(cat));
  return i >= 0 ? `var(--spend-${i + 1})` : 'var(--spend-rest)';
};
// Stacking (and legend) order: housing first, then the rest of the slots, grey last.
export const GROUPS = ['housing', ...COLOR_SLOTS.filter(g => g !== 'housing'), REST];

/** A payment from a fixed monthly-cost rule (rent, utilities), not a card transaction. */
export const isFixed = x => x.source === 'fixed';
export const counts = x => x.status === 'ok' && x.kind !== 'credit';
export const cost = x => Number(x.amount) - Number(x.discount || 0);
export const monthOf = x => Number(x.spent_at.slice(5, 7)) - 1;

/**
 * One name per shop, so a chain's branches add up: "한국맥도날드(유) 서울역DT점" and
 * "맥도날드" are both McDonald's. Known chains by name; anything else loses its company
 * suffixes ((주), 주식회사) and keeps the rest.
 */
const BRANDS = [
  [/맥도날드/, '맥도날드'], [/쉐이크쉑/, '쉐이크쉑'], [/스타벅스/, '스타벅스'], [/트레이더스/, '트레이더스'],
  [/이마트24/, '이마트24'], [/이마트/, '이마트'], [/신세계백화점|^신세계 /, '신세계백화점'],
  [/현대백화점|현대아울렛/, '현대백화점·아울렛'], [/다이소/, '다이소'], [/씨유|CU\)/, 'CU'], [/GS25|지에스\(?GS|지에스25/, 'GS25'],
  [/티머니 ?지하철|^지하철/, '지하철'], [/티머니 ?버스|^버스/, '버스'], [/택시/, '택시'], [/^Preply$/i, 'Preply'],
  [/버거킹|BKR버거킹/, '버거킹'], [/파리바게뜨/, '파리바게뜨'], [/얼음왕국/, '얼음왕국'], [/알베올레/, '블랑제리 알베올레'],
  [/잎과콩/, '잎과콩'], [/스타필드/, '스타필드'], [/롯데쇼핑|롯데물산|롯데월드몰/, '롯데월드몰·롯데백화점'],
  [/한국철도|철도승차권|에스알/, '기차 (KTX·SRT)'], [/주유소|충전소|\(주\)광동/, '주유소'], [/CLAUDE|ANTHROPIC/i, 'Claude'], [/애플코리아/, 'Apple'],
  [/약국/, '약국'],
];
export function brandOf(merchant) {
  const name = String(merchant || '');
  for (const [re, brand] of BRANDS) if (re.test(name)) return brand;
  return name.replace(/\(주\)|㈜|주식회사|\(유\)/g, '').replace(/\s+/g, ' ').trim() || name;
}

/**
 * The share of an item the company pays back, from rules { keyword, share_pct }: the first
 * rule whose keyword is in the shop name (case ignored), as a fraction 0–1.
 */
export function companyShare(item, rules) {
  const name = String(item.merchant || '').toLowerCase();
  const r = rules.find(x => name.includes(String(x.keyword).toLowerCase()));
  return r ? r.share_pct / 100 : 0;
}

/**
 * Items as they cost you once the company has paid its share: each counted item a rule
 * matches has `subsidy` (won the company pays) taken off its amount. Others pass unchanged.
 */
export function applySubsidies(items, rules) {
  if (!rules?.length) return items;
  return items.map(x => {
    const share = counts(x) ? companyShare(x, rules) : 0;
    if (!share) return x;
    const subsidy = Math.round(cost(x) * share);
    return { ...x, amount: Number(x.amount) - subsidy, subsidy };
  });
}

/**
 * Everything the page shows for one year's items. Each of `categories` also has its own
 * `months` (12 totals) and `company` (12 company shares), for the chart of one category. `asOf` ('YYYY-MM-DD', default today)
 * sets how many months the current year has had, for the monthly average.
 */
export function summarize(items, year, asOf = new Date().toISOString().slice(0, 10)) {
  const live = items.filter(counts);
  const total = live.reduce((a, x) => a + cost(x), 0);
  const bought = live.filter(x => !isFixed(x));
  const fixed = live.filter(isFixed).reduce((a, x) => a + cost(x), 0);
  const purchases = bought.filter(x => x.kind === 'spend').length;

  const months = Array.from({ length: 12 }, (_, m) => ({ m, total: 0, company: 0, ...Object.fromEntries(GROUPS.map(g => [g, 0])) }));
  for (const x of live) {
    const row = months[monthOf(x)];
    row.total += cost(x);
    row[groupOf(x.category)] += cost(x);
    row.company += x.subsidy || 0;
  }
  // Months the year has had: all twelve for a past year, up to this month for this one.
  const thisYear = Number(asOf.slice(0, 4));
  const elapsed = year < thisYear ? 12 : year > thisYear ? 0 : Number(asOf.slice(5, 7));
  const lastWithData = months.reduce((a, r) => (r.total ? r.m + 1 : a), 0);
  const monthsCounted = Math.max(elapsed, lastWithData);

  const byCat = new Map();
  for (const x of live) {
    const c = byCat.get(x.category) || { category: x.category, total: 0, count: 0, months: Array(12).fill(0), company: Array(12).fill(0) };
    c.total += cost(x);
    c.months[monthOf(x)] += cost(x);
    c.company[monthOf(x)] += x.subsidy || 0;
    if (x.kind === 'spend') c.count += 1;
    byCat.set(x.category, c);
  }
  const categories = [...byCat.values()]
    .filter(c => c.total !== 0)
    .map(c => ({ ...c, share: total > 0 ? c.total / total : 0 }))
    .sort((a, b) => b.total - a.total);

  const byBrand = new Map();
  for (const x of bought) {
    const name = brandOf(x.merchant);
    const b = byBrand.get(name) || { name, total: 0, count: 0, category: x.category };
    b.total += cost(x);
    if (x.kind === 'spend') b.count += 1;
    byBrand.set(name, b);
  }
  const paid = [...byBrand.values()].filter(b => b.total > 0);   // fully reimbursed shops cost you nothing
  const merchants = paid.sort((a, b) => b.total - a.total);
  const frequent = paid.filter(b => b.count >= 2).sort((a, b) => b.count - a.count || b.total - a.total);

  const off = s => items.filter(x => x.status === s);
  const sum = list => list.reduce((a, x) => a + cost(x), 0);
  const credits = items.filter(x => x.status === 'ok' && x.kind === 'credit');

  return {
    total,
    fixed,
    company: months.reduce((a, r) => a + r.company, 0),
    purchases,
    months,
    monthsCounted,
    perMonth: monthsCounted ? total / monthsCounted : null,
    categories,
    merchants,
    frequent,
    big: bought.filter(x => cost(x) >= 200_000).sort((a, b) => cost(b) - cost(a)),
    refunds: -sum(live.filter(x => x.kind === 'refund')),
    points: -sum(credits),
    bySource: Object.fromEntries([...new Set(live.map(x => x.source))].map(s => [s, sum(live.filter(x => x.source === s))])),
    cancelled: { count: off('cancelled').length, total: sum(off('cancelled')) },
    unbilled: { count: off('unbilled').length, total: sum(off('unbilled')), items: off('unbilled') },
  };
}
