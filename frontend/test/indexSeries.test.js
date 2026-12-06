import test from 'node:test';
import assert from 'node:assert/strict';
import { sliceDays, periodStats, downsample } from '../src/indexSeries.js';

const s = pts => Object.entries(pts).map(([d, v]) => ({ d, v }));

test('sliceDays keeps the trailing window from the last date; null keeps everything', () => {
  const rows = s({ '2024-01-01': 1, '2025-06-01': 2, '2026-01-02': 3, '2026-11-20': 4 });
  assert.deepEqual(sliceDays(rows, 365).map(r => r.v), [3, 4]);
  assert.equal(sliceDays(rows, null).length, 4);
  assert.equal(sliceDays(rows, 99999).length, 4);
});

test('periodStats: change, CAGR, high/low and the deepest fall', () => {
  const st = periodStats(s({ '2020-01-01': 100, '2021-01-01': 200, '2022-01-01': 50, '2024-01-01': 150 }));
  assert.ok(Math.abs(st.change - 0.5) < 1e-12);
  assert.ok(Math.abs(st.cagr - (1.5 ** (1 / st.years) - 1)) < 1e-12);
  assert.equal(st.high.d, '2021-01-01');
  assert.equal(st.low.v, 50);
  assert.ok(Math.abs(st.fromHigh - (150 / 200 - 1)) < 1e-12);
  assert.deepEqual(st.maxDD, { pct: -0.75, peak: '2021-01-01', trough: '2022-01-01' });
  assert.equal(periodStats(s({ '2026-01-01': 1, '2026-06-01': 2 })).cagr, null); // under a year
});

test('downsample keeps first, last and each bucket\'s extremes in date order', () => {
  const rows = Array.from({ length: 10_000 }, (_, i) => ({ d: `d${String(i).padStart(5, '0')}`, v: 100 + Math.sin(i / 50) * 10 }));
  rows[4321].v = 1; // a crash day must survive thinning
  const out = downsample(rows, 1000);
  assert.ok(out.length <= 1002);
  assert.equal(out[0], rows[0]);
  assert.equal(out.at(-1), rows.at(-1));
  assert.ok(out.includes(rows[4321]));
  for (let i = 1; i < out.length; i++) assert.ok(out[i - 1].d < out[i].d);
  assert.equal(downsample(rows.slice(0, 50), 1000).length, 50);
});
