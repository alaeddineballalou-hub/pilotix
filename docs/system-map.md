# Pilotix — system map

Read-only discovery for ledger task **P0-01**, done at `origin/main` 8276ec4c on 28 Nov 2026. Nothing was run against
production. Line numbers are approximate (`~L`). Later tasks (P0-03 issues, P0-04 owners) build on this file, so fix it
when the code moves.

Older references, kept as they are: [AUDIT_2026-10.md](AUDIT_2026-10.md) (the October fixes),
[LEGACY_INVENTORY.md](LEGACY_INVENTORY.md) (pages, roles and statuses of the original app; still the best list of
statuses and roles), [MULTI_STORE.md](MULTI_STORE.md), [BUILD.md](BUILD.md).

---

## 1. Repository at a glance

| Part | Path | What it is |
|---|---|---|
| Shared | `packages/shared` | Pure TypeScript with no runtime dependencies: roles, statuses, rights, features and plans, pay and plan math, geography, the couriers list. Used by core, server and web. |
| Core | `packages/core` | All the business logic: raw SQL on Postgres (no ORM, zod validation), about 130 modules, 141 shop steps, the platform schema, courier adapters, 218 test files. |
| Server | `apps/server` | NestJS 11 on Fastify: 3 controllers, BullMQ jobs, Socket.IO at `/live`. Thin: it calls core actions. |
| Web | `apps/web` | React 18 and Vite 5, a custom router, TanStack Query/Table. One app for shops, agencies, marketers and the platform control room. |
| Extension | `apps/extension` | Chrome/Edge MV3 extension with no build step: AI Spy on the Facebook Ad Library, the WhatsApp Web helpers, numbers inside Ads Manager. It works only through the user's logged-in Pilotix tab. **There is no separate `wa-extension`** (the ROADMAP names one): the WhatsApp features live here. |
| Phone app | `mobile/` | Capacitor 8 shell (`com.pilotix.app`) that loads the live site. Native push (FCM), self-update, WhatsApp share. |
| Deploy | `deploy/` | Production compose file, Caddy, install, update and backup scripts. |
| Scripts | `scripts/` | The smoke test and end-to-end suites used by CI, courier probes, the live check. |

**Runtime versions:** Node 22 everywhere (ledger P3-04): `.nvmrc` holds it, `engines` `22.x`, CI and the Docker images (`node:22-alpine`) the same, kept so by `core/src/test/nodeversion.test.ts`; Postgres
16; Redis 7; Caddy 2; TypeScript 5.9; NestJS 11; Fastify 5.12 (pinned by `overrides`); React 18; Vite 5;
Capacitor 8 in `mobile/` (7 in the legacy `apps/web` wrapper).

**Scripts.** Root (`package.json`): `build`, `test` (builds shared and core, then runs the core tests), `typecheck`
(server and web), `dev:server`, `dev:web`, `db:migrate`, `db:seed`. Server: `migrate`, `seed`, `seed:demo` (refused in
production unless `ALLOW_DEMO_SEED=1`). **The server has no `test` script, the web app has no tests, and there is no
lint script.**

## 2. Server (`apps/server/src`)

- **Entry**, `main.ts`: AppModule = `CoreModule, LiveModule, ApiModule, McpModule, JobsModule`. It sets the global
  prefix `api`, CORS, the raw body, per-route body limits (Fastify `onRoute`) and octet-stream and image parsers.
- **Controllers** (there are no per-feature route files):
  - `api.ts` (`ApiController`, about 2500 lines):
    - `auth/*`: login, phone, social, pick, switch, door, signup, forgot, reset, verify, add or delete a store, logout.
    - **`POST rpc/:name` runs one core action.** Most of the product goes through this route.
    - Shop domains: `shop/domain*`, `domain-check` and others.
    - Landing pages: `lp/*`, `s/:store/:slug`, `site/book`.
    - Media upload: `cm/video/:id/:key`.
    - Webhooks: `hooks/orders/:channel`, `hooks/courier/:companyId`, `hooks/meta*`, `hooks/sms`, `hooks/tiktok`,
      `hooks/cron`, `push/ack/:code`.
    - OAuth callbacks for Meta and TikTok.
    - Most routes also exist under `s/:shop/...`.
  - `platform.ts` (`PlatformController`, prefix `platform`): the staff control room. Routes: `auth/login|totp|code`,
    `rpc/:name` (the `p.*` actions), doctor, turnstile, otp, `backup/:action`, `couriers/test|check|checkAll|watch`.
  - `mcp.ts` (`McpController`): links an AI assistant to a user account (OAuth-style `mcp/*` routes).
- **Auth.** Shops use a JWT (`JWT_SECRET`, 12 h by default) sent as a Bearer token.
  - `AuthGuard` (`api.ts` ~L137) rejects staff, picker and impersonation tokens, revoked jti, archived shops, inactive
    profiles and a stale `token_version`. It caches its answer for 30 s.
  - `@Public()` skips that guard on **73 routes in `api.ts`, 9 in `mcp.ts` and 3 in `platform.ts`**. These routes
    rely on URL keys, tokens, tickets or random file names instead. Example: `hooks/courier` passes the key on to the
    core action `delivery.hookAuth`, and the key is checked in `modules/delivery.ts`, not in the route.
  - `PlatformGuard` (`platform.ts` ~L42) checks the staff JWT plus a TOTP or e-mail code. `PLATFORM_TWO_STEP=off` turns
    the second step off in an emergency.
- **Live updates**: Socket.IO at `/live` (`live.ts`), which rechecks sockets every 60 s.
- **Config**, `config.ts`: in production the server refuses to start when `DATABASE_URL` or `JWT_SECRET` is missing,
  or when the secret is the example value or too short. Environment variables read (names only):
  - Server and database: `NODE_ENV PORT DATABASE_URL DB_POOL_MAX DB_PUBLIC_POOL_MAX DB_PUBLIC_WAIT_MS DB_CONN_MAX_USES
    DB_CONN_MAX_SECONDS`.
  - Jobs and sessions: `JOB_SHOPS_PARALLEL JOB_SLEEP_DAYS REDIS_URL PROCESS_ROLE JWT_SECRET JWT_SECRET_OLD JWT_SECRET_OLD_UNTIL JWT_EXPIRES`.
  - Network and files: `CORS_ORIGINS TRUST_PROXY BACKUPS_DIR PUBLIC_IP PLATFORM_TWO_STEP PUBLIC_URL MEDIA_DIR
    LANDING_URL LANDING_CHECK_VIA`.
  - Outside services: `GITHUB_TOKEN FIREBASE_SERVICE_ACCOUNT(_B64) PLAY_INTEGRITY_MODE PLAY_INTEGRITY_CERTS SMTP_HOST SMTP_PORT SMTP_USER SMTP_PASS MAIL_FROM`.
  - Other: `DATA_KEY DATA_KEY_OLD APP_VERSION GIT_SHA BOARD_CACHE_MS`.
  - Seeding only: `SEED_ADMIN_EMAIL SEED_ADMIN_PASSWORD ALLOW_DEMO_SEED DEMO_ORDERS`.

### Background jobs (`apps/server/src/jobs.ts`)

All jobs share one BullMQ queue, `pilotix`, with a worker concurrency of 3.

- Without `REDIS_URL` the jobs are off, and `POST /api/hooks/cron?key=` triggers them from outside.
- `PROCESS_ROLE` (S-11a, `@pilotix/core › processrole.ts`): unset = `all`, the website and the jobs in one process (local,
  CI, and the live server until S-11e2 is deployed); `web` = the website only (its Doctor still reads the backlog); `worker` = the jobs only, no HTTP
  port (`main.ts › bootstrapWorker`, Doctor key `pilotix:doctor:worker`). Any other word stops the start.
- The two processes as one (S-11b, `liverelay.ts`, `doctor.ts › doctorView`): the worker publishes every live update on
  Redis `pilotix:live` and the website gives it to its screens (Socket.IO); with 2+ copies of the website each one
  publishes its own too and gives the others' to its screens, once (S-05a); each Doctor reads the other's copy (the
  worker writes its own every 10 s) and judges from both: the jobs, failed runs and courier sync from the worker, the
  errors of both; « Résolu » goes to the other process on `pilotix:doctor:cmd`. Unset = nothing of this runs.
  The worker's copy also carries its last watch (robot, outside and data checks), shown by the website's Doctor; the
  screens' errors and the early warnings are judged from both. Known limits: a « Résolu » while the worker is stopped
  waits 2 s and its old lines show again until it is back; a Redis cut on the website hides the worker's job lines
  (« Redis » is red then). Tested with two processes in `scripts/split-test.mjs`. Live: `deploy/docker-compose.yml`
  › `server` and `worker` (S-11e2).
- The Doctor with 2+ copies of the website (S-05b, `doctorcopies.ts`, only with `PROCESS_ROLE=web`): each copy keeps its
  lines in a place of its own in Redis (`pilotix:doctor:state`, then `pilotix:doctor:state:2`…`:8`), written every 10 s
  and held by a 30 s lease (`pilotix:doctor:copy:<n>`). Every report reads all the places, « Résolu » reaches every copy
  and the lines of one that stopped; those stay until they are too old (24 h, 30 days for the error groups) or until
  another copy takes the place with them: one that starts, or, for the first place, one that runs (one website alone
  always ends in the first place, the key an older version reads). A « Résolu » is kept 10 minutes
  (`pilotix:doctor:solved`) for a copy that was killed and could not hear it. The silent worker's alerts leave from one copy at a time (Redis
  `pilotix:doctor:teller`, else `platform.settings › doctor_teller`), replaced 15 minutes after its last word. Known
  limits: a 9th copy keeps its
  lines in memory only; Redis and the database both away for 15 minutes, an alert may leave from each copy.
  `scripts/doctorcopies-test.mjs`.
- What else each copy of the website keeps in its own memory, shared or left there on purpose: [copies.md](copies.md) (S-05c).
- The small memory caches (S-03b, `cacheclear.ts`, whatever the role): a change made in one process (`CoreService.invalidate`,
  `sessionsChanged`, `revoke`, `forgetRights`) is told on Redis `pilotix:cacheclear` (what to forget, never the data) and
  every other copy, the worker too, reads it again at once: sessions, rights, shops, settings, the control room's staff,
  ended tokens; a counter of wrong passwords cleared by a good one is cleared everywhere too (S-05c). Redis away: each cache ends by itself after its seconds (`CACHE_MS`). The team boards stay up to 20 s late
  on purpose. New code that changes one of these calls these methods, never `authEpoch++`. `scripts/cacheclear-test.mjs`.
  Money, stock and order statuses are never answered from memory (S-03c): `core/test/nocache.test.ts` lists what the
  server keeps between two calls, and fails on something new until its line is written there.
- The two boxes (S-11e2): `worker` has the server's image and settings and no port; it waits for `/api/health` (the
  database steps are the server's, `workerwait.ts`). An update stops it first; « Worker: OK / OFF / NOT STARTED » in the
  update's log. Back to one box without an update: `SERVER_ROLE=all` in `deploy/.env`, then `docker compose … up -d server
  worker` (the worker rests). Going back to an older version: `update.sh` takes the worker's box away. Tested with real
  containers in `scripts/workerbox-test.sh`.
- A second copy of the website (S-01), off: `SECOND_COPY=1` in `deploy/.env` starts `server2` and Caddy shares the
  requests between the two (`docs/copies.md`, `scripts/balance-test.sh`).
- ZR's limits and a silent worker (S-11e1): with two processes, both take their ZR turns from the same buckets in Redis
  (`zrshare.ts`, `pilotix:zr:*`; ZR counts the server's address as one), alone in memory while Redis is away; the red
  alerts, sent by the worker, leave from the website once the worker is silent for 20 minutes (`watchers.ts ›
  startWorkerWatch`). Known limit: the « memory leak » warning measures the worker only. Unset = nothing of this runs.
- A courier that is down (S-14a, `packages/core/src/breaker.ts`, asked by `couriers/util.ts › http`, by address, for every
  shop): 5 calls in a row without an answer (a cut, a timeout, 502–504, Cloudflare's 52x) inside 2 min 30 → no call for
  2 minutes (« ZR ne répond pas, nouvel essai à 14:32 »), then one test call decides. Any answer, a refusal or a 500
  included, starts the count again. A call not made says status 429 (`notAsked`): syncs stop there and keep what they read,
  a parcel sent again waits (never made twice). In each process's memory; a restart starts closed.
  Shown in the Doctor « Services arrêtés sur 7 jours » (S-14b, `doctor.ts › breakerList`): stopped now or not, and its
  stops per day, the website's and the worker's added up (one outage seen by both counts twice). Kept in the Doctor's
  Redis copy.
- The same breaker for the other services (S-14c, `packages/core/src/outside.ts › askOutside`): Meta Graph, WhatsApp, TikTok, the
  SMS gateway, Google Sheets, Backblaze. Meta is counted by use (`graph.facebook.com`, `:messages`, `:whatsapp`,
  `:events`, `:chats`). A call not made is a `ServiceDown` (`notAsked`, « Meta injoignable, nouvel essai à 14:32. »): landing events
  wait 5 minutes without losing a try, a WhatsApp campaign and a planned post wait for the next run; order messages keep
  their 3 tries, 10 minutes apart. Never held back, because nothing sends them later: chat and comment replies, a comment
  hidden, a customer's voice note or photo, a lead read from its webhook (its page key and its form too), the red alerts and payment alerts by WhatsApp (`alertwa.ts`, `payalert.ts`). Not counted: the AI services,
  the photos' storage (R2), Backblaze's file upload itself (its host changes each time).
- Meta's and TikTok's webhooks (S-11c, `hookqueue.ts`): checked, saved in Redis (`pilotix-hooks`, one job per shop and kind),
  answered 200, then worked where the jobs run, with 10 tries over about 17 minutes for a passing failure (only what
  failed; a refusal of the core is logged and left). Dellal's answer is its own job (`pilotix-answers`, 2 s after the
  message, 3 tries); a cut one runs again only when it had not acted (core `hookreplay.ts`; the message is marked
  `answering` just before the send). Redis away or no
  `REDIS_URL`: worked in the request's background, once. Given-up jobs stay a week in Redis (customers' words in them).
  Known limits: an answer cut between that mark and the send is
  not sent (the chat stays unanswered, as before); an edit or an « unsend » worked while its message still waits for
  another try is not applied; a « Stop » cut before its reply is done without the reply.
- Couriers' and SMS webhooks (S-11c2) the same way: key and signature checked (`delivery.hookAuth`, `notify.hookAuth`), saved,
  200, then `delivery.hookWork` / `notify.smsEvent` with the same 10 tries. Couriers have their own queue
  (`pilotix-couriers`): a slow courier never holds a customer's message. A courier away, failing (5xx) or asking to slow
  down is tried again (ZR's and Maystro's parcel-by-parcel reads say it with `away` / `unread`; a call that names no parcel is not, for
  them); one that says no (keys refused, 404) is left to the 30-minute sync. Redis away: worked before the
  answer, so an error makes the sender send again. Stores' orders (`hooks/orders`) are still worked before their answer: it
  carries the order's number.
  Tested with killed processes in `scripts/hookqueue-test.mjs`.
- Failed jobs (S-11d, `doctor.ts › failedList`): each failure of a timer job (whole, or one shop's part) and each received
  message given up after its tries is kept 7 days (300 lines, in the Doctor's Redis copy) with its shop, its reason
  (phones and e-mails masked), its tries and when the job worked again; shown in the Doctor « Tâches en échec sur 7
  jours », next to the backlog of the queues. Shown only: nothing is tried again from there.
  Known limit: a message waiting for another try is timed from the start of its last try plus its pause (BullMQ keeps no
  time of the failure), so after a very slow try its wait reads a little long.
- E-mails (R-02, `mailqueue.ts`): every e-mail (reset links, invitations, address checks, sign-ups, notices, receipts,
  reminders, staff alerts) is saved in Redis (`pilotix-mails`, sealed with `DATA_KEY`), then sent with 5 tries at 0, 1, 4,
  12 and 60 minutes; a reset link is not tried once it no longer opens (30 minutes). Never twice: it is claimed in Redis
  just before its text goes out, and a try cut after that is not repeated (it may have arrived). An address the mail server
  says does not exist gets one try. Given up: `mail-…` in the Doctor's failed jobs; the e-mail itself is not kept.
  Both processes send (`web` and `worker`), so a stopped worker holds none. Redis away or no `REDIS_URL`: sent at once in
  the background, one try (Redis lost in the middle of a saving: its copy is marked and dropped). The one e-mail outside: the control room's login code, waited for so the person is told.
  Known limits: two reset requests during an outage can arrive in the wrong order (only the newest link opens); an e-mail
  cut in the last instant before its text is said « maybe arrived » though it did not. Tested in `scripts/mailqueue-test.mjs`.
- Shops are processed in parallel (`JOB_SHOPS_PARALLEL`).
- Demo shops, sleeping shops (`JOB_SLEEP_DAYS`) and shops whose plan lacks the job's feature are skipped (the
  `FEATURE` map in `jobs.ts`).
- Times marked `tz` in the code are Africa/Algiers time.

| Every | Jobs |
|---|---|
| 30 s | `depot-push`, `conf-push` |
| 1 min | `dellal-autoorders`, `cm-plan`, `notify-run`, `auto-run`, `assign-run`, `inbox-run`, `landing-run`, `campaigns-run` |
| 2 min | `sheets-sync` |
| 3 min | `dellal-catchup`, `cm-sweep` |
| 5 min | **`courier-sync`** (`delivery.sync`, `modules/delivery.ts` ~L1639), `pilot-run` |
| 10 min | `noanswer-sweep`, `leads-catchup`, `catalog-run`, `ready-sync`, `doctor-watch` (`watchers.ts`) |
| 15 min | `dellal-followups`, `ads-pilot` |
| 30 min | `spy-videos`, `turnstile-sync`, **`offsite-backup`** (`offsite.ts`, to Backblaze), `fraud-reputation` |
| hourly | `desks-refresh` (:13), `spy-scan` (:07) |
| daily | `coverage-refresh` 02:20, `pilot-ai-night` 02:30, `meta-sync` 04:30, `courier-watch` 07:20 (`courierWatch.ts`), `platform-reminders` 08:00, `pay-plan-alert` 09:10 |
| monthly | `partitions` (day 1, 03:00) |

Other timers: login counters are saved every 30 s (`limits.ts`), and `core.service.ts` sets a few one-shot timeouts.

## 3. Core (`packages/core/src`)

- `db.ts`: the `Db` interface, the `MIGRATIONS` list and `migrate()`, `TENANTIZE_SQL`, and helpers (`num`, `iso`,
  `Where`).
- `pglite.ts`: an in-memory PGlite as a `Db` (used by the tests and the single-shop demo).
- `migrations/`: the shop steps, `001_schema.ts` to **`141_pay_takebacks.ts`**. The next one is `142_…`.
- `platform/`:
  - `schema.ts`: `PLATFORM_MIGRATIONS`, 43 entries whose ids have gaps. The last is **`p046_agency_alerts`**, so the
    next is `p047_…`.
  - Also `tenancy.ts`, `shared.ts` (row-level security), and the shops, accounts, sessions, signup, credits (AI
    wallets), claims, totp, domains and reminders modules.
- `modules/`: about 129 business modules (orders, confirmation, suivi, delivery, stock, catalog, cash, caisses,
  courierpay, courierfees, pay, managementplans, planledger, bonusrules, rights, shopmodules, billing, agencies,
  landing, ads, pos, rdv and others).
- `couriers/`:
  - Adapters: `zr`, `yalidine`, `ecotrack` (DHD, Conexlog and others), `procolis` (ZR legacy), `maystro`, `noest`,
    `zimou`, `elogistia`, `mdm`, `ecom`, `custom`, `manual`, `demo`.
  - Registry `adapters.ts`, plus `companies.ts`, `catalog.ts`, `kinds.ts`, `check.ts`, `watch.ts`, `alertstart.ts`.
- `rpc.ts`: the action registry and its gates.
  - `proc(roles, …)` declares an action, and `hasRole` checks roles.
  - `dispatch()` calls `shopAllows` (locked shop, `FEATURE_OFF`, `FEATURE_SOON`), then the role check.
  - `makeSession` builds the session.
- `registry.ts`: role descriptions and the action list, also typed for the web client.
- Side servers: `mcp-server.ts`, `mcp-tools.ts`, `dellal-server.ts`, `social-server.ts`, `spy-server.ts`.
- Other files: `secretbox.ts` (seals stored secrets with `DATA_KEY`), `photostore.ts`, `settings.ts`, `privacy.ts`,
  `net.ts`, `newwilayas.ts`, `seed.ts`, `seeds/`, `demo*.ts`.

## 4. Database

- **Engine**: PostgreSQL 16, through a `pg` Pool in `apps/server/src/core.service.ts` and `migrate.ts`. The tests use
  PGlite.
- **Tenancy**: one database for all shops.
  - Shop tables are in `public`, and every row has a `shop_id`.
  - **Row-level security** filters each table on `current_setting('app.shop_id')`. The app connects as the role
    `px_app` (`platform/shared.ts`).
  - Table keys are `(shop_id, old key)`.
  - Shop "schema names" (`public` = shop #1, `shop_<id>`) survive only as identifiers (`tenancy.ts`).
  - Old one-schema-per-shop databases are converted by `TENANTIZE_SQL`, which runs `px_tenantize()`.
  - Platform-wide tables are in the `platform` schema.
- **Who writes which table**: [table-writers.md](table-writers.md), written from the code; a test fails when it differs.
- **Database steps**:
  - Shop steps are recorded in `schema_migrations(name, applied_at)`.
  - Platform steps are recorded in `platform.migrations(name, applied_at)` by `migratePlatform()`.
  - `npm run db:migrate` runs `core.migrateAll` for the platform and every shop, then removes the old demo shops.
- **Pinned steps**: `packages/core/src/test/shopsteps.test.ts` and `platformsteps.test.ts` pin each old step's
  sha256 (AGENTS.md §1). `deploy.yml` refuses a changed pin without a `db-step-fix:` line.
- **Money columns** are `integer` dinars (DA) in `001_schema.ts`: `price`, `subtotal`, `delivery_fee`, `total`,
  `unit_price`, `purchase_price`, `return_fee`, `fees`, some with `CHECK (>= 0)`.
  - Exceptions: `fx_rates.rate numeric(10,2)` (DZD per USD), `087_pilot_ads.ts value numeric(10,2)`, and
    `134_rdv.ts price numeric`.
  - `num()` turns the rows into JS numbers.

## 5. Where each business rule lives

Owner = the place to change the rule. Duplicates = other code that re-implements it or goes around it (input for
P0-03).

| Rule | Owner | Duplicates or bypasses found |
|---|---|---|
| Order statuses, and who may set them | `packages/shared/src/index.ts` (`CONF_*`, `FOLLOW_*`, `FOLLOW_BY_ROLE`, `canSetFollow`, `canSetConf`, `FOLLOW_FINAL`, `FOLLOW_LOCKED`). Writers: `modules/orders.ts` `setConf` ~L1489, `setFollow` ~L1829 | No transition graph. Direct `UPDATE orders SET follow_status` outside `setFollow`: `modules/suivi.ts` ~L526, `modules/swapwrite.ts` ~L45, `modules/undo.ts` ~L242, `modules/nostock.ts` ~L70; also a direct `UPDATE` inside `modules/orders.ts` ~L1694 that is not `setFollow` (to check in P0-03) |
| Stock reservation | Computed, not stored: the `RESERVED` CTE in `modules/stockquery.ts` | Inline copy in `modules/orders.ts` ~L2176 (`conf_status IN ('confirmed','no_stock') AND follow_status IN ('to_prepare','prepared')`). It is reported to miss the `is_service` exclusion and the `follow_status IS NULL` case; P0-03 should confirm |
| Stock movements | `moveStock` / `brokenMove` in `modules/catalog.ts`, writing `stock` and `stock_movements` | Also written by `modules/stock.ts` and `modules/pos.ts` |
| Customer delivery fee | The `delivery_fees` table; `customerFee` / `highestGridFee` in `modules/orders.ts`; grids imported in `modules/delivery.ts`; `newwilayas.ts` remaps wilayas | Raw `SELECT … FROM delivery_fees` outside the owner files in `modules/admin.ts`, `ads.ts`, `confirmation.ts`, `confirmcheck.ts`, `coverage.ts`, `suivi.ts`, `boutiquecopy.ts`, `orders.ts` ~L2137 |
| Courier cost and weight | `modules/courierfees.ts` | None found |
| Commissions and management plans | `packages/shared/src/management-plans.ts` (`simulateManagementPlan`), `modules/managementplans.ts`, `modules/planledger.ts` | `modules/pay.ts` `planFee` / `upsellFee` re-implement the fee math, and they round where the shared version does not. `packages/shared/src/compensation.ts` (`calculateCompensation`) is a third model that only its own test uses |
| Salaries and payroll | `modules/pay.ts` (`payRows`, `payLedger`, `recordPayment`, `takeBackDelivery`), tables in `migrations/098_pay.ts`; also `modules/bonusrules.ts`, `modules/agencystats.ts` | The same overlap as commissions |
| COD cash, caisses, courier payouts | `modules/cash.ts` (`receive`, `livreursCash`, `feesToTake`), `modules/caisses.ts` (`cash_moves`), `modules/courierpay.ts` (`courier_balances`), `migrations/010_cash.ts` | None found. The only wallets are AI-credit wallets (`platform/credits.ts`, `platform.ai_wallets`) |
| Roles and rights | `packages/shared/src/rights.ts` and `index.ts` (`ROLES`, `ROLE_INCLUDES`, `expandRoles`), enforced in `modules/rights.ts` (`can`, `needRight`, `rightsGate`) and `rpc.ts` | Ad-hoc `session.isAdmin` checks in `apps/server/src/api.ts` (~L841, ~L1284, ~L1406) and `mcp.ts` ~L364. Extra gates in `api.ts rpc()`: `NOT_IN_DEMO`, `teamRules`, `archive()`. `apps/web/src/lib/rights.ts` only wraps shared |
| Feature flags and plans | `packages/shared/src/features.ts` (`FEATURES`, `effectiveFeatures`, `PROC_FEATURES`, `procFeature`, `featureOn`), enforced in `rpc.ts shopAllows`. Plans are applied in `platform/shops.ts`; shop modules in `shared/src/modules.ts` and `modules/shopmodules.ts` (`requireModule`); billing in `modules/billing.ts` | Also checked in `jobs.ts FEATURE`, `modules/adslaunch.ts`, `automations.ts`, `readiness.ts`. The web app's `lib/features.ts` imports shared (cosmetic only) |
| Courier status sync | `couriers/*` adapters and `modules/delivery.ts` (`sync`, `hook`) | The platform `couriers/*` routes, `courierWatch.ts` (watches for courier API changes) |

## 6. Web (`apps/web`)

- **Stack**: React 18, Vite 5, TypeScript.
  - A custom JSX runtime in `src/lib/jsx`.
  - i18n in fr, ar and en (`src/lib/i18n*.ts`, `src/locales`).
  - socket.io-client, zxing for the scanner, xlsx.
- **Build modes**:
  - Live: `VITE_DEMO=0`.
  - GitHub Pages demo: `VITE_DEMO=1`.
  - `--mode artifact`: builds into `dist-artifact`, an in-browser demo running PGlite with the core seed data. The
    Preview workflow uses this mode.
  - Outside demo builds, `src/lib/noDemo.ts` replaces the demo libraries.
- **Router**, `src/lib/route.ts`: the live site uses paths `/<boutique>/<page>/<sub>`, preview builds use
  `#/<page>/...`, and the valid page words come from `APP_PAGES` / `PUBLIC_ROOTS` in shared.
- **Pages**: `src/pages/registry.tsx`, lazy-loaded.
  - Store space: `home`, `dashboard`, `orders`, `confirmation`, `depot` (Dépôt, Scanner, Produits), `suivi`, `sav`,
    `tournee`, `clients`, `messages`, `cm`, `social`, `createur`, `notify`, `comptes`, `ads` (Marketing, Spy,
    Influenceurs), `landing`, `caisse` (finance, paie), `pos`, `rdv`, `livraison`, `admin` (Utilisateurs, Management,
    Réglages), `agences`, `referral`, `profil`, `boutiques`.
  - Others: `platform` (the control room), `doctor`, `faults`, `aide`, `ai`, `pro`, `marketer`, `agency`
    (`AGENCY_PAGES`).
  - The shell is in `src/layout/`.
- **API client**, `src/lib/backend.ts`:
  - A typed `rpc(name, input)`, keyed by the core `REGISTRY`, calls `fetch ${base}/api/rpc/...` with a Bearer token.
    Other shops use `/api/s/<slug>`.
  - Live updates use `/live`.
  - The backup door uses `/api/auth/door/ticket` and `direct.<host>`.
  - The base URL comes from `VITE_API_URL` or the server address saved on the login screen.
- **Client gating** is cosmetic; the server decides. Files: `src/lib/rights.ts`, `features.ts` (`pageIsOn`,
  `routeAllowed`, « Bientôt »), `modules.ts`, `allMode.ts`, `seller.ts`.
- `apps/web/capacitor.config.json` and the Capacitor 7 dependencies are a legacy wrapper. The real phone app is
  `mobile/`.

## 7. Phone app (`mobile/`)

- **Platform**: Capacitor 8, Android. iOS dependencies are present, but CI does not build iOS.
- **It loads the live site**: `mobile/www/door.js` races `pilotix.online` against `direct.pilotix.online`, with
  `offline.html` as the fallback. `allowNavigation` allows those two hosts only.
- **Native code** (`mobile/android/app/src/main/java/com/pilotix/app/`): `AppUpdatePlugin`, `PilotixPushPlugin` and
  `PilotixMessagingService` (FCM push), `RingActivity`, `WaSharePlugin`, `PushNotices`.
- **APIs it depends on**: the whole web API, through the site; push registration and acknowledgement; and
  `app-version.json` (the server reads the `app-test` release to offer updates). Any change to these needs the Android
  smoke test (AGENTS.md). What an app already on a phone knows, name by name: [old-apps.md](old-apps.md).
- **Publishing**: `mobile.yml` publishes the app on every push to `main` that touches `mobile/**`, so ask the owner
  first (CLAUDE.md).

## 8. CI and workflows (`.github/workflows`)

| Workflow | Trigger | What it does |
|---|---|---|
| `build.yml` « Pilotix CI » | push to `main`, PRs, manual | Jobs: `caddy` (validates the Caddyfile); `core` (the order journey `npm run test:journey` as its own step, then the core tests); `journeys` (the 8 critical journeys by name, `scripts/critical-journeys.mjs`, then each one broken on purpose must turn red, P3-01); `browser` (5 journeys clicked in a real Chrome at phone and computer sizes, `scripts/browser-journeys.mjs`, then each button made dead must turn its journey red, R-09; the accessibility problems of those pages, `scripts/a11y.mjs`, may not go above `docs/accessibility.md`, R-10); `server` (Postgres 16 and Redis services, then build, migrate, `seed:demo`, `scripts/smoke-test.sh` and the shops, doctor, landing-host, secrets, totp, offsite, robot, mcp and door tests); `audit` (npm audit); `web` (the Pages build); `preview` (main only: artifact build pushed to the `artifact-build` branch); `pages` (only if `vars.PAGES == 'on'`) |
| `deploy.yml` | manual only (`source=page\|urgent`, `sha`) | The `check` job requires main == the approved sha, CI green, and the sha not already live. Then: SSH `update <sha>`, Firebase secret, mail and server checks, `scripts/live-check.mjs`. **The autopilot never runs it.** |
| `mobile.yml` « Pilotix app » | push touching `mobile/**` (not `*.md`), manual | `cap sync`, `assembleDebug`, the signing-certificate SHA-256 pin, an emulator upgrade test, then publishes the prerelease `app-test` |
| `preview.yml` | push to `preview/**` | artifact build pushed to `artifact-<branch>` |
| `payment-bonus-regression.yml` | PRs on pay paths, manual | Focused core pay and agency-plan tests |
| `watch.yml` « Pilotix watcher » | cron every 5 min | Checks DNS, Cloudflare, the site, the direct server and SSH; logs to the `watch` branch; fails when an outage starts |
| `courier-probe.yml` | manual, `probe/**` | Probes the courier APIs with made-up keys |
| `deps.yml` / `lockfile.yml` | manual / `deps/**` | Offline package cache / lockfile regeneration |

No branch protection is defined. The only hard gate is that `deploy.yml` needs CI green on the sha (D5 keeps it that
way). There is **no lint step** and **no order-journey test** yet (that is P0-08).

## 9. Environments

| Environment | How it is defined |
|---|---|
| Local | Root `docker-compose.yml`: postgres:16 (dev-only password), redis:7, the server, all on 127.0.0.1. API at `localhost:3000`, Vite dev server for the web app, plus the in-browser demo mode |
| CI | GitHub service containers, `PUBLIC_URL=http://localhost:3000`, mail domain `pilotix.test`, CI-only literal secrets in `build.yml` |
| Preview | Demo-only artifact builds on the `artifact-build` / `artifact-preview-*` branches (no server, no real data) |
| Staging | **None exists yet.** P0-05 creates a local one |
| Production | One server (`DEPLOY_HOST`, Contabo according to `watch.yml`) in `/opt/pilotix`, with its settings in the server-only `deploy/.env`. Hosts: `pilotix.online` (through Cloudflare), `direct.pilotix.online` (the backup, which bypasses Cloudflare), `go.pilotix.online` (landing pages), and the shops' own domains (Caddy on-demand TLS, checked through `/api/domain-check`) |

**Backups**, for P0-06 / D2:

- `deploy/backup.sh` runs a nightly `pg_dump` at 03:15, keeps 14 days, and can add an encrypted Backblaze B2 copy.
- The `offsite-backup` job runs every 30 min (`offsite.ts`).
- `deploy/update.sh` takes a backup before each update.

## 10. Tests

- The runner is `node:test` on the compiled output (`packages/core`: `node --test "dist/test/*.test.js"`).
- There are 218 files in `packages/core/src/test/`. Each one builds an in-memory PGlite (`test/harness.ts setup()`
  migrates and runs `seedDemo`), so the unit and integration tests need no Docker.
- End-to-end: `scripts/smoke-test.sh` and `scripts/*-test.mjs` run against a real server (the CI `server` job).
- Gaps: no server unit tests, no web tests, no lint, and no Android test beyond the emulator upgrade test.

## 11. Found while mapping (for P0-03 / P0-04; not fixed here)

1. **Two Redis snapshot files are committed**: `dump.rdb` (~89 KB, at the root) and `apps/web/src/dump.rdb` (~53 KB).
   Commits changed them up to 19 Nov 2026, and `.gitignore` does not cover `*.rdb`. Their contents were not opened.
   They may hold sessions or queue data, so this needs the owner (decision D6).
   **Done 30 Nov 2026** (D6 answer A): both removed from the tree and `*.rdb` added to `.gitignore`.
2. Direct `follow_status` writers outside `setFollow` (§5). They risk skipping stock or money side effects.
3. A second copy of the stock reservation SQL (`orders.ts` ~L2176) that may disagree with `stockquery.ts`.
4. Three commission and pay models: `management-plans.ts`, `pay.ts`, and the unused `compensation.ts`.
5. Delivery-fee grid reads scattered over 9 modules (the 8 in §5 plus the owner `delivery.ts`).
6. 85 `@Public` routes protected only by a URL key or token. Each one needs a check in Phase 1.
7. AGENTS.md §1 still gives `130_<name>` as the example for the next shop step; the next one is `142_…` (the platform
   example, `p047_…`, is right). P0-04 should fix it.
8. `build.yml` holds CI-only literal `JWT_SECRET` / `DATA_KEY` values. Confirm they are never used in production.
