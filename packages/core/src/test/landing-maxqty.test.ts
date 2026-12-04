// Landing pages: at most 3 pieces in one order (the owner, 4 Dec 2026: « in landing page maximum order limit for one
// client in one order is 3 »). The page's « + » stops at 3 and a line says why; the server keeps the first 3 when more
// comes (a page opened before the rule, or a hand-made request); an abandoned form (lead) too. The team can still add
// more on the phone (upsell): the rule is only for what the customer orders by himself on the page.
import { LANDING_MAX_QTY, sha256Hex, zeroBits } from '@pilotix/shared';
import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { call, Ctx, Db } from '../index';
import { LANDING_POW_BITS, makeChallenge } from '../modules/landing';
import { EMAILS, setup } from './harness';

let db: Db;
let admin: Ctx;
let marketer: Ctx;
let productId: number;
let vids: number[];
const SLUG = 'poussette-max3';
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
  await call('landing.save', marketer, { productId, slug: SLUG, title: 'عربة أطفال', color: '#db2777', price: 9950, description: '- خفيفة' });
});

const html = async () => ((await call('landing.html', admin, { slug: SLUG, mode: 'live', post: '/o', geo: '/g/', imgBase: null })) as any).html as string;
const solve = (ch: string) => {
  for (let n = 0; ; n++) if (zeroBits(sha256Hex(`${ch}:${n}`)) >= LANDING_POW_BITS) return String(n);
};
let seq = 0;
/** what the page sends, as a person would (as in landing.test.ts) */
async function human(extra: Record<string, unknown>) {
  const t0 = Date.now() - 25_000;
  const ch = await makeChallenge(db, SLUG, t0);
  const phone = `0663${String(++seq).padStart(6, '0')}`;
  return {
    slug: SLUG, name: `Sara Max${seq}`, phone, wilaya: 16, commune: 'Hydra', variant: vids[0], qty: 1, hp: '', ch, pw: solve(ch), t: 25_000, ki: 40, wd: false,
    fp: `fp${Math.random().toString(36).slice(2, 14)}`, did: `d${Math.random()}`, meta: { ip: `10.0.3.${seq}`, ua: UA }, ...extra,
  };
}
const linesOf = async (phone: string) =>
  (await db.query(`SELECT i.variant_id, i.qty FROM orders o JOIN order_items i ON i.order_id = o.id WHERE o.phone = $1 ORDER BY i.id`, [phone])).map((r: any) => [Number(r.variant_id), Number(r.qty)]);

test('the rule is 3 pieces', () => assert.equal(LANDING_MAX_QTY, 3));

test('the page: the quantity never goes above 3, the « + » stops there and a line says why', async () => {
  const page = await html();
  assert.ok(page.includes('<input id="qt" name="qt" inputmode="numeric" value="1" maxlength="1">'));
  assert.ok(page.includes('<p class="nt" id="qx" hidden>الحد الأقصى 3 قطع لكل طلب</p>'));
  assert.ok(page.includes('function qv(){return Math.max(1,Math.min(3,parseInt(ar2(qt.value))||1))}'));
  assert.ok(page.includes("qt.value=Math.min(3,qv()+1)"), 'the « + » adds up to 3');
  assert.ok(page.includes("$('qp').disabled=q>=3;$('qx').hidden=q<3;"), 'at 3 the « + » is off and the line shows');
  assert.ok(page.includes('qt.oninput=function(){if(ar2(qt.value)>3)qt.value=3;sum()}'), 'typed above 3: 3');
  assert.ok(page.includes('.q button:disabled{opacity:.35}'));
  assert.ok(!page.includes('Math.min(99,'), 'no 99 left');
});

test('3 pieces make an order of 3', async () => {
  const b = await human({ qty: 3, items: [{ variant: vids[0], qty: 1 }, { variant: vids[1], qty: 1 }, { variant: vids[0], qty: 1 }] });
  assert.deepEqual(await call('landing.submit', admin, b), { ok: true });
  assert.deepEqual(await linesOf(b.phone), [[vids[0], 2], [vids[1], 1]]);
});

test('more than 3 (a page opened before the rule): the order keeps the first 3', async () => {
  const one = await human({ qty: 7 });
  assert.deepEqual(await call('landing.submit', admin, one), { ok: true });
  assert.deepEqual(await linesOf(one.phone), [[vids[0], 3]]);
  const many = await human({ qty: 5, items: [{ variant: vids[0], qty: 2 }, { variant: vids[1], qty: 2 }, { variant: vids[0], qty: 1 }] });
  assert.deepEqual(await call('landing.submit', admin, many), { ok: true });
  assert.deepEqual(await linesOf(many.phone), [[vids[0], 2], [vids[1], 1]], 'colour 1 ×2 (its 3rd piece is past the limit), colour 2 ×1');
});

test('an abandoned form keeps 3 at most too', async () => {
  const b = await human({ qty: 9 });
  await call('landing.capture', admin, b);
  const r = (await db.query(`SELECT qty FROM landing_leads WHERE phone = $1`, [b.phone]))[0];
  assert.equal(Number(r?.qty), 3);
});

test('the team can still sell more on the phone: only the page is limited', async () => {
  const o: any = await call('orders.create', admin, { customerName: 'Client Téléphone', phone: '0663999001', wilayaId: 16, commune: 'Hydra', items: [{ productId, variantId: vids[0], qty: 5 }] });
  assert.ok(o);
  assert.deepEqual(await linesOf('0663999001'), [[vids[0], 5]]);
});
