import { test } from 'node:test';
import assert from 'node:assert/strict';
import { basePriceOf, shownPriceOf, unitPriceOf } from '../modules/landing';

// The owner's choice A (3 Dec 2026): « fix the price problem A » — a page kept its own 10 500 DA while the product's
// colours were 9 800 and the ad said 9 800. The product's price always wins; the page's own price only when the product
// has none.

test('a colour’s price wins over the page’s own price', () => {
  const pc = { price: 10500, variants: [{ id: 1, price: 9800 }, { id: 2, price: 9800 }] } as any;
  assert.equal(unitPriceOf(10500, pc, 1), 9800);
  assert.equal(shownPriceOf(10500, pc), 9800);
});

test('a colour without its own price takes the product’s, never the page’s', () => {
  const pc = { price: 9800, variants: [{ id: 1, price: null }, { id: 2, price: 0 }] } as any;
  assert.equal(unitPriceOf(12000, pc, 1), 9800);
  assert.equal(unitPriceOf(12000, pc, 2), 9800);
  assert.equal(shownPriceOf(12000, pc), 9800);
});

test('the page’s own price only for a product without a price', () => {
  assert.equal(basePriceOf(7500, 0), 7500);
  assert.equal(basePriceOf(7500, 9800), 9800);
  assert.equal(basePriceOf(null, 0), 0);
  assert.equal(shownPriceOf(7500, { price: 0, variants: [] } as any), 7500);
});

test('the page shows its cheapest colour', () => {
  const pc = { price: 10000, variants: [{ id: 1, price: 11000 }, { id: 2, price: 9500 }, { id: 3, price: null }] } as any;
  assert.equal(shownPriceOf(null, pc), 9500);
});
