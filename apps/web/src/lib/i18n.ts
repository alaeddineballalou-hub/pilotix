import type { Language } from '@pilotix/shared';
import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';
import { store } from './store';
import { FRAME_FR, LATER_FR, PART_TEXTS } from './textfiles.gen';

// Every feature keeps its own translation files: locales/<lang>/<feature>.json → t('<feature>:key') or t('<feature>.key').
// French is also the fallback when a text is missing. The French texts of the app's frame (menu, login, the order
// card…) sit in the app's first file; each page fetches its other French files with its code (withTexts, ledger P4-03b1,
// the lists in textfiles.gen.ts, written by scripts/textfiles.mjs). English and Arabic each come in a file of their own,
// fetched only for the people who read them: one language's texts weigh about as much as the rest of the app.
type Files = Record<string, { default: Record<string, unknown> }>;
const LOAD: Record<Exclude<Language, 'fr'>, () => Promise<{ default: Files }>> = {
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

/** French files fetched later, by name: those already there, those on their way */
const LATER = new Map(Object.entries(LATER_FR).flatMap(([path, load]) => {
  const m = fileName(path);
  return m ? [[m[1], load] as const] : [];
}));
const frThere = new Set<string>();
const frComing = new Map<string, Promise<void>>();

/** Fetches one French file (once); a failed download is tried again next time. */
function loadFrench(name: string): Promise<void> {
  const load = LATER.get(name);
  if (!load || frThere.has(name)) return Promise.resolve();
  let p = frComing.get(name);
  if (!p) {
    p = load().then((mod) => {
      i18n.addResourceBundle('fr', 'translation', { [name]: mod.default }, true, true);
      frThere.add(name);
    });
    p.catch(() => frComing.delete(name));
    frComing.set(name, p);
  }
  return p;
}

/** A part's code and its French texts, together: `withTexts('pages/orders', () => import('./pages/orders'))`. */
export function withTexts<M>(part: string, load: () => Promise<M>): Promise<M> {
  return Promise.all([load(), Promise.all((PART_TEXTS[part] ?? []).map(loadFrench))]).then(([m]) => m);
}

i18n.use(initReactI18next).init({
  resources: { fr: { translation: bundle(FRAME_FR) } },
  lng: 'fr',
  fallbackLng: 'fr',
  interpolation: { escapeValue: false },
  returnNull: false,
  // The safety net: a text whose French file is not there yet (a key that scripts/textfiles.mjs could not see) fetches
  // that file, and the screens that use texts draw again when it arrives (« added »), instead of keeping the key.
  saveMissing: true,
  missingKeyHandler: (_lngs, _ns, key) => {
    const name = key.split(/[.:]/)[0];
    if (LATER.has(name) && !frThere.has(name)) void loadFrench(name).catch(() => undefined);
  },
  react: { bindI18nStore: 'added' },
});

const loaded = new Set<Language>(['fr']);
const loading = new Map<Language, Promise<void>>();

/** Makes sure a language's texts are there (French always is). A failed download is tried again next time. */
export function loadLanguage(lang: Language): Promise<void> {
  if (loaded.has(lang)) return Promise.resolve();
  let p = loading.get(lang);
  if (!p) {
    p = LOAD[lang as Exclude<Language, 'fr'>]().then(({ default: files }) => {
      const texts = bundle(files);
      if (lang === 'ar') pluralFallback(texts);
      i18n.addResourceBundle(lang, 'translation', texts, true, true);
      loaded.add(lang);
    });
    p.catch(() => loading.delete(lang));
    loading.set(lang, p);
  }
  return p;
}

const saved = store.get('lang') as Language | null;
const initial: Language = saved === 'en' || saved === 'ar' ? saved : 'fr';
/** the language last asked for: a slow download never switches back to a language the person has left since */
let wanted: Language = initial;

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
