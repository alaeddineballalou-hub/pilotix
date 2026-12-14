// The translation library (i18next) behaves as the app expects (ledger P1-06a, issues H10, 14 Dec 2026: i18next moved
// from 23.16.8 to 26.7.2 for GHSA-6jcc-5g8w-32mx). The library is set up here exactly as `src/lib/i18n.ts` does it, with
// the app's own text files, and every text of the three languages must come back as written in its file. Also pinned:
// Arabic counts read the « _other » text (never the French one), values go in unescaped (React escapes them), a missing
// text shows its key (never null), a second bundle merges into the first, and a text file can never change JavaScript's
// own objects (the advisory: deepExtend walked into inherited built-ins such as « constructor »).
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const WEB = fileURLToPath(new URL('../', import.meta.url));
const require = createRequire(join(WEB, 'package.json'));
const i18next = require('i18next');
const LOCALES = join(WEB, 'src', 'locales');

// one language's files as one tree, the file's name first (« orders.tabs.all »): `bundle` of src/lib/i18n.ts
function bundle(lang) {
  const out = {};
  for (const f of readdirSync(join(LOCALES, lang))) if (f.endsWith('.json')) out[f.slice(0, -5)] = JSON.parse(readFileSync(join(LOCALES, lang, f), 'utf8'));
  return out;
}
// `pluralFallback` of src/lib/i18n.ts: the plain key takes the « _other » text
function pluralFallback(o) {
  for (const [k, v] of Object.entries(o)) {
    if (v && typeof v === 'object' && !Array.isArray(v)) pluralFallback(v);
    else if (typeof v === 'string' && k.endsWith('_other') && !(k.slice(0, -6) in o)) o[k.slice(0, -6)] = v;
  }
}
// the app's set-up: French first, English and Arabic added as the app adds them (deep, overwrite)
async function appI18n() {
  const i = i18next.createInstance();
  await i.init({ resources: { fr: { translation: bundle('fr') } }, lng: 'fr', fallbackLng: 'fr', interpolation: { escapeValue: false }, returnNull: false });
  i.addResourceBundle('en', 'translation', bundle('en'), true, true);
  const ar = bundle('ar');
  pluralFallback(ar);
  i.addResourceBundle('ar', 'translation', ar, true, true);
  return i;
}
// every plain text of a tree: [dotted key, text]; texts that fill values ({{…}}) or point to other texts ($t) are left out
function leaves(o, at = []) {
  const out = [];
  for (const [k, v] of Object.entries(o)) {
    if (k.includes('.') || k.includes(':')) continue;
    if (v && typeof v === 'object' && !Array.isArray(v)) out.push(...leaves(v, [...at, k]));
    else if (typeof v === 'string' && !v.includes('{{') && !v.includes('$t(')) out.push([[...at, k].join('.'), v]);
  }
  return out;
}

test('every text of fr, en and ar comes back as written in its file', async () => {
  const i = await appI18n();
  for (const lang of ['fr', 'en', 'ar']) {
    const t = i.getFixedT(lang);
    const all = leaves(bundle(lang));
    assert.ok(all.length > 1000, `${lang}: ${all.length} texts read`);
    const wrong = all.filter(([k, v]) => t(k) !== v);
    assert.deepEqual(wrong.slice(0, 5), [], `${lang}: ${wrong.length} texts differ`);
  }
});

test('Arabic counts read the « _other » text, never the French one', async () => {
  const i = await appI18n();
  i.addResourceBundle('fr', 'translation', { p1: { n_one: '{{count}} commande', n_other: '{{count}} commandes' } }, true, true);
  const ar = { p1: { n_one: 'طلب واحد', n_other: '{{count}} طلبات' } };
  pluralFallback(ar);
  i.addResourceBundle('ar', 'translation', ar, true, true);
  const t = i.getFixedT('ar');
  assert.equal(t('p1.n', { count: 1 }), 'طلب واحد');
  for (const n of [0, 2, 5, 11, 100]) assert.equal(t('p1.n', { count: n }), `${n} طلبات`);
  assert.equal(i.getFixedT('fr')('p1.n', { count: 3 }), '3 commandes');
});

test('values go in unescaped, a missing text shows its key, marks and count go in one object', async () => {
  const i = await appI18n();
  i.addResourceBundle('fr', 'translation', { p2: { s: '<b>{{name}}</b> a {{n}} pubs', c_one: '<b>{{p}}</b> : 1 pub', c_other: '<b>{{p}}</b> : {{count}} pubs' } }, true, true);
  const t = i.getFixedT('fr');
  assert.equal(t('p2.s', { name: '<i>x</i> & y', n: 2 }), '<b><i>x</i> & y</b> a 2 pubs');
  assert.equal(t('p2.absent'), 'p2.absent');
  const marks = { p: '\u00010\u0002' };
  assert.equal(t('p2.c', { ...marks, count: 4 }), '<b>\u00010\u0002</b> : 4 pubs');
  assert.equal(t('p2.c', { ...marks, count: 1 }), '<b>\u00010\u0002</b> : 1 pub');
});

test('a second bundle merges into the first; a later one wins', async () => {
  const i = await appI18n();
  i.addResourceBundle('en', 'translation', { p3: { a: 'A', deep: { b: 'B' } } }, true, true);
  i.addResourceBundle('en', 'translation', { p3: { deep: { c: 'C' }, a: 'A2' } }, true, true);
  const t = i.getFixedT('en');
  assert.deepEqual([t('p3.a'), t('p3.deep.b'), t('p3.deep.c')], ['A2', 'B', 'C']);
});

test('a text file never changes JavaScript\'s own objects (GHSA-6jcc-5g8w-32mx)', async () => {
  const i = await appI18n();
  const before = Object.getOwnPropertyNames(Object).sort().join();
  i.addResourceBundle('en', 'translation', JSON.parse('{"constructor":{"p4x":"y","keys":"z"},"toString":{"p4y":"w"}}'), true, true);
  try {
    assert.equal(Object.getOwnPropertyNames(Object).sort().join(), before);
    assert.equal(typeof Object.keys, 'function');
    assert.equal(Object.prototype.toString.p4y, undefined);
    assert.equal({}.p4x, undefined);
  } finally {
    delete Object.p4x;
    delete Object.prototype.toString.p4y;
  }
});
