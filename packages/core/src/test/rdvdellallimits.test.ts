// C-06f2b2b2a: the limits of what people type in Rendez-vous (a session's title, city, place, seats and note, a
// booking's name and note) and in Messages › Réglages (Dellal) and the « Corriger la darija » box live once in
// `@pilotix/shared › RDV_LIMITS` / `DELLAL_LIMITS`; the server schemas (rdv.ts, dellal.ts, cm.ts) and the Rendez-vous /
// Messages pages read them. Same limits as before the move.
import test from 'node:test';
import assert from 'node:assert/strict';
import { DELLAL_LIMITS, RDV_LIMITS } from '@pilotix/shared';
import { rdvProcs } from '../modules/rdv';
import { dellalProcs } from '../modules/dellal';
import { cmProcs } from '../modules/cm';

const R = RDV_LIMITS;
const D = DELLAL_LIMITS;
const s = (n: number) => 'a'.repeat(n);

test('RDV_LIMITS and DELLAL_LIMITS keep the limits the server always had', () => {
  assert.deepEqual(JSON.parse(JSON.stringify(RDV_LIMITS)), {
    sessionTitleMax: 120,
    sessionCityMax: 60,
    sessionPlaceMax: 200,
    sessionSeatsMax: 5000,
    sessionNoteMax: 500,
    bookingNameMax: 80,
    bookingNoteMax: 1000,
  });
  assert.deepEqual(JSON.parse(JSON.stringify(DELLAL_LIMITS)), {
    nameMax: 40,
    toneMax: 400,
    languagesMax: 200,
    notesMax: 6000,
    handoffTopicsMax: 2000,
    servicePhoneMax: 40,
    darijaMax: 4000,
    lahjaFixMax: 2000,
  });
});

test('a session (rdv.sessionSave): title, city, place, seats and note at each edge', () => {
  const base = { title: 'Formation', city: 'Alger', place: 'Salle 1', date: '2026-12-05', start: '09:00', end: '', seats: 10, price: 0, note: '', open: true };
  const ok = (over: object) => rdvProcs['rdv.sessionSave'].input.safeParse({ ...base, ...over }).success;
  assert.equal(ok({}), true);
  for (const [k, max] of [
    ['title', R.sessionTitleMax],
    ['city', R.sessionCityMax],
    ['place', R.sessionPlaceMax],
    ['note', R.sessionNoteMax],
  ] as const) {
    assert.equal(ok({ [k]: s(max) }), true, k);
    assert.equal(ok({ [k]: s(max + 1) }), false, k);
  }
  assert.equal(ok({ seats: R.sessionSeatsMax }), true);
  assert.equal(ok({ seats: R.sessionSeatsMax + 1 }), false);
  assert.equal(ok({ seats: 0 }), false);
});

test('a booking note (rdv.set, rdv.add); the booking name and phone accepted as before', () => {
  const set = (note: string) => rdvProcs['rdv.set'].input.safeParse({ id: 1, action: 'note', note }).success;
  const add = (over: object) => rdvProcs['rdv.add'].input.safeParse({ sessionId: 1, name: 'Amine', phone: '0550123456', seats: 1, confirmed: false, ...over }).success;
  assert.equal(set(s(R.bookingNoteMax)), true);
  assert.equal(set(s(R.bookingNoteMax + 1)), false);
  assert.equal(add({ note: s(R.bookingNoteMax) }), true);
  assert.equal(add({ note: s(R.bookingNoteMax + 1) }), false);
  // not moved (docs/duplication.md §8): the schema still takes a name of 120 (kept cut to RDV_LIMITS.bookingNameMax) and a phone of 30
  assert.equal(add({ name: s(120) }), true);
  assert.equal(add({ name: s(121) }), false);
  assert.equal(add({ phone: '0'.repeat(30) }), true);
  assert.equal(add({ phone: '0'.repeat(31) }), false);
});

test('Dellal settings (dellal.settings.save): every typed field at its edge', () => {
  const shape = dellalProcs['dellal.settings.save'].input.shape;
  for (const [k, max] of [
    ['name', D.nameMax],
    ['tone', D.toneMax],
    ['languages', D.languagesMax],
    ['notes', D.notesMax],
    ['handoffTopics', D.handoffTopicsMax],
    ['darijaPrefer', D.darijaMax],
    ['darijaAvoid', D.darijaMax],
  ] as const) {
    assert.equal(shape[k].safeParse(s(max)).success, true, k);
    assert.equal(shape[k].safeParse(s(max + 1)).success, false, k);
  }
  assert.equal(shape.servicePhone.safeParse('0'.repeat(D.servicePhoneMax)).success, true);
  assert.equal(shape.servicePhone.safeParse('0'.repeat(D.servicePhoneMax + 1)).success, false);
  assert.equal(shape.name.safeParse('a').success, false);
});

test('a corrected message (dellal.lahja.add, cm.lahja.add, cm.lahja.test)', () => {
  const cases: ((after: string) => boolean)[] = [
    (after) => dellalProcs['dellal.lahja.add'].input.safeParse({ messageId: 1, after }).success,
    (after) => cmProcs['cm.lahja.add'].input.safeParse({ id: 1, which: 'public', after }).success,
    (after) => cmProcs['cm.lahja.test'].input.safeParse({ testId: 1, which: 'private', after }).success,
  ];
  for (const ok of cases) {
    assert.equal(ok(s(D.lahjaFixMax)), true);
    assert.equal(ok(s(D.lahjaFixMax + 1)), false);
    assert.equal(ok(' '), false);
  }
});
