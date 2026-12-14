import test from 'node:test';
import assert from 'node:assert/strict';
import { summarize, brandOf, groupOf, colorOf, COLOR_SLOTS, applySubsidies, companyShare } from '../src/spending.js';

const item = (o) => ({ id: Math.random(), spent_at: '2026-03-02 08:36', merchant: 'X', amount: 1000, discount: 0, kind: 'spend', status: 'ok', category: 'dining', source: 'hyundai', ...o });

test('summarize: counts ok spending net of discounts and refunds; leaves out cancelled, unbilled and points', () => {
  const s = summarize([
    item({ amount: 10000, discount: 1000 }),                                 // 9,000
    item({ amount: 5000, spent_at: '2026-04-01 10:00', category: 'cafe' }),  // 5,000
    item({ amount: -2000, kind: 'refund' }),                                 // −2,000 back
    item({ amount: 150000, status: 'cancelled', category: 'transport' }),
    item({ amount: 990000, status: 'unbilled', category: 'health' }),
    item({ amount: -1709, kind: 'credit', category: 'points', source: 'kb' }),
  ], 2026, '2026-12-14');
  assert.equal(s.total, 12000);
  assert.equal(s.purchases, 2);
  assert.equal(s.months[2].total, 7000);
  assert.equal(s.months[3].rest, 5000);   // cafés have no colour of their own
  assert.deepEqual(s.categories.find(c => c.category === 'cafe').months.slice(2, 5), [0, 5000, 0]);
  assert.equal(s.categories.find(c => c.category === 'dining').months[2], 7000);
  assert.deepEqual(s.categories.map(c => [c.category, c.total]), [['dining', 7000], ['cafe', 5000]]);
  assert.equal(s.refunds, 2000);
  assert.equal(s.points, 1709);
  assert.deepEqual(s.cancelled, { count: 1, total: 150000 });
  assert.equal(s.unbilled.total, 990000);
  assert.equal(s.monthsCounted, 12);
  assert.equal(s.perMonth, 1000);
});

test('summarize: the current year averages over the months it has had', () => {
  const s = summarize([item({ amount: 3000, spent_at: '2027-02-10 09:00' })], 2027, '2027-03-05');
  assert.equal(s.monthsCounted, 3);
  assert.equal(s.perMonth, 1000);
});

test('brandOf: branches of one chain add up; company suffixes drop', () => {
  assert.equal(brandOf('한국맥도날드(유) 서울역DT점'), '맥도날드');
  assert.equal(brandOf('맥도날드속초DT점'), '맥도날드');
  assert.equal(brandOf('(주) 동네마트'), '동네마트');
  assert.equal(brandOf('주식회사 케이바이브'), '케이바이브');
});

test('colours: eight fixed slots, every other category grey', () => {
  assert.equal(COLOR_SLOTS.length, 8);
  assert.equal(colorOf('education'), 'var(--spend-1)');
  assert.equal(groupOf('bills'), 'rest');
  assert.equal(colorOf('bills'), 'var(--spend-rest)');
  assert.equal(groupOf('utilities'), 'housing');
  assert.equal(colorOf('utilities'), colorOf('housing'));
});

test('summarize: fixed monthly costs count in totals and categories, not as purchases or shops', () => {
  const rent = m => item({ id: `fixed-1-2026-${m}`, source: 'fixed', spent_at: `2026-${m}-01 00:00`, merchant: '월세', amount: 500000, category: 'housing' });
  const s = summarize([rent('01'), rent('02'), item({ amount: 9000 })], 2026, '2026-12-14');
  assert.equal(s.total, 1009000);
  assert.equal(s.fixed, 1000000);
  assert.equal(s.purchases, 1);
  assert.equal(s.months[0].housing, 500000);
  assert.equal(s.categories[0].category, 'housing');
  assert.deepEqual(s.merchants.map(b => b.name), ['X']);
  assert.equal(s.big.length, 0);
  assert.equal(s.bySource.fixed, 1000000);
});

test('subsidies: the company share comes off matching items and is kept apart', () => {
  const rules = [{ keyword: 'preply', share_pct: 80 }, { keyword: '지하철', share_pct: 100 }];
  assert.equal(companyShare({ merchant: 'Preply' }, rules), 0.8);
  assert.equal(companyShare({ merchant: '(주)티머니 지하철' }, rules), 1);
  assert.equal(companyShare({ merchant: '맥도날드' }, rules), 0);
  const items = [
    item({ merchant: 'Preply', amount: 450000, category: 'education' }),
    item({ merchant: '(주)티머니 지하철', amount: 40000, category: 'transport', spent_at: '2026-04-01 00:00' }),
    item({ merchant: 'Preply', amount: 450000, status: 'cancelled' }),
    item({ amount: 9000 }),
  ];
  const net = applySubsidies(items, rules);
  assert.deepEqual(net.map(x => x.subsidy), [360000, 40000, undefined, undefined]);
  const s = summarize(net, 2026, '2026-12-14');
  assert.equal(s.total, 90000 + 9000);
  assert.equal(s.company, 400000);
  assert.equal(s.months[2].company, 360000);
  assert.equal(s.categories.find(c => c.category === 'education').company[2], 360000);
  assert.ok(!s.merchants.some(b => b.name === '지하철'), 'a fully paid shop is not among your shops');
  assert.equal(applySubsidies(items, []), items);
});
