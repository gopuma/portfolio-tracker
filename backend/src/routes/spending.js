import express from 'express';
import { query } from '../db.js';
import { loadFixedRules, loadSubsidies, loadYear, parseImport, saveItems } from '../services/spending.js';
import { parseSubsidyRule } from '../services/spendingSubsidy.js';
import { parseFixedRule } from '../services/spendingFixed.js';
import { CATEGORIES } from '../services/spendingCategories.js';
import { badRequest, parseId } from '../validation.js';

export const spendingRouter = express.Router();

/** GET /api/spending?year=2026 → { year, years, categories, items, fixed, subsidies } */
spendingRouter.get('/', async (req, res, next) => {
  try {
    const year = Number(req.query.year) || new Date().getFullYear();
    if (!(year >= 2000 && year <= 2100)) throw badRequest('year must be between 2000 and 2100');
    res.json({ ...(await loadYear(year)), categories: CATEGORIES });
  } catch (e) { next(e); }
});

/**
 * POST /api/spending/import — { text, year? } (a pasted NH Card, Hyundai Card or Naver Pay statement;
 * `year` is the newest Naver Pay line's year) or { xls: base64 } (KB Kookmin Card's .xls).
 * Each transaction is stored once, however often a statement is imported.
 */
spendingRouter.post('/import', async (req, res, next) => {
  try {
    const { format, items } = parseImport(req.body || {});
    if (!items.length) throw badRequest('No transactions found in that statement.');
    const saved = await saveItems(items);
    const dates = items.map(x => x.spent_at).sort();
    res.json({ format, ...saved, from: dates[0].slice(0, 10), to: dates.at(-1).slice(0, 10) });
  } catch (e) { next(e); }
});

/** PATCH /api/spending/:id — { category } (kept through later imports) and/or { note }. */
spendingRouter.patch('/:id', async (req, res, next) => {
  try {
    const id = parseId(req.params.id, 'Spending item');
    const { category, note } = req.body || {};
    const sets = [], params = [];
    if (category !== undefined) {
      if (!CATEGORIES.includes(category)) throw badRequest(`category must be one of ${CATEGORIES.join(', ')}`);
      sets.push('category = ?', 'category_locked = 1'); params.push(category);
    }
    if (note !== undefined) {
      const n = note == null ? null : String(note).trim().slice(0, 255) || null;
      sets.push('note = ?'); params.push(n);
    }
    if (!sets.length) throw badRequest('Nothing to change: send category and/or note');
    const r = await query(`UPDATE spending SET ${sets.join(', ')} WHERE id = ?`, [...params, id]);
    if (!r.affectedRows) return res.status(404).json({ error: 'Not found' });
    res.json({ id, category, note });
  } catch (e) { next(e); }
});

/**
 * Fixed monthly costs: POST /api/spending/fixed { label, category, amount, starts_on, ends_on? },
 * PATCH /api/spending/fixed/:id with any of those, DELETE /api/spending/fixed/:id.
 * Each answers with the full list of rules.
 */
spendingRouter.post('/fixed', async (req, res, next) => {
  try {
    const r = parseFixedRule(req.body);
    await query(
      `INSERT INTO spending_fixed (label, category, amount, starts_on, ends_on) VALUES (?, ?, ?, ?, ?)`,
      [r.label, r.category, r.amount, r.starts_on, r.ends_on ?? null]
    );
    res.status(201).json({ fixed: await loadFixedRules() });
  } catch (e) { next(e); }
});

spendingRouter.patch('/fixed/:id', async (req, res, next) => {
  try {
    const id = parseId(req.params.id, 'Fixed cost');
    const [cur] = await query(`SELECT starts_on, ends_on FROM spending_fixed WHERE id = ?`, [id]);
    if (!cur) return res.status(404).json({ error: 'Not found' });
    const r = parseFixedRule(req.body, { partial: true });
    const starts = r.starts_on ?? cur.starts_on;
    const ends = r.ends_on !== undefined ? r.ends_on : cur.ends_on;
    if (ends && ends < starts) throw badRequest('ends_on comes before starts_on');
    const keys = Object.keys(r);
    if (!keys.length) throw badRequest('Nothing to change');
    await query(`UPDATE spending_fixed SET ${keys.map(k => `${k} = ?`).join(', ')} WHERE id = ?`, [...keys.map(k => r[k]), id]);
    res.json({ fixed: await loadFixedRules() });
  } catch (e) { next(e); }
});

spendingRouter.delete('/fixed/:id', async (req, res, next) => {
  try {
    const id = parseId(req.params.id, 'Fixed cost');
    const r = await query(`DELETE FROM spending_fixed WHERE id = ?`, [id]);
    if (!r.affectedRows) return res.status(404).json({ error: 'Not found' });
    res.json({ fixed: await loadFixedRules() });
  } catch (e) { next(e); }
});

/**
 * Company subsidies: POST /api/spending/subsidy { keyword, share_pct }, PATCH
 * /api/spending/subsidy/:id with either, DELETE /api/spending/subsidy/:id. Each answers
 * with the full list.
 */
spendingRouter.post('/subsidy', async (req, res, next) => {
  try {
    const r = parseSubsidyRule(req.body);
    await query(`INSERT INTO spending_subsidy (keyword, share_pct) VALUES (?, ?)`, [r.keyword, r.share_pct]);
    res.status(201).json({ subsidies: await loadSubsidies() });
  } catch (e) { next(e); }
});

spendingRouter.patch('/subsidy/:id', async (req, res, next) => {
  try {
    const id = parseId(req.params.id, 'Subsidy');
    const r = parseSubsidyRule(req.body, { partial: true });
    const keys = Object.keys(r);
    if (!keys.length) throw badRequest('Nothing to change');
    const done = await query(`UPDATE spending_subsidy SET ${keys.map(k => `${k} = ?`).join(', ')} WHERE id = ?`, [...keys.map(k => r[k]), id]);
    if (!done.affectedRows) return res.status(404).json({ error: 'Not found' });
    res.json({ subsidies: await loadSubsidies() });
  } catch (e) { next(e); }
});

spendingRouter.delete('/subsidy/:id', async (req, res, next) => {
  try {
    const id = parseId(req.params.id, 'Subsidy');
    const done = await query(`DELETE FROM spending_subsidy WHERE id = ?`, [id]);
    if (!done.affectedRows) return res.status(404).json({ error: 'Not found' });
    res.json({ subsidies: await loadSubsidies() });
  } catch (e) { next(e); }
});
