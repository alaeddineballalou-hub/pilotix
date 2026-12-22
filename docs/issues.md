# Pilotix issue register (P0-03)

Ranked list of the problems found in Phase 0. Written 2 Dec 2026 from `main` at `4634f2f`, using
`docs/system-map.md` §5 and §11, `docs/duplication.md` (every **Differs** row), `docs/baseline.md` §4–5, the CI history
of `main`, and a check of each item against the code (file:line below are from that commit).

**Severity.** Critical: data is lost or leaks, or the site is down, now. High: money, stock or order data can be wrong,
or a safety net the plan requires is missing. Medium: a wrong number or a gap that does not touch money or stock
directly. Low: hygiene, speed, docs.

**Rule for fixing.** Each line is fixed as its own change, with a test that fails before the fix. A fix that changes
what merchants see, or historical data, goes to the owner first (AGENTS.md §7–8). Where a C row of the ledger already
owns the item, that row does it.

## Critical

None confirmed on 2 Dec 2026. Not checked: the live server itself (its `.env`, its logs, its real data); every
check here is on the code and CI.

## High

| # | Problem | Where | Impact | Proposed fix | Owner |
|---|---|---|---|---|---|
| H1 | Backups miss the 15-minute data-loss limit; a restore was never rehearsed | `deploy/backup.sh` (nightly `pg_dump` 03:15, off-site copy since 1 Dec 2026) | A crash can lose up to a day of orders (RPO set at 15 min); the 2 h restore time (RTO) is unmeasured | WAL copied off the server every 5 min (D16 A) + restore rehearsal | S-07a, P0-06 |
| H2 | No alert when things break (error spike, failed jobs, stalled courier sync, database down) | — (Doctor shows them, nobody is told) | A stalled ZR sync or a down database is seen only when an agent complains | Thresholds + WhatsApp to the owner (D3 C) | P0-07 |
| H3 | 85 public routes protected only by a key or token in the URL, never reviewed one by one | `apps/server/src/api.ts` (73), `mcp.ts` (9), `platform.ts` (3) `@Public` | A weak or leaked key opens shop data without a login | Review each route: what it reads, its key's strength, rate limit; fix each gap as its own change | Phase 1 |
| H4 | Stock reservation counted 4 different ways | `core/modules/orders.ts:2286`, `confirmcheck.ts:82`, `dellal.ts:565`, `nostock.ts:28` vs canonical `stockquery.ts` `RESERVED` (duplication §4) | « Disponible » can differ between screens; Dellal can promise stock that is not free | Each copy reads `RESERVED`; where counts change, a decision first | C-07 |
| H5 | Shipping and returns move stock without the lots | `core/modules/orders.ts:2025-2039` (`setFollow` writes `stock` / `stock_movements` itself; `catalog.ts:322` `takeFromBatches` never runs) | Shops that use lots (expiry dates) see lot quantities that never go down when parcels leave | `setFollow` uses `moveStock` + `takeFromBatches`; test on a product with 2 lots | Phase 2 |
| H6 | Delivery status written outside `setFollow` | `core/modules/suivi.ts:811`, `:821`, `swapwrite.ts:46`, `undo.ts:276`, `nostock.ts:77` | Each one may skip a side effect of `setFollow` (stock, courier cost, events): to check one by one | For each writer: list what `setFollow` does that it does not; route it through `setFollow` or test that the skip is meant (the Suivi locked rules in CLAUDE.md apply to `suivi.ts` / `swapwrite.ts`) | Phase 2 | **Done 22 Dec 2026 (P2-02):** all 9 on purpose, listed with why in `docs/order-transitions.md`; a new one fails CI.
| H7 | Pay and plan fees rounded differently in two places | `core/modules/pay.ts` `planFee`, `upsellFee` (:184) vs `shared/management-plans.ts` (duplication §5) | An agent's pay can differ by a few DA from the plan simulation | Show the owner the amounts both ways; never changed silently | C-08 |
| H9 | Dellal (the AI seller) quotes the delivery price without the product grid and the weight surcharge | `core/modules/dellal.ts:594-595`, `:1079`, `:2138`, `pilotexam.ts:45-46` call `clientFee` directly instead of `customerFee` (`orders.ts:693`) | A customer can be told one delivery price and charged another on the order | Call `customerFee`; test a heavy product and a product with its own grid | Phase 2 |
| H10 | Production packages with known advisories | `zod` 3.25.76 (high: memory exhaustion on oversized constrained collections, GHSA-mrhx-c7xc-m3w5), `i18next` 23.16.8 (moderate, GHSA-6jcc-5g8w-32mx) | A crafted request could use a lot of server memory | Check whether Pilotix's schemas are exposed to it; upgrade (both upgrades are major versions: one change each, full checks) | Phase 1 |

## Medium

| # | Problem | Where | Impact | Proposed fix | Owner |
|---|---|---|---|---|---|
| M1 | Tests that depend on the hour | `core/src/test/suivi-tabstats.test.ts` (fixed in 4634f2f: CI was red on `main` from 00:06 to 01:30 on 2 Dec 2026); still `per: 'today'` with fixed times: `confstats.test.ts:23`, `upsell.test.ts:83`, `wrongqty.test.ts:105` | CI can turn red at night with no code change, and a red CI blocks the 00:00 deploy | Run them with a fixed clock (`ctx.now`) or a wider period; one CI run at 00:30 Algiers to prove it | Phase 0 / P0-08 follow-up |
| M2 | Courier tariff read without the new-wilaya fallback | `core/modules/delivery.ts:149` (tariff editor), `boutiquecopy.ts:186` (shop copy) | The 10 new wilayas can show an empty price there | Use `withNewWilayas` / `feeRowOf` (`core/newwilayas.ts`) | Phase 2 | **Done 21 Dec 2026 (P2-05):** the editor shows the price orders use; `boutiquecopy.ts` was not a gap.
| M3 | Courier kinds kept in two lists that differ | `shared/index.ts` `LABEL_COURIER_KINDS` vs `core/couriers/kinds.ts` `KINDS.label_` and `desks` (duplication §9) | A label or stop-desk option can show for a company that does not have it, or be missing | One list; decision if behavior changes | C-09 |
| M4 | No staging server | — (`docs/system-map.md` §9) | Every change is first seen on the live site | Local staging, one command | P0-05 |
| M5 | Phone app ringing not proven | Deploy page « App Android » box (25 Nov 2026: the pages could not talk to app 33, the Firebase key in GitHub was not the JSON file) | Agents may not hear new orders on the phone | Check on a real phone; fix or close | À vérifier |
| M6 | Chrome extension tests not in CI | `apps/extension/test/*.test.mjs` | An extension change can break ZR / Facebook pages unseen | Add them to the `core` or `web` job | Phase 3 |
| M7 | Order total on the confirmation page does not cap the manual discount | `apps/web/src/pages/confirmation/Detail.tsx:770` vs `core/modules/orders.ts:880` | Display only: the screen can show a total lower than the one saved | Read the same formula as the server | Phase 2 | **Done 21 Dec 2026 (P2-06):** `orderDiscount`, one rule.
| M8 | Node version gap | PC Node 26; CI, server and web images Node 22; `engines` `>=20` | A local pass may not mean a CI or server pass | Pin Node 22 (`.nvmrc` / `engines`) — done 15 Dec 2026 (P3-04: `.nvmrc`, `engines` `22.x`, `nodeversion.test.ts`); this PC still runs Node 26 until D35 | Phase 3 |

## Low

| # | Problem | Where | Impact | Proposed fix | Owner |
|---|---|---|---|---|---|
| L1 | No lint | — | Style and some bugs only caught by review | ESLint with a small rule set, warnings first — **done (P3-05, 15 Dec 2026)**: `npm run lint`, warnings only, CI job « Core rules » | Phase 3 |
| L2 | Large web bundles | `format-*.js` 948 kB, `i18n-en` 821 kB, `i18n-ar` 812 kB (`docs/baseline.md` §3) | Slow first load on mobile data | Split by page and language | Phase 4 |
| L3 | Slow core tests | ~25 min in CI, 440 s locally (`docs/baseline.md` §5) | Slow feedback, longer wait before a deploy | Find the slowest; share setups | Phase 4 |
| L4 | CI-only secrets in the workflow | `.github/workflows/build.yml:68`, `:70` | Safe only if the live server uses other values; the server's guard (`apps/server/src/config.ts:35`) does not refuse these two | Add them to the guard's refused list | Phase 1 · fixed in P1-07a (14 Dec 2026): `config.ts › CI_ONLY_SECRETS` refuses both in production, the night exam checks it on the built server |
| L5 | Stale example in the rules | `AGENTS.md:16`, `CLAUDE.md:33` say `130_…`; the next shop step is `147_…` | An agent may pick a wrong step number | Write « the next number after the last file » | Phase 0 |
| L6 | Circular chunk warning | Vite build: `card → index → card` | None seen; noise in the build | Look at it with L2 | Phase 4 |

## Not issues (checked)

- (was H8, 2 Dec 2026) `depot` missing from `bonusrules.ts`, `managementplans.ts`, `planledger.ts`: those are the
  agencies' management plans, paid by `agencyPayroll` for confirmation and suivi only; a shop's dépôt agents are paid by
  Paie (`pay.ts`), which includes `depot`. D24.

- `follow_status` changes in `delivery.ts`, `dispatch.ts`, `livreur.ts`, `agencies.ts` found by the scan only set other
  columns (`sub_status`, `livreur_id`, …) with `follow_status` in their `WHERE`.
- `apps/server/src/api.ts` no longer has ad-hoc `session.isAdmin` checks (C-04c3 moved them to `ROUTE_ROLES`); `mcp.ts:212`
  only reports it.
