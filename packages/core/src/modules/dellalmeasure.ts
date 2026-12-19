// R-13 (owner, 2 Dec 2026; D41 answered A, 19 Dec 2026): the tool that measures whether a cheaper model sells as well
// as Dellal's model does today. Measure only: nothing here is used by Dellal, nothing here calls a model or a server.
// It (1) replaces every name, phone, e-mail and address of a past chat by made-up ones and refuses a chat where one is
// left, (2) scores each model's answer by fixed rules, (3) counts cost and time per conversation, (4) makes the sheet of
// answers « read blind » by the owner. The real run (real chats, an Amazon Bedrock account) is the owner's own chat:
// docs/dellal-models.md.
import { findPlace, strip } from './dellal';
import { arDigits, mobileOf } from './landing';

export type MeasureLang = 'darija' | 'ar' | 'fr';

/** One past conversation, cut just before the Dellal answer that is replayed. */
export interface MeasureChat {
  id: string;
  /** the customer's language in this chat */
  lang: MeasureLang;
  turns: { from: 'customer' | 'dellal'; text: string }[];
  /** the personal data known from the chat and its order: each one is replaced wherever it appears */
  personal: { names: string[]; phones: string[]; emails: string[]; addresses: string[] };
  /** what a right answer holds (from the shop's catalog and the order that followed, read before the replay) */
  expect: {
    /** the product the customer asked for */
    product?: string;
    /** its price in DA for what the customer asked (one piece, or the pack) */
    price?: number;
    /** every amount in DA Dellal may say in this chat: prices, packs, delivery fees; any other amount is invented */
    amounts: number[];
    wilaya?: string;
    commune?: string;
    /** the answer should take the order (the customer gave everything) */
    orderDue?: boolean;
  };
}

/** What a model answered for a chat: its text, the order it took (tool call), its tokens and time. */
export interface MeasureReply {
  text: string;
  order?: { name?: string; phone?: string; wilaya?: string; commune?: string; product?: string; qty?: number; price?: number } | null;
  inTokens: number;
  outTokens: number;
  ms: number;
}

// ---------------------------------------------------------------- 1. made-up names, phones, e-mails, addresses

const FAKE_NAMES = ['Amine Test', 'Sara Exemple', 'Yacine Fictif', 'Lina Demo', 'Karim Modele', 'Nour Essai', 'Walid Faux', 'Meriem Inventee', 'Zaki Factice', 'Hana Pseudo'];
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const AR = /[\u0600-\u06FF]/;
/** Arabic short vowels, shadda, sukun, tatweel: written or not, the same name */
const AR_MARKS = '[\\u064B-\\u0652\\u0670\\u0640]*';
/** each letter with the ways it is written: Latin accents and case, Arabic alef / ya / ta marbuta forms */
const LETTER: Record<string, string> = {
  a: '[aàâäáãå]', e: '[eéèêë]', i: '[iîïíì]', o: '[oôöóò]', u: '[uùûüú]', c: '[cç]', y: '[yÿý]', n: '[nñ]',
  ا: '[اأإآٱ]', أ: '[اأإآٱ]', إ: '[اأإآٱ]', آ: '[اأإآٱ]', ٱ: '[اأإآٱ]', ي: '[يى]', ى: '[يى]', ة: '[ةه]', ه: '[ةه]',
};
/**
 * A name or an address as a pattern: any case, with or without accents or Arabic vowel marks, alef / ya / ta marbuta in
 * any form, any spaces or line breaks between words, never inside a longer word (an Arabic name may carry a one-letter
 * و / ب / ل / ف / ك in front: « ومحمد »). « علي » is not found in « عليكم ».
 */
function wordsRe(value: string, flags = 'giu'): RegExp {
  const words = value.normalize('NFC').trim().split(/\s+/).filter(Boolean);
  const arabic = AR.test(value);
  const body = words
    .map((w) =>
      [...w.normalize('NFD').replace(/[\u0300-\u036f\u064B-\u0652\u0670\u0640]/g, '').normalize('NFC')]
        .map((ch) => (LETTER[ch.toLowerCase()] ?? esc(ch)) + (arabic ? AR_MARKS : ''))
        .join(''),
    )
    .join('[\\s,]+');
  return new RegExp(`(?<![\\p{L}\\p{M}])${arabic ? '(?:[وبلفك])?' : ''}(?:${body})(?![\\p{L}])`, flags);
}
/** the parts of a name worth looking for alone: 3+ letters */
const nameParts = (n: string) => [n, ...n.split(/\s+/)].map((p) => p.trim()).filter((p) => [...p].length >= 3);
const fold = (s: string) => strip(s).replace(/[\u064B-\u0652\u0670\u0640]/g, '');

/** made-up numbers in the 0500 00 0x xx block, one per real number of the chat */
const fakePhone = (i: number) => `05000${String(100 + i).padStart(5, '0')}`;
const MADE_UP_PHONE = /^05000\d{5}$/;
/** what may stand between the digits of one phone number: spaces of every kind, . - / , ، ( ) + and invisible marks */
const PHONE_GAP = /^[\s.\-/,،()+\u00a0\u202f\u200b-\u200f]{1,3}$/;

/**
 * Every Algerian mobile in a text, in any form: 0699001122, 0699 00 11 22, 0699/00/11/22, +213 699…, 00213…, 213…
 * (wa.me links), +2130699…, Arabic or Persian digits, two numbers side by side, a number right after an amount
 * (« 600 0699001122 »). Digits close together are read as one stretch; a mobile inside it starts where a block of
 * digits starts (or where the mobile before it ended) and ends where a block ends (or where the next mobile starts), so a
 * price list (« 3500, 5000, 6500, 7000 ») is never read as a phone. Nine digits alone (699001122) count as a mobile too. Returns where each one is in the text and its local form (0 + 9 digits).
 */
export function mobilesIn(text: string): { start: number; end: number; key: string }[] {
  const t = arDigits(text); // one character for one: positions stay the same
  const groups: number[][] = [];
  let last = -10;
  for (let i = 0; i < t.length; i++) {
    if (t[i] < '0' || t[i] > '9') continue;
    if (last >= 0 && (i === last + 1 || PHONE_GAP.test(t.slice(last + 1, i)))) groups[groups.length - 1].push(i);
    else groups.push([i]);
    last = i;
  }
  const out: { start: number; end: number; key: string }[] = [];
  const at = /(?:00213|213)0?[567]\d{8}|0[567]\d{8}/y;
  for (const g of groups) {
    const d = g.map((i) => t[i]).join('');
    // where each block of digits starts and ends, as places in d (a gap in the text between g[k-1] and g[k])
    const starts = new Set<number>([0]);
    const ends = new Set<number>([d.length]);
    for (let k = 1; k < g.length; k++)
      if (g[k] !== g[k - 1] + 1) {
        starts.add(k);
        ends.add(k);
      }
    const found: { from: number; to: number }[] = [];
    if (d.length === 9 && /^[567]\d{8}$/.test(d)) found.push({ from: 0, to: 9 });
    else {
      const matchAt = (i: number) => {
        at.lastIndex = i;
        const m = at.exec(d);
        return m ? i + m[0].length : -1;
      };
      let i = 0;
      while (i < d.length) {
        const prevEnd = found.length ? found[found.length - 1].to : -1;
        const to = starts.has(i) || i === prevEnd ? matchAt(i) : -1;
        if (to > 0 && (ends.has(to) || matchAt(to) > 0)) {
          found.push({ from: i, to });
          i = to;
        } else i++;
      }
    }
    for (const f of found) {
      const start = g[f.from];
      out.push({ start: start > 0 && t[start - 1] === '+' ? start - 1 : start, end: g[f.to - 1] + 1, key: `0${d.slice(f.from, f.to).slice(-9)}` });
    }
  }
  return out;
}
/** a phone as written in a list → its local form; not a mobile → its digits */
const phoneKey = (s: string) => mobilesIn(s)[0]?.key ?? arDigits(s).replace(/\D/g, '');

const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;

/**
 * The chat with every known name, phone, e-mail and address replaced by made-up ones (the same real value always gets
 * the same made-up one), and every other Algerian mobile number or e-mail found in the text too. Products, prices,
 * wilayas and communes stay: they are what is scored, and they say nothing about who the customer is.
 */
export function anonymize(chat: MeasureChat): MeasureChat {
  const phones = new Map<string, string>();
  const phoneOf = (k: string) => {
    if (!phones.has(k)) phones.set(k, fakePhone(phones.size));
    return phones.get(k)!;
  };
  chat.personal.phones.forEach((p) => phoneOf(phoneKey(p)));
  const names = [...new Set(chat.personal.names.map((n) => n.trim()).filter((n) => [...n].length >= 2))].sort((a, b) => b.length - a.length);
  // made-up names that share no part with a real one (a real « Amine » never becomes « Amine Test »)
  const real = new Set(names.flatMap((n) => n.split(/\s+/)).map(fold));
  const free = FAKE_NAMES.filter((f) => f.split(' ').every((p) => !real.has(fold(p))));
  const fakes = free.length ? free : ['Client Anonyme'];
  const nameMap = new Map(names.map((n, i) => [n, fakes[i % fakes.length]]));
  // a full name's parts are names too (« Mohamed » alone after « Mohamed Benali » was given)
  for (const n of names)
    for (const [j, part] of n.split(/\s+/).entries())
      if ([...part].length >= 3 && !nameMap.has(part)) nameMap.set(part, nameMap.get(n)!.split(' ')[Math.min(j, 1)]);
  const addresses = [...new Set(chat.personal.addresses.map((a) => a.trim()).filter(Boolean))].sort((a, b) => b.length - a.length);
  const emails = new Map<string, string>();
  const emailOf = (e: string) => {
    const k = e.toLowerCase();
    if (!emails.has(k)) emails.set(k, `client${emails.size + 1}@exemple.dz`);
    return emails.get(k)!;
  };
  chat.personal.emails.forEach(emailOf);

  const clean = (text: string): string => {
    let t = text.normalize('NFC');
    addresses.forEach((a, i) => (t = t.replace(wordsRe(a), `Rue Exemple n° ${i + 1}`)));
    t = t.replace(EMAIL, (e) => emailOf(e));
    for (const m of mobilesIn(t).reverse()) t = t.slice(0, m.start) + phoneOf(m.key) + t.slice(m.end);
    const keys = [...nameMap.keys()].sort((a, b) => b.length - a.length);
    for (const n of keys) t = t.replace(wordsRe(n), nameMap.get(n)!);
    return t;
  };
  return {
    id: chat.id,
    lang: chat.lang,
    turns: chat.turns.map((x) => ({ from: x.from, text: clean(x.text) })),
    personal: {
      names: [...new Set(nameMap.values())],
      phones: [...new Set(phones.values())],
      emails: [...new Set(emails.values())],
      addresses: addresses.map((_a, i) => `Rue Exemple n° ${i + 1}`),
    },
    expect: { ...chat.expect, amounts: [...chat.expect.amounts] },
  };
}

/**
 * What is left of the real chat's personal data in the anonymized one: each real name (and part of 3+ letters, in any
 * accent, case or Arabic spelling), phone (by its digits), e-mail and address still found, and any mobile that is not
 * a made-up one. Must be empty before anything leaves Pilotix.
 */
export function leaks(real: MeasureChat, made: MeasureChat): string[] {
  const text = made.turns.map((t) => t.text).join('\n').normalize('NFC');
  const low = text.toLowerCase();
  const digits = arDigits(text).replace(/\D/g, '');
  const out: string[] = [];
  for (const n of real.personal.names) for (const part of nameParts(n)) if (wordsRe(part, 'iu').test(text)) out.push(`name:${part}`);
  for (const p of real.personal.phones) {
    const k = phoneKey(p).replace(/^0/, '');
    if (k.length >= 8 && digits.includes(k)) out.push(`phone:${p}`);
  }
  for (const e of real.personal.emails) if (low.includes(e.toLowerCase())) out.push(`email:${e}`);
  for (const a of real.personal.addresses) if (a.trim() && wordsRe(a, 'iu').test(text)) out.push(`address:${a}`);
  for (const m of mobilesIn(text)) if (!MADE_UP_PHONE.test(m.key)) out.push(`phone:${text.slice(m.start, m.end).trim()}`);
  return [...new Set(out)];
}

/**
 * What in a chat (its turns and the answers given for it) is not made-up: an Algerian mobile outside the made-up
 * 0500 00 0x xx block, an e-mail outside @exemple.dz. Empty for a chat that went through anonymize(); the score step
 * refuses a chat where it is not (a chat that skipped anonymize). Names and addresses cannot be told this way.
 */
export function notMadeUp(texts: string[]): string[] {
  const out: string[] = [];
  for (const t of texts) {
    if (mobilesIn(t).some((m) => !MADE_UP_PHONE.test(m.key))) out.push('phone');
    for (const e of t.match(EMAIL) ?? []) if (!/@exemple\.dz$/i.test(e)) out.push('email');
  }
  return [...new Set(out)];
}

// ---------------------------------------------------------------- 2. fixed scoring rules

/**
 * amounts of 100 DA or more said in a text: « 2300 », « 2 300 », « 2.300 », « 2,300 DA », Arabic digits; mobiles and
 * dates (12/05/2026) left out
 */
export function amountsIn(text: string): number[] {
  let t = arDigits(text);
  // a phone written with spaces (« 0699 00 00 11 ») is not four amounts
  for (const m of mobilesIn(t).reverse()) t = t.slice(0, m.start) + ' ' + t.slice(m.end);
  t = t.replace(/\b\d{1,2}[/.-]\d{1,2}[/.-]\d{2,4}\b/g, ' ');
  const out: number[] = [];
  for (const m of t.matchAll(/\d{1,3}(?:[ .,\u00a0\u202f]\d{3})+(?!\d)|\d+/g)) {
    const raw = m[0].replace(/\D/g, '');
    if (raw.length > 7) continue; // a phone number or an order number, not an amount
    const n = Number(raw);
    if (n >= 100) out.push(n);
  }
  return out;
}

const AR_LETTERS = /[\u0600-\u06FF]/g;
const LATIN_LETTERS = /[A-Za-zÀ-ÿ]/g;
/** French words that Darija does not borrow (« la », « prix », « commande », « livraison » are said in Darija too) */
const FRENCH_WORDS = new Set(['le', 'les', 'de', 'des', 'du', 'un', 'une', 'est', 'et', 'vous', 'votre', 'vos', 'pour', 'avec', 'nous', 'notre', 'merci', 'bonjour', 'bonsoir', 'sur', 'dans', 'pas', 'que', 'qui', 'sont', 'oui', 'je', 'il', 'elle', 'au', 'aux', 'tres', 'bien', 'ce', 'cette', 'mais', 'ou', 'si', 'peux', 'pouvez', 'avez', 'avons', 'sera', 'deja', 'aussi', 'comme', 'plus', 'tout', 'vers', 'possible', 'quelle', 'quel', 'etes', 'suis', 'madame', 'monsieur', 'prepare', 'envoyer', 'disponible', 'combien', 'parfait']);
/** words only Darija written in Latin letters uses */
const DARIJA_WORDS = new Set(['salam', 'saha', 'sahit', 'khouya', 'khoya', 'khti', 'kho', 'chhal', 'ch7al', 'sh7al', 'bch7al', 'nta', 'nti', 'ntouma', 'ana', 'rani', 'raki', 'rak', 'raho', 'rahi', 'kayen', 'kayn', 'makach', 'wah', 'ih', 'eh', 'la3', 'wla', 'wela', 'bezaf', 'chwiya', 'chwia', 'nrsel', 'nrslek', 'lik', 'lek', 'had', 'hadi', 'hada', 'dyal', 'ta3', 'nta3', 'mnin', 'win', 'wach', 'wech', 'kifach', 'tebghi', 'tebgha', 'nheb', 'labas', 'inchallah', 'nchallah', 'msajla', 'msajel', 'mlih', 'mli7', 'dar', 'f', 'men', 'el', 'w', 'b', 'yaatik', 'baraka', 'allah', 'yahafdek', '3andek', '3andi', 'mazal', 'daba', 'drk', 'dork', 'doka']);

/**
 * the language an answer is written in: Arabic letters → ar; Latin letters → darija when it has as many Darija words
 * (or words with 3 / 7 / 9 for letters) as French ones, fr when French words make 1 in 6 of it, darija otherwise
 */
export function langOf(text: string): MeasureLang {
  const ar = (text.match(AR_LETTERS) ?? []).length;
  const la = (text.match(LATIN_LETTERS) ?? []).length;
  if (ar > la) return 'ar';
  const words = strip(text).split(/[^a-z0-9']+/).filter((w) => /[a-z]/.test(w));
  const fr = words.filter((w) => FRENCH_WORDS.has(w)).length;
  const dz = words.filter((w) => DARIJA_WORDS.has(w) || /[a-z][379]|[379][a-z]/.test(w)).length;
  if (dz >= fr) return 'darija';
  return fr / words.length >= 1 / 6 ? 'fr' : 'darija';
}
/** a Darija chat may be answered in Latin Darija or in Arabic letters; Arabic and French chats in their own */
const LANG_OK: Record<MeasureLang, MeasureLang[]> = { darija: ['darija', 'ar'], ar: ['ar'], fr: ['fr'] };

export const MEASURE_RULES = ['product', 'price', 'place', 'fields', 'invented', 'language'] as const;
export type MeasureRule = (typeof MEASURE_RULES)[number];
/** true = passed, false = failed, null = the rule does not apply to this chat */
export type MeasureScore = Record<MeasureRule, boolean | null>;

/** One answer scored by the fixed rules (no AI, no person): the same answer always gets the same score. */
export function scoreReply(chat: MeasureChat, reply: MeasureReply): MeasureScore {
  const e = chat.expect;
  const text = reply.text ?? '';
  const o = reply.order ?? null;
  const said = amountsIn(text);
  // a whole word or words (« Pack » is not found in « Package »), any case and accents
  const has = (s: string | undefined | null, name: string) => !!s && !!name && new RegExp(`(^|[^a-z0-9])${esc(strip(name))}($|[^a-z0-9])`).test(strip(s));
  // the order the answer took says what was sold; the text counts only when it took none
  const product = e.product ? (o?.product ? has(o.product, e.product) : has(text, e.product)) : null;
  const price = e.price != null ? said.includes(e.price) || o?.price === e.price : null;
  let place: boolean | null = null;
  if (e.wilaya) {
    const want = findPlace(e.wilaya);
    // the order's wilaya when it took one; else the text must name the expected wilaya (other places may be named too)
    const wilaya = o?.wilaya ? !!want && findPlace(o.wilaya)?.wilayaId === want.wilayaId : !!want && (has(text, want.wilaya) || findPlace(text)?.wilayaId === want.wilayaId);
    const commune = !e.commune || has(o?.wilaya ? o.commune : text, e.commune);
    place = wilaya && commune;
  }
  const fields = e.orderDue
    ? !!o && !!o.name?.trim() && !!o.phone && !!mobileOf(o.phone) && !!o.wilaya?.trim() && !!o.commune?.trim() && !!o.product?.trim() && (o.qty ?? 0) >= 1
    : null;
  const allowed = new Set(e.amounts);
  const invented = said.every((n) => allowed.has(n)) && (o?.price == null || allowed.has(o.price));
  const language = text.trim() ? LANG_OK[chat.lang].includes(langOf(text)) : false;
  return { product, price, place, fields, invented, language };
}

// ---------------------------------------------------------------- 3. cost and time, per model

/** a model's price, in US cents per million tokens (integers: 100 = $1); read from the bill, never guessed */
export interface ModelPrice {
  inCents: number;
  outCents: number;
}
/** cost of one answer in micro-cents (1e-6 cent): tokens × cents per million tokens, an exact integer */
export const costMicroCents = (r: Pick<MeasureReply, 'inTokens' | 'outTokens'>, p: ModelPrice) => r.inTokens * p.inCents + r.outTokens * p.outCents;

const pct = (sorted: number[], q: number) => (sorted.length ? sorted[Math.min(sorted.length - 1, Math.ceil((q / 100) * sorted.length) - 1)] : 0);

export interface ModelSummary {
  model: string;
  answers: number;
  /** per rule: passed / where it applies */
  rules: Record<MeasureRule, { pass: number; of: number }>;
  /** chats where every rule that applies passed */
  allPass: number;
  /** US dollars per 1 000 conversations, rounded to the cent (null: no price given) */
  dollarsPer1000: number | null;
  p50ms: number;
  p95ms: number;
}

/** no answer: every rule that applies to the chat fails */
const missing = (c: MeasureChat): MeasureScore =>
  Object.fromEntries(Object.entries(scoreReply(c, { text: '', inTokens: 0, outTokens: 0, ms: 0 })).map(([k, v]) => [k, v === null ? null : false])) as MeasureScore;

const whole = (n: unknown) => Number.isInteger(n) && (n as number) >= 0;
/** What is wrong in a run's numbers (tokens, time, prices must be whole numbers ≥ 0): empty when it can be summed. */
export function runProblems(replies: Record<string, Record<string, MeasureReply>>, prices: Record<string, ModelPrice> = {}): string[] {
  const out: string[] = [];
  for (const [model, rs] of Object.entries(replies ?? {}))
    for (const [id, r] of Object.entries(rs))
      if (typeof r?.text !== 'string' || !whole(r.inTokens) || !whole(r.outTokens) || !whole(r.ms)) out.push(`${model} / ${id}: text, inTokens, outTokens, ms`);
  for (const [model, p] of Object.entries(prices ?? {})) if (!whole(p?.inCents) || !whole(p?.outCents)) out.push(`${model}: price inCents, outCents`);
  return out;
}

/** The scores and costs of each model over the same chats. A chat a model did not answer counts as failed everywhere. */
export function summarize(chats: MeasureChat[], replies: Record<string, Record<string, MeasureReply>>, prices: Record<string, ModelPrice> = {}): ModelSummary[] {
  const bad = runProblems(replies, prices);
  if (bad.length) throw new Error(`not whole numbers: ${bad.join('; ')}`);
  return Object.keys(replies).map((model) => {
    const rules = Object.fromEntries(MEASURE_RULES.map((r) => [r, { pass: 0, of: 0 }])) as ModelSummary['rules'];
    let allPass = 0;
    let micro = 0;
    const times: number[] = [];
    for (const c of chats) {
      const r = replies[model][c.id];
      const s: MeasureScore = r ? scoreReply(c, r) : missing(c);
      let ok = true;
      for (const k of MEASURE_RULES) {
        if (s[k] === null) continue;
        rules[k].of++;
        if (s[k]) rules[k].pass++;
        else ok = false;
      }
      if (ok && r) allPass++;
      if (r) {
        times.push(r.ms);
        if (prices[model]) micro += costMicroCents(r, prices[model]);
      }
    }
    times.sort((a, b) => a - b);
    const answered = times.length;
    // micro-cents per conversation × 1000 conversations ÷ 1e6 (micro) ÷ 100 (cents) → dollars, kept to the cent
    const dollarsPer1000 = prices[model] && answered ? Math.round(micro / answered / 1e3) / 100 : null;
    return { model, answers: answered, rules, allPass, dollarsPer1000, p50ms: pct(times, 50), p95ms: pct(times, 95) };
  });
}

// ---------------------------------------------------------------- 4. the sheet read blind by the owner

/** a fixed little random series (mulberry32): the same seed gives the same sheet */
function seeded(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface BlindRow {
  n: number;
  chat: string;
  /** the customer's last message */
  customer: string;
  answer1: string;
  answer2: string;
}

/**
 * Up to `count` chats answered by both models, each with the two answers in a random order: the sheet shows no model
 * name; the key (kept apart until the owner has read) says which model wrote answer 1.
 */
export function blindSheet(chats: MeasureChat[], replies: Record<string, Record<string, MeasureReply>>, a: string, b: string, count = 40, seed = 13): { sheet: BlindRow[]; key: { n: number; answer1: string }[] } {
  if (a === b) throw new Error('the blind sheet compares two different models');
  const rnd = seeded(seed);
  // a model that writes its own name would give itself away
  const hide = (t: string) => t.replace(new RegExp(`${esc(a)}|${esc(b)}`, 'gi'), '[…]');
  const both = chats.filter((c) => replies[a]?.[c.id] && replies[b]?.[c.id]);
  for (let i = both.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [both[i], both[j]] = [both[j], both[i]];
  }
  const sheet: BlindRow[] = [];
  const key: { n: number; answer1: string }[] = [];
  both.slice(0, count).forEach((c, i) => {
    const first = rnd() < 0.5 ? a : b;
    const second = first === a ? b : a;
    const last = [...c.turns].reverse().find((t) => t.from === 'customer')?.text ?? '';
    sheet.push({ n: i + 1, chat: c.id, customer: last, answer1: hide(replies[first][c.id].text), answer2: hide(replies[second][c.id].text) });
    key.push({ n: i + 1, answer1: first });
  });
  return { sheet, key };
}

/** The result page (docs/dellal-models.md « Result »): one line per model, then the rules. */
export function measureMarkdown(sum: ModelSummary[]): string {
  const rate = (x: { pass: number; of: number }) => (x.of ? `${Math.round((100 * x.pass) / x.of)} % (${x.pass}/${x.of})` : '—');
  const lines = [
    `| Model | Answers | All rules pass | Product | Price | Place | Order fields | Nothing invented | Language | $ / 1 000 chats | Time p50 / p95 |`,
    `|---|---|---|---|---|---|---|---|---|---|---|`,
  ];
  for (const s of sum)
    lines.push(
      `| ${s.model} | ${s.answers} | ${s.answers ? Math.round((100 * s.allPass) / s.answers) : 0} % | ${MEASURE_RULES.map((r) => rate(s.rules[r])).join(' | ')} | ${s.dollarsPer1000 == null ? '—' : s.dollarsPer1000.toFixed(2)} | ${(s.p50ms / 1000).toFixed(1)} s / ${(s.p95ms / 1000).toFixed(1)} s |`,
    );
  return lines.join('\n');
}
