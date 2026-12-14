/**
 * Fixed monthly costs (rent, utilities: money that leaves by bank transfer, so no card
 * statement shows it). A rule { id, label, category, amount, starts_on 'YYYY-MM',
 * ends_on 'YYYY-MM' | null } stands for one payment in each month it covers. Months are
 * counted up to the current one only, so an ongoing rule never runs ahead of today.
 */
import { badRequest, todayLocal } from '../validation.js';
import { CATEGORIES } from './spendingCategories.js';

const MONTH = /^(\d{4})-(0[1-9]|1[0-2])$/;

/** The rules' payments dated in `year`, shaped like stored spending items. */
export function fixedItems(rules, year, asOf = todayLocal()) {
  const now = asOf.slice(0, 7);
  const out = [];
  for (const r of rules) {
    for (let m = 1; m <= 12; m++) {
      const ym = `${year}-${String(m).padStart(2, '0')}`;
      if (ym < r.starts_on || (r.ends_on && ym > r.ends_on) || ym > now) continue;
      out.push({
        id: `fixed-${r.id}-${ym}`, fixed_id: r.id, source: 'fixed', spent_at: `${ym}-01 00:00`,
        merchant: r.label, amount: r.amount, discount: 0, kind: 'spend', status: 'ok',
        category: r.category, category_locked: true, merchant_type: null, pay_method: null,
        billed_on: null, note: null,
      });
    }
  }
  return out;
}

/** The years any rule covers, up to this one. */
export function fixedYears(rules, asOf = todayLocal()) {
  const now = Number(asOf.slice(0, 4));
  const years = new Set();
  for (const r of rules) {
    const last = Math.min(r.ends_on ? Number(r.ends_on.slice(0, 4)) : now, now);
    for (let y = Number(r.starts_on.slice(0, 4)); y <= last; y++) years.add(y);
  }
  return [...years];
}

/**
 * A rule from a request body, checked. With `partial`, only the fields sent are returned
 * (for an edit); otherwise label, category, amount and starts_on are required.
 */
export function parseFixedRule(body, { partial = false } = {}) {
  const b = body || {};
  const out = {};
  const has = k => b[k] !== undefined;
  if (has('label') || !partial) {
    const label = String(b.label ?? '').trim();
    if (!label || label.length > 64) throw badRequest('label: 1 to 64 characters');
    out.label = label;
  }
  if (has('category') || !partial) {
    if (!CATEGORIES.includes(b.category)) throw badRequest(`category must be one of ${CATEGORIES.join(', ')}`);
    out.category = b.category;
  }
  if (has('amount') || !partial) {
    const amount = Number(b.amount);
    if (!Number.isInteger(amount) || amount <= 0 || amount > 1e9) throw badRequest('amount: whole won, more than 0');
    out.amount = amount;
  }
  if (has('starts_on') || !partial) {
    if (!MONTH.test(String(b.starts_on ?? ''))) throw badRequest('starts_on: a month, YYYY-MM');
    out.starts_on = b.starts_on;
  }
  if (has('ends_on')) {
    if (b.ends_on === null || b.ends_on === '') out.ends_on = null;
    else if (!MONTH.test(String(b.ends_on))) throw badRequest('ends_on: a month, YYYY-MM, or empty for ongoing');
    else out.ends_on = b.ends_on;
  }
  if (out.starts_on && out.ends_on && out.ends_on < out.starts_on) throw badRequest('ends_on comes before starts_on');
  return out;
}
