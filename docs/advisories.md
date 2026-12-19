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

- **The weak code:** when a list is checked, Zod writes one error for every wrong item, with no cap and without stopping
  at the list's length limit (`.max(500)` does not help): a huge list of wrong items fills the memory. Fixed in zod
  4.6.6; Pilotix has 3.25.76 (server, `packages/core`, and `apps/web` for types only).
- **Can a request reach it? Yes, but held to a fixed size (P1-06b1, 14 Dec 2026).** Every JSON a request sends is
  counted before any check (`main.ts` preValidation hook and `rpc.ts › dispatch` / `platform/procs.ts`, both
  `inputTooBig`: lists of 20,000 items at most, 400,000 values at most, 64 levels at most). The worst a request can do
  within these limits (19 lists of 20,000 wrong items, measured on this PC): **about 380,000 errors, 140 MB for a
  quarter of a second** on 3.25.76 (zod 4.0's own code, `zod/v4` inside 3.25.76, also unfixed: 330 MB, 0.6 s). Without
  the count, one 5 MB request reached 2.5 million errors and 750 MB. Most routes with lists need a signed-in account;
  the public ones are small (landing pages 64 KB, hooks 1 MB). So a real risk only if many such requests come at once:
  the upgrade stays needed.
- **Why it is split:** zod 4 is a major version imported by about 120 files. What changes for Pilotix, found by searching
  the code: the default refusal texts a merchant reads in « Champ invalide : … (…) » (all of them change), records keyed
  by a list (`z.record(z.enum(…), …)`, 7 places: zod 4 wants every key), records with only their values (about 15
  places), `errorMap` (signup's terms box), `ZodTypeAny` types (`rpc.ts`, `platform/procs.ts`, `mcp-tools.ts`),
  stricter e-mail / uuid / url / datetime rules (about 30 places), `.default()` now skips the field's own check.
- **The safety net first:** `packages/core/src/test/zodbehavior.test.ts` (in CI with the core tests) pins today's
  behavior through `dispatch`: 26 refusal texts word for word (the first wrong field named, a wrong value never replaced by its default) (one given with `errorMap`, as signup does), records keyed by a list
  stay partial, value-only records, defaults, unknown keys dropped, the e-mails and ids accepted today. Run against
  `zod/v4` it fails (texts and list-keyed records), so the upgrade must keep them: a global error map with the old
  texts, `z.partialRecord`, the old e-mail / uuid rules.
- **Fixed (P1-06b2, 19 Dec 2026): zod 4.6.7** (server, `packages/core`, `apps/web`). `zodbehavior.test.ts` passes with
  only the lines the owner allowed (D33, D36: the key type written in two records); the old refusal texts come from one
  error map (`packages/core/src/zodtexts.ts`, `zodkit.ts`), pinned too by `test/zodtexts3.test.ts`.
- **Five differences zod 4 cannot keep, accepted by the owner (D38 A, 19 Dec 2026):** (a) a refused list value lists
  its choices in another order when some look like numbers (only in a refusal text); (b) a few refusals inside a
  choice name the outer field (« calendar (Invalid input) »), reachable by the API only; (c) text length is counted in
  characters, not in computer units: one emoji is 1 character (a single-emoji name is refused where « at least 2 » is
  asked); (d) whole numbers from 9,007,199,254,740,992 up, and infinity, are refused; (e) a web address with spaces
  before or after is saved without them.
- **Rollback:** revert the P1-06b2 commit (`package.json` of server, core and web, `package-lock.json` back to zod
  3.25.76, `zodtexts.ts` / `zodkit.ts` removed); the size count of P1-06b1 stays either way.
