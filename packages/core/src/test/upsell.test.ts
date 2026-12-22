// Upsell counted by Pilotix itself: against what the customer first ordered, kept on each order.
import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { upsellOf } from '@pilotix/shared';
import { call, Ctx, Db } from '../index';
import { UPSELL_NO_SWAP } from '../migrations/172_upsell_no_swap';
import { payOrderShape } from '../modules/pay';
import { EMAILS, setup } from './harness';

let db: Db;
let as: (email: string) => Promise<Ctx>;

before(async () => {
  const s = await setup(120);
  db = s.db;
  as = s.as;
});

const L = (productId: number, variantId: number, qty: number, unitPrice: number) => ({ productId, variantId, qty, unitPrice });

test('the rule: more pieces, a pack or an added product count; a product, colour or size changed (even dearer) or the customer’s own pack do not', () => {
  const orig = [L(1, 10, 1, 3000)];
  // one more piece
  assert.deepEqual(upsellOf(orig, 0, [L(1, 10, 2, 3000)], 0), { value: 3000, flags: [true] });
  // a pack of 2 at its own price
  assert.deepEqual(upsellOf(orig, 0, [L(1, 10, 2, 2750)], 0), { value: 2500, flags: [true] });
  // another product added: only that line carries it
  assert.deepEqual(upsellOf(orig, 0, [L(1, 10, 1, 3000), L(2, 20, 1, 1800)], 0), { value: 1800, flags: [false, true] });
  // a dearer variant of the same product: a change, not an upsell (the owner, 10 and 22 Dec 2026)
  assert.deepEqual(upsellOf(orig, 0, [L(1, 11, 1, 3600)], 0), { value: 0, flags: [false] });
  // the same piece typed at a higher price (even 1 DA): nothing sold in addition, no upsell
  assert.deepEqual(upsellOf(orig, 0, [L(1, 10, 1, 3001)], 0), { value: 0, flags: [false] });
  assert.deepEqual(upsellOf(orig, 0, [L(1, 10, 1, 3601), L(2, 20, 1, 1800)], 0), { value: 1800, flags: [false, true] });
  // another colour at the same price, a cheaper product: no upsell
  assert.deepEqual(upsellOf(orig, 0, [L(1, 11, 1, 3000)], 0), { value: 0, flags: [false] });
  assert.deepEqual(upsellOf(orig, 0, [L(3, 30, 1, 2500)], 0), { value: 0, flags: [false] });
  // a colour swap plus an added product: only the added product
  assert.deepEqual(upsellOf(orig, 0, [L(1, 11, 1, 3000), L(2, 20, 1, 1800)], 0), { value: 1800, flags: [false, true] });
  // the customer chose the pack of 2 themselves: nothing changed, no upsell
  assert.equal(upsellOf([L(1, 10, 2, 2750)], 0, [L(1, 10, 2, 2750)], 0).value, 0);
  // a remise given since comes off; taking back a remise the customer had is not an upsell
  assert.equal(upsellOf(orig, 0, [L(1, 10, 2, 3000)], 500).value, 2500);
  assert.equal(upsellOf(orig, 500, [L(1, 10, 1, 3000)], 0).value, 0);
  assert.equal(upsellOf(orig, 0, [L(1, 10, 2, 3000)], 3500).value, 0);
});

test('orders count their upsell by themselves when products change, and only then', async () => {
  const conf = await as(EMAILS.conf);
  const d: any = await call('orders.formData', conf, {});
  const ps = d.products.filter((p: any) => p.active && !p.isService && p.variants.length);
  const p = ps.find((x: any) => x.variants.length >= 2) ?? ps[0];
  const q = ps.find((x: any) => x.id !== p.id);
  const pv = p.variants[0];
  const price = (pr: any, v: any) => v.price ?? pr.price;
  const o: any = await call('orders.create', conf, { customerName: 'Upsell Test', phone: '0555000444', wilayaId: 16, commune: 'Kouba', items: [{ productId: p.id, variantId: pv.id, qty: 1 }] });
  assert.equal(o.hasUpsell, false);
  assert.equal(o.upsellValue, 0);
  assert.deepEqual(o.origItems, [{ productId: p.id, variantId: pv.id, qty: 1, unitPrice: price(p, pv) }]);

  // the agent sells a second piece
  const two: any = await call('orders.update', conf, { id: o.id, items: [{ productId: p.id, variantId: pv.id, qty: 2 }] });
  assert.equal(two.hasUpsell, true);
  assert.equal(two.upsellValue, price(p, pv));
  assert.equal(two.items[0].isUpsell, true);
  // a remise given on top comes off the upsell
  const disc: any = await call('orders.update', conf, { id: o.id, discount: 200 });
  assert.equal(disc.upsellValue, price(p, pv) - 200);
  // back to what was ordered: no upsell any more
  const one: any = await call('orders.update', conf, { id: o.id, discount: 0, items: [{ productId: p.id, variantId: pv.id, qty: 1 }] });
  assert.equal(one.hasUpsell, false);
  assert.equal(one.upsellValue, 0);
  // another product added: only its line carries the upsell (a box ticked by the screen is not trusted)
  const add: any = await call('orders.update', conf, {
    id: o.id,
    items: [{ productId: p.id, variantId: pv.id, qty: 1, isUpsell: true }, { productId: q.id, variantId: q.variants[0].id, qty: 1, isUpsell: false }],
  });
  assert.equal(add.upsellValue, price(q, q.variants[0]));
  assert.deepEqual(add.items.map((i: any) => i.isUpsell), [false, true]);
  // what the customer first ordered never moves
  assert.deepEqual(add.origItems, o.origItems);

  // confirmed: the Confirmées figures count it, for its agent
  // the last 7 days, not « today », before and after: a confirmation made at 23:59 is still counted when the next line
  // runs at 00:00 (P3-02), and the difference is this order alone
  const mgr = await as(EMAILS.manager);
  const cf0: any = await call('confirmation.confirmed', mgr, { per: '7' });
  await call('orders.setConf', conf, { ids: [o.id], status: 'confirmed' });
  const cf: any = await call('confirmation.confirmed', mgr, { per: '7' });
  assert.equal(cf.upsellOrders - cf0.upsellOrders, 1, 'this order counts once');
  assert.equal(cf.upsellValue - cf0.upsellValue, price(q, q.variants[0]), 'with its upsell value');
  assert.equal(cf.byAgent.reduce((s: number, a: any) => s + a.up, 0), cf.upsellOrders);
  assert.equal(cf.byAgent.reduce((s: number, a: any) => s + a.upValue, 0), cf.upsellValue);
});

test('always counted by Pilotix: a mark sent by a screen is not taken, a copy starts afresh, an exchange parcel never has one', async () => {
  const conf = await as(EMAILS.conf);
  const d: any = await call('orders.formData', conf, {});
  const ps = d.products.filter((p: any) => p.active && !p.isService && p.variants.length);
  const [p, q] = ps;
  // an order typed during a call: what is typed is what the customer ordered, even with a line marked upsell
  const o: any = await call('orders.create', conf, {
    customerName: 'Appel Test', phone: '0555000555', wilayaId: 16, commune: 'Kouba', channel: 'appel',
    items: [{ productId: p.id, variantId: p.variants[0].id, qty: 1 }, { productId: q.id, variantId: q.variants[0].id, qty: 1, isUpsell: true }],
  });
  assert.equal(o.hasUpsell, false);
  assert.equal(o.upsellValue, 0);
  assert.deepEqual(o.items.map((i: any) => i.isUpsell), [false, false]);
  assert.equal(o.origItems.length, 2);
  // a copy of an order with an upsell starts afresh
  const sold: any = await call('orders.update', conf, { id: o.id, items: [{ productId: p.id, variantId: p.variants[0].id, qty: 2 }, { productId: q.id, variantId: q.variants[0].id, qty: 1 }] });
  assert.equal(sold.hasUpsell, true);
  const dup: any = await call('orders.duplicate', conf, { ids: [o.id] });
  const copy: any = await call('orders.get', conf, { id: dup.ids[0] });
  assert.equal(copy.hasUpsell, false);
  assert.equal(copy.origItems.length, 2);

  const ex: any = await call('orders.create', await as(EMAILS.admin), {
    customerName: 'Appel Test', phone: '0555000555', wilayaId: 16, isExchange: true, originalOrderId: o.id,
    items: [{ productId: p.id, variantId: p.variants[0].id, qty: 2, unitPrice: 0 }, { productId: q.id, variantId: q.variants[0].id, qty: 1, unitPrice: 0, isUpsell: true }],
  });
  assert.equal(ex.hasUpsell, false);
  assert.equal(ex.upsellValue, 0);

  // the demo orders (written straight into the database) got their copy, and the flag agrees with the value
  const bad = await db.query(`SELECT count(*)::int AS n FROM orders WHERE orig_items IS NULL OR has_upsell <> (upsell_value > 0)`);
  assert.equal(bad[0].n, 0);
});

// The owner, 22 Dec 2026, of the swaps the stats counted as upsells: « remove this it does not count as upsell we count
// confirmation more for that product only ». The orders he looked at (Baby joy, 1–15 Dec 2026), without their customers.
const CASES: { name: string; orig: ReturnType<typeof L>[]; now: ReturnType<typeof L>[]; disc: number; value: number; before?: number; flags: boolean[]; price: number }[] = [
  { name: 'a bike changed for a dearer one', orig: [L(8, 80, 1, 9950)], now: [L(4, 40, 1, 17950)], disc: 1000, value: 0, flags: [false], price: 17950 },
  { name: 'two bikes changed for two dearer ones', orig: [L(8, 80, 2, 9950)], now: [L(4, 41, 1, 14950), L(4, 42, 1, 14950)], disc: 1300, value: 0, flags: [false, false], price: 14950 },
  { name: 'a dearer model of the same pot', orig: [L(21, 210, 1, 1500)], now: [L(21, 211, 1, 1800)], disc: 80, value: 0, flags: [false], price: 1800 },
  { name: 'a second, dearer size added', orig: [L(4, 43, 1, 11500)], now: [L(4, 43, 1, 11500), L(4, 44, 1, 17950)], disc: 2000, value: 15950, before: 14725, flags: [false, true], price: 11500 },
  { name: 'a second piece', orig: [L(8, 80, 1, 9950)], now: [L(8, 80, 2, 9950)], disc: 600, value: 9350, flags: [true], price: 9950 },
  { name: 'three more in another colour', orig: [L(21, 212, 3, 1800)], now: [L(21, 212, 3, 1800), L(21, 213, 3, 1800)], disc: 0, value: 5400, flags: [false, true], price: 1800 },
  { name: 'another product added', orig: [L(137, 1, 1, 2300)], now: [L(137, 1, 1, 2300), L(17, 2, 1, 19950)], disc: 1100, value: 18850, flags: [false, true], price: 2300 },
  { name: 'a bike changed for a dearer one, and a hat added', orig: [L(8, 80, 1, 9950)], now: [L(4, 40, 1, 17950), L(5, 50, 1, 1600)], disc: 0, value: 1600, flags: [false, true], price: 17950 },
];
const items = (x: ReturnType<typeof L>[]) => x.map((l) => ({ p: l.productId, v: l.variantId, q: l.qty, u: l.unitPrice, n: 'x' }));

test('a product, a model or a size changed is never an upsell, and the mark and the pay say the same', () => {
  for (const c of CASES) {
    const up = upsellOf(c.orig, 0, c.now, c.disc);
    assert.deepEqual(up, { value: c.value, flags: c.flags }, c.name);
    const pay = payOrderShape(items(c.now), c.orig, new Set());
    assert.equal(pay.extra > 0, up.value > 0, `${c.name}: the pay agrees`);
    assert.equal(payOrderShape(items(c.now), c.orig, new Set(), true).extra, 0, `${c.name}: never paid with a remise`);
    assert.equal(pay.price, c.price, `${c.name}: the confirmation is paid at this price`);
  }
  // « Montage » alone is not an upsell
  assert.deepEqual(upsellOf([L(8, 80, 1, 9950)], 0, [L(8, 80, 1, 9950), L(99, 990, 1, 1000)], 0, new Set([99])), { value: 0, flags: [false, false] });
});

test('step 172: the orders already made lose the upsell of a change, and keep the real ones', async () => {
  // two products of the demo catalogue with two variants each stand for the products of a case
  const pv = await db.query(`SELECT v.product_id AS p, (array_agg(v.id ORDER BY v.id))[1:2] AS v FROM product_variants v JOIN products p ON p.id = v.product_id
     WHERE NOT p.is_service GROUP BY v.product_id HAVING count(*) >= 2 ORDER BY v.product_id LIMIT 3`);
  assert.equal(pv.length, 3);
  const ids = (await db.query(`SELECT id FROM orders WHERE NOT is_exchange AND conf_status = 'confirmed' ORDER BY id LIMIT ${CASES.length}`)).map((r: any) => Number(r.id));
  assert.equal(ids.length, CASES.length);
  for (const [k, c] of CASES.entries()) {
    const all = [...c.orig, ...c.now];
    const ps = [...new Set(all.map((l) => l.productId))];
    const real = (l: (typeof all)[number]) => {
      const at = pv[ps.indexOf(l.productId)];
      const vs = [...new Set(all.filter((x) => x.productId === l.productId).map((x) => x.variantId))];
      return { ...l, productId: Number(at.p), variantId: Number(at.v[vs.indexOf(l.variantId)]) };
    };
    const sum = (x: typeof all) => x.reduce((s, l) => s + l.qty * l.unitPrice, 0);
    await db.query('DELETE FROM order_items WHERE order_id = $1', [ids[k]]);
    for (const l of c.now.map(real))
      await db.query(`INSERT INTO order_items (order_id, product_id, variant_id, name, variant_title, qty, unit_price, purchase_price, is_upsell) VALUES ($1,$2,$3,'x','',$4,$5,0,true)`, [ids[k], l.productId, l.variantId, l.qty, l.unitPrice]);
    // as they were counted until now: everything he pays above his first order
    await db.query('UPDATE orders SET orig_items = $2::jsonb, orig_discount = 0, discount = $3, has_upsell = true, upsell_value = $4 WHERE id = $1', [ids[k], JSON.stringify(c.orig.map(real)), c.disc, sum(c.now) - sum(c.orig) - c.disc]);
  }
  for (const once of [1, 2]) {
    await db.query(UPSELL_NO_SWAP);
    for (const [k, c] of CASES.entries()) {
      const o = (await db.query('SELECT has_upsell, upsell_value FROM orders WHERE id = $1', [ids[k]]))[0];
      const f = (await db.query('SELECT is_upsell FROM order_items WHERE order_id = $1 ORDER BY id', [ids[k]])).map((r: any) => r.is_upsell);
      // (`before`: that step priced a size added at the product's average; an order counted since: at its own price)
      assert.deepEqual([o.has_upsell, Number(o.upsell_value), f], [c.value > 0, c.before ?? c.value, c.flags], `${c.name} (run ${once})`);
    }
  }
});
