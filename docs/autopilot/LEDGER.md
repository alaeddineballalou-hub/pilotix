# Autopilot ledger

Statuses: `todo` · `doing` · `held` (waits for a decision) · `blocked` (failed review / no safe path) · `done`.
Runs take the first runnable `todo` from the top. Procedure: [RUNNER.md](RUNNER.md).

## Owner priority (30 Nov 2026): clean duplication, then one place for each rule

**Owner, 30 Nov 2026 evening:** do every C row (C-03c … C-09) before going back to the other Phase 0 rows; never stop until all are done. Where copies **Differ**, merchants must see no change: keep the copy, write a decision, move on.

Runs after P0-01. Other agents also commit to `main` (e.g. 87b41d65 "shared active-order duplicate predicate"):
check `git log` and build on their work, never redo or undo it. Behavior for merchants MUST stay the same — this is
moving rules to one place, not changing them. Scan stays on everywhere.

| ID | Task | Needs | Decisions | Risk | Status | Commit / evidence |
|---|---|---|---|---|---|---|
| C-01 | Duplication + unused-code register → `docs/duplication.md`: every business rule defined in more than one place (order statuses, transitions, permissions, feature flags, fees, API shapes, wilaya maps…) with all file:line locations; unused files/exports found with Knip (dev-only tool) and checked for dynamic imports, workers, config, extensions, mobile before listing as unused. | P0-01 | — | normal | done | 67036b2f · `docs/duplication.md` · checks green (1456 pass, 1 skipped), reviewed by Sonnet (approved, fixes applied) |
| P0-02 | (moved up) Baseline — see Phase 0. | P0-01 | — | normal | done | a5b3a058 · see Phase 0 row |
| P0-08 | (moved up) CI order journey test — see Phase 0. Safety net before C-02…C-06. | P0-02 | — | high | done | d15b1816 · see Phase 0 row |
| C-02 | Remove confirmed-unused code from C-01, small batches, one area per change. Typecheck, tests, build and smoke test unchanged. | C-01, P0-08 | — | normal | done | 3a0ec67a (core) · 334310db (web) · `docs/duplication.md` §10.3: 32 unreferenced exports removed, test hooks `_cuts`/`_watch`/`_roads`/`setSmartScorer` kept on purpose · checks green (1461 pass, 1 skipped; artifact build OK) · reviewed by Sonnet (approved; nit fixed). Smoke test not run (no Docker/PostgreSQL on the PC). Unused dependencies → C-02b |
| C-02b | Remove the unused dependencies of `docs/duplication.md` §10.2 (`apps/web`: legacy `@capacitor/*`, `@tanstack/react-table`, `@tanstack/react-virtual`, `idb-keyval`, `bcryptjs`; `@types/bcryptjs`), lockfile in its own commit; check `vite build --mode artifact` and that `apps/web/capacitor.config.json` is used by no workflow. | C-02 | — | normal | done | 8a4eaf45 (package.json + legacy `apps/web/capacitor.config.json`, `cap:sync`) · 7308f83e (lockfile) · 8b5f59e9 (docs) · `docs/duplication.md` §10.2 · checks green (1465 pass, 1 skipped; build + artifact build OK, bcryptjs still bundled from core) · reviewed by Sonnet (approved, clean `npm ci` + `npm ls`). Stale line left in `mobile/PROGRESS.md` (no push to `mobile/`) |
| C-03 | Order statuses + transitions: one canonical definition (status list, allowed from→to, who may do it) in `packages/core` or `packages/shared`; every server and web caller uses it; duplicates deleted. Same behavior as today. Split 30 Nov 2026 into C-03a…C-03d (too big for one run). | C-01, P0-08 | — | high | doing | see C-03a…C-03f |
| C-03a | Status groups: every JS/TS copy with the SAME values as a shared group reads the shared constant; new shared groups only where copies agree; **Differs** copies unchanged. | C-01, P0-08 | — | high | done | aa7b0be0 · `docs/duplication.md` §1 · `core/src/test/statusgroups.test.ts` · checks green (1469 pass, 1 skipped; build OK) · reviewed by Sonnet (approved; nits: `as readonly string[]` casts, shared groups not `readonly`) |
| C-03b | Transitions: one from→to table with who may do it (today: `FOLLOW_BY_ROLE`, `canSetFollow`/`canSetConf`, inline rules in `setFollow`); `undo.ts` `DEPOT_STEPS` and `admin.ts` `STATUS_GROUPS` differ (§2): keep each as a named variant or open a decision. Same behavior. | C-03a | — | high | done | 8bfe86e4 · `FOLLOW_MOVES` + `FOLLOW_DEPOT_STEPS` in `@pilotix/shared`, read by `setFollow` / `followBlock` / `livreurFix` / `undo.ts`; `admin.ts` `STATUS_GROUPS` kept as a display variant (`docs/duplication.md` §2) · `core/src/test/transitions.test.ts` (passed before and after the move) · checks green (1477 pass, 1 skipped; build OK) · reviewed by Sonnet (approved; sabotage caught; nits: `FOLLOW_DEPOT_STEPS` follows `FOLLOW_BY_ROLE.depot`, DB-bound checks in `setFollow` pinned by table values only) |
| C-03c | Direct status writes outside `setConf`/`setFollow` (§2 table): check each for skipped stock/money/history effects; report findings, fix only as their own changes with a regression test. | C-03a | — | high | done | 2eadc489 · `docs/duplication.md` §2: a verdict per write, no code changed · 6 of 11 writes do what `setConf`/`setFollow` would, or differ on purpose (SAV exchange); gaps: « sans stock » release sends no « confirmed » message (D8), swap sends B's customer no message (D9), undo of « Retournée » leaves the « sans stock » orders it released at the depot (D10), « Annuler le swap » leaves B in A's warehouse (C-03c-fix2); reactivation link leaves no `follow_status` history line; undo of « Livrée » leaves a queued Meta event (for P0-03) · reviewed by Sonnet (round 1 rejected: wrong SAV-ticket claim, missed warehouse gap — both fixed) |
| C-03c-fix | Fixes found by C-03c, each its own change with a regression test, as the owner answers D8 (message when stock comes back), D9 (message on a swap), D10 (undo of a return that released « sans stock » orders). | C-03c | D8, D9, D10 | high | held | |
| C-03c-fix2 | « Annuler le swap » (`suivi.ts › unswapParcel`) puts back B's `warehouse_id` from the swap's `prev.warehouse` (saved by `swapwrite.ts`, read by nothing today); regression test: swap A→B across two warehouses, unswap, ship B → stock leaves B's own warehouse. | C-03c | — | high | done | 18757fd4 · `suivi.ts › unswapParcel` restores B’s `warehouse_id` from `prev.warehouse` (a swap saved without the key keeps today’s value) · regression in `core/src/test/zr-swap.test.ts` (fails before the fix) · checks green (1504 pass, 1 skipped; build OK) · reviewed by Sonnet (approved; nits: `whBack` can be null not false, no test for a swap saved without `warehouse`) |
| C-03d | SQL `IN (…)` literals and inline lists inside functions (§1.4–1.7 "Agree" rows) read the shared groups; **Differs** rows listed for the owner if a choice changes what merchants see. Split 30 Nov 2026: SQL lists here, inline JS/TS lists → C-03d2. | C-03a | — | high | done | 700a47fb · `SQL_*` groups + `sqlStatuses` in `@pilotix/shared`; 138 `conf_status`/`follow_status IN (…)` lists in 48 `packages/core` files read them (same SQL, spaces after commas aside; every line checked) · `docs/duplication.md` §1 · `core/src/test/statusgroups.test.ts` pins the SQL, `activeDuplicateSql`, `RESERVED` · checks green (1517 pass, 1 skipped; build OK) · reviewed by Sonnet (approved; sabotage caught; nit on wording fixed) |
| C-03d2 | Inline JS/TS status lists inside functions (§1.4–1.7 "Agree" rows: `undo.ts STAMPED`, inline `['to_prepare','prepared']` copies, web `layout/Shell.tsx`, `counts.ts`, `pages/orders/shared.ts`…) read the shared groups; **Differs** rows listed for the owner (one decision) if a choice changes what merchants see. | C-03d | — | high | done | f379e74f · 61 inline lists in 31 files (core, server, web) read the shared groups; `carts.ts` keeps its copy (leaf module) · `docs/duplication.md` §1 · `statusgroups.test.ts` now refuses any new inline copy of a group (sabotage caught) · **Differs** lists unchanged → D11 · checks green (1538 pass, 1 skipped; build OK; `conffilters.test.ts` fails only on this Windows PC: CRLF checkout, passes with LF as in CI) · reviewed by Sonnet (approved; nit: guard checks same-order copies only) |
| C-03e | Confirmation moves: one from→to table with who may do it for `setConf` (today `canSetConf`, `CONF_NEEDS_DATE` / `CONF_NEEDS_REASON` checks, inline rules in `setConf`), like `FOLLOW_MOVES` in C-03b; callers read it. Same behavior. | C-03b | — | high | doing | 49c41393 on `preview/ap-C-03e` (not on `main` yet) · `CONF_MOVES` + `SQL_CONF_OPEN_FOLLOW` in `@pilotix/shared`, `confBlock` in `core/modules/orders.ts`; `setConf` and `notify.ts` read them · `transitions.test.ts` checks `confBlock` against the old inline rule for every delivery × confirmation status · reviewed by Sonnet (approved; sabotage caught; nits: no end-to-end test of `firstCallFrom`, SQL text not pinned) · **left:** rebase, rerun checks, push to `main`. Not pushed on 1 Dec 2026 00:10 (Algiers): two tests fail on `origin/main` too since the month changed (T-01) |
| T-01 | Month-start test failures, found 1 Dec 2026 00:10 (Algiers), also on unchanged `origin/main` and with `TZ=UTC`: `demo-partners.test.ts` « the agency has orders this month » and `pay-takebacks.test.ts` « not paid yet, then no longer delivered » (expects a pay line, gets none). The tests' dates, not the app: fix the tests so they pass on any day of the month, without weakening what they check. They block every push to `main` until fixed. | — | — | high | todo | |
| C-03f | « Active order » / duplicate check: every copy of `docs/duplication.md` §3 that **Agrees** calls `activeDuplicate` / `activeDuplicateSql` (`core/modules/orderduplicates.ts`); each **Differs** copy (`archive.ts`, `orders.ts possible_dup`, landing windows) stays as it is and gets one decision if unifying would change what merchants see. | C-03a | — | high | todo | |
| C-04 | Permissions: one canonical role × action definition; every server check reads it; the web reads the same definition to show/hide. Write `docs/access-matrix.md` from it. | C-01, P0-08 | — | high | todo | |
| C-05 | Feature registry: stable feature IDs + per-tenant on/off in one place, enforced on the server, read by web, mobile, jobs. All features stay on as they are today. | C-04 | — | high | todo | |
| C-06 | Shared API contracts: request/response Zod schemas in `packages/shared`, used by server and web; fix any mismatch found as its own change. | C-01, P0-08 | — | high | todo | |
| C-07 | Stock reserved: every copy of the reservation reads the `RESERVED` query of `core/modules/stockquery.ts` (`docs/duplication.md` §4); the `orders.ts` copy that **Differs** stays and gets a decision (counts change). Regression test on reserved/available numbers before and after. | C-03f | — | high | todo | |
| C-08 | Commissions and plan fees: one formula, `shared/management-plans.ts`; `core/modules/pay.ts` `planFee` / `upsellFee` and the web copy of the limits read it where results are identical; where rounding **Differs**, nothing changes and a decision shows the owner the amounts each way (money: never changed silently). | C-07 | — | high | todo | |
| C-09 | Couriers: one list of courier kinds and abilities (`shared/index.ts` `COURIER_KINDS` + `core/couriers/kinds.ts` `KINDS`, `docs/duplication.md` §9); hand-typed lists in the web (stop-desk kinds in `livraison/forms.tsx`…) read it; `LABEL_COURIER_KINDS` vs `KINDS.label_` difference → decision if it changes behavior. | C-06 | — | high | todo | |

## Phase 0 — Safety net and discovery

| ID | Task | Needs | Decisions | Risk | Status | Commit / evidence |
|---|---|---|---|---|---|---|
| P0-01 | Read-only discovery → `docs/system-map.md` (apps, packages, mobile, DB, migrations, jobs, routes, roles, feature flags, couriers, CI, environments; where each business rule lives + duplicates). Reuse `docs/AUDIT_2026-10.md`, `docs/LEGACY_INVENTORY.md`. | — | — | normal | done | c3f6149e · `docs/system-map.md` · checks green (1450 pass, 1 skipped), reviewed by Sonnet (approved round 2) |
| P0-02 | Baseline at a pinned commit → `docs/baseline.md`: install, typecheck, test, build, CI scripts results; slowest critical pages/APIs on local staging. | P0-01 | — | normal | done | a5b3a058 · `docs/baseline.md` at 010e30b9 · checks green (1456 pass, 1 skipped), reviewed by Sonnet (approved, nits applied). Page/API timings Unmeasured (no Docker/PostgreSQL on the PC): measured after P0-05 |
| P0-03 | Ranked issue register → `docs/issues.md` (critical/high/medium/low, file, impact, fix). | P0-01 | — | normal | todo | |
| P0-04 | Fill AGENTS.md §5 owners and §10 missing commands from the map. | P0-01 | — | normal | todo | |
| P0-05 | Local staging script: compose + migrate + `seed:demo` + smoke test, one command → `scripts/staging-local.sh`, documented. | P0-02 | — | normal | todo | |
| P0-06 | Restore rehearsal: restore a backup into an isolated local DB, counts + relationships + smoke test; measure vs RTO 2 h / RPO 15 min → `docs/recovery.md` + rollback runbook. | P0-05 | D2 (closed) | high | todo | D2 closed 30 Nov 2026: `pilotix-2026-11-30.sql.gz` (plain `pg_dump` SQL, PostgreSQL 16.15, real data: local only) + `HOW-BACKUPS-ARE-MADE.txt` in `C:\Users\alaed\pilotix-backups\`. This PC has no Docker and no PostgreSQL: P0-05 must provide the local database first. Off-site copy missing: D7. |
| P0-07 | Essential alerts (error spike, failed jobs, stalled courier sync, DB down): thresholds, window, owner, destination, runbook; tested on staging → `docs/alerts.md`. Destination: WhatsApp via Pilotix's existing sending if any; owner's number only from server config/env, never in the repo (D3 answer C). Production config only with owner yes. | P0-05 | D3 (closed) | normal | todo | |
| P0-08 | CI: lint (if present) + first order journey test (create + confirm, persisted state) required in `build.yml`. | P0-02 | — | high | done | d15b1816 · `packages/core/src/test/orderjourney.test.ts`, `npm run test:journey`, named step in `build.yml` core job · checks green (1457 pass, 1 skipped) · sabotage of setConf fails it · reviewed by Sonnet (approved; it broke the journey 4 ways, each caught). No lint exists in the repo (no script, no ESLint/Prettier config): nothing to run; adding one is for P0-03/P0-10. Not covered yet: create-already-confirmed and offline batch sync (follow-up in the Phase 3 critical suite) |
| P0-09 | Capture critical screens and behavior on local staging → `docs/baseline-screens/`. | P0-05 | — | normal | todo | |
| P0-10 | Forecast: turn the findings into concrete Phase 1–4 rows in this ledger; propose indicator definitions + thresholds as decision. | P0-03, P0-08 | — | normal | todo | |

## Phase 1 — Tenant isolation and feature access

| ID | Task | Needs | Decisions | Risk | Status | Commit / evidence |
|---|---|---|---|---|---|---|
| P1-* | Expanded by P0-10 from ROADMAP Phase 1. Privacy rows are `deferred` (D4 answer B, 28 Nov 2026); security and access-control rows go ahead. | P0-10 | — | high | todo | |

## Phase 2 — Orders, stock and money

| ID | Task | Needs | Decisions | Risk | Status | Commit / evidence |
|---|---|---|---|---|---|---|
| P2-* | Expanded by P0-10 from ROADMAP Phase 2. Each historical-data correction = its own decision. | P1 done | per correction | high | todo | |

## Phase 3 — Make the safeguards permanent

| ID | Task | Needs | Decisions | Risk | Status | Commit / evidence |
|---|---|---|---|---|---|---|
| P3-* | Expanded by P0-10 from ROADMAP Phase 3. Branch protection: keep direct push to `main` after checks + review (D5 answer A, 28 Nov 2026). | P2 done | — | high | todo | |

## Phase 4 — Performance

| ID | Task | Needs | Decisions | Risk | Status | Commit / evidence |
|---|---|---|---|---|---|---|
| P4-* | Expanded by P0-10 from ROADMAP Phase 4. | P3 done | — | normal | todo | |

## Phase 5 — Growth

Only rows with a measured need, added by earlier tasks. Each new technology = a decision.
