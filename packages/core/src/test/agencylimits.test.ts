// C-06d: the limits of a partner's prices live once in `@pilotix/shared › AGENCY_PRICE_LIMITS`; the server schemas
// (`agencies.ts › PricesIn`, `Products`) and the web price editor read them. Same limits as before the move.
import test from 'node:test';
import assert from 'node:assert/strict';
import { AGENCY_PRICE_LIMITS, NO_AGENCY_PRICES } from '@pilotix/shared';
import { agencyProcs } from '../modules/agencies';

test('AGENCY_PRICE_LIMITS keeps the limits the server always had', () => {
  assert.deepEqual({ ...AGENCY_PRICE_LIMITS }, { moneyMax: 10_000_000, percentMax: 100, volumeAboveMax: 1_000_000, productsMax: 2000 });
});

test('agency.prices accepts each limit and refuses one past it', () => {
  const schema = agencyProcs['agency.prices'].input;
  const L = AGENCY_PRICE_LIMITS;
  const ok = (over: object) => schema.safeParse({ prices: { ...structuredClone(NO_AGENCY_PRICES), ...over } }).success;
  for (const k of ['perConfirmed', 'perDelivered', 'perUpsell', 'monthly', 'perSuccess'] as const) {
    assert.equal(ok({ [k]: L.moneyMax }), true, k);
    assert.equal(ok({ [k]: L.moneyMax + 1 }), false, k);
    assert.equal(ok({ [k]: -1 }), false, k);
  }
  assert.equal(ok({ profitRate: L.percentMax }), true);
  assert.equal(ok({ profitRate: L.percentMax + 1 }), false);
  assert.equal(ok({ bonusRate: { min: L.percentMax, amount: L.moneyMax } }), true);
  assert.equal(ok({ bonusRate: { min: L.percentMax + 1, amount: 0 } }), false);
  assert.equal(ok({ bonusRate: { min: 0, amount: L.moneyMax + 1 } }), false);
  assert.equal(ok({ bonusVolume: { above: L.volumeAboveMax, amount: L.moneyMax } }), true);
  assert.equal(ok({ bonusVolume: { above: L.volumeAboveMax + 1, amount: 0 } }), false);
  assert.equal(ok({ bonusVolume: { above: 0, amount: L.moneyMax + 1 } }), false);
});

test('partners.request caps the products of a marketer at productsMax', () => {
  const schema = agencyProcs['partners.request'].input;
  const ok = (products: number[] | null) => schema.safeParse({ agencyId: 1, tasks: ['marketing'], products }).success;
  assert.equal(ok(null), true);
  assert.equal(ok(Array.from({ length: AGENCY_PRICE_LIMITS.productsMax }, (_, i) => i + 1)), true);
  assert.equal(ok(Array.from({ length: AGENCY_PRICE_LIMITS.productsMax + 1 }, (_, i) => i + 1)), false);
});
