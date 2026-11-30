# Pilotix baseline (P0-02)

Pinned commit: **`010e30b9f47d6d733d8249298cd25dad83651e75`** (`origin/main`, 30 Nov 2026, "System map: note D6 done").
Measured on the owner's Windows 11 PC (the autopilot worktree), Node **v26.13.1**, npm **11.20.0**.
CI uses Node **22** on `ubuntu-latest` (`.github/workflows/build.yml`), so local and CI runtimes differ (see §5).

Any later task that claims "faster", "fixed" or "no regression" compares against this file.

---

## 1. Checks at the pinned commit

| Step | Command | Result | Time (wall) | Notes |
|---|---|---|---|---|
| Install | `npm ci` | ✅ pass | 9 s (warm npm cache; cold install unmeasured) | 364 packages. Warnings: `cron-parser@4.9.0` deprecated; `esbuild@0.21.5` and `msgpackr-extract@3.0.6` install scripts not yet in `allowScripts`. Full audit: 4 vulnerabilities (2 moderate, 2 high), see §4. |
| Typecheck | `npm run typecheck` | ✅ pass, 0 errors | 66 s | Builds `shared` + `core`, then `tsc --noEmit` for server and web. |
| Tests | `npm test` | ✅ pass | 462 s (test runner: 440 s) | **1457 tests, 1456 pass, 0 fail, 1 skipped**, 7 suites, 218 test files in `packages/core/src/test/`. In-process PostgreSQL (`@electric-sql/pglite`). |
| Build | `npm run build` | ✅ pass | 76 s | shared → core → server → web (extension zips, `tsc --noEmit`, `vite build`). Warnings in §3. |
| Extension tests | `node test/parse.test.mjs && node test/price.test.mjs` in `apps/extension` | ✅ pass | < 1 s | Not part of `npm test` and not run in CI (see §5). |
| Lint | — | ⚪ none | — | No lint script and no ESLint config in the repo. |
| Smoke test (`scripts/smoke-test.sh`) | needs a running server + PostgreSQL + Redis | ⚪ Unverified locally | — | This PC has no Docker and no PostgreSQL service; runs green in CI (§2). Local staging is P0-05. |

The one skipped test is intentional: « attack simulator » runs only with `RUN_ATTACK=1`.

## 2. CI at the pinned time

`Pilotix CI` (`build.yml`) on `main`: the last 19 completed runs (28–30 Nov 2026, from `3f02330f` to `05f5ee2f`) all
concluded **success** (query:
`https://api.github.com/repos/alaeddineballalou-hub/pilotix/actions/workflows/build.yml/runs?branch=main&per_page=20`). The run for the pinned commit `010e30b9` was still in progress when measured.
No known failing CI job to track at this commit.

CI jobs: `caddy` (Caddyfile validate) · `core` (`npm test`) · `server` (PostgreSQL 16 + Redis 7, migrate, `seed:demo`,
`smoke-test.sh` and 10 end-to-end scripts) · `audit` (production packages) · `web` (typecheck + build) · `preview` ·
`pages`. Other workflows: `courier-probe`, `deploy`, `deps`, `lockfile`, `mobile`, `payment-bonus-regression`,
`preview`, `watch` (details in `docs/system-map.md` §8).

## 3. Build warnings (web)

- **Circular chunk** `card → index → card` (Vite `onlyExplicitManualChunks` manual chunk). 1 occurrence.
- `packages/shared/src/index.ts` is both dynamically imported (by `apps/web/src/lib/backend.ts`) and statically imported
  by ~110 web files, so the dynamic import does not split it out.
- 144 JS chunks. Largest (minified / gzip):

| Chunk | Size | gzip |
|---|---|---|
| `format-*.js` | 948 kB | 318 kB |
| `i18n-en-*.js` | 821 kB | 280 kB |
| `i18n-ar-*.js` | 812 kB | 332 kB |
| `index-*.js` (largest) | 706 kB | 188 kB |
| `xlsx-*.js` | 499 kB | 163 kB |
| `index-*.js` (2nd) | 458 kB | 120 kB |
| `algiers-darija-book-v6-*.js` | 385 kB | 158 kB |
| `index-*.js` (3rd) | 343 kB | 90 kB |

These sizes are the reference for Phase 4; nothing is changed here (measure before optimizing, AGENTS.md §3.9).

## 4. Package audit

`npm audit --omit=dev` (production packages): **2 vulnerabilities**

| Package | Severity | Advisory | Fix |
|---|---|---|---|
| `zod` < 4.6.6 | high | GHSA-mrhx-c7xc-m3w5 (memory exhaustion on oversized constrained collections) | `zod@4.6.7` — npm marks it breaking; to assess in P0-03 |
| `i18next` < 26.3.4 | moderate | GHSA-6jcc-5g8w-32mx (deepExtend prototype built-ins, DoS) | `i18next@27.x`, breaking |

Full `npm audit` (dev included): 4 (2 moderate, 2 high). Listed for the issue register (P0-03), not fixed here.

## 5. Gaps noted (for P0-03 / P0-08)

1. **No lint** step anywhere (ROADMAP Phase 0 item 7 asks for one).
2. **No order journey test required in CI** yet beyond the smoke test — that is P0-08.
3. **`apps/extension` tests** exist but are not run by `npm test` or CI.
4. **Node version gap**: CI and the server and web images use Node 22 (`apps/server/Dockerfile`, `deploy/web.Dockerfile`:
   `node:22-alpine`); this PC runs Node 26; `engines` says `>=20`. The local numbers above may differ from CI.
5. **Slow test suite**: 440 s. Slowest tests (local): « borders and rows to ignore » 128 s; « demo data includes every
   demo account… » 39 s; « returns: under 55 % delivered is urgent… » 36 s; « attack test… » 28 s; « the demo store
   gets its agency and its marketer… » 24 s; five agency / leak tests 20–21 s each.

## 6. Slowest critical pages / APIs

**Unmeasured.** Timing pages and APIs needs the app running on local staging (PostgreSQL + Redis + `seed:demo`), and
this PC has neither Docker nor PostgreSQL. It is measured once P0-05 (`scripts/staging-local.sh`) exists; until then
the ROADMAP performance indicators stay *Unmeasured*. The slow tests in §5 are the only timing evidence today and are
not a substitute for page/API timings.

## 7. How to reproduce

```
git checkout 010e30b9f47d6d733d8249298cd25dad83651e75
npm ci
npm run typecheck
npm test
npm run build
npm audit --omit=dev
(cd apps/extension && node test/parse.test.mjs && node test/price.test.mjs)
```
