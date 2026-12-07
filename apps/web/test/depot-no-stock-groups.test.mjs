import assert from 'node:assert/strict';
import { test } from 'node:test';
import { noStockGroups } from '../src/pages/depot/noStockGroups.ts';

const line = (productId, variantId, qty = 1, left = 0, off = false) => ({
  productId, variantId, name: 'Product', variant: 'Rose', qty, left, missing: off || qty > left, off,
});
const order = (id, day, items) => ({ id, since: `2026-12-0${day}T00:00:00.000Z`, items });

test('groups missing lines by identity, oldest first, and keeps orders with multiple blockers', () => {
  const older = order(1, 1, [line(1, 11), line(2, 22)]);
  const newer = order(2, 2, [line(1, 11, 2), line(2, 23, 1, 1)]);
  const { groups } = noStockGroups([newer, older]);
  assert.deepEqual(groups.map(g => g.item.variantId), [11, 22]);
  assert.deepEqual(groups.map(g => g.orders.map(o => o.order.id)), [[1, 2], [1]]);
  assert.equal(groups[0].missing, 3);
});

test('combines split lines and subtracts shared availability once', () => {
  const one = order(1, 1, [line(1, 11, 1, 1), line(1, 11, 1, 1)]);
  const two = order(2, 2, [line(1, 11, 3, 1)]);
  const { groups, orderLines } = noStockGroups([one, two]);
  assert.deepEqual(groups[0].orders.map(o => o.qty), [2, 3]);
  assert.equal(groups[0].missing, 4);
  assert.equal(orderLines.get(one)[0].missing, true);
});

test('keeps retired variants, variantless products and orders without a reported shortage visible', () => {
  const pending = order(3, 2, [line(1, 11, 1, 4)]);
  const { groups, ungrouped } = noStockGroups([
    order(1, 1, [line(1, null), line(2, null), line(2, 22, 1, 9, true)]), pending,
  ]);
  assert.deepEqual(groups.map(g => g.missing), [1, 1, null]);
  assert.deepEqual(ungrouped, [pending]);
});
