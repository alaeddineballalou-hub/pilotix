// The French texts by page (ledger P4-03b1, issues L2, 16 Dec 2026). Only the frame's French files sit in the app's first
// file; each page fetches its other files with its code (src/lib/i18n.ts › withTexts, lists in src/lib/textfiles.gen.ts
// written by scripts/textfiles.mjs). Pinned here: the lists are up to date with the code, every page loaded later goes
// through withTexts, and a text whose file is not there yet is never left as its key (the safety net fetches the file).
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { compute, GEN, render, TEXT_FILES } from '../scripts/textfiles.mjs';

const WEB = fileURLToPath(new URL('../', import.meta.url));
const SRC = join(WEB, 'src');
const require = createRequire(join(WEB, 'package.json'));

test('src/lib/textfiles.gen.ts is up to date (run node apps/web/scripts/textfiles.mjs)', () => {
  assert.equal(readFileSync(GEN, 'utf8').replace(/\r\n/g, '\n'), render(compute()));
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
