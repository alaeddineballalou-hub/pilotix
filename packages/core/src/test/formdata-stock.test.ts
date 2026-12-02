// D20 answer A (2 Dec 2026): the order form's « left » counts like Produits & stock — stock of the active depots minus
// what confirmed orders promise, « sans stock » orders included (the shared RESERVED).
import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { call, Ctx, Db } from '../index';
import { num } from '../db';
import { RESERVED } from '../modules/stockquery';
import { EMAILS, setup } from './harness';

let db: Db;
let as: (email: string) => Promise<Ctx>;
before(async () => {
  ({ db, as } = await setup(150));
});

test('a « sans stock » order lowers what the order form shows, like Produits', async () => {
  const it = (await db.query(`SELECT i.variant_id, i.qty, o.id FROM order_items i JOIN orders o ON o.id = i.order_id
    WHERE i.variant_id IS NOT NULL AND o.conf_status = 'confirmed' AND o.follow_status = 'to_prepare' ORDER BY o.id LIMIT 1`))[0];
  const vid = num(it.variant_id);
  const left = async () => {
    const d: any = await call('orders.formData', await as(EMAILS.vendeur), {});
    for (const p of d.products) for (const v of p.variants ?? []) if (num(v.id) === vid) return num(v.stock);
    throw new Error('variant not in the form');
  };
  const before = await left();
  await db.query(`UPDATE orders SET conf_status = 'no_stock', follow_status = NULL WHERE id = $1`, [it.id]);
  assert.equal(await left(), before, 'still promised: « sans stock » keeps its stock');
  await db.query(`UPDATE orders SET conf_status = 'cancelled' WHERE id = $1`, [it.id]);
  assert.equal(await left(), before + num(it.qty), 'cancelled: its articles are free again');
});

test('the form and Produits & stock give the same « left » for every variant', async () => {
  const d: any = await call('orders.formData', await as(EMAILS.vendeur), {});
  const want = new Map(
    (await db.query(`WITH r AS (SELECT x.variant_id, sum(x.n)::int AS n FROM (${RESERVED}) x JOIN warehouses wh ON wh.id = x.wid AND wh.active GROUP BY 1)
      SELECT v.id, COALESCE((SELECT sum(s.qty) FROM stock s JOIN warehouses w ON w.id = s.warehouse_id AND w.active WHERE s.variant_id = v.id), 0)::int - COALESCE(r.n, 0) AS left
      FROM product_variants v LEFT JOIN r ON r.variant_id = v.id`)).map((x: any) => [num(x.id), num(x.left)]),
  );
  let n = 0;
  for (const p of d.products) for (const v of p.variants ?? []) {
    assert.equal(num(v.stock), want.get(num(v.id)), `variant ${v.id}`);
    n++;
  }
  assert.ok(n >= 10);
});
