// The order journey CI must never let break (ROADMAP Phase 0 item 7, ledger P0-08): a confirmation agent creates an
// order by hand and confirms it, and what is SAVED in the database is checked row by row — not only what the API
// answers. CI runs this file as its own step (« Order journey ») before the full core suite, so a change that breaks
// it shows by name and stops the push from going live (deploy.yml needs Pilotix CI green).
// It pins today's behavior (30 Nov 2026); a deliberate rule change updates this file in the same change.
import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { call, Ctx, Db } from '../index';
import { EMAILS, setup } from './harness';

let db: Db;
let as: (email: string) => Promise<Ctx>;

before(async () => {
  ({ db, as } = await setup(50));
});

const row = async (sql: string, args: unknown[]) => (await db.query(sql, args))[0] as any;
const orderRow = (id: number) => row('SELECT * FROM orders WHERE id = $1', [id]);
const events = async (id: number) =>
  (await db.query('SELECT kind, user_id, from_value, to_value FROM order_events WHERE order_id = $1 ORDER BY id', [id])).map((e: any) => ({
    kind: e.kind,
    user: e.user_id == null ? null : Number(e.user_id),
    from: e.from_value,
    to: e.to_value,
  }));
const stockOf = async (variantId: number) => Number((await row('SELECT COALESCE(sum(qty), 0) AS q FROM stock WHERE variant_id = $1', [variantId])).q);

test('order journey: create by hand → confirm, saved state checked in the database', async () => {
  const conf = await as(EMAILS.conf);
  const me = conf.session.profile.id;
  // a product of the demo shop with its first variant, in stock (the same one core.test.ts ships and returns)
  const prod = await row(
    `SELECT p.id, p.price, v.id AS vid FROM products p JOIN product_variants v ON v.product_id = p.id AND v.active
      WHERE p.active ORDER BY p.id, v.id LIMIT 1`,
    [],
  );
  const pid = Number(prod.id);
  const vid = Number(prod.vid);
  const stockBefore = await stockOf(vid);
  assert.ok(stockBefore >= 2, 'the demo product has stock');

  // ── 1. create ─────────────────────────────────────────────────────────────────────────────────────────────────
  const created: any = await call('orders.create', conf, {
    customerName: 'Client Parcours',
    phone: '+213 550 12 34 56',
    wilayaId: 16,
    commune: 'Hydra',
    items: [{ productId: pid, variantId: vid, qty: 2 }],
  });
  const id = Number(created.id);
  let o = await orderRow(id);
  assert.ok(o, 'the order is saved');
  assert.equal(o.ref, created.ref);
  assert.equal(o.conf_status, 'new');
  assert.equal(o.follow_status, null, 'not in delivery before it is confirmed');
  assert.equal(o.phone, '0550123456', 'phone saved normalized');
  assert.equal(o.customer_name, 'Client Parcours');
  assert.equal(Number(o.wilaya_id), 16);
  assert.equal(o.commune, 'Hydra');
  assert.equal(Number(o.created_by), me);
  assert.equal(Number(o.agent_id), me, 'an order the agent creates is hers to confirm');
  assert.equal(o.confirmed_at, null);
  assert.equal(Number(o.attempts), 0);
  assert.equal(Number(o.version), 1);
  // money: whole dinars, integers, total = subtotal + delivery fee - discount
  const items = await db.query('SELECT product_id, variant_id, qty, unit_price FROM order_items WHERE order_id = $1', [id]);
  assert.equal(items.length, 1);
  const it: any = items[0];
  assert.equal(Number(it.product_id), pid);
  assert.equal(Number(it.variant_id), vid);
  assert.equal(Number(it.qty), 2);
  assert.equal(Number(it.unit_price), Number(prod.price), 'unit price from the product');
  for (const k of ['subtotal', 'delivery_fee', 'discount', 'total']) assert.ok(Number.isInteger(Number(o[k])), `${k} is a whole number`);
  assert.equal(Number(o.subtotal), 2 * Number(prod.price));
  assert.ok(Number(o.delivery_fee) > 0, 'fee from the client grid');
  assert.equal(Number(o.total), Number(o.subtotal) + Number(o.delivery_fee) - Number(o.discount));
  assert.equal(Number(created.total), Number(o.total), 'the API answers what is saved');
  // the customer is saved with the same phone
  const cust = await row('SELECT phone, name FROM customers WHERE id = $1', [o.customer_id]);
  assert.equal(cust.phone, '0550123456');
  // history: « created » by the agent, nothing else by a person yet
  const evCreated = (await events(id)).filter((e) => e.kind !== 'chat');
  assert.deepEqual(evCreated, [{ kind: 'created', user: me, from: null, to: 'new' }]);
  assert.equal(await stockOf(vid), stockBefore, 'creating an order does not move stock');

  // ── 2. confirm ────────────────────────────────────────────────────────────────────────────────────────────────
  // another confirmation agent cannot confirm it (not hers): refused, nothing saved
  const other = await as(EMAILS.conf2);
  await assert.rejects(call('orders.setConf', other, { ids: [id], status: 'confirmed' }), /pas donnée|autre agent/);
  assert.equal((await orderRow(id)).conf_status, 'new', 'a refused confirmation changes nothing');

  await call('orders.setConf', conf, { ids: [id], status: 'confirmed', clientId: 'journey-confirm-0001' });
  o = await orderRow(id);
  assert.equal(o.conf_status, 'confirmed');
  assert.equal(o.follow_status, 'to_prepare', 'a confirmed order goes to the depot');
  assert.ok(o.confirmed_at, 'confirmation time saved');
  assert.ok(o.last_call_at, 'the call is saved');
  assert.equal(o.next_call_at, null, 'no call left to make');
  assert.equal(Number(o.attempts), 0, 'a confirmation is not a failed try');
  assert.equal(Number(o.agent_id), me);
  assert.equal(Number(o.version), 2);
  assert.equal(Number(o.total), Number(o.subtotal) + Number(o.delivery_fee) - Number(o.discount), 'money unchanged by confirming');
  assert.equal(Number((await row('SELECT count(*) AS n FROM order_items WHERE order_id = $1', [id])).n), 1);
  const evConfirmed = (await events(id)).filter((e) => e.kind !== 'chat');
  assert.deepEqual(evConfirmed, [
    { kind: 'created', user: me, from: null, to: 'new' },
    { kind: 'conf_status', user: me, from: 'new', to: 'confirmed' },
    { kind: 'follow_status', user: me, from: null, to: 'to_prepare' },
  ]);
  assert.equal(await stockOf(vid), stockBefore, 'stock moves at shipping, not at confirmation (today)');

  // the same confirmation sent again (offline retry, same clientId) is not applied twice
  await call('orders.setConf', conf, { ids: [id], status: 'confirmed', clientId: 'journey-confirm-0001' });
  assert.deepEqual((await events(id)).filter((e) => e.kind !== 'chat'), evConfirmed, 'a retry writes no second history line');
  assert.equal(Number((await orderRow(id)).version), 2, 'a retry does not touch the order');

  // a fresh session reads back the saved state through the API
  const fresh: any = await call('orders.get', await as(EMAILS.conf), { id });
  assert.equal(fresh.confStatus, 'confirmed');
  assert.equal(fresh.followStatus, 'to_prepare');
  assert.equal(Number(fresh.total), Number(o.total));
  // and the depot sees it waiting to be prepared
  const depot: any = await call('orders.list', await as(EMAILS.depot), { q: o.ref, pageSize: 5 });
  assert.ok(depot.rows.some((r: any) => r.id === id && r.followStatus === 'to_prepare'), 'the depot sees it « à préparer »');
});
