// C-07: what confirmed orders already promise (« réservé ») is written once, `RESERVED` (modules/stockquery.ts). Dellal's
// « disponible » reads it; this test pins that it gives the same numbers as before on the demo shop, with a « sans
// stock » order and a confirmed order on the road added (the cases where the copies used to differ).
import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { Db, num } from '../db';
import { searchProducts } from '../modules/dellal';
import { RESERVED } from '../modules/stockquery';
import { setup } from './harness';

let db: Db;
before(async () => {
  ({ db } = await setup(140));
  // one confirmed order back to « sans stock » (no delivery status), one already on the road: neither changes how much
  // Dellal can sell twice
  const [a, b] = await db.query(`SELECT id FROM orders WHERE conf_status = 'confirmed' AND follow_status IN ('to_prepare','prepared') ORDER BY id LIMIT 2`);
  await db.query(`UPDATE orders SET conf_status = 'no_stock', follow_status = NULL WHERE id = $1`, [a.id]);
  await db.query(`UPDATE orders SET follow_status = 'shipped' WHERE id = $1`, [b.id]);
});

/** Dellal's « disponible » as it was written before C-07 (its own copy of the reservation). */
async function before07(): Promise<Map<number, number>> {
  const r = await db.query(
    `WITH r AS (
       SELECT i.variant_id, sum(i.qty)::int AS n FROM order_items i JOIN orders o ON o.id = i.order_id
       WHERE i.variant_id IS NOT NULL AND o.conf_status IN ('confirmed','no_stock') AND (o.follow_status IS NULL OR o.follow_status IN ('to_prepare','prepared'))
       GROUP BY 1)
     SELECT v.id, COALESCE((SELECT sum(s.qty) FROM stock s WHERE s.variant_id = v.id), 0)::int - COALESCE(r.n, 0) AS available
     FROM product_variants v JOIN products p ON p.id = v.product_id LEFT JOIN r ON r.variant_id = v.id
     WHERE p.active AND NOT p.is_service AND v.active`,
  );
  return new Map(r.map((x: any) => [num(x.id), Math.max(0, num(x.available))]));
}

test('Dellal « disponible »: the same numbers as its old copy, for every variant it can sell', async () => {
  const old = await before07();
  const now = new Map<number, number>();
  for (const p of await searchProducts(db, null, 1000)) for (const v of p.variants) now.set(v.variant_id, v.available);
  assert.ok(now.size >= 10, `the demo shop has products to compare (${now.size})`);
  assert.deepEqual(now, old);
});

test('the reservation counts « sans stock » orders and leaves out parcels on the road', async () => {
  const total = num((await db.query(`SELECT COALESCE(sum(n), 0)::int AS n FROM (${RESERVED}) x`))[0].n);
  const byHand = num(
    (
      await db.query(`SELECT COALESCE(sum(i.qty), 0)::int AS n FROM order_items i JOIN orders o ON o.id = i.order_id JOIN products p ON p.id = i.product_id
        WHERE i.variant_id IS NOT NULL AND NOT p.is_service AND o.conf_status IN ('confirmed','no_stock') AND (o.follow_status IS NULL OR o.follow_status IN ('to_prepare','prepared'))`)
    )[0].n,
  );
  assert.equal(total, byHand);
});
