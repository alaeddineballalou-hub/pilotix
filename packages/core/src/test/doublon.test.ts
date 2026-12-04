// « Doublon » (the owner, 3 Dec 2026): the badge opens a window that compares the client's orders (choice 3). Shared by
// every team of the seller; the first one to confirm wins: the agent cannot confirm before choosing « C'est un doublon »
// (the other orders still being confirmed become « Doublon », by Pilotix, never in the other team's name) or « Garder
// les deux » (the client wants both). The other order already confirmed (same product): only cancel.
import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { call, Ctx, Db } from '../index';
import { precedingDuplicate } from '../modules/orderduplicates';
import { EMAILS, setup } from './harness';

let db: Db;
let admin: Ctx;
let product: number;
let where: { wilayaId: number; commune: string };
let n = 0;

before(async () => {
  let as: (email: string) => Promise<Ctx>;
  ({ db, as } = await setup(20));
  admin = await as(EMAILS.admin);
  product = Number((await db.query(`INSERT INTO products (name, sku, price) VALUES ('Poussette Duo', 'DUO-DBL', 19800) RETURNING id`))[0].id);
  const o = (await db.query(`SELECT wilaya_id, commune FROM orders WHERE conf_status = 'confirmed' AND commune IS NOT NULL ORDER BY id LIMIT 1`))[0];
  where = { wilayaId: Number(o.wilaya_id), commune: String(o.commune) };
});

const phone = () => `0661${String(++n).padStart(6, '0')}`;
const make = async (tel: string) => {
  const r: any = await call('orders.create', admin, { customerName: 'Client Doublon', phone: tel, ...where, items: [{ productId: product, variantId: null, qty: 1 }] });
  return Number(r.id ?? r.order?.id);
};
const conf = (id: number, dup?: 'doublon' | 'both') => call('orders.setConf', admin, { ids: [id], status: 'confirmed', ...(dup ? { dup } : {}) }) as Promise<any>;
/** « sans stock » is confirmed too (the product has no stock in this test) */
const status = async (id: number) => {
  const s = String((await db.query('SELECT conf_status FROM orders WHERE id = $1', [id]))[0].conf_status);
  return s === 'no_stock' ? 'confirmed' : s;
};
const flag = async (id: number) => !!((await call('orders.get', admin, { id })) as any).possibleDuplicate;

test('the agent cannot confirm before choosing, and the window shows the other order', async () => {
  const tel = phone();
  const a = await make(tel);
  const b = await make(tel);
  assert.equal(await flag(a), true);
  await assert.rejects(conf(a), /doublon possible/);
  assert.equal(await status(a), 'new');
  const w: any = await call('orders.twins', admin, { id: a });
  assert.equal(w.order.id, a);
  assert.deepEqual(w.twins.map((x: any) => x.id), [b]);
  assert.equal(w.twins[0].items[0].productId, product);
  // the other team is never named: only « mine » or not
  assert.equal('agentName' in w.twins[0], false);
});

test('« C’est un doublon »: the first to confirm wins, the other becomes « Doublon » by Pilotix', async () => {
  const tel = phone();
  const a = await make(tel);
  const b = await make(tel);
  const r = await conf(a, 'doublon');
  assert.ok(r.changed.includes(a) && r.changed.includes(b));
  assert.equal(await status(a), 'confirmed');
  assert.equal(await status(b), 'duplicate');
  const ev = (await db.query(`SELECT user_id, note, data FROM order_events WHERE order_id = $1 AND kind = 'conf_status' ORDER BY id DESC LIMIT 1`, [b]))[0];
  assert.equal(ev.user_id, null);
  assert.match(String(ev.note), /confirmée en premier par une autre équipe/);
  assert.equal(Number(ev.data.dupOf), a);
  assert.equal(await flag(a), false);
});

test('« Garder les deux »: both orders go on, no more badge, the other is confirmed without asking again', async () => {
  const tel = phone();
  const a = await make(tel);
  const b = await make(tel);
  await conf(a, 'both');
  assert.equal(await status(a), 'confirmed');
  assert.equal(await status(b), 'new');
  assert.equal(await flag(b), false);
  await conf(b);
  assert.equal(await status(b), 'confirmed');
});

test('the other order already confirmed (same product): cancel this one, or confirm it and keep both (4 Dec 2026)', async () => {
  const tel = phone();
  const a = await make(tel);
  await conf(a);
  const b = await make(tel);
  await assert.rejects(conf(b), /est une commande active du même produit/);
  await assert.rejects(conf(b, 'doublon'), /est une commande active du même produit/);
  await call('orders.setConf', admin, { ids: [b], status: 'duplicate' });
  assert.equal(await status(b), 'duplicate');
  assert.equal(await status(a), 'confirmed');
  // « Confirmer celle-ci »: confirmed, the other order is left as it is
  const c = await make(tel);
  const w: any = await call('orders.twins', admin, { id: c });
  assert.ok(w.twins[0].confirmedAt);
  assert.equal(w.twins[0].shippedAt, null);
  await conf(c, 'both');
  assert.equal(await status(c), 'confirmed');
  assert.equal(await status(a), 'confirmed');
  // the depot can prepare it too (kept both: not held back as the later twin)
  assert.equal(await precedingDuplicate(db, c), null);
});

test('several orders at once: an order with a twin is left out, the others go on', async () => {
  const tel = phone();
  const a = await make(tel);
  await make(tel);
  const c = await make(phone());
  const r = await call('orders.setConf', admin, { ids: [a, c], status: 'confirmed', dup: 'doublon' }) as any;
  assert.equal(await status(c), 'confirmed');
  assert.equal(await status(a), 'new');
  assert.match(r.blocked.find((x: any) => x.id === a).reason, /doublon possible/);
});
