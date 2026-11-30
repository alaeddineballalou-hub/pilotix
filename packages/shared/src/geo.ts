import geo from './geo.json';

/** Arabic names of the 69 wilayas (code → name). */
export const WILAYAS_AR: Record<number, string> = geo.wilayaAr as unknown as Record<number, string>;

/** The new wilayas (2026) and the wilaya their communes were previously part of. */
export const NEW_WILAYA_PARENT: Record<number, number> = { 59: 3, 60: 5, 61: 7, 62: 12, 63: 13, 64: 14, 65: 17, 66: 17, 67: 26, 68: 28, 69: 32 };

/** A wilaya created in 2026 (59–69). */
export const isNewWilaya = (wilayaId: number | null | undefined): boolean => !!wilayaId && NEW_WILAYA_PARENT[wilayaId] !== undefined;

/**
 * The wilaya a delivery company that still counts 58 wilayas knows this one as: a new wilaya (2026) is the one its
 * communes were part of (Bou Saâda 68 → M'Sila 28); any other wilaya is itself. Pilotix keeps the 69 everywhere else
 * (the owner, 28 Nov 2026).
 */
export const oldWilaya = (wilayaId: number): number => NEW_WILAYA_PARENT[wilayaId] ?? wilayaId;

/** This wilaya and, for a new one (2026), also the one it was part of: where the companies still keep its bureaus and prices. */
export const wilayaAndOld = (wilayaId: number): number[] => (isNewWilaya(wilayaId) ? [wilayaId, oldWilaya(wilayaId)] : [wilayaId]);

/** The new wilayas (2026) made from each old one (M'Sila 28 → [68]; Djelfa 17 → [65, 66]). */
export const NEW_WILAYAS_OF: Record<number, number[]> = Object.entries(NEW_WILAYA_PARENT).reduce<Record<number, number[]>>((m, [n, o]) => {
  (m[o] ??= []).push(Number(n));
  return m;
}, {});

/** The wilayas a company that counts 58 sees as one: the old wilaya and the new ones made from it (Bou Saâda 68 and
 *  M'Sila 28 → [28, 68]); any other wilaya: itself. */
export const wilayaFamily = (wilayaId: number): number[] => {
  const o = oldWilaya(wilayaId);
  return [o, ...(NEW_WILAYAS_OF[o] ?? [])];
};

/** Same wilaya for a company that counts 58 (a swap's price, ZR's « same wilaya only » rule). */
export const sameOldWilaya = (a: number | null | undefined, b: number | null | undefined): boolean => !!a && !!b && oldWilaya(a) === oldWilaya(b);

/**
 * One commune of the official list (the owner's choice, 30 Nov 2026): law 26-06 of 4 April 2026 (JO n° 25) counts
 * 69 wilayas and 1,541 communes. Numbers and names from the public list « geoalgeria » 2.6.0 (MIT, ONS 2021 codes);
 * every Pilotix commune of before was paired with its number and checked against Algérie Poste's list.
 */
export interface Commune {
  /** its official number (ONS « WWCC »: 1647 = Maalma, Alger): never changes, even when the name does */
  code: number;
  /** its wilaya (1–69) */
  wilaya: number;
  /** the wilaya it was part of before 2026 (1–58): where a delivery company that counts 58 files it */
  wilaya58: number;
  fr: string;
  ar: string;
  /** names it was known by (Pilotix's list before 30 Nov 2026, older spellings): still found, never shown as its name */
  old: string[];
  /** its old name, shown small under the new one when the name changed a lot (« Hammam Debagh », before « Hammam
   *  Maskhoutine »): the owner's choice for those 69 communes, 30 Nov 2026. `ar` null: the Arabic name did not change */
  before?: { fr: string; ar: string | null };
}

/** All 1,541 communes: [wilaya code (1–69), French name, Arabic name], official names. */
export const COMMUNES = geo.communes as [number, string, string][];

type InfoRow = [number, number, string[], [string, string | null]?];
/** Every commune with its number, old wilaya and old names (same order as COMMUNES). */
export const COMMUNE_LIST: Commune[] = COMMUNES.map(([wilaya, fr, ar], i) => {
  const [code, wilaya58, old, before] = (geo.info as unknown as InfoRow[])[i];
  return { code, wilaya, wilaya58, fr, ar, old, ...(before ? { before: { fr: before[0], ar: before[1] } } : {}) };
});

const byName = (a: Commune, b: Commune) => a.fr.localeCompare(b.fr, 'fr');

/** The communes of a wilaya (its own: the 11 wilayas of 2026 with theirs, the wilaya they came from without them). */
export function communeListOf(wilayaId: number): Commune[] {
  return COMMUNE_LIST.filter((c) => c.wilaya === wilayaId).sort(byName);
}

/** Communes to offer for a wilaya: [wilaya, French name, Arabic name], official names. */
export function communesOf(wilayaId: number): [number, string, string][] {
  return communeListOf(wilayaId).map((c) => [c.wilaya, c.fr, c.ar]);
}

/**
 * The communes a delivery company that still counts 58 wilayas files under this wilaya: an old wilaya with the
 * communes that went to its new wilayas in 2026 (M'Sila 28 with Bou Saâda's), a new wilaya with its own.
 */
export function communesFiledUnder(wilayaId: number): Commune[] {
  return (isNewWilaya(wilayaId) ? COMMUNE_LIST.filter((c) => c.wilaya === wilayaId) : COMMUNE_LIST.filter((c) => c.wilaya58 === wilayaId)).sort(byName);
}

const fold = (s: string) =>
  s
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');
const foldAr = (s: string) =>
  s
    .normalize('NFKC')
    .replace(/[ً-ٰٟـ]/g, '')
    .replace(/[أإآٱ]/g, 'ا')
    .replace(/ى/g, 'ي')
    .replace(/ة/g, 'ه')
    .replace(/[ءؤئ]/g, '')
    .replace(/ڨ/g, 'ق')
    .replace(/ڤ/g, 'ف')
    .replace(/ھ/g, 'ه')
    .replace(/ی/g, 'ي')
    .replace(/ک/g, 'ك')
    .replace(/[^ء-ي]/g, '');

/** A commune name written one way, to compare: Latin without accents, case, spaces or dashes; Arabic with one alef,
 *  one ya, ه for ة, no hamza seat or short vowels. */
export function communeNameKey(name: string | null | undefined): string {
  const t = String(name ?? '').trim();
  return /[؀-ۿ]/.test(t) ? `a${foldAr(t)}` : `f${fold(t)}`;
}

let index: Map<number, Map<string, Commune[]>> | null = null;
/** Every name (official and old, French and Arabic) of the communes, by the wilaya they were part of before 2026. */
function nameIndex() {
  if (index) return index;
  index = new Map();
  for (const c of COMMUNE_LIST) {
    let m = index.get(c.wilaya58);
    if (!m) index.set(c.wilaya58, (m = new Map()));
    for (const n of [c.fr, c.ar, ...c.old]) {
      const k = communeNameKey(n);
      if (k.length < 3) continue;
      const list = m.get(k) ?? [];
      if (!list.includes(c)) list.push(c);
      m.set(k, list);
    }
  }
  return index;
}

/**
 * The commune a name stands for in a wilaya: its official name or a name it was known by (« Mahelma » is Maalma,
 * 1647), French or Arabic, accents and spaces aside. In this wilaya first, then in the wilayas it was one with
 * before 2026 (« M'Sila, Bou Saada » is Bou Saâda, now wilaya 68). null: no commune has this name there, or two do.
 */
export function findCommune(wilayaId: number | null | undefined, name: string | null | undefined): Commune | null {
  const w = Number(wilayaId) || 0;
  const k = communeNameKey(name);
  if (!w || k.length < 3) return null;
  const hits = nameIndex().get(oldWilaya(w))?.get(k) ?? [];
  const here = hits.filter((c) => c.wilaya === w);
  if (here.length === 1) return here[0];
  return hits.length === 1 ? hits[0] : null;
}

/** What makes two names the same commune: its official number when the name is on the list, else the name written
 *  one way (« Mahelma » and « Maalma » are both « #1647 »). */
export function communeKey(wilayaId: number | null | undefined, name: string | null | undefined): string {
  const c = findCommune(wilayaId, name);
  return c ? `#${c.code}` : communeNameKey(name);
}

/** How a commune shows in a list: its name in the screen's language and, for the 69 whose name changed a lot, the
 *  old name to write small under it (null when there is none in that language). */
export function communeLabel(c: Commune, ar: boolean): { name: string; before: string | null } {
  return { name: ar ? c.ar || c.fr : c.fr, before: c.before ? (ar ? c.before.ar : c.before.fr) : null };
}

/** All the names a list's search finds a commune by (« Mahelma » finds Maalma). */
export const communeSearchText = (c: Commune): string => [c.fr, c.ar, ...c.old].join(' ');
