// The full journey of an order (ledger P2-07, ROADMAP Phase 2 exit): Boutique → Confirmation → Dépôt → Livraison →
// Caisse → Statistiques, then the same with a cancel, a return, and two agents at once. At each step what is SAVED is
// checked — the order, its history, the stock and its movements, the money — not only what the API answers.
// It pins today's behavior (22 Dec 2026); a deliberate rule change updates this file in the same change.
import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { call, Ctx, Db } from '../index';
import { num } from '../db';
import { RESERVED } from '../modules/stockquery';
import { EMAILS, setup } from './harness';

let db: Db;
let as: (email: string) => Promise<Ctx>;
let company: number;
let prod: { pid: number; vid: number; price: number };

before(async () => {
  ({ db, as } = await setup(230));
  // a delivery company without an API, with its own price for Algiers (its cost is taken when the parcel leaves)
  company = num((await db.query(`INSERT INTO delivery_companies (name, kind, active) VALUES ('Parcours complet', 'manual', true) RETURNING id`))[0].id);
  await db.query(`INSERT INTO delivery_fees (company_id, wilaya_id, home, desk) VALUES ($1, 16, 550, 350) ON CONFLICT DO NOTHING`, [company]);
  const p = (await db.query(`SELECT p.id, p.price, v.id AS vid FROM products p JOIN product_variants v ON v.product_id = p.id AND v.active
    WHERE p.active AND NOT p.is_service ORDER BY p.id, v.id LIMIT 1`))[0];
  prod = { pid: num(p.id), vid: num(p.vid), price: num(p.price) };
  await db.query(`UPDATE stock SET qty = qty + 50 WHERE variant_id = $1`, [prod.vid]);
});

const order = async (id: number) => (await db.query('SELECT * FROM orders WHERE id = $1', [id]))[0] as any;
const stock = async () => num((await db.query('SELECT COALESCE(sum(qty), 0) AS q FROM stock WHERE variant_id = $1', [prod.vid]))[0].q);
const reserved = async () => num((await db.query(`SELECT COALESCE(sum(n), 0) AS n FROM (${RESERVED}) r WHERE r.variant_id = $1`, [prod.vid]))[0].n);
const statuses = async (id: number) =>
  (await db.query(`SELECT kind, to_value FROM order_events WHERE order_id = $1 AND kind IN ('conf_status', 'follow_status') ORDER BY id`, [id])).map((e: any) => `${e.kind === 'conf_status' ? 'c' : 'f'}:${e.to_value}`);
const moves = async (id: number) => (await db.query(`SELECT reason, delta FROM stock_movements WHERE order_id = $1 ORDER BY id`, [id])).map((m: any) => `${m.reason}:${num(m.delta)}`);
const today = () => ({ from: new Date(Date.now() - 86_400_000).toISOString(), to: new Date(Date.now() + 86_400_000).toISOString() });

async function newOrder(conf: Ctx, phone: string, qty = 2) {
  const o: any = await call('orders.create', conf, { customerName: 'Parcours Complet', phone, wilayaId: 16, commune: 'Hydra', companyId: company, items: [{ productId: prod.pid, variantId: prod.vid, qty }] });
  return num(o.id);
}

test('the whole road: create → confirm → prepare → ship → deliver → cash in → statistics', async () => {
  const [conf, depot, suivi, admin] = [await as(EMAILS.conf), await as(EMAILS.depot), await as(EMAILS.suivi), await as(EMAILS.admin)];
  const stats0: any = await call('stats.overview', admin, today());
  const [stock0, res0] = [await stock(), await reserved()];

  // Boutique → Confirmation: created « Nouvelle », nothing reserved yet
  const id = await newOrder(conf, '0550 77 10 01');
  let o = await order(id);
  assert.deepEqual([o.conf_status, o.follow_status], ['new', null]);
  assert.equal(await reserved(), res0, 'a new order reserves nothing');
  assert.equal(num(o.total), num(o.subtotal) + num(o.delivery_fee) - num(o.discount));

  // confirmed: « À préparer », its 2 pieces reserved, the stock itself untouched
  await call('orders.setConf', conf, { ids: [id], status: 'confirmed' });
  o = await order(id);
  assert.deepEqual([o.conf_status, o.follow_status], ['confirmed', 'to_prepare']);
  assert.ok(o.confirmed_at);
  assert.equal(await reserved(), res0 + 2, 'confirmed: 2 pieces reserved');
  assert.equal(await stock(), stock0, 'the stock moves only when the parcel leaves');

  // Dépôt: prepared, then shipped — the stock goes down once, the reservation ends, the courier's cost is set
  await call('orders.setFollow', depot, { ids: [id], status: 'prepared' });
  await call('orders.setFollow', depot, { ids: [id], status: 'shipped', tracking: 'PC-0001' });
  o = await order(id);
  assert.equal(o.follow_status, 'shipped');
  assert.ok(o.prepared_at && o.shipped_at);
  assert.equal(o.tracking, 'PC-0001');
  assert.equal(await stock(), stock0 - 2, 'shipped: −2 in stock');
  assert.equal(await reserved(), res0, 'shipped: no longer reserved');
  assert.deepEqual(await moves(id), ['shipped:-2']);
  assert.equal(num(o.delivery_cost), 550, 'the company\'s own price for Algiers');

  // Livraison: delivered
  await call('orders.setFollow', suivi, { ids: [id], status: 'delivered' });
  o = await order(id);
  assert.equal(o.follow_status, 'delivered');
  assert.ok(o.delivered_at);
  assert.equal(o.cashed, false, 'delivered, money not received yet');

  // Caisse: the company's money received into the main caisse
  const r: any = await call('cash.receive', admin, { ids: [id], into: 'main' });
  assert.equal(r.orders, 1);
  o = await order(id);
  assert.equal(o.cashed, true);
  const h = (await db.query('SELECT collected, fees, net, received_into FROM cash_handovers WHERE id = $1', [o.handover_id]))[0];
  assert.equal(num(h.collected), num(o.total), 'collected = the order\'s total');
  assert.equal(num(h.net), num(h.collected) - num(h.fees), 'net = collected − the company\'s fees');
  assert.equal(h.received_into, 'main', 'the main caisse');

  // Statistiques: one more confirmed, shipped, delivered, and its total in « cash »
  const stats1: any = await call('stats.overview', admin, today());
  assert.equal(stats1.received - stats0.received, 1);
  assert.equal(stats1.confirmed - stats0.confirmed, 1);
  assert.equal(stats1.shipped - stats0.shipped, 1);
  assert.equal(stats1.delivered - stats0.delivered, 1);
  assert.equal(stats1.cashed - stats0.cashed, num(o.total));

  // its history, in order
  assert.deepEqual(await statuses(id), ['c:confirmed', 'f:to_prepare', 'f:prepared', 'f:shipped', 'f:delivered'].filter((s, k, a) => a.indexOf(s) === k));
  // a cashed delivery stays delivered
  await assert.rejects(call('orders.setFollow', suivi, { ids: [id], status: 'returned', note: 'erreur' }), /encaissée/);
});

test('cancelled before the depot: nothing reserved any more, no stock moved', async () => {
  const conf = await as(EMAILS.conf);
  const [stock0, res0] = [await stock(), await reserved()];
  const id = await newOrder(conf, '0550 77 10 02');
  await call('orders.setConf', conf, { ids: [id], status: 'confirmed' });
  assert.equal(await reserved(), res0 + 2);
  await call('orders.setConf', conf, { ids: [id], status: 'cancelled', reason: 'price', note: 'trop cher pour lui' });
  const o = await order(id);
  assert.equal(o.conf_status, 'cancelled');
  assert.equal(await reserved(), res0, 'cancelled: its pieces free again');
  assert.equal(await stock(), stock0, 'no stock moved');
  assert.deepEqual(await moves(id), []);
});

test('returned: the stock comes back once, the parcel is final', async () => {
  const [conf, depot, suivi] = [await as(EMAILS.conf), await as(EMAILS.depot), await as(EMAILS.suivi)];
  const stock0 = await stock();
  const id = await newOrder(conf, '0550 77 10 03', 3);
  await call('orders.setConf', conf, { ids: [id], status: 'confirmed' });
  await call('orders.setFollow', depot, { ids: [id], status: 'prepared' });
  await call('orders.setFollow', depot, { ids: [id], status: 'shipped', tracking: 'PC-0003' });
  assert.equal(await stock(), stock0 - 3);
  await call('orders.setFollow', suivi, { ids: [id], status: 'returning', note: 'client absent' });
  await call('orders.setFollow', depot, { ids: [id], status: 'returned' });
  const o = await order(id);
  assert.equal(o.follow_status, 'returned');
  assert.ok(o.returned_at);
  assert.equal(await stock(), stock0, 'back in stock');
  assert.deepEqual(await moves(id), ['shipped:-3', 'returned:3'], 'one movement out, one back');
  // returned twice = one effect
  await call('orders.setFollow', depot, { ids: [id], status: 'returned' }).catch(() => null);
  assert.equal(await stock(), stock0, 'still once');
});

test('two agents confirm the same order at once: one confirmation, one reservation', async () => {
  const [a, b] = [await as(EMAILS.conf), await as(EMAILS.admin)];
  const res0 = await reserved();
  const id = await newOrder(a, '0550 77 10 04');
  await Promise.allSettled([call('orders.setConf', a, { ids: [id], status: 'confirmed' }), call('orders.setConf', b, { ids: [id], status: 'confirmed' })]);
  const o = await order(id);
  assert.deepEqual([o.conf_status, o.follow_status], ['confirmed', 'to_prepare']);
  assert.equal(await reserved(), res0 + 2, 'reserved once');
  // one real confirmation in its history (a second « confirmed » on a confirmed order writes a confirmed → confirmed line,
  // as when an agent confirms it again later: today's behavior, kept)
  const real = await db.query(`SELECT 1 FROM order_events WHERE order_id = $1 AND kind = 'conf_status' AND to_value = 'confirmed' AND from_value IS DISTINCT FROM 'confirmed'`, [id]);
  assert.equal(real.length, 1, 'confirmed once');
});
