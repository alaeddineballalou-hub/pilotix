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

It calls 24 screens and actions of the shop `load-1` five times each, one person at a time, ranks the queries by their
mean time (`pg_stat_statements`), then calls each once more with `auto_explain` to keep the real plans
(`EXPLAIN ANALYZE, BUFFERS`, with the app's own role and shop filter) in `.staging/slow-<time>.json` (not in git).

## What was slow, and what changed (24 Dec 2026)

| Query | Before | After | Why it was slow | Change |
|---|---|---|---|---|
| Dépôt › Statistiques: the parcels sent | 432 ms, 515,000 blocks | 67 ms | Two looks in the history **per parcel** (5,257 parcels), each through the 27 monthly parts of `order_events` | `faults.ts › sentOf`: the history of all these parcels read once |
| Dépôt › Statistiques: the parcels that came back | 423 ms, 316,000 blocks | 48 ms | The cancel day worked out twice for every parcel that ever came back, before the period was applied | `statusday.ts › cancelledInSql`: the same rule, once, only for the parcels the period's hint keeps |
| Tableau de bord: the last activity (6 lines) | 87 ms | not in the 20 slowest any more | Every step of the shop read and sorted to show six | `stats.ts`: the last two days first, the whole history only when they hold fewer than six |
| « phone = X OR phone2 = X » (open, save, search, swap) | 17.5 ms, every order of the shop read | not in the 20 slowest any more | No index on `phone2` | New step `173_phone2_index`: `orders (shop_id, phone2) WHERE phone2 IS NOT NULL` (16 kB here) |

The answers are the same: the test compares the two rewritten statistics with the plain rules, order by order.

**Not added:** an index on `order_events (at)` would also have fixed the last activity (99 → 7 ms), but every step written
would pay for it; asking for two days costs nothing. No other missing index showed in the 20 slowest.

### The screens, before and after (median of 5 calls; one run each, so a few ms either way is noise)

| Screen | Before | After |
|---|---|---|
| Confirmation: counts | 52 ms | 46 ms |
| Confirmation: Nouvelles | 76 ms | 67 ms |
| Confirmation: En attente | 88 ms | 79 ms |
| Confirmation: Confirmées | 84 ms | 64 ms |
| Confirmation: Livrées | 104 ms | 92 ms |
| Confirmation: search 0555 | 30 ms | 25 ms |
| Commandes: all | 52 ms | 49 ms |
| Commandes: search a phone | 67 ms | 25 ms |
| Dépôt: counts | 32 ms | 29 ms |
| Dépôt: pick list | 14 ms | 12 ms |
| Dépôt: Préparées | 36 ms | 31 ms |
| Dépôt: Dispatchées | 35 ms | 33 ms |
| Dépôt: Retours | 41 ms | 31 ms |
| Stats: overview2 | 187 ms | 83 ms |
| Stats: board confirmation | 607 ms | 437 ms |
| Stats: board dépôt | 222 ms | 186 ms |
| Stats: board suivi | 129 ms | 120 ms |
| Stats: confirmation.overview | 666 ms | 615 ms |
| Stats: confirmation.delivery | 11 ms | 11 ms |
| Stats: depot.stats | 1015 ms | 166 ms |
| Open an order | 32 ms | 25 ms |
| Menu counts (agent) | 98 ms | 91 ms |
| Next customer (agent) | 11 ms | 10 ms |
| Confirm an order | 79 ms | 91 ms |

### The 20 slowest queries, after

| # | Mean | Blocks read | Query |
|---|---|---|---|
| 1 | 66.9 ms | 205,202 | `WITH s AS MATERIALIZED (SELECT o.id, o.ref, o.customer_name, o.shipped_at, o.confirmed_at FROM sales o WHERE o…` |
| 2 | 48.1 ms | 41,581 | `SELECT o.id FROM sales o WHERE o.follow_status IN ($3,$4) AND o.id IN (SELECT d.id FROM (SELECT b.id, coalesce…` |
| 3 | 35.5 ms | 6,329 | `SELECT o.*, GREATEST(o.last_call_at, (SELECT e.at FROM order_events e WHERE e.order_id = o.id AND e.kind = $5 …` |
| 4 | 29.1 ms | 21,913 | `SELECT DISTINCT ON (e.order_id, e.to_value) e.order_id AS o, e.user_id AS u, e.to_value AS s, e.at, o.confirme…` |
| 5 | 23.3 ms | 31,391 | `SELECT DISTINCT ON (e.order_id, e.user_id) e.order_id AS o, e.user_id AS u, e.to_value AS s, o.came, to_char((…` |
| 6 | 18.9 ms | 2,215 | `SELECT conf_status AS k, count(*)::int AS n FROM sales o WHERE $1 GROUP BY 1…` |
| 7 | 16.5 ms | 37,055 | `SELECT id, follow_agent_id AS u, to_char((coalesce(returned_at, returning_at, updated_at)) + interval $4, $5) …` |
| 8 | 16.5 ms | 40,305 | `SELECT o.id, nullif(split_part(coalesce((SELECT e.note FROM order_events e WHERE e.order_id = o.id AND e.kind …` |
| 9 | 15.8 ms | 2,215 | `SELECT count(*)::int AS n FROM orders WHERE (follow_status = $2 AND (send_error IS NOT NULL OR prepared_at <= …` |
| 10 | 15.8 ms | 31,391 | `SELECT e.user_id AS u, count(*)::int AS n FROM order_events e JOIN sales o ON o.id = e.order_id WHERE e.kind =…` |
| 11 | 15.7 ms | 2,200 | `SELECT follow_status AS k, count(*)::int AS n FROM sales WHERE follow_status IS NOT NULL GROUP BY 1…` |
| 12 | 15.4 ms | 2,215 | `SELECT count(*)::int AS n FROM orders o WHERE NOT o.is_exchange…` |
| 13 | 15.4 ms | 2,215 | `SELECT count(*)::int n FROM sales…` |
| 14 | 15.2 ms | 2,215 | `SELECT count(*) FILTER (WHERE follow_status = $3 AND COALESCE(sub_status, $4) <> $5)::int AS alerts, count(*) …` |
| 15 | 14.8 ms | 2,215 | `SELECT count(*) FILTER (WHERE follow_status = $2)::int AS todo, count(*) FILTER (WHERE follow_status = $3 AND …` |
| 16 | 14.7 ms | 6,404 | `SELECT o.*, GREATEST(o.last_call_at, (SELECT e.at FROM order_events e WHERE e.order_id = o.id AND e.kind = $5 …` |
| 17 | 14.4 ms | 2,218 | `SELECT count(*)::int AS n, count(*) FILTER (WHERE o.follow_status = $2)::int AS delivered, count(*) FILTER (WH…` |
| 18 | 13.8 ms | 4,939 | `SELECT order_id, min(at) AS at FROM order_events WHERE kind IN ($2, $3) AND user_id IS NOT NULL AND order_id =…` |
| 19 | 13.6 ms | 2,201 | `SELECT o.follow_status AS k, count(*)::int AS n FROM sales o WHERE o.follow_status IS NOT NULL AND (o.agent_id…` |
| 20 | 13.2 ms | 24,246 | `SELECT i.variant_id, sum(i.qty)::int AS n FROM order_items i JOIN orders o ON o.id = i.order_id WHERE i.varian…` |

## What it does not fix

- `confirmation.overview` and the confirmation board stay the slowest screens: no single query of theirs is slow any
  more (all under 40 ms); they add up many queries and work in the server's code. Not an index matter.
- The counts (« how many orders per status ») read all the shop's orders through the shop's index, 15–19 ms at 50,000
  orders: they need every one of them.
- `orders.ts › deliveredReport` and `cancelReport` write the cancel day the old way (twice, beside the hint). They are not
  among the screens measured here and carry money: left as they are, a next measure can move them to `cancelledInSql`.

## Indexes never read by these 24 screens

Listed, **none removed**: other screens, imports, couriers' answers and searches use some of them, and only the live
server's own counts (`pg_stat_user_indexes`, over weeks) can say that one is useless. Over 4 MB here, unique ones left out:

- `orders_phone_trgm` (orders, 18 MB)
- `customers_name_trgm` (customers, 15 MB)
- `orders_name_trgm` (orders, 15 MB)
- `orders_ref_upper` (orders, 8 MB)
- `orders_tracking_upper` (orders, 5 MB)
- `orders_tracking` (orders, 5 MB)

Also `order_events_user` (`user_id, at`), about 10 MB a month here. In the code it serves `assign.ts` and the agents'
« last call » of `stats.ts`. The first ones to look at on the live counts: it and `orders_tracking`, beside
`orders_tracking_upper` and `orders_company_tracking`.

## The test

`slowqueries.test.ts` runs Confirmation, Dépôt, Suivi, Statistiques and the search by phone on six made-up shops, catches
the real SQL and asks PostgreSQL how it would do it: a full read of `orders` or of a month of `order_events` fails the
build. It also fails when one phone reads more than a few orders, or when the history is read once per parcel again.
Its limit: it is a small database; a query that is only slow at 50,000 orders is found by the script, not by the test.

## Going back

Revert the commit. The index can stay (it changes no answer) or go in a new step: `DROP INDEX IF EXISTS orders_phone2`.
