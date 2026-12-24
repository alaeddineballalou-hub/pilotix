# Slow queries — found by numbers (ledger S-06)

**On local staging only, never on pilotix.online.** Made-up data only (P4-01: 5 shops × 50,000 orders, about 1.6 million
steps of history). Script: [`scripts/slow-queries.mjs`](../scripts/slow-queries.mjs) (it refuses any address that is not
this PC). The regression test: `packages/core/src/test/slowqueries.test.ts`.

## How to run it

```bash
bash scripts/staging-local.sh --down      # the database below must be made with pg_stat_statements loaded
docker volume create pilotix-staging-pgdata
docker run -d --name pilotix-staging-pg -e POSTGRES_DB=pilotix -e POSTGRES_USER=pilotix -e POSTGRES_PASSWORD=pilotix_staging \
  -p 127.0.0.1:55432:5432 -v pilotix-staging-pgdata:/var/lib/postgresql/data postgres:16-alpine \
  -c shared_preload_libraries=pg_stat_statements -c pg_stat_statements.max=10000 -c track_io_timing=on
bash scripts/staging-local.sh --big --keep                                                   # ~3.5 min
docker exec pilotix-staging-pg psql -U pilotix -d pilotix -c 'VACUUM (ANALYZE)'
node scripts/slow-queries.mjs                                                                # ~30 s
```

It calls 32 screens and actions of the shop `load-1` five times each, one person at a time, ranks the queries by their
mean time (`pg_stat_statements`), then calls each once more with `auto_explain` to keep the real plans
(`EXPLAIN ANALYZE, BUFFERS`, with the app's own role and shop filter) in `.staging/slow-<time>.json` (not in git).

## What was slow, and what changed (24 Dec 2026)

| Query | Before | After | Why it was slow | Change |
|---|---|---|---|---|
| Dépôt › Statistiques: the parcels sent | 432 ms, 515,000 blocks | 67 ms | Two looks in the history **per parcel** (5,257 parcels), each through the 27 monthly parts of `order_events` | `faults.ts › sentOf`: the history of all these parcels read once |
| Dépôt › Statistiques: the parcels that came back | 423 ms, 316,000 blocks | 48 ms | The cancel day worked out twice for every parcel that ever came back, before the period was applied | `statusday.ts › cancelledInSql`: the same rule, once, only for the parcels the period's hint keeps |
| **Suivi › Statistiques** | **11,124 ms** | 102 ms | PostgreSQL's JIT compiler: about 11 s spent preparing a query that runs in 0.1 s (tried on and off: 10,996 / 92 ms) | `dbpools.ts › DB_SESSION_OPTIONS`: JIT off on every connection of the server |
| Suivi › Résolu, and the Suivi counters (read all day) | 399 ms | 39 ms | The rule of « Sauvé » asked for each of the 4,145 parcels delivered in 30 days, about ten looks each | `alerttouch.ts › savedHintSql`: first the parcels with a line the rule needs, then the same rule on those |
| Tableau de bord: the last activity (6 lines) | 87 ms | not in the 20 slowest any more | Every step of the shop read and sorted to show six | `stats.ts`: the last two days first, the whole history only when they hold fewer than six |
| « phone = X OR phone2 = X » (open, save, search, swap) | 17.5 ms, every order of the shop read | not in the 20 slowest any more | No index on `phone2` | New step `173_phone2_index`: `orders (shop_id, phone2) WHERE phone2 IS NOT NULL` (16 kB here) |

The answers are the same: the test compares each rewritten query with the plain rule, order by order. The rules themselves
(the cancel day, « Sauvé ») are not touched, and the pay still asks « Sauvé » its own way.

The Suivi screens were added after the first review, which found them missing: their « before » is measured with the
first four lines already changed. The live server runs the same PostgreSQL image with JIT not turned off, so it should have the
same slowness; it was not measured there.

**Not added:** an index on `order_events (at)` would also have fixed the last activity (99 → 7 ms), but every step written
would pay for it; asking for two days costs nothing. No other missing index showed in the 20 slowest.

### The screens, before and after (median of 5 calls; one run each, so a few ms either way is noise)

| Screen | Before | After |
|---|---|---|
| Confirmation: counts | 52 ms | 42 ms |
| Confirmation: Nouvelles | 76 ms | 62 ms |
| Confirmation: En attente | 88 ms | 73 ms |
| Confirmation: Confirmées | 84 ms | 58 ms |
| Confirmation: Livrées | 104 ms | 80 ms |
| Confirmation: search 0555 | 30 ms | 24 ms |
| Commandes: all | 52 ms | 47 ms |
| Commandes: search a phone | 67 ms | 24 ms |
| Dépôt: counts | 32 ms | 27 ms |
| Dépôt: pick list | 14 ms | 10 ms |
| Dépôt: Préparées | 36 ms | 30 ms |
| Dépôt: Dispatchées | 35 ms | 30 ms |
| Dépôt: Retours | 41 ms | 29 ms |
| Suivi: counts | 501 ms | 141 ms |
| Suivi: enlivraison | 41 ms | 43 ms |
| Suivi: alertes | 117 ms | 116 ms |
| Suivi: alertes_new | 167 ms | 166 ms |
| Suivi: annules | 198 ms | 195 ms |
| Suivi: livres | 55 ms | 52 ms |
| Suivi: resolus | 426 ms | 67 ms |
| Suivi: statistiques | 11,195 ms | 142 ms |
| Stats: overview2 | 187 ms | 74 ms |
| Stats: board confirmation | 607 ms | 427 ms |
| Stats: board dépôt | 222 ms | 195 ms |
| Stats: board suivi | 129 ms | 105 ms |
| Stats: confirmation.overview | 666 ms | 566 ms |
| Stats: confirmation.delivery | 11 ms | 10 ms |
| Stats: depot.stats | 1,015 ms | 160 ms |
| Open an order | 32 ms | 24 ms |
| Menu counts (agent) | 98 ms | 83 ms |
| Next customer (agent) | 11 ms | 8 ms |
| Confirm an order | 79 ms | 71 ms |

### The 20 slowest queries, after

| # | Mean | Blocks read | Query |
|---|---|---|---|
| 1 | 101.8 ms | 75,918 | `SELECT o.id,o.follow_status,o.sub_status,o.ext_status,o.shipped_at,o.delivered_at,o.delivery_attempts,o.done_a…` |
| 2 | 60.6 ms | 205,215 | `WITH s AS MATERIALIZED (SELECT o.id, o.ref, o.customer_name, o.shipped_at, o.confirmed_at FROM sales o WHERE o…` |
| 3 | 39.8 ms | 41,579 | `SELECT o.id FROM sales o WHERE o.follow_status IN ($3,$4) AND o.id IN (SELECT d.id FROM (SELECT b.id, coalesce…` |
| 4 | 38.8 ms | 162,186 | `WITH d AS MATERIALIZED (SELECT o.id FROM orders o WHERE o.follow_status = $2 AND o.delivered_at >= $1), m AS M…` |
| 5 | 28 ms | 6,327 | `SELECT o.*, GREATEST(o.last_call_at, (SELECT e.at FROM order_events e WHERE e.order_id = o.id AND e.kind = $5 …` |
| 6 | 27.8 ms | 41,829 | `SELECT o.*, GREATEST(o.last_call_at, (SELECT e.at FROM order_events e WHERE e.order_id = o.id AND e.kind = $5 …` |
| 7 | 25.8 ms | 21,895 | `SELECT DISTINCT ON (e.order_id, e.to_value) e.order_id AS o, e.user_id AS u, e.to_value AS s, e.at, o.confirme…` |
| 8 | 21.4 ms | 31,373 | `SELECT DISTINCT ON (e.order_id, e.user_id) e.order_id AS o, e.user_id AS u, e.to_value AS s, o.came, to_char((…` |
| 9 | 20.3 ms | 37,188 | `SELECT o.id, (SELECT count(*)::int FROM order_events c WHERE c.order_id = o.id AND c.user_id IS NOT NULL AND c…` |
| 10 | 18.4 ms | 2,211 | `SELECT conf_status AS k, count(*)::int AS n FROM sales o WHERE $1 GROUP BY 1…` |
| 11 | 15.9 ms | 31,373 | `SELECT e.user_id AS u, count(*)::int AS n FROM order_events e JOIN sales o ON o.id = e.order_id WHERE e.kind =…` |
| 12 | 15.3 ms | 2,200 | `SELECT count(*) FILTER (WHERE follow_status = $2)::int AS alertes, count(*) FILTER (WHERE follow_status = $3 A…` |
| 13 | 15.2 ms | 2,211 | `SELECT count(*)::int AS n FROM orders WHERE (follow_status = $2 AND (send_error IS NOT NULL OR prepared_at <= …` |
| 14 | 14.8 ms | 2,211 | `SELECT count(*)::int AS n FROM orders o WHERE NOT o.is_exchange…` |
| 15 | 14.6 ms | 2,200 | `SELECT follow_status AS k, count(*)::int AS n FROM sales WHERE follow_status IS NOT NULL GROUP BY 1…` |
| 16 | 14.5 ms | 2,211 | `SELECT count(*)::int n FROM sales…` |
| 17 | 14.3 ms | 37,055 | `SELECT id, follow_agent_id AS u, to_char((coalesce(returned_at, returning_at, updated_at)) + interval $4, $5) …` |
| 18 | 14.1 ms | 40,299 | `SELECT o.id, nullif(split_part(coalesce((SELECT e.note FROM order_events e WHERE e.order_id = o.id AND e.kind …` |
| 19 | 13.3 ms | 2,211 | `SELECT count(*) FILTER (WHERE follow_status = $3 AND COALESCE(sub_status, $4) <> $5)::int AS alerts, count(*) …` |
| 20 | 12.8 ms | 2,214 | `SELECT count(*)::int AS n, count(*) FILTER (WHERE o.follow_status = $2)::int AS delivered, count(*) FILTER (WH…` |

## What it does not fix

- `confirmation.overview` and the confirmation board stay the slowest screens: no single query of theirs is slow any
  more (all under 40 ms); they add up many queries and work in the server's code. Not an index matter.
- The counts (« how many orders per status ») read all the shop's orders through the shop's index, 15–19 ms at 50,000
  orders: they need every one of them.
- `orders.ts › deliveredReport` and `cancelReport` write the cancel day the old way (twice, beside the hint). They are not
  among the screens measured here and carry money: left as they are, a next measure can move them to `cancelledInSql`.

- Résolu's gain depends on how many delivered parcels have a line the rule needs: on made-up lines the review saw 117 ms for
  539 when few have one, but 1,036 ms for 379 when 70 % do. The live share is not known: look at `suivi.counts` in the
  Doctor after it is live.
- A `DATABASE_URL` that carries its own `options=` replaces `DB_SESSION_OPTIONS` (JIT on again). The live one has none.

## Indexes never read by these 32 screens

Listed, **none removed**: other screens, imports, couriers' answers and searches use some of them, and only the live
server's own counts (`pg_stat_user_indexes`, over weeks) can say that one is useless. All those of `orders`, `customers`,
`order_items` and `order_events` with no read (size here; « unique » ones also keep a rule and stay whatever happens):

- `orders_phone_trgm` (orders, 18 MB)
- `customers_name_trgm` (customers, 15 MB)
- `orders_name_trgm` (orders, 15 MB)
- `orders_own_tracking` (orders, 10 MB, unique)
- `order_items_pkey` (order_items, 9 MB, unique)
- `orders_ref_upper` (orders, 8 MB)
- `orders_ref_key` (orders, 8 MB, unique)
- `orders_tracking` (orders, 5 MB)
- `orders_tracking_upper` (orders, 5 MB)
- `orders_fee_wait` (orders, 272 kB)
- `orders_handover` (orders, 40 kB)
- `customers_blacklisted` (customers, 16 kB)
- `orders_px_cat` (orders, 16 kB)
- `orders_utm_group` (orders, 16 kB)
- `orders_conf_manager_idx` (orders, 16 kB)
- `orders_awareness` (orders, 16 kB)
- `orders_ext_order` (orders, 8 kB, unique)
- `orders_follow_manager_idx` (orders, 8 kB)
- `orders_conf_agency` (orders, 8 kB)
- `orders_follow_agency` (orders, 8 kB)
- `orders_fee_handover` (orders, 8 kB)
- `orders_reorder_of` (orders, 8 kB)
- in the months of `order_events`: `…_shop_id_user_id_at_idx`

The first ones to look at on the live counts: `orders_tracking`, beside `orders_tracking_upper` and
`orders_company_tracking`.

## The test

`slowqueries.test.ts` runs the lists of Confirmation, Dépôt and Suivi, the search by phone and the statistics on six
made-up shops, catches the real SQL and asks PostgreSQL how it does it. It fails when:

- any of them reads the whole table `orders` or a whole month of `order_events`;
- a **list** reads nearly all its shop's orders (90 %) or a third of its history, even through an index. The counts and the
  statistics are not held to this: they need all the shop's orders;
- one phone reads more than a few orders; the history is read once per parcel again; a rewritten query no longer gives
  the same orders as its plain rule; a pool of the server forgets `DB_SESSION_OPTIONS`.

Its limit: it is a small database; a query that is only slow at 50,000 orders is found by the script, not by the test.

## Going back

Revert the commits. The index can stay (it changes no answer) or go in a new step: `DROP INDEX IF EXISTS orders_phone2`.
