// C-06f2b1: the limits of what an agent types in Suivi and on the order card live once in `@pilotix/shared ›
// ORDER_LIMITS` (the order's commune / address, the status note, the note saved on its own) and `PARCEL_LIMITS` (what is
// sent to the courier); the server schemas (parcels.ts › ChangeIn, WrongQtyIn, parcel.action; orders.ts › FollowInput,
// OrderNoteInput; suivi.act, suivi.resolve, suivi.stuckDone) and the Suivi / order pages read them. Same limits as
// before the move.
import test from 'node:test';
import assert from 'node:assert/strict';
import { ORDER_LIMITS, PARCEL_LIMITS } from '@pilotix/shared';
import { FollowInput, OrderNoteInput } from '../modules/orders';
import { parcelsProcs } from '../modules/parcels';
import { suiviProcs } from '../modules/suivi';

const L = ORDER_LIMITS;
const P = PARCEL_LIMITS;
const s = (n: number) => 'a'.repeat(n);
const digits = (n: number) => '0'.repeat(n);

test('PARCEL_LIMITS keeps the limits the server always had', () => {
  assert.deepEqual(JSON.parse(JSON.stringify(PARCEL_LIMITS)), {
    changePhoneMax: 30,
    changeNoteMax: 500,
    actionTextMax: 250,
    wrongQtyNoteMax: 500,
  });
});

test('a change request to the courier (parcel.change): commune, address, phones and note at each edge', () => {
  const ok = (over: object) => parcelsProcs['parcel.change'].input.safeParse({ orderId: 1, kind: 'address', ...over }).success;
  assert.equal(ok({ commune: s(L.communeMax) }), true);
  assert.equal(ok({ commune: s(L.communeMax + 1) }), false);
  assert.equal(ok({ address: s(L.addressMax) }), true);
  assert.equal(ok({ address: s(L.addressMax + 1) }), false);
  assert.equal(ok({ kind: 'phone', phone: digits(P.changePhoneMax) }), true);
  assert.equal(ok({ kind: 'phone', phone: digits(P.changePhoneMax + 1) }), false);
  assert.equal(ok({ kind: 'phone', phone2: digits(P.changePhoneMax) }), true);
  assert.equal(ok({ kind: 'phone', phone2: digits(P.changePhoneMax + 1) }), false);
  assert.equal(ok({ note: s(P.changeNoteMax) }), true);
  assert.equal(ok({ note: s(P.changeNoteMax + 1) }), false);
});

test('a parcel action and a wrong-quantity report: the text and the note', () => {
  const act = (text: string) => parcelsProcs['parcel.action'].input.safeParse({ orderId: 1, action: 'note', text }).success;
  assert.equal(act(s(P.actionTextMax)), true);
  assert.equal(act(s(P.actionTextMax + 1)), false);
  const wq = (note: string) => parcelsProcs['parcel.wrongQty'].input.safeParse({ orderId: 1, items: [{ id: 1, qty: 0 }], amount: 0, note }).success;
  assert.equal(wq(s(P.wrongQtyNoteMax)), true);
  assert.equal(wq(s(P.wrongQtyNoteMax + 1)), false);
});

test('a Suivi status (setFollow, suivi.act, suivi.resolve, suivi.stuckDone): the note', () => {
  const cases: [string, (note: string) => boolean][] = [
    ['FollowInput', (note) => FollowInput.safeParse({ ids: [1], status: 'delivered', note }).success],
    ['suivi.act', (note) => suiviProcs['suivi.act'].input.safeParse({ id: 1, action: 'cancel', note }).success],
    ['suivi.resolve', (note) => suiviProcs['suivi.resolve'].input.safeParse({ id: 1, outcome: 'lost', motif: 'x', note }).success],
    ['suivi.stuckDone', (note) => suiviProcs['suivi.stuckDone'].input.safeParse({ id: 1, action: 'relance', note }).success],
  ];
  for (const [name, ok] of cases) {
    assert.equal(ok(s(L.statusNoteMax)), true, name);
    assert.equal(ok(s(L.statusNoteMax + 1)), false, name);
  }
});

test('a note saved on its own (orders.note, sav.orderNote)', () => {
  assert.equal(OrderNoteInput.safeParse({ note: s(L.orderNoteMax) }).success, true);
  assert.equal(OrderNoteInput.safeParse({ note: s(L.orderNoteMax + 1) }).success, false);
});
