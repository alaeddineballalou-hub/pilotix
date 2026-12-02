// C-06f2b2b2b2b2b1: the limits of the Ads pages (a WhatsApp campaign's name, message, audience days and daily pace, a Meta
// catalogue list's name, a lead form's duplicate days, an influencer's name and note, the marketers' payment rules and
// price, the month's dollar rate, Spy's keywords, tags, own pages, ads per keyword and niche) live once in
// `@pilotix/shared › ADS_LIMITS`; the server schemas (campaigns.ts, metacatalog.ts, leads.ts, partners.ts, marketers.ts,
// ads.ts, spy.ts) and the pages (ads/Campagnes, Catalogue, Formulaires, Influenceurs, Marketer, index, PhoneAds, Spy,
// SpySettings, SpyTous) read them. Same limits as before the move.
import test from 'node:test';
import assert from 'node:assert/strict';
import { ADS_LIMITS } from '@pilotix/shared';
import { campaignsProcs } from '../modules/campaigns';
import { metacatalogProcs } from '../modules/metacatalog';
import { leadsProcs } from '../modules/leads';
import { partnersProcs } from '../modules/partners';
import { marketersProcs } from '../modules/marketers';
import { adsProcs } from '../modules/ads';
import { spyProcs } from '../modules/spy';

const s = (n: number) => 'a'.repeat(n);
const L = ADS_LIMITS;

test('ADS_LIMITS keeps the limits the server always had', () => {
  assert.deepEqual(JSON.parse(JSON.stringify(ADS_LIMITS)), {
    campaignNameMax: 120,
    campaignBodyMax: 1000,
    audienceDaysMin: 0,
    audienceDaysMax: 3650,
    perDayMin: 10,
    perDayMax: 100000,
    catalogListNameMax: 80,
    formDupDaysMin: 0,
    formDupDaysMax: 60,
    partnerNameMax: 120,
    partnerNoteMax: 300,
    mkSeuilMin: 0.01,
    mkSeuilMax: 1,
    mkMultMin: 0,
    mkMultMax: 100,
    mkPriceMin: 0,
    mkPriceMax: 10000000,
    fxRateMin: 1,
    fxRateMax: 10000,
    spyKeywordMin: 2,
    spyKeywordMax: 60,
    spyKeywordsMax: 12,
    spyTagMax: 30,
    spyTagsMax: 12,
    spyOwnPagesMax: 2000,
    spyPerKeywordMin: 5,
    spyPerKeywordMax: 100,
    spyNicheMax: 40,
  });
  // the web's threshold box is in % (1–100) of the server's share (0.01–1)
  assert.deepEqual([L.mkSeuilMin * 100, L.mkSeuilMax * 100], [1, 100]);
});

test('campaigns.save: name, message and audience days stop at their limit; campaigns.settings: the daily pace', () => {
  const base = { name: 'Promo', audience: {}, body: 'Salam' };
  const ok = (over: object) => campaignsProcs['campaigns.save'].input.safeParse({ ...base, ...over }).success;
  assert.equal(ok({}), true);
  assert.deepEqual([ok({ name: s(L.campaignNameMax) }), ok({ name: s(L.campaignNameMax + 1) })], [true, false]);
  assert.deepEqual([ok({ body: s(L.campaignBodyMax) }), ok({ body: s(L.campaignBodyMax + 1) })], [true, false]);
  for (const k of ['minDays', 'maxDays']) {
    const d = (n: number) => ok({ audience: { [k]: n } });
    assert.deepEqual([d(L.audienceDaysMin - 1), d(L.audienceDaysMin), d(L.audienceDaysMax), d(L.audienceDaysMax + 1)], [false, true, true, false]);
  }
  const pace = (n: number) => campaignsProcs['campaigns.settings'].input.safeParse({ perDay: n, formOptin: false }).success;
  assert.deepEqual([pace(L.perDayMin - 1), pace(L.perDayMin), pace(L.perDayMax), pace(L.perDayMax + 1)], [false, true, true, false]);
});

test('metacatalog.listSave and leads.formSave: a list name and the duplicate days stop at their limit', () => {
  const list = (n: number) => metacatalogProcs['metacatalog.listSave'].input.safeParse({ name: s(n) }).success;
  assert.deepEqual([list(L.catalogListNameMax), list(L.catalogListNameMax + 1)], [true, false]);
  const dup = (n: number) => leadsProcs['leads.formSave'].input.safeParse({ id: 1, productId: null, active: true, dupDays: n }).success;
  assert.deepEqual([dup(L.formDupDaysMin - 1), dup(L.formDupDaysMin), dup(L.formDupDaysMax), dup(L.formDupDaysMax + 1)], [false, true, true, false]);
});

test('partners.add and partners.note: an influencer name and note stop at their limit', () => {
  const add = (over: object) => partnersProcs['partners.add'].input.safeParse({ ig: 'amina', ...over }).success;
  assert.deepEqual([add({ name: s(L.partnerNameMax) }), add({ name: s(L.partnerNameMax + 1) })], [true, false]);
  assert.deepEqual([add({ note: s(L.partnerNoteMax) }), add({ note: s(L.partnerNoteMax + 1) })], [true, false]);
  const note = (n: number) => partnersProcs['partners.note'].input.safeParse({ id: 1, note: s(n) }).success;
  assert.deepEqual([note(L.partnerNoteMax), note(L.partnerNoteMax + 1)], [true, false]);
});

test('mk.rules, mk.price and ads.setFx: the payment rules, the price and the dollar rate stop at their limit', () => {
  const rules = (seuil: number, mult: number) => marketersProcs['mk.rules'].input.safeParse({ seuil, mult }).success;
  assert.deepEqual([rules(L.mkSeuilMin - 0.001, 1), rules(L.mkSeuilMin, 1), rules(L.mkSeuilMax, 1), rules(L.mkSeuilMax + 0.01, 1)], [false, true, true, false]);
  assert.deepEqual([rules(0.5, L.mkMultMin - 0.5), rules(0.5, L.mkMultMin), rules(0.5, L.mkMultMax), rules(0.5, L.mkMultMax + 0.5)], [false, true, true, false]);
  const price = (n: number) => marketersProcs['mk.price'].input.safeParse({ marketerId: 1, price: n }).success;
  assert.deepEqual([price(L.mkPriceMin - 1), price(L.mkPriceMin), price(L.mkPriceMax), price(L.mkPriceMax + 1)], [false, true, true, false]);
  const fx = (n: number) => adsProcs['ads.setFx'].input.safeParse({ ym: '2026-12', rate: n }).success;
  assert.deepEqual([fx(L.fxRateMin - 0.5), fx(L.fxRateMin), fx(L.fxRateMax), fx(L.fxRateMax + 1)], [false, true, true, false]);
});

test('spy: keywords, tags, Réglages and the niche stop at their limit', () => {
  const kw = (qs: string[]) => spyProcs['spy.keywords.save'].input.safeParse({ productId: 1, keywords: qs.map((q) => ({ q, lang: 'fr' })) }).success;
  assert.deepEqual([kw([s(L.spyKeywordMin - 1)]), kw([s(L.spyKeywordMin)]), kw([s(L.spyKeywordMax)]), kw([s(L.spyKeywordMax + 1)])], [false, true, true, false]);
  const many = (n: number) => kw(Array.from({ length: n }, (_, k) => `mot${k}`));
  assert.deepEqual([many(L.spyKeywordsMax), many(L.spyKeywordsMax + 1)], [true, false]);
  const tags = (n: number, len = 5) => spyProcs['spy.tagsSave'].input.safeParse({ tags: Array.from({ length: n }, (_, k) => ({ label: `${k}`.padEnd(len, 'x') })) }).success;
  assert.deepEqual([tags(1, L.spyTagMax), tags(1, L.spyTagMax + 1), tags(L.spyTagsMax), tags(L.spyTagsMax + 1)], [true, false, true, false]);
  const set = (over: object) => spyProcs['spy.settings.save'].input.safeParse({ source: 'extension', dailyScan: false, scanHour: 8, ownPages: '', ...over }).success;
  assert.equal(set({}), true);
  assert.deepEqual([set({ ownPages: s(L.spyOwnPagesMax) }), set({ ownPages: s(L.spyOwnPagesMax + 1) })], [true, false]);
  const per = (n: number) => set({ maxPerKeyword: n });
  assert.deepEqual([per(L.spyPerKeywordMin - 1), per(L.spyPerKeywordMin), per(L.spyPerKeywordMax), per(L.spyPerKeywordMax + 1)], [false, true, true, false]);
  const niche = (n: number) => spyProcs['spy.niche'].input.safeParse({ productId: 1, niche: s(n) }).success;
  assert.deepEqual([niche(L.spyNicheMax), niche(L.spyNicheMax + 1)], [true, false]);
});
