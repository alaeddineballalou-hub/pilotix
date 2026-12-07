// Pilotix extension: the bubble on ZR's « Swaps » (zrform.js), without Chrome. Run: node apps/extension/test/zrform.test.mjs
// ZR opens its « Créer une demande de swap » window with the OLD customer's phone and address: the bubble must show every
// box still holding them in red, green only what already matches the new order, and type into ZR's lists only the one
// option that is exactly right.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import vm from 'node:vm';

// zrform.js is a content script (no module): it puts its functions on globalThis
const box = {};
vm.runInNewContext(readFileSync(new URL('../zrform.js', import.meta.url), 'utf8'), { globalThis: box });
const F = box.__pilotixZrForm;

/** an order from Pilotix (suivi.zrSwapCard), as ZR writes it */
const amina = { id: 1512, ref: 'PX1512', name: 'Amina Ziani', phone: '+213550123456', phone2: null, type: 'home', wilaya: 16, wilayaName: 'Alger', commune: 'Bab Ezzouar', zrCommune: 'Bab Ezzouar', street: 'Cité 5 Juillet, bât. 12', desk: null, total: 4350 };
/** ZR's window as it opens: the old customer's (Fadina, El Achour) */
const opened = { type: 'À domicile', price: '4 350,00', name: '', phone: '+213561369548', phone2: '', wilaya: '16. Alger', commune: 'El Achour', street: 'El Achour' };
const state = (ls) => Object.fromEntries(ls.map((l) => [l.key, l.ok]));

test('ZR’s words read the same way as Pilotix’s', () => {
  assert.equal(F.norm(' Bab-Ezzouar '), F.norm('BAB EZZOUAR'));
  assert.equal(F.norm('Béjaïa'), 'bejaia');
  assert.equal(F.phoneKey('0550 12 34 56'), '213550123456');
  assert.equal(F.phoneKey('+213 550 12 34 56'), '213550123456');
  assert.equal(F.phoneKey('00213550123456'), '213550123456');
  assert.equal(F.phoneKey(''), '');
  assert.equal(F.amount('4 350,00'), 4350);
  assert.equal(F.amount('4350'), 4350);
  assert.equal(F.amount('12 900,00 DA'), 12900);
  assert.equal(F.amount(''), null);
  assert.equal(F.wilayaCode('16. Alger'), 16);
  assert.equal(F.wilayaCode('6. Bejaia'), 6);
  assert.equal(F.wilayaCode('Alger'), null);
  assert.equal(F.typeOf('À domicile'), 'home');
  assert.equal(F.typeOf('Stopdesk'), 'pickup-point');
  assert.equal(F.spaced('+213550123456'), '+213 550 12 34 56');
});

test('the window as ZR opens it: the old customer’s boxes are red, what already fits is green', () => {
  const ls = F.lines(amina, opened);
  assert.deepEqual(state(ls), { type: true, price: true, name: false, phone: false, wilaya: true, commune: false, street: false });
  // copied exactly as ZR's boxes take them
  assert.equal(ls.find((l) => l.key === 'phone').copy, '+213550123456');
  assert.equal(ls.find((l) => l.key === 'price').copy, '4350');
  // every box typed in: all green
  const typed = { ...opened, name: 'amina ziani', phone: '+213 550 12 34 56', commune: 'Bab Ezzouar', street: 'Cité 5 Juillet, bât. 12' };
  assert.ok(F.lines(amina, typed).every((l) => l.ok === true));
});

test('the old customer’s second phone must be emptied', () => {
  const ls = F.lines(amina, { ...opened, phone2: '+213661000000' });
  const p2 = ls.find((l) => l.key === 'phone2');
  assert.equal(p2.ok, false);
  assert.equal(p2.copy, '');
  // no second phone on either side: no line
  assert.equal(F.lines(amina, opened).some((l) => l.key === 'phone2'), false);
});

test('another wilaya, another price, a bureau', () => {
  const blida = { ...amina, wilaya: 9, wilayaName: 'Blida', commune: 'Ouled Yaich', zrCommune: 'Ouled Yaïch', total: 4600 };
  assert.deepEqual(state(F.lines(blida, opened)), { type: true, price: false, name: false, phone: false, wilaya: false, commune: false, street: false });
  const desk = { ...amina, type: 'pickup-point', street: '', desk: 'Bureau ZR Bab Ezzouar' };
  const ls = F.lines(desk, opened);
  assert.equal(state(ls).type, false);
  // the bureau is chosen in ZR by the agent: Pilotix cannot tell (no green, no red)
  assert.equal(ls.find((l) => l.key === 'desk').ok, null);
  assert.equal(ls.some((l) => l.key === 'commune' || l.key === 'street'), false);
});

test('in ZR’s lists, only the one exact option is chosen', () => {
  const wilayas = ['1. Adrar', '6. Bejaia', '16. Alger', '26. Médéa', '36. El Tarf'];
  assert.equal(F.pick('wilaya', wilayas, { wilaya: 16 }), 2);
  assert.equal(F.pick('wilaya', wilayas, { wilaya: 6 }), 1);
  assert.equal(F.pick('wilaya', wilayas, { wilaya: 58 }), -1);
  assert.equal(F.pick('type', ['Stopdesk', 'À domicile'], { type: 'home' }), 1);
  assert.equal(F.pick('type', ['Stopdesk', 'À domicile'], { type: 'pickup-point' }), 0);
  const communes = ['Ain Benian', 'Bab El Oued', 'Bab Ezzouar', 'El Mohammadia'];
  assert.equal(F.pick('commune', communes, { commune: 'Bab-Ezzouar', zrCommune: null }), 2);
  // ZR's own name, found by Pilotix (matchCommune), comes first
  assert.equal(F.pick('commune', communes, { commune: 'Mohammadia', zrCommune: 'El Mohammadia' }), 3);
  // a close spelling only when no other name of the list is near: else the agent picks it (a parcel sent to the wrong
  // town is worse)
  assert.equal(F.pick('commune', communes, { commune: 'Mohammadia', zrCommune: null }), 3);
  assert.equal(F.pick('commune', communes, { commune: 'Bab', zrCommune: null }), -1);
  assert.equal(F.pick('commune', ['Sidi Ali', 'Sidi Amar'], { commune: 'Sidi Ami', zrCommune: null }), -1);
  assert.equal(F.pick('commune', ['Oued Sly', 'Oued Fodda'], { commune: 'Ouled Sly', zrCommune: null }), 0);
});

// 7 Dec 2026 (the owner: « still not working with wilaya and commune »): ZR's list writes « Bir-El-Ater », Pilotix « Bir El
// Ater » — typed in ZR's search, nothing came, the commune stayed empty. Pilotix now opens ZR's whole list and finds it
// there. Seen on ZR's own lists (54 wilayas): every Pilotix commune ZR has is found, and the right one.
test('a commune ZR spells another way is still found, and only the right one', () => {
  const tebessa = ['Bir Dheheb', 'Bir Mokkadem', 'Bir-El-Ater', 'El Kouif', 'El-Aouinet', 'El-Houidjbet', 'Guorriguer', 'Telidjen', 'Tebessa'];
  const want = (commune) => tebessa[F.pick('commune', tebessa, { commune, zrCommune: null })];
  assert.equal(want('Bir El Ater'), 'Bir-El-Ater');
  assert.equal(want('El Aouinet'), 'El-Aouinet');
  assert.equal(want('Lahouidjbet'), 'El-Houidjbet');
  assert.equal(want('Gourrigueur'), 'Guorriguer');
  assert.equal(want('Thlidjene'), 'Telidjen');
  assert.equal(want('Bir'), undefined);
  assert.equal(F.pick('commune', ['Bordj Ghedir', 'B. B. Arreridj'], { commune: 'Bordj Bou Arreridj', zrCommune: null }), 1);
  assert.equal(F.pick('commune', ['Lemcene', 'Sefiane'], { commune: 'Lemsane', zrCommune: null }), 0);
  // the box's check says the same as the list
  assert.equal(F.sameCommune('Bir-El-Ater', { commune: 'Bir El Ater', zrCommune: null }), true);
  assert.equal(F.sameCommune('El Kouif', { commune: 'Bir El Ater', zrCommune: null }), false);
  assert.equal(F.sameCommune('', { commune: 'Bir El Ater', zrCommune: null }), false);
});

// 2 Dec 2026 (the owner's video): ZR's swap window writes the wilaya without its number (« Tébessa », « Relizane »),
// and its list did not find « Tébessa » typed with its accent — the wilaya stayed red and the commune empty.
test('a wilaya written by ZR without its number is still the order’s', () => {
  const tebessa = { ...amina, wilaya: 12, wilayaName: 'Tébessa', commune: 'Negrine', zrCommune: 'Negrine' };
  assert.equal(F.sameWilaya('Tebessa', tebessa), true);
  assert.equal(F.sameWilaya('Tébessa', tebessa), true);
  assert.equal(F.sameWilaya('12. Tébessa', tebessa), true);
  assert.equal(F.sameWilaya('Relizane', tebessa), false);
  assert.equal(F.pick('wilaya', ['Tamanrasset', 'Tebessa', 'Tiaret'], tebessa), 1);
  const tam = { ...amina, wilaya: 11, wilayaName: 'Tamanrasset' };
  assert.equal(F.pick('wilaya', ['Tamanghasset', 'Tebessa'], tam), 0);
  const line = F.lines(tebessa, { ...opened, wilaya: 'Tébessa', commune: 'Negrine', street: amina.street }).find((l) => l.key === 'wilaya');
  assert.equal(line.ok, true);
});

test('the words typed in ZR’s lists: without accents first, then as written, then the first letters', () => {
  assert.deepEqual([...F.searchWords('Tébessa')], ['Tebessa', 'Tébessa', 'Tebe']);
  assert.deepEqual([...F.searchWords(null, 'Alger')], ['Alger', 'Alge']);
  assert.deepEqual([...F.searchWords('Ouled Yaïch')], ['Ouled Yaich', 'Ouled Yaïch', 'Yaic']);
});
