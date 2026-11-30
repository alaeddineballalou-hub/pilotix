// Each delivery company's own commune for each commune of the official list (the owner's « 0 faute » plan, 30 Nov 2026:
// lock 3 the links, lock 4 « no link, no confirm », lock 5 the nightly guard).
//
// For a company that gives its list of communes by API (ZR, Yalidine, Ecotrack…), one line per official commune
// (courier_communes, migration 143): the company's commune it is linked to (its id and name), how (Pilotix alone or a
// person) and its state:
//  - ok:    linked; the parcel leaves with that commune and nothing else (couriers/load › helpers.communeName);
//  - check: Pilotix found a likely one, but one proof only (the same sound, the Arabic name alone…): a person links it
//           once (« Lier »); until then no order is confirmed to that company at home in that commune;
//  - none:  the company has no commune like it (or a person said « Pas chez eux »);
//  - gone:  the company no longer has the commune it was linked to (seen when its list is read again).
// « how »: auto (Pilotix alone), hand (a person), flag (the company said the commune is wrong — « Commune erronée »
// twice, or it saved another one: to check until a person links it again, whatever the next readings say).
// Pilotix links alone only when two proofs agree: the same name (official or an old one) and, when the company gives
// Arabic names, an Arabic name that agrees; or the same sound and the same Arabic name. One company commune is never
// linked alone to two of ours. A person's link is never changed by Pilotix, only marked « gone » when the company drops
// that commune (and back to ok when it comes back).
import { COMMUNE_LIST, type Commune, communeLabel, communeListOf, communesFiledUnder, type CourierKind, findCommune, type Language, wilayaFamily, WILAYAS } from '@pilotix/shared';
import { z } from 'zod';
import { ADAPTERS } from '../couriers/adapters';
import { courierWilaya } from '../couriers/newwilayas';
import type { ParcelLink } from '../couriers/types';
import { arKey, ASK_AGAIN_MS, listClock, matchCommune, nearest, soundKey, squash } from '../couriers/util';
import { Db, num } from '../db';
import { bad, Ctx, proc } from '../rpc';
import { getSetting, setSetting, type SettingsMap } from '../settings';
import { tell } from './inbox';

/** A company's own commune, as its list gives it. */
export interface ExtCommune {
  id: string;
  name: string;
  ar?: string | null;
}
export type LinkState = 'ok' | 'check' | 'none' | 'gone';
/** One official commune's link to a company's commune, as stored (courier_communes). */
export interface LinkRow {
  code: number;
  wilaya: number;
  how: 'auto' | 'hand' | 'flag';
  state: LinkState;
  extId: string | null;
  extName: string | null;
  extAr: string | null;
  why: string | null;
  checkedAt: number;
  changedAt: number;
}
const rowOf = (r: any): LinkRow => ({
  code: num(r.commune_code),
  wilaya: num(r.wilaya_id),
  how: r.how === 'hand' ? 'hand' : r.how === 'flag' ? 'flag' : 'auto',
  state: (['ok', 'check', 'none', 'gone'].includes(r.state) ? r.state : 'check') as LinkState,
  extId: r.ext_id ?? null,
  extName: r.ext_name ?? null,
  extAr: r.ext_ar ?? null,
  why: r.why ?? null,
  checkedAt: new Date(r.checked_at).getTime(),
  changedAt: new Date(r.changed_at).getTime(),
});

/** A wilaya's links are read again from the company after a week (the nightly guard reads them every night). */
const KEPT_MS = 7 * 24 * 3600_000;

/**
 * The browser preview's stand-ins (its couriers are simulated): every company that keeps its own list of communes knows
 * Pilotix's list (official names), except « Ait-Chafaa » (a commune a company does not have). ZR writes two its own way:
 * « Azefoun » for Azeffoun (its sound and its Arabic name: linked alone) and « Ait Zmenzer » for Beni Zmenzer (its
 * Arabic name only, أيت زمنزر: a person links it once).
 */
export const DEMO_ZR_NAMES: Record<string, string> = { Azeffoun: 'Azefoun', 'Beni Zmenzer': 'Ait Zmenzer' };
export const DEMO_UNKNOWN = 'Ait-Chafaa';
const DEMO_ZR_AR: Record<string, string> = { 'Beni Zmenzer': 'أيت زمنزر' };

/** Does this kind of company give its list of communes? */
export const hasList = (kind: string) => !!ADAPTERS[kind as CourierKind]?.communes;

/** How the company's list of one of our wilayas is read: on the server inside a courier action (couriers/index), its
 *  own adapter; elsewhere ctx.server.courier('communes'). */
export type Lister = (wilaya: number, fresh: boolean) => Promise<unknown[] | null>;

/** One commune of a company's list. An empty id (Ecotrack: a commune without its postal code) is its name: never one id
 *  shared by many communes. */
const extOf = (x: any): ExtCommune =>
  typeof x === 'string'
    ? { id: x, name: x, ar: null }
    : { id: String(x?.id ?? '').trim() || String(x?.name ?? ''), name: String(x?.name ?? ''), ar: x?.ar ? String(x.ar) : null };
/** What makes one company commune: its id and its name (Ecotrack's id is a postal code, which two communes can share). */
const extKey = (x: { id: string; name: string }) => `${x.id}\u0000${squash(x.name)}`;

/**
 * The company's own communes for one of our wilayas (1–69): what it files there (a company that counts 58 wilayas: the
 * wilaya it was part of). null: no list by API, or no answer in time (`wait`); [] : it answered nothing.
 */
export async function companyList(ctx: Ctx, co: { id: number; kind: string }, wilaya: number, o: { fresh?: boolean; wait?: number; lister?: Lister } = {}): Promise<ExtCommune[] | null> {
  if (!hasList(co.kind)) return null;
  const server = ctx.server?.courier;
  const run: Lister | null =
    o.lister ?? (server ? async (w, fresh) => (await server('communes', { companyId: co.id, wilayaId: w, ...(fresh ? { fresh: true } : {}) }, ctx)) as unknown[] : null);
  if (!run) {
    // the preview: the stand-in company
    return communesFiledUnder(courierWilaya(co.kind as CourierKind, wilaya))
      .filter((c) => c.fr !== DEMO_UNKNOWN)
      .map((c) => ({ id: `c${c.code}`, name: co.kind === 'zr' && DEMO_ZR_NAMES[c.fr] ? DEMO_ZR_NAMES[c.fr] : c.fr, ar: co.kind === 'zr' && DEMO_ZR_AR[c.fr] ? DEMO_ZR_AR[c.fr] : c.ar }));
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const ask = run(wilaya, !!o.fresh);
    const list = o.wait ? await Promise.race([ask, new Promise<'late'>((ok) => (timer = setTimeout(() => ok('late'), o.wait)))]) : await ask;
    if (list === 'late') return null;
    if (!Array.isArray(list)) return [];
    return list.map(extOf).filter((x) => x.name);
  } catch {
    return o.wait ? null : [];
  } finally {
    if (timer) clearTimeout(timer);
  }
}

// ---------------------------------------------------------------- two proofs
const isArabic = (s: string) => /[؀-ۿ]/.test(s);
/** Arabic written loosely: no « ال », « وادي » as « واد », no long vowels or doubled letters (« وادي الشولي » ≈ « واد شولى »). */
const arLoose = (s: string) =>
  arKey(
    String(s ?? '')
      .split(/\s+/)
      .map((w) => w.replace(/^ال/, '').replace(/^وادي$/, 'واد'))
      .join(' '),
  )
    .replace(/[اوي]/g, '')
    .replace(/(.)\1+/g, '$1');
function lev(a: string, b: string) {
  if (!a.length || !b.length) return a.length || b.length;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    for (let j = 1; j <= b.length; j++) row[j] = Math.min(prev[j] + 1, row[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = row;
  }
  return prev[b.length];
}
/** Two Arabic names of one place: the same letters, or loosely the same (at most a letter apart). */
export const sameArabic = (a: string, b: string) => {
  if (arKey(a) === arKey(b)) return true;
  const x = arLoose(a);
  const y = arLoose(b);
  return !!x && !!y && (x === y || (Math.min(x.length, y.length) >= 4 && lev(x, y) <= 1));
};

export const WHY = {
  none: 'Aucune commune de ce nom chez la société',
  arabic: 'Même nom, mais le nom arabe est différent',
  sound: 'Même son seulement',
  arOnly: 'Même nom arabe seulement',
  close: 'Nom proche seulement',
  gone: 'La société n’a plus cette commune',
  twice: 'La même commune de la société qu’une autre commune',
  hand: 'Pas chez la société (dit par une personne)',
} as const;

/**
 * Our commune at the company: the commune its list has for it (matchCommune: the same name, sound or Arabic name,
 * never another commune's) and whether two proofs agree. `filedUnder`: the company's wilaya for it (couriers/newwilayas).
 */
export function linkOne(c: Commune, list: ExtCommune[], filedUnder: number): { state: Exclude<LinkState, 'gone'>; ext: ExtCommune | null; why: string | null } {
  const hit = matchCommune(c.fr, list, filedUnder);
  if (!hit) return { state: 'none', ext: null, why: WHY.none };
  const latin = [c.fr, ...c.old.filter((n) => !isArabic(n))];
  const arabic = [c.ar, ...c.old.filter(isArabic)].filter(Boolean);
  const exact = latin.some((n) => !!squash(n) && squash(n) === squash(hit.name));
  const sound = !exact && latin.some((n) => soundKey(n).length >= 3 && soundKey(n) === soundKey(hit.name));
  const ar = hit.ar ? arabic.some((a) => sameArabic(a, hit.ar!)) : null;
  if ((exact && ar !== false) || (sound && ar === true)) return { state: 'ok', ext: hit, why: null };
  return { state: 'check', ext: hit, why: exact ? WHY.arabic : sound ? WHY.sound : ar ? WHY.arOnly : WHY.close };
}

/**
 * A company commune is linked to one of our communes only inside a wilaya family (shared/geo › wilayaFamily: a wilaya
 * and the new ones of 2026 made from it): some companies give a commune's name as its id (Ecom, Elogistia), and 35
 * official names exist in several wilayas (Ain Beida 04 and 30, Larbaa 05, 09 and 38…) — not the same commune.
 */
const family = wilayaFamily;

/** The company's commune is still on its list: its name (with its id, or under a new id), as the sending finds it
 *  (couriers/load › helpers.communeName). An id alone never: the one left with it can be another commune (Ecotrack). */
const onList = (list: ExtCommune[], _extId: string | null, extName: string | null) => !!extName && list.some((x) => squash(x.name) === squash(extName));

/** What changed when a company's list was read: the links that are no longer ok (for the guard's bell line). */
export interface LinkChange {
  code: number;
  fr: string;
  wilaya: number;
  from: LinkState | null;
  to: LinkState;
}

/** When each company's list of a wilaya was last read fresh (shop:company:wilaya), so a missing commune asks again at once
 *  at most once a minute (the company may have just added it). */
const freshAt = new Map<string, number>();
const freshKey = (ctx: Ctx, coId: number, w: number) => `${ctx.shop?.id ?? 0}:${coId}:${w}`;

/**
 * The company's links for one of our wilayas, made or read again when missing, older than a week, or `fresh`. A
 * company list that comes back empty (no answer, an outage) never touches the links already made. null: the company
 * gives no list (or no answer in time with `wait`) and nothing is known yet. `onList`: the company's list when it was read.
 */
export async function ensureLinks(
  ctx: Ctx,
  co: { id: number; kind: string },
  wilaya: number,
  o: { fresh?: boolean; wait?: number; lister?: Lister; changes?: LinkChange[]; onList?: (list: ExtCommune[]) => void } = {},
): Promise<Map<number, LinkRow> | null> {
  if (!hasList(co.kind)) return null;
  const ours = communeListOf(wilaya);
  const rows = new Map((await ctx.db.query('SELECT * FROM courier_communes WHERE company_id = $1 AND wilaya_id = $2', [co.id, wilaya])).map((r: any) => [num(r.commune_code), rowOf(r)]));
  const now = ctx.now();
  const stale = ours.some((c) => !rows.has(c.code)) || [...rows.values()].some((r) => now - r.checkedAt > KEPT_MS);
  if (!o.fresh && !stale) return rows;
  const list = await companyList(ctx, co, wilaya, { fresh: o.fresh, wait: o.wait, lister: o.lister });
  if (o.fresh && list) freshAt.set(freshKey(ctx, co.id, wilaya), listClock.now());
  if (list === null) return rows.size ? rows : null;
  if (!list.length) return rows;
  o.onList?.(list);
  const under = courierWilaya(co.kind as CourierKind, wilaya);
  const next = new Map<number, { state: LinkState; ext: ExtCommune | null; why: string | null; how: LinkRow['how'] }>();
  for (const c of ours) {
    const r = rows.get(c.code);
    if (r?.how === 'flag') {
      // the company said it was wrong: to check until a person links it again
      next.set(c.code, { state: 'check', ext: r.extId || r.extName ? { id: r.extId ?? '', name: r.extName ?? '', ar: r.extAr } : null, why: r.why, how: 'flag' });
      continue;
    }
    if (r?.how === 'hand') {
      // a person's link: kept as it is; only marked gone when the company dropped that commune (back when it returns)
      const state: LinkState = r.state === 'none' ? 'none' : onList(list, r.extId, r.extName) ? 'ok' : 'gone';
      next.set(c.code, { state, ext: r.extId || r.extName ? { id: r.extId ?? '', name: r.extName ?? '', ar: r.extAr } : null, why: state === 'gone' ? WHY.gone : state === 'none' ? r.why : null, how: 'hand' });
      continue;
    }
    const n = linkOne(c, list, under);
    // linked before and the company no longer has it: « gone » (said once), not just « none »
    const dropped = (r?.state === 'ok' || r?.state === 'gone') && !!(r.extId || r.extName) && !onList(list, r.extId, r.extName) && n.state === 'none';
    next.set(c.code, dropped ? { state: 'gone', ext: { id: r!.extId ?? '', name: r!.extName ?? '', ar: r!.extAr }, why: WHY.gone, how: 'auto' } : { ...n, how: 'auto' });
  }
  // one company commune for one of ours: linked alone to two (here, or in another wilaya: a new wilaya and its old one),
  // neither is sure
  const autoOk = [...next.entries()].filter(([, n]) => n.how === 'auto' && n.state === 'ok' && n.ext?.id);
  const taken = new Map<string, number[]>();
  const take = (key: string, code: number) => taken.set(key, [...(taken.get(key) ?? []), code]);
  for (const [code, n] of next) if (n.state === 'ok' && n.ext?.id) take(extKey(n.ext), code);
  const ids = [...new Set(autoOk.map(([, n]) => n.ext!.id))];
  if (ids.length)
    for (const r of await ctx.db.query(
      "SELECT commune_code, ext_id, ext_name FROM courier_communes WHERE company_id = $1 AND wilaya_id <> $2 AND wilaya_id = ANY($4::int[]) AND state = 'ok' AND ext_id = ANY($3)",
      [co.id, wilaya, ids, family(wilaya)],
    ))
      take(extKey({ id: String(r.ext_id), name: String(r.ext_name ?? '') }), num(r.commune_code));
  for (const [code, n] of autoOk) if ((taken.get(extKey(n.ext!))?.length ?? 0) > 1) next.set(code, { ...n, state: 'check', why: WHY.twice });
  // written at once, one line per commune
  const at = new Date(now).toISOString();
  const vals: unknown[] = [];
  const marks: string[] = [];
  for (const c of ours) {
    const n = next.get(c.code)!;
    const r = rows.get(c.code);
    const changed = !r || r.state !== n.state || (r.extId ?? null) !== (n.ext?.id ?? null) || (r.extName ?? null) !== (n.ext?.name ?? null);
    if (changed && n.state !== 'ok' && o.changes) o.changes.push({ code: c.code, fr: c.fr, wilaya: c.wilaya, from: r?.state ?? null, to: n.state });
    const changedAt = changed ? at : new Date(r!.changedAt).toISOString();
    const k = vals.length;
    marks.push(`($${k + 1},$${k + 2},$${k + 3},$${k + 4},$${k + 5},$${k + 6},$${k + 7},$${k + 8},$${k + 9},$${k + 10}::timestamptz,$${k + 11}::timestamptz)`);
    vals.push(co.id, c.code, wilaya, n.how, n.state, n.ext?.id ?? null, n.ext?.name ?? null, n.ext?.ar ?? null, n.why, at, changedAt);
    rows.set(c.code, { code: c.code, wilaya, how: n.how, state: n.state, extId: n.ext?.id ?? null, extName: n.ext?.name ?? null, extAr: n.ext?.ar ?? null, why: n.why, checkedAt: now, changedAt: new Date(changedAt).getTime() });
  }
  if (marks.length)
    await ctx.db.query(
      `INSERT INTO courier_communes (company_id, commune_code, wilaya_id, how, state, ext_id, ext_name, ext_ar, why, checked_at, changed_at)
       VALUES ${marks.join(',')}
       ON CONFLICT (company_id, commune_code) DO UPDATE SET wilaya_id = EXCLUDED.wilaya_id, how = EXCLUDED.how, state = EXCLUDED.state,
         ext_id = EXCLUDED.ext_id, ext_name = EXCLUDED.ext_name, ext_ar = EXCLUDED.ext_ar, why = EXCLUDED.why, checked_at = EXCLUDED.checked_at,
         changed_at = EXCLUDED.changed_at`,
      vals,
    );
  return rows;
}

/**
 * An order's commune at the company: its link (ParcelLink), made first if needed. null: the company gives no list (or no
 * answer in time with `wait`): nobody can say, as before the links. `again`: not linked (none, gone) → the company's
 * list is read again at once (it may have just added the commune), at most once a minute. `near`: the company's closest
 * names when it is not linked.
 */
export async function linkFor(
  ctx: Ctx,
  co: { id: number; kind: string },
  wilayaId: number | null,
  commune: string | null,
  o: { wait?: number; lister?: Lister; again?: boolean } = {},
): Promise<(ParcelLink & { near: string[] }) | null> {
  if (!hasList(co.kind)) return null;
  const c = findCommune(wilayaId, commune);
  if (!c) return { state: 'unknown', extId: null, extName: null, code: null, fr: null, near: [] };
  let list: ExtCommune[] | null = null;
  const keep = (l: ExtCommune[]) => {
    list = l;
  };
  let rows = await ensureLinks(ctx, co, c.wilaya, { wait: o.wait, lister: o.lister, onList: keep });
  let r = rows?.get(c.code);
  if (o.again && r && (r.state === 'none' || r.state === 'gone') && listClock.now() - (freshAt.get(freshKey(ctx, co.id, c.wilaya)) ?? 0) >= ASK_AGAIN_MS) {
    rows = (await ensureLinks(ctx, co, c.wilaya, { fresh: true, wait: o.wait, lister: o.lister, onList: keep })) ?? rows;
    r = rows?.get(c.code);
  }
  if (!r) return null;
  const had = list as ExtCommune[] | null;
  const near = r.state === 'check' ? (r.extName ? [r.extName] : []) : r.state === 'ok' ? [] : had ? nearest(c.fr, had.map((x) => x.name), 3) : [];
  return { state: r.state, extId: r.extId, extName: r.extName, code: c.code, fr: c.fr, near };
}

/** A ParcelLink without its « near » names. */
export const strip = (l: (ParcelLink & { near?: string[] }) | null): ParcelLink | null => (l ? { state: l.state, extId: l.extId, extName: l.extName, code: l.code, fr: l.fr } : null);

/** The links of parcels about to leave (sending, preview, exchange, swap): a bureau parcel goes to its bureau. */
export async function withLinks<P extends { is_stopdesk: boolean; wilaya_id: number; commune: string; link?: ParcelLink | null }>(ctx: Ctx, co: { id: number; kind: string }, ps: P[], lister?: Lister): Promise<P[]> {
  if (!hasList(co.kind)) return ps;
  for (const p of ps) if (p && !p.is_stopdesk) p.link = strip(await linkFor(ctx, co, p.wilaya_id, p.commune, { lister }));
  return ps;
}

/**
 * A company said « Commune erronée » about parcels, or saved another commune than the one they were sent with: the link
 * becomes « to check » — no order goes there at home with that company until a person links it again. false: nothing
 * linked there was ok.
 */
export async function flagLink(ctx: Ctx, companyId: number, wilayaId: number | null, commune: string | null, why: string): Promise<boolean> {
  const c = findCommune(wilayaId, commune);
  if (!c) return false;
  const r = (
    await ctx.db.query(
      `UPDATE courier_communes SET state = 'check', how = 'flag', why = $3, changed_at = now() WHERE company_id = $1 AND commune_code = $2 AND state = 'ok' RETURNING commune_code`,
      [companyId, c.code, why.slice(0, 300)],
    )
  )[0];
  return !!r;
}

/** The owners (admins of the store itself, not an agency's): they link communes. */
const owners = async (db: Db) => (await db.query(`SELECT id FROM profiles WHERE active AND 'admin' = ANY(roles) AND agency_id IS NULL`)).map((x: any) => num(x.id));

/** a line for the owners, in their language */
const say = (lang: Language, fr: string, en: string, ar: string) => (lang === 'ar' ? ar : lang === 'en' ? en : fr);

/**
 * Lock 5, « Commune erronée »: a company says the commune is wrong for parcels sent at home. Once is the customer's
 * mistake most of the time (Suivi › Erreurs handles it); twice in 14 days for the same commune, the link may be wrong:
 * it goes back to « to check » and the owners are told.
 */
export async function communeErrors(ctx: Ctx, co: { id: number; name: string; kind: string }, orderIds: number[]): Promise<number> {
  if (!orderIds.length || !hasList(co.kind)) return 0;
  const os = await ctx.db.query(`SELECT id, wilaya_id, commune FROM orders WHERE id = ANY($1) AND NOT is_stopdesk`, [orderIds]);
  let flagged = 0;
  const done = new Set<number>();
  for (const o of os) {
    const c = findCommune(num(o.wilaya_id), String(o.commune ?? ''));
    if (!c || done.has(c.code)) continue;
    done.add(c.code);
    // the company's « Commune erronée » of the last 14 days in that commune's wilaya (and the one it was part of)
    const same = (
      await ctx.db.query(
        `SELECT ref, wilaya_id, commune FROM orders WHERE company_id = $1 AND NOT is_stopdesk AND wilaya_id = ANY($2) AND ext_status ILIKE '%commune%erron%'
           AND ext_status_at > now() - interval '14 days' ORDER BY ext_status_at DESC LIMIT 50`,
        [co.id, [...new Set([c.wilaya, num(o.wilaya_id), c.wilaya58])]],
      )
    ).filter((x: any) => findCommune(num(x.wilaya_id), String(x.commune ?? ''))?.code === c.code);
    if (same.length < 2) continue;
    const refs = same.map((x: any) => String(x.ref)).slice(0, 4);
    if (!(await flagLink(ctx, co.id, c.wilaya, c.fr, `${co.name} : « Commune erronée » ${same.length} fois en 14 jours (${refs.join(', ')})`))) continue;
    flagged++;
    await tell(ctx, await owners(ctx.db), {
      kind: 'info',
      tag: `commune-err-${co.id}-${c.code}`,
      url: '#/livraison/api',
      text: (lang) => ({
        title: say(lang, `${co.name} : commune ${c.fr} à vérifier`, `${co.name}: commune ${c.fr} to check`, `${co.name}: بلدية ${c.ar || c.fr} للتحقق`),
        body: say(
          lang,
          `« Commune erronée » ${same.length} fois en 14 jours (${refs.join(', ')}). Reliez-la de nouveau dans Sociétés de livraison › Communes.`,
          `« Commune erronée » ${same.length} times in 14 days (${refs.join(', ')}). Link it again in Delivery companies › Communes.`,
          `« Commune erronée » ${same.length} مرات في 14 يوماً (${refs.join(', ')}). اربطها من جديد في شركات التوصيل › البلديات.`,
        ),
      }),
    });
  }
  return flagged;
}

// ---------------------------------------------------------------- the screen: Sociétés de livraison › Communes
const company = async (ctx: Ctx, id: number) => {
  const co = (await ctx.db.query('SELECT id, name, kind FROM delivery_companies WHERE id = $1', [id]))[0];
  if (!co) throw bad('Société introuvable');
  return { id: num(co.id), name: String(co.name), kind: String(co.kind) };
};
const shown = (c: Commune, r: LinkRow | undefined) => ({
  code: c.code,
  wilayaId: c.wilaya,
  fr: c.fr,
  ar: c.ar,
  before: communeLabel(c, false).before,
  beforeAr: communeLabel(c, true).before,
  state: r?.state ?? null,
  how: r?.how ?? null,
  extId: r?.extId ?? null,
  extName: r?.extName ?? null,
  extAr: r?.extAr ?? null,
  why: r?.why ?? null,
});

/** Every wilaya's links of a company, made where missing (`fresh`: read again from the company), four wilayas at a time. */
async function allLinks(ctx: Ctx, co: { id: number; kind: string }, o: { fresh?: boolean; changes?: LinkChange[] } = {}) {
  const out = new Map<number, LinkRow>();
  const failed: number[] = [];
  const todo = WILAYAS.map((_, i) => i + 1);
  const worker = async () => {
    for (let w = todo.shift(); w; w = todo.shift()) {
      const rows = await ensureLinks(ctx, co, w, o);
      if (!rows || !rows.size) failed.push(w);
      else for (const [k, r] of rows) out.set(k, r);
    }
  };
  await Promise.all([worker(), worker(), worker(), worker()]);
  return { rows: out, failed: failed.sort((a, b) => a - b) };
}

const counts = (rows: Iterable<LinkRow>) => {
  const n = { ok: 0, check: 0, none: 0, gone: 0 };
  for (const r of rows) n[r.state]++;
  return n;
};

/** A person's link (« Lier »), or « Pas chez eux » (ext null): kept until a person changes it. */
async function linkByHand(ctx: Ctx, co: { id: number; name: string; kind: string }, c: Commune, ext: ExtCommune | null) {
  if (ext) {
    // one company commune for one of ours (in this wilaya and the one it was part of): never two towns sent to the same place
    const other = (
      await ctx.db.query("SELECT commune_code, ext_name FROM courier_communes WHERE company_id = $1 AND ext_id = $2 AND state = 'ok' AND commune_code <> $3 AND wilaya_id = ANY($4::int[])", [
        co.id,
        ext.id,
        c.code,
        family(c.wilaya),
      ])
    ).find((r: any) => squash(String(r.ext_name ?? '')) === squash(ext.name));
    if (other) throw bad(`« ${ext.name} » est déjà reliée à ${COMMUNE_LIST.find((x) => x.code === num(other.commune_code))?.fr ?? 'une autre commune'}`);
  }
  await ctx.db.query(
    `INSERT INTO courier_communes (company_id, commune_code, wilaya_id, how, state, ext_id, ext_name, ext_ar, why, by_id, checked_at, changed_at)
     VALUES ($1,$2,$3,'hand',$4,$5,$6,$7,$8,$9,now(),now())
     ON CONFLICT (company_id, commune_code) DO UPDATE SET wilaya_id = EXCLUDED.wilaya_id, how = 'hand', state = EXCLUDED.state, ext_id = EXCLUDED.ext_id,
       ext_name = EXCLUDED.ext_name, ext_ar = EXCLUDED.ext_ar, why = EXCLUDED.why, by_id = EXCLUDED.by_id, checked_at = now(), changed_at = now()`,
    [co.id, c.code, c.wilaya, ext ? 'ok' : 'none', ext?.id ?? null, ext?.name ?? null, ext?.ar ?? null, ext ? null : WHY.hand, ctx.session.profile.id],
  );
  const at = ctx.now();
  return shown(c, { code: c.code, wilaya: c.wilaya, how: 'hand', state: ext ? 'ok' : 'none', extId: ext?.id ?? null, extName: ext?.name ?? null, extAr: ext?.ar ?? null, why: ext ? null : WHY.hand, checkedAt: at, changedAt: at });
}

const cid = z.number().int().positive();
export const communeLinkProcs = {
  /** One company's links: the counts, and the lines asked (« À vérifier »: check, none, gone; « Toutes »). */
  'communes.links': proc([], z.object({ companyId: cid, show: z.enum(['todo', 'all']).default('todo'), wilayaId: z.number().int().min(1).max(69).nullable().optional() }), async (ctx, i) => {
    const co = await company(ctx, i.companyId);
    const guardAt = (await getSetting(ctx.db, 'communesGuard')).at;
    if (!hasList(co.kind)) return { company: co, list: false, counts: { ok: 0, check: 0, none: 0, gone: 0 }, rows: [] as ReturnType<typeof shown>[], failed: [] as number[], guardAt };
    const { rows, failed } = await allLinks(ctx, co);
    const list = COMMUNE_LIST.filter((c) => (!i.wilayaId || c.wilaya === i.wilayaId) && rows.has(c.code) && (i.show === 'all' || rows.get(c.code)!.state !== 'ok'))
      .sort((a, b) => a.wilaya - b.wilaya || a.fr.localeCompare(b.fr, 'fr'))
      .map((c) => shown(c, rows.get(c.code)));
    return { company: co, list: true, counts: counts(rows.values()), rows: list, failed, guardAt };
  }),

  /** The company's communes of one of our wilayas, for « Lier » (with the one each is already linked to). */
  'communes.options': proc([], z.object({ companyId: cid, wilayaId: z.number().int().min(1).max(69) }), async (ctx, i) => {
    const co = await company(ctx, i.companyId);
    const list = (await companyList(ctx, co, i.wilayaId)) ?? [];
    const taken = new Map(
      (
        await ctx.db.query("SELECT commune_code, ext_id, ext_name FROM courier_communes WHERE company_id = $1 AND state = 'ok' AND ext_id IS NOT NULL AND wilaya_id = ANY($2::int[])", [
          co.id,
          family(i.wilayaId),
        ])
      ).map((r: any) => [extKey({ id: String(r.ext_id), name: String(r.ext_name ?? '') }), num(r.commune_code)]),
    );
    return list
      .map((x) => ({ id: x.id, name: x.name, ar: x.ar ?? null, takenBy: taken.has(extKey(x)) ? (COMMUNE_LIST.find((c) => c.code === taken.get(extKey(x)))?.fr ?? null) : null }))
      .sort((a, b) => a.name.localeCompare(b.name, 'fr'));
  }),

  /** A person's link (« Lier »), or « Pas chez eux » (extId null): kept until a person changes it. */
  'communes.link': proc([], z.object({ companyId: cid, code: cid, extId: z.string().max(120).nullable(), extName: z.string().max(200).nullable().optional() }), async (ctx, i) => {
    const co = await company(ctx, i.companyId);
    const c = COMMUNE_LIST.find((x) => x.code === i.code);
    if (!c) throw bad('Commune inconnue');
    let ext: ExtCommune | null = null;
    if (i.extId !== null) {
      const list = (await companyList(ctx, co, c.wilaya)) ?? [];
      // its id, and its name when two communes share the id (Ecotrack's postal codes): never a guess between them
      const byId = list.filter((x) => x.id === i.extId);
      if (!i.extName && byId.length > 1) throw bad(`${co.name} a ${byId.length} communes avec cet identifiant : choisissez-la dans la liste`);
      ext = i.extName ? (byId.find((x) => squash(x.name) === squash(i.extName!)) ?? null) : (byId[0] ?? null);
      if (!ext) throw bad(`${co.name} n’a pas cette commune dans ${String(c.wilaya).padStart(2, '0')} ${WILAYAS[c.wilaya - 1]} : relisez sa liste`);
    }
    return linkByHand(ctx, co, c, ext);
  }),

  /** « Lier les N au même nom »: the « check » lines whose company commune has exactly the official name (only the Arabic
   *  name differs), linked by the person who pressed it. */
  'communes.linkSameName': proc([], z.object({ companyId: cid, wilayaId: z.number().int().min(1).max(69).nullable().optional() }), async (ctx, i) => {
    const co = await company(ctx, i.companyId);
    const rows = await ctx.db.query(
      `SELECT * FROM courier_communes WHERE company_id = $1 AND state = 'check' AND how = 'auto' AND why = $2 ${i.wilayaId ? 'AND wilaya_id = $3' : ''}`,
      i.wilayaId ? [co.id, WHY.arabic, i.wilayaId] : [co.id, WHY.arabic],
    );
    let n = 0;
    for (const r of rows.map(rowOf)) {
      const c = COMMUNE_LIST.find((x) => x.code === r.code);
      if (!c || !r.extId) continue;
      try {
        await linkByHand(ctx, co, c, { id: r.extId, name: r.extName ?? '', ar: r.extAr });
        n++;
      } catch {
        /* that company commune is already linked to another: left to check */
      }
    }
    return { linked: n };
  }),

  /** « Relire la liste »: the company's list read again, every wilaya. */
  'communes.refresh': proc([], z.object({ companyId: cid }), async (ctx, i) => {
    const co = await company(ctx, i.companyId);
    const changes: LinkChange[] = [];
    const { rows, failed } = await allLinks(ctx, co, { fresh: true, changes });
    return { counts: counts(rows.values()), changes: changes.length, failed };
  }),

  /** The nightly guard (lock 5): every company's list read again, the orders' commune numbers filled, what each company
   *  saved for the last parcels compared, and the owners told of anything new to look at. */
  'communes.guard': proc([], z.object({}), async (ctx) => guard(ctx)),
};

/**
 * Orders whose commune number is missing or may be stale (changed in the last 3 days): filled from their commune's name
 * (lock 2), by batches of 1,000, at most `limit` read a night.
 */
export async function fillCommuneCodes(db: Db, limit = 50_000): Promise<number> {
  let n = 0;
  let seen = 0;
  let after: number | null = null;
  while (seen < limit) {
    const rows: any[] = await db.query(
      `SELECT id, wilaya_id, commune, commune_code FROM orders WHERE ($1::bigint IS NULL OR id < $1) AND (commune_code IS NULL OR updated_at > now() - interval '3 days')
         ORDER BY id DESC LIMIT 1000`,
      [after],
    );
    if (!rows.length) break;
    seen += rows.length;
    after = num(rows[rows.length - 1].id);
    const set: [number, number | null][] = [];
    for (const r of rows) {
      const code = r.wilaya_id && r.commune ? (findCommune(num(r.wilaya_id), String(r.commune))?.code ?? null) : null;
      if (code !== (r.commune_code == null ? null : num(r.commune_code))) set.push([num(r.id), code]);
    }
    if (set.length) {
      await db.query(`UPDATE orders o SET commune_code = v.code FROM (SELECT unnest($1::bigint[]) AS id, unnest($2::int[]) AS code) v WHERE o.id = v.id`, [
        set.map((x) => x[0]),
        set.map((x) => x[1]),
      ]);
      n += set.length;
    }
    if (rows.length < 1000) break;
  }
  return n;
}

/** The commune number of one order, from its name (lock 2): kept beside the name, never instead of it. */
export async function setCommuneCode(db: Db, orderId: number, wilayaId: number | null, commune: string | null): Promise<void> {
  const code = wilayaId && commune ? (findCommune(wilayaId, commune)?.code ?? null) : null;
  await db.query('UPDATE orders SET commune_code = $2 WHERE id = $1 AND commune_code IS DISTINCT FROM $2::int', [orderId, code]);
}

/**
 * What ZR saved for the parcels sent with a link in the last 36 hours (its own parcel page) against the link: another
 * commune there means the link sent the parcel somewhere else than Pilotix thinks — the link goes back to « to check ».
 * Parcels with a « Commune erronée » or not on their way any more are left out (the commune may have been changed there
 * on purpose).
 */
async function savedRight(ctx: Ctx, co: { id: number; kind: string; name: string }, rows: Map<number, LinkRow>): Promise<{ ref: string; commune: string; saved: string }[]> {
  const run = ctx.server?.courier;
  if (!run || co.kind !== 'zr') return [];
  const sent = await ctx.db.query(
    `SELECT id, ref, wilaya_id, commune, tracking, ext_id, shipped_at FROM orders WHERE company_id = $1 AND tracking IS NOT NULL AND NOT is_stopdesk
       AND shipped_at > now() - interval '36 hours' AND coalesce(ext_status, '') NOT ILIKE '%commune%'
       AND follow_status IN ('prepared', 'shipped', 'out_for_delivery') ORDER BY shipped_at DESC LIMIT 150`,
    [co.id],
  );
  const wrong: { ref: string; commune: string; saved: string }[] = [];
  for (const o of sent) {
    const c = findCommune(num(o.wilaya_id), String(o.commune ?? ''));
    const r = c ? rows.get(c.code) : undefined;
    // sent with this very link (it was not changed since)
    if (!c || !r || r.state !== 'ok' || !r.extName || new Date(o.shipped_at).getTime() < r.changedAt) continue;
    try {
      const info: any = await run('parcel', { companyId: co.id, item: { id: num(o.id), tracking: String(o.tracking), extId: o.ext_id ?? null } }, ctx);
      const saved = String(info?.delivery?.district ?? '').trim();
      if (saved && squash(saved) !== squash(r.extName) && soundKey(saved) !== soundKey(r.extName)) {
        wrong.push({ ref: String(o.ref), commune: c.fr, saved });
        await flagLink(ctx, co.id, c.wilaya, c.fr, `${co.name} a enregistré « ${saved} » pour ${o.ref} (envoyé : « ${r.extName} »)`);
        r.state = 'check';
      }
    } catch {
      /* the company did not answer for this parcel: tomorrow */
    }
  }
  return wrong;
}

/** The guard's last night, kept for the screen (settings › communesGuard). */
type GuardRun = SettingsMap['communesGuard'];

/** Lock 5, every night: the links read again, the commune numbers filled, the owners told once of what changed. */
export async function guard(ctx: Ctx): Promise<GuardRun> {
  const cos = await ctx.db.query('SELECT id, name, kind FROM delivery_companies WHERE active ORDER BY id');
  const out: GuardRun = { at: new Date(ctx.now()).toISOString(), companies: [], codesFilled: 0 };
  out.codesFilled = await fillCommuneCodes(ctx.db);
  for (const r of cos) {
    const co = { id: num(r.id), name: String(r.name), kind: String(r.kind) };
    if (!hasList(co.kind)) continue;
    const changes: LinkChange[] = [];
    try {
      const { rows } = await allLinks(ctx, co, { fresh: true, changes });
      const wrong = await savedRight(ctx, co, rows);
      out.companies.push({ companyId: co.id, name: co.name, ...counts(rows.values()), changes: changes.length, wrongSaved: wrong.length, error: null });
      const news = changes.length + wrong.length;
      if (!news) continue;
      const gone = changes.filter((x) => x.to === 'gone').length;
      const names = [...changes.map((x) => x.fr), ...wrong.map((x) => `${x.commune} (${x.ref})`)].slice(0, 4).join(', ') + (news > 4 ? '…' : '');
      await tell(ctx, await owners(ctx.db), {
        kind: 'info',
        tag: `communes-${co.id}`,
        url: '#/livraison/api',
        text: (lang) => ({
          title: say(lang, `${co.name} : ${news} commune${news > 1 ? 's' : ''} à vérifier`, `${co.name}: ${news} commune${news > 1 ? 's' : ''} to check`, `${co.name}: ${news} بلدية للتحقق`),
          body: say(
            lang,
            `${names}${gone ? ` · ${gone} n’existe${gone > 1 ? 'nt' : ''} plus chez ${co.name}` : ''}. Sociétés de livraison › Communes.`,
            `${names}${gone ? ` · ${gone} no longer at ${co.name}` : ''}. Delivery companies › Communes.`,
            `${names}${gone ? ` · ${gone} لم تعد عند ${co.name}` : ''}. شركات التوصيل › البلديات.`,
          ),
        }),
      });
    } catch (e) {
      out.companies.push({ companyId: co.id, name: co.name, ok: 0, check: 0, none: 0, gone: 0, changes: 0, wrongSaved: 0, error: ((e as Error)?.message || 'Erreur').slice(0, 300) });
    }
  }
  await setSetting(ctx.db, 'communesGuard', out, ctx.session.profile.id);
  return out;
}
