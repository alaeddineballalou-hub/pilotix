// S-12a — twice in = one effect: the landing page's order door.
// A customer taps « اطلب الآن » twice, or a slow network sends the very same request again (same challenge, same proof):
// one order, nothing in « Commandes bloquées », and the customer's number is not marked as blocked for later.
import { sha256Hex, zeroBits } from '@pilotix/shared';
import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { call, Ctx, Db } from '../index';
import { LANDING_POW_BITS, makeChallenge } from '../modules/landing';
import { EMAILS, setup } from './harness';

let db: Db;
let admin: Ctx;
let variantId: number;
const SLUG = 'replay-test';
const UA = 'Mozilla/5.0 (Linux; Android 13; SM-A145F) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/129.0 Mobile Safari/537.36';

before(async () => {
  const s = await setup(200);
  db = s.db;
  admin = await s.as(EMAILS.admin);
  const p = (await db.query(`SELECT p.id, v.id AS vid FROM products p JOIN product_variants v ON v.product_id = p.id WHERE p.sku = 'PX-POU' AND v.title <> '' ORDER BY v.id LIMIT 1`))[0];
  variantId = Number(p.vid);
  await call('landing.save', await s.as(EMAILS.marketer), { productId: Number(p.id), slug: SLUG, title: 'عربة أطفال', color: '#db2777', price: 9950, description: '- خفيفة' });
});

const solve = (ch: string) => {
  for (let n = 0; ; n++) if (zeroBits(sha256Hex(`${ch}:${n}`)) >= LANDING_POW_BITS) return String(n);
};
let seq = 0;
/** what the page sends, as a person would: page served 25 s earlier, challenge solved, typed by hand */
async function human(phone: string) {
  const ch = await makeChallenge(db, SLUG, Date.now() - 25_000);
  seq++;
  return { slug: SLUG, name: `Samira Bouzid${'a'.repeat(seq % 3)}`, phone, wilaya: 16, commune: 'Hydra', variant: variantId, qty: 1, hp: '', ch, pw: solve(ch), t: 25_000, ki: 40, wd: false, fp: `fp${seq}x${Math.random().toString(36).slice(2, 10)}`, did: `d${seq}`, meta: { ip: `10.1.0.${seq}`, ua: UA } };
}

async function effects(phone: string) {
  const orders = await db.query(`SELECT id, internal_note FROM orders WHERE phone = $1 ORDER BY id`, [phone]);
  const blocked = (await db.query(`SELECT count(*)::int AS n FROM landing_blocked WHERE phone = $1`, [phone]))[0].n;
  return { orders: orders.length, blocked, notes: orders.map((o: any) => String(o.internal_note ?? '')) };
}

test('the very same request sent twice (a slow network sending again): one order, nothing blocked', async () => {
  const phone = '0661700001';
  const input = await human(phone);
  assert.deepEqual(await call('landing.submit', admin, input), { ok: true });
  assert.deepEqual(await call('landing.submit', admin, { ...input }), { ok: true });
  const e = await effects(phone);
  assert.equal(e.orders, 1, 'one order');
  assert.equal(e.blocked, 0, 'a resend of a real order is not a fake order in « Commandes bloquées »');
  assert.ok(!/renvoyé/.test(e.notes[0]), 'the agent is not told the customer sent it again: it was the network');
});

test('the same request sent twice at the same moment: one order, nothing blocked', async () => {
  const phone = '0661700002';
  const input = await human(phone);
  const r = await Promise.all([call('landing.submit', admin, input), call('landing.submit', admin, { ...input })]);
  assert.deepEqual(r, [{ ok: true }, { ok: true }]);
  const e = await effects(phone);
  assert.equal(e.orders, 1, 'one order');
  assert.equal(e.blocked, 0);
});

test('a double tap (two page sends, each with its own proof) at the same moment: one order', async () => {
  const phone = '0661700003';
  const [a, b] = [await human(phone), await human(phone)];
  await Promise.all([call('landing.submit', admin, a), call('landing.submit', admin, b)]);
  const e = await effects(phone);
  assert.equal(e.orders, 1, 'one order');
  assert.equal(e.blocked, 0);
});

test('after a resend, the same customer’s next real order still passes (the number is not marked blocked)', async () => {
  const phone = '0661700004';
  const input = await human(phone);
  await call('landing.submit', admin, input);
  await call('landing.submit', admin, { ...input });
  await db.query(`UPDATE orders SET conf_status = 'confirmed' WHERE phone = $1`, [phone]);
  await call('landing.submit', admin, await human(phone));
  const e = await effects(phone);
  assert.equal(e.orders, 2, 'the new order is taken');
  assert.equal(e.blocked, 0);
});
