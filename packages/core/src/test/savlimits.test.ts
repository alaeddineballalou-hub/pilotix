// C-06f2b2b2b1: the limits of what people type in SAV (a new ticket's details, « Réglé au téléphone »'s note, why the
// customer is not satisfied, a ticket's note, the exchange's note) and the SAV phone of SAV › Réglages live once in
// `@pilotix/shared › SAV_LIMITS`; the server schemas (sav.ts, admin.ts) and the SAV pages read them. Same limits as before
// the move.
import test from 'node:test';
import assert from 'node:assert/strict';
import { SAV_LIMITS } from '@pilotix/shared';
import { savProcs } from '../modules/sav';
import { adminProcs } from '../modules/admin';

const L = SAV_LIMITS;
const s = (n: number) => 'a'.repeat(n);

test('SAV_LIMITS keeps the limits the server always had', () => {
  assert.deepEqual(JSON.parse(JSON.stringify(SAV_LIMITS)), {
    detailsMax: 2000,
    settleNoteMax: 1000,
    satisfactionNoteMax: 1000,
    noteMax: 2000,
    exchangeNoteMax: 1000,
    savPhoneMax: 40,
  });
});

test('a new ticket (sav.create): details, and the settle note and satisfaction note when settled during the call', () => {
  const ok = (over: object) => savProcs['sav.create'].input.safeParse({ type: 'defect', details: 'cassé', ...over }).success;
  assert.equal(ok({}), true);
  assert.equal(ok({ details: s(L.detailsMax) }), true);
  assert.equal(ok({ details: s(L.detailsMax + 1) }), false);
  const settle = (over: object) => ok({ settle: { reason: 'explain', note: '', satisfaction: 3, satisfactionNote: '', ...over } });
  assert.equal(settle({ note: s(L.settleNoteMax) }), true);
  assert.equal(settle({ note: s(L.settleNoteMax + 1) }), false);
  assert.equal(settle({ satisfactionNote: s(L.satisfactionNoteMax) }), true);
  assert.equal(settle({ satisfactionNote: s(L.satisfactionNoteMax + 1) }), false);
});

test('« Réglé au téléphone » (sav.settle) and the satisfaction call (sav.rate)', () => {
  const settle = (over: object) => savProcs['sav.settle'].input.safeParse({ id: 1, reason: 'gesture', note: '', satisfaction: 4, satisfactionNote: '', ...over }).success;
  assert.equal(settle({ note: s(L.settleNoteMax) }), true);
  assert.equal(settle({ note: s(L.settleNoteMax + 1) }), false);
  assert.equal(settle({ satisfaction: 1, satisfactionNote: s(L.satisfactionNoteMax) }), true);
  assert.equal(settle({ satisfaction: 1, satisfactionNote: s(L.satisfactionNoteMax + 1) }), false);
  const rate = (note: string) => savProcs['sav.rate'].input.safeParse({ id: 1, satisfaction: 2, satisfactionNote: note }).success;
  assert.equal(rate(s(L.satisfactionNoteMax)), true);
  assert.equal(rate(s(L.satisfactionNoteMax + 1)), false);
});

test('a ticket note (sav.update) and the exchange note (sav.exchange)', () => {
  const upd = (note: string) => savProcs['sav.update'].input.safeParse({ id: 1, note }).success;
  assert.equal(upd(s(L.noteMax)), true);
  assert.equal(upd(s(L.noteMax + 1)), false);
  const ex = (note: string) => savProcs['sav.exchange'].input.safeParse({ id: 1, kind: 'same', lines: [{ itemId: 1, qty: 1 }], note }).success;
  assert.equal(ex(s(L.exchangeNoteMax)), true);
  assert.equal(ex(s(L.exchangeNoteMax + 1)), false);
});

test('the SAV phone (admin.shop.save, admin.shop.patch)', () => {
  const save = (savPhone: string) => adminProcs['admin.shop.save'].input.safeParse({ name: 'Boutique', fromWilayaId: 16, defaultCompanyId: null, savPhone }).success;
  const patch = (savPhone: string) => adminProcs['admin.shop.patch'].input.safeParse({ savPhone }).success;
  for (const f of [save, patch]) {
    assert.equal(f(s(L.savPhoneMax)), true);
    assert.equal(f(s(L.savPhoneMax + 1)), false);
  }
});
