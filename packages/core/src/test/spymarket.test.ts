// AI Spy's market (1 Dec 2026): the countries an ad plainly sells to, from its prices' currency, its site's country
// ending, a phone number with its country code and Algeria's own words; an ad that says nothing stays.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { adCountries, outsideMarket } from '../modules/spymarket';

const of = (body: string, linkUrl: string | null = null, pageName = '') => [...adCountries({ body, linkUrl, pageName })].sort();

test('AI Spy market: the countries an ad plainly sells to', () => {
  // Algeria: its currency, its wilayas, its delivery companies, .dz, +213, its name on the page
  assert.deepEqual(of('عربة أطفال 9800 دج'), ['DZ']);
  assert.deepEqual(of('Poussette 4 400 DA livraison'), ['DZ']);
  assert.deepEqual(of('Prix DZD4,400'), ['DZ']);
  assert.deepEqual(of('التوصيل لـ 58 ولاية'), ['DZ']);
  assert.deepEqual(of('التوصيل لجميع الولايات'), ['DZ']);
  assert.deepEqual(of('Livraison Yalidine, stop desk'), ['DZ']);
  assert.deepEqual(of('Commandez', 'https://boutique.com.dz/p'), ['DZ']);
  assert.deepEqual(of('واتساب +213 555 12 34 56'), ['DZ']);
  assert.deepEqual(of('x', 'https://wa.me/213555123456'), ['DZ']);
  assert.deepEqual(of('Promo', null, 'Baby Joy DZ'), ['DZ']);
  // other countries: their currency, their site, their phone code
  assert.deepEqual(of('Poussette 199 DH livraison gratuite'), ['MA']);
  assert.deepEqual(of('ثمن 250 درهم فقط'), ['AE', 'MA']);
  assert.deepEqual(of('Prix 45 DT'), ['TN']);
  assert.deepEqual(of('السعر 39.90 €'), ['EU']);
  assert.deepEqual(of('€ 29 seulement'), ['EU']);
  assert.deepEqual(of('Commandez', 'https://www.shop.ma/produit'), ['MA']);
  assert.deepEqual(of('Contact +212 6 12 34 56 78'), ['MA']);
  assert.deepEqual(of('x', 'https://api.whatsapp.com/send?phone=21698123456'), ['TN']);
  assert.deepEqual(of('ب 299 ر.س'), ['SA']);
  // nothing said: no country, and never a word that only looks like one
  assert.deepEqual(of('عربة أطفال خفيفة، اطلبي الآن'), []);
  assert.deepEqual(of('Huile d’argan du Maroc, made in France'), []);
  assert.deepEqual(of('Remise +20 % ce week-end, 0661 23 45 67'), []);
  assert.deepEqual(of('1 دجاجة كاملة و 2 دجاج'), []);
  assert.deepEqual(of('Rendez-vous sur www.facebook.com/shop'), []);
  assert.deepEqual(of('Taille 3.5 kg, 2 Dates'), []);
});

test('AI Spy market: an ad that only sells elsewhere is left out; one that says nothing, or names the market, stays', () => {
  assert.equal(outsideMarket({ body: 'Poussette 199 DH' }, 'DZ'), true);
  assert.equal(outsideMarket({ body: 'Poussette 199 DH' }, 'MA'), false);
  assert.equal(outsideMarket({ body: 'Poussette 9900 DA' }, 'DZ'), false);
  assert.equal(outsideMarket({ body: 'Poussette 9900 DA' }, 'MA'), true);
  assert.equal(outsideMarket({ body: 'Poussette légère' }, 'DZ'), false);
  assert.equal(outsideMarket({ body: '39 € en France, 6900 DA en Algérie' }, 'DZ'), false);
  assert.equal(outsideMarket({ body: 'Prix 39 €' }, 'FR'), false, 'the euro counts for France');
  assert.equal(outsideMarket({ body: 'Prix 39 €' }, 'DZ'), true);
  assert.equal(outsideMarket({ body: 'Commandez', linkUrl: 'https://shop.tn/x' }, 'DZ'), true);
});
