// The official list of communes (the owner's choice, 30 Nov 2026): law 26-06 of 4 April 2026 (JO n° 25) counts 69
// wilayas and 1,541 communes. Each commune keeps one official number; Pilotix's names of before stay findable
// (« Mahelma » is Maalma, 1647), and the 69 names that changed a lot show their old name small.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { COMMUNE_LIST, communeKey, communeLabel, communeListOf, communeNameKey, communesFiledUnder, coversPlace, findCommune, type PilotRule } from '@pilotix/shared';
import { matchCommune, ourCommunes } from '../couriers/util';
import { officialCommune } from '../modules/coverage';
import { landingCommunes } from '../modules/landing';

test('1,541 communes, 69 wilayas, one official number each; the 11 wilayas of 2026 have their own communes', () => {
  assert.equal(COMMUNE_LIST.length, 1541);
  assert.equal(new Set(COMMUNE_LIST.map((c) => c.code)).size, 1541, 'never two communes with one number');
  for (let w = 1; w <= 69; w++) assert.ok(communeListOf(w).length > 0, `wilaya ${w} has communes`);
  assert.equal(COMMUNE_LIST.filter((c) => c.wilaya >= 59).length, 108);
  assert.equal(communeListOf(68).length, 23, 'Bou Saâda: its own 23 communes, no more the 47 of M’Sila');
  assert.ok(communeListOf(68).every((c) => c.wilaya58 === 28));
  assert.equal(communeListOf(28).length + communeListOf(68).length, 47);
});

test('no two communes of a wilaya share a name, old names included (« ملاكو » was Mellakou and Nadorah)', () => {
  const seen = new Map<string, number>();
  for (const c of COMMUNE_LIST)
    for (const n of [c.fr, c.ar, ...c.old]) {
      const k = `${c.wilaya58}:${communeNameKey(n)}`;
      const had = seen.get(k);
      assert.ok(had === undefined || had === c.code, `${n} (${c.wilaya58}) names two communes: ${had} and ${c.code}`);
      seen.set(k, c.code);
    }
  assert.equal(findCommune(14, 'ملاكو')?.fr, 'Mellakou');
  assert.equal(findCommune(14, 'Nadorah')?.ar === 'ملاكو', false, 'Nadorah has its own Arabic name now');
});

test('an old name finds the official commune, in French or in Arabic', () => {
  assert.equal(findCommune(16, 'Mahelma')?.code, 1647);
  assert.equal(findCommune(16, 'Mahelma')?.fr, 'Maalma');
  assert.equal(findCommune(16, 'محالمة')?.fr, 'Maalma');
  assert.equal(findCommune(16, 'MAHELMA ')?.fr, 'Maalma', 'case and spaces aside');
  assert.equal(findCommune(16, 'Khracia')?.fr, 'Khraissia');
  assert.equal(findCommune(24, 'Hammam Maskhoutine')?.fr, 'Hammam Debagh');
  assert.equal(findCommune(15, 'Larba Nait Irathen')?.fr, 'Larbaa Nath Irathen');
  assert.equal(findCommune(25, 'Ibn Badis')?.fr, 'Ben Badis');
  assert.equal(findCommune(34, 'Tesmart')?.fr, 'Tassamert');
  assert.equal(findCommune(13, 'Souk El Khemis')?.fr, 'Béni Khellad', 'Algérie Poste: the Souk El Khemis office is in Béni Khellad');
  assert.equal(findCommune(13, 'Oued Chouly')?.fr, 'Oued Lakhdar');
});

test('a commune is found from the wilaya it was part of before 2026, and the other way round', () => {
  const bou = findCommune(28, 'Bou Saada');
  assert.equal(bou?.wilaya, 68, 'an old order « 28 M’Sila, Bou Saada » is Bou Saâda, wilaya 68');
  assert.equal(findCommune(68, 'Bou Saada')?.code, bou?.code);
  assert.equal(findCommune(68, "M'Sila")?.wilaya, 28);
  assert.equal(findCommune(16, 'Bou Saada'), null, 'never in another wilaya');
});

test('a link nothing proves is never made: Ouled Djerad (Tiaret) stays unknown', () => {
  assert.equal(findCommune(14, 'Ouled Djerad'), null);
  assert.equal(officialCommune(14, 'Ouled Djerad'), null);
});

test('new orders written with an old name get the official one', () => {
  assert.equal(officialCommune(16, 'Mahelma'), 'Maalma');
  assert.equal(officialCommune(16, 'محالمة'), 'Maalma');
  assert.equal(officialCommune(16, 'Bab Ezzouar'), 'Bab Ezzouar');
});

test('a delivery rule written with an old name still covers the official one (Pilot Auto Assign)', () => {
  assert.equal(communeKey(16, 'Mahelma'), communeKey(16, 'Maalma'));
  assert.notEqual(communeKey(16, 'Mahelma'), communeKey(16, 'Draria'));
  const rule: PilotRule = { id: 'r1', wilayas: [16], except: false, communes: [{ w: 16, c: 'Mahelma' }], products: [], to: 1, strict: true, on: true };
  assert.equal(coversPlace(rule, 16, 'Maalma'), true);
  assert.equal(coversPlace(rule, 16, 'محالمة'), true);
  assert.equal(coversPlace(rule, 16, 'Draria'), false);
});

test('the 69 names that changed a lot show their old name small, the others do not', () => {
  const big = COMMUNE_LIST.filter((c) => c.before);
  assert.equal(big.length, 69);
  const hd = findCommune(24, 'Hammam Debagh')!;
  assert.deepEqual(communeLabel(hd, false), { name: 'Hammam Debagh', before: 'Hammam Maskhoutine' });
  assert.equal(communeLabel(hd, true).name, 'حمام دباغ');
  assert.equal(communeLabel(findCommune(16, 'Bab Ezzouar')!, false).before, null, 'a small spelling change shows no old name');
  assert.deepEqual(landingCommunes(24).find((c) => c[0] === 'Hammam Debagh'), ['Hammam Debagh', 'حمام دباغ', 'حمام مسخوطين']);
});

test('ZR’s official spellings are found from our old names, never another commune', () => {
  const zr = (names: string[]) => names.map((name) => ({ name, ar: null }));
  assert.equal(matchCommune('Mahelma', zr(['Maalma', 'Draria']), 16)?.name, 'Maalma');
  assert.equal(matchCommune('Khracia', zr(['Khraissia', 'Draria']), 16)?.name, 'Khraissia');
  assert.equal(matchCommune('Hammam Maskhoutine', zr(['Hammam Debagh', 'Guelma']), 24)?.name, 'Hammam Debagh');
  assert.equal(matchCommune('Larba Nait Irathen', zr(['Larbaa Nath Irathen', 'Azeffoun']), 15)?.name, 'Larbaa Nath Irathen');
  assert.equal(matchCommune('Tesmart', zr(['Tassamert', 'Bordj Bou Arreridj']), 34)?.name, 'Tassamert');
  assert.equal(matchCommune('Mahelma', zr(['Draria']), 16), null, 'ZR without it: never another commune');
});

test('a company that counts 58 wilayas files Bou Saâda’s communes under M’Sila; a new wilaya has its own', () => {
  assert.equal(communesFiledUnder(28).length, 47);
  assert.equal(communesFiledUnder(68).length, 23);
  assert.ok(ourCommunes(28).some((c) => c.name === 'Bou Saada'));
  assert.ok(!ourCommunes(68).some((c) => c.name === "M'Sila"));
});
