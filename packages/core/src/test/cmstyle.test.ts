// Pilot Comments: the post's product found by the price the post writes, and private messages written like Dellal's
// (owner's review of 12 Dec 2026: « which product? » under posts that said it, other products listed, Latin letters to
// a comment in Arabic letters).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { byPrice, byWords, CM_LINES, cmSystem, CmFacts, guard, pricesIn, unconfirmedPrice } from '../modules/cm';
import { postLinks } from '../dellal-server';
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
  product(10, 'VELO CUIRE', 14950, [11500, 14950, 17950]),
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

test('Pilot Comments’ instructions: the post’s product without « which one? », the comment’s letters, prices from Pilotix only', () => {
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
  assert.match(known, /Les prix viennent UNIQUEMENT des produits Pilotix/);
  assert.match(known, /Produit de la publication \(produit Pilotix\) : #1 velo standard : 9950 DA/);
  // a price no Pilotix product has, nothing found: no price, no other product, the team answers
  const unknown = cmSystem(facts({ caption: 'أفضل سعر لأرجوحة الأطفال 2500 DA', postPrice: 2500 }), settings);
  assert.match(unknown, /La publication annonce 2500 DA mais aucun produit Pilotix n’a ce prix/);
  assert.match(unknown, /Produit de la publication : pas trouvé/);
  assert.match(unknown, /handoff = true/);
  assert.doesNotMatch(unknown, /Catalogue|Pouf bébé voiture/, 'never the whole catalogue');
  // its Pilotix product at another price: Pilotix's price only, and the team hears of it
  const other = cmSystem(facts({ caption: 'balancoire 2500 DA', product: catalog[5], postPrice: 2500, lang: 'dz', body: 'prix' }), settings);
  assert.match(other, /annonce 2500 DA mais le produit Pilotix est à 3800 DA : donne seulement le prix de Pilotix, jamais 2500 DA/);
  assert.match(other, /lettres latines, sans mot en lettres arabes/);
  // the words fit several (the bikes): those only
  const two = cmSystem(facts({ caption: 'دراجات أطفال', catalog: [catalog[0], catalog[9]] }), settings);
  assert.match(two, /Produits possibles de la publication \(produits Pilotix trouvés par ses mots\) :\n  #1 velo standard/);
  assert.doesNotMatch(two, /Pouf bébé voiture/);
});

test('the post’s words find its products: rare words count, common ones say nothing (sales guides and variants)', () => {
  const guides = new Map<number, string>([
    [1, '{"brief":"دراجة هوائية للأطفال من 4 إلى 8 سنوات، جودة عالية"}'],
    [10, '{"brief":"الدراجة بمقعد جلد للأطفال، جودة عالية"}'],
    [3, '{"brief":"مقعد تعليم الجلوس للأطفال"}'],
    [2, '{"brief":"سرير وأرجوحة للأطفال مع ناموسية"}'],
    [7, '{"brief":"كرسي أكل للأطفال"}'],
  ]);
  // the owner's chat 2651 (12 Dec 2026): a bike post in Arabic, no price — the two bikes, nothing else
  const bikes = byWords(catalog, guides, 'دراجات أطفال بجودة عالية ومتانة فائقة، من 2 إلى ...');
  assert.deepEqual(bikes.map((p) => p.name).sort(), ['VELO CUIRE', 'velo standard']);
  assert.deepEqual(byWords(catalog, guides, 'مقعد تعليم الجلوس للصغار 👶').map((p) => p.name), ['Pouf bébé voiture']);
  assert.deepEqual(byWords(catalog, guides, 'منتوج رائع للأطفال 😍'), [], 'only words every product has: nothing');
  assert.deepEqual(byWords(catalog, guides, null), []);
});

test('prices only from Pilotix: a message with another price is not sent, the team answers', () => {
  const s: any = { replyPublic: true, showPrice: false, sendPrivate: true, hideSpam: true, hidePhones: true, banned: '' };
  const base: any = { channel: 'facebook', phone: null, alreadyPrivate: false, alreadyPublic: false, tooOld: false, lang: 'dz', body: 'ch7al ?', catalog: [] };
  const withVelo = { ...base, product: catalog[0], place: { wilayaId: 31, wilaya: 'Oran', commune: null, wilayaAr: 'وهران', communeAr: null, home: 600, desk: 400 } };
  const d = (f: any, privateReply: string) => guard({ intent: 'price', hide: false, publicReply: 'Jawbnakom f privé 📩', privateReply, handoff: false, reason: 'prix' }, f, s);
  // its price, the delivery fee, both together, two of them: Pilotix's numbers
  const ok = d(withVelo, 'velo standard b 9 950 DA, w l Oran 600 DA l dar : 10 550 DA. Zouj b 19 900 DA.');
  assert.equal(ok.privateReply, 'velo standard b 9 950 DA, w l Oran 600 DA l dar : 10 550 DA. Zouj b 19 900 DA.');
  assert.equal(ok.handoff, false);
  assert.equal(d(withVelo, 'السعر 9,950 دج').handoff, false, 'a comma between thousands');
  // the post's own price, another product's, a made-up one, in Arabic digits too: the team answers
  for (const wrong of ['velo standard b 2 500 DA', 'Kayen la poussette b 9 800 DA', 'السعر ٨٨٠٠ دج']) {
    const x = d(withVelo, wrong);
    assert.equal(x.privateReply, CM_LINES.team.dz, wrong);
    assert.equal(x.handoff, true);
    assert.match(x.reason, /^Prix \d+ DA pas dans Pilotix : l’équipe répond/);
  }
  // no product found: no price at all
  assert.equal(d(base, 'Salam 👋 b 12 900 DA').privateReply, CM_LINES.team.dz);
  // the possible products (the bikes): their prices only
  assert.equal(d({ ...base, catalog: [catalog[0], catalog[9]] }, 'Kayen b 9 950 DA w b 17 950 DA.').handoff, false);
});

test('a post’s links: its « Commander » button and what it shares, through Facebook’s link shim; never Facebook or chats', () => {
  const links = postLinks({
    call_to_action: { type: 'SHOP_NOW', value: { link: 'https://babyjoydz.net/velo-cuire?utm_source=fb' } },
    attachments: {
      data: [
        { url: 'https://l.facebook.com/l.php?u=https%3A%2F%2Fpilotix.online%2Fbaby-joy-dz%2Fvelo-standard&h=AT0', target: { url: 'https://www.facebook.com/photo.php?fbid=1' } },
        { unshimmed_url: 'https://m.me/babyjoy', subattachments: { data: [{ url: 'https://www.facebook.com/babyjoy/videos/2' }, { unshimmed_url: 'https://babyjoydz.net/velo-cuire?utm_source=fb' }] } },
      ],
    },
  });
  assert.deepEqual(links, ['https://babyjoydz.net/velo-cuire?utm_source=fb', 'https://pilotix.online/baby-joy-dz/velo-standard']);
  assert.deepEqual(postLinks(null), []);
});
