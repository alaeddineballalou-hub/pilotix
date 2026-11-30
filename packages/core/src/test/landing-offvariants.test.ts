// Landing pages: a variant turned OFF in Produits stays on the page, in its place, sold out (« نفذت الكمية », the
// owner's choice of 30 Nov 2026; until then it left the page). Nobody can order it, and with every variant OFF the page
// says the product is sold out instead of taking orders.
import { sha256Hex, zeroBits } from '@pilotix/shared';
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
const SLUG = 'poussette-off';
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

const html = async (slug = SLUG) => ((await call('landing.html', admin, { slug, mode: 'live', post: '/o', geo: '/g/', imgBase: null })) as any).html as string;
const setActive = (ids: number[], on: boolean) => db.query('UPDATE product_variants SET active = $2 WHERE id = ANY($1)', [ids, on]);
const solve = (ch: string) => {
  for (let n = 0; ; n++) if (zeroBits(sha256Hex(`${ch}:${n}`)) >= LANDING_POW_BITS) return String(n);
};
let seq = 0;
/** what the page sends, as a person would (as in landing.test.ts) */
async function human(variant: number) {
  const t0 = Date.now() - 25_000;
  const ch = await makeChallenge(db, SLUG, t0);
  const phone = `0662${String(++seq).padStart(6, '0')}`;
  return { slug: SLUG, name: `Sara Off${seq}`, phone, wilaya: 16, commune: 'Hydra', variant, qty: 1, hp: '', ch, pw: solve(ch), t: 25_000, ki: 40, wd: false, fp: `fp${Math.random().toString(36).slice(2, 14)}`, did: `d${Math.random()}`, meta: { ip: `10.0.1.${seq}`, ua: UA } };
}
const ordersOf = async (phone: string) => (await db.query('SELECT count(*)::int AS n FROM orders WHERE phone = $1', [phone]))[0].n as number;
const blockedOf = async (phone: string) => (await db.query('SELECT reasons FROM landing_blocked WHERE phone = $1', [phone]))[0];

test('a variant turned OFF stays on the page, in its place, sold out', async () => {
  const off = vids[1];
  await setActive([off], false);
  const page = await html();
  const opt = (id: number) => page.indexOf(`<option value="${id}"`);
  assert.ok(opt(off) > 0, 'still listed');
  assert.match(page, new RegExp(`<option value="${off}" disabled>[^<]+ — نفذت الكمية</option>`));
  for (const id of vids.filter((x) => x !== off)) assert.ok(page.includes(`<option value="${id}">`), 'the others can be picked');
  // the product's order: the OFF one between its neighbours, not moved to the end
  assert.ok(opt(vids[0]) < opt(off));
  if (vids[2]) assert.ok(opt(off) < opt(vids[2]));
  // still a page that takes orders
  assert.ok(page.includes('<form id="f"'));
  // the editor's preview gets them too
  const c: any = await call('landing.context', admin, { productId });
  assert.deepEqual(c.offVariants.map((x: any) => x.id), [off]);
  assert.equal(c.allOff, false);
  assert.ok(!c.variants.some((x: any) => x.id === off), 'never among the variants that sell');
  await setActive([off], true);
});

test('nobody can order a variant turned OFF: blocked, while an ON one still makes an order', async () => {
  const off = vids[1];
  await setActive([off], false);
  const bad = await human(off);
  assert.deepEqual(await call('landing.submit', admin, bad), { ok: true });
  assert.equal(await ordersOf(bad.phone), 0);
  assert.ok(JSON.stringify((await blockedOf(bad.phone))?.reasons ?? []).includes('form_invalid'));
  const good = await human(vids[0]);
  assert.deepEqual(await call('landing.submit', admin, good), { ok: true });
  assert.equal(await ordersOf(good.phone), 1);
  await setActive([off], true);
});

test('every variant OFF: the page says sold out and takes no order', async () => {
  await setActive(vids, false);
  const page = await html();
  assert.ok(page.includes('نفذت الكمية مؤقتاً'));
  assert.ok(!page.includes('<form id="f"'));
  const c: any = await call('landing.context', admin, { productId });
  assert.equal(c.allOff, true);
  const late = await human(vids[0]);
  assert.deepEqual(await call('landing.submit', admin, late), { ok: true });
  assert.equal(await ordersOf(late.phone), 0);
  assert.ok(JSON.stringify((await blockedOf(late.phone))?.reasons ?? []).includes('form_invalid'));
  // a group page that holds it shows it sold out
  const mine = Number((await db.query('SELECT id FROM landing_pages WHERE slug = $1', [SLUG]))[0].id);
  const other = Number((await db.query('SELECT id FROM landing_pages WHERE active AND slug <> $1 ORDER BY id LIMIT 1', [SLUG]))[0].id);
  await call('landing.groupSave', marketer, { slug: 'groupe-off', title: 'كل المنتجات', subtitle: 'اختر المنتج', theme: 'grid', items: [{ pageId: mine }, { pageId: other }] });
  assert.match(await html('groupe-off'), new RegExp(`class="it out[^"]*"[^>]*href="${SLUG}\\?g=groupe-off"`));
  // ON again: the page sells again
  await setActive(vids, true);
  assert.ok((await html()).includes('<form id="f"'));
});
