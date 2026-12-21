// S-12d — twice in = one effect: a store's order (a channel's webhook or « site », api.ts › orderHook → storeOrderOnce)
// and a Google Sheet's line (sheets.ts › syncChannel). A store sends an order again when its first call was slow or got
// no answer, sometimes twice at the same moment; a sheet is read by the 10-minute job and by a click, and the same sheet
// may be the link of two channels. Whatever the repeat: one order.
import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { call, Ctx, Db, storeOrderOnce } from '../index';
import { EMAILS, setup } from './harness';

let db: Db;
let as: (email: string, server?: Ctx['server']) => Promise<Ctx>;
let product: { id: number; variant: number | null; name: string };
before(async () => {
  ({ db, as } = await setup(40));
  const p = (
    await db.query(
      `SELECT p.id, p.name, (SELECT v.id FROM product_variants v WHERE v.product_id = p.id AND v.active ORDER BY v.id LIMIT 1) AS variant
         FROM products p WHERE p.active AND NOT p.is_service AND (SELECT count(*) FROM product_variants v WHERE v.product_id = p.id AND v.active) <= 1 ORDER BY p.id LIMIT 1`,
    )
  )[0];
  product = { id: Number(p.id), variant: p.variant == null ? null : Number(p.variant), name: p.name };
});

/** What the store webhook asks (api.ts › createFromHook): an order « via api » by the shop's system account. */
const storeOrder = (ctx: Ctx, phone: string, ext?: string) =>
  call('orders.create', ctx, {
    via: 'api',
    customerName: 'Client Boutique',
    phone,
    wilayaId: 16,
    commune: 'Bab Ezzouar',
    address: 'Rue du test',
    channel: 'site',
    source: 'Boutique test',
    items: [{ productId: product.id, variantId: product.variant, qty: 1 }],
    ...(ext ? { extOrderId: ext } : {}),
  }) as Promise<{ id: number; ref: string }>;
const ordersOf = async (phone: string) => (await db.query('SELECT id, ref, ext_order_id FROM orders WHERE phone = $1 ORDER BY id', [phone])) as { id: number; ref: string; ext_order_id: string | null }[];
const itemsOf = async (phone: string) => Number((await db.query('SELECT count(*)::int AS n FROM order_items i JOIN orders o ON o.id = i.order_id WHERE o.phone = $1', [phone]))[0].n);

test('a store order sent twice, then a third time later → one order, the same answer', async () => {
  const sys = await as(EMAILS.admin);
  const phone = '0661770001';
  const a = await storeOrderOnce(db, 'ch901', '1001', (ext) => storeOrder(sys, phone, ext));
  assert.equal(a.duplicate, undefined, 'the first send makes the order');
  const b = await storeOrderOnce(db, 'ch901', '1001', (ext) => storeOrder(sys, phone, ext));
  const c = await storeOrderOnce(db, 'ch901', '1001', (ext) => storeOrder(sys, phone, ext));
  assert.deepEqual([b.id, b.ref, b.duplicate], [a.id, a.ref, true]);
  assert.deepEqual([c.id, c.ref, c.duplicate], [a.id, a.ref, true]);
  const rows = await ordersOf(phone);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].ext_order_id, 'ch901:1001', 'the store number is on the order');
  assert.equal(await itemsOf(phone), 1);
});

test('a store order sent twice at the same moment → one order (the other copy: the same order, or « déjà en cours »)', async () => {
  const sys = await as(EMAILS.admin);
  const phone = '0661770002';
  const slow = async (ext: string) => {
    await new Promise((r) => setTimeout(r, 20)); // a slow first call: the other copy arrives meanwhile
    return storeOrder(sys, phone, ext);
  };
  const both = await Promise.allSettled([storeOrderOnce(db, 'site', 'A-77', slow), storeOrderOnce(db, 'site', 'A-77', slow)]);
  const made = await ordersOf(phone);
  assert.equal(made.length, 1, 'one order');
  for (const r of both) {
    if (r.status === 'fulfilled') assert.equal(r.value.id, Number(made[0].id));
    else assert.match(String(r.reason?.message), /déjà en cours/);
  }
  assert.ok(both.some((r) => r.status === 'fulfilled'));
  // the store tries again after the busy answer: the order already made
  const again = await storeOrderOnce(db, 'site', 'A-77', slow);
  assert.deepEqual([again.id, again.duplicate], [Number(made[0].id), true]);
});

test('a first call slower than its mark (gone stale): the repeat makes the order, the first is undone whole, one order', async () => {
  const sys = await as(EMAILS.admin);
  const phone = '0661770003';
  let open!: () => void;
  const gate = new Promise<void>((r) => (open = r));
  // the first call: inside its mark, held (a slow database, a slow server)…
  const first = storeOrderOnce(db, 'ch902', '5005', async (ext) => {
    await gate;
    return storeOrder(sys, phone, ext);
  });
  for (let i = 0; i < 100 && !(await db.query(`SELECT 1 FROM action_locks WHERE key = 'hook:ch902:5005'`)).length; i++) await new Promise((r) => setTimeout(r, 5));
  // …so long that its mark goes stale (2 minutes): the store's repeat takes it over and makes the order
  await db.query(`DELETE FROM action_locks WHERE key = 'hook:ch902:5005'`);
  const repeat = await storeOrderOnce(db, 'ch902', '5005', (ext) => storeOrder(sys, phone, ext));
  assert.equal(repeat.duplicate, undefined);
  open();
  const late = await first;
  // before S-12d the late call made a second order, then failed to write the store number on it
  assert.deepEqual([late.id, late.ref, late.duplicate], [repeat.id, repeat.ref, true], 'the late call answers the order made');
  assert.equal((await ordersOf(phone)).length, 1, 'one order');
  assert.equal(await itemsOf(phone), 1, 'nothing of the undone order is left');
});

test('two stores with the same order number: two orders', async () => {
  const sys = await as(EMAILS.admin);
  const a = await storeOrderOnce(db, 'ch903', '1', (ext) => storeOrder(sys, '0661770004', ext));
  const b = await storeOrderOnce(db, 'site', '1', (ext) => storeOrder(sys, '0661770005', ext));
  assert.notEqual(a.id, b.id);
  assert.equal(b.duplicate, undefined);
});

test('the same store number twice on orders.create: the second is refused, nothing of it kept', async () => {
  const sys = await as(EMAILS.admin);
  await storeOrder(sys, '0661770006', 'ch904:42');
  await assert.rejects(storeOrder(sys, '0661770006', 'ch904:42'));
  assert.equal((await ordersOf('0661770006')).length, 1);
  assert.equal(await itemsOf('0661770006'), 1);
});

test('only the store webhook gives a store number', async () => {
  const sys = await as(EMAILS.admin);
  const conf = await as(EMAILS.conf);
  await assert.rejects(storeOrder(conf, '0661770007', 'ch905:9'), /refusé/, 'an agent « via api »');
  await assert.rejects(
    call('orders.create', sys, { customerName: 'Typed', phone: '0661770007', wilayaId: 16, channel: 'appel', items: [{ productId: product.id, variantId: product.variant, qty: 1 }], extOrderId: 'ch905:9' }),
    /refusé/,
    'an order typed by hand',
  );
  assert.equal((await ordersOf('0661770007')).length, 0);
});

test('one Google Sheet linked to two channels, both read at the same moment, twice → each line one order', async () => {
  const admin = await as(EMAILS.admin);
  const csv = `N°,Client,Téléphone,Wilaya,Produit,Qté\n7001,Sara Replay,0661 77 00 08,Blida,"${product.name}",1\n7002,Riad Replay,0661 77 00 09,Sétif,"${product.name}",2\n`;
  const ctx = { ...admin, server: { sheetCsv: async () => { await new Promise((r) => setTimeout(r, 5)); return csv; } } as any };
  const url = 'https://docs.google.com/spreadsheets/d/e/2PACX-replay/pubhtml';
  const ch1: any = await call('admin.channels.save', admin, { kind: 'sheets', name: 'Feuille replay 1', url });
  const ch2: any = await call('admin.channels.save', admin, { kind: 'sheets', name: 'Feuille replay 2', url });
  const mapping = ((await call('channels.sheet.read', ctx, { id: ch1.id })) as any).mapping;
  await call('channels.sheet.saveMapping', ctx, { id: ch1.id, mapping: { ...mapping, 'N°': 'ref' } });
  await call('channels.sheet.saveMapping', ctx, { id: ch2.id, mapping: { ...mapping, 'N°': 'ref' } });
  const runs = await Promise.allSettled([
    call('channels.sheet.sync', ctx, { id: ch1.id }),
    call('channels.sheet.sync', ctx, { id: ch2.id }),
    call('channels.sheet.sync', ctx, { id: ch1.id }),
    call('channels.sheet.sync', ctx, { id: ch2.id }),
  ]);
  assert.ok(runs.every((r) => r.status === 'fulfilled' || /déjà en cours/.test(String((r as PromiseRejectedResult).reason?.message))));
  const created = runs.reduce((n, r) => n + (r.status === 'fulfilled' ? (r.value as any).created : 0), 0);
  assert.equal(created, 2, 'two lines, two orders');
  for (const phone of ['0661770008', '0661770009']) assert.equal((await ordersOf(phone)).length, 1, `one order for ${phone}`);
  // read again later by both: nothing more
  for (const ch of [ch1, ch2]) assert.equal(((await call('channels.sheet.sync', ctx, { id: ch.id })) as any).created, 0);
  assert.equal(Number((await db.query(`SELECT count(*)::int AS n FROM orders WHERE ext_order_id LIKE 'sheet:2PACX-replay:%'`))[0].n), 2);
});
