# Android on a small phone (ledger P4-05)

**On local staging only, never on pilotix.online.** Made-up data only (P4-01's big data, shop `load-1`). Script:
[`scripts/phone-perf.mjs`](../scripts/phone-perf.mjs). The server's own answer times are in
[perf-baseline.md](perf-baseline.md) (P4-02); this page is what an agent **waits on the phone**: the website's files over
a slow connection, drawn by a slow processor, plus the server's answers.

## What is measured, and what is not

The phone app (`mobile/`, Capacitor) is a window on the website: its start page opens https://pilotix.online and from
then on it is the website inside Android's Chrome WebView. So the phone is measured as that website in Chrome with
Chrome's own phone emulation:

- a small screen: 360 × 640, 2×, touch, an Android Chrome user agent (without the app's « PilotixApp » mark: Chrome has
  no Android bridge, so the site would take it for an app too old to update itself and cover the screen with « Nouvelle
  app Pilotix à installer »);
- a slow processor: Chrome's CPU slowed **6×** against this PC (a low-end Android phone; Lighthouse uses 4× for a slow
  phone);
- a slow connection (`scripts/smallphone.mjs`, shared with the landing pages' measure, [cdn.md](cdn.md)), Chrome DevTools' own throttling: **4G faible** 1.6 Mbit/s down, 750 kbit/s up, 150 ms; **3G**
  780 / 330 kbit/s, 300 ms; **3G lent** 400 / 400 kbit/s, 400 ms (DevTools' « Slow 3G »);
- the built website served by the script close to the way the live web box serves it (gzip, files with a fingerprint kept a
  year, the page always asked again: `deploy/Caddyfile`), `/api` and `/socket.io` passed to the staging server, one
  address for the browser as on pilotix.online.

Each run is a new browser profile (empty cache, like the first open after installing the app) and its own made-up agent
of `load-1` (`agent<N>@load-1.pilotix.test`, so every run finds orders to call):

1. **First open** — the start page → the login form ready (empty cache).
2. **Login** — email and password sent → the first screen ready. A `load-1` agent lands straight on the
   **Confirmation list** (its first order card); a shop without Confirmation lands on Accueil. So the script's « Accueil → list » moments are
   empty (« — ») and left out of the table below.
3. **App opened again** — a new page, cache kept, still logged in → the first screen ready (the Confirmation list).
4. **Confirm an order** — an order opened, « Confirmer la commande » pressed → the server's answer and « <ref> confirmée »
   on the screen (the time from the press; the KB also count opening the order). Orders the card does not let confirm as they are (a stop-desk in a wilaya with no office: « choisissez
   le bureau ») « Client risqué » customers and possible « Doublon » orders (a window asks first) are skipped, not timed.

Each moment also records the kilobytes downloaded.

**Not measured here** (needs a real phone, so the owner): Android's own start of the app (the splash and the WebView,
before the start page), the start page's check of the two doors (`mobile/www/door.js`), a real phone's memory and
heat, a real mobile network's losses; the live road itself: HTTPS and HTTP/2 through Cloudflare and Caddy (zstd
or gzip), where this script serves plain HTTP/1.1 with gzip only, so live KB are probably a little smaller and the first
open may differ either way. Chrome's emulation slows the processor evenly, which a real phone does not. Use these numbers to compare versions of Pilotix, not as a promise.

## How to run it

```bash
bash scripts/staging-local.sh --big --keep          # staging + 5 shops × 50,000 orders, server on :3100
# the made-up shops have only Accueil / Utilisateurs / Réglages: turn on « Commandes » (Confirmation is inside it) for
# load-1, in the staging database only (the server reads it again within 15 s)
docker exec pilotix-staging-pg psql -U pilotix -d pilotix -c "UPDATE platform.shops SET features_on = '[\"commandes\"]' WHERE slug = 'load-1'"
(cd apps/web && MSYS_NO_PATHCONV=1 VITE_API_URL=http://pilotix.localhost:3200 VITE_BASE=/ VITE_DEMO=0 npx vite build --outDir ../../.staging/web)
node scripts/phone-perf.mjs                         # 5 runs per connection; .staging/phone-<time>.json (not in git)
bash scripts/staging-local.sh --down                # afterwards
```

`MSYS_NO_PATHCONV=1`: Git Bash on Windows turns a bare `VITE_BASE=/` into `C:/Program Files/Git/`. Options: `RUNS` (5),
`CPU` (6), `NETS` (`4g-faible,3g,3g-lent`), `AGENT_FROM` (1: each run confirms one order of its agent, so start further
on after earlier runs), `AGENT` (one account for every run), `CHROME` (path to Chrome or Edge), `HEADED=1` to watch it,
`SERVE=1` to only serve the site. When a run stops, `.staging/phone-fail.png` shows the phone's screen.

## Results — 16 Dec 2026

PC: AMD Ryzen 7 5700X (8 cores / 16 threads), 16 GB, Windows 11; Chrome 158 (headless) with the CPU slowed 6×;
PostgreSQL 16 and Redis 7 in Docker (staging with the demo shop + `load-1`…`load-5`, 50,000 orders each), one server
process. App code of `origin/main` `c758843db`. 3 runs per connection (agents 10–18 of `load-1`; agents 1–4 were used
while the script was written), every run confirmed one order, no run stopped. Median (lowest – highest) · KB downloaded
(median). Indicative: 3 runs each.

| Moment | 4G faible (1.6 Mbit/s, 150 ms) | 3G (780 kbit/s, 300 ms) | 3G lent (400 kbit/s, 400 ms) |
|---|---|---|---|
| First open → login form (empty cache) | **4.4 s** (4.4 – 4.4) · 629 KB | **8.0 s** (8.0 – 8.0) · 594 KB | **14.4 s** (14.4 – 14.4) · 594 KB |
| Login → Confirmation list (first order card) | **4.5 s** (4.1 – 4.5) · 354 KB | **6.7 s** (6.6 – 6.7) · 387 KB | **10.4 s** (10.3 – 11.3) · 386 KB |
| App opened again → Confirmation list (cache kept) | **2.7 s** (2.6 – 2.7) · 25 KB | **3.3 s** (3.3 – 3.5) · 26 KB | **3.9 s** (3.9 – 3.9) · 23 KB |
| Confirm an order → « … confirmée » shown | **0.8 s** (0.8 – 0.8) · 29 KB | **0.9 s** (0.8 – 0.9) · 31 KB | **1.0 s** (1.0 – 1.0) · 31 KB |

What it says:

- **Confirming is not the problem**: under a second even on « 3G lent »; the server's part is tens of milliseconds
  (P4-02).
- **The first open and the first login are**: about 1 MB of the website's files (≈ 600 KB before the login form,
  ≈ 370 KB more before the list) is 14 s + 10 s on « 3G lent » and 8 s + 7 s on 3G. They are downloaded **once**: with
  the cache kept, the app opens again on the list in 2.7 – 3.9 s with about 25 KB. The build's biggest scripts are the
  three translation files (`i18n-ar` 240 KB, `i18n` French 233 KB, `i18n-en` 200 KB) and `index` 188 KB (gzip; which
  moment loads which file is not split out here). After an update of
  Pilotix the files whose content changed are downloaded again: on a slow line, the first open after each update costs
  part of that time again.
- Candidates for later speed work (each to be measured again with this script before and after, ROADMAP Phase 4):
  only the open language's translations at the start, less code before the login form, and the start time when the
  cache is kept (2.7 s at 4G faible with the files already on the phone; how much of it is the processor is not split out: `CPU=1`
  would show it).
- Raw results: `.staging/phone-<time>.json` (not in git).
