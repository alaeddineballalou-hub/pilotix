// Security exam point « Prices checked on the server » (P1-03d2, the 27-point exam of P1-03): a landing page order sent
// with a forged price, unit price, total, delivery fee or discount is saved at the server's own price — the product's or
// colour's price and the delivery grid — never at what the browser sent. The page's form fields carry no price at all
// (SubmitInput has none: an unknown field is dropped), so a forged one has nothing to land in; this test pins that.
import { LANDING_MAX_QTY, sha256Hex, zeroBits } from '@pilotix/shared';
import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { call, Ctx, Db } from '../index';
import { LANDING_POW_BITS, makeChallenge, SubmitInput } from '../modules/landing';
import { customerFee } from '../modules/orders';
import { EMAILS, setup } from './harness';

let db: Db;
let admin: Ctx;
let marketer: Ctx;
let productId: number;
let vids: number[];
const SLUG = 'poussette-prix';
const COLOUR_PRICE = 12_345;
const UA = 'Mozilla/5.0 (Linux; Android 13; SM-A145F) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/129.0 Mobile Safari/537.36';

before(async () => {
  const s = await setup(200);
  db = s.db;
  admin = await s.as(EMAILS.admin);
  marketer = await s.as(EMAILS.marketer);
  const rows = await db.query(`SELECT p.id, v.id AS vid FROM products p JOIN product_variants v ON v.product_id = p.id WHERE p.sku = 'PX-POU' AND v.title <> '' ORDER BY v.id`);
  productId = Number(rows[0].id);
  vids = rows.map((r: any) => Number(r.vid));
  assert.ok(vids.length >= 2, 'the stroller has several colours');
  // the second colour has its own price, the first one takes the product's
  await db.query('UPDATE product_variants SET price = NULL WHERE id = $1', [vids[0]]);
  await db.query('UPDATE product_variants SET price = $2 WHERE id = $1', [vids[1], COLOUR_PRICE]);
  await call('landing.save', marketer, { productId, slug: SLUG, title: 'عربة أطفال', color: '#0f766e', price: 9950, description: '- خفيفة' });
});

const solve = (ch: string) => {
  for (let n = 0; ; n++) if (zeroBits(sha256Hex(`${ch}:${n}`)) >= LANDING_POW_BITS) return String(n);
};
let seq = 0;
/** what the page sends, as a person would (as in landing.test.ts) */
async function human(extra: Record<string, unknown>) {
  const t0 = Date.now() - 25_000;
  const ch = await makeChallenge(db, SLUG, t0);
  const phone = `0664${String(++seq).padStart(6, '0')}`;
  return {
    slug: SLUG, name: `Sara Prix${seq}`, phone, wilaya: 16, commune: 'Hydra', variant: vids[0], qty: 1, hp: '', ch, pw: solve(ch), t: 25_000, ki: 40, wd: false,
    fp: `fp${Math.random().toString(36).slice(2, 14)}`, did: `d${Math.random()}`, meta: { ip: `10.0.4.${seq}`, ua: UA }, ...extra,
  };
}

/** every price-like name a hand-made request could try, at the top and on each line */
const FORGED = {
  price: 1, unitPrice: 1, unit_price: 1, prix: 1, total: 1, subtotal: 1, sub_total: 1, amount: 1,
  deliveryFee: 0, delivery_fee: 0, fee: 0, shipping: 0, discount: 999_999, promoDiscount: 999_999, promo_discount: 999_999,
  isStopdesk: true, confirm: true,
};

const orderOf = async (phone: string) => {
  const [o] = await db.query(`SELECT id, subtotal, delivery_fee, discount, total, is_stopdesk, conf_status FROM orders WHERE phone = $1`, [phone]);
  assert.ok(o, `an order was saved for ${phone}`);
  const items = await db.query(`SELECT variant_id, qty, unit_price FROM order_items WHERE order_id = $1 ORDER BY id`, [o.id]);
  return {
    subtotal: Number(o.subtotal), fee: Number(o.delivery_fee), discount: Number(o.discount), total: Number(o.total), stopdesk: !!o.is_stopdesk, conf: String(o.conf_status),
    items: items.map((r: any) => ({ variant: Number(r.variant_id), qty: Number(r.qty), unit: Number(r.unit_price) })),
  };
};

/** the server's price of one piece: the colour's own price, else the product's, else the page's */
async function serverUnit(variantId: number) {
  const [p] = await db.query('SELECT price FROM products WHERE id = $1', [productId]);
  const [v] = await db.query('SELECT price FROM product_variants WHERE id = $1', [variantId]);
  const vp = v?.price == null ? 0 : Number(v.price);
  const pp = Number(p.price);
  return vp > 0 ? vp : pp > 0 ? pp : 9950;
}

test('the page form has no price field: a price sent by the browser is dropped before the order is made', () => {
  const fields = Object.keys(SubmitInput.shape);
  for (const f of fields) assert.doesNotMatch(f, /price|prix|total|amount|fee|shipping|discount|stopdesk|confirm/i, `SubmitInput.${f} must not carry a price`);
  // the exact list of what a page may send: a new field (whatever its name) must be looked at here first — never a price
  assert.deepEqual(fields.sort(), [
    'ch', 'commune', 'did', 'fbc', 'fbp', 'fp', 'hp', 'items', 'ki', 'meta', 'mt', 'name', 'phone', 'promo', 'ps', 'pw', 'qty', 'sc', 'slug', 't', 'tk', 'tt', 'ttp',
    'tz', 'url', 'utm', 'variant', 'vid', 'wd', 'wilaya', 'wo',
  ].sort(), 'the landing form’s fields changed: check the new one carries no price, then update this list');
  const parsed = SubmitInput.parse({ slug: SLUG, ...FORGED, items: [{ variant: 1, qty: 1, unitPrice: 1, price: 1 }] }) as Record<string, unknown>;
  for (const k of Object.keys(FORGED)) assert.ok(!(k in parsed), `${k} is dropped`);
  assert.deepEqual(parsed.items, [{ variant: 1, qty: 1 }], 'a line keeps only its colour and its quantity');
});

test('a forged price, total, fee and discount: the order is saved at the product price and the delivery grid', async () => {
  const honest = await human({ qty: 2 });
  const forged = await human({ qty: 2, ...FORGED });
  assert.deepEqual(await call('landing.submit', admin, honest), { ok: true });
  assert.deepEqual(await call('landing.submit', admin, forged), { ok: true });
  const h = await orderOf(honest.phone);
  const f = await orderOf(forged.phone);

  const unit = await serverUnit(vids[0]);
  const grid = await customerFee(db, 16, false, [{ productId, variantId: vids[0], qty: 2 }]);
  assert.ok(grid.fee !== null && grid.fee > 0, 'wilaya 16 has a home-delivery fee in the grid');
  assert.deepEqual(f.items, [{ variant: vids[0], qty: 2, unit }], 'the unit price is the server’s');
  assert.equal(f.subtotal, unit * 2);
  assert.equal(f.fee, grid.fee, 'the delivery fee is the grid’s');
  assert.equal(f.discount, 0, 'no discount from the browser');
  assert.equal(f.total, f.subtotal + f.fee - f.discount);
  assert.equal(f.stopdesk, false, 'home delivery, as the page sends it');
  assert.notEqual(f.conf, 'confirmed', 'the browser cannot confirm its own order');
  assert.deepEqual(f, h, 'exactly the honest order’s price');
});

test('a forged price on each line: every colour keeps its own server price', async () => {
  const items = [
    { variant: vids[0], qty: 1, unitPrice: 1, price: 1, unit_price: 1, total: 1 },
    { variant: vids[1], qty: 2, unitPrice: 1, price: 1, unit_price: 1, total: 1 },
  ];
  assert.ok(3 <= LANDING_MAX_QTY);
  const forged = await human({ qty: 3, items, ...FORGED });
  assert.deepEqual(await call('landing.submit', admin, forged), { ok: true });
  const f = await orderOf(forged.phone);
  const u0 = await serverUnit(vids[0]);
  assert.equal(await serverUnit(vids[1]), COLOUR_PRICE);
  assert.deepEqual(f.items, [{ variant: vids[0], qty: 1, unit: u0 }, { variant: vids[1], qty: 2, unit: COLOUR_PRICE }]);
  const grid = await customerFee(db, 16, false, [{ productId, variantId: vids[0], qty: 1 }, { productId, variantId: vids[1], qty: 2 }]);
  assert.equal(f.subtotal, u0 + 2 * COLOUR_PRICE);
  assert.equal(f.fee, grid.fee);
  assert.equal(f.discount, 0);
  assert.equal(f.total, f.subtotal + f.fee);
});

test('a forged price on an abandoned form: the lead keeps the server’s price too', async () => {
  const b = await human({ variant: vids[1], qty: 1, ...FORGED });
  await call('landing.capture', admin, b as any);
  const [lead] = await db.query('SELECT unit_price, qty FROM landing_leads WHERE phone = $1', [b.phone]);
  assert.ok(lead, 'the abandoned form was kept');
  assert.equal(Number(lead.unit_price), COLOUR_PRICE);
  assert.equal(Number(lead.qty), 1);
});
