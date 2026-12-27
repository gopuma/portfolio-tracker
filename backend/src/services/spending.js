/**
 * Spending items in MySQL (migration 014): storing what a statement import produced, and
 * reading a year back for the Spending page. Parsing lives in spendingImport.js, category
 * rules in spendingCategories.js.
 */
import { query } from '../db.js';
import { categorize } from './spendingCategories.js';
import { detectFormat, parseNh, parseHyundai, parseNaverPay, parseKbRows } from './spendingImport.js';
import { readXls } from './xlsReader.js';
import { fixedItems, fixedYears } from './spendingFixed.js';
import { badRequest } from '../validation.js';

const COLS = ['source', 'source_ref', 'spent_at', 'merchant', 'amount', 'discount', 'kind', 'status',
  'category', 'merchant_type', 'pay_method', 'billed_on'];

/**
 * Store parsed items, each once: an item already stored (same source and source_ref) is
 * refreshed in place, except a category chosen on the page, which stays. Returns
 * { added, already (stored before), total }.
 */
export async function saveItems(items) {
  let added = 0;
  for (let i = 0; i < items.length; i += 500) {
    const chunk = items.slice(i, i + 500).map(x => ({ ...x, category: categorize(x) }));
    const known = await query(
      `SELECT source, source_ref FROM spending WHERE (source, source_ref) IN (${chunk.map(() => '(?, ?)').join(', ')})`,
      chunk.flatMap(x => [x.source, x.source_ref])
    );
    const have = new Set(known.map(r => `${r.source}\u0000${r.source_ref}`));
    added += chunk.filter(x => !have.has(`${x.source}\u0000${x.source_ref}`)).length;
    await query(
      `INSERT INTO spending (${COLS.join(', ')}) VALUES ${chunk.map(() => `(${COLS.map(() => '?').join(', ')})`).join(', ')}
       ON DUPLICATE KEY UPDATE
         spent_at = VALUES(spent_at), merchant = VALUES(merchant), amount = VALUES(amount),
         discount = VALUES(discount), kind = VALUES(kind), status = VALUES(status),
         merchant_type = VALUES(merchant_type), pay_method = VALUES(pay_method), billed_on = VALUES(billed_on),
         category = IF(category_locked, category, VALUES(category))`,
      chunk.flatMap(x => COLS.map(c => x[c] ?? null))
    );
  }
  return { added, already: items.length - added, total: items.length };
}

/**
 * Parse an import request: { text, year? } for a pasted NH Card, Hyundai Card or Naver Pay statement
 * (detected), or { xls: base64 } for KB Kookmin Card's .xls. Returns { format, items }.
 */
export function parseImport({ text, xls, year }) {
  if (xls) {
    let rows;
    try { rows = readXls(Buffer.from(String(xls), 'base64')); } catch (e) { throw badRequest(`Couldn't read that file: ${e.message}`); }
    const items = parseKbRows(rows);
    if (!items.length) throw badRequest('No KB Kookmin Card transactions found in that file (expected its 과거이용내역 download).');
    return { format: 'kb', items };
  }
  const format = detectFormat(text);
  if (format === 'nh') return { format, items: parseNh(text) };
  if (format === 'hyundai') return { format, items: parseHyundai(text) };
  if (format === 'naverpay') {
    const y = Number(year) || new Date().getFullYear();
    return { format, items: parseNaverPay(text, y) };
  }
  throw badRequest('Not a statement this page can read. Paste NH Card’s or Hyundai Card’s 이용내역 or Naver Pay’s 결제내역, or upload KB Kookmin Card’s .xls.');
}

/** The fixed monthly-cost rules (spendingFixed.js), oldest first. */
export async function loadFixedRules() {
  return query(`SELECT id, label, category, amount, starts_on, ends_on FROM spending_fixed ORDER BY starts_on, id`);
}

/** The company-subsidy rules (spendingSubsidy.js). */
export async function loadSubsidies() {
  return query(`SELECT id, keyword, share_pct FROM spending_subsidy ORDER BY id`);
}

/**
 * Every item dated in `year`, oldest first: the stored card and pay-app transactions plus one
 * item per month for each fixed monthly cost. Also which years have any, the fixed-cost
 * rules and the company-subsidy rules.
 */
export async function loadYear(year) {
  const [items, years, fixed, subsidies] = await Promise.all([
    query(
      `SELECT id, source, DATE_FORMAT(spent_at, '%Y-%m-%d %H:%i') AS spent_at, merchant, amount, discount,
              kind, status, category, category_locked, merchant_type, pay_method,
              DATE_FORMAT(billed_on, '%Y-%m-%d') AS billed_on, note
         FROM spending WHERE spent_at >= ? AND spent_at < ? ORDER BY spent_at, id`,
      [`${year}-01-01`, `${year + 1}-01-01`]
    ),
    query(`SELECT DISTINCT YEAR(spent_at) AS y FROM spending`),
    loadFixedRules(),
    loadSubsidies(),
  ]);
  const all = [...items.map(r => ({ ...r, category_locked: !!r.category_locked })), ...fixedItems(fixed, year)]
    .sort((a, b) => (a.spent_at < b.spent_at ? -1 : a.spent_at > b.spent_at ? 1 : 0));
  const allYears = [...new Set([...years.map(r => r.y), ...fixedYears(fixed)])].sort((a, b) => b - a);
  return { year, years: allYears, items: all, fixed, subsidies };
}
