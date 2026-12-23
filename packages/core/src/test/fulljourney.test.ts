// The full journey of an order (ledger P2-07, ROADMAP Phase 2 exit): Boutique → Confirmation → Dépôt → Livraison →
// Caisse → Statistiques, then the same with a cancel, a return, two agents at once, and an exchange (P2-07b). At each
// step what is SAVED is checked — the order, its history, the stock and its movements, the money — not only the answer.
// It pins today's behavior (22–23 Dec 2026); a deliberate rule change updates this file in the same change.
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

// ---------------------------------------------------------------- the exchange (ledger P2-07b)
/** one variant's pieces in all the depots: to sell, and broken (never sold again) */
const pieces = async (vid: number) => {
  const r = (await db.query('SELECT COALESCE(sum(qty), 0) AS q, COALESCE(sum(broken), 0) AS b FROM stock WHERE variant_id = $1', [vid]))[0] as any;
  return { sell: num(r.q), broken: num(r.b) };
};
const reservedOf = async (vid: number) => num((await db.query(`SELECT COALESCE(sum(n), 0) AS n FROM (${RESERVED}) r WHERE r.variant_id = $1`, [vid]))[0].n);
const ticket = async (id: number) => (await db.query('SELECT * FROM complaints WHERE id = $1', [id]))[0] as any;
/** the order's stock lines: reason, variant, pieces to sell, broken pieces — each in the order's own depot */
const stockLines = async (id: number) => {
  const wh = num((await order(id)).warehouse_id);
  return (await db.query('SELECT reason, variant_id, warehouse_id, delta, broken_delta FROM stock_movements WHERE order_id = $1 ORDER BY id', [id])).map((m: any) => {
    assert.equal(num(m.warehouse_id), wh, `${m.reason}: the order's own depot`);
    return [m.reason, num(m.variant_id), num(m.delta), num(m.broken_delta)];
  });
};
const lineOf = async (id: number) => num((await db.query('SELECT id FROM order_items WHERE order_id = $1', [id]))[0].id);
const scanBack = async (ex: number) => (await call('depot.scan', await as(EMAILS.depot), { orderId: ex, code: '', mode: 'exchange' })) as any;

/** two variants of one product, both in stock, the second one 700 DA dearer */
async function twoVariants() {
  const r = await db.query(`SELECT v.id, v.product_id FROM product_variants v JOIN products p ON p.id = v.product_id AND p.active AND NOT p.is_service
    WHERE v.active AND (SELECT count(*) FROM product_variants x WHERE x.product_id = v.product_id AND x.active) >= 2 ORDER BY v.product_id, v.id LIMIT 2`);
  assert.equal(r.length, 2);
  const [old, fresh] = r.map((x: any) => num(x.id));
  await db.query('UPDATE stock SET qty = qty + 50 WHERE variant_id = ANY($1)', [[old, fresh]]);
  await db.query('UPDATE product_variants SET price = p.price + CASE WHEN product_variants.id = $2 THEN 700 ELSE 0 END FROM products p WHERE p.id = product_variants.product_id AND product_variants.id = ANY($1)', [[old, fresh], fresh]);
  return { pid: num(r[0].product_id), old, fresh };
}

/** an order of 2 pieces, delivered through the usual steps */
async function deliveredOrder(phone: string, tracking: string, pid: number, vid: number) {
  const [conf, depot, suivi] = [await as(EMAILS.conf), await as(EMAILS.depot), await as(EMAILS.suivi)];
  const o: any = await call('orders.create', conf, { customerName: 'Parcours Echange', phone, wilayaId: 16, commune: 'Hydra', companyId: company, items: [{ productId: pid, variantId: vid, qty: 2 }] });
  const id = num(o.id);
  await call('orders.setConf', conf, { ids: [id], status: 'confirmed' });
  await call('orders.setFollow', depot, { ids: [id], status: 'prepared' });
  await call('orders.setFollow', depot, { ids: [id], status: 'shipped', tracking });
  await call('orders.setFollow', suivi, { ids: [id], status: 'delivered' });
  return id;
}

test('exchange, wrong colour: ticket → new piece out → ticket resolved → old piece back to sell, once → first order « Échangée »', async () => {
  const [depot, suivi, admin] = [await as(EMAILS.depot), await as(EMAILS.suivi), await as(EMAILS.admin)];
  const p = await twoVariants();
  const [old0, fresh0, resOld0, resFresh0] = [await pieces(p.old), await pieces(p.fresh), await reservedOf(p.old), await reservedOf(p.fresh)];

  // the customer has 2 pieces of the first colour, and his money is already in the caisse
  const first = await deliveredOrder('0550 77 10 05', 'PC-0005', p.pid, p.old);
  await call('cash.receive', admin, { ids: [first], into: 'main' });
  const paid = await order(first);
  assert.equal(paid.cashed, true);
  const gone = { sell: old0.sell - 2, broken: old0.broken };
  assert.deepEqual(await pieces(p.old), gone);
  const range = today();
  const stats0: any = await call('stats.overview', admin, range);

  // SAV: the ticket, then « échange » of ONE of the 2 pieces — its order goes straight to « À préparer », never called
  const t: any = await call('sav.create', suivi, { orderId: first, type: 'wrong', details: 'mauvaise couleur' });
  assert.equal((await ticket(t.id)).status, 'open');
  const input = { id: t.id, kind: 'variant', lines: [{ itemId: await lineOf(first), qty: 1, variantId: p.fresh }], deliveryFee: 300 };
  const ex = num(((await call('sav.exchange', suivi, input)) as any).order.id);
  let x = await order(ex);
  assert.deepEqual([x.conf_status, x.follow_status, x.is_exchange, num(x.original_order_id)], ['confirmed', 'to_prepare', true, first]);
  const what = [{ variantId: p.old, qty: 1 }];
  assert.deepEqual([num(x.sav_ticket_id), x.sav_ex_kind, x.sav_ex_back], [num(t.id), 'variant', what], 'the parcel keeps its ticket and what comes back');
  assert.deepEqual([num(x.subtotal), num(x.delivery_fee), num(x.total)], [700, 300, 1000], 'the customer pays the difference and the delivery, never the full price again');
  const tk = await ticket(t.id);
  assert.deepEqual([tk.status, num(tk.exchange_order_id), tk.exchange_kind, tk.exchange_back], ['progress', ex, 'variant', what]);
  assert.equal(await reservedOf(p.fresh), resFresh0 + 1, 'the new piece is reserved');
  assert.equal(await reservedOf(p.old), resOld0);
  assert.deepEqual(await pieces(p.fresh), fresh0, 'nothing left the depot yet');
  await assert.rejects(call('sav.exchange', suivi, input), /existe déjà/);

  // the old piece cannot come back before the parcel is delivered
  assert.equal((await scanBack(ex)).kind, 'bad');
  assert.deepEqual(await pieces(p.old), gone);

  // Dépôt: prepared, shipped — the new piece leaves, once
  await call('orders.setFollow', depot, { ids: [ex], status: 'prepared' });
  await call('orders.setFollow', depot, { ids: [ex], status: 'shipped', tracking: 'PC-0005-EX' });
  assert.deepEqual(await pieces(p.fresh), { sell: fresh0.sell - 1, broken: fresh0.broken });
  assert.equal(await reservedOf(p.fresh), resFresh0);
  assert.deepEqual(await stockLines(ex), [['shipped', p.fresh, -1, 0]]);
  assert.equal((await ticket(t.id)).status, 'progress', 'on the road: the ticket stays open');

  // delivered: the ticket is resolved by itself, before the old piece is back; the first order is still « Livrée »
  await call('orders.setFollow', suivi, { ids: [ex], status: 'delivered' });
  const done = await ticket(t.id);
  assert.equal(done.status, 'resolved');
  assert.ok(done.resolved_at);
  assert.equal((await order(first)).follow_status, 'delivered');
  assert.deepEqual(await pieces(p.old), gone, 'the old piece is not back yet');

  // the old piece back at the depot: only the exchanged one, back to sell, written on the first order
  const back = await scanBack(ex);
  assert.equal(back.kind, 'ok', back.why);
  const home = { sell: old0.sell - 1, broken: old0.broken };
  assert.deepEqual(await pieces(p.old), home, '1 of the 2 pieces is back');
  assert.deepEqual(await stockLines(first), [['shipped', p.old, -2, 0], ['exchange_in', p.old, 1, 0]]);
  assert.deepEqual(await stockLines(ex), [['shipped', p.fresh, -1, 0]], 'nothing more on the exchange parcel');
  const o = await order(first);
  assert.equal(o.follow_status, 'exchanged');
  assert.deepEqual([o.cashed, o.handover_id, o.total], [true, paid.handover_id, paid.total], 'its money is kept');
  x = await order(ex);
  assert.equal(x.follow_status, 'delivered');

  // scanned twice = one effect
  assert.equal((await scanBack(ex)).kind, 'bad');
  assert.deepEqual(await pieces(p.old), home);

  // Statistiques: the exchange is not one more sale, and the first order still counts as delivered
  const stats1: any = await call('stats.overview', admin, range);
  for (const k of ['received', 'confirmed', 'shipped', 'delivered', 'cashed']) {
    assert.equal(typeof stats0[k], 'number', k);
    assert.equal(stats1[k], stats0[k], k);
  }

  // their histories, in order
  assert.deepEqual(await statuses(first), ['c:confirmed', 'f:to_prepare', 'f:prepared', 'f:shipped', 'f:delivered', 'f:exchanged']);
  assert.deepEqual(await statuses(ex), ['c:confirmed', 'f:to_prepare', 'f:prepared', 'f:shipped', 'f:delivered']);
});

/** a ticket and the free exchange of one piece by the same one, shipped */
async function shippedExchange(first: number, type: 'wrong' | 'defect', tracking: string) {
  const [depot, suivi] = [await as(EMAILS.depot), await as(EMAILS.suivi)];
  const t: any = await call('sav.create', suivi, { orderId: first, type, details: 'échange' });
  const made: any = await call('sav.exchange', suivi, { id: t.id, kind: 'same', lines: [{ itemId: await lineOf(first), qty: 1 }] });
  const ex = num(made.order.id);
  assert.equal(num((await order(ex)).total), 0, 'free for the customer');
  await call('orders.setFollow', depot, { ids: [ex], status: 'prepared' });
  await call('orders.setFollow', depot, { ids: [ex], status: 'shipped', tracking });
  return { ex, tid: num(t.id) };
}

test('exchange, broken piece: the old one goes to the broken stock, never back to sell', async () => {
  const s0 = await pieces(prod.vid);
  const first = await deliveredOrder('0550 77 10 06', 'PC-0006', prod.pid, prod.vid);
  const { ex, tid } = await shippedExchange(first, 'defect', 'PC-0006-EX');
  await call('orders.setFollow', await as(EMAILS.suivi), { ids: [ex], status: 'delivered' });
  assert.deepEqual(await pieces(prod.vid), { sell: s0.sell - 3, broken: s0.broken }, '2 sold and 1 new piece sent');
  const back = await scanBack(ex);
  assert.equal(back.kind, 'ok', back.why);
  assert.deepEqual(await pieces(prod.vid), { sell: s0.sell - 3, broken: s0.broken + 1 });
  assert.deepEqual(await stockLines(first), [['shipped', prod.vid, -2, 0], ['exchange_in', prod.vid, 0, 1]]);
  assert.equal((await order(first)).follow_status, 'exchanged');
  assert.equal((await ticket(tid)).status, 'resolved');
});

test('exchange not delivered: the new piece comes back, the ticket is closed, the first order stays « Livrée »', async () => {
  const first = await deliveredOrder('0550 77 10 07', 'PC-0007', prod.pid, prod.vid);
  const s0 = await pieces(prod.vid);
  const { ex, tid } = await shippedExchange(first, 'wrong', 'PC-0007-EX');
  assert.deepEqual(await pieces(prod.vid), { sell: s0.sell - 1, broken: s0.broken });
  await call('orders.setFollow', await as(EMAILS.suivi), { ids: [ex], status: 'returning', note: 'client absent' });
  await call('orders.setFollow', await as(EMAILS.depot), { ids: [ex], status: 'returned' });
  assert.deepEqual(await pieces(prod.vid), s0, 'the new piece is back');
  assert.deepEqual(await stockLines(ex), [['shipped', prod.vid, -1, 0], ['returned', prod.vid, 1, 0]]);
  assert.equal((await ticket(tid)).status, 'closed');
  // the customer kept the old piece: a scan « échange » puts nothing in stock
  assert.equal((await scanBack(ex)).kind, 'bad');
  assert.deepEqual(await pieces(prod.vid), s0);
  assert.deepEqual(await stockLines(first), [['shipped', prod.vid, -2, 0]]);
  assert.equal((await order(first)).follow_status, 'delivered');
});
