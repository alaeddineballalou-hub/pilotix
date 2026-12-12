# Pilotix — duplication and unused-code register

Ledger task **C-01**, written at `origin/main` 05f5ee2f on 30 Nov 2026. Read-only: no code was changed. It feeds
C-02 (remove unused code), C-03 (statuses and transitions), C-04 (permissions), C-05 (feature registry) and C-06 (API
contracts). Builds on [system-map.md](system-map.md) §5 and §11.

**How to read it.** For each rule: the canonical place (the one to keep), then every other place that defines the same
rule again. **Agrees** = same values or logic as the canonical place today. **Differs** = the copy gives a different
answer. A difference may be on purpose: the owner's rule for C-03…C-06 is *same behavior for merchants*, so a
**Differs** row is never "fixed" silently while unifying. Either the copy keeps its own named variant in the owning
module, or the change is a decision for the owner.

Line numbers were checked with `grep -n` at 05f5ee2f; fix this file when the code moves. Paths: `shared/` =
`packages/shared/src/`, `core/` = `packages/core/src/`, `server/` = `apps/server/src/`, `web/` = `apps/web/src/`.

---

## 1. Order statuses (for C-03)

Canonical: `shared/index.ts` — `CONF_STATUSES` :53, `CONF_TODO` :66, `CONF_DONE_BAD` :67, `FOLLOW_STATUSES` :73,
`FOLLOW_ON_ROAD` :84, `FOLLOW_FINAL` :88, `FOLLOW_LOCKED` :107, tones `CONF_TONE` :59 / `FOLLOW_TONE` :79. There are no
SQL `CHECK` constraints on `conf_status` / `follow_status` in the migrations.

**C-03a (30 Nov 2026).** New shared groups `CONF_CONFIRMED` (confirmed, no_stock), `FOLLOW_TO_PREPARE` (to_prepare,
prepared), `FOLLOW_DELIVERED` (delivered, exchanged), `FOLLOW_BACK` (returning, returned). These JS/TS copies now read
the shared constants (same values): `confirmation.ts` `CANCELLED_LIKE`, `PREP`, `ROUTE`, `OK`, `BACK` (= `FOLLOW_BACK` +
`lost`, as before); `rights.ts` `BAD_CONF`; `marketers.ts` `CONF_CLOSED`, `FOLLOW_CLOSED`, `CONF_DONE`; `catalog.ts`
`LEFT`; `delivery.ts` `TO_SHIP`; web `admin/Statuts.tsx` default tones, `confirmation/shared.ts` `choiceAllowed`,
`confirmation/StatusDialog.tsx` toast tone, `sav/PhoneSav.tsx` `DELIVERED` / `ON_ROAD`, `boutiques/all.tsx` counts.
`core/src/test/statusgroups.test.ts` pins every group. Still to do: the **Differs** rows (left as they are), the SQL
`IN (…)` literals and the inline lists inside functions (C-03d). Line numbers below are from 05f5ee2f.

**C-03d (30 Nov 2026), SQL lists.** `@pilotix/shared` now also gives each group as SQL text (`SQL_CONF_CONFIRMED`,
`SQL_CONF_DONE_BAD`, `SQL_FOLLOW_TO_PREPARE`, `SQL_FOLLOW_DELIVERED`, `SQL_FOLLOW_BACK`, `SQL_FOLLOW_ON_ROAD`,
`SQL_FOLLOW_FINAL`, made by `sqlStatuses`). Every `conf_status` / `follow_status IN (…)` / `NOT IN (…)` in
`packages/core/src` (modules, `seed.ts`, `seeds/`; not `migrations/`, not tests) whose list is **exactly** one group
reads it: 138 lists in 48 files, among them `activeDuplicateSql` (§3) and `stockquery.ts RESERVED` (§4). Each changed
line was checked to give the same SQL once expanded (only spaces after commas differ); `statusgroups.test.ts` pins the SQL text, the duplicate
predicate and the reservation query. `apps/server` has no such list. Left as they are: lists with other values or in
another order (they are a different group or a **Differs** row), `e.to_value IN ('returning','returned')`
(`stats.ts`, a history column) and every list in a single-quoted string other than `confirmation.ts NOT_SENT_SQL`.
Still to do (C-03d2): the inline JS/TS lists inside functions (§1.4–1.7) and the **Differs** list for the owner.

**C-03d2 (30 Nov 2026), inline JS/TS lists.** Every array literal in `packages/core/src`, `apps/server/src` and
`apps/web/src` (not tests, not `migrations/`) that is **exactly** a shared group now reads it: 61 lists in 31 files
(`[...GROUP]` where a list is built or passed, `(GROUP as readonly string[]).includes(…)` where it is only tested; four
lists written in another order but only used for `includes` / `= ANY($n)` count as the same: `Reclamation.tsx` muted rows,
`seeds/landing.ts` fake, `sav.ts` exchange closed, `platform/reputation.ts` `REFUSED`). Among them `leadkind.ts`
`CONFIRMED_LIKE`, `undo.ts` `STAMPED` / `PAID`, `pay.ts` `PAID`, `orders.ts` `PAID_FOLLOW` and the `setConf` checks, `suivi.ts`
`IN_DELIVERY`, `agencystats.ts` / `board.ts` / `landingquery.ts` constants, web `layout/Shell.tsx`, `orders/counts.ts`,
`orders/shared.ts`, `orders/index.tsx`, `confirmation/shared.ts` `confirmees`. Kept on purpose: `carts.ts` `CONFIRMED` (a
leaf module with no imports, its header says why). `statusgroups.test.ts` now fails on any new hand-typed copy of a
group (same values, same order). Lists with other values (the **Differs** rows of §1.1–1.7 and every other local list)
are unchanged; whether to unify them is decision D11. Line numbers below are still those of 05f5ee2f.

### 1.1 `CONF_DONE_BAD` (cancelled, duplicate, wrong_number, fake)
| Place | Note | |
|---|---|---|
| `core/modules/orders.ts:1685` | inline list in `setConf` | Agrees |
| `core/modules/confirmation.ts:217` | `CANCELLED_LIKE` | Agrees |
| `core/modules/rights.ts:249` | `BAD_CONF` Set | Agrees |
| `core/modules/marketers.ts:44` | `CONF_CLOSED` | Agrees |
| `core/modules/sheets.ts:260`, `core/modules/pilot.ts:222`, `core/modules/clientscore.ts:218` | SQL `IN` / `NOT IN` | Agree |
| `web/pages/confirmation/shared.ts:49`, `web/pages/suivi/Reclamation.tsx:264` | inline lists | Agree |
| `server/watchers.ts:311-312` | « doubles » metric excludes only cancelled, duplicate, fake | **Differs** (no `wrong_number`) |
| `core/modules/board.ts:44` | `INVALID` | **Differs** (no `cancelled`) |

### 1.2 `CONF_TODO` (to_check, new, no_answer, busy, callback, postponed)
| Place | Note | |
|---|---|---|
| `core/modules/landing.ts:1181`, `core/modules/pilotlearn.ts:657` | SQL `IN` | Agree |
| `core/modules/orders.ts:83` | Postgres array literal = CONF_TODO + confirmed + no_stock | Variant |
| `core/settings.ts:334` | default `excluded` written as the complement of CONF_TODO | Agrees |
| `core/modules/notify.ts:86` | `WAITING_CALL` | **Differs** (no `to_check`) |

### 1.2b `CONF_NEEDS_REASON` (cancelled, fake, wrong_number) and other closed lists
- Same 3 values inline: `web/pages/confirmation/StatusDialog.tsx:82`, `core/modules/ads.ts:355`,
  `core/modules/confirmation.ts:1843` (SQL) (Agree).
- `core/modules/confirmation.ts:774` `EC_CLOSED` (confirmed, no_stock + the 3) and `apps/extension/card.js:23` `BAD`
  (follow + conf endings mixed) are further local lists.
- "Waiting for a call" (no_answer, busy, callback, postponed): `web/pages/orders/OrderTable.tsx:222`; compare
  `CONF_NEEDS_DATE` (callback, postponed) and `notify.ts:86` above.

### 1.3 Confirmation tabs
`core/modules/confirmation.ts:23-29` (`CONF_SUBS`) and `web/pages/confirmation/shared.ts:33-39` (`SUB_STATUSES`) define
the same tabs. **Differs:** the web `attente` tab has no `busy` / `callback`.

### 1.4 Status groups with no shared constant
| Group | Copies |
|---|---|
| Confirmed = `confirmed, no_stock` | ~20 SQL `IN` lists, e.g. `core/modules/orderduplicates.ts:5`, `stockquery.ts:8`, `orders.ts:2020-2024`, `doctor.ts:89/147/178`, `landing.ts:2992/3290`, `quality.ts:13`, `promo.ts:503`, `adsext.ts:70`; constants `marketers.ts:46` `CONF_DONE`, `undo.ts:27` `STAMPED` |
| To prepare = `to_prepare, prepared` | `core/modules/delivery.ts:40` exports `TO_SHIP`, yet ~25 inline copies: `stockquery.ts:8`, `orders.ts:84/1651/2018/2192`, `customers.ts:364`, `sharedblacklist.ts:49`, `confirmation.ts:38`, `suivi.ts:325/330`, `stats.ts:320-322`; web `layout/Shell.tsx:67`, `counts.ts:24`, `pages/orders/shared.ts:59` |
| Delivered = `delivered, exchanged` | `agencystats.ts:22`, `board.ts:45`, `confirmation.ts:1069`, `landingquery.ts:313`, `pay.ts:33`, `orders.ts:1746`, `undo.ts:238`, `platform/reputation.ts:35`, `web/pages/sav/PhoneSav.tsx:43`, plus 60+ SQL `IN` lists |
| Back = `returning, returned` | `agencystats.ts:23`, `board.ts:46`, `inbox.ts:364`, `platform/reputation.ts:33`; `confirmation.ts:1070` adds `lost` (**Differs**); plus SQL `IN` lists |

### 1.5 `FOLLOW_ON_ROAD` (shipped, out_for_delivery, failed, alert, in_exchange)
- Agree (same 5 values): `core/modules/orders.ts:2019/2102`, `sav.ts:160/539`, `users.ts:580`, `inbox.ts:434`,
  `confirmation.ts:1068` (`ROUTE`), `suivi.ts:46` (`IN_DELIVERY`), `web/pages/sav/PhoneSav.tsx:44`,
  `web/pages/boutiques/all.tsx:262`, `web/pages/suivi/Reclamation.tsx:122`.
- **Differs:** `core/modules/delivery.ts:1154` `ON_ROAD` (adds `returning`, no `alert`); `suivi.ts:1239` `ROAD` (no
  `alert`); `archive.ts:293`, `users.ts:313` (add `returning`); `web/layout/Shell.tsx:81` (3 values). (`ads.ts` ›
  `moneyOf`'s « en route » reads the constant since 12 Dec 2026: a parcel on its way back is a return there.)
- `core/modules/courierpay.ts:232` spreads the constant and appends values it already has (harmless).

### 1.6 `FOLLOW_FINAL` (delivered, returned, exchanged, lost, cancelled)
- Agree: `core/modules/orderduplicates.ts:6` (the canonical duplicate predicate itself writes the literal),
  `admin.ts:642`, `archive.ts:484`, `marketers.ts:45` (`FOLLOW_CLOSED`), `sav.ts:717`.
- **Differs:** `suivi.ts:511` (no `cancelled`), `oldphones.ts:23` `OVER_FOLLOW` and `ads.ts:324` `RUN_DONE` (add
  `returning`).

### 1.7 `FOLLOW_LOCKED`
- Agrees: `core/modules/catalog.ts:136` `LEFT`.
- **Differs:** `core/modules/orders.ts:1748` `LEFT_DEPOT` (no `returned`); `web/pages/orders/OrderCard.tsx:37`
  `SHIPPED` (no `failed`, no `alert`).

### 1.8 Tones and picker lists in the web
- `web/pages/admin/Statuts.tsx:45-47` `defTone` hand-copies `CONF_TONE`, `FOLLOW_TONE`, `SAV_TONE` (Agrees today).
- `web/pages/orders/OrderCard.tsx:133`, `OrderTable.tsx:221`, `PhoneList.tsx:230` re-add `no_answer → 'mid'`, already
  in `CONF_TONE`.
- `web/pages/confirmation/shared.ts:45` `ROW_CHOICES` and `:50` `BULK_CHOICES` (both unused, see §8) are further
  hand-written status lists.

## 2. Status transitions and who may set them (for C-03)

Canonical: `shared/index.ts` `FOLLOW_BY_ROLE` :91, `canSetFollow` :96, `canSetConf` :101; writers
`core/modules/orders.ts` `setConf` (~:1497) and `setFollow` (~:1841). There is no from→to transition graph.

**C-03b (30 Nov 2026).** The from→to rules of a delivery step now live next to `FOLLOW_BY_ROLE` in `shared/index.ts`:
`FOLLOW_MOVES` (`unconfirmedTo`, `depotReceivesFrom`, `livreurScanFrom`, `leftDepotNotTo`, `cashedDeliveredTo`,
`livreurFixTo`, `reopenFinalFreely`) and `FOLLOW_DEPOT_STEPS`. `setFollow`, `followBlock` and `livreurFix` read
`FOLLOW_MOVES` (same values, same checks); `undo.ts` `DEPOT_STEPS` reads `FOLLOW_DEPOT_STEPS` (named variant: what the
depot may set + `cancelled`, same values). `admin.ts` `STATUS_GROUPS` is left as it is: it groups statuses for the page
Management › Statuts (which group a custom status belongs to), it does not decide who may set a status — a named
display variant, not a permission. `core/src/test/transitions.test.ts` pins `canSetFollow` / `canSetConf` per role, the
table and `followBlock` / `livreurFix` answers (written and passing before the move). Not moved: the conditions that need
the database or the session (parcel in a livreur's hands, own-company check, cash, the order's history). Line numbers
below are from 05f5ee2f.

**C-03e (30 Nov 2026).** The from→to rules of a confirmation change live next to them: `CONF_MOVES` (`openFollow` =
to_prepare, prepared, cancelled: the confirmation changes freely while the parcel has not gone past them; `shippedTo` =
confirmed: the only change once it has; `firstCallFrom` = new, to_check: an « Occupé » there is « Tentative 01 », a
« Rappel » counts one try; `needsDate` = `CONF_NEEDS_DATE`; `needsReason` = `CONF_NEEDS_REASON`) and
`SQL_CONF_OPEN_FOLLOW`. `setConf` reads them (the « déjà expédiée » check is `confBlock` in `core/modules/orders.ts`; the
« sans stock » and « ↶ Annuler » SQL read `SQL_CONF_OPEN_FOLLOW`); `notify.ts` (« avec <société> » in the customer's
order summary) reads `openFollow` (same values). Same answers: `transitions.test.ts` checks `confBlock` against the old
inline rule for every delivery × confirmation status; `statusgroups.test.ts` refuses a new inline copy of `openFollow`.
Who may change a confirmation stays `canSetConf`. Not moved: the checks that need the database (agent's own order, hold,
duplicate, product/stock, stop-desk only). Not touched: other `['new','to_check']` copies in stats and queues
(`confirmation.ts`, `stats.ts`, `assign.ts`… mean « never called » in counts, not a move rule).

**Extra transition rules written inline**
- `core/modules/orders.ts:1893` only the livreur may set `out_for_delivery`; `:1904` limits which statuses may go to
  `returned`.
- `core/modules/undo.ts:24` `DEPOT_STEPS` adds `cancelled` compared with `FOLLOW_BY_ROLE.depot` (**Differs**).
- `core/modules/admin.ts:50-52` `STATUS_GROUPS`: depot has no `shipped`, livraison has no `returning` (**Differs**).
- `canSetConf` is called only at `core/modules/orders.ts:2826`; web uses `canSetFollow` at
  `web/pages/orders/index.tsx:238` and `OrderCard.tsx:222`.

**Direct status writes outside `setConf` / `setFollow`** — checked in C-03c (30 Nov 2026, at d6debf93; line numbers
from that commit). Each write was compared with what `setConf` / `setFollow` do for the same move: history line,
stock (`releasePicked`, `releaseNoStock`, shipped / returned movements), money (pay take-back, courier cost, cash),
customer counters and trust, depot alerts, courier « ghost » cancel, customer messages (`onConfChange` /
`onFollowChange`, stale ones dropped by `notify.ts › stillFits`), Meta / TikTok events (`onLandingConf` /
`onLandingFollow`), agency bell. **No code changed by C-03c**; gaps that change what merchants or customers see wait
for a decision.

| Place | Move | Verdict |
|---|---|---|
| `core/modules/assign.ts:621` | rotation: a to-call status → another to-call status (`CONF_TODO` only) | **Same.** History line written (:633); no stock, money or message effect for to-call statuses. Note: a rotation to `callback` / `postponed` keeps the order's `next_call_at` as it is (no date asked): a settings choice, not a status bypass. |
| `core/modules/landing.ts:1187` | abandoned draft (to-call, no delivery status) → `duplicate` | **Same.** History written; nothing at the depot, no stock reserved, no message for `duplicate` in `setConf` either (a queued « no answer » message is dropped at send time by `stillFits`). |
| `core/modules/noanswer.ts:83` | to-call → `cancelled` after N calls (the sweep) | **Same.** History written with the call count; queued « no answer » messages skipped; agency bell sent. Never confirmed before (no `releaseNoStock`), no parcel (no ghost). |
| `core/modules/nostock.ts:70` | `no_stock` → `confirmed` + `to_prepare` (stock came back) | **Gap — message (D8).** History written for both steps. `setConf` would queue the customer's « confirmed » message (`onConfChange`: to `confirmed`, from not `confirmed`); here none is queued, and none was queued when it became `no_stock` either: a « sans stock » customer never gets that message. Meta: none needed (`CONFIRMED` already counts `no_stock`). |
| `core/modules/orders.ts:1259` | to-call → `to_check` (new number is blacklisted) | **Same.** History written; to-call → to-call; the edit itself bumps `version` / `updated_at` in the same transaction. |
| `core/modules/orders.ts:1440` | `cancelled` → `new` (customer's reactivation link) | **Minor gap — history.** Only possible for an order cancelled before it left (`shipped_at` null). It also clears `follow_status` (a `cancelled` delivery status, if any) without a `follow_status` history line. No stock or money effect (nothing left the depot; the courier parcel was cancelled at the cancel). Left as is (history-only). |
| `core/modules/orders.ts:1720` | `follow_status` put back inside `setConf`'s undo | **Same.** Part of `setConf` itself (undo path); its stock (`releasePicked`), alerts and notifications are handled there. |
| `core/modules/sav.ts:478` | new SAV exchange → `confirmed` + `to_prepare` | **Intended difference.** Exchanges skip the call queue (comment there). No stock check (`setConf` would make it `no_stock`): the depot sees it even without stock. No « confirmed » message (exchange). Meta skipped for exchanges in `onLandingConf` too. Two history lines written. |
| `core/modules/suivi.ts:525`, `:533` | « Annuler le swap »: A back to its old step, B back to `to_prepare` (`shipped_at` cleared) | **Gap — stock (C-03c-fix2).** Both history lines; no stock movement to put back (the parcel was A's); B's company, courier cost, livreur, suivi agent and `prepared_at` put back from the swap's `prev`. But **not B's `warehouse_id`**: the swap set it to A's (`swapwrite.ts:40`) and saved the old one in `prev.warehouse`, which nothing reads. After « Annuler le swap », B waits « À préparer » in A's warehouse and, when it leaves, `setFollow` takes its stock from that warehouse — the wrong depot when A and B were in different ones. A plain bug (puts back what the swap itself saved): to be fixed as its own change with a regression test (C-03c-fix2). |
| `core/modules/swapwrite.ts:40`, `:45` | swap: B → `out_for_delivery` with A's parcel, A → `cancelled` « Annulé · swappé » | **Gap — message (D9).** Stock: on purpose no movement (A's goods already left; B's never did; a later return of B puts B's items back). History, picked items (`releasePicked`) and the depot's view handled. `setFollow` would queue B's customer the « out for delivery » / « stop-desk » message (`onFollowChange`); the swap queues none. |
| `core/modules/undo.ts:242` | « ↶ Annuler » of a delivery step | **Gaps — stock (D10) and a small one.** Puts back fields, stock movements, pay take-back, customer counters, trust, depot alert, queued messages. Not put back: (1) undoing a « Retournée » does not undo the « sans stock » orders that its returned pieces sent to « À préparer » (`releaseNoStock` in `setFollow`): the pieces leave stock again but those orders stay at the depot — **D10**; (2) undoing a « Livrée »: a Meta / TikTok « Delivered » / « Purchase » event already queued is not skipped (only `notifications` are; usually already sent within minutes, cannot be taken back) — listed for P0-03 (issue register), no decision now. (An SAV exchange's step is never undone: `undo.ts:95` refuses it, so its ticket cannot be left settled.) |

**C-03c-fix (1 Dec 2026, owner answers D8, D9, D10 = A).** Three gaps above closed, each its own commit with a regression
test: (D8) `nostock.ts › releaseNoStock` queues the « confirmed » message (`onConfChange`, as `setConf`) for each order it
sends to the depot — `nostock.test.ts`; (D9) `swapwrite.ts › writeSwap` queues B's customer the « En livraison » /
« stop-desk » message (`onFollowChange`, as `setFollow`), dropped at send time if « Annuler le swap » comes first —
`zr-swap.test.ts`; (D10) `undo.ts › undoFollow` of a change that brought pieces back puts the « sans stock » orders
`releaseNoStock` sent to the depot in that same transaction back to « sans stock » when still « À préparer » and untouched,
else refuses the undo with their refs — `undo.test.ts`. Still open: the reactivation link's missing `follow_status` line
(history only) and the queued Meta event after undoing a « Livrée » (P0-03).

Not in the table: `setConf` / `setFollow` themselves, `undo.ts › undoConf` (goes through `setConf`), seeds and tests.
`apps/server` has no direct status write.

## 3. "Active order" / duplicate predicate (for C-03)

Canonical: `core/modules/orderduplicates.ts:6-7` (`activeDuplicateSql`, `activeDuplicate`, `precedingDuplicate`;
commits 87b41d65 and e9a3d765 by another agent — build on them). C-03f: the one copy that **Agrees** now calls it;
every other place asks a different question and stays as it is (D12). `core/test/activeorder.test.ts` pins the depot
and product checks for every confirmation × delivery status pair (same results before and after the move).

| Place | Note | |
|---|---|---|
| `core/modules/admin.ts:642` | block deactivating a depot while an active order goes through it | Agrees → calls `activeDuplicateSql('o')` (C-03f) |
| `core/modules/archive.ts:494-495` | "active order" before deleting a product: excludes only `conf_status 'cancelled'` (so a « fake », « duplicate » or not-yet-confirmed order not sent counts); its delivery part reads `SQL_FOLLOW_FINAL` (C-03f, same list). The product is never deleted either way while it is in an order (`usesOf`): only the refusal message changes | **Differs** (D12) |
| `core/modules/orders.ts:86-87` | `possible_dup` (« Doublon possible » flag in Confirmation and Commandes): calls `activeDuplicateSql` OR an open order of the same phone in the last 15 days, any product | **Differs**, wider on purpose (D12) |
| `core/modules/landing.ts:1169-1170`, `:1231`, `:1333-1335` | abandoned-checkout and same-customer links: same phone + CONF_TODO + 24 h / 48 h window | Variant (other question) |
| `core/modules/agencies.ts:374`, `:508` | an agency's open work: any delivery status not in `FOLLOW_FINAL`, no confirmation filter | Variant (other question) |
| `server/watchers.ts:309-312` | « doubles » metric: same phone + subtotal within 60 s | Variant (see 1.1, D11) |

## 4. Stock (for C-03 / Phase 2)

**Reservation.** Canonical: the `RESERVED` CTE in `core/modules/stockquery.ts:6-10`, reused correctly at
`automations.ts:105`, `catalog.ts:224/1132/1288`, `landing.ts:298`, `metacatalog.ts:76`. Copies:

| Place | Difference |
|---|---|
| `core/modules/orders.ts:2190-2192` (`orders.formData`, now ~:2286) | `follow_status IN (…)` leaves out NULL, so « sans stock » orders are not counted; all depots summed (**Differs**: the order form shows more stock than Produits) → D20 |
| `core/modules/confirmcheck.ts:76-78` | same orders as `RESERVED` but **without the order being checked** (it must not hold stock against itself), active depots only — a named variant, kept (C-07) |
| ~~`core/modules/dellal.ts:558-561`~~ | **Done (C-07):** reads `RESERVED` summed over the depots; same numbers (it lists real products only, so the service rule changes nothing), pinned by `core/test/reserved.test.ts`. Its stock part (all depots) is unchanged |
| `core/modules/nostock.ts:25-26` | counts only `conf_status = 'confirmed'`: the « sans stock » orders it is serving must not hold stock against each other — a named variant, kept (C-07) |
| `core/modules/catalog.ts:794` | picking list: only `confirmed` + to_prepare/prepared (Variant) |

**Movements.** Canonical: `moveStock` (`core/modules/catalog.ts:290-307`) and `brokenMove` (`:343-357`). Bypasses:
- `core/modules/orders.ts:1940-1950`: ship / return in `setFollow` writes `stock` and `stock_movements` itself and
  skips `takeFromBatches`, so lots are not consumed (**Differs**).
- `core/modules/undo.ts:259`, `:265`: `UPDATE stock` then `DELETE FROM stock_movements` (a reversal, no helper).
- Also writers per system-map §5: `core/modules/stock.ts`, `core/modules/pos.ts`.

## 5. Money (high-risk; for Phase 2)

**Commission / plan fee math.** Canonical: `shared/management-plans.ts` (`simulateManagementPlan`),
`core/modules/managementplans.ts`, `core/modules/planledger.ts`.
- **C-08 (2 Dec 2026):** the main commission per order is one function, `shared/management-plans.ts` `planFee` (moved from `pay.ts`), read by Paie and by `simulateManagementPlan` (same amounts: `core/test/planfee.test.ts`). The upsell ways that still differ are D21; dépôt agents and management plans are D22.
- `core/modules/pay.ts:173` `planFee` and `:184` `upsellFee` re-implement it. **Differs:** pay.ts rounds per order
  before multiplying (shared rounds after); for percent upsell pay.ts uses `round(price*rate/100) * extra units`, shared
  v2 uses `productPrice*rate/100 × upsells`; no legacy `incrementalValue` path; no trigger/task validation.
- `shared/compensation.ts:86` `calculateCompensation`: a third model, used only by `core/test/compensation.test.ts`.
- ~~`web/pages/admin/AgencyPaymentPlans.tsx` `getPlanError` repeats the server zod limits of
  `core/modules/managementplans.ts`~~ **done (C-06c)**: the limits (amount 10 000 000 DA, percent 100, name 100, 100
  brackets, bonus goal 1 000 000) live once in `shared/management-plans.ts › PLAN_LIMITS`; read by the zod schemas of
  `managementplans.ts` and `bonusrules.ts`, `validatePriceBrackets`, and the web editors (`AgencyPaymentPlans.tsx`,
  `ManagementPlans.tsx`, `agences/index.tsx` bonus request). Same limits, same messages; pinned by
  `core/test/planlimits.test.ts`. The plan rules in `getPlanError` vs `managementplans.ts › validPlan` stay two copies
  (the web checks a subset with its own words; the server decides).
- ~~The agency / marketer link's price limits: `core/modules/agencies.ts` `Money`, `PricesIn`, `Products` vs
  `web/pages/agency/parts.tsx` `MONEY_MAX` and the `Math.min(100, …)` percent clamps~~ **done (C-06d)**: they live once
  in `shared/agency.ts › AGENCY_PRICE_LIMITS` (amount 10 000 000 DA, percent 100, volume-bonus threshold 1 000 000,
  2000 products); pinned by `core/test/agencylimits.test.ts`. ~~**Differs (D15):** the web price editor clamped the
  volume-bonus threshold at 10 000 000~~ **fixed (D15 answer A)**: it stops at `volumeAboveMax` (1 000 000), like the server.

**Payable agent roles.** Canonical `shared/pay.ts:36` `payTasksOf` includes `depot`. **Differs** (no `depot`):
`core/modules/bonusrules.ts:14`, `core/modules/managementplans.ts:110`, `core/modules/planledger.ts:226`.

**Order total.** `core/modules/orders.ts:829` (`allDiscount = min(subtotal, discount + promo)`), total at `:1227` /
`:1260`. Copies: `core/modules/dellal.ts:1074` (`sub - discount + fee`); `web/pages/confirmation/Detail.tsx:762`
(`max(0, sub − promo) + fee − disc`: the manual discount is not capped at the subtotal — **Differs**, display only).

**Customer delivery fee.** Canonical: `customerFee` (`core/modules/orders.ts:644`) and `highestGridFee` (`:626`), over
the `clientFees` setting (`core/settings.ts:422` `clientFee`). `delivery_fees` is the courier tariff table, with helpers
in `core/newwilayas.ts` (`feeWilayaSql` :18, `withNewWilayas` :25, `feeRowOf` :53). (system-map §5 lists
`delivery_fees` as the customer-fee owner; this is the corrected picture.)
- Weight surcharge written twice: `core/modules/orders.ts:669-670` and `:678-679` (Agree).
- `clientFee` called directly, skipping per-product grid and weight surcharge (**Differs**):
  `core/modules/dellal.ts:588-589`, `:1073`, `:2132`, `core/modules/pilotexam.ts:45-46` (`dellal.ts:859`, `:1093` use
  `customerFee`).
- Raw `delivery_fees` reads without the new-wilaya fallback: `core/modules/delivery.ts:146` (tariff editor),
  `core/modules/boutiquecopy.ts:186` (shop copy); count-only: `confirmation.ts:1779`, `confirmcheck.ts:107`,
  `orders.ts:2246`. With the fallback (fine): `admin.ts:281`, `confirmation.ts:1785`, `coverage.ts:83`,
  `delivery.ts:299/430`, `orders.ts:1792/2153/2497`, `suivi.ts:344`, `ads.ts:247`.

**Courier weight fee.** Canonical `core/modules/courierfees.ts:53` `weightFee`, `:61` `declaredKg`. Inline
`max(1, round(weight))` in `couriers/demo.ts:77`, `ecotrack.ts:190`, `mdm.ts:133`, `noest.ts:161`, `yalidine.ts:221`,
`zr.ts:366` (Agree). ZR rule hardcoded at `courierfees.ts:33`, `:37`.

**COD cash.** `sum(o.total)` in `core/modules/cash.ts:226`, `stats.ts:322-334`, `partners.ts:234` (Agree; no
conflicting formula found).

## 6. Roles and permissions (for C-04)

Canonical: `shared/index.ts` `ROLES` :30, `ROLE_INCLUDES` :34, `expandRoles` :41, `cmOnly` :127; `shared/rights.ts:20`
`RIGHTS_ROLES`; `core/rpc.ts:179` `hasRole`, `:184` `makeSession`; `core/modules/rights.ts` (`can`, `needRight`,
`rightsGate`).

**Hand-written role lists**
- `web/pages/admin/Users.tsx:53` `ROLE_ORDER`: copy of `ROLES` **without `sav`** (**Differs**).
- `web/pages/sav/staff.ts:4` `STAFF` and `core/modules/stats.ts:76` (SQL): admin, vendeur, agent_manager, confirmation,
  suivi, depot.
- `core/modules/caisses.ts:10` and `core/modules/pay.ts:28` `STAFF`: confirmation, suivi, depot, agent_manager. **C-04b:**
  both, and `core/modules/users.ts` `staffRoles` (« money still in his caisse »), read `PAID_STAFF` (`shared/index.ts`).
  Same four roles kept as they are: `faults.ts` `faults.summary` / `faults.forOrders` `proc([…])` gates (who reads the
  returns' faults: another rule), shared `menu.ts` « macaisse » and `rights.ts` « pay.ask » lines (`index.ts` re-exports
  them, so they cannot import a value from it without an import cycle).
- `core/modules/agencyscope.ts:137` `WIDE_WORK`.
- `web/pages/confirmation/shared.ts:49` `choiceAllowed`: the cancel endings need `act:orders.cancel` (web side of a
  server right; also a CONF_DONE_BAD copy).

**`hasRole` re-implemented**: `core/mcp-tools.ts:614`, `:628`. **C-04b:** both, and core `rpc.ts › hasRole`, read
`hasAnyRole` (`shared/index.ts`; the MCP link's person has plain-string roles).

**C-04a (1 Dec 2026): "Owner sees everything" and "Manager" now read `isShopOwner` / `isShopManager`**
(`shared/index.ts`, next to `ROLES`): `isAdmin || roles.includes('vendeur')` and `isAdmin || agent_manager || vendeur`
(`hasRole(s, 'agent_manager', 'vendeur')` lets the admin in too). Same answer for every set of roles
(`core/src/test/rolechecks.test.ts` checks all 1024, and refuses a new inline copy). Callers that read them: core
`agencyscope.ts`, `agencywork.ts`, `caisses.ts`, `confblock.ts`, `confirmation.ts` (`isManager` + 3 « director »),
`deliveryStats.ts`, `doctor.ts`, `faults.ts`, `filters.ts`, `oldphones.ts`, `orders.ts` (`mayOverrideHold`,
`shopMoney`, 2 more), `pos.ts`, `rights.ts` (`confStats`), `stats.ts`, `stock.ts`, `suivi.ts`, `undo.ts`; web
`lib/session.tsx` (`seesAll`, `confViewOf`), `layout/nav.ts` (`isPlainAgent`), `pages/pos`, `pages/rdv`. « Not in an
agency » and « or an agency lead » stay with each caller.

Not the same rule, kept as they are (**Differs**): `rights.ts` `suivi.assign` / `suivi.giveTo` (`roles.some(agent_manager |
vendeur)` without the admin), `adslaunch.ts:832` (reads a roles list, not a session), `catalog.ts` cost (`depot` too),
`agencyscope.ts` `WIDE_WORK` check, web `Users.tsx` `has('vendeur')`, `OrderPath.tsx` (`marketer` too), `nav.ts:174`,
`Shell.tsx:477`, `users.ts:507` / `caisses.ts:39` (a profile's own roles, no `isAdmin`).

**C-04b (1 Dec 2026):** the web manager checks written with `has(…)` — `has('agent_manager', 'vendeur')` in
`pages/confirmation/hold.tsx:56`, `confirmation/shared.ts:24`, `orders/OrderTable.tsx:76`, `home/index.tsx:83`,
`home/cards.tsx:53`, `dashboard/index.tsx:41`, `isAdmin || has('vendeur', 'agent_manager')` in `suivi/index.tsx:573/607`
and `has('vendeur', 'agent_manager')` in `suivi/index.tsx:697/978` — read `managesAgents(session)` (`lib/session.tsx`,
`!!s && isShopManager(s)`). Checked in the agency « view-as » session (`AgentView`): `isAdmin` is false and its roles are
only confirmation / suivi / sav / marketer, so both answers are « no » there too (`rolechecks.test.ts` checks a model of
`AgentView`'s roles for every set of roles; web code itself is not imported by the core tests). The refusal test catches the literal shapes it lists only (not a reordered
`roles.includes('vendeur') || isAdmin`, reversed `hasRole` arguments or web `has(…)`).

**"Livreur only"**: `core/modules/delivery.ts:92` `isLivreurOnly` = `core/modules/orders.ts:189` `onlyOwnDeliveries`.
**C-04b:** both, and web `layout/nav.ts › homeFor` (« Tournée » first), read `isLivreurOnly` (`shared/index.ts`);
`delivery.ts › livreurOnly` (read by `cash.ts`) is the same function.
`core/src/test/rolechecks.test.ts` pins `hasAnyRole`, `isLivreurOnly`, `PAID_STAFF` and `managesAgents` against the
old inline checks for every set of roles, and refuses a new inline copy of these shapes.

**Server checks outside `proc` roles / `rightsGate`**: `server/api.ts:841`, `:1284`, `:1406` (`req.session.isAdmin`),
`server/api.ts:1389` (`core.hasRole(…, 'marketer')`), `server/mcp.ts:364`.

**C-04c1 (1 Dec 2026): who may run each action, in one file written by the code.** `docs/access-matrix.md` comes from
`core/accessmatrix.ts`: every action of `REGISTRY` with the roles that pass `rpc.ts › dispatch`'s role check alone
(what a role includes counted), the rights `rightsGate` asks (`PAGE_PROCS` + `PROC_RIGHTS`, « depends on the call » for
the rules that read the call), and `RIGHTS`' default roles. `core/src/test/accessmatrix.test.ts` fails when the file
differs from the code, checks each cell against `dispatch`'s own test (`hasAnyRole`) for every action × role, and the
rights against `rightsNeeded`. No check moved yet: the 716 hand-written `proc([…])` lists → C-04c2, the checks above
and the web → C-04c3.

**C-04c2 (1 Dec 2026): the actions' role lists read named groups.** A role set written in more than one module is one
group of `shared/index.ts` (next to `PAID_STAFF`), same values: `ORDER_TEAM` (confirmation, suivi, depot — also read by
`isLivreurOnly`), `CALL_TEAM` (confirmation, suivi), `PARCEL_TEAM` (suivi, depot), `SHOP_MANAGERS` (agent_manager,
vendeur), `CONF_MANAGERS`, `SUIVI_MANAGERS` (confirmation / suivi + the managers), `DELIVERY_TEAM` (suivi, depot,
livreur), `ORDER_STAFF` (the order work + agent_manager: `faults.ts` / `orders.cancelReport`; same people as
`PAID_STAFF`, another rule, kept apart), `MARKETING_WATCH` (marketer, confirmation), `MARKETING_OWNER` (marketer,
vendeur). 35 core files read them: the local aliases `WRITERS` (`guidedraft.ts`), `WHO` (`customers.ts`), `ROLES`
(`notify.ts`), `MGR` (`confirmation.ts`), `WATCH` (`landing.ts`), `WHO` (`promo.ts`) are gone, and so are the literal
copies in any order (`['suivi', 'confirmation', 'depot']`…). A one-role alias is written as its role (`DEPOT`, `M`,
`ROLES`, `WHO`, `LEAD_ROLES`, `PLAN_ROLES` = `['depot']` / `['marketer']` in `campaigns`, `catalog`, `cmplan`,
`cmsocial`, `hdphotos`, `landing`, `landinggroups`, `landingtitle`, `leads`, `metacatalog`, `partners`, `picking`,
`pixels`, `site`, `stock`, `studio`). Kept in their one module (written nowhere else): `cm.ts` `CM_ROLES`,
`dellal.ts` `SELLERS`, `sav.ts` `SAV_ROLES`, `caisses.ts` `STAFF` (= `PAID_STAFF`), and the sets used in one file only
(`orders.ts` `cm` + order work, `faults.ts` + `sav`, `cash.ts` livreur + suivi + agent_manager, `suivi.ts`
confirmation + suivi + managers…). Proof: `docs/access-matrix.md` is the same file before and after.
`core/src/test/rolegroups.test.ts` pins the groups and refuses a role list that copies a group or spreads a name that is
neither a group nor a kept local list. Platform control-room lists (`platform/procs.ts` `ALL` / `MANAGERS` / `OWNER`,
staff roles, not shop roles) are not shop actions: unchanged.

**C-04c3 (1 Dec 2026): the server's own routes read one definition.** The five checks above outside `proc` /
`rightsGate` read `ROUTE_ROLES` / `mayUseRoute` (`shared/index.ts`, next to `hasAnyRole`; `[]` = administrator only):
`shop.domain.set` (`api.ts › domainSet`), `support` (`api.ts › needAdmin`), `me.referrals` (`api.ts › rpc`),
`cm.video.part` (`api.ts › videoPart`, marketer) and `mcp.log.team` (`mcp.ts › journal`). The web reads the same keys to
show or hide them: `landing/Domain.tsx` `canDomain`, `profil/Assistants.tsx` (team journal), `main.tsx` (`Aide`
`contact`), `layout/AccountMenu.tsx` (« Contacter Pilotix »). `docs/access-matrix.md` lists them (« Server routes
outside the actions »). `core/src/test/routechecks.test.ts` pins `mayUseRoute` against the old inline checks for every
set of roles and refuses `!req.session.isAdmin` / `core.hasRole(req.session…)` coming back in `api.ts` / `mcp.ts`.
Kept as they are: shared `menu.ts` « parrainage » `roles: []` (same rule as `me.referrals`, but `menu.ts` cannot import a
value from `index.ts`: import cycle), `core.service.ts` `platformStaff` (platform staff, not a shop route), and the
other uses of `admin` in `Domain.tsx` (the address choice: `landing.*` actions, another rule).

## 7. Feature flags and plans (for C-05)

Canonical: `shared/features.ts` `FEATURES` :20, `featureOn` :55, `effectiveFeatures` :67, `PROC_FEATURES` :138,
`procFeature` :171; enforced in `core/rpc.ts:197` `shopAllows`. Shop modules (`shared/modules.ts`,
`core/modules/shopmodules.ts`, `web/lib/modules.ts`) and default plans (`core/platform/shops.ts:822-846`) have no copy.

- ~~`server/jobs.ts:53` `FEATURE`: a second job→feature map~~ **Done (C-05):** moved to `shared/features.ts`
  `JOB_FEATURES` / `jobFeature` with the same values; the Pilot AI night's inline `'pilotai/messages'` is its
  `'pilot-ai-night'` entry. `core/test/featurekeys.test.ts` pins the map, checks that every job queued in `jobs.ts` is
  in it or handled before the gate, and refuses a feature key written by hand in `jobs.ts`.
- Literal feature keys checked outside the RPC gate: `core/modules/adslaunch.ts:39`, `automations.ts:474-475`,
  `readiness.ts:35/37`, `shared/pay.ts:16` `payIsOn`, web `featureIsOn('…')`. Kept where they are (each is that
  module's own rule); since C-05 `featurekeys.test.ts` fails when one of them (or any `featureOn(…, '…')`,
  `featureIsOn('…')`, `soonHas(…, '…')`, `PROC_FEATURES` / `JOB_FEATURES` value) is not a key of `FEATURES`.
- **Plan → features, two copies:** `core/platform/shops.ts:366` `shopFeatures` gives `['*']` for primary, system plan
  **or `kind !== 'store'`**; `core/platform/procs.ts:574` `planFeatures` omits the kind check (**Differs** for agencies
  and marketers; it is the display field next to `features: shopFeatures(s)`, read by the control room's « Menus » tree,
  `web/pages/platform/ShopDetail.tsx:243`). **Done (C-05b, D13 answer A):** both read `core/platform/shops.ts` `planBaseFeatures` (partners: everything); pinned by `core/test/planbase.test.ts`.
- Mobile (`mobile/`) reads no feature today; the web hides menus with `lib/features.ts` (shared `featureOn` /
  `routeAllowed`), the server refuses actions (`rpc.ts shopAllows`) and jobs (`JOB_FEATURES`).

## 8. API shapes (for C-06)

The web is typed from the core `REGISTRY` (`Out<'…'>`, `POut<'…'>`). Places that cast to hand-written shapes instead:
- ~~`web/pages/ads/PhoneAds.tsx` `MonthRow`~~, ~~`web/pages/admin/Users.tsx` `users.boutiques`~~,
  ~~`web/pages/agency/work.tsx` `suivi.counts`~~: **done (C-06a)** — they read `Out<…>`; `ads.months` is typed in core
  (`ads.ts › months`, the frozen row of `ads.closeMonth` is `MonthRow`). Types only, same answers.
- ~~« All boutiques » answers~~ **done (C-06b)**: `useRpcFor('all', …)` is typed `Out<N>` (one boutique's shape) but
  `boutiquework.ts › BOUTIQUE_FANOUT` merges the boutiques into another shape. Now `boutiquework.ts › BoutiqueAllOut`
  types `filters.options`, `depot.counts`, `depot.find`, `depot.pickList`, `caisse.overview` next to their merges; the
  web reads them with `AllOut<N>` / `rpcAll` / `useRpcAll` (`web/lib/backend.ts`, `web/lib/query.ts`, same cache key):
  the hand-written `AllOptions`, `DepotAll`, `PickRowAll`, `CaisseAll`/`LivreurAll` and the `depot.find` cast are gone.
  Types only, same answers.
  - Found: the merged `caisse.overview`'s `livreurs` is the list of livreurs (each once), not their total; the
    « Total » line of Caisse › Toutes les boutiques reads it as a number (« NaN DA » / « 0 DA » under « Livreurs » with
    2+ boutiques). Kept as it was (explicit cast, `all.tsx`): decision **D14**.
  - Still read as `as never` / `as any` (same-shape sums + `byBoutique`, not in C-06b): `stats.now`, `stats.overview`,
    `orders.counts`, `orders.list` on `web/pages/boutiques/all.tsx`; they can move to `BoutiqueAllOut` the same way.
- Good examples to copy: `web/pages/platform/Dashboard.tsx:8`, `ShopDetail.tsx:16` (`POut<>`).

**Form limits that repeat a server zod limit (web `maxLength` / `minLength` / `max`).**
- ~~Sign-up, login, « Ajouter une boutique », new password~~ **done (C-06e)**: name 2–80, e-mail 200, password 8–200,
  phone 30, store name 2–80, address (slug) 40 and the 6-digit WhatsApp code live once in
  `shared/account-limits.ts › ACCOUNT_LIMITS`; read by `core/platform/signup.ts` (`SignupInput`, `AddStoreInput`),
  `core/platform/phone.ts` (the code), `server/api.ts` (`LoginBody`, `PhoneBody`, `ForgotBody`, `ResetBody`, phone
  check, sign-up code), `shared/passwords.ts › passwordProblem` (default minimum) and the web forms
  (`layout/Accounts.tsx`, `layout/ResetPassword.tsx`). Same limits; pinned by `core/test/accountlimits.test.ts`.
  Web-only, no server twin (kept): the phone box's `minLength={9}` (the server checks the number itself).
- ~~Management (`web/pages/admin/*`)~~ **done (C-06f1)**: Affectation (max per agent 500, offline 5–240 min, rotation
  5–10 080 min, lead after 10), status names 60, call hours 24, call plan (tries 10, first message at try 30, cancel
  after 30 no-answers), channel name 2–80, store name 80, depot (name 2–80,
  commune 120, address 300), fee-grid name 60, custom role 2–40, livreur message (label 40, text 700), Suivi motif 80,
  team member name 2–120 (+ phone `ACCOUNT_LIMITS.phoneMax`, password `ACCOUNT_LIMITS.passwordMin`), stock-lot warning 1–365 days live once in
  `shared/admin-limits.ts › ADMIN_LIMITS`; read by `core/modules/assign.ts › AreaIn`, `admin.ts` (`StatusLabel`,
  `CustomStatus`, `CallsInput`, `GridName`, `admin.channels.save`, `admin.shop.save`, `admin.warehouses.save`),
  `rights.ts › roles.custom.save`, `livreur.ts › MessageIn`, `suivi.ts › MotifIn`, `users.ts › NewUser`,
  `stock.ts › stock.batchConfigSet` and the 11 admin pages (attributes and their `Math.min` clamps). Same limits, no
  mismatch found; pinned by `core/test/adminlimits.test.ts`.
- ~~Confirmation (`web/pages/confirmation/*`)~~ **done (C-06f2a)**: the customer's name 2–120, phone 9–20 (and second
  phone 20), commune 120, address 300, the status note 1000 and the highest « Tentative » 30 live once in
  `shared/order-limits.ts › ORDER_LIMITS`; read by `core/modules/orders.ts` (`OrderInput`, `UpdateInput`, `ConfInput`),
  `confirmation.ts › confirmation.setTry` and the pages (`Detail.tsx`, `StatusDialog.tsx`, `AttemptMessage.tsx`, the `try…` clamps of
  `Focus.tsx` and `index.tsx`). The agents' WhatsApp text 500 (`Settings.tsx`) is `ADMIN_LIMITS.whatsappTemplateMax`,
  read by `admin.shop.save` and `admin.shop.patch`. Same limits, no mismatch; pinned by `core/test/orderlimits.test.ts`
  and `adminlimits.test.ts`.
  **Differs, kept (web narrower than the server on purpose):** the order panel's short note box
  (`confirmation/Detail.tsx` « note (optionnel) », 300) and `WhyBox`'s default 300 (`Detail.tsx`, `PhoneList.tsx`) send
  `orders.setConf › note`, which the server takes up to 1000; the panel keeps its shorter box. The cancel message in
  `AttemptMessage.tsx` stops at 900 (server 1000): room left for the reactivation link added to it.
- ~~Suivi (`web/pages/suivi/*`) and the order card (`web/pages/orders/*`)~~ **done (C-06f2b1)**: the courier change form
  (commune `ORDER_LIMITS.communeMax`, address `addressMax`; phone and second phone 30, note 500), the parcel action text
  250 and the « wrong quantity » note 500 live once in `shared/parcel-limits.ts › PARCEL_LIMITS` (+ `ORDER_LIMITS`); read by
  `core/modules/parcels.ts` (`ChangeIn`, `WrongQtyIn`, `parcel.action`) and `CourierPanel.tsx`, `WrongQty.tsx`. The
  status note 1000 (`ORDER_LIMITS.statusNoteMax`) is now also read by `orders.ts › FollowInput`, `suivi.ts › suivi.act`,
  `suivi.resolve`, `suivi.stuckDone` and `Stuck.tsx`, `Traiter.tsx`, `OrderCard.tsx` (the status panel and its
  `WhyBox max`); the note saved on its own 1000 (`ORDER_LIMITS.orderNoteMax`) by `orders.ts › OrderNoteInput`
  (`orders.note`, `sav.orderNote`) and `PhoneSuivi.tsx`, `OrderNotes.tsx`. Same limits, no mismatch; pinned by
  `core/test/parcellimits.test.ts` and `orderlimits.test.ts`.
  **Differs, kept (web narrower than the server on purpose):** « annulé trop tôt » reason box (`suivi/PhoneSuivi.tsx ›
  CancelSheet`, 500) sends `suivi.act › note` (server 1000); the promo code box (`orders/PromoField.tsx`, 20) sends
  `promo.check › code` and `OrderInput › promoCode` (server 30; Pilotix codes look like « BJ-7K3P »).
- ~~Dépôt (`web/pages/depot/*`)~~ **done (C-06f2b2a)**: a supplier (name 120, phone 40, address 300, note 500), the
  note of a stock move 300 (purchase, transfer, inventory, making, single move, broken pieces), a purchase line's lot 60
  and an extra cost's name 60, a stock quantity 1 000 000 (moved, bought, counted, broken pieces, alert level), a weight
  1000 kg and the reason of a cancelled pick-up 200 live once in `shared/depot-limits.ts › DEPOT_LIMITS`; read by
  `core/modules/stock.ts` (`SupplierInput`, `PurchaseInput`, `TransferManyInput`, `InventoryInput`, `qty`,
  `making.make`), `catalog.ts` (`MoveInput`, `TransferInput`, `ProductInput` and its variants, `stock.fixBroken`,
  `catalog.setAlert`), `dispatch.ts › depot.assignCancel` and `Achats.tsx`, `PurchaseForm.tsx`, `Depots.tsx`,
  `Fabrication.tsx`, `Inventaire.tsx`, `PhonePrep.tsx`, `VariantOptions.tsx` and `stockui.tsx › toInt` (the clamp of every
  stock box). Same limits, no mismatch; pinned by `core/test/depotlimits.test.ts`. Not moved: `making.make › qty` 100 000
  and `making.saveRecipe` 10 000 (no web box repeats them; the web's stock box stops at 1 000 000 and the server answers).
  Left for the faults slice (C-06f2b2b): `faults.ts › depot.recount › counted` 1 000 000 (`faults/DepotErrors.tsx`), same
  number as `DEPOT_LIMITS.qtyMax`.
- ~~Caisse / Paie (`web/pages/caisse/*`) and Fautes (`web/pages/faults/*`)~~ **done (C-06f2b2b1)**: a caisse's name 60,
  the note of a caisse move 300 (expense, income, transfer) and a pay note 300 (advance asked, « not received », refusal
  reason) live once in `shared/caisse-limits.ts › CAISSE_LIMITS`; a reported fault's variant 120, quantity 999 (the web
  box takes its 3 digits), note 1000 and a contest note 500 in `shared/fault-limits.ts › FAULT_LIMITS`. Read by
  `core/modules/caisses.ts` (`caisse.create`, `caisse.rename`, `caisse.add`, `caisse.transfer`), `pay.ts` (`pay.ask`,
  `pay.answer`, `pay.refuse`), `faults.ts` (`Answers`, `faults.report`, `faults.contest`; `depot.recount` now reads
  `DEPOT_LIMITS.qtyMax`) and `CaisseSettings.tsx`, `MaPaie.tsx`, `Overview.tsx`, `PaieBoard.tsx`, `paieParts.tsx`,
  `PhoneCaisse.tsx`, `FaultSheet.tsx`, `faults/parts.tsx`. Same limits, no mismatch; pinned by
  `core/test/caissefaultlimits.test.ts`. Not moved: the amounts (`caisses.ts › Amount` 1 000 000 000, `pay.ts › Money`
  10 000 000) and the fault photo 900 000 (no web box repeats them).
- ~~Rendez-vous (`web/pages/rdv/*`) and Messages (`web/pages/messages/*`)~~ **done (C-06f2b2b2a)**: a session's title
  120, city 60, place 200, seats 5000 and note 500, a booking's name 80 (as kept: `rdv.ts › cleanName` cuts to it) and
  note 1000 live once in `shared/rdv-limits.ts › RDV_LIMITS`; Dellal's settings (name 40, tone 400, languages 200, notes
  6000, handoff topics 2000, service phone 40, darija words to prefer / avoid 4000 each) and a corrected message 2000 in
  `shared/dellal-limits.ts › DELLAL_LIMITS`. Read by `core/modules/rdv.ts` (`SessionInput`, `rdv.set`, `rdv.add`,
  `cleanName`), `dellal.ts` (`SettingsInput`, `dellal.lahja.add`), `cm.ts` (`cm.lahja.add`, `cm.lahja.test`) and
  `rdv/index.tsx`, `messages/index.tsx`, `messages/lahja.tsx`. Same limits; pinned by `core/test/rdvdellallimits.test.ts`.
  **Differs, kept (web narrower than the server; no merchant change):** the « add a booking » form's phone box stops at
  20 (`rdv.add › phone` 30, the website's `site.book › phone` 40); its name box stops at 80 while `rdv.add › name`
  takes 120 (and `site.book` 200) — the server then keeps the first 80 (`cleanName`), so the box matches what is kept.
- ~~SAV (`web/pages/sav/*`)~~ **done (C-06f2b2b2b1)**: a new ticket's details 2000, « Réglé au téléphone »'s note 1000,
  why the customer is not satisfied 1000, a ticket's note 2000, the exchange's note 1000 and the SAV phone 40 (SAV ›
  Réglages) live once in `shared/sav-limits.ts › SAV_LIMITS`. Read by `core/modules/sav.ts` (`CreateInput`, `SatInput`,
  `UpdateInput`, `ExchangeInput`, `sav.settle`, `sav.rate`), `admin.ts` (`admin.shop.save`, `admin.shop.patch` ›
  savPhone) and `sav/PhoneSav.tsx`, `sav/Settings.tsx`. Same limits; pinned by `core/test/savlimits.test.ts`.
  **Differs, kept (web narrower than the server; no merchant change):** the ticket's note box and the « Annuler » reason
  box stop at 1000 (`PhoneSav.tsx`), while `sav.update › note` takes 2000.
- ~~Livraison › Préférences (`web/pages/livraison/Preferences.tsx`) and Caisse POS (`web/pages/pos/*`)~~ **done
  (C-06f2b2b2b2a)**: the ranges of the backup company's wait (1–240 h), the « sans stock » ring (1–30 days), Suivi's stuck
  days (1–30), call tries (1–10) and gap (0–1440 min), the alert clock (first 0.25–48 h, solve 1–168 h) live once in
  `shared/prefs-limits.ts › PREFS_LIMITS`, read by `core/modules/prefs.ts › prefsIn` and the page's `min` / `max`
  attributes and clamps; the POS ticket's title 60, phone 30, address 120, footer 120 and the clôture note 300 live in
  `shared/pos-limits.ts › POS_LIMITS`, read by `core/modules/pos.ts › SettingsInput`, `pos.close` and
  `pos/Settings.tsx`, `pos/Close.tsx`. Same limits; pinned by `core/test/prefsposlimits.test.ts`. No mismatch.
- ~~Notifications (`web/pages/notify/*`) and Community Manager (`web/pages/cm/*`)~~ **done (C-06f2b2b2b2b1)**: a
  case's text 700, the order reference to try a case on 40, the WhatsApp Business id 40, the SMS gateway's address 300,
  user 120 and password 500 live once in `shared/notify-limits.ts › NOTIFY_LIMITS`; a reply or private message 1000, the
  tester's comment 1500 and name 80, the tone 400, notes 4000 and banned words 2000 in `shared/cm-limits.ts ›
  CM_LIMITS`. Read by `core/modules/notify.ts` (`SettingsInput`, `notify.preview`, `notify.test`), `cm.ts`
  (`SettingsInput`, `cm.reply`, `cm.private`, `cm.test`) and `notify/index.tsx`, `cm/index.tsx`. Same limits; pinned by
  `core/test/notifycmlimits.test.ts`. **Differs, kept (web narrower than the server; no merchant change):** the
  tester's reference box stops at 20 (`notify/index.tsx`), while `notify.preview` / `notify.test › ref` take 40. Not
  moved: the selects (quiet hours 0–23, « pas de réponse » after 1–10 calls, CM delay 0–3600 s) have no typed limit.
- ~~Landing pages (`web/pages/landing/*`)~~ **done (C-06f2b2b2b2b2a)**: the WhatsApp button's label 60 and message 800
  (a page's own and Réglages'), the abandoned-order wait 5–1440 min, the store's part of the link 40, a group's title
  160, subtitle 300, tab 40, note 120 and badge 30, a pixel's name 80 and a name on the team lists 80 live once in
  `shared/landing-limits.ts › LANDING_LIMITS`. Read by `core/modules/landing.ts` (`PageInput › whatsapp`,
  `SettingsInput`), `landinggroups.ts › GroupInput`, `pixels.ts › PixelInput`, `landinglists.ts › landing.lists.add`
  and `landing/Editor.tsx`, `Groups.tsx`, `Settings.tsx` (attributes and the wait's clamp), `Pixels.tsx`,
  `TeamLists.tsx`. Same limits; pinned by `core/test/landinglimits.test.ts`. **Differs, kept (web narrower than the
  server; no merchant change):** the team lists' phone box stops at 20 (`TeamLists.tsx`), while `landing.lists.add ›
  phone` takes 40. Not moved: the custom domain's 253 (`Domain.tsx`) is the DNS length, checked inside
  `core/platform/domains.ts › HOST_RE`, not a zod limit; the prices' `min={0}` (`Editor.tsx`) and the photo slider 0–100
  (`Photos.tsx`) have no typed limit to share.
- ~~Ads (`web/pages/ads/*`, apart from `ads/pilot/*`)~~ **done (C-06f2b2b2b2b2b1)**: a WhatsApp campaign's name 120,
  message 1000, audience days 0–3650 and daily pace 10–100 000, a Meta catalogue list's name 80, a lead form's duplicate
  days 0–60, an influencer's name 120 and note 300, the marketers' threshold 0.01–1 (the page shows 1–100 %), « × the
  price » 0–100 and price 0–10 000 000 DA, the month's dollar rate 1–10 000, a Spy keyword 2–60 (12 per product), a tag
  30 (12 tags), own pages 2000, ads per keyword 5–100 and a niche 40 live once in `shared/ads-limits.ts › ADS_LIMITS`.
  Read by `core/modules/campaigns.ts` (`AudienceInput`, `CampaignInput`, `campaigns.settings`), `metacatalog.ts ›
  metacatalog.listSave`, `leads.ts › leads.formSave`, `partners.ts` (`AddIn`, `partners.note`), `marketers.ts`
  (`mk.rules`, `mk.price`), `ads.ts › ads.setFx`, `spy.ts` (`KeywordInput`, `spy.keywords.save`, `spy.tagsSave`,
  `SettingsInput`, `spy.niche`) and `ads/Campagnes.tsx`, `Catalogue.tsx`, `Formulaires.tsx`, `Influenceurs.tsx`,
  `Marketer.tsx`, `index.tsx`, `PhoneAds.tsx`, `Spy.tsx`, `SpySettings.tsx`, `SpyTous.tsx` (attributes, clamps, counts
  and cuts). Same limits; pinned by `core/test/adslimits.test.ts`. **Differs, kept (no merchant change):** the
  threshold box lets any value above 0 % through (`Marketer.tsx › commit`, `s > 0`) while `mk.rules` refuses below 1 %
  (the server answers with its message, as before). Not moved: chart sizes and paging (`Math.max` / `Math.min` for
  drawing), the influencer's Instagram 120 and Page 300 (no web box repeats them).
- ~~Ads › Pilot (`web/pages/ads/pilot/*`)~~ **done (C-06f2b2b2b2b2b2)**: a Meta campaign's name 200, 10 media per ad,
  the ad's main text 2000, the Messenger welcome text 300 and each question 80, a new lead form's name 100, the AI idea
  400, the launch's daily budget 1–10 000 $, the ages 18–65, the owner's guard (max raise 5–200 %, « ask me above »
  1–100 000 $) and a new daily budget from the Hub 1–100 000 $ live once in `shared/ads-pilot-limits.ts ›
  ADS_PILOT_LIMITS`. Read by `core/modules/adslaunch.ts` (`LaunchSpec`, `ads.launch.copy`), `adsmgr.ts` (`GuardInput`,
  `ads.ctl.act`), `adstree.ts › ads.tree.campaign` and `ads/pilot/Launch.tsx`, `Pilote.tsx`, `Hub.tsx`, `Tree.tsx`
  (attributes, clamps, counts and cuts). Same limits; pinned by `core/test/adspilotlimits.test.ts`. **Differs, kept (no
  merchant change):** the headline box stops at 80 while `LaunchSpec` takes 255; the bid box starts at 0.1 $ while the
  server takes anything above 0; the DZD bid limit box takes 0 (= no limit, sent as null) while the server takes
  1–1 000 000; the launch budget box has no top while the server stops at 10 000 $ (the server answers, as before). Not
  moved: the 3 welcome questions (three boxes drawn, `.max(3)` on the server), the 3 channels (the enum's size), the
  wilaya ids 1–69, preview cuts (`slice(0, 60)`, `220`) and list paging (`LIMIT`, `HAND_SHOWN`).
- ~~Créateur (`web/pages/createur/*`)~~ **done (C-06f2b2b2b2b2b3)**: a credits payment's reference 120, a Studio
  background's name 60, a shop's own AI prompt 6000, the idea for an AI background 400 and a piece's length for
  « Sous-titres IA » 0.2–180 s live once in `shared/createur-limits.ts › CREATEUR_LIMITS`. Read by
  `core/modules/createur.ts` (`createur.buy`, `createur.words`), `studio.ts` (`createur.studioAddBg`,
  `createur.studioEditBg`, `createur.studioPrompt` via `RULES_MAX`, `createur.studioMakeBg`) and `createur/Credits.tsx`,
  `Studio.tsx` (attributes), `mix.ts` (the length's clamp). Same limits; pinned by `core/test/createurlimits.test.ts`.
  **Differs, kept (web narrower than the server; no merchant change):** a hook's text box stops at 140
  (`MixTab.tsx`) while `createur.texts › hook` takes 400; a WAV piece is cut at 90 s (`mix.ts`, WAV is big) while
  `createur.words` takes 180 s. Not moved: the poster and landing boxes (title 80, subtitle 60/80, features 40, shop
  name 40, phone 20, benefit text 160, size 80) and the CTA text 60 are drawn in the browser and never sent; the
  sliders (blur 0–30, focus 40–100), the 4 detail photos and list cuts (`slice(0, 60)`) have no server limit; the
  photo and background counts already come from the server (`createur.studio › limits` = `STUDIO`);
  `createur.made › count` and `createur.texts › items` (60) have no box.
- ~~Platform › shop screens (`web/pages/platform/Shops`, `ShopDetail`, `OwnerModal`, `Plans`, `Agencies`, `Staff`,
  `Payments`)~~ **done (C-06f2b2b2b2b2b4a)**: a store’s city 60, the trial 0–90 days, the new store’s note 2000, a store’s
  notes 5000, months paid 1–36, a payment’s reference 120 and note 500, the suspend / archive reason 300, a cancelled
  payment’s reason 300, a refused « J’ai payé » 200, stores per owner 1–100 (a store’s own number and a plan’s), a
  plan’s name 2–40 and description 400 live once in `shared/platform-shop-limits.ts › PLATFORM_SHOP_LIMITS`; names,
  e-mails, phones, a store’s name and web address read `ACCOUNT_LIMITS` (same rule as sign-up). Read by
  `core/platform/procs.ts` (`p.shops.create`, `p.shops.update`, `p.shops.setOwner`, `p.shops.notes`, `p.shops.setStatus`,
  `p.payments.add`, `p.payments.void`, `p.pro.activate`, `p.claims.refuse`, `p.plans.save`, `p.staff.save`) and those pages
  (attributes and the trial / months / plan stores clamps). Same limits; pinned by `core/test/platformshoplimits.test.ts`.
  Not moved: the `min={0}` / `min={1}` of amounts, prices and account counts (no top in the box, the server answers above
  10 000 / 100 000 000) and the `|| 1` fallbacks.
- ~~Platform › Réglages (`web/pages/platform/Settings.tsx`)~~ **done (C-06f2b2b2b2b2b4b1)**: the trial 0–90 days and grace
  0–30, the trial's plan code 60, how shops pay (text 1500, phone and WhatsApp 40), the payment alert (10 numbers of 30,
  template 1–120, language 2–12), the message to every shop 400, reminders 1–30 days, the referral 0–12 months, the
  receipts' header (name and Arabic name 120, address 300, phone 40, e-mail 200, tax id 80), the terms page 30 000, the
  Google client id 200 and Facebook app id 40, Pro's price 0–1 000 000 live once in
  `shared/platform-settings-limits.ts › PLATFORM_SETTINGS_LIMITS`; stores per person at sign-up read
  `PLATFORM_SHOP_LIMITS.maxStoresMin` / `maxStoresMax` (same rule as a store's own number and a plan's). Read by
  `core/platform/procs.ts › p.settings.save`, `core/platform/shops.ts › cleanPayAlert` (its two patterns are now
  `PAY_ALERT_TEMPLATE_RE` / `PAY_ALERT_LANG_RE`, shared with the schema) and the page (attributes and its clamps). Same
  limits; pinned by `core/test/platformsettingslimits.test.ts` (also passes on the schemas before the change). Not moved:
  the `min={0}` floors and the notice date's `slice(0, 10)`.
- ~~Platform › the other screens (`web/pages/platform/PilotAi`, `PilotLab`, `PilotCases`, `DarijaBook`, `Vocab`,
  `PhotoStore`, `SpyKey`, `Couriers`, `Messages`)~~ **done (C-06f2b2b2b2b2b4b2)**: Dellal's daily limit 0–200 $, one
  answer 0–5 $, the test share 5–50 % (0.05–0.5), the voice model 60, the dollar's rate 0–10 000 DA, a lesson's text 400
  and note 300 (also the darija book's note), the darija fix 2000, a test case's fix 3–1500, each vocabulary field 200,
  the HD photos' key id 128 and secret 256, shop searches 1–500 a day, a courier to-do's title 2–200 and detail 1500, a
  support message 5000 live once in `shared/platform-tools-limits.ts › PLATFORM_TOOLS_LIMITS`. Read by
  `core/platform/procs.ts` (`p.pilot.save`, `p.pilot.voiceSave`, `p.ai.rate`, `p.pilot.lesson`, `p.lahja.add`,
  `p.pilot.cases.redo`, `p.darija.save`, `p.vocab.save`, `p.photos.storeSave`, `p.spy.keySave`, `p.couriers.todo.add`,
  `p.support.reply`), `core/platform/support.ts` (`SupportNew`, `SupportReply`: the shop's side, same 5000),
  `core/platform/spykey.ts › SPY_PER_SHOP_MAX` and those pages (attributes and SpyKey's clamp). Same limits; pinned by
  `core/test/platformtoolslimits.test.ts` (also passes on the schemas before the change). **Differs, kept as they are**
  (the page is stricter than the server; staff screens only, no shop sees them): the darija book's title 200 (server
  400), a chapter's title 140 (400) and text 8000 (12 000); PilotLab's word rows 60 (80); the HD photos' account 32
  and bucket 63 (64). Not zod limits, not moved: `OffsiteBox`, `OtpBox`, `CloudflareBox` (saved through `apps/server`:
  patterns and `slice`), the 6-digit codes of `Totp` / `index` (a pattern), `Credits` (`p.credits.save` takes any config;
  its `min={0}` floors stay).
- ~~The other pages (`web/pages/aide`, `boutiques`, `pro`, `profil`, `referral`, `agency/Notifications`,
  `clients/ImportClients`, `social/*`, `layout/PayClaim`)~~ **done (C-06f2b2b2b2b2b5)**: Aide's subject 2–120 (its message
  reads `PLATFORM_TOOLS_LIMITS.supportBodyMax`), Pro's city 60 and bio 300, the referral's free months 0–24, a promo code's
  discount 1–1 000 000 (90 for a %), its days 1–365, the code's start 4 and the word to send back 2–12, an agency's alert
  threshold 1–100 000, the clients import's source 120, « J'ai payé »'s reference 120, the social planner's idea 500, first
  comment 500 and reviewer's note 300 live once in `shared/shop-pages-limits.ts › SHOP_PAGES_LIMITS`; the profile's name
  2–80 and phone 30, the new password 8–200, a referral invite's name 2–80 and a boutique's name 2–80 read
  `ACCOUNT_LIMITS` (same rule as sign-up). Read by `core/platform/support.ts › SupportNew`, `core/modules/pro.ts ›
  ProfileIn`, `users.ts` (`me.update`, `me.password`, `me.invite`, `referral.rules`), `promo.ts › PromoInput` (its two
  patterns are built from the limits) and the 90 % check of `promo.settings.save`, `agencybell.ts › RULE`,
  `customers.ts › customers.import`, `billing.ts › billing.claim`, `cmplan.ts` (`CaptionInput`, `PLAN_LIMITS.firstComment`),
  `cmsocial.ts › cm.plan.review`, `boutiques.ts › SaveIn` and those pages (attributes, `kpiOk`, the import's cut, Aide's
  send button). Same limits; pinned by `core/test/shoppageslimits.test.ts` (also passes on the schemas before the
  change). **Differs, kept (web narrower than the server; no merchant change):** the agency / marketer code boxes stop at 10
  (`agences/index.tsx`) and 12 (`agency/index.tsx`) while `partners.find` / `agency.find › code` take 4–20 (codes look like
  « AG-7K2Q »); the livreur's note in Tournée stops at 500 (`tournee/Phone.tsx`) while `orders.setFollow › note` takes
  1000; the clients import cuts a name at 120 (`ImportClients.tsx`) while `customers.import › name` takes 300. Not
  repeated by a box, not moved: `referral.rules › cash` 1 000 000, `promo › minOrder` 10 000 000, `me.invite › email` 120
  (`ACCOUNT_LIMITS.emailMax` is 200: kept apart), `boutiques.save › slug` 60. Not limits: the dates' `min` / `max`
  (`dashboard/board`, `layout/AllBoutiques`, `social/Planner`), `Welcome`'s progress bar, `ImportClients`' row slider,
  the `min={0}` floors and the planner's caption boxes (they already read the server's `cm.plan.list › limits`).
  With this row, every web form limit that repeats a server zod limit reads one constant (C-06f closed).

- **Doctor: copies and extension pieces (S-15e3).** The copies a browser error comes from (`site`, `app`, `extension`)
  are `@pilotix/shared › DOCTOR_COPIES`, read by the server's `client-report` check and `browserSampleOk`. The extension's
  pieces are `EXT_PIECES`; `apps/extension/errors.js › PIECES` is a copy (the extension has no build step), pinned equal
  by `apps/extension/test/errors.test.mjs`. Which words a button step may keep is `browserStep` alone: the extension
  sends raw words and the web page keeps them only through it (`lib/watch › reportExtension`).
- **Doctor: phone app pieces (S-15e4).** The phone app's own pieces (`start`, `offline`, `native`) are `@pilotix/shared ›
  APP_PIECES`; `mobile/android/…/AppErrorsPlugin.java › knownPiece` and `mobile/www/errors.js › PIECE` are copies (the
  app's code can't import the shared package), pinned equal by `mobile/test/errors.test.mjs`. What the site checks and
  sends is `appErrorItems` / `relayAppErrors` alone.

## 9. Couriers and geography

Couriers. Canonical: `shared/index.ts` `COURIER_KINDS` :130, `API_COURIER_KINDS` :134, `LABEL_COURIER_KINDS` :137;
`core/couriers/kinds.ts:47` `KINDS` (flags `api`, `fees`, `desks`, `label_`); `core/couriers/companies.ts`.
- **C-09 (2 Dec 2026):** `KINDS` (server) and the shared lists are pinned against each other by `core/test/courierkinds.test.ts`: every kind in both, `api` = `API_COURIER_KINDS`, `desks` = new `DESK_COURIER_KINDS`, `label_` ⊂ `LABEL_COURIER_KINDS` with exactly `ecom` and `custom` more (a label link given when sent, kept on the order; written in the shared comment). The web stop-desk « Importer » button (`livraison/forms.tsx:673`, 3 kinds) vs `DESK_COURIER_KINDS` (8) → D19.
- `API_COURIER_KINDS` vs `KINDS.api`: the same set kept twice (Agrees).
- `LABEL_COURIER_KINDS` vs `KINDS.label_`: **Differs** — shared includes `ecom` and `custom`, kinds.ts has
  `label_: false` for ecom (:133) and custom (:171) (custom explained in a shared comment).
- `web/pages/livraison/forms.tsx:673`: stop-desk API kinds hardcoded as zr / yalidine / noest; `KINDS` has
  `desks: true` for 8 kinds (**Differs**).
- `web/pages/livraison/carriers.ts:31` `PLATFORM`: small local copy of platform names from
  `core/couriers/catalog.ts:194`.
- `core/modules/dispatch.ts:22`, `undo.ts:28`, `catalog.ts:134`: aliases of shared (fine).

Wilayas. One Latin list (`shared/index.ts:513` `WILAYAS`), one Arabic list (`shared/geo.json` via `geo.ts:4`), one
new-wilaya parent map (`geo.ts:7`); no copy found. The count **69** is hardcoded instead of `WILAYAS.length` in
`shared/pilot.ts:51`, `core/settings.ts:437`, `core/modules/admin.ts:283/455/472`, `delivery.ts:158/162`,
`landing.ts:1252/1525`, `montage.ts:32/39`, couriers `ecotrack.ts:256`, `elogistia.ts:182`, `noest.ts:218`,
`procolis.ts:80`, `zr.ts:142/973`, `web/pages/livraison/Phone.tsx:471`.

---

## 10. Unused code (for C-02)

**Tool.** Knip 5.62.0 with TypeScript 5.9.3, installed in a temporary folder outside the repo (it is not a project
dependency). Run from the repo root:
`node <tmp>/node_modules/knip/bin/knip.js --no-progress --include files,exports,types,dependencies --no-exit-code`.
(`npx knip` fails on Node 26: npx picks a TypeScript without `getDefaultLibFilePath`.)
Raw result: 35 unused files, 7 unused dependencies, 2 unused devDependencies, 691 unused exports, 441 unused exported
types. Each was then checked against every tracked file (`git grep` / word search, `docs/` excluded) for dynamic
imports, workers, config, the extension manifest, mobile and CI workflows.

### 10.1 Files — none confirmed unused
All 35 are false positives; **do not delete**:

| Files | Really used by |
|---|---|
| `apps/extension/*.js` (15 files), `apps/extension/test/*.test.mjs` | `apps/extension/manifest.json`, `popup.html`, `adspanel.html`, `background.js` imports, `apps/extension/package.json` test script |
| `mobile/www/build.js`, `door.js`, `splash.js`, `mobile/scripts/app-key.mjs` | `mobile/www/index.html`, `offline.html`, `.github/workflows/mobile.yml` (and never touched by the autopilot) |
| `scripts/live-check.mjs` | `.github/workflows/deploy.yml` |
| `apps/server/src/migrate.ts`, `mailcheck.ts` | `apps/server/package.json` `migrate`/`seed`, `deploy/install.sh`, `deploy/set-email.sh` |
| `apps/web/public/sw.js` | service worker registered by `web/lib/door.ts:162` (`/sw.js?door=1`), served by `server/api.ts` (`web/layout/Bell.tsx` only names it in a comment) |
| `apps/web/src/lib/noDemo.ts`, `lib/jsx/jsx-runtime.ts`, `jsx-dev-runtime.ts` | aliases in `apps/web/vite.config.ts` |
| `apps/web/explainers/kit/iso-kit.mjs`, `explainers/dellal-learns/build.mjs` | explainer build scripts, run by hand (`node apps/web/explainers/dellal-learns/build.mjs`, see its header) |
| `media/aide/installer-extension-whatsapp/*.cjs` | help-video scripts documented in their README |
| `.agents/skills/setup-ts-deep-modules/dependency-cruiser.config.cjs` | agent skill tooling |

### 10.2 Dependencies (`apps/web/package.json`)
No import found in `apps/web` for: `@capacitor/android`, `@capacitor/core`, `@capacitor/ios` (legacy wrapper, see
system-map §6; the phone app is `mobile/`), `@tanstack/react-table`, `@tanstack/react-virtual`, `idb-keyval`,
`bcryptjs` (core has its own `bcryptjs`). `@types/bcryptjs` is unused in `apps/server` and `apps/web`.
**Before removing in C-02:** run `npm run build` *and* the artifact build (`vite build --mode artifact`, which bundles
core into the browser) and check `apps/web/capacitor.config.json` is not used by any workflow; the lockfile change
goes in its own commit.
**C-02b (30 Nov 2026): all removed** from `apps/web` (plus `@capacitor/cli`, the `cap:sync` script and the legacy
`apps/web/capacitor.config.json`, used by no workflow: `mobile.yml` runs `cap sync` in `mobile/`) and `@types/bcryptjs`
from `apps/server`; `packages/core` keeps its own `bcryptjs` + types (still bundled in the artifact build). Lockfile in
its own commit. Left for the owner: `mobile/PROGRESS.md` still says `@capacitor/core` stays in the website (the
autopilot does not push to `mobile/`).

### 10.3 Exports with no reference anywhere (36) — candidates for C-02
The name appears nowhere else in the repo and only once (its declaration) in its own file:

**C-02 (30 Nov 2026): 32 removed**, rechecked first with `git grep -w` on `origin/main` (still one reference each), plus
the imports they left unused (`SettingsMap` in `admin.ts`, `useMemo`/`useSession` in `web/lib/rights.ts`, `i18n` in
`web/pages/dashboard/util.tsx`, `assertPublicAddress` in `couriers/util.ts`). `assertPublicUrl` was removed after
checking the « API personnalisée » path: `couriers/custom.ts` calls only `http()`, which sends every request through
`publicFetch` (public IPs checked on connect, `publicOnly` = no redirects). **Kept on purpose:** the test hooks
`_cuts`, `_watch`, `_roads` and `setSmartScorer` (seams for tests / the « Smart » scorer, not dead logic).
The dependencies of §10.2 are a separate batch (C-02b).

| Kind | Place |
|---|---|
| value | `server/cuts.ts:104` `_cuts`, `web/lib/watch.ts:198` `_watch`, `web/lib/roads.ts:77` `_roads` (test hooks with no test; intentional hooks, confirm before deleting) |
| value | `core/mcp-server.ts:43` `MCP_KNOWN_HOSTS`, `core/modules/assign.ts:702` `setSmartScorer` (a hook, confirm before deleting), `core/modules/clientscore.ts:21` `CLIENT_BASE`, `core/couriers/util.ts:99` `assertPublicUrl`, `core/modules/guide.ts:144` `EMPTY_GUIDE`, `:463` `guideIds`, `core/modules/catalog.ts:82` `OPTION_SEP`, `core/modules/agencyscope.ts:187` `whereSql` |
| value | `web/layout/Accounts.tsx:252` `SwitchStoreModal`, `web/lib/backend.ts:36` `isNetworkError`, `web/lib/tryLink.ts:40` `tryLinkHash`, `web/lib/rights.ts:37` `useRight`, `web/lib/seller.ts:22` `getSeller`, `web/ui/kit.tsx:197` `StatusSelect`, `web/pages/suivi/index.tsx:1307` `TreatModal`, `web/pages/landing/index.tsx:37` `useStore`, `web/ui/ColumnMenu.tsx:335` `useColumnOrder`, `web/pages/dashboard/util.tsx:50` `rangeLabel`, `:75` `timeTone`, `web/pages/confirmation/shared.ts:45` `ROW_CHOICES`, `:50` `BULK_CHOICES`, `web/pages/depot/guide.tsx:222` `guideIsEmpty`, `web/pages/createur/mix.ts:298` `pieceLength` |
| type | `core/modules/admin.ts:692` `PayrollResult`, `:693` `ShopSettings`, `core/modules/notify.ts:898` `NotifySettingsView`, `core/modules/guide.ts:141` `GuideInputT`, `core/modules/partners.ts:168` `PartnerView`, `core/modules/agencystats.ts:62` `Rated`, `core/modules/customers.ts:103` `ImportCustomerRow`, `core/modules/landinggroups.ts:230` `LandingGroupRow`, `web/pages/caisse/paieParts.tsx:15` `PayPlan`, `web/pages/depot/stockui.tsx:13` `ProductT` |

`core/couriers/util.ts:99` `assertPublicUrl` is a security helper (blocks private URLs): before deleting it, C-02 must
confirm the « API personnalisée » path is still protected (e.g. by `publicFetch` in `core/publicfetch.ts`), or the
finding becomes a Phase 1 security row instead.

### 10.4 The other exports — not dead code
- **752 exports used only inside their own file** (core 581, web 145, server 25, scripts 1): the code is used, only the
  `export` keyword is unneeded. Low value; leave unless a module is being reworked.
- **344 exports whose name appears in another file**: Knip found no import, but the name is used elsewhere (RPC names,
  string lookups, tests, same-named locals). Treated as used.
