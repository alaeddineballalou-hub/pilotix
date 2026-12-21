// S-12e — twice in = one effect for stock moves. A depot form (« Entrée », « Perte », « Transférer », a transfer of many
// products, « Fabriquer », a purchase) sent again because its first answer was lost moved the stock twice: each send
// was a new move. The form now sends a one-use key (`once`, core › onceIn): the same key again gives back the first
// answer and moves nothing, also when both copies arrive at the same moment. An inventory (counted quantities) and a
// return received at the depot were already once; they are pinned here too.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { before, test } from 'node:test';
import { call, Ctx, Db } from '../index';
import { EMAILS, setup } from './harness';

let db: Db;
let as: (email: string) => Promise<Ctx>;
before(async () => {
  ({ db, as } = await setup(60));
});

const qty = async (vid: number, wid: number) => Number((await db.query('SELECT qty FROM stock WHERE variant_id = $1 AND warehouse_id = $2', [vid, wid]))[0]?.qty ?? 0);
const moves = async (vid: number) => Number((await db.query('SELECT count(*)::int AS n FROM stock_movements WHERE variant_id = $1', [vid]))[0].n);
const depots = async () => (await db.query('SELECT id FROM warehouses WHERE active ORDER BY is_default DESC, id')).map((r: any) => Number(r.id));
/** a stocked variant of its own product, not used by another test of this file */
const used = new Set<number>();
const aVariant = async () => {
  const rows = await db.query('SELECT v.id FROM product_variants v JOIN products p ON p.id = v.product_id WHERE NOT p.is_service AND p.active AND v.active ORDER BY v.id');
  const v = rows.map((r: any) => Number(r.id)).find((x: number) => !used.has(x))!;
  used.add(v);
  return v;
};

test('« Entrée » sent twice with its key, then a third time: stock in once, one move, the same answer', async () => {
  const depot = await as(EMAILS.depot);
  const [wid] = await depots();
  const vid = await aVariant();
  const q0 = await qty(vid, wid);
  const m0 = await moves(vid);
  const input = { variantId: vid, warehouseId: wid, kind: 'entry' as const, qty: 5, unitCost: 400, note: null, once: randomUUID() };
  const a: any = await call('catalog.move', depot, input);
  const b: any = await call('catalog.move', depot, input);
  const c: any = await call('catalog.move', depot, input);
  assert.deepEqual(a, { qty: q0 + 5, delta: 5 });
  assert.deepEqual(b, a, 'the repeat gives back the first answer');
  assert.deepEqual(c, a);
  assert.equal(await qty(vid, wid), q0 + 5, 'in once');
  assert.equal(await moves(vid), m0 + 1, 'one move');
});

test('« Entrée » sent twice at the same moment: stock in once', async () => {
  const depot = await as(EMAILS.depot);
  const [wid] = await depots();
  const vid = await aVariant();
  const q0 = await qty(vid, wid);
  const input = { variantId: vid, warehouseId: wid, kind: 'entry' as const, qty: 3, unitCost: 250, once: randomUUID() };
  const both = await Promise.all([call('catalog.move', depot, input), call('catalog.move', depot, input)]);
  assert.deepEqual(both[0], both[1]);
  assert.equal(await qty(vid, wid), q0 + 3);
});

test('without a key, or with a new key, each send is its own entry (as before: two real deliveries)', async () => {
  const depot = await as(EMAILS.depot);
  const [wid] = await depots();
  const vid = await aVariant();
  const q0 = await qty(vid, wid);
  const input = { variantId: vid, warehouseId: wid, kind: 'entry' as const, qty: 2, unitCost: 100 };
  await call('catalog.move', depot, input);
  await call('catalog.move', depot, input);
  await call('catalog.move', depot, { ...input, once: randomUUID() });
  await call('catalog.move', depot, { ...input, once: randomUUID() });
  assert.equal(await qty(vid, wid), q0 + 8);
});

test('« Perte » sent twice with its key: out once', async () => {
  const depot = await as(EMAILS.depot);
  const [wid] = await depots();
  const vid = await aVariant();
  await call('catalog.move', depot, { variantId: vid, warehouseId: wid, kind: 'count', qty: 10 });
  const input = { variantId: vid, warehouseId: wid, kind: 'loss' as const, qty: 4, once: randomUUID() };
  await call('catalog.move', depot, input);
  await call('catalog.move', depot, input);
  assert.equal(await qty(vid, wid), 6);
});

test('a failed send leaves no key: the same form, sent again once it can be done, is done once', async () => {
  const depot = await as(EMAILS.depot);
  const [wid] = await depots();
  const vid = await aVariant();
  await call('catalog.move', depot, { variantId: vid, warehouseId: wid, kind: 'count', qty: 1 });
  const input = { variantId: vid, warehouseId: wid, kind: 'loss' as const, qty: 3, once: randomUUID() };
  await assert.rejects(call('catalog.move', depot, input), /insuffisant/);
  assert.equal(Number((await db.query('SELECT count(*)::int AS n FROM action_once WHERE key = $1', [input.once]))[0].n), 0, 'no key kept');
  await call('catalog.move', depot, { variantId: vid, warehouseId: wid, kind: 'entry', qty: 5, unitCost: 10 });
  await call('catalog.move', depot, input);
  await call('catalog.move', depot, input);
  assert.equal(await qty(vid, wid), 3, '1 + 5 − 3, the loss once');
});

test('a key is for one action and one person: used elsewhere it is refused, nothing moves', async () => {
  const depot = await as(EMAILS.depot);
  const admin = await as(EMAILS.admin);
  const [wid] = await depots();
  const vid = await aVariant();
  const key = randomUUID();
  await call('catalog.move', depot, { variantId: vid, warehouseId: wid, kind: 'entry', qty: 1, unitCost: 10, once: key });
  const q1 = await qty(vid, wid);
  await assert.rejects(call('catalog.move', admin, { variantId: vid, warehouseId: wid, kind: 'entry', qty: 1, unitCost: 10, once: key }), /déjà été utilisée/);
  await assert.rejects(call('making.make', depot, { variantId: vid, warehouseId: wid, qty: 1, once: key }), /déjà été utilisée|désactivée/);
  assert.equal(await qty(vid, wid), q1);
  await assert.rejects(call('catalog.move', depot, { variantId: vid, warehouseId: wid, kind: 'entry', qty: 1, unitCost: 10, once: 'short' }));
});

test('« Transférer » (one product) sent twice, and twice at the same moment: moved once', async () => {
  const depot = await as(EMAILS.depot);
  const [a, b] = await depots();
  const vid = await aVariant();
  await call('catalog.move', depot, { variantId: vid, warehouseId: a, kind: 'count', qty: 20 });
  const qb = await qty(vid, b);
  const input = { variantId: vid, from: a, to: b, qty: 4, note: null, once: randomUUID() };
  const r1: any = await call('catalog.transfer', depot, input);
  const r2: any = await call('catalog.transfer', depot, input);
  assert.deepEqual(r2, r1);
  assert.deepEqual([await qty(vid, a), await qty(vid, b)], [16, qb + 4]);
  const at = { ...input, once: randomUUID() };
  await Promise.all([call('catalog.transfer', depot, at), call('catalog.transfer', depot, at)]);
  assert.deepEqual([await qty(vid, a), await qty(vid, b)], [12, qb + 8]);
});

test('a transfer of many products sent twice, and twice at the same moment: moved once', async () => {
  const depot = await as(EMAILS.depot);
  const [a, b] = await depots();
  const v1 = await aVariant();
  const v2 = await aVariant();
  await call('catalog.move', depot, { variantId: v1, warehouseId: a, kind: 'count', qty: 10 });
  await call('catalog.move', depot, { variantId: v2, warehouseId: a, kind: 'count', qty: 10 });
  const [b1, b2] = [await qty(v1, b), await qty(v2, b)];
  const input = { from: a, to: b, lines: [{ variantId: v1, qty: 2 }, { variantId: v2, qty: 3 }], note: 'Réassort', once: randomUUID() };
  const r1: any = await call('catalog.transferMany', depot, input);
  const r2: any = await call('catalog.transferMany', depot, input);
  assert.deepEqual(r2, r1);
  const at = { ...input, once: randomUUID() };
  await Promise.all([call('catalog.transferMany', depot, at), call('catalog.transferMany', depot, at)]);
  assert.deepEqual([await qty(v1, a), await qty(v2, a), await qty(v1, b), await qty(v2, b)], [6, 4, b1 + 4, b2 + 6]);
});

test('« Fabriquer » sent twice: the parts out once, the pieces in once, one making', async () => {
  const depot = await as(EMAILS.depot);
  const admin = await as(EMAILS.admin);
  const [wid] = await depots();
  const vs = (await db.query(`SELECT v.id, p.id AS pid FROM product_variants v JOIN products p ON p.id = v.product_id WHERE NOT p.is_service AND p.active AND v.active ORDER BY p.id DESC, v.id`)).map((r: any) => ({ vid: Number(r.id), pid: Number(r.pid) }));
  const fin = vs.find((x: any) => !used.has(x.vid))!;
  const part = vs.find((x: any) => x.pid !== fin.pid && !used.has(x.vid))!;
  used.add(fin.vid);
  used.add(part.vid);
  await call('catalog.move', depot, { variantId: part.vid, warehouseId: wid, kind: 'count', qty: 50 });
  await call('making.saveRecipe', depot, { productId: fin.pid, parts: [{ variantId: part.vid, qty: 2 }] });
  await call('stock.makingConfigSet', admin, { on: true });
  const [p0, f0] = [await qty(part.vid, wid), await qty(fin.vid, wid)];
  const n0 = Number((await db.query('SELECT count(*)::int AS n FROM productions'))[0].n);
  const input = { variantId: fin.vid, warehouseId: wid, qty: 3, note: '', once: randomUUID() };
  const m1: any = await call('making.make', depot, input);
  const m2: any = await call('making.make', depot, input);
  assert.deepEqual(m2, m1, 'the same making (same FAB ref)');
  assert.deepEqual([await qty(part.vid, wid), await qty(fin.vid, wid)], [p0 - 6, f0 + 3]);
  assert.equal(Number((await db.query('SELECT count(*)::int AS n FROM productions'))[0].n), n0 + 1);
  await call('stock.makingConfigSet', admin, { on: false });
});

test('a purchase sent twice, and twice at the same moment: one purchase, its stock in once', async () => {
  const depot = await as(EMAILS.depot);
  const [wid] = await depots();
  const vid = await aVariant();
  const q0 = await qty(vid, wid);
  const n0 = Number((await db.query('SELECT count(*)::int AS n FROM purchases'))[0].n);
  const input = { supplierId: null, warehouseId: wid, lines: [{ variantId: vid, qty: 6, unitCost: 120 }], updateCost: false, paid: 0, once: randomUUID() };
  const r1: any = await call('purchases.create', depot, input);
  const r2: any = await call('purchases.create', depot, input);
  assert.equal(r2.id, r1.id, 'the same purchase');
  assert.equal(r2.ref, r1.ref);
  const at = { ...input, once: randomUUID() };
  const both: any[] = await Promise.all([call('purchases.create', depot, at), call('purchases.create', depot, at)]);
  assert.equal(both[0].id, both[1].id);
  assert.equal(Number((await db.query('SELECT count(*)::int AS n FROM purchases'))[0].n), n0 + 2);
  assert.equal(await qty(vid, wid), q0 + 12, 'two purchases of 6, each in once');
});

test('an inventory sent twice: the stock is what was counted, moved once (already so: counted quantities)', async () => {
  const depot = await as(EMAILS.depot);
  const [wid] = await depots();
  const vid = await aVariant();
  await call('catalog.move', depot, { variantId: vid, warehouseId: wid, kind: 'count', qty: 9 });
  const m0 = await moves(vid);
  const input = { warehouseId: wid, lines: [{ variantId: vid, counted: 4 }], note: '' };
  await Promise.all([call('catalog.inventory', depot, input), call('catalog.inventory', depot, input)]);
  await call('catalog.inventory', depot, input);
  assert.equal(await qty(vid, wid), 4);
  assert.equal(await moves(vid), m0 + 1, 'one move');
});

test('a return received twice at the depot: stock back once (already so: « retour déjà reçu »)', async () => {
  const depot = await as(EMAILS.depot);
  await call('depot.resetTestParcels', depot, {});
  const found: any[] = (await call('depot.find', depot, { code: 'zr-test-0020' })) as any;
  const id = found[0].id;
  const items = await db.query('SELECT variant_id FROM order_items WHERE order_id = $1 AND variant_id IS NOT NULL', [id]);
  const vids = items.map((r: any) => Number(r.variant_id));
  const m0 = Number((await db.query('SELECT count(*)::int AS n FROM stock_movements WHERE variant_id = ANY($1)', [vids]))[0].n);
  const both = await Promise.allSettled([call('depot.receiveReturn', depot, { id }), call('depot.receiveReturn', depot, { id })]);
  assert.ok(both.some((r) => r.status === 'fulfilled'));
  for (const r of both) if (r.status === 'rejected') assert.match(String(r.reason?.message), /déjà reçu/);
  await assert.rejects(call('depot.receiveReturn', depot, { id }), /déjà reçu/);
  const m1 = Number((await db.query('SELECT count(*)::int AS n FROM stock_movements WHERE variant_id = ANY($1)', [vids]))[0].n);
  assert.ok(m1 - m0 <= vids.length, 'at most one move back per line');
});
