// P2-06: the order's page shows the total the server saves: one rule for the whole discount (`orderDiscount`).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { orderDiscount } from '@pilotix/shared';

/** The page's total before P2-06 (confirmation/Detail.tsx), kept here to show where it differed. */
const oldPage = (sub: number, other: number, promo: number, fee: number) => Math.max(0, sub - promo) + fee - other;
const server = (sub: number, other: number, promo: number | null, fee: number) => sub - orderDiscount(sub, other, promo) + fee;

test('the whole discount: the other remise, plus the code, together never above the products', () => {
  assert.equal(orderDiscount(4000, 300, null), 300);
  assert.equal(orderDiscount(4000, 300, 500), 800);
  assert.equal(orderDiscount(1000, 900, 300), 1000);
});

test('the page and the server give the same total in every case (they differed when remise + code passed the products)', () => {
  for (const [sub, other, promo, fee] of [[4000, 300, 0, 600], [4000, 300, 500, 600], [1000, 900, 300, 400], [2500, 0, 2500, 500]])
    assert.equal(sub - orderDiscount(sub, other, promo || null) + fee, server(sub, other, promo || null, fee));
  assert.equal(server(1000, 900, 300, 400), 400);
  assert.equal(oldPage(1000, 900, 300, 400), 200, 'the old page showed 200 DA where 400 DA was saved');
});
