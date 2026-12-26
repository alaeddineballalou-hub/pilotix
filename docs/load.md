# Load test — how many people Pilotix holds at once (ledger R-08)

**On local staging only, never on pilotix.online.** Made-up data only (P4-01's big data). Script:
[`scripts/load-test.mjs`](../scripts/load-test.mjs) (it refuses any address that is not this PC).

## How to run it

```bash
TRUST_PROXY=loopback bash scripts/staging-local.sh --big --keep      # staging + 5 shops × 50,000 orders, server on :3100
DATABASE_URL=postgres://pilotix:pilotix_staging@127.0.0.1:55432/pilotix node scripts/load-test.mjs
bash scripts/staging-local.sh --down                                  # afterwards
```

`TRUST_PROXY=loopback` lets each made-up person have its own address (`X-Forwarded-For`), like real customers behind
Caddy: the per-address limits (`shared › rate-limits.ts`) are not what this measures. Options: `LEVELS` (default
`100,500,1000`), `HOLD` seconds per level (60), `RAMP` (10), `AGENT_SHARE` (0.3), `MAX_ERRORS` (0.05) and `SLOW_MS`
(2000): the climb stops at the first level above either. Each run writes `.staging/load-<time>.json` (not in git).

What one made-up person does:

- **an agent** (30 %): one of the load shops' 40 confirmation agents per shop (`agentN@load-S.pilotix.test`), its live
  updates open (Socket.IO `/live`); lists « à appeler » (`orders.list`, 50 rows), opens one (`orders.get`), confirms
  about a third (`orders.setConf`), reads the counts now and then (`orders.counts`), 1–5 s between clicks;
- **a customer** (70 %): opens one of the demo shop's 16 landing pages (`GET lp/:slug`), reads the page's signed
  challenge as the browser does, stays 8–20 s (reading, filling the form), solves the page's proof of work and orders
  (`POST lp/:slug/order`); then the next customer, from a new address.

« Errors » are failures only: 5xx, 429, 401/403, no answer within 30 s. A 400 that is the app's own answer to the click
is counted apart as « refused » — here mostly « cette commande ne vous est pas donnée » (an agent confirming an order
of the « à appeler » list given to another agent) and a few « … n'est pas une commune de la liste officielle » (a
commune of the made-up data): the app's rules, not the load.

The load shops have 200 agent accounts (5 × 40): at 1 000 at once (300 agents) 100 accounts run two agents each, with
two live connections each.

## Results — 15 Dec 2026

PC: Windows 11, Node 26, PostgreSQL 16 and Redis 7 in Docker, one server process (as live), commit `32ee09113` + this
change. The test and the server share the PC: « test's own lag » is how late the test's own clock ran (its times are
up to that much too long). Database connections are read every 2 s: « busy » is the highest of those reads.

### Default settings (`DB_POOL_MAX` 20, `DB_PUBLIC_POOL_MAX` 6)

| At once | Requests/s | p95 all | Errors | Refused | Server memory max | DB connections max (busy) | Server CPU avg / max (one core = 100 %) | Test's own lag p99 | Live failed |
|---|---|---|---|---|---|---|---|---|---|
| 100 | 17.3 | 736 ms | 0 % | 5 | 225 MB | 15 (0) | 9 / 21 % | 294 ms | 0 |
| 500 | 84.2 | 814 ms | 0 % | 10 | 313 MB | 26 (0) | 38 / 63 % | 311 ms | 0 |
| 1 000 | 113.5 | 20 588 ms | **1.27 %** | 29 | 496 MB | 33 (23) | 52 / 91 % | 415 ms | 0 |

| At once | Action | n | p50 | p95 | p99 |
|---|---|---|---|---|---|
| 100 | orders.list | 483 | 28 ms | 92 ms | 293 ms |
| 100 | orders.counts | 156 | 86 ms | 165 ms | 315 ms |
| 100 | landing page | 302 | 24 ms | 52 ms | 299 ms |
| 100 | landing order ¹ | 241 | 629 ms | 836 ms | 969 ms |
| 500 | orders.list | 2 230 | 68 ms | 333 ms | 392 ms |
| 500 | orders.counts | 608 | 168 ms | 478 ms | 544 ms |
| 500 | orders.get | 330 | 96 ms | 367 ms | 421 ms |
| 500 | landing page | 1 467 | 115 ms | 907 ms | 1 481 ms |
| 500 | landing order ¹ | 1 171 | 733 ms | 895 ms | 998 ms |
| 1 000 | orders.list | 4 162 | 294 ms | 1 186 ms | 1 941 ms |
| 1 000 | orders.counts | 1 167 | 752 ms | 2 135 ms | 2 780 ms |
| 1 000 | orders.get | 456 | 490 ms | 1 888 ms | 2 354 ms |
| 1 000 | **landing page** | 1 524 | **7 483 ms** | **30 003 ms** (no answer) | 30 278 ms |
| 1 000 | landing order ¹ | 758 | 14 285 ms | 24 296 ms | 25 578 ms |

¹ An order's answer is never faster than 250–600 ms on purpose (`api.ts › orderFloor`: a blocked order must not be
told apart by its speed).

Live updates: every agent's connection opened and none dropped at any level (300 at 1 000). Orders placed by the
customers: 241 at 100, 1 171 at 500, only 758 at 1 000 (fewer than at 500).

A first run the same day gave the same picture with a slower landing page at 500 (p95 2 461 ms, p99 2 600 ms): the
times at 500 vary between runs. A second run at 1 000 with the default settings (35 s) had the landing page as slow
(p50 8.2 s, p95 20.2 s) but no request without an answer: at 1 000 the pages are always far too slow, and sometimes
customers get nothing.

### The first thing that breaks: the customers' 6 database connections

At 1 000 at once (700 customers, 300 agents), **the landing pages stop answering**: median 7.5 s, p95 at the 30 s
limit, 1.27 % of all requests (all of them landing pages) never answered; fewer orders arrive than at 500. The agents'
screens stay usable (p95 1–2 s) and the server's CPU still has room (52 % of one core on average).

Why: the landing pages and their orders use their own pool of **6** database connections (`DB_PUBLIC_POOL_MAX`,
`apps/server/src/config.ts`: « busy screens never make a customer wait »), and a page is built with about 15 queries
one after the other. 700 customers queue for those 6. Shown three ways:

1. **Pool for the screens raised, customers' pool left at 6** (`DB_POOL_MAX=40`): agents faster (`orders.list` p50
   93 ms instead of 294 ms) but landing pages worse — median at the 30 s limit, 21.6 % of requests failed, no order
   placed at all.
2. **The queue outlives the customers.** A customer who gives up (30 s) does not take their page off the queue: after
   that run stopped, one more page asked by hand waited **247 s** — the server was still building pages for customers
   long gone. Nothing limits how long a page may wait for a connection.
3. **Customers' pool at 20** (`DB_PUBLIC_POOL_MAX=20`, the rest as default), 1 000 at once again: **0 % errors**,
   landing page p50 5.8 s / p95 16.7 s (was 7.5 s / 30 s), **1 456 orders** placed (was 758). Behind it the next limits
   show: the database itself (38 connections busy, agents' p95 2–4 s: `orders.counts` p95 3 969 ms, the slowest) and
   the single server process (CPU peaks 109 % of one core).

So one server copy as it runs today holds **500 people at once** without an error (p95 0.8–2.5 s depending on the
run, the landing page the slowest) and fails its customers before 1 000. How many people are on the live server at once on a busy day is not measured yet (the
counts per route of S-15b give requests per minute, not people).

### What takes each limit

| Limit | Seen at | Taken by |
|---|---|---|
| The customers' 6 connections: pages queue, no waiting limit, abandoned pages still built | 1 000 | **R-08a**: 20 connections (below) |
| The database: 38 connections busy at once (the two pools' limits together: 20 + 20) and `orders.counts` the slowest agents' action | 1 000 (with R-08a's fix) | S-06 (slow queries), S-03 (caching) |
| One server process (one core) | 1 000 (peaks over 100 %) | S-11 (background work out), S-05 / S-01 (2+ copies) |
| Per-address limits (`shared › rate-limits.ts`) | not measured here (each person its own address) | S-04 |

Not measured here: pictures and videos of the pages (Cloudflare keeps them, S-02), Dellal and the other AI work, the
courier syncs and the night jobs running during the load, and a real phone network. The test itself runs on the same
PC as the server: on a machine of its own the times would be a little shorter, and the limits are the same.

## R-08a — the customers' connections at 20 (15 Dec 2026)

Change: `DB_PUBLIC_POOL_MAX` 6 → **20** by default (`packages/core/src/dbpools.ts › DB_POOLS`, read by
`apps/server/src/config.ts`). Same PC, same data (5 × 50,000 orders), same script, commit `594c704bb` and its fix.

| Customers' connections, waiting limit | At once | Errors | Orders placed | Landing page p50 / p95 | Landing order p50 / p95 | Page asked right after the load |
|---|---|---|---|---|---|---|
| 6, none (R-08, before) | 1 000 | 1.27 % | 758 | 7.5 s / 30 s (no answer) | 14.3 s / 24.3 s | **247 s** |
| **20, none (R-08a, the new default)** — run 1 | 1 000 | **0 %** | **1 485** | 5.5 s / 17.3 s | 3.7 s / 6.1 s | — |
| 20, none — run 2 | 1 000 | 0 % | — | 6.0 s / 17.5 s | — | — |
| 20, none — run 3 | 1 000 | 0 % | — | 5.4 s / 16.6 s | — | **0.05 s** |
| 20, limit 5 s | 1 000 | 10.9 % | 710 (700 more answered « réessayez ») | 5.5 s / 12.8 s | 5.4 s / 13.2 s | — |
| 20, limit 20 s | 1 000 | 8.45 % | 700 (680 pages answered « réessayez ») | 20.0 s / 21.6 s | 4.2 s / 5.1 s | — |

At 100 and 500 at once the new default gives the same picture as R-08 (0 % errors; p95 655 ms at 100, 906 ms at 500;
the waiting limit never came into play there). Runs 1–3 and the 20 s run each started at 1 000 straight away
(`LEVELS=1000`); the 5 s run climbed 100 → 500 → 1 000.

**What this shows**

1. **20 connections remove the queue.** 0 errors at 1 000, about twice the orders of the 6, and no backlog: a page asked
   by hand the moment the load stopped answered in 0.05 s (247 s with 6). Abandoned pages are no longer built minutes
   later, so the waiting limit that R-08 proposed against them is not needed.
2. **A waiting limit hurts the customers.** With 5 s or 20 s, about half the customers' orders or pages were answered
   « réessayez » (503) instead of waiting: a refused customer tries again sooner, which only adds to the queue. So the
   limit is **off by default** (`DB_PUBLIC_WAIT_MS` = 0). It stays available for an emergency: set a number of ms
   and a page that got no connection in time answers at once — a browser opening a page gets a small page in French and
   Arabic that loads again by itself after 5 s (`core.busyPageHtml`), an order gets « Beaucoup de monde en ce moment :
   réessayez dans quelques secondes. » with `Retry-After: 5` (the landing page already asks to try again on any
   failed order).
   Two things to know before turning it on: the same timer also counts the time to open a new connection (a slow
   database answers « réessayez » too), and a few public calls swallow any error by design — the WhatsApp opt-in, the
   lead capture and the push receipt drop their entry silently, the booking form sends back to « réessayez ». With the
   limit off (the default) they simply wait.
3. **What remains slow at 1 000** is the database itself (34–39 connections busy, `orders.counts` p95 above 3 s) and
   the single server process: S-06, S-03, S-11, S-05 (unchanged from R-08's table above).

**PostgreSQL's connections** (`max_connections` 100, PostgreSQL's default: not set in `deploy/docker-compose.yml`):
one server copy opens at most 20 (team) + 20 (customers) = 40; with the 3 kept for the superuser and about 4 others
(migrations 2, the night copy, a manual psql), **2 server copies fit (87), 3 do not (127)**. `copiesThatFit` in
`dbpools.ts` computes it and `dbpools.test.ts` checks it against `deploy/docker-compose.yml`: S-05 must lower the
pools or raise `max_connections` before a third copy. The worker counts as a copy: 2 websites + the worker do not fit
with today's pools. The sizes that do (91 of 100) are in [copies.md](copies.md) (S-05d).

## S-01 — one copy against two, with the smaller pools (26 Dec 2026)

Same PC, same made-up data (5 × 50,000 orders), 1 000 at once straight away, 40 s each, worker running beside. Two
copies: each with `SECOND_COPY=1`'s pools (16 + 16; the worker 16 + 4), shared in turn by `scripts/spread.mjs`. One run each.

| | One copy (20 + 20) | Two copies (16 + 16 each) |
|---|---|---|
| Requests per second | 117 | 145 |
| Errors | 0 % | 0 % |
| Orders placed by the customers | 817 | 1 465 |
| Landing page p50 / p95 | 4.6 s / 14.8 s | 1.0 s / 11.7 s |
| Landing order p50 / p95 | 3.2 s / 4.7 s | 1.5 s / 9.8 s |
| `orders.list` p50 / p95 | 654 ms / 2.3 s | 298 ms / 1.0 s |
| `orders.counts` p50 / p95 | 1.5 s / 4.5 s | 644 ms / 2.4 s |
| Database connections open, most seen (busy) | 51 (29) | 78 (45) |
| `/api/health`, slowest answer | 224 ms | 306 ms |

The smaller pools hold: more work done, no error, under PostgreSQL's 100. Two copies help the agents most; at 1 000 the
customers' slowest pages and orders stay slow (the database). `/api/health` answers far under the 5 s after which Caddy
leaves a copy out.

**A first run with two copies is not in the table**: PostgreSQL itself crashed at its end (signal 11, on a plain count of
Suivi's statuses) and restarted by itself; 9 errors were counted before that, their cause not found. It did not happen
again in the second run. Node and the tests' database have crashed the same way on this PC before (ledger): the PC's
memory is worth a check.
