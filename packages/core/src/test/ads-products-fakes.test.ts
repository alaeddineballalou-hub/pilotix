// Marketing › Publicité › Résultats par produit (the owner, 9 Dec 2026): « Fake » pressed shows the fake orders' list —
// moneyOf carries their numbers, and only theirs.
import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { Db } from '../index';
import { ATT_REFS_MAX, moneyOf } from '../modules/ads';
import { setup } from './harness';

let db: Db;
before(async () => {
  ({ db } = await setup(300));
});

const o = (id: number, conf_status: string, follow_status: string | null = null) => ({ id, ref: `PX${id}`, conf_status, follow_status, total: 0, delivery_cost: 0, qty: 0, achat: 0, return_fee: 0, swap_fee: 0 });

test('the fakes of a product: counted in att, their order numbers in attRefs, never a real order', async () => {
  const m = await moneyOf(db, [o(1, 'fake'), o(2, 'wrong_number'), o(3, 'confirmed', 'delivered'), o(4, 'cancelled'), o(5, 'new')], 0);
  assert.equal(m.att, 2);
  assert.deepEqual(m.attRefs, ['PX1', 'PX2']);
  // the rest of the table: 1 confirmed, 1 cancelled by a real client, 1 still to call (n − c − ref − att)
  assert.deepEqual([m.n, m.c, m.ref, m.n - m.c - m.ref - m.att], [5, 1, 1, 1]);
});

test('the fakes list stops at ATT_REFS_MAX; the count does not', async () => {
  const many = Array.from({ length: ATT_REFS_MAX + 5 }, (_, i) => o(100 + i, 'fake'));
  const m = await moneyOf(db, many, 0);
  assert.equal(m.att, ATT_REFS_MAX + 5);
  assert.equal(m.attRefs?.length, ATT_REFS_MAX);
});
