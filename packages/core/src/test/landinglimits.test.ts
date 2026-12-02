// C-06f2b2b2b2b2a: the limits of Landing pages (the WhatsApp button's label and message on a page and in Réglages, the
// abandoned-order wait, the store's part of the link, a group's title, subtitle, tab, note and badge, a pixel's name, a
// name on the team lists) live once in `@pilotix/shared › LANDING_LIMITS`; the server schemas (landing.ts,
// landinggroups.ts, pixels.ts, landinglists.ts) and the pages (landing/Editor, Groups, Settings, Pixels, TeamLists)
// read them. Same limits as before the move.
import test from 'node:test';
import assert from 'node:assert/strict';
import { LANDING_LIMITS } from '@pilotix/shared';
import { landingProcs } from '../modules/landing';
import { landingGroupProcs } from '../modules/landinggroups';
import { pixelProcs } from '../modules/pixels';
import { landingListsProcs } from '../modules/landinglists';

const s = (n: number) => 'a'.repeat(n);
const L = LANDING_LIMITS;

test('LANDING_LIMITS keeps the limits the server always had', () => {
  assert.deepEqual(JSON.parse(JSON.stringify(LANDING_LIMITS)), {
    waLabelMax: 60,
    waMessageMax: 800,
    abandonAfterMinMin: 5,
    abandonAfterMinMax: 1440,
    storeSlugMax: 40,
    groupTitleMax: 160,
    groupSubtitleMax: 300,
    groupTabMax: 40,
    groupNoteMax: 120,
    groupBadgeMax: 30,
    pixelNameMax: 80,
    listNameMax: 80,
  });
});

test('landing.save: the page WhatsApp button label and message stop at their limit', () => {
  const ok = (wa: object) =>
    landingProcs['landing.save'].input.safeParse({ productId: 1, slug: 'ma-page', whatsapp: { on: false, number: '', label: '', message: '', ...wa } }).success;
  assert.equal(ok({}), true);
  assert.deepEqual([ok({ label: s(L.waLabelMax) }), ok({ label: s(L.waLabelMax + 1) })], [true, false]);
  assert.deepEqual([ok({ message: s(L.waMessageMax) }), ok({ message: s(L.waMessageMax + 1) })], [true, false]);
});

test('landing.settings.save: the wait, the store link and the WhatsApp button stop at their limit', () => {
  const base = { pixelId: '', testEventCode: '', purchaseAt: 'order', abandonAfterMin: 20, autoCreate: false };
  const ok = (over: object) => landingProcs['landing.settings.save'].input.safeParse({ ...base, ...over }).success;
  assert.equal(ok({}), true);
  const w = (n: number) => ok({ abandonAfterMin: n });
  assert.deepEqual([w(L.abandonAfterMinMin - 1), w(L.abandonAfterMinMin), w(L.abandonAfterMinMax), w(L.abandonAfterMinMax + 1)], [false, true, true, false]);
  assert.deepEqual([ok({ storeSlug: s(L.storeSlugMax) }), ok({ storeSlug: s(L.storeSlugMax + 1) })], [true, false]);
  const wa = (over: object) => ok({ whatsapp: { on: false, number: '', label: '', message: '', ...over } });
  assert.deepEqual([wa({ label: s(L.waLabelMax) }), wa({ label: s(L.waLabelMax + 1) })], [true, false]);
  assert.deepEqual([wa({ message: s(L.waMessageMax) }), wa({ message: s(L.waMessageMax + 1) })], [true, false]);
});

test('landing.groupSave: title, subtitle, tab, note and badge stop at their limit', () => {
  const base = { slug: 'mon-groupe', title: 'Groupe', items: [] };
  const ok = (over: object) => landingGroupProcs['landing.groupSave'].input.safeParse({ ...base, ...over }).success;
  assert.equal(ok({}), true);
  assert.deepEqual([ok({ title: s(L.groupTitleMax) }), ok({ title: s(L.groupTitleMax + 1) })], [true, false]);
  assert.deepEqual([ok({ subtitle: s(L.groupSubtitleMax) }), ok({ subtitle: s(L.groupSubtitleMax + 1) })], [true, false]);
  const it = (over: object) => ok({ items: [{ pageId: 1, ...over }] });
  assert.equal(it({}), true);
  assert.deepEqual([it({ tab: s(L.groupTabMax) }), it({ tab: s(L.groupTabMax + 1) })], [true, false]);
  assert.deepEqual([it({ note: s(L.groupNoteMax) }), it({ note: s(L.groupNoteMax + 1) })], [true, false]);
  const badge = (n: number) => landingGroupProcs['landing.groupSave'].input.safeParse({ ...base, items: [{ pageId: 1, badge: { text: s(n), color: '#ff0000' } }] });
  assert.equal(badge(L.groupBadgeMax).success, true);
  const over = badge(L.groupBadgeMax + 1);
  assert.equal(over.success, false);
  assert.match(JSON.stringify(over.error?.issues), /Badge : 30 caractères au maximum/);
});

test('landing.pixelSave and landing.lists.add: a name stops at its limit', () => {
  const px = (n: number) => pixelProcs['landing.pixelSave'].input.safeParse({ platform: 'meta', name: s(n), pixelId: '123' }).success;
  assert.deepEqual([px(L.pixelNameMax), px(L.pixelNameMax + 1)], [true, false]);
  const ls = (n: number) => landingListsProcs['landing.lists.add'].input.safeParse({ kind: 'team', phone: '0661234567', name: s(n) }).success;
  assert.deepEqual([ls(L.listNameMax), ls(L.listNameMax + 1)], [true, false]);
});
