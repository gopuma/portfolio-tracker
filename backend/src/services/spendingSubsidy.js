/**
 * Company subsidies: rules { keyword, share_pct } saying the employer pays share_pct percent
 * of any item whose shop name contains keyword (case ignored). Applying them is the page's
 * job (frontend spending.js); this checks a rule before it is stored.
 */
import { badRequest } from '../validation.js';

export function parseSubsidyRule(body, { partial = false } = {}) {
  const b = body || {};
  const out = {};
  if (b.keyword !== undefined || !partial) {
    const keyword = String(b.keyword ?? '').trim();
    if (!keyword || keyword.length > 64) throw badRequest('keyword: 1 to 64 characters of the shop name');
    out.keyword = keyword;
  }
  if (b.share_pct !== undefined || !partial) {
    const pct = Number(b.share_pct);
    if (!Number.isInteger(pct) || pct < 1 || pct > 100) throw badRequest('share_pct: a whole percentage, 1 to 100');
    out.share_pct = pct;
  }
  return out;
}
