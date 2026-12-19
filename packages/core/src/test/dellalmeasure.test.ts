// R-13: the tool that measures a cheaper model for Dellal, on made-up chats only (nothing calls a model or a server).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { amountsIn, anonymize, mobilesIn, notMadeUp, blindSheet, costMicroCents, langOf, leaks, MeasureChat, measureMarkdown, MeasureReply, scoreReply, summarize } from '../modules/dellalmeasure';
import { SAMPLE_CHATS, SAMPLE_PRICES, SAMPLE_REPLIES } from '../modules/dellalmeasure-sample';

const byId = (id: string) => SAMPLE_CHATS.find((c) => c.id === id)!;
const all = (c: MeasureChat) => c.turns.map((t) => t.text).join('\n');

test('anonymize: names, phones (any form), e-mails and addresses replaced; products, prices, places kept', () => {
  for (const real of SAMPLE_CHATS) {
    const made = anonymize(real);
    assert.deepEqual(leaks(real, made), [], real.id);
    assert.deepEqual(made.expect, real.expect, 'what is scored stays');
  }
  const o = all(anonymize(byId('darija-order')));
  assert.ok(!/Farid|Testouri|0699|Hay Exemple Invent/.test(o), o);
  assert.match(o, /Amine Test/);
  assert.match(o, /Rue Exemple n° 1/);
  assert.match(o, /Boufarik/);
  assert.match(o, /2300 DA/);
  const p = all(anonymize(byId('darija-place')));
  assert.ok(!p.includes('699 00 00 22'), p);
  assert.match(p, /0500000100/, '+213 form replaced by a made-up local number');
  assert.match(all(anonymize(byId('french-pack'))), /client1@exemple\.dz/);
  assert.ok(!all(anonymize(byId('arabic-price'))).includes('سميرة'));
});

test('anonymize: the same real number always gets the same made-up one; a mobile not listed is replaced too', () => {
  const real: MeasureChat = {
    id: 'x',
    lang: 'darija',
    turns: [
      { from: 'customer', text: 'nmrti 0699000033 wla 0699 00 00 33, w khouya ٠٦٩٩٠٠٠٠٤٤' },
      { from: 'dellal', text: 'Saha, 0699-00-00-33 msajel' },
    ],
    personal: { names: [], phones: ['0699000033'], emails: [], addresses: [] },
    expect: { amounts: [] },
  };
  const made = anonymize(real);
  const t = all(made);
  assert.equal(t.match(/0500000100/g)?.length, 3, t);
  assert.match(t, /0500000101/, 'the Arabic-digit number not listed is replaced too');
  assert.deepEqual(leaks(real, made), []);
});

test('notMadeUp: a chat that skipped anonymize is refused by the score step', () => {
  for (const c of SAMPLE_CHATS) assert.deepEqual(notMadeUp(anonymize(c).turns.map((t) => t.text)), [], c.id);
  assert.deepEqual(notMadeUp(all(byId('darija-place')).split('\n')), ['phone']);
  assert.deepEqual(notMadeUp(all(byId('french-pack')).split('\n')), ['email']);
  assert.deepEqual(notMadeUp(['nmrti 0500000100, client1@exemple.dz']), []);
});

test('leaks: a name, phone, e-mail or address left behind is found', () => {
  const real = byId('darija-order');
  const bad = { ...anonymize(real), turns: [{ from: 'customer' as const, text: 'Farid, 0699 00 00 11, Hay Exemple Inventé bloc 9' }] };
  const l = leaks(real, bad);
  assert.ok(l.includes('name:Farid'), String(l));
  assert.ok(l.some((x) => x.startsWith('phone:')), String(l));
  assert.ok(l.some((x) => x.startsWith('address:')), String(l));
  // a name inside another word is not a leak (« Farida » is not « Farid »… but the rule is per whole word)
  assert.deepEqual(leaks({ ...real, personal: { ...real.personal, names: ['Ali'], phones: [], addresses: [] } }, { ...real, turns: [{ from: 'customer', text: 'Alimentation' }] }), []);
});

test('amounts and language are read without AI', () => {
  assert.deepEqual(amountsIn('2 300 DA, 2.300, ٢٣٠٠ دج, 50 DA, 0699000011, 0699 00 00 11, +213 699 00 00 11'), [2300, 2300, 2300]);
  assert.equal(langOf('Saha khouya, ch7al tebghi?'), 'darija');
  assert.equal(langOf('Bonjour, la livraison est à 500 DA pour vous'), 'fr');
  assert.equal(langOf('السلام عليكم، السعر 2300 دج'), 'ar');
});

test('scoreReply: the fixed rules pass the right answer and catch each mistake', () => {
  const c = byId('darija-order');
  assert.deepEqual(scoreReply(c, SAMPLE_REPLIES.today['darija-order']), { product: true, price: true, place: true, fields: true, invented: true, language: true });
  assert.deepEqual(scoreReply(c, SAMPLE_REPLIES.cheaper['darija-order']), { product: true, price: false, place: false, fields: false, invented: false, language: true });
  const place = byId('darija-place');
  assert.deepEqual(scoreReply(place, SAMPLE_REPLIES.cheaper['darija-place']), { product: null, price: null, place: false, fields: null, invented: true, language: false });
  // an empty answer never passes « language »
  assert.equal(scoreReply(place, { text: ' ', inTokens: 0, outTokens: 0, ms: 0 }).language, false);
});

test('summarize: pass rates, cost per 1000 chats (integers), p50/p95 time; a missing answer fails what applies', () => {
  const s = summarize(SAMPLE_CHATS, SAMPLE_REPLIES, SAMPLE_PRICES);
  const today = s.find((x) => x.model === 'today')!;
  const cheaper = s.find((x) => x.model === 'cheaper')!;
  assert.equal(today.allPass, 4);
  assert.equal(cheaper.allPass, 2);
  assert.deepEqual(today.rules.place, { pass: 2, of: 2 });
  assert.equal(costMicroCents({ inTokens: 1_000_000, outTokens: 0 }, { inCents: 300, outCents: 1500 }), 300_000_000);
  // today: (5200+4800+4700+4900)×300 + (180+90+70+60)×1500 = 5 880 000 + 600 000 µ¢ for 4 chats → 1 620 000 µ¢ each → $16.20 / 1000
  assert.equal(today.dollarsPer1000, 16.2);
  assert.equal(today.p50ms, 3300);
  assert.equal(today.p95ms, 4100);
  const { 'darija-order': _gone, ...rest } = SAMPLE_REPLIES.cheaper;
  const m = summarize(SAMPLE_CHATS, { cheaper: rest }, {}).find((x) => x.model === 'cheaper')!;
  assert.equal(m.answers, 3);
  assert.equal(m.dollarsPer1000, null, 'no price given → no cost, never a guess');
  assert.deepEqual(m.rules.fields, { pass: 0, of: 1 });
  assert.match(measureMarkdown(s), /\| today \| 4 \| 100 % \|/);
});

test('blindSheet: no model name on the sheet, both orders used, the same seed gives the same sheet', () => {
  const a = blindSheet(SAMPLE_CHATS, SAMPLE_REPLIES, 'today', 'cheaper', 40, 7);
  assert.equal(a.sheet.length, 4);
  assert.ok(!JSON.stringify(a.sheet).includes('today') && !JSON.stringify(a.sheet).includes('cheaper'));
  for (const r of a.sheet) {
    const first = a.key.find((k) => k.n === r.n)!.answer1;
    assert.equal(r.answer1, SAMPLE_REPLIES[first][r.chat].text);
  }
  assert.deepEqual(blindSheet(SAMPLE_CHATS, SAMPLE_REPLIES, 'today', 'cheaper', 40, 7), a);
  const firsts = new Set(Array.from({ length: 20 }, (_x, i) => blindSheet(SAMPLE_CHATS, SAMPLE_REPLIES, 'today', 'cheaper', 40, i).key.map((k) => k.answer1)).flat());
  assert.deepEqual([...firsts].sort(), ['cheaper', 'today']);
  assert.equal(blindSheet(SAMPLE_CHATS, SAMPLE_REPLIES, 'today', 'cheaper', 2, 7).sheet.length, 2);
});

// Review round 1 (Sonnet, 19 Dec 2026): each input below got past the first version.
const one = (names: string[], text: string, phones: string[] = [], addresses: string[] = []): { real: MeasureChat; made: MeasureChat; t: string } => {
  const real: MeasureChat = { id: 'r', lang: 'darija', turns: [{ from: 'customer', text }], personal: { names, phones, emails: [], addresses }, expect: { amounts: [] } };
  const made = anonymize(real);
  return { real, made, t: all(made) };
};

test('names in any Arabic spelling or Latin accent are replaced and never cut a longer word', () => {
  for (const [name, text] of [
    ['محمد', 'انا مُحَمَّد'],
    ['أحمد', 'انا احمد و إحمد'],
    ['عيسى', 'عيسي هنا'],
    ['فاطمة', 'فاطمه هنا'],
    ['Mohamed Benali', 'Mohamed Bénali, BENALI'],
  ]) {
    const { real, made, t } = one([name], text);
    assert.deepEqual(leaks(real, made), [], `${name} → ${t}`);
  }
  assert.equal(one(['علي'], 'السلام عليكم يا خويا').t, 'السلام عليكم يا خويا');
  assert.equal(one(['محمد بن علي'], 'محمدي').t, 'محمدي');
  assert.ok(!one(['علي'], 'انا وعلي').t.includes('علي'));
});

test('a real name that is also a made-up one is still replaced, and the chat passes', () => {
  const { real, made, t } = one(['Amine Benali'], 'salam Amine Benali, Amine');
  assert.deepEqual(leaks(real, made), [], t);
  assert.ok(!/Amine/.test(t), t);
});

test('every mobile is found, listed or not, in any form', () => {
  for (const text of [
    'livraison 600 0699001122',
    '0699001122 0777889900',
    'wa.me/213699001122',
    '213 699 00 11 22',
    '0699/00/11/22',
    '0699\t00\t11\t22',
    '0699\u202f00\u202f11\u202f22',
    '0699،00،11،22',
    '+2130699001122',
    '+ 213 699001122',
    'nmrti699001122',
  ]) {
    const { real, made, t } = one([], text);
    assert.deepEqual(leaks(real, made), [], `${JSON.stringify(text)} → ${t}`);
    assert.deepEqual(notMadeUp([t]), [], t);
    assert.deepEqual(notMadeUp([text]), ['phone'], text);
  }
  assert.match(one([], 'livraison 600 0699001122').t, /^livraison 600 0500000100$/);
});

test('an address typed with other spaces or line breaks is replaced', () => {
  const { real, made, t } = one([], '12  rue Didouche\nMourad, Alger', [], ['12 rue Didouche Mourad']);
  assert.deepEqual(leaks(real, made), [], t);
  assert.match(t, /Rue Exemple n° 1, Alger/);
});

test('Darija with French words stays Darija; short French stays French', () => {
  for (const s of ['salam khouya chhal el prix', 'Wah, nrsel lik had la commande', 'nta 3andek la livraison']) assert.equal(langOf(s), 'darija', s);
  assert.equal(langOf('Très bien, je prépare l’envoi'), 'fr');
  assert.equal(langOf('Oui, la livraison vers Oran est possible pour 500 DA.'), 'fr');
});

test('amounts: comma thousands, dates left out; product by whole word, the order wins; place among several', () => {
  assert.deepEqual(amountsIn('2,300 DA le 12/05/2026'), [2300]);
  const c: MeasureChat = { id: 'p', lang: 'fr', turns: [], personal: { names: [], phones: [], emails: [], addresses: [] }, expect: { product: 'Pack', amounts: [], wilaya: 'Oran' } };
  const r = (text: string, order?: MeasureReply['order']) => scoreReply(c, { text, order, inTokens: 0, outTokens: 0, ms: 0 });
  assert.equal(r('le Package est là').product, false);
  assert.equal(r('le Pack est là').product, true);
  assert.equal(r('le Pack est là', { product: 'Bavoir', wilaya: 'Oran' }).product, false);
  assert.equal(r('livraison à Alger 600 DA et Oran').place, true);
});

test('the blind sheet hides model names written in the answers; bad numbers are refused', () => {
  const replies = { m1: { x: { text: 'Je suis m1', inTokens: 1, outTokens: 1, ms: 1 } }, m2: { x: { text: 'ok', inTokens: 1, outTokens: 1, ms: 1 } } };
  const chats: MeasureChat[] = [{ id: 'x', lang: 'fr', turns: [{ from: 'customer', text: 'bonjour' }], personal: { names: [], phones: [], emails: [], addresses: [] }, expect: { amounts: [] } }];
  assert.ok(!JSON.stringify(blindSheet(chats, replies, 'm1', 'm2').sheet).includes('m1'));
  assert.throws(() => blindSheet(chats, replies, 'm1', 'm1'));
  assert.throws(() => summarize(chats, { m1: { x: { text: 'a', inTokens: Number.NaN, outTokens: 1, ms: 1 } } }, {}));
  assert.throws(() => summarize(chats, replies, { m1: { inCents: 1.5, outCents: 1 } }));
});

// Review round 2 (Sonnet, 19 Dec 2026): a price list was read as a phone.
test('a list of prices is never a phone; a 2-in-1 number run still is', () => {
  for (const text of ['Prix: 3500, 5000, 6500, 7000 DA', '3500 - 5060 - 5070 - 5080', 'les packs 1500 0600 DA']) {
    assert.deepEqual(mobilesIn(text), [], text);
    assert.equal(one([], text).t, text);
  }
  assert.deepEqual(amountsIn('Prix: 3500, 5000, 6500, 7000 DA'), [3500, 5000, 6500, 7000]);
  const c: MeasureChat = { id: 'l', lang: 'fr', turns: [], personal: { names: [], phones: [], emails: [], addresses: [] }, expect: { price: 5000, amounts: [3500, 5000, 6500, 7000] } };
  const s = scoreReply(c, { text: 'Le prix : 3500, 5000, 6500, 7000 DA selon le pack', inTokens: 0, outTokens: 0, ms: 0 });
  assert.equal(s.price, true);
  assert.equal(s.invented, true);
  assert.equal(mobilesIn('06990011220777889900').length, 2);
  assert.deepEqual(summarize(SAMPLE_CHATS, SAMPLE_REPLIES, undefined).length, 2);
});
