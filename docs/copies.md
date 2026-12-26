# What each copy of the server keeps in its own memory (S-05c)

With 2 or more copies of the website (S-05) a request can land on any of them. This page lists what a copy still keeps
for itself: shared with the others, or left there on purpose with what it costs. The live server runs one website and
one worker today. Tests: `scripts/copies-test.mjs`, `cacheclear-test.mjs`, `doctorcopies-test.mjs`, `split-test.mjs`.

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
