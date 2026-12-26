# What each copy of the server keeps in its own memory (S-05c)

With 2 or more copies of the website (S-05) a request can land on any of them. This page lists what a copy still keeps
for itself: shared with the others, or left there on purpose with what it costs. The live server runs one website and
one worker today. Tests: `scripts/copies-test.mjs`, `cacheclear-test.mjs`, `doctorcopies-test.mjs`, `split-test.mjs`,
`two-copies-test.mjs`, `balance-test.sh`, `caddy-copies-test.sh`.

## Running 2 copies (S-05d) — on local staging only

`bash scripts/staging-local.sh --two` starts 2 websites (ports 3101, 3102), the worker, and one address in front
(http://localhost:3100, `scripts/spread.mjs`) that gives each request to the other copy. It runs the smoke test through
that address, then `scripts/two-copies-test.mjs` (also in CI), which starts its own two copies and checks in the database:

- the 8 critical journeys, written again as HTTP requests (`critical-journeys.mjs` calls the rules inside one process),
  twice, so that every step runs on both copies. Each one turns red with the breakage planted for it there. « Shop A
  never reads shop B » tries 5 actions by 6 doors; every action that takes an id is tried by `shopisolation.test.ts`, in one process;
- a confirmation, a shipping and « Argent reçu » sent to both copies at the same moment: one effect;
- one copy killed while orders come in, then started again: every order answered « saved » is there once, one cut in the
  middle is there once or not at all, a login ended meanwhile is refused by the copy that comes back;
- the database connections counted while both websites are pressed until their pools are full and the worker works 400
  calls of a delivery company (how much of the worker's own pool is used depends on the moment: it is not always filled).

**Database connections.** The worker is a third process: with today's pools (20 + 20 each) the three could ask for 127 of
PostgreSQL's 100 connections. `dbpools.ts › TWO_COPIES` has sizes that fit, 91 in all, with nothing changed in PostgreSQL:

| Process | `DB_POOL_MAX` | `DB_PUBLIC_POOL_MAX` |
|---|---|---|
| each website | 16 | 16 |
| the worker | 16 | 4 |

The live server (one website, one worker: 87 at most) keeps today's sizes. `SECOND_COPY=1` (below) gives these to each
process by itself (`dbpools.ts › poolsFor`). Their speed: `docs/load.md`, « S-01 ».

Socket.IO may fall back to `polling`, whose requests must all reach the same copy: `spread.mjs` does not do that, Caddy does.

## Two copies on the real server (S-01) — ready, switched off

**One switch, `SECOND_COPY` in `deploy/.env`** (0 or missing = one copy, today; any other word than 0 or 1 is refused).
Turning it on is a decision for the owner, when the trigger below is reached: `sudo bash /opt/pilotix/deploy/second-copy.sh on`
(it writes the line, then runs `install.sh`, whose log says « Second copy: OK »). Back: the same with `off`. Never write
the line by hand: with another word, Docker refuses every command of the site, the night copy included.
Off, Caddy's rules are the same as before, line for line.

What it does (`deploy/docker-compose.yml › server2`, `deploy/Caddyfile › copies`):

- a second box of the website starts, once the first one answers (the database steps are the first one's); no jobs in it;
- each process takes the smaller database pools above;
- Caddy gives each request to the other copy in turn; a screen's live updates always go to the same copy (by the
  visitor's address: people behind one address share one copy, for live updates only);
- each copy is asked `/api/health?up=1` every 2 s (5 s to answer, out after 2 failures, back at the first good answer):
  is the program alive, without the database, so a busy database takes no copy out. Only this check takes a copy out:
  Caddy's other way (`fail_duration`) also counts a visitor's broken upload, and one visitor could have stopped the site
  (found by the review; `scripts/caddy-copies-test.sh`).

What `scripts/balance-test.sh` checks (real images, real Caddy; workflow « Worker box ») — measured on this PC, 26 Dec 2026:

| What happens to one copy | What people see |
|---|---|
| Killed while orders come in | The other one takes them, none refused; the slowest took 2.3 s (5 s expected at worst, until it is out). A request being worked at that very moment is answered as an error: its order is there once or not at all, never twice |
| Frozen (its door open, no answer) | New requests go to the other one after 7 to 10 s. A request already sent to it stays without an answer until the copy wakes up or stops: nothing moves it (the work may be done) |
| Started again | It takes its share by itself. A « polling » screen that had moved goes back to it and reconnects by itself; a websocket stays where it is |

Known limits:

- An update still restarts both copies together: a few seconds without the site, as today.
- Both copies are on one machine: the machine stopped = the site stopped. A second machine is another decision.
- The second copy waits for the first one when it starts: started alone while the first is broken, it serves nobody.
- Both copies stopped (an update): a request waits up to 10 s for one, then gets an error.
- A copy that is alive but cannot use the database stays in, and gets half the requests.
- `second-copy.sh` does not wait for an update under way: never run it during one. During a long database step it writes
  the line, but the second copy starts or stops only at the next `install.sh`.
- Not tried: the live server itself, its memory (one more website: a few hundred MB), Cloudflare in front of two copies.

### When to run 2 copies live (the trigger)

Either one, then a decision for the owner (more memory, or a second server):

1. **Processor above 70 % for 15 minutes at a busy hour.** Read in the Doctor, « Processeur »: an average of 5 minutes over
   **all** the cores, so three readings in a row. One website process works on one core: on a server with N cores it
   can be full while the Doctor shows about 100 ÷ N %. With 2 cores or more, also look at the website's own process
   (`docker stats`: 100 % = one core); above 70 % there for 15 minutes counts the same.
2. **API p95 above 200 ms because of the processor.** Read in the Doctor's API lines (S-15b: per day and per route). The
   day's p95 is the upper edge of a time box (200, then 300 ms…): « above 200 » shows as 300 or more. A slow p95 with a calm processor is a slow query (S-06)
   or a service outside: a second copy would not help.

Measured so far, on local staging only (`docs/load.md`, 15 Dec 2026): one website holds 500 people at once without an
error; at 1 000 its process peaks at 109 % of one core and the database is slow too. The live server's own numbers are
read by the owner in the Doctor: the autopilot never reads them, so whether the trigger is reached today is not known here.

## Shared

| What | How |
|---|---|
| Live updates to the screens | Redis `pilotix:live` (S-05a) |
| Sessions, shops, settings, rights, ended tokens | Redis `pilotix:cacheclear` tells the other copies (S-03b) |
| The Doctor's lines, « Résolu », the silent worker's alerts | a place per copy in Redis (S-05b) |
| Failed logins, codes, resets (`limits.ts`) | counted in Redis (S-04d). A count cleared on one copy (a good password, the control room) is told to the others, which clear it too (S-05c; a copy cut from Redis at that moment misses it and goes on refusing until its 15 minutes end), and a copy that starts reads every shared count |
| Order, page, webhook and per-person limits (`ratelimit.ts`) | counted in Redis (S-04) |
| « Lancer les tests » of the Doctor (`watchers.ts`) | kept with the copy's Doctor lines; every copy shows the last one that ran, within 10 s (S-05c); a copy that restarts forgets the one it ran, as before: the worker's next one, 10 minutes at most, replaces it |
| The phone app's one-time proof (`integrity.ts`) | the database takes it once, even sent to two copies at once (S-05c) |
| « Changer les clés secrètes » of Turnstile, its syncs, the companies' look, the off-site copy | one at a time, a lock in Redis (S-11f; the keys: S-05c) |
| ZR's request limits | Redis buckets (S-11e1) |

## Left in each copy's memory, on purpose

| What | With 2 copies | Why it is fine |
|---|---|---|
| Tries still being checked (`limits.ts › pending`, 15 s at most) | many passwords sent at the very same moment: up to 5 pass on each copy, so 10 instead of 5, once in 15 minutes | every failure is then counted together and all copies refuse. Sharing it would make each login wait for Redis |
| The 30 s snapshot of the login counters (`KEEP_KEY`) | one for all copies: the last one written wins | only counts made while Redis was away can be missing: the others are read from their shared counters. A count cleared less than 30 s before a copy starts may come back on that copy, as with one website: it refuses longer, never less |
| « 10 wrong codes today » already told (`api.ts › twoStepTry`) | the person may get that warning e-mail twice in the day, once from each copy | a warning too many, never one missing |
| « go.<domain> answers » and « this shop's own domain answers » (`core.service.ts`) | each copy checks by itself, so for a minute (10 minutes for a shop's domain) two copies may write a different address in a link | both addresses serve the page all along |
| The trap alarm's limits (`trap.ts`) | one journal line per address from each copy in 10 minutes, 20 lines a minute from each | the request is refused by every copy; the Doctor reads the journal and counts addresses |
| The breaker of an outside service (`core/breaker.ts`) | each copy makes its own 5 calls before it stops, and its own test call | 5 more calls to a service that is down |
| Turnstile's site key of a page (`turnstile.ts`, 60 s) | a page may name the old widget for up to a minute after a change made on another copy | a check that cannot tell never refuses an order (`landing.ts › turnstileOf`) |
| Lists that hardly change (couriers' communes, delivery offices, Google's keys, the database's size) | each copy reads them itself | a few more reads |
| `DATA_KEY` change (`keychange.ts`) | each website does its passes | a value is written only if it is still the one read |

## Known limits, not fixed here (ledger R-15)

- **Redis away with 2 copies** (`hookqueue.ts`): messages are worked where they arrive. Two messages of one customer sent
  within 2 seconds and received by two copies could get two answers from Dellal.
- **Pilot Comments** (`core/modules/cm.ts › oneAtATime`): « one at a time per person » holds inside one process. Two
  comments of one person worked at the same moment by the worker and by a click on the website could both get a private
  message. The same comment is never answered twice (`claimed_at`).
