// C-06f2b2b2b2b2b4a: the limits of the control room's shop screens (a new store, its owner, a payment, a store's notes,
// suspend / archive, a cancelled payment, a refused « J'ai payé », a plan, the Pilotix staff) live once in
// `@pilotix/shared › PLATFORM_SHOP_LIMITS` (and `ACCOUNT_LIMITS` for names, e-mails, phones, a store's name and web
// address); the server schemas (platform/procs.ts) and the pages (platform/Shops, ShopDetail, OwnerModal, Plans,
// Agencies, Staff, Payments) read them. Same limits as before the move.
import test from 'node:test';
import assert from 'node:assert/strict';
import { ACCOUNT_LIMITS, PLATFORM_SHOP_LIMITS } from '@pilotix/shared';
import { PLATFORM_REGISTRY } from '../index';

const s = (n: number) => 'a'.repeat(n);
const L = PLATFORM_SHOP_LIMITS;
const A = ACCOUNT_LIMITS;
const ok = (name: string, input: unknown) => (PLATFORM_REGISTRY as any)[name].input.safeParse(input).success as boolean;

test('PLATFORM_SHOP_LIMITS keeps the limits the server always had', () => {
  assert.deepEqual(JSON.parse(JSON.stringify(PLATFORM_SHOP_LIMITS)), {
    cityMax: 60,
    trialDaysMax: 90,
    createNotesMax: 2000,
    shopNotesMax: 5000,
    payMonthsMin: 1,
    payMonthsMax: 36,
    payReferenceMax: 120,
    payNoteMax: 500,
    statusReasonMax: 300,
    voidReasonMax: 300,
    claimRefuseMax: 200,
    maxStoresMin: 1,
    maxStoresMax: 100,
    planNameMin: 2,
    planNameMax: 40,
    planDescriptionMax: 400,
  });
  // the account limits these screens share with sign-up
  assert.deepEqual([A.nameMin, A.nameMax, A.emailMax, A.phoneMax, A.storeNameMin, A.storeNameMax, A.slugMax], [2, 80, 200, 30, 2, 80, 40]);
});

test('p.shops.create: every field stops at its edge', () => {
  const base = { name: 'Boutique', ownerName: 'Amine', ownerEmail: 'a@b.dz', planId: 1, trialDays: 14 };
  const c = (over: Record<string, unknown>) => ok('p.shops.create', { ...base, ...over });
  assert.equal(c({}), true);
  assert.deepEqual([c({ name: s(A.storeNameMin - 1) }), c({ name: s(A.storeNameMax) }), c({ name: s(A.storeNameMax + 1) })], [false, true, false]);
  assert.deepEqual([c({ slug: s(A.slugMax) }), c({ slug: s(A.slugMax + 1) })], [true, false]);
  assert.deepEqual([c({ ownerName: s(A.nameMin - 1) }), c({ ownerName: s(A.nameMax) }), c({ ownerName: s(A.nameMax + 1) })], [false, true, false]);
  const mail = (n: number) => s(n - 5) + '@b.dz';
  assert.deepEqual([c({ ownerEmail: mail(A.emailMax) }), c({ ownerEmail: mail(A.emailMax + 1) })], [true, false]);
  assert.deepEqual([c({ ownerPhone: s(A.phoneMax) }), c({ ownerPhone: s(A.phoneMax + 1) })], [true, false]);
  assert.deepEqual([c({ city: s(L.cityMax) }), c({ city: s(L.cityMax + 1) })], [true, false]);
  assert.deepEqual([c({ trialDays: -1 }), c({ trialDays: 0 }), c({ trialDays: L.trialDaysMax }), c({ trialDays: L.trialDaysMax + 1 })], [false, true, true, false]);
  assert.deepEqual([c({ notes: s(L.createNotesMax) }), c({ notes: s(L.createNotesMax + 1) })], [true, false]);
});

test('p.shops.update, setOwner, notes, setStatus: their edges', () => {
  const u = (over: Record<string, unknown>) => ok('p.shops.update', { id: 1, ...over });
  assert.deepEqual([u({ name: s(A.storeNameMax) }), u({ name: s(A.storeNameMax + 1) })], [true, false]);
  assert.deepEqual([u({ ownerEmail: s(A.emailMax) }), u({ ownerEmail: s(A.emailMax + 1) })], [true, false]);
  assert.deepEqual([u({ city: s(L.cityMax) }), u({ city: s(L.cityMax + 1) })], [true, false]);
  assert.deepEqual(
    [u({ ownerMaxStores: L.maxStoresMin - 1 }), u({ ownerMaxStores: L.maxStoresMin }), u({ ownerMaxStores: L.maxStoresMax }), u({ ownerMaxStores: L.maxStoresMax + 1 })],
    [false, true, true, false],
  );
  const o = (over: Record<string, unknown>) => ok('p.shops.setOwner', { id: 1, email: 'a@b.dz', ...over });
  assert.deepEqual([o({ email: s(A.emailMax) }), o({ email: s(A.emailMax + 1) })], [true, false]);
  assert.deepEqual([o({ name: s(A.nameMax) }), o({ name: s(A.nameMax + 1) })], [true, false]);
  assert.deepEqual([o({ phone: s(A.phoneMax) }), o({ phone: s(A.phoneMax + 1) })], [true, false]);
  const n = (k: number) => ok('p.shops.notes', { id: 1, notes: s(k) });
  assert.deepEqual([n(L.shopNotesMax), n(L.shopNotesMax + 1)], [true, false]);
  const st = (k: number) => ok('p.shops.setStatus', { id: 1, status: 'suspended', reason: s(k) });
  assert.deepEqual([st(L.statusReasonMax), st(L.statusReasonMax + 1)], [true, false]);
});

test('payments, Pro and « J’ai payé »: their edges', () => {
  const add = (over: Record<string, unknown>) => ok('p.payments.add', { shopId: 1, amount: 1000, method: 'ccp', months: 1, ...over });
  assert.deepEqual(
    [add({ months: L.payMonthsMin - 1 }), add({ months: L.payMonthsMin }), add({ months: L.payMonthsMax }), add({ months: L.payMonthsMax + 1 })],
    [false, true, true, false],
  );
  assert.deepEqual([add({ reference: s(L.payReferenceMax) }), add({ reference: s(L.payReferenceMax + 1) })], [true, false]);
  assert.deepEqual([add({ note: s(L.payNoteMax) }), add({ note: s(L.payNoteMax + 1) })], [true, false]);
  const pro = (over: Record<string, unknown>) => ok('p.pro.activate', { id: 1, amount: 1000, method: 'ccp', months: 1, ...over });
  assert.deepEqual([pro({ months: L.payMonthsMax }), pro({ months: L.payMonthsMax + 1 })], [true, false]);
  assert.deepEqual([pro({ note: s(L.payNoteMax) }), pro({ note: s(L.payNoteMax + 1) })], [true, false]);
  const v = (k: number) => ok('p.payments.void', { id: 1, reason: s(k) });
  assert.deepEqual([v(1), v(2), v(L.voidReasonMax), v(L.voidReasonMax + 1)], [false, true, true, false]);
  const r = (k: number) => ok('p.claims.refuse', { id: 1, reason: s(k) });
  assert.deepEqual([r(L.claimRefuseMax), r(L.claimRefuseMax + 1)], [true, false]);
});

test('p.plans.save and p.staff.save: their edges', () => {
  const plan = (over: Record<string, unknown>) => ok('p.plans.save', { name: 'Pro', priceMonth: 0, features: [], public: true, active: true, ...over });
  assert.deepEqual([plan({ name: s(L.planNameMin - 1) }), plan({ name: s(L.planNameMax) }), plan({ name: s(L.planNameMax + 1) })], [false, true, false]);
  assert.deepEqual([plan({ maxStores: L.maxStoresMin - 1 }), plan({ maxStores: L.maxStoresMax }), plan({ maxStores: L.maxStoresMax + 1 })], [false, true, false]);
  assert.deepEqual([plan({ description: s(L.planDescriptionMax) }), plan({ description: s(L.planDescriptionMax + 1) })], [true, false]);
  const staff = (over: Record<string, unknown>) => ok('p.staff.save', { name: 'Sara', email: 'a@b.dz', role: 'support', active: true, ...over });
  assert.deepEqual([staff({ name: s(A.nameMin - 1) }), staff({ name: s(A.nameMax) }), staff({ name: s(A.nameMax + 1) })], [false, true, false]);
  const mail = (n: number) => s(n - 5) + '@b.dz';
  assert.deepEqual([staff({ email: mail(A.emailMax) }), staff({ email: mail(A.emailMax + 1) })], [true, false]);
});
