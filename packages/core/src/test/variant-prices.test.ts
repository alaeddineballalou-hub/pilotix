// A product sold in colours / sizes takes the prices of its variants (the owner, 3 Dec 2026: « pot toilette ferdi » got
// 2200 on every variant and still showed 2000 in Produits, on its landing page and in Dellal's answers).
import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { call, Ctx, Db } from '../index';
import { EMAILS, setup } from './harness';

let db: Db;
let admin: Ctx;
before(async () => {
  const s = await setup(5);
  db = s.db;
  admin = await s.as(EMAILS.admin);
});

const options = [{ name: 'Couleur', values: ['Rose', 'Bleu'] }];
// as « pot toilette ferdi » was: 2000, bought 1100, no maximum discount (« Sans limite »)
const base = { price: 2000, cost: 1100, maxDiscount: null, weightKg: 1, alertQty: 10, options };
const line = (title: string, o: { price?: number | null; cost?: number | null; maxDiscount?: number | null; active?: boolean; id?: number } = {}) => ({
  title,
  price: o.price === undefined ? 2000 : o.price,
  cost: o.cost === undefined ? 1100 : o.cost,
  maxDiscount: o.maxDiscount === undefined ? null : o.maxDiscount,
  active: o.active ?? true,
  ...(o.id ? { id: o.id } : {}),
});
const ids = (p: any) => new Map<string, number>(p.variants.filter((v: any) => v.title).map((v: any) => [v.title, v.id]));
const changes = async (pid: number) =>
  (await db.query(`SELECT field, from_value, to_value, why FROM product_changes WHERE product_id = $1 AND why = 'Prix des variantes' ORDER BY id`, [pid])).map((r: any) => [r.field, r.from_value == null ? null : Number(r.from_value), r.to_value == null ? null : Number(r.to_value)]);

test('every variant at the same new price: the product takes it (price, purchase price, max discount)', async () => {
  const p: any = await call('catalog.saveProduct', admin, { ...base, name: 'pot toilette ferdi', variants: [line('Rose'), line('Bleu')] });
  assert.equal(p.price, 2000);
  const v = ids(p);
  // the edit window, « Mettre le prix › à toutes les variantes »: 2200, bought 1000, 200 off at most; the hidden
  // « Prix » box still sends the product's old 2000 / 1100
  const saved: any = await call('catalog.saveProduct', admin, {
    ...base,
    id: p.id,
    name: 'pot toilette ferdi',
    variants: [line('Rose', { id: v.get('Rose'), price: 2200, cost: 1000, maxDiscount: 200 }), line('Bleu', { id: v.get('Bleu'), price: 2200, cost: 1000, maxDiscount: 200 })],
  });
  assert.deepEqual([saved.price, saved.cost, saved.maxDiscount], [2200, 1000, 200]);
  // the list (Produits) and the other screens read the product
  const listed: any = ((await call('catalog.products', admin, { q: 'pot toilette ferdi' })) as any[]).find((x) => x.id === p.id);
  assert.deepEqual([listed.price, listed.cost, listed.maxDiscount], [2200, 1000, 200]);
  // written in the product's history, by whom and why
  assert.deepEqual(await changes(p.id), [['price', 2000, 2200], ['cost', 1100, 1000], ['max_discount', null, 200]]);
  // saved again as it is: nothing more is written
  await call('catalog.saveProduct', admin, { ...base, id: p.id, name: 'pot toilette ferdi', price: 2200, cost: 1000, maxDiscount: 200, variants: saved.variants.filter((x: any) => x.title) });
  assert.equal((await changes(p.id)).length, 3);
});

test('a variant left empty sells at the product price: the product does not move', async () => {
  const p: any = await call('catalog.saveProduct', admin, { ...base, name: 'pot vide', variants: [line('Rose', { price: 2500 }), line('Bleu', { price: null })] });
  assert.equal(p.price, 2000);
  // the empty one still sells at 2000
  assert.equal(p.variants.find((x: any) => x.title === 'Bleu').price, null);
  assert.deepEqual(await changes(p.id), []);
});

test('variants at different prices leave the product as it is; a variant OFF does not count', async () => {
  const p: any = await call('catalog.saveProduct', admin, { ...base, name: 'pot deux prix', variants: [line('Rose', { price: 2500 }), line('Bleu', { price: 2700 })] });
  assert.equal(p.price, 2000);
  // Bleu switched off: Rose alone is on sale, at 2500
  const v = ids(p);
  const off: any = await call('catalog.saveProduct', admin, { ...base, id: p.id, name: 'pot deux prix', variants: [line('Rose', { id: v.get('Rose'), price: 2500 }), line('Bleu', { id: v.get('Bleu'), price: 2700, active: false })] });
  assert.equal(off.price, 2500);
});

test('a product without variants keeps the price typed in its form', async () => {
  const p: any = await call('catalog.saveProduct', admin, { name: 'pot simple', price: 1800, cost: 900, weightKg: 1, alertQty: 5 });
  assert.equal(p.price, 1800);
  const again: any = await call('catalog.saveProduct', admin, { id: p.id, name: 'pot simple', price: 1900, cost: 900, weightKg: 1, alertQty: 5 });
  assert.equal(again.price, 1900);
  assert.deepEqual(await changes(p.id), []);
});
