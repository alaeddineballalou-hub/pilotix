# Sharding — design only (S-08)

Status: **design, nothing built.** Pilotix runs on one PostgreSQL database and keeps doing so until the trigger
below is measured **and** the owner says yes in a decision. This file says how sharding would be done, what it breaks
and when it is time. ROADMAP « Scaling ideas » #8; S-09 (how a shop is given to a database: the list, not a hash ring) is its last part.

## Where we are today

- **One database, every shop in the same tables** (`packages/core/src/platform/shared.ts`). Each row carries
  `shop_id`; the app connects as `px_app` (no bypass of row level security) and every shop table has the policy
  « `shop_id` = the shop of this connection » (`px_shop_id()`, read from `app.shop_id`, set before every query).
  A connection without a shop sees nothing (fail closed).
- **Every key starts with `shop_id`** (primary keys, unique constraints, unique indexes, foreign keys): a shop's rows
  only point at rows of the same shop. A shop's ids stay its own; per-shop counters (order refs, tracking numbers,
  complaints) are rows of `public.shop_counters (shop_id, name)`, not database sequences.
- **Few doors per shop in the code**: `Tenancy.shop(schema)` (`platform/tenancy.ts`) gives the `Db` a shop's queries
  run on, `Tenancy.exec(schema, sql)` runs its migrations, and there are two tenancies: the team's pool and the
  customers' pool (`core.service.ts`, `forPublic`). Shop SQL goes through these, not through `core.pool` directly
  (the Doctor only reads the pool's counters).
- **The platform's own tables** (`platform.*`, 34 tables in `platform/schema.ts`: shops, accounts, staff, plans,
  payments, sessions and logins, audit, `fraud_reputation`, support, agency links and bills, MCP grants…) are shared by
  every shop and have no `shop_id` filter.
- **Order history** (`order_events`) is already split by month (`PARTITION BY RANGE (at)`, `001_schema.ts`).
- **Measured** (`docs/perf-baseline.md`): 252,415 orders over 6 shops = a 1.1 GB database, about **4.5 KB per order**
  with everything around it (items, events, calls, indexes). The Doctor already samples the database size
  of the one database (`pg_database_size`, `watchers.ts › addSample`, `doctor.ts`). Per-shop rows and bytes by
  `shop_id` exist since S-08a (`platform/dbsize.ts`); per-shop **writes** per day do not yet.

Because of the first three points, **a shard is simply a group of shops on another database with the same tables**:
nothing in a shop's own rows points outside its shop. What does reach outside is a shop's **transactions**: some write
or lock platform tables in the same transaction (the login list, agency links: see the table below). Those are the
real work of sharding.

## The design

1. **Same schema everywhere.** Every shard database runs the same shop steps (`migrations/…`, `px_tenantize()`) and
   the same row level security. The platform tables (`platform.*`) stay on **one** database, the « home » database
   (today's). Shards hold shop tables only.
2. **A shop → database list** in the home database: `platform.shops` gets the database a shop lives on (a short name
   such as `home`, `s2`; the connection strings stay in the server's settings, never in a table). Read once and kept
   in memory, cleared on change (S-03's « clear the other copies » message).
3. **One place routes**: `Tenancy.shop(schema)` and `Tenancy.exec` pick the shop's database, in **both** tenancies
   (team and customers). Shop queries already go through them, so most of the code does not change. Each database
   keeps its own pools (`DB_POOL_MAX`, `DB_PUBLIC_POOL_MAX`); caches keyed by shop (the shop cache in
   `core.service.ts`) also keep its database.
4. **First step = move the biggest shops** to a second database, one shop at a time. « Biggest » needs a count that
   does not exist yet: each shop's rows and bytes by `shop_id`, and its writes per day (orders, events, calls). Then:
   - copy the shop's rows (`WHERE shop_id = X`, every shop table, `order_events` partitions and its
     `shop_counters` lines with their values included; `schema_migrations` is each database's own) to the new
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
| Background jobs that go over every shop (`apps/server/src/jobs.ts`: courier syncs, the night batches, Pilot AI's nightly read of the shared chats) | Loop over the shops, one database | Same loop; each shop's work goes to its database through `Tenancy.shop`. A job that runs one SQL over all shops at once must be split per database |
| Shop ↔ platform joins in one SQL (e.g. a shop query that joins `platform.shops`) | Possible: same database | Not possible across databases: each one is found (`grep 'platform\.'` in shop modules) and split into two reads, or the small platform data is copied to each shard (read-only list) |
| Login list (`platform.sync_login()`, the trigger `profiles_login_sync` on a shop's `profiles`, `platform/schema.ts`) | A database trigger writes `platform.logins` in the same transaction as the account, and refuses an e-mail already used by another shop (« Cet email est déjà utilisé ») | Breaks: a shard has no `platform.logins`. The app writes the login line itself on the home database **before** the account (taking the e-mail: the unique key there settles two shops racing for it), then writes the account on the shard; if that fails, the login line is removed. A nightly check lists accounts and login lines that do not match |
| Shop transactions that write or lock platform tables (`bonusrules.ts` `SELECT … FROM platform.agency_links … FOR UPDATE` on the shop's `Db`; `agencies.ts` writing `platform.agency_links`; `shared.ts` routing `INSERT INTO platform.*` sent through a shop `Db`) | One transaction holds the shop's rows and the platform row together | Breaks: no single transaction across two databases. Each case is found (`grep 'platform\.'` in `modules/`) and redone: the platform part on the home database first (lock, check, write), then the shop part, and a way back if the second fails; or the check moved to the shop side. Listed one by one in the first build task |
| Ids | Each table's ids come from one sequence above every used id; keys are `(shop_id, id)` | A moved shop keeps its ids (keys include `shop_id`). Each shard's sequences start above the highest id copied, so ids never collide inside a shop |
| Database steps | Run once on one database, written in `schema_migrations` | Run on every database; each writes its own `schema_migrations`. The deploy checks that every database is at the same step before the new code starts |
| Live updates, sessions, rate limits (Redis) | Keyed by shop or account | Unchanged: Redis does not care which database a shop is on |
| Copying between shops (`boutiquecopy.ts`) | Reads one shop's `Db`, writes inside `to.tx(…)` on the other | Works across two databases as written: the writing side is one transaction on the destination |
| Restore and rollback | One database | One per database; a restore of one shard never touches the others |

Rule kept everywhere: a shop's rows are never spread over two databases. Money, stock and order statuses of one shop
stay in one transaction on one database (S-10).

## When it is time (the trigger)

Sharding costs a second server, a harder deploy and harder restores: it is the **last** answer, after the cheaper
ones. Not before S-06 (slow queries, indexes) and S-07a (WAL backups) are done and measured, and not for the first
limit the load test found (the database's connections and `orders.counts` at 1,000 people at once, `docs/load.md`),
which S-06 and S-03 answer.

**Watched since S-08a** (18 Dec 2026). The Doctor (control room › Doctor, the line « Base, 7 jours ») reads the
database's week from its own measures (one every 10 minutes, 7 days kept: `watchers.ts › addSample` now also keeps
`pg_stat_database`'s `xact_commit`, `blks_hit` and `blks_read`), with `@pilotix/shared › dbWeek`: size and growth over
the week, cache hit ratio (`blks_hit` ÷ (`blks_hit` + `blks_read`), counter resets skipped), and commits per second in
the busiest hour (an hour counts only when its measures cover 50 minutes of it). Each shop's rows and bytes by
`shop_id` are on control room › Serveur (`p.health.db`, `platform/dbsize.ts`): its rows in the 6 biggest shared tables,
counted through its own filter and kept 30 minutes (the page asks every minute), and its bytes estimated as each table's size × its part of the rows (before, sizes were
summed per schema, which gave every byte to the first shop). `dbWeekMarkdown` writes the « Base de données » line of
the weekly file (RUNNER §8). No new table, no AI, read only. The trigger below is read from these numbers.

**The trigger is any one of these, holding 4 weeks in a row**, on today's server or on the biggest plan the owner
agrees to pay for (that plan and its price are part of the shard decision; moving up a plan comes first, it is
cheaper than sharding):

1. **Size**: the database above **40 % of the server's disk** (a restore, a full copy and the WAL waiting to be sent
   all need room beside it) or above **4 × the server's memory** (past that the orders being worked on no longer stay
   in memory). At about 4.5 KB per order (`docs/perf-baseline.md`), on a server with 8 GB of memory that is about
   7 million orders.
2. **Restore time**: the restore rehearsal of the night copy + WAL (S-07a4) takes more than **1 hour**: half of the
   2-hour RTO.
3. **Memory**: the cache hit ratio (`blks_hit` ÷ (`blks_hit` + `blks_read`)) below **99 %** over the week, after
   S-06's indexes.
4. **Writes**: in the busiest hour of the week, commits per second above **70 %** of what the load test
   (`scripts/load-test.mjs`) reached on the same server size before errors started (to be measured on that size).

When one holds: write a decision (« shard now? », with the measures and the bigger plan's price), and only with the
owner's yes split the work into build tasks (the platform writes inside shop transactions, the login list, the
routing in `Tenancy`, per-shop size and writes, the move script, the per-database deploy check, the per-database
backups), each rehearsed on local staging with synthetic shops.

These numbers are a starting proposal written here, not by P0-10: they are checked against the first weeks of S-08a,
S-06 and S-07a4 and changed here (with the reason) if those show a better line.

## Which database holds a shop (S-09)

Design only, like the rest of this file: nothing is built before the trigger above and the owner's yes.

**Choice: the shop → database list** (design §2), not a hash ring. Every shop has one line in the home database
saying where it lives; a shop moves only when that line is changed, on purpose, one shop at a time.

### The two ways

- **A list** (a « directory »): `platform.shops` gets the short name of the shop's database (`home`, `s2`, …). Adding
  a database moves **nothing**: it stays empty until shops are moved to it, one by one, by the move script (design §4).
- **A hash ring** (consistent hashing): each database owns arcs of a circle; a shop's id is hashed to a point and the
  shop lives on the database that owns that arc. Adding a database takes about 1/N of the circle, so about **1/N of
  the shops** move — far fewer than with `hash % N` (almost all of them), but they are **chosen by the hash, not by
  us**.

### Why the list

1. **Shops are not the same size.** The trigger is about bytes and writes, and a few big shops carry most of them
   (`p.health.db` shows it per shop since S-08a). The answer to « the database is too full » is « move the one or two
   biggest shops », not « move a third of the shops at random ». A ring evens out the **number** of shops: it can
   leave the biggest shop where it is and move many small ones that change nothing. Going from 2 databases to 3 with
   a ring moves about a third of the shops; with the list it may be a single shop.
2. **Every move is a pause for that shop** (« maintenance, 2 minutes », copy, check money and stock totals, switch,
   reopen: design §4). With the list each pause is chosen: which shop, which night. With a ring, adding a database
   forces all its moves at once, or the ring and the real place of the shops disagree until every move is done.
3. **Few shops, small list.** Pilotix has a small number of real shops today (the baseline's 6 are 1 demo and
   5 synthetic load-test shops) and thousands at most in view, not millions of keys: one short text per shop, read
   once and kept in memory (design §2), costs nothing. A ring exists to avoid a list when keys are too many to list
   or come and go every second (caches, CDN nodes). Neither is true here.
4. **Plain to read and to undo.** Where a shop lives is one line anybody can read in the control room; going back is
   switching the line back (the old rows are kept 7 days, design §4). A ring adds a hash function, virtual nodes to
   even it out and a « which arcs moved » step to every change, for nothing the list does not already give.
5. **It is already the design.** Design §2–§3 route through `Tenancy.shop` / `Tenancy.exec` on the list. A ring
   would change only how the name is found, and would still need a list of exceptions as soon as one big shop must
   live alone on its database.

### How the list behaves

- **Today**: every shop is on `home`. The first build task adds the column, `NOT NULL DEFAULT 'home'`, for every shop
  (a new step at the end, AGENTS.md §1), so nothing changes until a line is switched and no shop can have an empty one.
- **A new shop** goes on the database set as « new shops go here » (a server setting, `home` until then), not on a
  hash. With several shards, the move script's report (sizes per database, from S-08a's counts) shows which one has
  room; choosing it stays the owner's choice.
- **Fail closed**: a line naming a database the server has no settings for, a database that does not answer, or a
  list that cannot be read, gives that shop's screens an error (« maintenance »); the server never guesses another
  database for it. Shops on the other databases keep working.
- **Changing a line** (a move): the shop is paused first; then the line is switched; every server process clears its
  copy (S-03's « clear the other copies » message), and the pause lasts at least as long as the longest time a copy
  may be kept (the shop cache keeps a shop 15 seconds today, `core.service.ts`, in both tenancies) and any transaction
  still running, so no process can still write to the old database after the switch. The old rows are made read-only
  for the 7 days they are kept.
- **Both tenancies** (team, and the customers' pages through `forPublic`) read the same list; the shop cache in
  `core.service.ts` keeps the database name with the shop.
- **Redis** (live updates, sessions, rate limits) is not split by this list: one Redis serves every database.

### When a ring would be worth it

Only if Pilotix had so many shops and databases that moving them one by one became the work itself (dozens of
databases, tens of thousands of shops) and the shops were close in size. Even then the ring would only **propose** the
moves; the list would stay what the server reads, so a ring can be added later without changing the routing. That day
is a new decision, not this task.
