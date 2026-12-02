// C-06f2b2b2b2b2b4b1: the limits of the control room's « Réglages » (trial and grace days, how shops pay, the payment
// alert on WhatsApp, the message to every shop, sign-ups, reminders, the referral reward, the receipts' header, the
// terms page, the Google / Facebook ids, Pilotix Pro's price) live once in `@pilotix/shared › PLATFORM_SETTINGS_LIMITS`
// (stores per person: `PLATFORM_SHOP_LIMITS`); the server (`platform/procs.ts › p.settings.save`,
// `platform/shops.ts › cleanPayAlert`) and the page (`web/pages/platform/Settings.tsx`) read them. Same limits as before.
import test from 'node:test';
import assert from 'node:assert/strict';
import { PLATFORM_SETTINGS_LIMITS, PLATFORM_SHOP_LIMITS } from '@pilotix/shared';
import { PLATFORM_REGISTRY } from '../index';
import { cleanPayAlert } from '../platform/shops';

const s = (n: number) => 'a'.repeat(n);
const L = PLATFORM_SETTINGS_LIMITS;
const save = (input: unknown) => (PLATFORM_REGISTRY as any)['p.settings.save'].input.safeParse(input).success as boolean;

test('PLATFORM_SETTINGS_LIMITS keeps the limits the server always had', () => {
  assert.deepEqual(JSON.parse(JSON.stringify(PLATFORM_SETTINGS_LIMITS)), {
    trialDaysMax: 90,
    graceDaysMax: 30,
    trialPlanCodeMax: 60,
    payTextMax: 1500,
    payPhoneMax: 40,
    alertNumbersMax: 10,
    alertNumberMax: 30,
    alertTemplateMax: 120,
    alertLangMin: 2,
    alertLangMax: 12,
    noticeMax: 400,
    reminderDaysMin: 1,
    reminderDaysMax: 30,
    referralMonthsMax: 12,
    companyNameMax: 120,
    companyAddressMax: 300,
    companyPhoneMax: 40,
    companyEmailMax: 200,
    companyTaxIdMax: 80,
    legalMax: 30000,
    googleClientIdMax: 200,
    facebookAppIdMax: 40,
    proPriceMax: 1000000,
  });
  assert.deepEqual([PLATFORM_SHOP_LIMITS.maxStoresMin, PLATFORM_SHOP_LIMITS.maxStoresMax], [1, 100]);
});

test('p.settings.save: trial, sign-ups, reminders, referral and Pro stop at their edges', () => {
  const trial = (over: Record<string, unknown>) => save({ trial: { days: 14, graceDays: 3, planCode: 'pro', ...over } });
  assert.deepEqual([trial({ days: -1 }), trial({ days: 0 }), trial({ days: 90 }), trial({ days: 91 })], [false, true, true, false]);
  assert.deepEqual([trial({ graceDays: -1 }), trial({ graceDays: 30 }), trial({ graceDays: 31 })], [false, true, false]);
  assert.deepEqual([trial({ planCode: s(60) }), trial({ planCode: s(61) })], [true, false]);
  const signup = (n: number) => save({ signup: { open: true, maxStores: n } });
  assert.deepEqual([signup(0), signup(1), signup(100), signup(101)], [false, true, true, false]);
  const rem = (n: number) => save({ reminders: { on: true, daysBefore: n } });
  assert.deepEqual([rem(0), rem(1), rem(30), rem(31)], [false, true, true, false]);
  const ref = (n: number) => save({ referral: { on: true, months: n } });
  assert.deepEqual([ref(-1), ref(0), ref(12), ref(13)], [false, true, true, false]);
  const pro = (n: number) => save({ pro: { on: true, price: n } });
  assert.deepEqual([pro(-1), pro(0), pro(1_000_000), pro(1_000_001)], [false, true, true, false]);
});

test('p.settings.save: texts stop at their edges', () => {
  const pay = (over: Record<string, unknown>) => save({ payment: { text: '', phone: '', whatsapp: '', ...over } });
  assert.deepEqual([pay({ text: s(1500) }), pay({ text: s(1501) })], [true, false]);
  assert.deepEqual([pay({ phone: s(40) }), pay({ phone: s(41) }), pay({ whatsapp: s(40) }), pay({ whatsapp: s(41) })], [true, false, true, false]);
  const notice = (k: number) => save({ notice: { text: s(k), tone: 'info', until: null } });
  assert.deepEqual([notice(400), notice(401)], [true, false]);
  const co = (over: Record<string, unknown>) => save({ company: { name: '', address: '', phone: '', email: '', taxId: '', ...over } });
  assert.deepEqual([co({ name: s(120) }), co({ name: s(121) }), co({ nameAr: s(120) }), co({ nameAr: s(121) })], [true, false, true, false]);
  assert.deepEqual([co({ address: s(300) }), co({ address: s(301) }), co({ phone: s(40) }), co({ phone: s(41) })], [true, false, true, false]);
  assert.deepEqual([co({ email: s(200) }), co({ email: s(201) }), co({ taxId: s(80) }), co({ taxId: s(81) })], [true, false, true, false]);
  const legal = (k: number) => save({ legal: { text: s(k) } });
  assert.deepEqual([legal(30_000), legal(30_001)], [true, false]);
  const social = (over: Record<string, unknown>) => save({ social: { googleClientId: '', facebookAppId: '', ...over } });
  const g = (n: number) => s(n - '.apps.googleusercontent.com'.length) + '.apps.googleusercontent.com';
  assert.deepEqual([social({ googleClientId: g(200) }), social({ googleClientId: g(201) })], [true, false]);
  assert.deepEqual([social({ facebookAppId: '1'.repeat(40) }), social({ facebookAppId: '1'.repeat(41) })], [true, false]);
});

test('the payment alert: numbers, template and language stop at their edges (schema and cleanPayAlert)', () => {
  const alert = (over: Record<string, unknown>) => save({ payment: { text: '', phone: '', whatsapp: '', alert: { numbers: [], template: 'pilotix_paiement', lang: 'fr', ...over } } });
  assert.deepEqual([alert({ numbers: Array(10).fill('0550123456') }), alert({ numbers: Array(11).fill('0550123456') })], [true, false]);
  assert.deepEqual([alert({ numbers: [s(30)] }), alert({ numbers: [s(31)] })], [true, false]);
  assert.deepEqual([alert({ template: '' }), alert({ template: s(120) }), alert({ template: s(121) }), alert({ template: 'Abc' })], [false, true, false, false]);
  assert.deepEqual([alert({ lang: 'f' }), alert({ lang: 'fr' }), alert({ lang: s(12) }), alert({ lang: s(13) })], [false, true, true, false]);

  const twelve = Array.from({ length: 12 }, (_, i) => `05501234${String(i).padStart(2, '0')}`);
  assert.equal(cleanPayAlert({ numbers: twelve }).numbers.length, L.alertNumbersMax);
  assert.equal(cleanPayAlert({ template: s(120) }).template, s(120));
  assert.notEqual(cleanPayAlert({ template: s(121) }).template, s(121));
  assert.equal(cleanPayAlert({ lang: s(12) }).lang, s(12));
  assert.notEqual(cleanPayAlert({ lang: s(13) }).lang, s(13));
  assert.notEqual(cleanPayAlert({ lang: 'f' }).lang, 'f');
});
