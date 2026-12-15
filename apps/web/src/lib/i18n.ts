import type { Language } from '@pilotix/shared';
import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';
import { store } from './store';
import { FRAME_FR, LATER_FR, LATER_LANG, PART_TEXTS } from './textfiles.gen';

// Every feature keeps its own translation files: locales/<lang>/<feature>.json → t('<feature>:key') or t('<feature>.key').
// French is also the fallback when a text is missing. The French texts of the app's frame (menu, login, the order
// card…) sit in the app's first file; each page fetches its other French files with its code (withTexts, ledger P4-03b1,
// the lists in textfiles.gen.ts, written by scripts/textfiles.mjs). English and Arabic are split the same way (P4-03b2):
// the frame's files in a file of their own, fetched only for the people who read that language (i18n-en.ts, i18n-ar.ts),
// and each page's other files fetched with the page in the reader's language.
type Files = Record<string, { default: Record<string, unknown> }>;
type Other = Exclude<Language, 'fr'>;
const FRAME: Record<Other, () => Promise<{ default: Files }>> = {
  en: () => import('./i18n-en'),
  ar: () => import('./i18n-ar'),
};

const fileName = (path: string) => path.match(/locales\/\w+\/([\w-]+)\.json$/);

/** One language's files as one tree: the file's name is the first part of the key (« orders.tabs.all »). */
function bundle(files: Files): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [path, mod] of Object.entries(files)) {
    const m = fileName(path);
    if (m) out[m[1]] = mod.default;
  }
  return out;
}

// Arabic counts have six forms (0, 1, 2, 3–10, 11–99, other); the files give « _one » and « _other ». Without a key
// for the others, i18next would show the French text: the plain key (tried before French) takes the « _other » text.
function pluralFallback(o: Record<string, unknown>) {
  for (const [k, v] of Object.entries(o)) {
    if (v && typeof v === 'object' && !Array.isArray(v)) pluralFallback(v as Record<string, unknown>);
    else if (typeof v === 'string' && k.endsWith('_other') && !(k.slice(0, -6) in o)) o[k.slice(0, -6)] = v;
  }
}

function addTexts(lang: Language, texts: Record<string, unknown>) {
  if (lang === 'ar') pluralFallback(texts);
  i18n.addResourceBundle(lang, 'translation', texts, true, true);
}

const byName = (files: Record<string, () => Promise<Files[string]>>) =>
  new Map(
    Object.entries(files).flatMap(([path, load]) => {
      const m = fileName(path);
      return m ? [[m[1], load] as const] : [];
    }),
  );
/** Each language's files fetched later, by name: those already there, those on their way */
const LATER: Record<Language, Map<string, () => Promise<Files[string]>>> = {
  fr: byName(LATER_FR),
  en: byName(LATER_LANG.en),
  ar: byName(LATER_LANG.ar),
};
const there: Record<Language, Set<string>> = { fr: new Set(), en: new Set(), ar: new Set() };
const coming: Record<Language, Map<string, Promise<void>>> = { fr: new Map(), en: new Map(), ar: new Map() };
/** The files fetched later so far (asked for by a page or by the safety net): a language chosen later fetches them too. */
const opened = new Set<string>();

const saved = store.get('lang') as Language | null;
const initial: Language = saved === 'en' || saved === 'ar' ? saved : 'fr';
/** the language last asked for: a slow download never switches back to a language the person has left since */
let wanted: Language = initial;

/** Fetches one file of one language (once); a failed download is tried again next time. */
function loadFile(lang: Language, name: string): Promise<void> {
  const load = LATER[lang].get(name);
  if (!load || there[lang].has(name)) return Promise.resolve();
  let p = coming[lang].get(name);
  if (!p) {
    p = load().then((mod) => {
      addTexts(lang, { [name]: mod.default });
      there[lang].add(name);
    });
    p.catch(() => coming[lang].delete(name));
    coming[lang].set(name, p);
  }
  return p;
}

/** Fetches files in French (the fallback, always) and in the reader's language. */
function loadFiles(names: string[]): Promise<void> {
  for (const n of names) opened.add(n);
  const langs: Language[] = wanted === 'fr' ? ['fr'] : ['fr', wanted];
  return Promise.all(langs.flatMap((l) => names.map((n) => loadFile(l, n)))).then(() => undefined);
}

/** A part's code and its texts, together: `withTexts('pages/orders', () => import('./pages/orders'))`. */
export function withTexts<M>(part: string, load: () => Promise<M>): Promise<M> {
  return Promise.all([load(), loadFiles(PART_TEXTS[part] ?? [])]).then(([m]) => m);
}

i18n.use(initReactI18next).init({
  resources: { fr: { translation: bundle(FRAME_FR) } },
  lng: 'fr',
  fallbackLng: 'fr',
  interpolation: { escapeValue: false },
  returnNull: false,
  // The safety net: a text whose file is not there yet (a key that scripts/textfiles.mjs could not see) fetches that
  // file (French and the reader's language), and the screens that use texts draw again when it arrives (« added »),
  // instead of keeping the key.
  saveMissing: true,
  missingKeyHandler: (_lngs, _ns, key) => {
    const name = key.split(/[.:]/)[0];
    if (LATER.fr.has(name) && !there.fr.has(name)) void loadFiles([name]).catch(() => undefined);
  },
  react: { bindI18nStore: 'added' },
});

const frameThere = new Set<Language>(['fr']);
const frameComing = new Map<Language, Promise<void>>();

/**
 * Makes sure a language's texts are there (French always is): its frame's files, and the files already opened by the
 * pages in another language. A failed download is tried again next time.
 */
export function loadLanguage(lang: Language): Promise<void> {
  if (lang === 'fr') return Promise.resolve();
  let p = frameThere.has(lang) ? Promise.resolve() : frameComing.get(lang);
  if (!p) {
    p = FRAME[lang]().then(({ default: files }) => {
      addTexts(lang, bundle(files));
      frameThere.add(lang);
    });
    p.catch(() => frameComing.delete(lang));
    frameComing.set(lang, p);
  }
  return Promise.all([p, ...[...opened].map((n) => loadFile(lang, n))]).then(() => undefined);
}

/**
 * Arabic flips the page right-to-left. Numbers, phones and references keep their direction (class "ltr").
 * The page changes language once that language's texts are there (a moment, the first time); offline, it stays as it is.
 */
export function applyLanguage(lang: Language): Promise<void> {
  wanted = lang;
  store.set('lang', lang);
  return loadLanguage(lang).then(
    async () => {
      if (wanted !== lang) return;
      document.documentElement.lang = lang;
      document.documentElement.dir = lang === 'ar' ? 'rtl' : 'ltr';
      if (i18n.language !== lang) await i18n.changeLanguage(lang);
    },
    () => undefined,
  );
}

/** The app is drawn once the reader's language is there (main.tsx waits for it), so it never opens in French first. */
export const i18nReady: Promise<void> = applyLanguage(initial);

export default i18n;
