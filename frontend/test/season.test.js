import test from 'node:test';
import assert from 'node:assert/strict';
import { seasonFor } from '../src/season.js';

const on = s => seasonFor(new Date(`${s}T12:00:00`));

test('season: Christmas from 22 to 28 December (Christmas Day, 3 days either side)', () => {
  assert.equal(on('2026-11-30'), 'fall');
  assert.equal(on('2026-12-01'), null);
  assert.equal(on('2026-12-21'), null);
  assert.equal(on('2026-12-22'), 'christmas');
  assert.equal(on('2026-12-25'), 'christmas');
  assert.equal(on('2026-12-28'), 'christmas');
  assert.equal(on('2026-12-29'), null);
  assert.equal(on('2027-01-10'), null);
});

test('season: Halloween 28 October – 3 November, fall foliage around it', () => {
  assert.equal(on('2026-08-31'), null);
  assert.equal(on('2026-09-01'), 'fall');
  assert.equal(on('2026-10-27'), 'fall');
  assert.equal(on('2026-10-28'), 'halloween');
  assert.equal(on('2026-10-31'), 'halloween');
  assert.equal(on('2026-11-03'), 'halloween');
  assert.equal(on('2026-11-04'), 'fall');
  assert.equal(on('2026-11-30'), 'fall');
});

test('season: spring from March to May, nothing in summer or February', () => {
  assert.equal(on('2026-02-28'), null);
  assert.equal(on('2026-03-01'), 'spring');
  assert.equal(on('2026-05-31'), 'spring');
  assert.equal(on('2026-06-01'), null);
  assert.equal(on('2026-07-15'), null);
});
