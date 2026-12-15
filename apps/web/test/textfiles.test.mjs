// The French texts by page (ledger P4-03b1, issues L2, 16 Dec 2026). Only the frame's French files sit in the app's first
// file; each page fetches its other files with its code (src/lib/i18n.ts › withTexts, lists in src/lib/textfiles.gen.ts
// written by scripts/textfiles.mjs). Pinned here: the lists are up to date with the code, every page loaded later goes
// through withTexts, and a text whose file is not there yet is never left as its key (the safety net fetches the file).
// English and Arabic the same way (P4-03b2): the frame's files in src/lib/i18n-en.ts / i18n-ar.ts (also written by the
// script), each page's other files fetched with the page in the reader's language, and fetched again on a language change.
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { compute, GEN, LANG_GEN, LANGS, render, renderLang, TEXT_FILES } from '../scripts/textfiles.mjs';

const WEB = fileURLToPath(new URL('../', import.meta.url));
const SRC = join(WEB, 'src');
const require = createRequire(join(WEB, 'package.json'));

test('src/lib/textfiles.gen.ts is up to date (run node apps/web/scripts/textfiles.mjs)', () => {
  assert.equal(readFileSync(GEN, 'utf8').replace(/\r\n/g, '\n'), render(compute()));
});

test('src/lib/i18n-en.ts and i18n-ar.ts are up to date (run node apps/web/scripts/textfiles.mjs)', () => {
  const lists = compute();
  for (const l of LANGS) assert.equal(readFileSync(LANG_GEN[l], 'utf8').replace(/\r\n/g, '\n'), renderLang(l, lists), l);
});

test('English and Arabic: the frame in its own file, every other file fetched with its page', () => {
  const { frame } = compute();
  const gen = readFileSync(GEN, 'utf8');
  for (const l of LANGS) {
    // the same 66 files in every language, so a page's list is right in all three
    assert.deepEqual(readdirSync(join(SRC, 'locales', l)).filter((f) => f.endsWith('.json')).map((f) => f.slice(0, -5)).sort(), TEXT_FILES, l);
    const own = readFileSync(LANG_GEN[l], 'utf8');
    const inFrame = [...own.matchAll(new RegExp(`'\\.\\./locales/${l}/([\\w-]+)\\.json'`, 'g'))].map((m) => m[1]);
    assert.deepEqual(inFrame, frame, `${l}: the frame's files, no more`);
    assert.match(own, /\{ eager: true \}/);
    // the later glob takes every file of the language but the frame's
    const later = gen.slice(gen.indexOf(`  ${l}: import.meta.glob(`));
    assert.ok(later.includes(`'../locales/${l}/*.json'`), l);
    for (const t of frame) assert.ok(later.includes(`'!../locales/${l}/${t}.json'`), `${l}: ${t} left out of the later files`);
  }
});

test('i18n.ts fetches a page\'s files in the reader\'s language, and the opened ones again on a language change', () => {
  const src = readFileSync(join(SRC, 'lib/i18n.ts'), 'utf8');
  assert.match(src, /en: \(\) => import\('\.\/i18n-en'\)/);
  assert.match(src, /ar: \(\) => import\('\.\/i18n-ar'\)/);
  assert.match(src, /en: byName\(LATER_LANG\.en\)/);
  assert.match(src, /ar: byName\(LATER_LANG\.ar\)/);
  // withTexts → loadFiles: French (the fallback) and the language last asked for
  assert.match(src, /withTexts[\s\S]*?loadFiles\(PART_TEXTS\[part\]/);
  assert.match(src, /const langs: Language\[\] = wanted === 'fr' \? \['fr'\] : \['fr', wanted\]/);
  // loadLanguage: the frame's file and every file opened so far
  assert.match(src, /\[\.\.\.opened\]\.map\(\(n\) => loadFile\(lang, n\)\)/);
  // Arabic plural fallback kept on every Arabic file, frame or page
  assert.match(src, /function addTexts[\s\S]*?if \(lang === 'ar'\) pluralFallback\(texts\)/);
  assert.equal([...src.matchAll(/addResourceBundle\(/g)].length, 1, 'every file goes through addTexts');
});

test('every page loaded later fetches its texts with its code', () => {
  for (const f of ['main.tsx', 'pages/registry.tsx']) {
    const src = readFileSync(join(SRC, f), 'utf8');
    const lazy = [...src.matchAll(/\bimport\(/g)].length;
    const gated = [...src.matchAll(/\b(?:P|withTexts)\('[^']+',\s*\(\) => import\(/g)].length;
    assert.ok(lazy > 0);
    assert.equal(gated, lazy, `${f}: every import('./…') goes through P('<path>', …) or withTexts('<path>', …)`);
  }
});

test('the frame keeps the texts every screen needs, and the pages fetch the others', () => {
  const { frame, parts } = compute();
  for (const t of ['common', 'nav', 'login', 'auth', 'shell', 'status', 'orders']) assert.ok(frame.includes(t), `${t} in the frame`);
  const later = TEXT_FILES.filter((t) => !frame.includes(t));
  assert.ok(later.length > 0, 'some French files are fetched later');
  // every file fetched later belongs to some part (else nothing would ask for it but the safety net)
  const asked = new Set(Object.values(parts).flat());
  for (const t of later) assert.ok(asked.has(t), t);
  // the lists name real files only
  for (const list of Object.values(parts)) for (const t of list) assert.ok(TEXT_FILES.includes(t) && !frame.includes(t), t);
  assert.ok(parts['pages/paie'].includes('paie'), 'Paie brings its texts');
});

test('i18n.ts sets the safety net up', () => {
  const src = readFileSync(join(SRC, 'lib/i18n.ts'), 'utf8');
  assert.match(src, /saveMissing: true/);
  assert.match(src, /missingKeyHandler:/);
  assert.match(src, /bindI18nStore: 'added'/);
  assert.match(src, /resources: \{ fr: \{ translation: bundle\(FRAME_FR\) \} \}/);
});

// The library itself, set up as src/lib/i18n.ts does it: a text of a file not there yet asks for that file once, and
// reads right once it has arrived (French, and English falling back to French for a text English lacks).
test('the safety net: a missing file is fetched, then the text reads right', async () => {
  const i18next = require('i18next');
  const read = (lang, name) => JSON.parse(readFileSync(join(SRC, 'locales', lang, `${name}.json`), 'utf8'));
  const { frame } = compute();
  const later = TEXT_FILES.find((t) => !frame.includes(t) && Object.keys(read('fr', t)).length);
  const key0 = Object.entries(read('fr', later)).find(([, v]) => typeof v === 'string')[0];
  const key = `${later}.${key0}`;
  const asked = [];
  const i18n = i18next.createInstance();
  await i18n.init({
    resources: { fr: { translation: Object.fromEntries(frame.map((t) => [t, read('fr', t)])) } },
    lng: 'fr',
    fallbackLng: 'fr',
    interpolation: { escapeValue: false },
    returnNull: false,
    saveMissing: true,
    missingKeyHandler: (_l, _n, k) => asked.push(k.split(/[.:]/)[0]),
    initImmediate: false,
  });
  assert.equal(i18n.t('common.x-not-a-key'), 'common.x-not-a-key');
  assert.equal(i18n.t(key), key, 'not there yet: the key (for a moment)');
  assert.ok(asked.includes(later), 'the missing file is asked for');
  let added = 0;
  i18n.store.on('added', () => added++);
  i18n.addResourceBundle('fr', 'translation', { [later]: read('fr', later) }, true, true);
  assert.equal(added, 1, 'the screens hear « added » and draw again');
  assert.equal(i18n.t(key), read('fr', later)[key0]);
  // English without that key falls back to the French file once it is there
  i18n.addResourceBundle('en', 'translation', { common: read('en', 'common') }, true, true);
  await i18n.changeLanguage('en');
  assert.equal(i18n.t(key), read('fr', later)[key0]);
  assert.equal(readdirSync(join(SRC, 'locales', 'fr')).length, TEXT_FILES.length);
});

// The language change, as i18n.ts does it: a page opened in French, then English chosen: its English file arrives and
// the text reads in English; before it is there, the French text shows (never the key).
test('a language change: the page\'s file in the new language replaces the French text', async () => {
  const i18next = require('i18next');
  const read = (lang, name) => JSON.parse(readFileSync(join(SRC, 'locales', lang, `${name}.json`), 'utf8'));
  const { frame } = compute();
  const later = TEXT_FILES.find((t) => {
    if (frame.includes(t)) return false;
    const fr = read('fr', t), en = read('en', t);
    return Object.entries(fr).some(([k, v]) => typeof v === 'string' && typeof en[k] === 'string' && en[k] !== v);
  });
  const fr = read('fr', later), en = read('en', later);
  const key0 = Object.keys(fr).find((k) => typeof fr[k] === 'string' && typeof en[k] === 'string' && en[k] !== fr[k]);
  const key = `${later}.${key0}`;
  const i18n = i18next.createInstance();
  await i18n.init({
    resources: { fr: { translation: Object.fromEntries([...frame, later].map((t) => [t, read('fr', t)])) } },
    lng: 'fr', fallbackLng: 'fr', interpolation: { escapeValue: false }, returnNull: false, initImmediate: false,
  });
  i18n.addResourceBundle('en', 'translation', Object.fromEntries(frame.map((t) => [t, read('en', t)])), true, true);
  await i18n.changeLanguage('en');
  assert.equal(i18n.t(key), fr[key0], 'English file not there yet: the French text, not the key');
  i18n.addResourceBundle('en', 'translation', { [later]: en }, true, true);
  assert.equal(i18n.t(key), en[key0]);
});
