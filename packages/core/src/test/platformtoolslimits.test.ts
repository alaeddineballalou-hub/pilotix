// C-06f2b2b2b2b2b4b2: the limits of the control room's other screens (Dellal's settings, lessons, the darija book's
// note, the vocabulary, HD photos, shop searches, the delivery companies' to-dos, support replies) live once in
// `@pilotix/shared › PLATFORM_TOOLS_LIMITS`; the server (`platform/procs.ts`, `platform/support.ts`,
// `platform/spykey.ts`) and the pages (`web/pages/platform/*`) read them. Same limits as before.
import test from 'node:test';
import assert from 'node:assert/strict';
import { PLATFORM_TOOLS_LIMITS } from '@pilotix/shared';
import { PLATFORM_REGISTRY } from '../index';
import { SupportNew, SupportReply } from '../platform/support';
import { SPY_PER_SHOP_MAX } from '../platform/spykey';

const s = (n: number) => 'a'.repeat(n);
const ok = (proc: string, input: unknown) => (PLATFORM_REGISTRY as any)[proc].input.safeParse(input).success as boolean;

test('PLATFORM_TOOLS_LIMITS keeps the limits the server always had', () => {
  assert.deepEqual(JSON.parse(JSON.stringify(PLATFORM_TOOLS_LIMITS)), {
    pilotDayUsdMax: 200,
    pilotMaxUsdMax: 5,
    pilotShareMin: 0.05,
    pilotShareMax: 0.5,
    voiceModelMax: 60,
    aiRateMax: 10000,
    lessonTextMax: 400,
    noteMax: 300,
    lahjaFixMax: 2000,
    caseFixMin: 3,
    caseFixMax: 1500,
    vocabFieldMax: 200,
    photoKeyIdMax: 128,
    photoSecretMax: 256,
    spyPerShopMin: 1,
    spyPerShopMax: 500,
    courierTodoTitleMin: 2,
    courierTodoTitleMax: 200,
    courierTodoDetailMax: 1500,
    supportBodyMax: 5000,
  });
  assert.equal(SPY_PER_SHOP_MAX, 500);
  // the page shows the share in %: 5 % … 50 %
  assert.deepEqual([Math.round(PLATFORM_TOOLS_LIMITS.pilotShareMin * 100), Math.round(PLATFORM_TOOLS_LIMITS.pilotShareMax * 100)], [5, 50]);
});

test('Dellal settings, voice and AI rate stop at their edges', () => {
  const pilot = (over: Record<string, unknown>) => ok('p.pilot.save', { enabled: true, maxUsd: 1, share: 0.2, dayUsd: 10, ...over });
  assert.deepEqual([pilot({ dayUsd: -1 }), pilot({ dayUsd: 0 }), pilot({ dayUsd: 200 }), pilot({ dayUsd: 200.5 })], [false, true, true, false]);
  assert.deepEqual([pilot({ maxUsd: -0.05 }), pilot({ maxUsd: 0 }), pilot({ maxUsd: 5 }), pilot({ maxUsd: 5.05 })], [false, true, true, false]);
  assert.deepEqual([pilot({ share: 0.04 }), pilot({ share: 0.05 }), pilot({ share: 0.5 }), pilot({ share: 0.55 })], [false, true, true, false]);
  const voice = (n: number) => ok('p.pilot.voiceSave', { enabled: true, model: s(n) });
  assert.deepEqual([voice(60), voice(61)], [true, false]);
  const rate = (n: number) => ok('p.ai.rate', { rate: n });
  assert.deepEqual([rate(-1), rate(0), rate(10_000), rate(10_001)], [false, true, true, false]);
});

test('lessons, darija fixes, test cases and the book note stop at their edges', () => {
  const lesson = (over: Record<string, unknown>) => ok('p.pilot.lesson', { id: 1, action: 'edit', ...over });
  assert.deepEqual([lesson({ text: s(400) }), lesson({ text: s(401) }), lesson({ note: s(300) }), lesson({ note: s(301) })], [true, false, true, false]);
  const fix = (n: number) => ok('p.lahja.add', { before: 'x', after: s(n) });
  assert.deepEqual([fix(2000), fix(2001)], [true, false]);
  const redo = (n: number) => ok('p.pilot.cases.redo', { id: 1, caseId: 'c1', note: s(n) });
  assert.deepEqual([redo(2), redo(3), redo(1500), redo(1501)], [false, true, true, false]);
  const book = (n: number) => ok('p.darija.save', { chapters: [{ title: 't', text: 'x' }], note: s(n) });
  assert.deepEqual([book(300), book(301)], [true, false]);
});

test('vocabulary, HD photos and shop searches stop at their edges', () => {
  for (const f of ['ar', 'lat', 'meaning', 'topic', 'avoid']) {
    assert.deepEqual([ok('p.vocab.save', { [f]: s(200) }), ok('p.vocab.save', { [f]: s(201) })], [true, false], f);
  }
  const photo = (over: Record<string, unknown>) => ok('p.photos.storeSave', over);
  assert.deepEqual([photo({ keyId: s(128) }), photo({ keyId: s(129) }), photo({ secret: s(256) }), photo({ secret: s(257) })], [true, false, true, false]);
  const spy = (n: number) => ok('p.spy.keySave', { enabled: true, main: 'scrapecreators', perShopDay: n });
  assert.deepEqual([spy(0), spy(1), spy(500), spy(501)], [false, true, true, false]);
});

test('courier to-dos and support messages stop at their edges', () => {
  const todo = (over: Record<string, unknown>) => ok('p.couriers.todo.add', { company: 'zr', title: 'ab', ...over });
  assert.deepEqual([todo({ title: 'a' }), todo({ title: s(2) }), todo({ title: s(200) }), todo({ title: s(201) })], [false, true, true, false]);
  assert.deepEqual([todo({ detail: s(1500) }), todo({ detail: s(1501) })], [true, false]);
  const reply = (n: number) => ok('p.support.reply', { id: 1, body: s(n) });
  assert.deepEqual([reply(5000), reply(5001)], [true, false]);
  assert.deepEqual([SupportReply.safeParse({ body: s(5000) }).success, SupportReply.safeParse({ body: s(5001) }).success], [true, false]);
  const nw = (n: number) => SupportNew.safeParse({ subject: 'Bonjour', body: s(n) }).success;
  assert.deepEqual([nw(5000), nw(5001)], [true, false]);
});
