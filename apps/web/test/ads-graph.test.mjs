// Publicité › Pro, the graph's points and scale (the owner, 22 Dec 2026).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { bucketsOf, openFrom, scaleOf } from '../src/pages/ads/graphData.ts';

const p = (v, open = false) => ({ v, open });

test('a point a day; a week (from Saturday) over a long period; never a day to come', () => {
  assert.equal(bucketsOf('2026-12-01', '2026-12-31', '2026-12-22').length, 22);
  const w = bucketsOf('2026-10-01', '2026-12-22', '2026-12-22');
  assert.deepEqual([w[0].from, w[0].to, w[1].from, w[1].to], ['2026-10-01', '2026-10-02', '2026-10-03', '2026-10-09']);
  assert.equal(w[w.length - 1].to, '2026-12-22');
  // every day once
  w.reduce((k, b) => (assert.equal(b.a, k), b.b), 0);
  assert.equal(w[w.length - 1].b, 83);
});

test('a day still on the road never flattens the others', () => {
  const s = scaleOf([p(1000), p(1200), p(1100), p(40000, true)], [900], null);
  assert.ok(s.max >= 1200 && s.max <= 2500, String(s.max));
  // a final day is always whole
  assert.ok(scaleOf([p(1000), p(40000)], [], null).max >= 40000);
});

test('a spike in the days before never flattens the line; orders are counted whole', () => {
  assert.ok(scaleOf([p(1000), p(1200)], [16000, 900], null).max <= 2500);
  for (const top of [1, 2, 3, 7]) for (const v of scaleOf([p(0), p(top)], [], null, true).ticks) assert.equal(v, Math.round(v));
});

test('the scale: 0 on it, a loss under it, a small rate, nothing at all', () => {
  const s = scaleOf([p(-5000), p(12000)], [], null);
  assert.ok(s.min <= -5000 && s.max >= 12000 && s.ticks.includes(0));
  const r = scaleOf([p(0.012), p(0.021)], [], null);
  assert.ok(r.min === 0 && r.max >= 0.021 && r.max < 0.05);
  assert.ok(scaleOf([p(0), p(null)], [null], null).max > 0);
  assert.ok(scaleOf([p(0.31)], [], 0.3).max >= 0.31);
});

test('the grey part: the last days not final in a row', () => {
  assert.equal(openFrom([p(1), p(2, true), p(3), p(4, true), p(null), p(5, true)]), 3);
  assert.equal(openFrom([p(1), p(null)]), 2);
});
