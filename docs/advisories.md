# Package advisories (ledger P1-06, issues H10)

Each production package with a known advisory: can a request reach the weak code, and what was done. One change per
package (P1-06a, P1-06b), full checks each time.

## i18next — GHSA-6jcc-5g8w-32mx (moderate) · P1-06a, 14 Dec 2026

- **The weak code:** `deepExtend`, used when a bundle of texts is merged into another (`addResourceBundle(…, deep)`), walked
  into properties every object inherits (`constructor`, `toString`…) and could change JavaScript's own objects: a page
  that then misbehaves (denial of service).
- **Can a request reach it? No.** i18next runs only in the browser (`apps/web`); no server, core, extension or phone code
  imports it. The only deep merge is `src/lib/i18n.ts › loadLanguage`, and what it merges is the app's own text files
  (`src/locales/<lang>/*.json`), built into the app; nothing a customer, a shop or a request sends is ever merged.
- **Done anyway:** i18next 23.16.8 → **26.7.2** (published 5 Nov 2026; the newest 26.x, so `react-i18next` 15.7.4 stays:
  it accepts i18next ≥ 23.4.0). The breaking changes of 24, 25 and 26 do not touch Pilotix: no `initImmediate`, no old
  `interpolation.format`, no `simplifyPluralSuffix`, no `compatibilityJSON`, no v3 plural keys (the `_0`…`_3` keys of the
  login pictures are read by their full name, never with a count). One type-only change: `pages/ads/spyShared.tsx ›
  Rich` gives its values as one object type (same values at run time).
- **Proof:** `apps/web/test/i18n-library.test.mjs` (in CI) sets the library up as the app does, with the app's own files:
  every text of fr, en and ar comes back as written, Arabic counts read the « _other » text, values go in unescaped, a
  missing text shows its key, bundles merge. The same test passes on 23.16.8 except the advisory check, which fails
  there and passes on 26.7.2.
- **Rollback:** `apps/web/package.json` and `package-lock.json` back to 23.16.8, the type-only line back.

## zod — GHSA-mrhx-c7xc-m3w5 (high) · P1-06b

To do (next run): 3.25.76 is used by the server, `packages/core` (107 modules) and the web app; the fix is in zod 4.6.6
or newer (a major version).
