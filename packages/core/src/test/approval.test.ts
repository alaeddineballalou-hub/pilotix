// Double vérification (the owner, 7 Dec 2026): « this agent buy role his role only buy and enter the product and then
// when he did we will have double verification with agent manager he should press okk I agree ». An Acheteur (Dépôt
// without « Achats et nouveaux produits sans validation ») enters a purchase or a new product: nothing comes in until a
// manager presses « OK, j'accepte »; « Refuser » sends it back with the reason; the others keep working as before.
import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { call, Ctx, Db } from '../index';
import { EMAILS, setup } from './harness';

let db: Db;
let as: (email: string) => Promise<Ctx>;
before(async () => {
  ({ db, as } = await setup(60));
});

const qty = async (vid: number, wid: number) => Number((await db.query('SELECT qty FROM stock WHERE variant_id = $1 AND warehouse_id = $2', [vid, wid]))[0]?.qty ?? 0);
const mainDepot = async () => Number((await db.query('SELECT id FROM warehouses WHERE active ORDER BY is_default DESC, id LIMIT 1'))[0].id);
const aVariant = async () => Number((await db.query('SELECT v.id FROM product_variants v JOIN products p ON p.id = v.product_id WHERE NOT p.is_service AND p.active AND v.active AND NOT p.has_batches ORDER BY v.id LIMIT 1'))[0].id);

/** Karim (Dépôt) becomes an Acheteur: « direct » taken away from him only. */
async function makeBuyer() {
  const admin = await as(EMAILS.admin);
  const karim = Number((await db.query('SELECT id FROM profiles WHERE email = $1', [EMAILS.depot]))[0].id);
  await call('rights.save', admin, { roles: {}, people: { [String(karim)]: { off: ['act:stock.direct'] } } });
  return karim;
}

test('the depot keeps entering purchases at once (nothing changes for the others)', async () => {
  const depot = await as(EMAILS.depot);
  const wid = await mainDepot();
  const vid = await aVariant();
  const q0 = await qty(vid, wid);
  const r: any = await call('purchases.create', depot, { supplierId: null, warehouseId: wid, lines: [{ variantId: vid, qty: 3, unitCost: 100 }], updateCost: false });
  assert.equal(r.approval, null);
  assert.equal(await qty(vid, wid), q0 + 3);
});

test('an Acheteur: his purchase waits, the manager’s OK brings the stock in', async () => {
  await makeBuyer();
  const buyer = await as(EMAILS.depot);
  const manager = await as(EMAILS.manager);
  const wid = await mainDepot();
  const vid = await aVariant();
  const q0 = await qty(vid, wid);
  const r: any = await call('purchases.create', buyer, { supplierId: null, warehouseId: wid, lines: [{ variantId: vid, qty: 7, unitCost: 250 }], updateCost: false });
  assert.equal(r.approval, 'pending');
  assert.equal(await qty(vid, wid), q0, 'nothing in before the OK');
  // the buyer cannot accept his own purchase, nor pay it while it waits
  await assert.rejects(call('purchases.approve', buyer, { id: r.id, checked: true }));
  await assert.rejects(call('purchases.pay', buyer, { id: r.id, paid: 100 }), /OK du manager/);
  const list: any = await call('approval.list', manager, {});
  assert.ok(list.canApprove);
  assert.ok(list.purchases.some((p: any) => p.id === r.id && p.approval === 'pending'));
  await call('purchases.approve', manager, { id: r.id, checked: true });
  assert.equal(await qty(vid, wid), q0 + 7, 'in at the OK');
  const after: any = await call('purchases.get', await as(EMAILS.admin), { id: r.id });
  assert.equal(after.approval, null);
  // once is enough
  await assert.rejects(call('purchases.approve', manager, { id: r.id, checked: true }), /déjà validé/);
});

test('refused: back to the buyer with the reason, corrected, sent again as the same purchase', async () => {
  await makeBuyer();
  const buyer = await as(EMAILS.depot);
  const manager = await as(EMAILS.manager);
  const wid = await mainDepot();
  const vid = await aVariant();
  const q0 = await qty(vid, wid);
  const r: any = await call('purchases.create', buyer, { supplierId: null, warehouseId: wid, lines: [{ variantId: vid, qty: 5, unitCost: 999 }], updateCost: false });
  await call('purchases.refuse', manager, { id: r.id, reason: 'Le prix est faux' });
  const refused: any = await call('purchases.get', buyer, { id: r.id });
  assert.equal(refused.approval, 'refused');
  assert.equal(refused.approvalNote, 'Le prix est faux');
  assert.equal(((await call('approval.count', buyer, {})) as any).refusedMine >= 1, true);
  const again: any = await call('purchases.create', buyer, { resendOf: r.id, supplierId: null, warehouseId: wid, lines: [{ variantId: vid, qty: 5, unitCost: 400 }], updateCost: false });
  assert.equal(again.id, r.id, 'the same purchase');
  assert.equal(again.approval, 'pending');
  assert.equal(again.total, 2000);
  assert.equal(await qty(vid, wid), q0);
  await call('purchases.approve', manager, { id: r.id, checked: true });
  assert.equal(await qty(vid, wid), q0 + 5);
});

test('an Acheteur’s new product stays off sale until the OK', async () => {
  await makeBuyer();
  const buyer = await as(EMAILS.depot);
  const manager = await as(EMAILS.manager);
  const p: any = await call('catalog.saveProduct', buyer, { name: 'Veilleuse lapin test', price: 2500, cost: 900, active: true, variants: [{ title: '' }] } as any);
  const row = (await db.query('SELECT active, approval FROM products WHERE id = $1', [p.id]))[0];
  assert.equal(row.active, false);
  assert.equal(row.approval, 'pending');
  await assert.rejects(call('catalog.setAvailability', buyer, { productId: p.id, active: true }), /OK, j’accepte/);
  await call('catalog.approveProduct', manager, { id: p.id, checked: true });
  assert.equal((await db.query('SELECT approval FROM products WHERE id = $1', [p.id]))[0].approval, null);
});
