// C-06f2b2b2b2b2b2: the limits of the Ads › Pilot screens (a campaign's name, the media count, the ad's main text, the
// Messenger welcome text and questions, a new lead form's name, the AI idea, the daily budget, the age range, the
// owner's guard and a new daily budget from the Hub) live once in `@pilotix/shared › ADS_PILOT_LIMITS`; the server
// schemas (adslaunch.ts, adsmgr.ts, adstree.ts) and the pages (ads/pilot/Launch, Pilote, Hub, Tree) read them. Same
// limits as before the move.
import test from 'node:test';
import assert from 'node:assert/strict';
import { ADS_PILOT_LIMITS } from '@pilotix/shared';
import { adsLaunchProcs, LaunchSpec } from '../modules/adslaunch';
import { adsMgrProcs } from '../modules/adsmgr';
import { adsTreeProcs } from '../modules/adstree';

const s = (n: number) => 'a'.repeat(n);
const L = ADS_PILOT_LIMITS;

test('ADS_PILOT_LIMITS keeps the limits the server always had', () => {
  assert.deepEqual(JSON.parse(JSON.stringify(ADS_PILOT_LIMITS)), {
    campaignNameMax: 200,
    mediaMax: 10,
    primaryTextMax: 2000,
    welcomeTextMax: 300,
    welcomeQuestionMax: 80,
    newFormNameMax: 100,
    ideaMax: 400,
    budgetUsdMin: 1,
    budgetUsdMax: 10000,
    ageMin: 18,
    ageMax: 65,
    maxRaisePctMin: 5,
    maxRaisePctMax: 200,
    yesAboveUsdMin: 1,
    yesAboveUsdMax: 100000,
    dailyUsdMin: 1,
    dailyUsdMax: 100000,
  });
});

test('LaunchSpec: name, media, text, welcome, new form, budget and ages stop at their limit', () => {
  const base = { goal: 'sales', productId: 1, name: 'Pub', text: { primary: 'Salam', headline: '' }, budgetUsd: 5 };
  const ok = (over: object) => LaunchSpec.safeParse({ ...base, ...over }).success;
  assert.equal(ok({}), true);
  // the defaults of the ages are the edges themselves
  const parsed = LaunchSpec.parse(base);
  assert.deepEqual([parsed.ageMin, parsed.ageMax], [L.ageMin, L.ageMax]);
  assert.deepEqual([ok({ name: s(L.campaignNameMax) }), ok({ name: s(L.campaignNameMax + 1) })], [true, false]);
  const media = (n: number) => ok({ mediaIds: Array.from({ length: n }, (_, k) => k + 1) });
  assert.deepEqual([media(L.mediaMax), media(L.mediaMax + 1)], [true, false]);
  const primary = (n: number) => ok({ text: { primary: s(n), headline: '' } });
  assert.deepEqual([primary(L.primaryTextMax), primary(L.primaryTextMax + 1)], [true, false]);
  const welcome = (text: number, q: number) => ok({ welcome: { text: s(text), questions: [s(q)] } });
  assert.deepEqual([welcome(L.welcomeTextMax, 1), welcome(L.welcomeTextMax + 1, 1)], [true, false]);
  assert.deepEqual([welcome(1, L.welcomeQuestionMax), welcome(1, L.welcomeQuestionMax + 1)], [true, false]);
  const form = (n: number) => ok({ newForm: { name: s(n), commune: true, variant: false, privacyUrl: 'https://example.com/p', lang: 'fr' } });
  assert.deepEqual([form(L.newFormNameMax), form(L.newFormNameMax + 1)], [true, false]);
  const budget = (n: number) => ok({ budgetUsd: n });
  assert.deepEqual([budget(L.budgetUsdMin - 0.5), budget(L.budgetUsdMin), budget(L.budgetUsdMax), budget(L.budgetUsdMax + 1)], [false, true, true, false]);
  for (const k of ['ageMin', 'ageMax']) {
    const age = (n: number) => ok({ [k]: n });
    assert.deepEqual([age(L.ageMin - 1), age(L.ageMin), age(L.ageMax), age(L.ageMax + 1)], [false, true, true, false]);
  }
});

test('ads.launch.copy: the idea stops at its limit', () => {
  const copy = (n: number) => adsLaunchProcs['ads.launch.copy'].input.safeParse({ goal: 'sales', lang: 'fr', idea: s(n) }).success;
  assert.deepEqual([copy(L.ideaMax), copy(L.ideaMax + 1)], [true, false]);
});

test('ads.ctl.guard and ads.ctl.act: the guard and a new daily budget stop at their limit', () => {
  const guard = (maxRaisePct: number, yesAboveUsd: number | null) => adsMgrProcs['ads.ctl.guard'].input.safeParse({ maxRaisePct, yesAboveUsd, launchYes: false }).success;
  assert.deepEqual([guard(L.maxRaisePctMin - 1, null), guard(L.maxRaisePctMin, null), guard(L.maxRaisePctMax, null), guard(L.maxRaisePctMax + 1, null)], [false, true, true, false]);
  assert.deepEqual([guard(30, L.yesAboveUsdMin - 0.5), guard(30, L.yesAboveUsdMin), guard(30, L.yesAboveUsdMax), guard(30, L.yesAboveUsdMax + 1)], [false, true, true, false]);
  const act = (usd: number) => adsMgrProcs['ads.ctl.act'].input.safeParse({ objectId: '1234567', op: 'budget', usd }).success;
  assert.deepEqual([act(L.dailyUsdMin - 0.5), act(L.dailyUsdMin), act(L.dailyUsdMax), act(L.dailyUsdMax + 1)], [false, true, true, false]);
});

test('ads.tree.campaign: a new campaign name stops at its limit', () => {
  const make = (n: number) => adsTreeProcs['ads.tree.campaign'].input.safeParse({ kind: 'test', name: s(n) }).success;
  assert.deepEqual([make(L.campaignNameMax), make(L.campaignNameMax + 1)], [true, false]);
});
