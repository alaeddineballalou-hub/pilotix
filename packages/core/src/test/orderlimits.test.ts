// C-06f2a: the limits of what an agent types on an order in Confirmation live once in `@pilotix/shared › ORDER_LIMITS`;
// the server schemas (orders.ts › OrderInput, UpdateInput, ConfInput; confirmation.setTry) and the Confirmation pages
// read them. Same limits as before the move.
import test from 'node:test';
import assert from 'node:assert/strict';
import { ORDER_LIMITS } from '@pilotix/shared';
import { confirmationProcs } from '../modules/confirmation';
import { ConfInput, OrderInput, UpdateInput } from '../modules/orders';

const L = ORDER_LIMITS;
const s = (n: number) => 'a'.repeat(n);
const digits = (n: number) => '0'.repeat(n);

test('ORDER_LIMITS keeps the limits the server always had', () => {
  assert.deepEqual(JSON.parse(JSON.stringify(ORDER_LIMITS)), {
    customerNameMin: 2,
    customerNameMax: 120,
    phoneMin: 9,
    phoneMax: 20,
    communeMax: 120,
    addressMax: 300,
    statusNoteMax: 1000,
    orderNoteMax: 1000,
    tryMax: 30,
  });
});

test('a new order (OrderInput): name, phones, commune and address at each edge', () => {
  const base = { customerName: 'Amine', phone: '0555123456', wilayaId: 16, items: [{ productId: 1, qty: 1 }] };
  const ok = (over: object) => OrderInput.safeParse({ ...base, ...over }).success;
  assert.equal(ok({}), true);
  assert.equal(ok({ customerName: s(L.customerNameMin) }), true);
  assert.equal(ok({ customerName: s(L.customerNameMin - 1) }), false);
  assert.equal(ok({ customerName: s(L.customerNameMax) }), true);
  assert.equal(ok({ customerName: s(L.customerNameMax + 1) }), false);
  assert.equal(ok({ phone: digits(L.phoneMin) }), true);
  assert.equal(ok({ phone: digits(L.phoneMin - 1) }), false);
  assert.equal(ok({ phone: digits(L.phoneMax) }), true);
  assert.equal(ok({ phone: digits(L.phoneMax + 1) }), false);
  assert.equal(ok({ phone2: digits(L.phoneMax) }), true);
  assert.equal(ok({ phone2: digits(L.phoneMax + 1) }), false);
  assert.equal(ok({ commune: s(L.communeMax) }), true);
  assert.equal(ok({ commune: s(L.communeMax + 1) }), false);
  assert.equal(ok({ address: s(L.addressMax) }), true);
  assert.equal(ok({ address: s(L.addressMax + 1) }), false);
});

test('editing an order (UpdateInput, the Confirmation order panel): same limits', () => {
  const ok = (over: object) => UpdateInput.safeParse({ id: 1, ...over }).success;
  assert.equal(ok({ customerName: s(L.customerNameMax) }), true);
  assert.equal(ok({ customerName: s(L.customerNameMax + 1) }), false);
  assert.equal(ok({ phone: digits(L.phoneMax) }), true);
  assert.equal(ok({ phone: digits(L.phoneMax + 1) }), false);
  assert.equal(ok({ phone2: digits(L.phoneMax + 1) }), false);
  assert.equal(ok({ address: s(L.addressMax) }), true);
  assert.equal(ok({ address: s(L.addressMax + 1) }), false);
});

test('a status (ConfInput, confirmation.setTry): the note and the try number', () => {
  const conf = (over: object) => ConfInput.safeParse({ ids: [1], status: 'confirmed', ...over }).success;
  assert.equal(conf({ note: s(L.statusNoteMax) }), true);
  assert.equal(conf({ note: s(L.statusNoteMax + 1) }), false);
  assert.equal(conf({ status: 'no_answer', tryN: L.tryMax }), true);
  assert.equal(conf({ status: 'no_answer', tryN: L.tryMax + 1 }), false);
  const setTry = confirmationProcs['confirmation.setTry'].input;
  assert.equal(setTry.safeParse({ ids: [1], n: L.tryMax, note: s(L.statusNoteMax) }).success, true);
  assert.equal(setTry.safeParse({ ids: [1], n: L.tryMax + 1 }).success, false);
  assert.equal(setTry.safeParse({ ids: [1], n: 1, note: s(L.statusNoteMax + 1) }).success, false);
});
