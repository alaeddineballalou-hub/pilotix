// Studio photo › Atelier (the owner's design 5, 22 Dec 2026): for one product, a whole pack of pictures — one website
// photo per variant, 5 ads (5 ideas: a place, a child, an age, a colour) and 5 videos of 4 s — made from the product's own
// photos (by Higgsfield; a video starts from an ad's picture). His three rules, on every picture (22 Dec 2026: « always
// always we use the age range of the product + all the babies must look algerian and we always use one pic per
// variant »): the child is the product's age, read from its sales guide (per size when the variants are its sizes); the
// children look Algerian; one photo per variant. The words on an ad (its title, the price, the age, the strengths, the
// button) are drawn by the page with Pilotix's own numbers, never by the AI. This file only reads.
import { z } from 'zod';
import { ATELIER_KIDS, ATELIER_PLACES, AtelierKid, AtelierPlace } from '@pilotix/shared';
import { num } from '../db';
import { bad, Ctx, notFound, proc } from '../rpc';
import { creditsConfig, DEFAULT_CREDITS, refundCredits, Spent, TOOL_ATELIER, TOOL_ATELIER_VIDEO } from '../platform/credits';
import { sha256Hex } from '../platform/accounts';
import { recordAiUsage } from '../platform/aiusage';
import { atelierToday } from '../platform/pilotai';
import { giveBack, take } from './createur';
import { GuideSize, GuideTr, ProductGuide, readGuide } from './guide';
import { picSrc } from './hdphotos';
import { kindRules } from './studio';

const Id = z.number().int().positive();

/** An age range in months, as the sales guide writes it (« 1 à 5 ans », « من 6 أشهر إلى 3 سنوات », « dès 3 ans »…). */
export interface AgeRange {
  kind: 'range' | 'from' | 'upto' | 'one';
  min: number;
  /** null: no upper end (« dès 3 ans ») */
  max: number | null;
}

const toLatin = (s: string) => s.replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660)).replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06f0));
// a unit's words, longest first (Arabic letters have no \b: the alternatives are tried in this order)
const MONTH = 'mois|months?|mos?(?![a-zà-ÿ])|m(?![a-zà-ÿ])|أشهر|اشهر|شهور|شهرًا|شهرا|شهر';
const YEAR = 'années?|annees?|ans?(?![a-zà-ÿ])|years?|yrs?(?![a-zà-ÿ])|y(?![a-zà-ÿ])|سنوات|سنين|سنة|سنه|سنًا|سنا|أعوام|اعوام|عامًا|عاما|عام';
// another unit after a number (a weight, a size, a count): that number is never an age, and a number just before it
// takes it (« 3-6 kg »). The auditor, 24 Dec 2026: « 1 à 3 ans, jusqu'à 15 kg » gave children of 8 years; « 12P » is a
// bike's wheel size, never 12 years.
const OTHER =
  'kilogrammes?|kilos?|kgs?|grammes?|gr(?![a-zà-ÿ])|g(?![a-zà-ÿ])|cm|mm|km|mètres?|metres?|meters?|litres?|liters?|ml|l(?![a-zà-ÿ])|watts?|w(?![a-zà-ÿ])|volts?|v(?![a-zà-ÿ])|mah|%|enfants?|kids?|children|personnes?|places?|roues?|wheels?|pièces?|pieces?|pcs|pc(?![a-zà-ÿ])|pouces?|inch(?:es)?|p(?![a-zà-ÿ])|x(?![a-zà-ÿ])|كيلوغرام|كيلو|كلغ|كغ|غرام|سم|ملم|مم|متر|لتر|واط|فولت|أطفال|اطفال|طفل|أشخاص|عجلات|قطعة|قطع|بوصة|إنش|انش';
const TOKEN = new RegExp(
  [
    `(\\d+(?:[.,]\\d+)?)\\s*\\+?\\s*(?:(${MONTH})|(${YEAR})|(${OTHER}))?`, // 1-4: a number (« 3+ ans » too), and its unit when written
    '(سنتين|سنتان|عامين|عامان)', // 5: two years
    '(شهرين|شهران)', // 6: two months
    '(naissance|birth|newborn|nouveau-n[ée]e?s?|حديثي الولادة|حديث الولادة|الولادة|الميلاد)', // 7: birth
    '(?<!\\p{L})(سنة|عام)(?!\\p{L})', // 8: the word alone: one year
    '(?<!\\p{L})(شهر)(?!\\p{L})', // 9: one month
  ].join('|'),
  'giu',
);
const FROM = /dès|des\s|à partir|a partir|from|starting|ابتداء|إبتداء|بداية من|منذ|من/gi;
/** the words that join two numbers of one range (« 1 à 5 », « 0-6 », « 2 ou 3 », « de 3 jusqu’à 8 », « من 3 إلى 8 »,
 *  « من 3 حتى 8 », « من 3 لـ 8 »), and nothing else */
const RANGE_WORD =
  /^\s*(?:-|–|—|\/|~|à|a|au|et|ou|to|or|and|till|until|through|jusqu['’]?\s*à|jusqu['’]?\s*a|jusqu['’]?\s*au|إلى غاية|الى غاية|إلى|الى|حتى|لغاية|لـ|ل|و|أو|او)\s*$/i;
const UPTO = /jusqu|up to|until|max|moins de|less than|حتى|غاية|لغاية|إلى|الى|أقل من/gi;
/** the most an age can say here: 18 years */
const AGE_MAX = 216;

const lastAt = (re: RegExp, s: string) => {
  let at = -1;
  for (const m of s.matchAll(re)) at = m.index ?? at;
  return at;
};

/** The age a guide's words give, in months; null when they give none (no number with an age word). */
export function readAge(text: string | null | undefined): AgeRange | null {
  const s = toLatin(String(text ?? '')).toLowerCase();
  if (!s.trim()) return null;
  // 'x': another unit (kg, cm, enfants…): not an age
  const found: { at: number; end: number; n: number | null; unit: 'm' | 'y' | 'x' | null }[] = [];
  for (const m of s.matchAll(TOKEN)) {
    const at = m.index ?? 0;
    const end = at + m[0].length;
    if (m[1]) found.push({ at, end, n: Number(m[1].replace(',', '.')), unit: m[2] ? 'm' : m[3] ? 'y' : m[4] ? 'x' : null });
    else if (m[5]) found.push({ at, end, n: 2, unit: 'y' });
    else if (m[6]) found.push({ at, end, n: 2, unit: 'm' });
    else if (m[7]) found.push({ at, end, n: 0, unit: 'm' });
    else if (m[8]) found.push({ at, end, n: 1, unit: 'y' });
    else if (m[9]) found.push({ at, end, n: 1, unit: 'm' });
  }
  // a number without its word takes the unit of the number a range word joins it to (« 1 à 5 ans », « 3-6 kg »,
  // « من 3 إلى 8 سنوات »); any other lone number is no age (« vélo 14" », « 2 ألوان », « 3 positions », « 3 en 1 »:
  // the auditor, 24 Dec 2026)
  const joined = (a: number, b: number) => RANGE_WORD.test(s.slice(a, b));
  // from the end, so a chain takes its unit too (« 3/6/9 mois »), then a number joined to the one before it
  const units = found.map((x) => x.unit);
  for (let k = found.length - 2; k >= 0; k--) if (!units[k] && units[k + 1] && joined(found[k].end, found[k + 1].at)) units[k] = units[k + 1];
  for (let k = 1; k < found.length; k++) if (!units[k] && units[k - 1] && joined(found[k - 1].end, found[k].at)) units[k] = units[k - 1];
  const months: { at: number; v: number }[] = [];
  found.forEach((x, k) => {
    const unit = units[k];
    if (x.n == null || !unit || unit === 'x') return;
    const v = Math.round(unit === 'y' ? x.n * 12 : x.n);
    if (v >= 0 && v <= AGE_MAX) months.push({ at: x.at, v });
  });
  if (!months.length) return null;
  if (months.length === 1) {
    const { at, v } = months[0];
    if (/\+/.test(s)) return { kind: 'from', min: v, max: null };
    const before = s.slice(0, at);
    const up = lastAt(UPTO, before);
    const from = lastAt(FROM, before);
    if (up < 0 && from < 0) return { kind: 'one', min: v, max: v };
    return up > from ? { kind: 'upto', min: 0, max: v } : { kind: 'from', min: v, max: null };
  }
  // several: from the smallest to the biggest (« 6 mois à 3 ans, puis petite chaise jusqu’à 6 ans » → 6 months to 6 years)
  const min = Math.min(...months.map((x) => x.v));
  const max = Math.max(...months.map((x) => x.v));
  return min === max ? { kind: 'one', min, max } : { kind: 'range', min, max };
}

const arYears = (n: number) => (n === 1 ? 'سنة' : n === 2 ? 'سنتين' : n <= 10 ? `${n} سنوات` : `${n} سنة`);
const arMonths = (n: number) => (n === 1 ? 'شهر' : n === 2 ? 'شهرين' : n <= 10 ? `${n} أشهر` : `${n} شهرًا`);
const isYears = (m: number) => m > 0 && m % 12 === 0;
/** One age in Arabic: « الولادة », « 6 أشهر », « سنة », « 3 سنوات ». */
const arOne = (m: number) => (m === 0 ? 'الولادة' : isYears(m) ? arYears(m / 12) : arMonths(m));

/** The age as written on the ad, in Arabic (« من 1 إلى 5 سنوات », « من 6 أشهر إلى 3 سنوات », « ابتداءً من 3 سنوات »). */
export function ageAr(r: AgeRange): string {
  if (r.kind === 'from' || r.max == null) return r.min === 0 ? 'منذ الولادة' : `ابتداءً من ${arOne(r.min)}`;
  if (r.kind === 'upto') return `حتى ${arOne(r.max)}`;
  const a = r.min;
  const b = r.max;
  if (a === b) return arOne(a);
  if (a === 0) return `من الولادة إلى ${arOne(b)}`;
  if (isYears(a) && isYears(b)) return b / 12 <= 2 ? `من ${arYears(a / 12)} إلى ${arYears(b / 12)}` : `من ${a / 12} إلى ${arYears(b / 12)}`;
  if (!isYears(a) && !isYears(b)) return b <= 2 ? `من ${arMonths(a)} إلى ${arMonths(b)}` : `من ${a} إلى ${arMonths(b)}`;
  return `من ${arOne(a)} إلى ${arOne(b)}`;
}

/** The ages a picture may show, in months: the range itself; with no upper end, a year (a baby) or three more. */
function span(r: AgeRange): [number, number] {
  if (r.max == null) return [r.min, r.min + (r.min < 12 ? 12 : 36)];
  return [r.min, r.max];
}
const STEPS = [0, 1, 2, 3, 4, 5, 6, 9, 12, 18, 24, 36, 48, 60, 72, 84, 96, 108, 120, 132, 144, 156, 168, 180, 192, 204, 216];

/** The ages the team can pick for a child (in months), all inside the product's range. */
export function ageChoices(r: AgeRange): number[] {
  const [a, b] = span(r);
  const out = STEPS.filter((m) => m >= a && m <= b);
  return out.length ? out : [...new Set([a, b])];
}

/** The 5 ideas' ages: spread inside the range (its middle first), never at a baby's first days unless that is all. */
export function ideaAges(r: AgeRange, n = 5): number[] {
  const choices = ageChoices(r);
  const [a, b] = span(r);
  const near = (v: number) => choices.reduce((best, c) => (Math.abs(c - v) < Math.abs(best - v) ? c : best), choices[0]);
  return [0.5, 0.35, 0.65, 0.2, 0.8].slice(0, n).map((f) => near(a + f * (b - a)));
}

// ---------------------------------------------------------------- the product: its variants, its age, its strengths
const norm = (s: string) =>
  s
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The size of the guide that a variant is (« Rose / 6 mois » is the size « 6 mois »), when the guide has sizes. */
export function sizeOf(g: Pick<ProductGuide, 'sizes'>, title: string): GuideSize | null {
  const whole = norm(title);
  const parts = whole.split(/\s*[/|,·•]\s*|\s+[-–]\s+/).filter(Boolean);
  return (
    g.sizes.find((s) => norm(s.size) && parts.includes(norm(s.size))) ??
    g.sizes.find((s) => norm(s.size) && new RegExp(`(^|\\s)${escapeRe(norm(s.size))}(\\s|$)`).test(whole)) ??
    null
  );
}

/** The product's whole age: its sizes together (the smallest to the biggest), else its small size guide. */
export function productAge(g: Pick<ProductGuide, 'sizes' | 'fit'>): { text: string; range: AgeRange } | null {
  const sized = g.sizes.map((s) => ({ s, r: readAge(s.age) })).filter((x): x is { s: GuideSize; r: AgeRange } => !!x.r);
  if (sized.length) {
    const min = Math.min(...sized.map((x) => x.r.min));
    const open = sized.some((x) => x.r.max == null);
    const max = open ? null : Math.max(...sized.map((x) => x.r.max as number));
    const text = sized.map((x) => x.s.age).slice(0, 3).join(' · ') + (sized.length > 3 ? ' …' : '');
    return { text, range: max == null ? { kind: 'from', min, max: null } : min === max ? { kind: 'one', min, max } : { kind: 'range', min, max } };
  }
  const r = readAge(g.fit.age);
  return r ? { text: g.fit.age, range: r } : null;
}

const AR_LETTERS = /[\u0600-\u06FF]/;

/** The guide's strengths in Arabic: its own lines written in Arabic letters, else their Arabic translation. */
export function arStrengths(g: Pick<ProductGuide, 'strengths'>, tr: GuideTr): { lines: string[]; missing: number } {
  const lines: string[] = [];
  let missing = 0;
  for (const s of g.strengths) {
    const line = s.trim();
    if (!line) continue;
    const ar = AR_LETTERS.test(line) ? line : (tr.ar?.[s] ?? tr.ar?.[line] ?? '').trim();
    if (ar) lines.push(ar);
    else missing++;
  }
  return { lines, missing };
}

const ageView = (text: string, r: AgeRange) => ({ text, kind: r.kind, min: r.min, max: r.max, ar: ageAr(r), choices: ageChoices(r), picks: ideaAges(r) });

// ---------------------------------------------------------------- what Higgsfield is told
/** An age in the AI's words: « 3 years old », « 18 months old », « newborn ». */
export function ageWords(m: number): string {
  if (m <= 0) return 'a newborn baby (under 1 month old)';
  if (m % 12 === 0) return m === 12 ? '1 year old' : `${m / 12} years old`;
  return m === 1 ? '1 month old' : `${m} months old`;
}
/** What a child of that age looks like, so the AI does not make them older or younger. */
const ageBody = (m: number) =>
  m < 6
    ? 'a small baby who cannot sit alone yet: lying down or held safely, an adult\'s hands may show'
    : m < 12
      ? 'a baby who can sit but cannot walk yet'
      : m < 24
        ? 'a toddler with a toddler\'s small body and round face'
        : m < 60
          ? 'a small child of that exact age (not a big kid)'
          : 'a child of that exact age';

const PLACE_WORDS: Record<AtelierPlace, string> = {
  garden: 'the green garden of an Algerian family house, sunny day',
  bedroom: 'a bright, tidy child\'s bedroom in an Algerian home',
  playroom: 'a colourful playroom with a few toys',
  living: 'the bright living room of a modern Algerian home',
  patio: 'the sunny tiled patio (courtyard) of an Algerian house',
  park: 'a city park in Algeria with trees and green grass',
  beach: 'a sandy Mediterranean beach in Algeria, summer',
  school: 'a nursery school (crèche) playroom',
};

export interface AtelierAsk {
  product: string;
  /** the variants shown, each with its reference photo, in the photos' order (one: a single colour) */
  variants: string[];
  kind: 'site' | 'ad';
  place: AtelierPlace;
  kid: AtelierKid;
  /** the child's age, in months (inside the product's range: the server checked it) */
  age: number;
  /** the shop's own words (Studio › its prompt for « atelier »), and the control room's for the tool */
  rules?: string;
  extra?: string;
}

/**
 * The words for Higgsfield. The owner's three rules (22 Dec 2026) are written here, on every picture, and a shop cannot
 * remove them: the child is the product's age, the children look Algerian (his answer to « which AI checks each
 * picture? »: « we fix this by strick prompt », so the rules are strict and spelled out), one photo per variant.
 */
export function atelierPrompt(a: AtelierAsk): string {
  const many = a.kid === 'group' ? Math.max(2, a.variants.length) : a.kid === 'two' ? 2 : 1;
  const who =
    a.kid === 'girl'
      ? 'Exactly ONE child: a girl.'
      : a.kid === 'boy'
        ? 'Exactly ONE child: a boy.'
        : a.kid === 'two'
          ? 'Exactly TWO children: a girl and a boy.'
          : `Exactly ${many} children (girls and boys), one child with each colour of the product.`;
  const photos =
    a.variants.length > 1
      ? `The ${a.variants.length} reference photos are the SAME product in ${a.variants.length} colours, in this order: ${a.variants.map((v, k) => `photo ${k + 1} = « ${v} »`).join(', ')}. Show each colour exactly once, each copied from its own photo.`
      : `The reference photo is the product in the colour « ${a.variants[0] ?? a.product} ». Show only this colour, exactly as in the photo.`;
  return [
    `A real photograph for an online baby & kids shop in Algeria: « ${a.product} ».`,
    '',
    'THE PRODUCT (most important):',
    '- Copy the product EXACTLY from the reference photo(s): same shape, same proportions, same colours, same parts, same logos and printed details. Do not redesign it. Do not add, remove or change any part.',
    // the owner's test, 22 Dec 2026: a second paw sign appeared on a car that has one
    '- Keep the same number of every part as in the photo (wheels, handles, signs, stickers, buttons): never add a second one.',
    `- ${photos}`,
    '- Real-life size next to the child. The whole product is visible, sharp and well lit.',
    '',
    'THE CHILDREN — every rule below is REQUIRED:',
    `- ${who}`,
    '- Algerian children: a North African (Maghrebi) look, light olive to tan skin, dark brown eyes, dark brown or black hair. Not blond, not blue or green eyes, not a pale Northern-European look.',
    `- Age: exactly ${ageWords(a.age)} — ${ageBody(a.age)}. Not older, not younger.`,
    '- Happy and natural, really using the product the way it is meant to be used, safely.',
    '- Simple, modest everyday clothes, as children wear in Algeria.',
    '',
    `THE PLACE: ${PLACE_WORDS[a.place]}.`,
    '',
    'THE PHOTO:',
    '- A real camera photo: natural light, true colours, a little depth of field behind. Not a drawing, not 3D, not plastic skin.',
    a.kind === 'ad'
      ? '- Keep the child and the product in the left two thirds and the lower part of the picture. Leave the top quarter and the right third calm and simple (sky, wall, grass): the shop writes its words there.'
      : '- The product in the middle of the picture, fully visible, with space around it.',
    '- NO text, NO letters, NO numbers, NO logo, NO watermark, NO price, NO frame, NO sticker.',
    a.rules?.trim() ? `\nTHE SHOP ADDS:\n${a.rules.trim()}` : null,
    a.extra?.trim() ? `\nPILOTIX ADDS: ${a.extra.trim()}` : null,
  ]
    .filter((x): x is string => x !== null)
    .join('\n');
}

/**
 * The words for a 4-second video of an Atelier picture (step 3, the owner, 22 Dec 2026: Seedance 2.5, « AI sound », and
 * Pilotix's own Arabic words drawn on it by the page). The picture already follows his rules: the video keeps everything
 * in it (the same child, the same product, the same place) and only makes it move, gently.
 */
export function atelierVideoPrompt(a: { product: string; audio: boolean; extra?: string }): string {
  return [
    `A 4-second real video for an online baby & kids shop in Algeria: « ${a.product} ». It starts exactly on the given picture.`,
    '',
    'KEEP EVERYTHING (most important):',
    '- The same child or children as in the picture: the same face, the same Algerian look, the same age, the same clothes. No other person comes in.',
    '- The product exactly as in the picture: the same shape, colours, parts and printed details. The same number of every part (wheels, handles, signs, stickers): never add or remove one. It never changes shape or colour.',
    '- The same place, the same light, the same framing.',
    '',
    'THE MOTION:',
    '- Small, slow, natural moves: the child plays with the product the way it is meant to be used, safely, and smiles.',
    '- The camera comes very slowly closer (a gentle push-in). No cut, no jump, no fast move.',
    '- The whole product stays visible and sharp. The top quarter of the picture stays calm: the shop writes its words there.',
    '',
    a.audio
      ? 'THE SOUND: soft, happy background music and light natural sounds (a child’s laugh, the product’s own sound). No speech, no words, no singing, no voice-over.'
      : 'NO sound.',
    '',
    '- NO text, NO letters, NO numbers, NO logo, NO watermark, NO subtitles, NO captions.',
    a.extra?.trim() ? `\nPILOTIX ADDS: ${a.extra.trim()}` : null,
  ]
    .filter((x): x is string => x !== null)
    .join('\n');
}

/** A video starts from a picture made in the last 7 days (the page keeps its pictures while it is open). */
const VIDEO_FROM_MS = 7 * 24 * 3600_000;
const VIDEO_SECONDS = 4;
/** a made video waits a day on Higgsfield for its page, then it is deleted there (the shop paid: no refund) */
const VIDEO_KEEP_MS = 24 * 3600_000;
/** a video nobody checked for 20 minutes is checked by the server; one not made in 2 hours is given up (refunded) */
const VIDEO_SETTLE_MS = 20 * 60_000;
const VIDEO_GIVE_UP_MS = 2 * 3600_000;

/** Higgsfield's price of one second of video, by model (higgsfield.ai › API, Dec 2026); another model: the dearest one. */
export const HIGGS_VIDEO_USD_S: Record<string, number> = {
  'bytedance/seedance-2.5/image-to-video': 0.0738,
  'kling-video/v3.0/std/image-to-video': 0.112,
  'kling-video/v3.0/pro/image-to-video': 0.112,
};
export const higgsVideoUsd = (model: string, seconds: number) => (HIGGS_VIDEO_USD_S[model] ?? 0.25) * Math.min(15, Math.max(1, Math.round(seconds) || VIDEO_SECONDS));

type VideoRow = { id: unknown; request_id: unknown; model: unknown; seconds: unknown; status: unknown; error: unknown; made_at: unknown; ready_at: unknown };
const VIDEO_COLS = 'id, request_id, model, seconds, status, error, made_at, ready_at';
type VideoAnswer = { ok: true; status: 'making' } | { ok: true; status: 'done'; video: string; mime: string } | { ok: false; error: string; final?: boolean };

/** Higgsfield asked about one video (a lost connection, no key for a moment, its 5xx: not final). */
async function askVideo(ctx: Ctx, v: VideoRow): Promise<VideoAnswer> {
  return (await ctx.server!.dellal!('atelierVideoCheck', { model: String(v.model), requestId: String(v.request_id), seconds: num(v.seconds) }, ctx).catch(
    (e: any) => ({ ok: false, error: String(e?.message ?? e), final: false }),
  )) as VideoAnswer;
}

/** A video Higgsfield refused or will never make: failed once, its credits back once, its request deleted there. */
async function failVideo(ctx: Ctx, v: VideoRow, error: string): Promise<boolean> {
  const back = await ctx.db.query(`UPDATE atelier_videos SET status = 'failed', error = $2, done_at = now() WHERE id = $1 AND status = 'making' RETURNING spent, payer_shop`, [
    v.id,
    error.slice(0, 300),
  ]);
  if (!back.length) return false;
  const spent = back[0].spent ? ((typeof back[0].spent === 'string' ? JSON.parse(back[0].spent) : back[0].spent) as Spent) : null;
  if (spent && back[0].payer_shop && ctx.t) await refundCredits(ctx.t, num(back[0].payer_shop), spent, TOOL_ATELIER_VIDEO, ctx.now()).catch(() => undefined);
  if (ctx.server?.dellal) await ctx.server.dellal('atelierVideoForget', { requestId: String(v.request_id) }, ctx).catch(() => undefined);
  return true;
}

/** A video Higgsfield made: 'ready' (kept there until the page has it), its cost to Pilotix counted once. */
async function readyOnce(ctx: Ctx, v: VideoRow): Promise<void> {
  const r = await ctx.db.query(`UPDATE atelier_videos SET status = 'ready', ready_at = now() WHERE id = $1 AND status = 'making' AND ready_at IS NULL RETURNING id`, [v.id]);
  if (r.length && ctx.t && ctx.shop)
    await recordAiUsage(ctx.t, { shopId: ctx.shop.id, feature: 'cm', model: `higgsfield:${String(v.model)}`.slice(0, 60), payer: 'pilotix', usage: null, usd: higgsVideoUsd(String(v.model), num(v.seconds)) });
}

// ---------------------------------------------------------------- one product, read once
async function loadProduct(ctx: Ctx, productId: number) {
  const p = (await ctx.db.query(`SELECT id, name, price, photo FROM products WHERE id = $1`, [productId]))[0];
  if (!p) throw notFound('Produit introuvable');
  const vars = await ctx.db.query(`SELECT id, title, title_ar, price, photo FROM product_variants WHERE product_id = $1 AND active AND title <> '' ORDER BY id`, [productId]);
  const saved = await readGuide(ctx.db, productId);
  const whole = saved ? productAge(saved.guide) : null;
  const variants = vars.map((v: any) => {
    const size = saved ? sizeOf(saved.guide, String(v.title)) : null;
    const own = size ? readAge(size.age) : null;
    return {
      id: num(v.id),
      title: String(v.title),
      titleAr: String(v.title_ar ?? ''),
      price: v.price == null ? null : num(v.price),
      photo: v.photo ? String(v.photo) : null,
      age: own && size ? ageView(size.age, own) : null,
    };
  });
  return { p, variants, saved, age: whole ? ageView(whole.text, whole.range) : null };
}

/** A variant's reference photo kept in Pilotix: its first HD photo (a link the AI can open), else its small picture
 *  (the variant's, or the product's when it has no variants). */
async function storedRef(ctx: Ctx, productId: number, variantId: number | null): Promise<{ url: string } | { mime: 'image/jpeg' | 'image/png' | 'image/webp'; data: string } | null> {
  const r = (
    await ctx.db.query(
      `SELECT store, key, data, thumb FROM product_photos WHERE product_id = $1 AND kind = 'photo' AND variant_id IS NOT DISTINCT FROM $2 ORDER BY position, id LIMIT 1`,
      [productId, variantId],
    )
  )[0];
  const small = r
    ? await picSrc(ctx, r)
    : String(
        (variantId == null
          ? (await ctx.db.query(`SELECT photo FROM products WHERE id = $1`, [productId]))[0]?.photo
          : (await ctx.db.query(`SELECT photo FROM product_variants WHERE id = $1 AND product_id = $2`, [variantId, productId]))[0]?.photo) ?? '',
      );
  if (/^https:\/\//.test(small)) return { url: small };
  const m = /^data:(image\/(?:jpeg|png|webp));base64,(.+)$/.exec(small);
  return m && m[2].length > 100 ? { mime: m[1] as 'image/jpeg', data: m[2] } : null;
}

/**
 * The Atelier's own daily limit on Pilotix's Higgsfield key, every shop together (the owner, 24 Dec 2026: 100 $ a day,
 * apart from Pilot AI's): a new picture or video is refused before its credits are taken; the checks of videos already
 * asked always go on.
 */
async function dayOpen(ctx: Ctx) {
  if (!ctx.t) return;
  if ((await atelierToday(ctx.t)).rest) throw bad('L’Atelier a atteint la limite du jour de Pilotix pour Higgsfield : réessayez demain.');
}

/** A picture made with credits can be made again once for free, the same day (the owner, 22 Dec 2026: Pilotix pays). */
const FREE_REMAKE_MS = 24 * 3600_000;

const RefIn = z.object({ variantId: Id.nullable(), mime: z.enum(['image/jpeg', 'image/png', 'image/webp']), data: z.string().min(100).max(Math.ceil((900_000 * 4) / 3) + 4) });

export const atelierProcs = {
  /** One product for the Atelier: its variants with their photo and their age (the guide's, per size when the variants
   *  are its sizes), its whole age, its strengths in Arabic, an Arabic title when its landing page has one, and the
   *  price of a Higgsfield picture (the control room's « Atelier Higgsfield (image) »). */
  'createur.atelier': proc(['marketer'], z.object({ productId: Id }), async (ctx, i) => {
    const { p, variants, saved, age } = await loadProduct(ctx, i.productId);
    const strengths = saved ? arStrengths(saved.guide, saved.tr) : { lines: [], missing: 0 };
    const page = (await ctx.db.query(`SELECT title FROM landing_pages WHERE product_id = $1 AND active ORDER BY updated_at DESC, id DESC LIMIT 1`, [i.productId]))[0];
    const pageTitle = String(page?.title ?? '').trim();
    const cfg = ctx.t && ctx.shop ? await creditsConfig(ctx.t) : DEFAULT_CREDITS;
    const tool = cfg.tools.find((x) => x.key === TOOL_ATELIER);
    const video = cfg.tools.find((x) => x.key === TOOL_ATELIER_VIDEO);
    // the product's videos still on their way or not yet taken (a page closed, another product opened): the page asks
    // for them again, so a paid video is never lost
    const open = await ctx.db.query(
      `SELECT v.id, v.idea, v.status, v.made_at FROM atelier_videos v JOIN atelier_shots s ON s.id = v.shot_id
        WHERE s.product_id = $1 AND v.status IN ('making', 'ready') AND v.made_at > $2 ORDER BY v.id LIMIT 20`,
      [i.productId, new Date(ctx.now() - VIDEO_KEEP_MS).toISOString()],
    );
    return {
      videos: open.map((v: any) => ({ id: num(v.id), idea: v.idea ? String(v.idea) : null, status: String(v.status), madeAt: new Date(v.made_at).toISOString() })),
      product: { id: num(p.id), name: String(p.name), price: p.price == null ? null : num(p.price), photo: p.photo ? String(p.photo) : null },
      variants,
      age,
      guide: !!saved,
      strengths: strengths.lines,
      strengthsMissing: strengths.missing,
      // the page's title before its first dash (« سيارة الأطفال الموسيقية - توصيل 69 ولاية » → the product)
      title: AR_LETTERS.test(pageTitle) ? pageTitle.split(/\s+[-|–—·]\s+/)[0].slice(0, 60) : '',
      tool: { on: !!tool?.on, credits: cfg.on ? (tool?.credits ?? 0) : 0 },
      // a 4-second video of an ad's picture (« Atelier Higgsfield (vidéo 4 s) »)
      videoTool: { on: !!video?.on, credits: cfg.on ? (video?.credits ?? 0) : 0, seconds: VIDEO_SECONDS },
      // no Higgsfield in the browser preview: its pictures are examples there
      server: !!ctx.server?.dellal,
    };
  }),

  /**
   * One picture by Higgsfield: a website photo of one variant, or an idea's picture for an ad (one variant, or one child
   * per colour). The child's age must be one of the product's (its guide's), each variant shown needs its own photo (the
   * team's, sent with the call, or the one kept in Pilotix), and the shop pays its credits (given back when Higgsfield
   * fails). The browser preview answers { demo: true }: the page draws an example there.
   */
  'createur.atelierMake': proc(
    ['marketer'],
    z.object({
      productId: Id,
      /** the variants shown (none: a product without variants) */
      variantIds: z.array(Id).max(6).default([]),
      kind: z.enum(['site', 'ad']),
      place: z.enum(ATELIER_PLACES),
      kid: z.enum(ATELIER_KIDS),
      age: z.number().int().min(0).max(216),
      /** the team's own photos (one per variant), in place of the ones kept in Pilotix */
      photos: z.array(RefIn).max(6).default([]),
      /** the picture this one makes again (its `shot`): free once when it was made with credits */
      remakeOf: Id.optional(),
    }),
    async (ctx, i) => {
      const { p, variants, age } = await loadProduct(ctx, i.productId);
      const shown = i.variantIds.map((id) => variants.find((v) => v.id === id) ?? null);
      if (shown.some((v) => !v)) throw bad('Cette variante n’existe plus.');
      if (variants.length && !shown.length) throw bad('Choisissez la couleur de la photo.');
      if (i.kid === 'group' && shown.length < 2) throw bad('« Un enfant par couleur » demande au moins 2 couleurs.');
      if (i.kid !== 'group' && shown.length > 1) throw bad('Une seule couleur pour cet enfant.');
      // rule 1: the product's age, from its guide (the variant's own size when it has one)
      const range = shown.length === 1 && shown[0]!.age ? shown[0]!.age : age;
      if (!range) throw bad('Écrivez d’abord l’âge du produit dans son guide de vente (Produits › Guide de vente).');
      if (!range.choices.includes(i.age)) throw bad(`Âge hors du produit : ${range.text}.`);
      // rule 3: one photo per variant, the team's or Pilotix's
      const want: (number | null)[] = shown.length ? shown.map((v) => v!.id) : [null];
      const refs = [];
      for (const vid of want) {
        const mine = i.photos.find((x) => x.variantId === vid);
        const ref = mine ? { mime: mine.mime, data: mine.data } : await storedRef(ctx, i.productId, vid);
        if (!ref) throw bad(`Pas de photo pour « ${vid == null ? String(p.name) : shown.find((v) => v!.id === vid)!.title} » : ajoutez-en une.`);
        refs.push(ref);
      }
      if (!ctx.server?.dellal) return { demo: true as const };
      await dayOpen(ctx);
      const cfg = ctx.t && ctx.shop ? await creditsConfig(ctx.t) : DEFAULT_CREDITS;
      // a remake of a picture made with credits: once, for free (claimed here, so two clicks cannot both be free)
      const claimed = i.remakeOf
        ? (
            await ctx.db.query(`UPDATE atelier_shots SET free_used = true WHERE id = $1 AND product_id = $2 AND NOT remake AND NOT free_used AND made_at > $3 RETURNING id`, [
              i.remakeOf,
              i.productId,
              new Date(ctx.now() - FREE_REMAKE_MS).toISOString(),
            ])
          ).length > 0
        : false;
      const unclaim = () => (claimed ? ctx.db.query(`UPDATE atelier_shots SET free_used = false WHERE id = $1`, [i.remakeOf]).then(() => undefined) : Promise.resolve());
      let got: Awaited<ReturnType<typeof take>> | null = null;
      let tool = cfg.tools.find((x) => x.key === TOOL_ATELIER);
      if (!claimed) {
        got = await take(ctx, cfg, TOOL_ATELIER, 1);
        tool = got.tool;
      } else if (!tool?.on) {
        await unclaim();
        throw bad('Cet outil IA est arrêté pour le moment.');
      }
      const prompt = atelierPrompt({
        product: String(p.name),
        variants: shown.length ? shown.map((v) => v!.title) : [String(p.name)],
        kind: i.kind,
        place: i.place,
        kid: i.kid,
        age: i.age,
        rules: await kindRules(ctx, 'atelier'),
        extra: tool!.prompt,
      });
      const r = (await ctx.server!.dellal!('atelierImage', { model: tool!.model, prompt, refs }, ctx).catch((e: any) => ({ ok: false, error: String(e?.message ?? e) }))) as
        | { ok: true; image: string; w: number; h: number }
        | { ok: false; error: string };
      if (!r || !r.ok) {
        if (got) await giveBack(ctx, got);
        await unclaim();
        throw bad(r?.error || 'Higgsfield n’a pas pu faire l’image.');
      }
      // its fingerprint: a video starts only from this very picture (createur.atelierVideo)
      let shot: number;
      try {
        shot = num(
          (
            await ctx.db.query(`INSERT INTO atelier_shots (product_id, made_by, remake, image_sha) VALUES ($1, $2, $3, $4) RETURNING id`, [
              i.productId,
              ctx.session.profile.id || null,
              !!i.remakeOf,
              await sha256Hex(r.image),
            ])
          )[0].id,
        );
      } catch (e) {
        // made but not kept (the database said no): the credits come back, and a free remake stays free
        if (got) await giveBack(ctx, got);
        await unclaim();
        throw e;
      }
      // `free`: this one cost nothing; `freeRemake`: it may be made again once for free (a picture made with credits)
      return { demo: false as const, image: r.image, w: r.w, h: r.h, shot, free: claimed, freeRemake: !i.remakeOf };
    },
  ),

  /**
   * A 4-second video of an Atelier picture, with its sound, by Higgsfield (step 3, the owner, 22 Dec 2026: « no test » →
   * Seedance 2.5, « AI sound », Pilotix's Arabic words on top, drawn by the page). Only from a picture the Atelier made
   * (its `shot`, the very same bytes): that picture already follows his rules. The shop pays its credits now; Higgsfield
   * takes a minute or two, so this only asks: the page then checks it (createur.atelierVideoCheck) until it is ready.
   */
  'createur.atelierVideo': proc(
    ['marketer'],
    z.object({
      productId: Id,
      shot: Id,
      image: z.string().min(100).max(Math.ceil((2_000_000 * 4) / 3) + 4),
      /** the page's idea and its colour (« i1:123 », 0: all of them): where it shows the video again after a reload */
      idea: z.string().regex(/^i\d{1,2}(:\d{1,12})?$/).optional(),
    }),
    async (ctx, i) => {
      const { p } = await loadProduct(ctx, i.productId);
      const row = (
        await ctx.db.query(`SELECT id, image_sha FROM atelier_shots WHERE id = $1 AND product_id = $2 AND made_at > $3`, [i.shot, i.productId, new Date(ctx.now() - VIDEO_FROM_MS).toISOString()])
      )[0];
      if (!row) throw bad('Faites d’abord l’image avec Higgsfield : la vidéo part de cette image.');
      if (!row.image_sha || String(row.image_sha) !== (await sha256Hex(i.image))) throw bad('Cette image n’est pas celle que Higgsfield a faite : refaites l’image.');
      if (!ctx.server?.dellal) return { demo: true as const };
      await dayOpen(ctx);
      const cfg = ctx.t && ctx.shop ? await creditsConfig(ctx.t) : DEFAULT_CREDITS;
      const got = await take(ctx, cfg, TOOL_ATELIER_VIDEO, 1);
      const prompt = atelierVideoPrompt({ product: String(p.name), audio: true, extra: got.tool.prompt });
      const r = (await ctx.server
        .dellal('atelierVideoStart', { model: got.tool.model, prompt, image: { mime: 'image/jpeg', data: i.image }, seconds: VIDEO_SECONDS, audio: true }, ctx)
        .catch((e: any) => ({ ok: false, error: String(e?.message ?? e) }))) as { ok: true; requestId: string } | { ok: false; error: string };
      if (!r || !r.ok) {
        await giveBack(ctx, got);
        throw bad(r?.error || 'Higgsfield n’a pas pu commencer la vidéo.');
      }
      let id: number;
      try {
        id = num(
          (
            await ctx.db.query(
              `INSERT INTO atelier_videos (shot_id, request_id, model, seconds, spent, payer_shop, made_by, idea) VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id`,
              [i.shot, r.requestId, got.tool.model, VIDEO_SECONDS, got.spent ? JSON.stringify(got.spent) : null, got.shopId, ctx.session.profile.id || null, i.idea ?? null],
            )
          )[0].id,
        );
      } catch (e) {
        // asked but not followed (the database said no): the credits come back and Higgsfield's request is deleted
        await giveBack(ctx, got);
        await ctx.server.dellal('atelierVideoForget', { requestId: r.requestId }, ctx).catch(() => undefined);
        throw e;
      }
      return { demo: false as const, video: id, seconds: VIDEO_SECONDS };
    },
  ),

  /**
   * Where a video stands: 'making' (ask again in a few seconds), 'done' with the MP4 (base64), or 'failed' with why (its
   * credits given back, once). A made video stays on Higgsfield until the page says it has it (createur.atelierVideoGot):
   * a lost answer is downloaded again, never paid twice. A lost connection, no key for a moment or Higgsfield's own error
   * page is not a failure: the video is still being made there, the page asks again (the server gives up after 2 hours).
   */
  'createur.atelierVideoCheck': proc(['marketer'], z.object({ video: Id }), async (ctx, i) => {
    const v = (await ctx.db.query(`SELECT ${VIDEO_COLS} FROM atelier_videos WHERE id = $1`, [i.video]))[0] as VideoRow | undefined;
    if (!v) throw notFound('Vidéo introuvable');
    if (v.status === 'failed') return { status: 'failed' as const, error: String(v.error ?? 'Higgsfield n’a pas pu faire la vidéo.') };
    if (v.status === 'done') return { status: 'failed' as const, error: 'Cette vidéo est déjà venue sur la page : refaites-la si vous ne la voyez plus.' };
    if (v.status === 'expired') return { status: 'failed' as const, error: 'Cette vidéo n’a pas été prise dans la journée : refaites-la.' };
    if (!ctx.server?.dellal) return { status: 'failed' as const, error: 'Pas de Higgsfield dans l’aperçu.' };
    const r = await askVideo(ctx, v);
    if (!r.ok) {
      if (!r.final) return { status: 'making' as const, note: r.error };
      // Higgsfield said no (refused, failed, no longer known): the credits come back, once
      await failVideo(ctx, v, r.error);
      return { status: 'failed' as const, error: r.error };
    }
    if (r.status === 'making') return { status: 'making' as const };
    await readyOnce(ctx, v);
    return { status: 'done' as const, video: r.video, mime: r.mime };
  }),

  /** The page has the video: deleted on Higgsfield now (it shows the product and a child), and never downloaded again. */
  'createur.atelierVideoGot': proc(['marketer'], z.object({ video: Id }), async (ctx, i) => {
    const r = await ctx.db.query(`UPDATE atelier_videos SET status = 'done', done_at = now() WHERE id = $1 AND status = 'ready' RETURNING request_id`, [i.video]);
    if (r.length && ctx.server?.dellal) await ctx.server.dellal('atelierVideoForget', { requestId: String(r[0].request_id) }, ctx).catch(() => undefined);
    return { ok: r.length > 0 };
  }),

  /**
   * The server's job, every 15 minutes (and the administrator): videos nobody checked for 20 minutes are checked here —
   * made: kept for the page (their cost counted); refused: refunded; still not made after 2 hours: given up and
   * refunded. Made videos nobody took within a day are deleted on Higgsfield (no refund: they were made).
   */
  'createur.atelierSettle': proc([], z.object({}), async (ctx) => {
    if (!ctx.server?.dellal) return { checked: 0, ready: 0, failed: 0, expired: 0 };
    const now = ctx.now();
    const old = (await ctx.db.query(`SELECT ${VIDEO_COLS} FROM atelier_videos WHERE status = 'making' AND made_at < $1 ORDER BY id LIMIT 20`, [
      new Date(now - VIDEO_SETTLE_MS).toISOString(),
    ])) as VideoRow[];
    let ready = 0;
    let failed = 0;
    for (const v of old) {
      const r = await askVideo(ctx, v);
      const late = new Date(String(v.made_at)).getTime() < now - VIDEO_GIVE_UP_MS;
      if (r.ok && r.status === 'done') {
        await readyOnce(ctx, v);
        ready++;
      } else if (!r.ok && r.final) {
        if (await failVideo(ctx, v, r.error)) failed++;
      } else if (late && (await failVideo(ctx, v, 'Higgsfield n’a pas fini la vidéo en 2 heures : vos crédits sont rendus.'))) failed++;
    }
    const stale = await ctx.db.query(`UPDATE atelier_videos SET status = 'expired', done_at = now() WHERE status = 'ready' AND ready_at < $1 RETURNING request_id`, [
      new Date(now - VIDEO_KEEP_MS).toISOString(),
    ]);
    for (const x of stale) await ctx.server.dellal('atelierVideoForget', { requestId: String(x.request_id) }, ctx).catch(() => undefined);
    return { checked: old.length, ready, failed, expired: stale.length };
  }),
};
