/**
 * Setting a lot's average cost: the buys are rescaled by target ÷ the DERIVED average (after
 * sells), so the re-derived average lands exactly on the target.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { avgCostScale, deriveState } from '../src/services/ledgerService.js';

const tx = (id, side, shares, price, trade_date) => ({ id, side, symbol: 'X', account: '', currency: 'USD', shares, price, trade_date });
const rescale = (lot, k) => lot.map(t => (t.side === 'buy' ? { ...t, price: t.price * k } : t));
const avg = lot => deriveState(lot).holdings[0].cost_price;

test('avgCostScale: buys only — same as target ÷ the plain average', () => {
  const lot = [tx(1, 'buy', 10, 100, '2024-01-01'), tx(2, 'buy', 10, 200, '2024-02-01')];
  assert.equal(avgCostScale(lot, 180), 180 / 150);
  assert.ok(Math.abs(avg(rescale(lot, avgCostScale(lot, 180))) - 180) < 1e-9);
});

test('avgCostScale: after a partial sell and a rebuy it lands exactly on the target', () => {
  // Derived average 190.91; the plain average of every buy (150) would have given 229.09.
  const lot = [tx(1, 'buy', 10, 100, '2024-01-01'), tx(2, 'sell', 9, 150, '2024-02-01'), tx(3, 'buy', 10, 200, '2024-03-01')];
  assert.ok(Math.abs(avg(lot) - 2100 / 11) < 1e-9);
  const k = avgCostScale(lot, 180);
  assert.ok(Math.abs(avg(rescale(lot, k)) - 180) < 1e-9);
});

test('avgCostScale: fully sold or zero-cost lots give null (caller sets buys flat)', () => {
  assert.equal(avgCostScale([tx(1, 'buy', 5, 10, '2024-01-01'), tx(2, 'sell', 5, 12, '2024-02-01')], 9), null);
  assert.equal(avgCostScale([tx(1, 'buy', 5, 0, '2024-01-01')], 9), null);
});
