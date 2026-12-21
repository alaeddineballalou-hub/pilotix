// P2-03 (ROADMAP Phase 2 item 3): a parcel that leaves takes its pieces out of the lots that expire first, like every
// other stock leaving (catalog.ts › moveStock). Before, `setFollow` wrote the stock itself and the lots never went down.
import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { call, Ctx, Db } from '../index';
import { num } from '../db';
import { EMAILS, setup } from './harness';

let db: Db;
let as: (email: string) => Promise<Ctx>;
before(async () => {
  ({ db, as } = await setup(210));
});

test('shipping a parcel empties the lot that expires first, then the next; the stock goes down once', async () => {
  // an order at the depot with one line of a real product
  const o = (await db.query(`SELECT o.id, o.warehouse_id, i.variant_id, i.qty FROM orders o JOIN order_items i ON i.order_id = o.id
    WHERE o.conf_status = 'confirmed' AND o.follow_status = 'prepared' AND i.variant_id IS NOT NULL AND o.warehouse_id IS NOT NULL
      AND (SELECT count(*) FROM order_items x WHERE x.order_id = o.id) = 1 ORDER BY o.id LIMIT 1`))[0];
  assert.ok(o, 'a prepared order with one line');
  const [oid, wid, vid] = [num(o.id), num(o.warehouse_id), num(o.variant_id)];
  await db.query('UPDATE order_items SET qty = 4 WHERE order_id = $1', [oid]);
  await db.query('DELETE FROM stock_batches WHERE variant_id = $1 AND warehouse_id = $2', [vid, wid]);
  // two lots: 3 pieces expiring in March, 10 in June (and none in another depot)
  await db.query(`INSERT INTO stock_batches (variant_id, warehouse_id, lot, expires_on, qty, received) VALUES ($1, $2, 'L-MAR', '2027-03-01', 3, 3), ($1, $2, 'L-JUN', '2027-06-01', 10, 10)`, [vid, wid]);
  await db.query(`INSERT INTO stock (variant_id, warehouse_id, qty) VALUES ($1, $2, 50) ON CONFLICT (variant_id, warehouse_id) DO UPDATE SET qty = 50`, [vid, wid]);

  await call('orders.setFollow', await as(EMAILS.admin), { ids: [oid], status: 'shipped' });

  const lots = Object.fromEntries((await db.query('SELECT lot, qty FROM stock_batches WHERE variant_id = $1 AND warehouse_id = $2', [vid, wid])).map((r: any) => [r.lot, num(r.qty)]));
  assert.deepEqual(lots, { 'L-MAR': 0, 'L-JUN': 9 }, 'the March lot first (3), then 1 from June');
  assert.equal(num((await db.query('SELECT qty FROM stock WHERE variant_id = $1 AND warehouse_id = $2', [vid, wid]))[0].qty), 46, 'the stock went down by 4, once');
  const moves = await db.query(`SELECT delta, reason FROM stock_movements WHERE order_id = $1 AND variant_id = $2 AND reason = 'shipped'`, [oid, vid]);
  assert.deepEqual(moves.map((m: any) => num(m.delta)), [-4], 'one movement « shipped » of −4');
});

test('« ↶ Annuler » of the departure puts the pieces back into their lots', async () => {
  const o = (await db.query(`SELECT o.id, o.warehouse_id, i.variant_id FROM orders o JOIN order_items i ON i.order_id = o.id
    WHERE o.conf_status = 'confirmed' AND o.follow_status = 'prepared' AND i.variant_id IS NOT NULL AND o.warehouse_id IS NOT NULL
      AND (SELECT count(*) FROM order_items x WHERE x.order_id = o.id) = 1 ORDER BY o.id LIMIT 1`))[0];
  const [oid, wid, vid] = [num(o.id), num(o.warehouse_id), num(o.variant_id)];
  await db.query('UPDATE order_items SET qty = 4 WHERE order_id = $1', [oid]);
  await db.query('DELETE FROM stock_batches WHERE variant_id = $1 AND warehouse_id = $2', [vid, wid]);
  await db.query(`INSERT INTO stock_batches (variant_id, warehouse_id, lot, expires_on, qty, received) VALUES ($1, $2, 'L-MAR', '2027-03-01', 3, 3), ($1, $2, 'L-JUN', '2027-06-01', 10, 10)`, [vid, wid]);
  const admin = await as(EMAILS.admin);
  await call('orders.setFollow', admin, { ids: [oid], status: 'shipped' });
  await call('orders.undo', admin, { id: oid });
  const lots = Object.fromEntries((await db.query('SELECT lot, qty FROM stock_batches WHERE variant_id = $1 AND warehouse_id = $2', [vid, wid])).map((r: any) => [r.lot, num(r.qty)]));
  assert.deepEqual(lots, { 'L-MAR': 3, 'L-JUN': 10 }, 'both lots as before the departure');
});
