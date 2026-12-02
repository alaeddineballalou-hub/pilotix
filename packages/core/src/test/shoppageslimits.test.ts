// C-06f2b2b2b2b2b5: the limits of the shop's other pages (Aide, Pilotix Pro, Parrainage and promo codes, an agency's
// alerts, « J'ai payé », the social planner, the clients import's source) live once in `@pilotix/shared › SHOP_PAGES_LIMITS`; names, phones,
// passwords and a store's name read `ACCOUNT_LIMITS`. The server and the pages read them. Same limits as before.
import test from 'node:test';
import assert from 'node:assert/strict';
import { ACCOUNT_LIMITS, SHOP_PAGES_LIMITS } from '@pilotix/shared';
import { REGISTRY } from '../index';
import { SupportNew } from '../platform/support';
import { PromoInput } from '../modules/promo';
import { PLAN_LIMITS } from '../modules/cmplan';

const s = (n: number) => 'a'.repeat(n);
const ok = (proc: string, input: unknown) => (REGISTRY as any)[proc].input.safeParse(input).success as boolean;

test('SHOP_PAGES_LIMITS keeps the limits the server always had', () => {
  assert.deepEqual(JSON.parse(JSON.stringify(SHOP_PAGES_LIMITS)), {
    supportSubjectMin: 2,
    supportSubjectMax: 120,
    proCityMax: 60,
    proBioMax: 300,
    referralMonthsMax: 24,
    promoValueMin: 1,
    promoValueMax: 1_000_000,
    promoPctMax: 90,
    promoDaysMin: 1,
    promoDaysMax: 365,
    promoPrefixMax: 4,
    promoWordMin: 2,
    promoWordMax: 12,
    alertThresholdMin: 1,
    alertThresholdMax: 100_000,
    importSourceMax: 120,
    claimReferenceMax: 120,
    socialIdeaMax: 500,
    socialFirstCommentMax: 500,
    socialReviewNoteMax: 300,
  });
  assert.equal(PLAN_LIMITS.firstComment, 500);
  assert.deepEqual([ACCOUNT_LIMITS.nameMin, ACCOUNT_LIMITS.nameMax, ACCOUNT_LIMITS.phoneMax, ACCOUNT_LIMITS.passwordMin, ACCOUNT_LIMITS.passwordMax], [2, 80, 30, 8, 200]);
  assert.deepEqual([ACCOUNT_LIMITS.storeNameMin, ACCOUNT_LIMITS.storeNameMax], [2, 80]);
});

test('Aide: a new question stops at its edges', () => {
  const nw = (subject: string) => SupportNew.safeParse({ subject, body: 'Bonjour' }).success;
  assert.deepEqual([nw('a'), nw(s(2)), nw(s(120)), nw(s(121))], [false, true, true, false]);
});

test('profile, password, invite, store name and Pro stop at their edges', () => {
  const me = (over: Record<string, unknown>) => ok('me.update', { name: 'Ali', ...over });
  assert.deepEqual([me({ name: 'a' }), me({ name: s(2) }), me({ name: s(80) }), me({ name: s(81) })], [false, true, true, false]);
  assert.deepEqual([me({ phone: s(30) }), me({ phone: s(31) })], [true, false]);
  const pw = (n: number) => ok('me.password', { current: 'x', next: s(n) });
  assert.deepEqual([pw(7), pw(8), pw(200), pw(201)], [false, true, true, false]);
  const inv = (n: number) => ok('me.invite', { name: s(n), email: 'a@b.dz' });
  assert.deepEqual([inv(1), inv(2), inv(80), inv(81)], [false, true, true, false]);
  const shop = (n: number) => ok('boutiques.save', { id: 0, name: s(n) });
  assert.deepEqual([shop(1), shop(2), shop(80), shop(81)], [false, true, true, false]);
  const pro = (over: Record<string, unknown>) => ok('agency.pro.save', { niches: [], platforms: ['facebook'], city: '', bio: '', visible: true, ...over });
  assert.deepEqual([pro({ city: s(60) }), pro({ city: s(61) }), pro({ bio: s(300) }), pro({ bio: s(301) })], [true, false, true, false]);
});

test('Parrainage and promo codes stop at their edges', () => {
  const rules = (months: number) => ok('referral.rules', { cash: 0, months });
  assert.deepEqual([rules(-1), rules(0), rules(24), rules(25)], [false, true, true, false]);
  const txt = { darija: '{code}', fr: '{code}', ar: '{code}' };
  const promo = (over: Record<string, unknown>) =>
    PromoInput.safeParse({ enabled: true, prefix: '', kind: 'da', value: 100, minOrder: 0, days: 90, lang: 'darija', message: txt, follow: txt, word: 'OK', ...over }).success;
  assert.deepEqual([promo({ value: 0 }), promo({ value: 1 }), promo({ value: 1_000_000 }), promo({ value: 1_000_001 })], [false, true, true, false]);
  assert.deepEqual([promo({ days: 0 }), promo({ days: 1 }), promo({ days: 365 }), promo({ days: 366 })], [false, true, true, false]);
  assert.deepEqual([promo({ prefix: '' }), promo({ prefix: 'AB12' }), promo({ prefix: 'AB123' }), promo({ prefix: 'A-1' })], [true, true, false, false]);
  assert.deepEqual([promo({ word: 'A' }), promo({ word: 'AB' }), promo({ word: s(12) }), promo({ word: s(13) }), promo({ word: 'A B' })], [false, true, true, false, false]);
});

test("an agency's alert, « J'ai payé » and the social planner stop at their edges", () => {
  const kpi = (threshold: number) => ok('agency.notify.set', { kpis: { order: { threshold, roles: ['admin'] } } });
  assert.deepEqual([kpi(0), kpi(1), kpi(100_000), kpi(100_001)], [false, true, true, false]);
  const review = (n: number) => ok('cm.plan.review', { id: 1, approve: false, note: s(n) });
  assert.deepEqual([review(300), review(301)], [true, false]);
  const settings = (n: number) => ok('cm.plan.saveSettings', { slots: [], approval: false, firstComment: { on: true, text: s(n) } });
  assert.deepEqual([settings(500), settings(501)], [true, false]);
  const imp = (n: number) => ok('customers.import', { source: s(n), rows: [{ phone: '0555000000', orders: 0, delivered: 0, returned: 0, fake: 0, cancelled: 0 }] });
  assert.deepEqual([imp(120), imp(121)], [true, false]);
  const idea = (n: number) => ok('cm.plan.caption', { idea: s(n) });
  assert.deepEqual([idea(500), idea(501)], [true, false]);
});
