# Pilotix — Engineering Roadmap

Goal: protect merchants, make stock and COD money exactly right, and keep improving Pilotix through small, safe releases.

- Rules for doing the work: [AGENTS.md](../AGENTS.md)
- How a change goes live: [CLAUDE.md](../CLAUDE.md)

Run by the autopilot: [docs/autopilot/RUNNER.md](autopilot/RUNNER.md) · progress in [LEDGER.md](autopilot/LEDGER.md) · your decisions in [DECISIONS.md](autopilot/DECISIONS.md) · all of it in plain words, with the questions to answer, on the owner's [« Development Pilotix » page](https://claude.ai/artifact/RdDSawiyoC64jwvpbgjz6g) (updated every hour from this plan, see [RUNNER.md §10](autopilot/RUNNER.md#10-the-development-pilotix-page)).

Status: **not started.** All baselines are *Unmeasured* until Phase 0 is complete. No delivery date is set before discovery.

---

## Owner decisions

| Decision | Value | Status |
|---|---|---|
| Max restore time (RTO) | **2 hours** | ✅ Set |
| Max data loss (RPO) | **15 minutes** | ✅ Set |
| Time split: plan / merchant requests & fixes | **70 / 30**, reviewed after Phase 0 | ✅ Set |
| High-risk reviewer | Different AI model from the builder, or the owner | ✅ Set |
| Cost / time cap per autonomous run | Nonstop: a run every 30 min, 24/7, max 90 min of work per run (D1, 28 Nov 2026) | ✅ Set |
| Thresholds for the 8 weekly indicators | Per shop, Monday–Sunday, against the 4 weeks before: confirmation −10 pts, delivery −8 pts, returns +8 pts, order→confirmation time +50 %, API p95 > 500 ms 2 days, errors > 1 %/day, courier sync > 60 min, failed jobs > 20/day or 3 in a row (D17 answer A, 2 Dec 2026; full definitions in DECISIONS.md D17) | ✅ Set |
| Legal advice on Algerian privacy (Law 18-07) | Privacy rows deferred for now; security and access-control work goes ahead (D4, 28 Nov 2026) | ⏸ Deferred |
| Protect `main` (PR + required review) instead of direct push | Keep direct push to `main` after checks + review, as CLAUDE.md says (D5, 28 Nov 2026) | ✅ Set |
| The 15 system-design ideas (scale and stay up) | All 15 in the plan as the [Systems track](#systems-track--the-15-ideas-no-ai-inside), plain systems with **no AI inside** (owner, 1 Dec 2026) | ✅ Set |
| How to reach the 15-minute data-loss limit | WAL copied off the server every 5 min to Backblaze + the nightly full copy, no new server (D16 answer A, 1 Dec 2026) | ✅ Set |
| Close a security hole during the day without a deploy | A « Pilotix shield » in the control room: switch off one route in 1 minute, no restart, until the 00:00 fix (Phase 1 item 7, ledger P1-00; owner, 1 Dec 2026) | ✅ Set |
| Error tracking: Sentry or Doctor | Doctor, made better than Sentry inside idea 15 (S-15): errors kept 30 days with the live version, private source maps, last steps, « Copier pour Claude »; no customer data leaves Pilotix's server (owner, 1 Dec 2026) | ✅ Set |

---

## Phase 0 — Safety net and discovery

**Why first:** every later change is risky without a way back and a map of what exists.

1. **Read-only discovery.** Produce `docs/system-map.md`: apps (`server`, `web`, `extension`, `wa-extension`), packages (`core`, `shared`), `mobile/` (Capacitor/Android), database, migrations, jobs, API routes, identity and roles, feature flags, courier integrations, CI and environments, runtime versions. List where each business rule lives and every place it's duplicated. Reuse `docs/AUDIT_2026-10.md` and `docs/LEGACY_INVENTORY.md` where still accurate.
2. **Baseline.** Record the commit, setup commands, build/type errors, existing tests and failures, and the slowest critical pages/APIs.
3. **Issue register** `docs/issues.md`: ranked critical / high / medium / low, each with file, impact and proposed fix.
4. **Staging.** Isolated, staging-only credentials, synthetic or approved sanitized data. Confirm no secrets in code, logs or fixtures.
5. **Restore rehearsal.** Restore a backup into an isolated database, compare record counts and key relationships, start the app, run a smoke test.
   - Must restore service in **< 2 hours (RTO)** with **≤ 15 minutes data loss (RPO)**.
   - Measure elapsed restore time, and the gap between the simulated incident time and the newest recoverable committed data.
   - If either target is missed: assign remediation; the recovery gate **stays failed** until a repeat rehearsal passes.
   - Write a rollback runbook and list migrations that need forward recovery.
6. **Essential alerts** (before changing anything): error-rate spike, failed jobs, stalled courier sync, database unavailable.
   - Each alert has a numeric threshold or explicit failure condition, time window, owner, delivery destination and response runbook.
   - Test delivery in staging and record the result. Owner approves production alert config. Production coverage confirmed before phased releases begin.
7. **Minimum CI**: reproducible install, lint, typecheck, build, existing tests, plus one order journey (create + confirm, check saved state). Track existing CI failures with severity, owner and recovery action — keep them visible.
8. **Capture current critical screens and behavior** before any deeper refactor.
9. **Fill in** the canonical owners table and missing commands in `AGENTS.md`.

Exit — all MUST exist:
- [ ] Commit-pinned system map and baseline checks
- [ ] Ranked issue register
- [ ] Staging smoke test
- [ ] Restore record meeting RTO/RPO
- [ ] Alert delivery evidence
- [ ] CI blocking a change that breaks the order journey
- [ ] Forecast for Phases 1–4 based on what was found

---

## Phase 1 — Tenant isolation and feature access

**Why:** a cross-tenant data leak is the one bug that can destroy merchant trust overnight.

1. **Access matrix** `docs/access-matrix.md`: tenant × role × feature × action × surface, from the verified inventory. Every discovered role and scope (owner/admin, Boutique, Agence, Utilisateurs and operational roles). Surfaces: menu and action visibility, direct routes, APIs, exports, files, jobs, reports, notifications, mobile. Unverified surfaces listed explicitly.
2. **Server enforcement**: permissions and feature state checked on the server. Unknown or revoked access = deny. Cached grants invalidated when a role, permission or feature assignment changes.
3. **Tests**: authorized access, denied access, revocation, agency boundaries, and tenant A denied on every inventoried route for tenant B's resources.
4. **Feature registry**: stable IDs, owner, lifecycle state, dependent views, permissions, APIs, jobs and integrations.
   **Scan stays on for every real shop.** The Scan test below runs only on a synthetic test tenant on local staging — it checks the on/off switch works; it never changes a real tenant.
   **Scan test:** disable Scan for one tenant → direct access denied, stale grants revoked, in-flight work that uses Scan handled, other tenants unaffected, authorized history still readable; re-enable restores access. Same checklist for activation, change, deprecation, retirement.
5. **Security quick wins**: session expiry, secrets, webhook authenticity, upload validation, public checkout rate limits.
6. **Privacy** _(deferred — D4, 28 Nov 2026)_: inventory access to customer phone numbers and addresses, audit sensitive exports, define retention / export / deletion with the owner — after local legal advice.
7. **Pilotix shield** _(owner, 1 Dec 2026 — ledger P1-00, already written; P0-10 expands the other items from P1-04)_: switch off one dangerous route of the server in 1 minute from the control room, with no deploy and no restart, until the real fix goes live at 00:00. « Surveiller » (count only) before « Bloquer » (503), an end time of 24 h at most, both doors covered, never `/api/health`, the Pilotix team's login or the shield pages. The idea of Shirudo's temporary shields, as a plain system with no AI inside.
8. **Trap alarm** _(owner, 1 Dec 2026 — ledger P1-01, already written)_: one fake API key and one fake API address hidden in the web app, the extension and the phone app; anyone who uses them is taking the app apart, so the journal and Doctor raise an alarm with their address. The useful part of BLA's « poison », without scrambling the code (the Chrome Web Store forbids obfuscation).
9. **Package guard** _(owner, 1 Dec 2026 — ledger P1-02, already written)_: a new package must exist under its exact name, be 30 days old with many downloads and no install script; no version younger than 7 days (npm `min-release-age`, Dependabot cooldown); `npm audit signatures`; no secret during installs. Any doubt: dropped, never a question for the owner (AGENTS.md §3.11). Security fixes are never delayed.
10. **Security exam** _(owner, 1 Dec 2026 — ledger P1-03, already written)_: the 27 points of the checklist video as automatic checks, the full exam every night on a test copy, 2–3 quick checks per build, about 20 read-only checks on pilotix.online, a score in Doctor (« 27 known checks passed — not a guarantee »), alerts only for real reds; it reads Phase 1's own tests instead of repeating them.
11. **« Mot de passe oublié », the rest** _(owner, 2 Dec 2026, from the reels check — ledger R-01)_: an e-mail « votre mot de passe a été changé » after every change (link, Mon profil or an administrator), with the time and « ce n'était pas vous ? »; the reset page checks the link first and says « lien plus valable » instead of showing the form; the « oublié » answer comes before any account is looked up, so its time never depends on the e-mail. A plain system with no AI inside.
12. **From the 105-topics check** _(owner, 2 Dec 2026 — ledger R-06, R-11)_: a second login step (6-digit code, backup codes) for shop admins and sellers, optional first, the owner decides which roles must use it; and a written routine for replacing every secret with no cut, rehearsed on local staging, with a reminder every 6 months.

Exit:
- [ ] Role and surface matrix
- [ ] Automated cross-tenant denial + permitted-access tests in CI
- [x] Scan lifecycle evidence (P1-08: `core/src/test/platform.test.ts` « Scan switch »)
- [ ] Remediation register; zero unresolved critical security findings; no material gap in critical access coverage
- [ ] A shield blocks a chosen route on both doors within 10 s, with no restart, and lifts itself at its end time
- [ ] A call with the trap's fake key raises a Doctor alert; normal use raises none
- [ ] A made-up package name and a version published today both fail the build
- [ ] The nightly security exam shows its score in Doctor; a planted fake key fails the build
- [ ] A password change sends one notice e-mail; a dead reset link never shows the form; « oublié » answers in the same time for a real and a fake e-mail

---

## Phase 2 — Orders, stock and money

**Why:** wrong stock and wrong money are what merchants feel every day.

1. **Capture current behavior first.** Trace real order states, courier mappings, retries, historical rules and merchant-approved workflows. Preserve verified states even if they differ from the ideal flow.
2. **Order transition table** (server-side): actor, scope, preconditions, timestamps, audit event, side effects, idempotency. Covers Nouvelles, En cours, Confirmées, En préparation, En dispatch, Dispatchées, En livraison, Livrées, Retours, Échanges, cancellations and suspected fake orders.
3. **Stock**: verify when stock is reserved, released and eligible for resale. Atomic changes, duplicate protection, safe concurrency, reconciliation from stock movements to totals.
4. **Money**: fees, commissions, salaries, courier charges and COD settlement in one deterministic domain module. Integer minor units or fixed-precision decimals, explicit currency and rounding, preserved historical rules. Reconcile orders → cash collected → payouts by tenant and period.
5. **Couriers** (ZR Express, Yalidine, others found): provider adapters, explicit status and wilaya/commune mappings, authenticated updates, idempotency, bounded retries. Track delayed, duplicate and failed messages; reconcile uncertain outcomes. A retried state change never duplicates a stock or money effect.
6. **Historical mismatches**: see AGENTS.md §6 — report per tenant, owner approves each correction, dated traceable adjustment entries, originals preserved, no double application.

Exit:
- [ ] Full synthetic order: Boutique → Confirmation → Dépôt → Livraison → Finance → Statistiques
- [ ] Same with cancellation, return, exchange, concurrent updates and replay
- [ ] Stock and ledger balances reconcile **exactly** after documented rounding
- [ ] Persisted state, event counts, balances and role checks attached

---

## Phase 3 — Make the safeguards permanent

**Why:** locks in Phases 1–2 so the fixes don't decay as features keep shipping.

1. **Critical suite (5–10 journeys) in CI**: create → confirm → stock reserved; dispatch → courier update; delivery → COD settlement; cancellation; return or exchange; denied access; Scan disabled.
2. **Change-type checks**: unit/integration for changed rules; contract checks for changed APIs and payloads; **Android smoke test for any change touching an API Android uses**; migration + recovery checks for migrations; visual checks for changed screens; pre-existing data and older clients tested when contracts change.
3. **Candidate protection**: CI passes on the exact commit; dependency and secret scanning; registry and policy validation; migration validation. Quarantined checks have an owner, expiry and equivalent evidence for critical paths.
4. **Decide on protected `main`** (owner decision): PR + required review vs the current direct-push flow in CLAUDE.md.
5. **Hotfix lane**: urgent defects jump the queue, but still get a regression test, the same reviewer as their change type, and owner-controlled release. A risky change needs a tested flag rollback or tested candidate rollback first.
6. **From the 105-topics check** _(owner, 2 Dec 2026 — ledger R-07, R-09, R-10)_: old phone apps keep working (APIs the app uses only grow, the app sends its build number, the previous build is tested against the new server, a minimum build with the app's own update screen); 5 journeys clicked in a real browser at phone and computer sizes in CI; an automatic accessibility pass on those pages, warnings first.

Exit:
- [x] Required checks block a deliberately broken critical journey (P3-01: `scripts/critical-journeys-test.mjs`)
- [x] Rollback rehearsed in staging; documented when app rollback suffices vs forward fix (P3-06: `scripts/rollback-rehearsal.sh`, [rollback.md](rollback.md))

---

## Phase 4 — Performance where merchants feel it

**Why:** speed matters, but only after correctness. Fix measured bottlenecks, not guesses.

1. Profile Confirmation, Dépôt lists, Statistiques and ordinary internal APIs with realistic data volumes, concurrent roles, cache state and Algerian network conditions. Pin commits, dependencies, datasets and workload; repeat runs; keep raw results.
2. Test Android critical flows on low-end hardware and constrained connections.
3. Inspect query plans and N+1 patterns; benchmark each fix against the measured bottleneck.
4. Re-verify access control and financial correctness after every optimization. An independent reviewer repeats consequential benchmarks.
5. **From the reels check** _(owner, 2 Dec 2026 — ledger R-03 … R-05)_: grey boxes in the shape of the rows while Commandes, Confirmation, Suivi, Dépôt and Accueil load (skeleton), instead of an empty screen; the two one-shot big lists (Dépôt › Étiquettes up to 3,000 orders, Confirmation up to 1,000) measured on big data and loaded in parts only if slow; « the 20 after this one » pages (cursor) designed now and built only if a far page is measured slow and the owner says yes.
6. **Load test** _(owner, 2 Dec 2026, from the 105-topics check — ledger R-08)_: on local staging only, never on the live site: agents and landing-page customers played at 100, 500 and 1 000 at once; what slows and what breaks first recorded; each limit is its own change.

| Metric | Target |
|---|---|
| Ordinary API p95 | < 200 ms for a defined endpoint mix and workload |
| Public web LCP | < 2.5 s under the agreed mobile profile (field p75 when available; lab results labelled) |
| N+1 / duplicate requests in critical paths | 0, counts recorded before and after |
| Android | Device, network, startup, navigation, offline recovery recorded |

Exit:
- [ ] Baseline vs candidate with sample size, variability, absolute deltas, regressions and missed targets
- [ ] Remaining actions have an owner

---

## Phase 5 — Growth and technology decisions (only with a measured need)

**Why last:** these are investments, not fixes.

- **Keep the verified stack by default** (dashboard, backend, Capacitor/Android). Change it only with a measured problem, a tested benefit and a rollback path.
- **Next.js** only for selected public storefronts/landing pages with a measured SEO or performance need; reuse the backend; reversible route change; independent verification.
- **Languages & infra**: strict TypeScript for new packages and shared contracts, SQL for data access, shared CSS for design primitives. Redis, queues, Rust, Go or new services only for proven bottlenecks after simpler options fail. Record accepted / deferred / rejected with measurements.
- **Pilotix Doctor**: deterministic counters for errors, courier sync delay, queue backlog, failed jobs — with scope, timestamp, threshold and source. Internal view only when it has a clear operational use. No sensitive merchant data.
- **Watching the bill** _(owner, 2 Dec 2026, from the 105-topics check — ledger R-12)_: one Doctor page with the month's cost per line (server, AI, Cloudflare, Backblaze, messages), the cost per active shop, and an alert when a line jumps.
- **A cheaper model for Dellal? Measure only** _(owner, 2 Dec 2026, from the Amazon Ergo reel — ledger R-13)_: 200 past conversations with every name, phone and address made up, replayed on local staging through today's model and through Amazon Ergo (text only: photos stay as they are); quality in Darija, cost and time compared; nothing changes for merchants without a new decision.

---

## Systems track — the 15 ideas, no AI inside

**Why:** the owner's list of what an app needs to hold thousands of users and stay up (1 Dec 2026). Each idea is one
`S` row of the [ledger](autopilot/LEDGER.md); the row number is the idea's number (S-07 = idea 7, replication).

Rules for every S row:
- **No AI inside.** Plain code with fixed rules and numbers: counters, limits, queues, copies, tests. No AI model is
  called and nothing is decided by AI (AGENTS.md §3.10). Pilotix's own AI features (Dellal, Pilot AI…) are not part of
  this track and stay as they are.
- **Measure first** (AGENTS.md §3.9). A row that adds a tool, a process or a server shows the measured problem, the
  tested benefit and the rollback. Rows marked « design only » write the design and its trigger now and build nothing
  until the trigger is measured and the owner says yes (a decision).
- **One place.** S-04 *is* Phase 1's « public checkout rate limits », S-12 *is* Phase 2's idempotency, S-07a *is* the
  remediation P0-06 asks for when the rehearsal misses RTO/RPO, S-15 builds on P0-07 and is Phase 5's « Pilotix Doctor »
  line: P0-10 points the phase rows at them instead of writing them twice.

| # | Idea | Pilotix today (code check, 1 Dec 2026) | What gets built (no AI) | When · row |
|---|---|---|---|---|
| 1 | Load balancing | One server copy behind Caddy | Caddy shares requests between the copies of S-05; health checks take a bad copy out in seconds. Two machines only with a decision | Phase 5 · S-01 |
| 2 | CDN | Cloudflare in front; app files and photos kept a year | Hit ratio and landing-page load measured (LCP < 2.5 s); videos and product photos through the cache; « only Cloudflare reaches the site » when the backup door allows it | Phase 4 · S-02 |
| 3 | Caching | Small memory caches (sessions, shops 15 s, settings 15 s, dashboard 20 s) | Hits and misses counted; with 2+ copies a change clears every copy; money and stock never read from a cache | Phase 4 · S-03 |
| 4 | Rate limiting | Logins, AI assistants and photo uploads only; a burst of orders only raises the fake score | Hard limits (429) on the order form, public pages, webhooks, sign-ups and the app's own actions, counted in Redis; the Cloudflare rule written for the owner | Phase 1 · S-04 |
| 5 | Horizontal scaling | One copy; login counters, Doctor and live updates sit in its memory | Shared state in Redis, Socket.IO Redis adapter, 2 copies passing every journey on staging; live only when its trigger is measured | Phase 5 · S-05 |
| 6 | Indexing | 254 indexes (phone, name, tracking, statuses…) | The 20 slowest queries measured on big synthetic data; missing indexes added (new database step), unused ones listed; a test against full scans | Phase 4 · S-06 |
| 7 | Replication | A nightly copy, sent off the server to Backblaze since 1 Dec 2026 (D7); no live copy | The database's changes (WAL) copied off the server every 5 min + a nightly full copy; restore to any minute rehearsed (RPO 15 min, RTO 2 h); a live second copy if D16 says so | Phase 0 · S-07a, S-07b |
| 8 | Sharding | One database; every row has `shop_id` (row level security); order history split by month | Design only: groups of shops on more databases by `shop_id`; trigger set from measured size and writes | Phase 5 · S-08 |
| 9 | Consistent hashing | None (needed only with sharding) | Design only, inside S-08: a shop → database list, or a hash ring that moves about 1/N of the shops | Phase 5 · S-09 |
| 10 | Eventual consistency | Dashboard ≤ 20 s, courier statuses 5 min, fake-order network 30 min, ads once a night; orders exact | Every late number listed with its delay and shown « à jour il y a … »; a test that money, stock and statuses are never read late; nightly match checks | Phase 4 · S-10 |
| 11 | Message queues | BullMQ + Redis, 36 jobs, inside the website's own program; webhooks worked in the request's background | Jobs in their own `worker` process (same code); webhooks saved first, then worked from the queue with retries; failed jobs kept with their reason; every e-mail (reset links, invitations, checks) sent from the queue with retries, a failed one shown in Doctor (owner, 2 Dec 2026 — R-02) | Phase 2 · S-11 |
| 12 | Idempotency | Meta messages taken once, store orders unique, same phone + product in 24 h flagged, orders carry a version | A replay test for every outside door and every stock or money action: twice in = one effect; each gap fixed as its own change | Phase 2 · S-12 |
| 13 | Microservices | One app (web, server, jobs) | Keep one app: module borders written down, a test that a module never writes another module's tables; a separate service only for a measured need, with a decision | Phase 5 · S-13 |
| 14 | Circuit breakers | 25 s time limit, one retry on 429; no breaker | One breaker per outside service: after repeated failures calls stop for a while, screens say so, then one test call | Phase 2 · S-14 |
| 15 | Observability | Doctor (machine, database, jobs, errors for 24 h, kept in memory); watcher every 5 min from GitHub | Counters and errors kept across restarts; API p95 and error rate per day; one request id per request in the logs; thresholds for backlog and sync delay; P0-07's alerts; **Doctor better than Sentry** (owner, 1 Dec 2026): errors kept 30 days with the live version, « new since the deploy » and « came back » alerts, real file and line from private source maps, the last steps before the error, a « Copier pour Claude » button — all on Pilotix's own server | Phase 0 · S-15 |

---

## Release standard

### 6 hard gates — each Pass / Fail / Unverified

| # | Gate | Proven by |
|---|---|---|
| 1 | Tenant and role isolation verified across inventoried critical surfaces | Access-matrix + cross-tenant tests in CI |
| 2 | Stock and finance reconcile in representative scenarios | Reconciliation report + journey tests |
| 3 | Restore meets RTO/RPO, basic alerts verified, rollback rehearsed | Restore record, alert delivery, rollback rehearsal |
| 4 | Required CI checks pass on the exact candidate commit | CI run link |
| 5 | No unresolved critical security, data-integrity or product defect | Issue register |
| 6 | Critical journeys pass with design and workflow parity | Critical suite + screenshots |

**Fail or Unverified blocks readiness.** All six must pass before the plan recommends release. Production release still needs the owner's yes (CLAUDE.md).

### 8 weekly indicators

| Business | Technical |
|---|---|
| Confirmation rate | API p95 latency |
| Delivery rate | Error rate |
| Return rate | Courier sync delay |
| Order → confirmation time | Failed jobs per day |

Each has a written numerator, denominator, population and time window (DECISIONS.md D17, answer A, 2 Dec 2026). Record baseline, latest and trend; the thresholds are in « Owner decisions ».

---

## Team

| Role | Who | Does |
|---|---|---|
| Owner | You | Priorities, business rules, production actions |
| Builder | Main agent session | Implements one scoped branch, records decisions, produces tests and evidence |
| Tester | Separate agent session | Acceptance checks, regressions, invalid states, cross-module behavior |
| Guardian | Agent + owner | Tenant scope, permissions, security, privacy |
| Money & data | Agent + owner | Stock, settlements, schema changes, recovery, reconciliation |
| Auditor | **Different AI model from the builder, or the owner** | Reviews and reruns checks on every change touching money, permissions or migrations; verifies final release evidence |

- Assign owner and reviewer before work begins. The builder can never audit its own change.
- No auditor available for a high-risk change → hold it, continue independent work.
- Each work item carries scope, affected contracts, baseline, checks, artifacts, rollback and stop criteria. Each run has a time or cost cap and resumes from a durable checkpoint.

## Weekly checkpoint — `docs/weekly/YYYY-MM-DD.md`

- Shipped (commits)
- Gate status (6)
- Indicators (8): baseline / latest / trend
- Next work
- Blocked + decision needed from owner

## Starter skills (add more only after a task repeats 3 times)

| # | Skill | Purpose |
|---|---|---|
| 01 | `pilotix-discovery` | System map, baseline, ranked findings |
| 02 | `pilotix-change` | Map affected surfaces, scope the fix, verify evidence, prepare rollback |
| 03 | `pilotix-permissions` | Tenant, role, feature and server enforcement |
| 04 | `pilotix-orders-stock` | Transitions, inventory effects, replays, reconciliation |
| 05 | `pilotix-finance` | Precision, formulas, balances, history |
| 06 | `pilotix-couriers` | Mappings, retries, reconciliation |
| 07 | `pilotix-testing` | Fixtures and targeted suite coverage |
| 08 | `pilotix-release` | Gates, staging, rollback, owner sign-off |

## First work package

In order: read-only discovery → pinned baseline and ranked issue register → isolated restore rehearsal → essential alerts → minimum CI and the first order regression. Then forecast the next phases from what was found.
