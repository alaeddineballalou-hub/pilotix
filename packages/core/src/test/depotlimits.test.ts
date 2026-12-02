// C-06f2b2a: the limits of what a depot agent types in Dépôt (suppliers, purchases, transfers, inventories, making, stock
// moves, weights, the reason of a cancelled pick-up) live once in `@pilotix/shared › DEPOT_LIMITS`; the server schemas
// (stock.ts, catalog.ts, dispatch.ts) and the Dépôt pages read them. Same limits as before the move.
import test from 'node:test';
import assert from 'node:assert/strict';
import { DEPOT_LIMITS } from '@pilotix/shared';
import { InventoryInput, PurchaseInput, stockProcs, SupplierInput, TransferManyInput } from '../modules/stock';
import { catalogProcs, MoveInput, ProductInput, TransferInput } from '../modules/catalog';
import { dispatchProcs } from '../modules/dispatch';

const D = DEPOT_LIMITS;
const s = (n: number) => 'a'.repeat(n);

test('DEPOT_LIMITS keeps the limits the server always had', () => {
  assert.deepEqual(JSON.parse(JSON.stringify(DEPOT_LIMITS)), {
    supplierNameMax: 120,
    supplierPhoneMax: 40,
    supplierAddressMax: 300,
    supplierNoteMax: 500,
    moveNoteMax: 300,
    lotMax: 60,
    costLabelMax: 60,
    qtyMax: 1_000_000,
    weightKgMax: 1000,
    cancelReasonMax: 200,
  });
});

test('a supplier (suppliers.save): name, phone, address and note at each edge', () => {
  const ok = (over: object) => SupplierInput.safeParse({ name: 'x', ...over }).success;
  assert.equal(ok({ name: s(D.supplierNameMax) }), true);
  assert.equal(ok({ name: s(D.supplierNameMax + 1) }), false);
  assert.equal(ok({ phone: s(D.supplierPhoneMax) }), true);
  assert.equal(ok({ phone: s(D.supplierPhoneMax + 1) }), false);
  assert.equal(ok({ address: s(D.supplierAddressMax) }), true);
  assert.equal(ok({ address: s(D.supplierAddressMax + 1) }), false);
  assert.equal(ok({ note: s(D.supplierNoteMax) }), true);
  assert.equal(ok({ note: s(D.supplierNoteMax + 1) }), false);
});

test('a purchase (purchases.create): quantity, lot, extra cost name and note', () => {
  const ok = (line: object, over: object = {}) =>
    PurchaseInput.safeParse({ supplierId: null, warehouseId: 1, lines: [{ variantId: 1, qty: 1, unitCost: 0, ...line }], ...over }).success;
  assert.equal(ok({}), true);
  assert.equal(ok({ qty: D.qtyMax }), true);
  assert.equal(ok({ qty: D.qtyMax + 1 }), false);
  assert.equal(ok({ lot: s(D.lotMax) }), true);
  assert.equal(ok({ lot: s(D.lotMax + 1) }), false);
  assert.equal(ok({}, { extras: [{ label: s(D.costLabelMax), amount: 0 }], spread: 'value' }), true);
  assert.equal(ok({}, { extras: [{ label: s(D.costLabelMax + 1), amount: 0 }], spread: 'value' }), false);
  assert.equal(ok({}, { note: s(D.moveNoteMax) }), true);
  assert.equal(ok({}, { note: s(D.moveNoteMax + 1) }), false);
});

test('stock moves (transfers, inventory, making, single move, broken pieces): quantity and note', () => {
  const cases: [string, (qty: number, note: string) => boolean][] = [
    ['TransferManyInput', (qty, note) => TransferManyInput.safeParse({ from: 1, to: 2, lines: [{ variantId: 1, qty }], note }).success],
    ['InventoryInput', (counted, note) => InventoryInput.safeParse({ warehouseId: 1, lines: [{ variantId: 1, counted }], note }).success],
    ['MoveInput', (qty, note) => MoveInput.safeParse({ variantId: 1, warehouseId: 1, kind: 'entry', qty, note }).success],
    ['TransferInput', (qty, note) => TransferInput.safeParse({ variantId: 1, from: 1, to: 2, qty, note }).success],
    ['stock.fixBroken', (qty, note) => catalogProcs['stock.fixBroken'].input.safeParse({ variantId: 1, warehouseId: 1, qty, to: 'sell', note }).success],
  ];
  for (const [name, ok] of cases) {
    assert.equal(ok(D.qtyMax, s(D.moveNoteMax)), true, name);
    assert.equal(ok(D.qtyMax + 1, ''), false, name);
    assert.equal(ok(1, s(D.moveNoteMax + 1)), false, name);
  }
  const make = (note: string) => stockProcs['making.make'].input.safeParse({ variantId: 1, warehouseId: 1, qty: 1, note }).success;
  assert.equal(make(s(D.moveNoteMax)), true);
  assert.equal(make(s(D.moveNoteMax + 1)), false);
});

test('an alert level (catalog.setAlert, product, variant) stops at the stock quantity limit', () => {
  const set = (alertQty: number) => catalogProcs['catalog.setAlert'].input.safeParse({ variantId: 1, warehouseId: 1, alertQty }).success;
  assert.equal(set(D.qtyMax), true);
  assert.equal(set(D.qtyMax + 1), false);
  const prod = (over: object) => ProductInput.safeParse({ name: 'x', price: 0, ...over }).success;
  assert.equal(prod({ alertQty: D.qtyMax }), true);
  assert.equal(prod({ alertQty: D.qtyMax + 1 }), false);
  assert.equal(prod({ variants: [{ title: 'x', alertQty: D.qtyMax }] }), true);
  assert.equal(prod({ variants: [{ title: 'x', alertQty: D.qtyMax + 1 }] }), false);
});

test('a weight in kg (product, variant)', () => {
  const prod = (over: object) => ProductInput.safeParse({ name: 'x', price: 0, ...over }).success;
  assert.equal(prod({ weightKg: D.weightKgMax }), true);
  assert.equal(prod({ weightKg: D.weightKgMax + 0.1 }), false);
  assert.equal(prod({ variants: [{ title: 'x', weightKg: D.weightKgMax }] }), true);
  assert.equal(prod({ variants: [{ title: 'x', weightKg: D.weightKgMax + 0.1 }] }), false);
});

test('a cancelled pick-up (depot.assignCancel): the reason', () => {
  const ok = (reason: string) => dispatchProcs['depot.assignCancel'].input.safeParse({ ids: [1], reason }).success;
  assert.equal(ok(s(D.cancelReasonMax)), true);
  assert.equal(ok(s(D.cancelReasonMax + 1)), false);
});
