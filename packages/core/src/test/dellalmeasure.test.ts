// R-13: the tool that measures a cheaper model for Dellal, on made-up chats only (nothing calls a model or a server).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { amountsIn, anonymize, notMadeUp, blindSheet, costMicroCents, langOf, leaks, MeasureChat, measureMarkdown, scoreReply, summarize } from '../modules/dellalmeasure';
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
