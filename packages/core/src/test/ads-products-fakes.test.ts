// Marketing › Publicité › Résultats par produit (the owner, 9 Dec 2026): « Fake » pressed shows the fake orders' list —
// moneyOf carries their numbers, and only theirs.
import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { Db } from '../index';
import { ATT_REFS_MAX, dupsOf, moneyOf, ordersOf } from '../modules/ads';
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

test('Qualité counts the doublons as bad leads (the owner, 10 Dec 2026): dupsOf finds a product’s duplicates, only theirs', async () => {
  // two products that are the first product of at least 2 orders each
  const firsts = await db.query(
    `SELECT pid, array_agg(id ORDER BY id) AS ids FROM (
       SELECT o.id, (SELECT i.product_id FROM order_items i WHERE i.order_id = o.id ORDER BY i.is_upsell, i.id LIMIT 1) AS pid FROM orders o
     ) x WHERE pid IS NOT NULL GROUP BY pid HAVING count(*) >= 2 ORDER BY pid LIMIT 2`,
  );
  const [p1, p2] = firsts.map((r: any) => Number(r.pid));
  const mine = firsts[0].ids.slice(0, 2).map(Number);
  const other = firsts[1].ids.slice(0, 1).map(Number);
  assert.ok(mine.length === 2 && other.length === 1 && p1 !== p2, 'the seed has orders for two products');
  await db.query(`UPDATE orders SET created_at = '2031-03-05T10:00:00Z', conf_status = 'new' WHERE id = ANY($1)`, [[...mine, ...other]]);
  await db.query(`UPDATE orders SET conf_status = 'duplicate' WHERE id = ANY($1)`, [[mine[0], other[0]]]);
  const d = await dupsOf(db, [p1], '2031-03-05', '2031-03-05');
  // one duplicate of p1 that day; p2's duplicate is never p1's; a non-duplicate order never counts
  assert.equal(d.filter((x) => Number(x.product_id) === p1).length, 1);
  assert.equal(d.filter((x) => Number(x.product_id) === p2).length, 0);
  // and the money's own rows still leave it out (« Leads » without the doublons)
  const rows = await ordersOf(db, [p1], '2031-03-05', '2031-03-05');
  assert.ok(!rows.some((o: any) => Number(o.id) === mine[0]));
});
