// P2-04 (D43, the owner, 22 Dec 2026): « ch7al tawsil ? » — once the product is known Dellal says the delivery price its
// order will have (its own price grid, a size's, the weight); before that, the general price « à partir de … ». The same
// for the test order, the demo seller's recap, the private answer to a comment and what the exam expects.
import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { call, Ctx, Db, ServerHooks } from '../index';
import { deliveryFee } from '../modules/dellal';
import { EXAM_BY_ID, fees, generalFees } from '../modules/pilotexambank';
import { examFacts, shopKnows } from '../modules/pilotexam';
import { getSetting, setSetting } from '../settings';
import { EMAILS, setup } from './harness';

let db: Db;
let as: (email: string, server?: Ctx['server']) => Promise<Ctx>;
/** plain: the shop's general grid; own: a grid of its own; heavy: 12 kg; sized: its big size has a dearer grid */
let plain: P, own: P, heavy: P, sized: P;
type P = { id: number; v: number[] };

const product = async (name: string, kg: number, grid: string | null, titles: string[]): Promise<P> => {
  const id = Number((await db.query(`INSERT INTO products (name, sku, price, cost, weight_kg, fee_grid) VALUES ($1, $1, 5000, 2000, $2, $3) RETURNING id`, [name, kg, grid]))[0].id);
  const v: number[] = [];
  for (const t of titles) {
    const vid = Number((await db.query(`INSERT INTO product_variants (product_id, title, sku) VALUES ($1, $2, $3) RETURNING id`, [id, t, `${name}-${t}`]))[0].id);
    await db.query(`INSERT INTO stock (warehouse_id, variant_id, qty) SELECT id, $1, 20 FROM warehouses ORDER BY id LIMIT 1`, [vid]);
    v.push(vid);
  }
  return { id, v };
};
const one = (p: P, i: number | null = 0, qty = 1) => ({ product_id: p.id, ...(i === null ? {} : { variant_id: p.v[i] }), qty });
const said = async (items?: unknown, wilaya = 'Oran'): Promise<any> => deliveryFee(db, { wilaya, items });

before(async () => {
  ({ db, as } = await setup(20));
  const grids = await getSetting(db, 'clientFees');
  await setSetting(db, 'defaultFeeGrid', 'Standard');
  await setSetting(db, 'clientFees', { ...grids, Standard: { ...grids.Standard, '31': { home: 650, desk: 450 } }, Meubles: { '31': { home: 1500, desk: 1200 } } });
  await setSetting(db, 'weightFees', { fromKg: 5, perKg: 50 });
  plain = await product('Zarbiya Test', 1, null, ['']);
  own = await product('Khzana Test', 1, 'Meubles', ['']);
  heavy = await product('Thaqil Test', 12, null, ['']);
  sized = await product('Qiyas Test', 1, null, ['Petit', 'Grand']);
  await db.query(`UPDATE product_variants SET fee_grid = 'Meubles' WHERE id = $1`, [sized.v[1]]);
});

test('before the product is known: the general price, « à partir de »', async () => {
  for (const items of [undefined, [], 'x', [{ product_id: 999999, qty: 1 }], [{ qty: 1 }]]) {
    const r = await said(items);
    assert.deepEqual([r.home_delivery, r.stopdesk, r.starting_from], [650, 450, true]);
    assert.match(r.note, /« à partir de »/);
  }
});

test('the product known: exactly the price of its order (own grid, weight, quantity, size)', async () => {
  const admin = await as(EMAILS.admin);
  const cases: [string, ReturnType<typeof one>[], number, number][] = [
    ['general grid', [one(plain)], 650, 450],
    ['its own grid', [one(own)], 1500, 1200],
    ['12 kg: 7 kg above the limit', [one(heavy)], 1000, 800],
    ['two of them: 19 kg above', [one(heavy, 0, 2)], 1600, 1400],
    ['the small size', [one(sized, 0)], 650, 450],
    ['the big size: its own grid', [one(sized, 1)], 1500, 1200],
    ['two products: the dearest grid', [one(plain), one(own)], 1500, 1200],
  ];
  for (const [what, items, home, desk] of cases) {
    const r = await said(items);
    assert.deepEqual([r.home_delivery, r.stopdesk, r.starting_from], [home, desk, undefined], what);
    for (const [stopdesk, fee] of [[false, home], [true, desk]] as const) {
      const q: any = await call('orders.quote', admin, { wilayaId: 31, isStopdesk: stopdesk, items: items.map((l) => ({ productId: l.product_id, variantId: l.variant_id, qty: l.qty })) });
      assert.equal(q.fee, fee, `${what}: the order form's price`);
    }
  }
  // one variant only: known without being said
  assert.deepEqual([(await said([one(own, null)])).home_delivery, (await said([one(own, null)])).starting_from], [1500, undefined]);
});

test('the size decides and is not known yet: the lowest price, « à partir de », and Dellal asks which', async () => {
  const r = await said([one(sized, null)]);
  assert.deepEqual([r.home_delivery, r.stopdesk, r.starting_from], [650, 450, true]);
  assert.match(r.note, /demande laquelle/);
  // a size of another product is not taken for one of its own
  assert.equal((await said([{ product_id: sized.id, variant_id: own.v[0], qty: 1 }])).starting_from, true);
  // one product of the list unknown, or more lines than read: not a firm price
  assert.equal((await said([...Array.from({ length: 20 }, () => one(plain)), one(own)])).starting_from, true);
  assert.match((await said([one(plain), { product_id: 999999, qty: 1 }])).note, /Il dépend du produit/);
  assert.equal((await said([one(plain), { product_id: 999999, qty: 1 }])).starting_from, true);
});

test('a product whose own grid has no price there: the team answers, never a price the order would not have', async () => {
  const r = await said([one(own)], 'Blida');
  assert.match(r.error, /Pas de livraison configurée/);
});

test('more pieces cost more to deliver: the price says it is for this quantity', async () => {
  const r = await said([one(plain)]); // 1 kg: ten of them pass the 5 kg
  assert.equal(r.per_quantity, true);
  assert.match(r.note, /pour combien de pièces/);
  await setSetting(db, 'weightFees', { fromKg: 5, perKg: 0 });
  assert.equal((await said([one(plain)])).per_quantity, undefined, 'no weight price: the same for any quantity');
  await setSetting(db, 'weightFees', { fromKg: 5, perKg: 50 });
});

/** The AI answers with a scripted list; what each tool gave it is kept. */
const scripted = (script: any[], results: any[]): ServerHooks => ({
  courier: async () => ({}),
  meta: async () => ({}),
  hashPassword: async (p) => p,
  dellal: async (_a, args: any) => {
    const last = args.messages?.[args.messages.length - 1];
    if (Array.isArray(last?.content)) for (const b of last.content) if (b.type === 'tool_result') results.push(JSON.parse(b.content));
    return script.shift() ?? { content: [{ type: 'text', text: 'Wakha' }], stop_reason: 'end_turn' };
  },
});

test('the chat: delivery_fee with the product, then the test order: the same delivery', async () => {
  const admin = await as(EMAILS.admin);
  const g: any = await call('dellal.settings.get', admin, {});
  await call('dellal.settings.save', admin, { ...g.settings, enabled: true, version: 'full', secrets: { ai: 'sk-ant-test-1234567890' } });
  const results: any[] = [];
  const use = (id: string, name: string, input: any) => ({ content: [{ type: 'tool_use', id, name, input }], stop_reason: 'tool_use' });
  const ctx = await as(
    EMAILS.conf,
    scripted(
      [
        use('f1', 'delivery_fee', { wilaya: 'Oran' }),
        use('f2', 'delivery_fee', { wilaya: 'Oran', items: [one(own)] }),
        use('o1', 'create_order', { customer_name: 'Karim B', phone: '0661234518', wilaya: '31', commune: 'Bir El Djir', items: [one(own)] }),
      ],
      results,
    ),
  );
  await call('dellal.test', ctx, { body: 'salam, ch7al tawsil l Oran ?' });
  const [general, exact, order] = results;
  assert.deepEqual([general.home_delivery, general.starting_from], [650, true]);
  assert.deepEqual([exact.home_delivery, exact.starting_from], [1500, undefined]);
  assert.deepEqual([order.test, order.delivery_fee, order.total], [true, 1500, 6500]);
  await call('dellal.settings.save', admin, { ...g.settings, enabled: true, version: 'full', secrets: { ai: null } });
});

test('the demo seller: the product’s delivery in the answer and the recap; « à partir de » without a product', async () => {
  const conf = await as(EMAILS.conf);
  const talk = async (lines: string[]) => {
    let r: any = await call('dellal.test', conf, { reset: true });
    for (const body of lines) r = await call('dellal.test', conf, { body });
    return r.messages.filter((m: any) => m.role === 'agent').pop().body as string;
  };
  assert.match(await talk(['livraison l Oran ch7al ?']), /à partir de 650 DA/);
  const known = await talk(['Khzana Test, livraison l Oran ch7al ?']);
  assert.match(known, /1500 DA à domicile/);
  assert.doesNotMatch(known, /à partir de/);
  assert.match(await talk(['Khzana Test', 'Karim Boudiaf 0661234518 Oran']), /livraison 1500 DA .* = 6500 DA/);
});

test('a comment: the private answer says the product’s delivery, « à partir de » while the size decides', async () => {
  const conf = await as(EMAILS.conf);
  const reply = async (body: string) => ((await call('cm.test', conf, { body })) as any).decision.privateReply as string;
  assert.match(await reply('Khzana Test ch7al la livraison l Oran ?'), /1 500 DA l dar wela 1 200 DA f le bureau \(1 pièce\)/);
  assert.match(await reply('Qiyas Test ch7al la livraison l Oran ?'), /à partir de 650 DA/);
});

test('the exam expects what Dellal’s tool says: the product’s price, and the general one before it is known', async () => {
  // the only product: the exam talks about it
  const others = (await db.query('SELECT id FROM products WHERE active AND id <> $1', [own.id])).map((r: any) => Number(r.id));
  await db.query('UPDATE products SET active = false WHERE id = ANY($1)', [others]);
  try {
    const f = (await examFacts(db))!;
    assert.equal(f.productId, own.id);
    assert.deepEqual([f.wilaya.id, f.wilaya.home, f.wilaya.desk, f.wilaya.from], [31, 1500, 1200, false]);
    assert.equal(fees(f.wilaya), 'domicile 1500 DA, bureau 1200 DA');
    // no product in these questions: the general price is the right answer
    for (const [id, w] of [['del_far', f.far], ['del_number', f.wilaya]] as const) assert.ok(EXAM_BY_ID.get(id)!.aim(f).includes(generalFees(w)), id);
    // the size decides: never a firm total
    const unsure = { ...f, wilaya: { ...f.wilaya, from: true } };
    assert.match(EXAM_BY_ID.get('price_total')!.aim(unsure), /\(à partir de 6 500 DA à domicile/);
    assert.match(EXAM_BY_ID.get('del_desk')!.aim(unsure), /delivery_fee : à partir de 1200 DA .*total au bureau \(à partir de 6 200 DA\)/);
    assert.equal(generalFees(f.wilaya), 'à partir de : domicile 650 DA, bureau 450 DA');
    assert.match(shopKnows(f)[0], /Oran \(pour ce produit : domicile 1500 DA, bureau 1200 DA ; avant de connaître le produit : à partir de : domicile 650 DA/);
  } finally {
    await db.query('UPDATE products SET active = true WHERE id = ANY($1)', [others]);
  }
});
