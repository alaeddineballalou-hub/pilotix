// Landing pages › Abandonnées › « Par produit » (the owner's choice 5 « Taux », 2 Dec 2026): the cards' numbers, one line per
// product. A cart counts for the product of its form; the order it became for that same product (not the order's own lines);
// an order marked as a cart with no form behind it for its first line. The lines always add up to the cards above.
import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { call, Ctx, Db } from '../index';
import { EMAILS, setup } from './harness';

let db: Db;
let as: (email: string) => Promise<Ctx>;

before(async () => {
  ({ db, as } = await setup(300));
});

const ZERO = { carts: 0, abandoned: 0, converted: 0, dismissed: 0, orders: 0, confirmed: 0, delivered: 0, deliveredValue: 0 };
const lineOf = (r: any, productId: number) => r.byProduct.find((x: any) => x.productId === productId) ?? { ...ZERO };
const diff = (a: any, b: any) => Object.fromEntries(Object.keys(ZERO).map((k) => [k, a[k] - b[k]]));
/** new orders nobody touched, with a line of a product other than `not` */
const freeNew = async (n: number, not: number[]) =>
  (
    await db.query(
      `SELECT o.id FROM orders o WHERE o.conf_status = 'new' AND o.agent_id IS NULL AND o.follow_status IS NULL AND NOT o.is_exchange
         AND o.wilaya_id IS NOT NULL AND o.commune IS NOT NULL AND NOT o.is_stopdesk AND coalesce(o.came, '') NOT IN ('abandoned', 'recovered')
         AND EXISTS (SELECT 1 FROM order_items i WHERE i.order_id = o.id)
         AND NOT EXISTS (SELECT 1 FROM order_items i WHERE i.order_id = o.id AND i.product_id = ANY($2))
       ORDER BY o.id DESC LIMIT $1`,
      [n, not],
    )
  ).map((r: any) => Number(r.id));

test('each product counts its own carts and what they became; the lines add up to the cards', async () => {
  const admin = await as(EMAILS.admin);
  const [p1, p2] = (await db.query(`SELECT id FROM products WHERE NOT is_service ORDER BY id LIMIT 2`)).map((r: any) => Number(r.id));
  const was: any = await call('landing.leads', admin, {});
  const [x, y, z] = await freeNew(3, [p1, p2]);
  const zProduct = Number((await db.query(`SELECT product_id FROM order_items WHERE order_id = $1 ORDER BY id LIMIT 1`, [z]))[0].product_id);
  const wasZ = lineOf(was, zProduct);

  // three hours ago: well past the time a form becomes an abandoned cart
  const at = new Date(Date.now() - 3 * 3600_000).toISOString();
  let phone = 550_900_100;
  // a cart « À traiter » is one Pilotix could not add by itself (tried just now: it waits 5 minutes before trying again)
  const lead = async (productId: number, status: 'abandoned' | 'converted' | 'dismissed', orderId: number | null = null) =>
    db.query(
      `INSERT INTO landing_leads (at, last_at, product_id, qty, unit_price, phone, status, abandoned_at, order_id, auto_order, handled_at, note)
       VALUES ($1, $1, $2, 1, 4500, $3, $4, $1, $5, $6, CASE WHEN $4 = 'abandoned' THEN now() END, CASE WHEN $4 = 'abandoned' THEN 'Wilaya non choisie' END)`,
      [at, productId, `0${phone++}`, status, orderId, orderId !== null],
    );
  // p1: one cart still to handle, one set aside, one turned into order x (its lines are another product's: the cart decides)
  await lead(p1, 'abandoned');
  await lead(p1, 'dismissed');
  await lead(p1, 'converted', x);
  // p2: one cart turned into order y, which the client cancels
  await lead(p2, 'converted', y);
  // z: marked as a cart by hand, no form behind it: its first line's product
  await db.query(`UPDATE orders SET came = 'abandoned' WHERE id = ANY($1)`, [[x, y]]);
  await db.query(`UPDATE orders SET came = 'recovered' WHERE id = $1`, [z]);
  await call('orders.setConf', admin, { ids: [x], status: 'confirmed' });
  await call('orders.setConf', admin, { ids: [y], status: 'cancelled', reason: 'price', note: 'le client a dit non merci' });
  await db.query(`UPDATE orders SET follow_status = 'delivered', delivered_at = now() WHERE id = $1`, [x]);
  const xTotal = Number((await db.query('SELECT total FROM orders WHERE id = $1', [x]))[0].total);

  const now: any = await call('landing.leads', admin, {});
  assert.deepEqual(diff(lineOf(now, p1), lineOf(was, p1)), { carts: 3, abandoned: 1, converted: 1, dismissed: 1, orders: 1, confirmed: 1, delivered: 1, deliveredValue: xTotal });
  assert.deepEqual(diff(lineOf(now, p2), lineOf(was, p2)), { carts: 1, abandoned: 0, converted: 1, dismissed: 0, orders: 1, confirmed: 0, delivered: 0, deliveredValue: 0 });
  assert.equal(lineOf(now, zProduct).orders - wasZ.orders, 1, 'no form: the order’s first line');
  const p1Line = lineOf(now, p1);
  assert.ok(p1Line.name.length > 0, 'the product’s name');

  // the lines add up to the cards above them
  const sum = (k: string) => now.byProduct.reduce((a: number, r: any) => a + r[k], 0);
  assert.equal(sum('abandoned'), now.stats.abandoned);
  assert.equal(sum('converted'), now.stats.converted);
  assert.equal(sum('dismissed'), now.stats.dismissed);
  assert.equal(sum('orders'), now.stats.orders);
  assert.equal(sum('confirmed'), now.stats.confirmed);
  assert.equal(sum('delivered'), now.stats.delivered);
  assert.equal(sum('deliveredValue'), now.stats.deliveredValue);
  // most carts first
  for (let i = 1; i < now.byProduct.length; i++) assert.ok(now.byProduct[i - 1].carts >= now.byProduct[i].carts);
});

test('a marketer sees the lines too (no customer in them)', async () => {
  const mk = await as(EMAILS.marketer);
  const r: any = await call('landing.leads', mk, {});
  assert.ok(Array.isArray(r.byProduct));
  for (const l of r.byProduct) assert.deepEqual(Object.keys(l).sort(), ['abandoned', 'carts', 'confirmed', 'converted', 'deliveredValue', 'delivered', 'dismissed', 'name', 'orders', 'photo', 'productId', 'variants'].sort());
});
