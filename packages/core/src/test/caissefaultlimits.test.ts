// C-06f2b2b: the limits of what people type in Caisse / Paie (a caisse's name, a move's note, a pay note) and in Fautes
// (a reported fault's answers and note, a contest note) live once in `@pilotix/shared › CAISSE_LIMITS` / `FAULT_LIMITS`;
// the server schemas (caisses.ts, pay.ts, faults.ts) and the Caisse / Fautes pages read them. `depot.recount` reads
// `DEPOT_LIMITS.qtyMax`. Same limits as before the move.
import test from 'node:test';
import assert from 'node:assert/strict';
import { CAISSE_LIMITS, DEPOT_LIMITS, FAULT_LIMITS, FAULT_REASONS } from '@pilotix/shared';
import { caissesProcs } from '../modules/caisses';
import { payProcs } from '../modules/pay';
import { faultsProcs } from '../modules/faults';

const C = CAISSE_LIMITS;
const F = FAULT_LIMITS;
const s = (n: number) => 'a'.repeat(n);

test('CAISSE_LIMITS and FAULT_LIMITS keep the limits the server always had', () => {
  assert.deepEqual(JSON.parse(JSON.stringify(CAISSE_LIMITS)), { nameMax: 60, moveNoteMax: 300, payNoteMax: 300 });
  assert.deepEqual(JSON.parse(JSON.stringify(FAULT_LIMITS)), { variantMax: 120, qtyMax: 999, noteMax: 1000, contestNoteMax: 500 });
  assert.equal(DEPOT_LIMITS.qtyMax, 1_000_000);
});

test('a caisse name (caisse.create, caisse.rename) at each edge', () => {
  const create = (name: string) => caissesProcs['caisse.create'].input.safeParse({ name }).success;
  const rename = (name: string) => caissesProcs['caisse.rename'].input.safeParse({ key: 'c1', name }).success;
  for (const ok of [create, rename]) {
    assert.equal(ok(s(C.nameMax)), true);
    assert.equal(ok(s(C.nameMax + 1)), false);
    assert.equal(ok('a'), false);
  }
});

test('the note of a caisse move (caisse.add, caisse.transfer)', () => {
  const add = (note: string) => caissesProcs['caisse.add'].input.safeParse({ caisse: 'main', kind: 'expense', amount: 1, note }).success;
  const tr = (note: string) => caissesProcs['caisse.transfer'].input.safeParse({ from: 'main', to: 'bank', amount: 1, note }).success;
  for (const ok of [add, tr]) {
    assert.equal(ok(s(C.moveNoteMax)), true);
    assert.equal(ok(s(C.moveNoteMax + 1)), false);
  }
});

test('a pay note (pay.ask, pay.answer) and a refusal reason (pay.refuse)', () => {
  const cases: ((t: string) => boolean)[] = [
    (note) => payProcs['pay.ask'].input.safeParse({ amount: 1, note }).success,
    (note) => payProcs['pay.answer'].input.safeParse({ paymentId: 1, received: false, note }).success,
    (reason) => payProcs['pay.refuse'].input.safeParse({ requestId: 1, reason }).success,
  ];
  for (const ok of cases) {
    assert.equal(ok(s(C.payNoteMax)), true);
    assert.equal(ok(s(C.payNoteMax + 1)), false);
  }
});

test('a reported fault (faults.report): variant, quantity and note', () => {
  const ok = (answers: object, over: object = {}) =>
    faultsProcs['faults.report'].input.safeParse({ orderId: 1, moment: 'return', reason: FAULT_REASONS[0], answers, ...over }).success;
  assert.equal(ok({}), true);
  assert.equal(ok({ variant: s(F.variantMax) }), true);
  assert.equal(ok({ variant: s(F.variantMax + 1) }), false);
  assert.equal(ok({ qty: F.qtyMax }), true);
  assert.equal(ok({ qty: F.qtyMax + 1 }), false);
  assert.equal(String(F.qtyMax).length, 3, 'the web box takes 3 digits');
  assert.equal(ok({}, { note: s(F.noteMax) }), true);
  assert.equal(ok({}, { note: s(F.noteMax + 1) }), false);
});

test('a contested fault (faults.contest) and a depot recount (depot.recount)', () => {
  const contest = (note: string) => faultsProcs['faults.contest'].input.safeParse({ id: 1, note }).success;
  assert.equal(contest(s(F.contestNoteMax)), true);
  assert.equal(contest(s(F.contestNoteMax + 1)), false);
  const recount = (counted: number) => faultsProcs['depot.recount'].input.safeParse({ id: 1, counted }).success;
  assert.equal(recount(DEPOT_LIMITS.qtyMax), true);
  assert.equal(recount(DEPOT_LIMITS.qtyMax + 1), false);
});
