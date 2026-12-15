# Speed baseline — before making anything faster (ledger P4-02)

**On local staging only, never on pilotix.online.** Made-up data only (P4-01's big data). Script:
[`scripts/perf-baseline.mjs`](../scripts/perf-baseline.mjs) (it refuses any address that is not this PC). Every later
speed change (P4-03 and after, S-06's indexes) is measured again the same way and compared with the table below.

## How to run it

```bash
bash scripts/staging-local.sh --big --keep      # staging + 5 shops × 50,000 orders, server on :3100
node scripts/perf-baseline.mjs                  # 5 runs; writes .staging/perf-<time>.json (not in git), prints the table
bash scripts/staging-local.sh --down            # afterwards
```

Each run confirms about 115 made-up orders and locks some: build staging again (`--down`, then `--big --keep`) before
every baseline, so two baselines start from the same data.

Options: `RUNS` (5), `SAMPLES` (20 calls per screen per run), `WARMUP` (3 calls not counted), `SHOP` (1).

What it measures: **one person at a time** (no load — how much load Pilotix holds is R-08, [load.md](load.md)), on the
made-up shop `load-1` (50,000 orders over 12 months, about 45,000 customers, 310,000 events): its owner for the managers'
screens, its first agent (`agent1@load-1.pilotix.test`) for the agent's own clicks. Each line is the call the page makes,
with the input the web app sends (`apps/web/src/pages/confirmation`, `depot`, `dashboard`; the Tableau de bord's period
is written by hand as the last 30 days up to now, and « Retours » is sorted by `updated_at`), so a time here is the
server's answer time for that screen, measured from the test program on the same PC (no network, no browser drawing).

- The Statistiques periods are « 30 derniers jours ». The Tableau de bord's boards keep an answer 20 s
  (`board.ts › boardCache`): the script moves the period's end by one millisecond each call, so every call is worked
  out — the time a manager waits when the board is opened after the cache ran out, not a cache hit.
- « confirm an order »: a different order « à appeler » each call (made-up orders of `load-1`), confirmed.
- « next customer »: `orders.next` with an empty `skip` (checked once: it answers a real order). An order already
  locked by the same agent can be picked again, so after the first call it may give the same order back: a light case
  of « Commande suivante », not a new order each time.
- The made-up owners have no number on their account: the script's login saves a made-up 0699… number (staging has
  no WhatsApp code), as a person does at first login.

## Results — 15 Dec 2026

PC: AMD Ryzen 7 5700X (8 cores / 16 threads), 16 GB, Windows 11, Node 26, PostgreSQL 16 and Redis 7 in Docker (staging
database 1.1 GB, 252,415 orders: the demo shop + `load-1`…`load-5`), one server process (as live). App code of
`origin/main` `77396707e` (the measure ran on `703ba2e41` = that + this script only). 5 runs × 20 calls after 3 warm-up
calls, no error in any run.

| Page | Screen / action | Call | p50 (median of 5 runs) | **p95 (median of 5 runs)** | p95 lowest – highest run |
|---|---|---|---|---|---|
| Confirmation | counts (the tabs) | `confirmation.counts` | 37 ms | **40 ms** | 39 – 57 ms |
| Confirmation | Nouvelles, 50 rows | `confirmation.list` | 58 ms | **74 ms** | 60 – 80 ms |
| Confirmation | En attente, 50 rows | `confirmation.list` | 61 ms | **74 ms** | 73 – 81 ms |
| Confirmation | Confirmées, 50 rows | `confirmation.list` | 58 ms | **59 ms** | 58 – 104 ms |
| Confirmation | Livrées, 50 rows | `confirmation.list` | 84 ms | **90 ms** | 90 – 132 ms |
| Confirmation | search by phone | `confirmation.list` | 22 ms | **27 ms** | 22 – 33 ms |
| Confirmation | meta | `confirmation.meta` | 9 ms | **9 ms** | 9 – 14 ms |
| Dépôt | counts (the tabs) | `depot.counts` | 25 ms | **26 ms** | 25 – 36 ms |
| Dépôt | À préparer (pick list) | `depot.pickList` | 10 ms | **11 ms** | 10 – 14 ms |
| Dépôt | Préparées, 50 rows | `orders.list` | 29 ms | **30 ms** | 29 – 41 ms |
| Dépôt | Dispatchées, 50 rows | `orders.list` | 30 ms | **32 ms** | 29 – 43 ms |
| Dépôt | Retours, 50 rows | `orders.list` | 30 ms | **32 ms** | 29 – 39 ms |
| Statistiques | Tableau de bord: vue d'ensemble | `stats.overview2` | 129 ms | **138 ms** | 135 – 173 ms |
| Statistiques | Tableau de bord: confirmation | `stats.board` | 384 ms | **399 ms** | 394 – 559 ms |
| Statistiques | Tableau de bord: dépôt | `stats.board` | 173 ms | **182 ms** | 171 – 287 ms |
| Statistiques | Tableau de bord: suivi | `stats.board` | 108 ms | **115 ms** | 109 – 135 ms |
| Statistiques | Confirmation › Statistiques: overview | `confirmation.overview` | 643 ms | **682 ms** | 653 – 758 ms |
| Statistiques | Confirmation › Statistiques: livraison | `confirmation.delivery` | 9 ms | **12 ms** | 11 – 14 ms |
| Statistiques | Dépôt › Statistiques | `depot.stats` | 854 ms | **884 ms** | 879 – 1,020 ms |
| Common actions | open an order | `orders.get` | 22 ms | **23 ms** | 22 – 29 ms |
| Common actions | order counts (menu) | `orders.counts` | 90 ms | **91 ms** | 80 – 109 ms |
| Common actions | agent: next customer to call | `orders.next` | 10 ms | **10 ms** | 8 – 12 ms |
| Common actions | confirm an order | `orders.setConf` | 70 ms | **79 ms** | 78 – 127 ms |

## What it says

- Every list and every common action answers in **under 100 ms** at p95 on a 50,000-order shop: Confirmation and Dépôt
  lists are not where time goes today, for one person.
- The slow ones are **Statistiques**: `depot.stats` (884 ms), `confirmation.overview` (682 ms) and the confirmation board
  (399 ms). They are worked out from all the period's orders and events at each call; those three are the first
  candidates for S-06 (indexes, measured with `EXPLAIN`) — not changed here.
- Made-up data is not real data: a time here can be lower than on a real shop where the made-up orders are simpler
  (e.g. `confirmation.delivery`, 12 ms; not looked into). Not measured here: the web downloads (P4-03 measures them)
  and the phone app (P4-05).
- Under load the same calls are slower (R-08: `orders.list` p95 333 ms at 500 people at once): this table is the time of
  the work itself, the load test the time when many share the server.
