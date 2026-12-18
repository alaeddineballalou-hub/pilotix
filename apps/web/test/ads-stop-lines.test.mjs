// Mes pubs (Simple) › « Mettre en pause » on a product's card: an ad set that sells other products too keeps running for
// them (18 Dec 2026: the whole ad set was paused, without a question).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { stopLines } from '../src/pages/ads/pilot/stopLines.ts';

const COT = 1;
const SUIT = 2;
const names = new Map([[COT, 'Travel cot'], [SUIT, 'Baby suit']]);
const ad = (id, productId) => ({ id, name: id, productId });
const set = (id, productIds, adsOn = null) => ({ id, productIds, adsOn });
const short = (lines) => lines.map((l) => [l.set.id, l.ids, l.whole, l.others]);

test('an ad set that sells only this product stops whole', () => {
  assert.deepEqual(short(stopLines([set('s1', [COT])], COT, names)), [['s1', ['s1'], true, '']]);
});

test('an ad set that sells another product too: this product’s ads alone stop', () => {
  const shared = set('s1', [COT, SUIT], [ad('a1', COT), ad('a2', SUIT), ad('a3', COT)]);
  assert.deepEqual(short(stopLines([shared], COT, names)), [['s1', ['a1', 'a3'], false, 'Baby suit']]);
});

test('every ad still on sells this product: the whole ad set stops', () => {
  assert.deepEqual(short(stopLines([set('s1', [COT, SUIT], [ad('a1', COT)])], COT, names)), [['s1', ['s1'], true, 'Baby suit']]);
});

test('its ads not known: nothing stops, and the window says it stays on', () => {
  assert.deepEqual(short(stopLines([set('s1', [COT, SUIT], [])], COT, names)), [['s1', [], false, 'Baby suit']]);
  assert.deepEqual(short(stopLines([set('s1', [COT, SUIT], [ad('a1', null), ad('a2', SUIT)])], COT, names)), [['s1', [], false, 'Baby suit']]);
});

test('this product’s ads were stopped before: no line, the button goes', () => {
  assert.deepEqual(stopLines([set('s1', [COT, SUIT], [ad('a2', SUIT)])], COT, names), []);
});

test('a group’s ad set is the group’s own: whole', () => {
  assert.deepEqual(short(stopLines([set('s1', [COT, SUIT])], null, names)), [['s1', ['s1'], true, '']]);
});
