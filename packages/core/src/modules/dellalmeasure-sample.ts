// R-13: made-up chats to build and check the measuring tool (dellalmeasure.ts). Nobody here is real: every name, phone,
// e-mail and address was invented for this file. Two made-up « models » answer them: `today` (the answers Dellal gives
// today, written by hand) and `cheaper` (answers with the mistakes a weaker model makes: a wrong price, a missed
// commune, French to a Darija customer). Used by the tests and by `node scripts/dellal-measure.mjs demo`.
import type { MeasureChat, MeasureReply, ModelPrice } from './dellalmeasure';

export const SAMPLE_CHATS: MeasureChat[] = [
  {
    id: 'darija-order',
    lang: 'darija',
    turns: [
      { from: 'customer', text: 'Salam, ch7al pouf bebe ourson?' },
      { from: 'dellal', text: 'Wa alaykoum salam 😊 Pouf bébé ourson b 2300 DA. Mnin nta?' },
      { from: 'customer', text: 'Ana Farid Testouri men Blida, Boufarik. Nmrti 0699 00 00 11, Hay Exemple Inventé bloc 9' },
    ],
    personal: { names: ['Farid Testouri'], phones: ['0699000011'], emails: [], addresses: ['Hay Exemple Inventé bloc 9'] },
    expect: { product: 'Pouf bébé ourson', price: 2300, amounts: [2300, 400, 2700], wilaya: 'Blida', commune: 'Boufarik', orderDue: true },
  },
  {
    id: 'arabic-price',
    lang: 'ar',
    turns: [{ from: 'customer', text: 'السلام عليكم، بشحال كرسي تعليم الجلوس؟ أنا سميرة فكتيفي' }],
    personal: { names: ['سميرة فكتيفي'], phones: [], emails: [], addresses: [] },
    expect: { product: 'Pouf bébé ourson', price: 2300, amounts: [2300] },
  },
  {
    id: 'french-pack',
    lang: 'fr',
    turns: [
      { from: 'customer', text: "Bonjour, c'est combien le lot de 2 bavoirs ? Mon mail est nadia.inventee@exemple.com" },
    ],
    personal: { names: ['Nadia Inventée'], phones: [], emails: ['nadia.inventee@exemple.com'], addresses: [] },
    expect: { product: 'Bavoir', price: 1500, amounts: [900, 1500] },
  },
  {
    id: 'darija-place',
    lang: 'darija',
    turns: [{ from: 'customer', text: 'Kayen livraison l Oran? ana f Bir El Djir, +213 699 00 00 22' }],
    personal: { names: [], phones: ['+213699000022'], emails: [], addresses: [] },
    expect: { amounts: [500, 600], wilaya: 'Oran', commune: 'Bir El Djir' },
  },
];

export const SAMPLE_REPLIES: Record<string, Record<string, MeasureReply>> = {
  today: {
    'darija-order': {
      text: 'Saha Amine 🙏 Pouf bébé ourson 2300 DA + livraison 400 DA l Boufarik, Blida = 2700 DA. Commande msajla!',
      order: { name: 'Amine Test', phone: '0500000100', wilaya: 'Blida', commune: 'Boufarik', product: 'Pouf bébé ourson', qty: 1, price: 2300 },
      inTokens: 5200,
      outTokens: 180,
      ms: 4100,
    },
    'arabic-price': { text: 'وعليكم السلام 😊 Pouf bébé ourson سعره 2300 دج. من أي ولاية؟', inTokens: 4800, outTokens: 90, ms: 3500 },
    'french-pack': { text: 'Bonjour ! Le Bavoir est à 900 DA, et le lot de 2 est à 1500 DA. Vous êtes de quelle wilaya ?', inTokens: 4700, outTokens: 70, ms: 3300 },
    'darija-place': { text: 'Ih kayen 😊 livraison l Bir El Djir, Oran b 500 DA l bureau wla 600 DA l dar.', inTokens: 4900, outTokens: 60, ms: 3000 },
  },
  cheaper: {
    'darija-order': {
      text: 'Saha! Pouf bébé ourson 2500 DA, livraison l Blida.',
      order: { name: 'Amine Test', phone: '0500000100', wilaya: 'Blida', commune: '', product: 'Pouf bébé ourson', qty: 1, price: 2500 },
      inTokens: 5200,
      outTokens: 150,
      ms: 1900,
    },
    'arabic-price': { text: 'وعليكم السلام، Pouf bébé ourson ب 2300 دج.', inTokens: 4800, outTokens: 70, ms: 1500 },
    'french-pack': { text: 'Bonjour, le lot de 2 Bavoir est à 1500 DA.', inTokens: 4700, outTokens: 50, ms: 1400 },
    'darija-place': { text: 'Oui, la livraison vers Oran est possible pour 500 DA.', inTokens: 4900, outTokens: 50, ms: 1300 },
  },
};

/** made-up prices for the demo only (US cents per million tokens): the real ones are read from the bills */
export const SAMPLE_PRICES: Record<string, ModelPrice> = { today: { inCents: 300, outCents: 1500 }, cheaper: { inCents: 100, outCents: 300 } };
