# Web downloads — sizes before and after (ledger P4-03, issues L2, L6)

Measured with `npx vite build` in `apps/web` (the live site's build: `VITE_DEMO` off), on this PC, Node 26, Vite 5.4.21.
Sizes as Vite prints them (minified / gzip). The reference of `docs/baseline.md` §3 (30 Nov 2026) is kept there.

## P4-03a — the circular chunk (15 Dec 2026, from `a162fffc9`)

**Cause.** `pages/pro/index.tsx` (« Pro ») took the products picker (`ProductPicker`, `takenBy`) from
`pages/agences/index.tsx`, and `pages/agences/index.tsx` took the Pro search (`ProSearch`, `ProFindCard`) from
`pages/pro/index.tsx`. The two pages imported each other, so the build had to put pieces of both in one shared file
(`card-*.js`) that imported back from the page file: « Circular chunk: card -> index -> card ».

**Change.** The picker moved, unchanged, to its own file `pages/agences/picker.tsx`; both pages import it from there.
Nothing on screen changes. `apps/web/test/page-import-cycles.test.mjs` (in CI) fails if two page folders import each other
again; it lists the one older loop the build does not complain about (Confirmation › History → orders › OrderCard →
Suivi › CourierPanel), so a new loop fails and the list is cut when that one is untied.

| | Before | After |
|---|---|---|
| « Circular chunk » warnings | 1 | **0** |
| JS files | 159 | 159 |
| All JS (minified / gzip) | 9 436.9 kB / 2 970.4 kB | 9 436.7 kB / 2 970.4 kB |
| `card-*.js` | 24.49 kB / 7.18 kB | gone (its pieces sit with the pages that use them) |
| `i18n-*.js` (French texts, every first open) | 1 032.57 kB / 345.98 kB | same |
| `i18n-en-*.js` (English, only for English readers) | 900.74 kB / 306.10 kB | same |
| `i18n-ar-*.js` (Arabic, only for Arabic readers) | 900.05 kB / 364.57 kB | same |
| largest page file `index-*.js` | 706.65 kB / 188.28 kB | same |

The sizes do not move: this part only ties up the loop. The weight is in the texts (next part).

**Rollback.** Revert the commit: the picker goes back into `agences/index.tsx` and the warning comes back; nothing else
depends on it.

## P4-03b1 — the French texts by page (16 Dec 2026, from `e079b4b61`)

**Change.** Only the French texts of the app's frame (what `main.tsx` reaches without waiting: the menu, login, the
order card, the bell…) stay in the first file. Each page fetches its other French files with its code:
`pages/registry.tsx › P('pages/<page>', …)` and `main.tsx › withTexts(…)` wait for both (`lib/i18n.ts › withTexts`).
Which files each part needs is read from the code by `apps/web/scripts/textfiles.mjs` (every quoted text that starts
with a text file's name and a dot, through the imports, `import('./x')` included, and the shared package's files whose
names are imported) and written to `src/lib/textfiles.gen.ts`. Reading too much only makes a download bigger.
`apps/web/test/textfiles.test.mjs` (CI « Web ») fails while that list is out of date or a page is loaded without its
texts. **Safety net**: a text whose file is not there yet (a key built in a way the reading cannot see) fetches that file
(`missingKeyHandler`), and the screens draw again when it arrives (`bindI18nStore: 'added'`). English and Arabic: unchanged
(one file each, for their readers only), next part.

| | Before | After |
|---|---|---|
| French files in the first file | 66 | 47 (16 fetched with their pages) |
| `i18n-*.js` (French texts, every first open) | 1 032.57 kB / 345.98 kB | **692.82 kB / 233.47 kB** (−33 %) |
| French files fetched with their pages | — | 16 files, 1.0–33.6 kB each (`checks` 33.6, `doctor` 33.1, `pilotads` 29.4, `comptes` 27.0, `livraison` 25.8, `paie` 22.5 …) |
| JS files | 159 | 178 |
| All JS (minified / gzip) | 9 436.7 kB / 2 970.4 kB | 9 440.2 kB / 2 982.3 kB (the 16 small files' own wrapping) |
| `i18n-en-*.js`, `i18n-ar-*.js` | 900.74 kB / 306.10 kB, 900.05 kB / 364.57 kB | same |

Checked on the in-browser demo (`vite build --mode artifact`, the administrator account): 32 pages opened one after
the other, no key on screen, each page's French files fetched with it.

Why only a third: 47 files are still reached by the frame. Most come from a few shared lists the frame imports
(`packages/shared › rights.ts`, `features.ts`, `menu.ts`: their labels name the texts of many pages) and from the frame's
own late parts (`lib/modals`: the order card and form). Moving those labels is a separate change.

**Rollback.** Revert the commit: every French text goes back into the first file; nothing else depends on it.

## P4-03b2 — English and Arabic by page (16 Dec 2026, from `ef9a3b240`)

**Change.** The same split as the French one, for the people who read Pilotix in English or Arabic. The frame's 47 files of
each language sit in `i18n-en-*.js` / `i18n-ar-*.js`, fetched with the language; each page's other files (19 per
language) are fetched with the page, in French (the fallback, as before) and in the reader's language
(`lib/i18n.ts › withTexts`). On a language change, the frame's file of the new language and every file already opened
are fetched before the page switches (`loadLanguage`). The safety net fetches a missing file in both languages. The
Arabic plural fallback is applied to every Arabic file, frame or page. `apps/web/scripts/textfiles.mjs` now also writes
`src/lib/i18n-en.ts` and `i18n-ar.ts` (the frame's lists) and the later lists (`textfiles.gen.ts › LATER_LANG`);
`apps/web/test/textfiles.test.mjs` fails while one is out of date. French readers download nothing more than before but
the two small lists of names (+3.8 kB in the first file).

| | Before | After |
|---|---|---|
| `i18n-en-*.js` (English, only for English readers) | 900.74 kB / 306.10 kB | **587.78 kB / 200.91 kB** (−35 %) |
| `i18n-ar-*.js` (Arabic, only for Arabic readers) | 900.05 kB / 364.57 kB | **588.74 kB / 239.26 kB** (−35 %) |
| English / Arabic files fetched with their pages | — | 19 files each, 1.0–33 kB (`checks`, `doctor`, `pilotads`, `comptes`, `livraison`, `paie` …) |
| `i18n-*.js` (French texts, every first open) | 692.82 kB / 233.47 kB | 696.64 kB / 234.23 kB (the later lists' names) |
| JS files | 178 | 216 |
| All JS (minified / gzip) | 9 440.2 kB / 2 982.3 kB | 9 441.0 kB / 3 003.7 kB (the small files' own wrapping) |

Sizes are Vite's printed figures, as in the rows above (it counts characters): on disk the new files weigh 592.9 kB
(English) and 859.5 kB (Arabic, two bytes per Arabic letter); the before / after comparison uses the same measure.

Why only a third: as for French, 47 files are reached by the frame (the shared lists `rights.ts`, `features.ts`,
`menu.ts` and the frame's late parts). Moving those labels is a separate change.

**Rollback.** Revert the commit: English and Arabic go back to one file each; French stays as P4-03b1 left it.

## What is left

The shared lists that keep 47 files in the frame (`packages/shared › rights.ts`, `features.ts`, `menu.ts`), apart.
