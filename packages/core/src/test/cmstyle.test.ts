// Pilot Comments: the post's product found by the price the post writes, and private messages written like Dellal's
// (owner's review of 12 Dec 2026: « which product? » under posts that said it, other products listed, Latin letters to
// a comment in Arabic letters).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { byPrice, cmSystem, CmFacts, pricesIn, unconfirmedPrice } from '../modules/cm';
import type { ProductInfo } from '../modules/dellal';

const product = (id: number, name: string, price: number, variants: number[] = []): ProductInfo =>
  ({
    product_id: id,
    name,
    price,
    max_discount: 0,
    photo: null,
    packs: [],
    linked: [],
    guide: false,
    variants: (variants.length ? variants : [price]).map((p, i) => ({ variant_id: id * 10 + i, title: `V${i}`, price: p, available: 3 })),
  }) as unknown as ProductInfo;

const catalog = [
  product(1, 'velo standard', 9950),
  product(2, 'Berceau et lit bébé avec moustiquaire', 6800),
  product(3, 'Pouf bébé voiture', 3950),
  product(4, 'Pouf bébé ourson', 2300),
  product(5, 'Poussette akan nouvelle', 9800),
  product(6, 'balancoire manage', 3800),
  product(7, 'Chaise bébé Ferdi', 5950),
  product(8, 'Landau', 4950),
  product(9, 'Landau gargour', 4950),
];

test('the prices a post writes: not ages, sizes or phone numbers', () => {
  assert.deepEqual(pricesIn('دراجة الأكثر طلبًا – 4 إلى 8 سنوات👶🎁بسعر 9950 دج'), [9950]);
  assert.deepEqual(pricesIn('👶 سرير وأرجوحة للرضع 2 في 1 مع ناموسية ✨ 🔥 بسعر 6800 دج فقط'), [6800]);
  assert.deepEqual(pricesIn('مقعد تعليم الجلوس للصغار✨2 300 DA 📦 الدفع عند الاستلام'), [2300]);
  assert.deepEqual(pricesIn('👶🚗 مقعد سيارة للرضّع (ماكسي كوزي) ✨📞 0797.31.62.87'), []);
  assert.deepEqual(pricesIn(null), []);
  assert.deepEqual(pricesIn('9950 دج\n2300 دج'), [9950, 2300], 'two lines, two prices');
});

test('the post’s product by its price: one product at that price, else none', () => {
  assert.equal(byPrice(catalog, 'دراجة الأكثر طلبًا – 4 إلى 8 سنوات👶🎁بسعر 9950 دج')?.name, 'velo standard');
  assert.equal(byPrice(catalog, 'مقعد تعليم الجلوس للأطفال 👶 3950 DA')?.name, 'Pouf bébé voiture');
  assert.equal(byPrice(catalog, 'أفضل عربة أطفال بأفضل سعر! 🔥9800')?.name, 'Poussette akan nouvelle');
  assert.equal(byPrice(catalog, 'أفضل سعر لأرجوحة الأطفال! 👶🎉🔥✨ 2500 DA'), null, 'no product at 2 500 DA');
  assert.equal(byPrice(catalog, 'Landau à 4950 DA'), null, 'two products at 4 950 DA: not sure');
});

test('a price of the post the catalogue does not have: the team confirms it', () => {
  assert.equal(unconfirmedPrice('balancoire 2500 DA', catalog[5], catalog), 2500, 'the swing is 3 800 DA');
  assert.equal(unconfirmedPrice('أفضل سعر لأرجوحة الأطفال! 2500 DA', null, catalog), 2500, 'no product at 2 500 DA');
  assert.equal(unconfirmedPrice('دراجة بسعر 9950 دج بدل 12000 دج', catalog[0], catalog), null, 'the old price beside the new one');
  assert.equal(unconfirmedPrice('Landau à 4950 DA', null, catalog), null, 'two products at 4 950 DA: Pilot Comments asks which one');
  assert.equal(unconfirmedPrice('Pouf bébé voiture', catalog[2], catalog), null, 'no price in the post');
});

test('Pilot Comments’ instructions: the post’s product without « which one? », the comment’s letters, and the team for a price the catalogue does not have', () => {
  const facts = (o: Partial<CmFacts>): CmFacts => ({
    shop: 'Baby joy DZ',
    channel: 'facebook',
    isAd: false,
    caption: null,
    product: null,
    catalog: [],
    place: null,
    phone: null,
    alreadyPrivate: false,
    alreadyPublic: false,
    tooOld: false,
    parent: null,
    lang: 'ar',
    author: null,
    body: 'السعر',
    ...o,
  });
  const settings: any = { replyPublic: true, showPrice: false, sendPrivate: true, hideSpam: true, hidePhones: true, tone: 'Chaleureux', notes: '' };
  const known = cmSystem(facts({ caption: 'دراجة الأكثر طلبًا بسعر 9950 دج', product: catalog[0], postPrice: 9950 }), settings);
  assert.match(known, /sans proposer d’autres produits ni demander « lequel »/);
  assert.match(known, /dans l’écriture du commentaire \(lettres arabes/);
  assert.doesNotMatch(known, /La publication annonce/);
  const unknown = cmSystem(facts({ caption: 'أفضل سعر لأرجوحة الأطفال 2500 DA', catalog: catalog.slice(0, 3), postPrice: 2500 }), settings);
  assert.match(unknown, /La publication annonce 2500 DA mais aucun produit du catalogue n’a ce prix/);
  assert.match(unknown, /handoff = true/);
  const other = cmSystem(facts({ caption: 'balancoire 2500 DA', product: catalog[5], postPrice: 2500, lang: 'dz', body: 'prix' }), settings);
  assert.match(other, /annonce 2500 DA mais le catalogue dit 3800 DA/);
  assert.match(other, /lettres latines, sans mot en lettres arabes/);
});
