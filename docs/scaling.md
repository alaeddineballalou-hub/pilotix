# Sharding — design only (S-08)

Status: **design, nothing built.** Pilotix runs on one PostgreSQL database and keeps doing so until the trigger
below is measured **and** the owner says yes in a decision. This file says how sharding would be done, what it breaks
and when it is time. ROADMAP « Scaling ideas » #8; S-09 (how a shop is given to a database) adds its part below.

## Where we are today

- **One database, every shop in the same tables** (`packages/core/src/platform/shared.ts`). Each row carries
  `shop_id`; the app connects as `px_app` (no bypass of row level security) and every shop table has the policy
  « `shop_id` = the shop of this connection » (`px_shop_id()`, read from `app.shop_id`, set before every query).
  A connection without a shop sees nothing (fail closed).
- **Every key starts with `shop_id`** (primary keys, unique constraints, unique indexes, foreign keys): a shop's rows
  only point at rows of the same shop. A shop's ids stay its own; per-shop counters (order refs, tracking numbers,
  complaints) are rows of `public.shop_counters (shop_id, name)`, not database sequences.
- **One door per shop in the code**: `Tenancy.shop(schema)` (`platform/tenancy.ts`) gives the `Db` a shop's queries
  run on. All shop SQL goes through it.
- **The platform's own tables** (`platform.*`, 34 tables in `platform/schema.ts`: shops, accounts, staff, plans,
  payments, sessions and logins, audit, `fraud_reputation`, support, agency links and bills, MCP grants…) are shared by
  every shop and have no `shop_id` filter.
- **Order history** (`order_events`) is already split by month (`PARTITION BY RANGE (at)`, `001_schema.ts`).
- **Measured** (`docs/perf-baseline.md`): 252,415 orders over 6 shops = a 1.1 GB database, about **4.5 KB per order**
  with everything around it (items, events, calls, indexes). The Doctor already samples the database size
  (`watchers.ts › addSample`, `doctor.ts`) and the platform page shows each shop's share (`p.health.db`).

Because of the first three points, **a shard is simply a group of shops on another database with the same tables**:
nothing in a shop's own rows ever points outside its shop.

## The design

1. **Same schema everywhere.** Every shard database runs the same shop steps (`migrations/…`, `px_tenantize()`) and
   the same row level security. The platform tables (`platform.*`) stay on **one** database, the « home » database
   (today's). Shards hold shop tables only.
2. **A shop → database list** in the home database: `platform.shops` gets the database a shop lives on (a short name
   such as `home`, `s2`; the connection strings stay in the server's settings, never in a table). Read once and kept
   in memory, cleared on change (S-03's « clear the other copies » message).
3. **One place routes**: `Tenancy.shop(schema)` picks the pool of the shop's database. Every shop query already goes
   through it, so the rest of the code does not change. Each database keeps its own pool sizes (`DB_POOL_MAX`,
   `DB_PUBLIC_POOL_MAX`).
4. **First step = move the biggest shops** (by `p.health.db` and by writes) to a second database, one shop at a time:
   - copy the shop's rows (`WHERE shop_id = X`, every shop table, `order_events` partitions included) to the new
     database while the shop is open; then a short pause for that shop only (« maintenance, 2 minutes » on its
     screens, its landing pages answer « réessayez »), copy what changed since, check row counts and money and stock
     totals on both sides, switch its line in the list, reopen;
   - the old rows are kept, read-only, for 7 days, then deleted (a new database step is never needed: it is a data
     move, done by a script under `scripts/`, rehearsed on local staging with synthetic shops first);
   - going back = switch the line back (the old rows are still there during the 7 days).
5. **Backups and restore per database**: each shard has its own WAL archive and night copy (S-07a), and the restore
   rehearsal (P0-06 / S-07a4) runs for each. RTO 2 h / RPO 15 min hold per database.

## What it breaks, and how each is handled

| What | Today | With shards |
|---|---|---|
| Fake-order network (`platform/reputation.ts`, `platform.fraud_reputation`) | One platform table, keyed hashes of numbers and devices; every shop writes its real results to it | Stays on the home database (it is a platform table already). A shard's shop writes and reads it through the platform pool: one more network hop per new order and per verdict, measured on staging |
| Multi-shop screens (`modules/fanout.ts`: an agency's « Tous les vendeurs », a seller's « Toutes les boutiques ») | Asks each shop one by one and merges | Already shop by shop through `Tenancy.shop`: works as is, each shop on its own database. Slowest shop decides the time: measure on staging with shops on two databases |
| Platform reports over all shops (Pilotix's control room: sizes, usage, bills, plans) | Some read the platform tables only; `p.health.db` reads table sizes of one database | Platform tables unchanged. Anything that reads shop tables for every shop must ask each database and add up (like `fanout.ts`); `p.health.db` sums each database's size. A list of these is made in the first build task |
| Background jobs that go over every shop (`apps/server/src/jobs.ts`: courier syncs, night batch…) | Loop over the shops, one database | Same loop; each shop's work goes to its database through `Tenancy.shop`. A job that runs one SQL over all shops at once must be split per database |
| Shop ↔ platform joins in one SQL (e.g. a shop query that joins `platform.shops`) | Possible: same database | Not possible across databases: each one is found (`grep 'platform\.'` in shop modules) and split into two reads, or the small platform data is copied to each shard (read-only list) |
| Ids | Each table's ids come from one sequence above every used id; keys are `(shop_id, id)` | A moved shop keeps its ids (keys include `shop_id`). Each shard's sequences start above the highest id copied, so ids never collide inside a shop |
| Database steps | Run once on one database, written in `schema_migrations` | Run on every database; each writes its own `schema_migrations`. The deploy checks that every database is at the same step before the new code starts |
| Live updates, sessions, rate limits (Redis) | Keyed by shop or account | Unchanged: Redis does not care which database a shop is on |
| Moving data between shops (`boutiquecopy.ts`: copying a shop's settings to another shop) | One database | The two shops may be on two databases: read from one, write to the other (no single transaction: written so a half-done copy can be run again) |
| Restore and rollback | One database | One per database; a restore of one shard never touches the others |

Rule kept everywhere: a shop's rows are never spread over two databases. Money, stock and order statuses of one shop
stay in one transaction on one database (S-10).

## When it is time (the trigger)

Sharding costs a second server, a harder deploy and harder restores: it is the **last** answer, after the cheaper
ones. Not before S-06 (slow queries, indexes) and S-07a (WAL backups) are done and measured, and not for the first
limit the load test found (the database's connections and `orders.counts` at 1,000 people at once, `docs/load.md`),
which S-06 and S-03 answer.

Watched each week in the weekly file (the Doctor's database size samples), on the biggest server we can afford
(a larger plan of the same provider). **The trigger is any one of these, holding 4 weeks in a row**:

1. **Restore time**: the restore rehearsal of the night copy + WAL (S-07a4) takes more than **1 hour** — half of the
   2-hour RTO. The database's size is what makes a restore long; past this, RTO is at risk.
2. **Data no longer fits in memory**: the database's cache hit ratio (`pg_stat_database`: `blks_hit` ÷
   (`blks_hit` + `blks_read`)) below **99 %** over the week, after S-06's indexes and after moving to the largest
   affordable plan. At about 4.5 KB per order, that is reached only near tens of millions of orders.
3. **Writes**: in the busiest hour of the week, the database's commits per second above **70 %** of what the load
   test (`scripts/load-test.mjs`) reached on the same server size before errors started.

When one holds: write a decision (« shard now? », with the measures), and only with the owner's yes split the work
into build tasks (the list of cross-database reads, the routing in `Tenancy.shop`, the move script, the per-database
deploy check, the per-database backups), each rehearsed on local staging with synthetic shops.

The numbers 1 hour / 99 % / 70 % are a starting proposal: they are checked against the first measures of S-06,
S-07a4 and S-15 and changed here (with the reason) if those show a better line.

## Which database holds a shop (S-09)

To be written by S-09: a shop → database list (above) or a hash ring that moves about 1/N of the shops when a
database is added; which one and why.
