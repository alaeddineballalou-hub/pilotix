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

const FAKE_NAMES = ['Amine Test', 'Sara Exemple', 'Yacine Fictif', 'Lina Demo', 'Karim Modele', 'Nour Essai', 'Walid Faux', 'Meriem Inventee'];
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** a phone as its digits only, local form (0 + 9 digits) when it is an Algerian number */
const phoneKey = (s: string) => {
  const d = arDigits(s).replace(/[^\d+]/g, '').replace(/^(\+|00)213/, '0');
  return d.length === 9 && /^[567]/.test(d) ? `0${d}` : d;
};
/** made-up numbers in the 0500 00 0x xx block, one per real number of the chat */
const fakePhone = (i: number) => `05000${String(100 + i).padStart(5, '0')}`;

/** every run of digits (Western or Arabic) that could be a phone: 9 to 14 digits with spaces, dots, dashes, +, between */
const PHONE_RUN = /(?:\+|00)?[0-9٠-٩۰-۹](?:[0-9٠-٩۰-۹]|[ .\-\u00a0](?=[0-9٠-٩۰-۹])){7,16}/g;
const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;

/**
 * The chat with every known name, phone, e-mail and address replaced by made-up ones (the same real value always gets
 * the same made-up one), and every other Algerian mobile number or e-mail found in the text too. Products, prices,
 * wilayas and communes stay: they are what is scored, and they say nothing about who the customer is.
 */
export function anonymize(chat: MeasureChat): MeasureChat {
  const phones = new Map<string, string>();
  const phoneOf = (raw: string) => {
    const k = phoneKey(raw);
    if (!phones.has(k)) phones.set(k, fakePhone(phones.size));
    return phones.get(k)!;
  };
  chat.personal.phones.forEach(phoneOf);
  const names = [...new Set(chat.personal.names.map((n) => n.trim()).filter((n) => n.length >= 2))].sort((a, b) => b.length - a.length);
  const nameMap = new Map(names.map((n, i) => [n, FAKE_NAMES[i % FAKE_NAMES.length]]));
  // a full name's parts are names too (« Mohamed » alone after « Mohamed Benali » was given)
  for (const n of names)
    for (const [j, part] of n.split(/\s+/).entries())
      if (part.length >= 3 && !nameMap.has(part)) nameMap.set(part, nameMap.get(n)!.split(' ')[Math.min(j, 1)]);
  const addresses = [...new Set(chat.personal.addresses.map((a) => a.trim()).filter(Boolean))].sort((a, b) => b.length - a.length);
  const emails = new Map<string, string>();
  const emailOf = (e: string) => {
    const k = e.toLowerCase();
    if (!emails.has(k)) emails.set(k, `client${emails.size + 1}@exemple.dz`);
    return emails.get(k)!;
  };
  chat.personal.emails.forEach(emailOf);

  const clean = (text: string): string => {
    let t = text;
    addresses.forEach((a, i) => (t = t.replace(new RegExp(esc(a), 'gi'), `Rue Exemple n° ${i + 1}`)));
    t = t.replace(EMAIL, (e) => emailOf(e));
    t = t.replace(PHONE_RUN, (run) => {
      const k = phoneKey(run);
      return phones.has(k) || mobileOf(run) ? phoneOf(run) : run;
    });
    const keys = [...nameMap.keys()].sort((a, b) => b.length - a.length);
    for (const n of keys) {
      const arabic = /[\u0600-\u06FF]/.test(n);
      const re = arabic ? new RegExp(esc(n), 'g') : new RegExp(`(^|[^\\p{L}])${esc(n)}(?=$|[^\\p{L}])`, 'giu');
      t = arabic ? t.replace(re, nameMap.get(n)!) : t.replace(re, (_m, pre: string) => `${pre}${nameMap.get(n)}`);
    }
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
 * What is left of the real chat's personal data in the anonymized one: each real name (and part of 3+ letters),
 * phone (by its digits), e-mail and address still found. Must be empty before anything leaves Pilotix.
 */
export function leaks(real: MeasureChat, made: MeasureChat): string[] {
  const text = made.turns.map((t) => t.text).join('\n');
  const low = text.toLowerCase();
  const digits = arDigits(text).replace(/\D/g, '');
  const out: string[] = [];
  for (const n of real.personal.names)
    for (const part of [n, ...n.split(/\s+/)].map((p) => p.trim()).filter((p) => p.length >= 3)) {
      const arabic = /[\u0600-\u06FF]/.test(part);
      const hit = arabic ? text.includes(part) : new RegExp(`(^|[^\\p{L}])${esc(part.toLowerCase())}($|[^\\p{L}])`, 'u').test(low);
      if (hit) out.push(`name:${part}`);
    }
  for (const p of real.personal.phones) {
    const k = phoneKey(p).replace(/^0/, '');
    if (k.length >= 8 && digits.includes(k)) out.push(`phone:${p}`);
  }
  for (const e of real.personal.emails) if (low.includes(e.toLowerCase())) out.push(`email:${e}`);
  for (const a of real.personal.addresses) if (a.trim() && low.includes(a.trim().toLowerCase())) out.push(`address:${a}`);
  // any Algerian mobile left in the text that is not one of the made-up ones
  for (const run of text.match(PHONE_RUN) ?? []) if (mobileOf(run) && !made.personal.phones.includes(phoneKey(run))) out.push(`phone:${run.trim()}`);
  return [...new Set(out)];
}

/**
 * What in a chat (its turns and the answers given for it) is not made-up: an Algerian mobile outside the made-up
 * 0500 00 0x xx block, an e-mail outside @exemple.dz. Empty for a chat that went through anonymize(); the score step
 * refuses a chat where it is not (a chat that skipped anonymize).
 */
export function notMadeUp(texts: string[]): string[] {
  const out: string[] = [];
  for (const t of texts) {
    for (const run of t.match(PHONE_RUN) ?? []) if (mobileOf(run) && !/^05000\d{5}$/.test(phoneKey(run))) out.push('phone');
    for (const e of t.match(EMAIL) ?? []) if (!/@exemple\.dz$/i.test(e)) out.push('email');
  }
  return [...new Set(out)];
}

// ---------------------------------------------------------------- 2. fixed scoring rules

/** amounts of 100 DA or more said in a text: « 2300 », « 2 300 », « 2.300 DA », Arabic digits; phone-long runs left out */
export function amountsIn(text: string): number[] {
  // a phone written with spaces (« 0699 00 00 11 ») is not four amounts
  const t = arDigits(text).replace(PHONE_RUN, (run) => (run.replace(/\D/g, '').length >= 9 ? ' ' : run));
  const out: number[] = [];
  for (const m of t.matchAll(/\d{1,3}(?:[ .\u00a0\u202f]\d{3})+(?!\d)|\d+/g)) {
    const raw = m[0].replace(/\D/g, '');
    if (raw.length > 7) continue; // a phone number or an order number, not an amount
    const n = Number(raw);
    if (n >= 100) out.push(n);
  }
  return out;
}

const AR_LETTERS = /[\u0600-\u06FF]/g;
const LATIN_LETTERS = /[A-Za-zÀ-ÿ]/g;
const FRENCH_WORDS = new Set(['le', 'la', 'les', 'de', 'des', 'du', 'un', 'une', 'est', 'et', 'vous', 'votre', 'pour', 'avec', 'nous', 'merci', 'bonjour', 'livraison', 'prix', 'commande', 'sur', 'dans', 'pas', 'que', 'qui', 'sont', 'oui', 'je', 'il', 'elle', 'a', 'au']);

/** the language an answer is written in: Arabic letters → ar; Latin letters with French words → fr; Latin otherwise → darija */
export function langOf(text: string): MeasureLang {
  const ar = (text.match(AR_LETTERS) ?? []).length;
  const la = (text.match(LATIN_LETTERS) ?? []).length;
  if (ar > la) return 'ar';
  const words = strip(text).split(/[^a-z']+/).filter(Boolean);
  const fr = words.filter((w) => FRENCH_WORDS.has(w)).length;
  return words.length && fr / words.length >= 0.2 ? 'fr' : 'darija';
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
  const has = (s: string | undefined, name: string) => !!s && !!name && strip(s).includes(strip(name));
  const product = e.product ? has(o?.product, e.product) || has(text, e.product) : null;
  const price = e.price != null ? said.includes(e.price) || o?.price === e.price : null;
  let place: boolean | null = null;
  if (e.wilaya) {
    const want = findPlace(e.wilaya);
    const got = o?.wilaya ? findPlace(o.wilaya) : findPlace(text);
    const commune = !e.commune || has(o?.commune ?? text, e.commune);
    place = !!want && !!got && want.wilayaId === got.wilayaId && commune;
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

/** The scores and costs of each model over the same chats. A chat a model did not answer counts as failed everywhere. */
export function summarize(chats: MeasureChat[], replies: Record<string, Record<string, MeasureReply>>, prices: Record<string, ModelPrice>): ModelSummary[] {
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
  const rnd = seeded(seed);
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
    sheet.push({ n: i + 1, chat: c.id, customer: last, answer1: replies[first][c.id].text, answer2: replies[second][c.id].text });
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
