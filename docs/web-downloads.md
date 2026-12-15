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

## What is left — P4-03b (the texts by page)

Since `2a946a79e` English and Arabic are already fetched only by their readers (`lib/i18n.ts`). The French texts
(66 files of `src/locales/fr`, 1.03 MB) are still all in the first open, for every page. The plan: each page's French
texts in that page's own file, loaded with it (the file name is already the first part of every key: `orders.tabs.all`
→ `locales/fr/orders.json`), the texts every page needs (`common`, the menu, login) kept in the first file, and the
same split for English and Arabic. It must never show a key instead of a text: a check that every `t('<file>.…')` of a
page has its file loaded, plus a safety net that fetches a missing file and draws again. Measured again here when done.
