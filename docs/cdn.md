# Cloudflare's cache (ledger S-02)

Cloudflare sits in front of `pilotix.online`, `go.pilotix.online` and the shops' domains that use its orange cloud
(never `direct.pilotix.online`). It keeps a copy of a file near the visitor when the answer allows it.

## What decides

1. **Our answer's `Cache-Control`.** `no-store`, `no-cache` or `private`: not kept. `public, max-age=…`: may be kept.
2. **Cloudflare's own rules** (its pages
   [Default cache behavior](https://developers.cloudflare.com/cache/concepts/default-cache-behavior/) and
   [Cache by status code](https://developers.cloudflare.com/cache/how-to/configure-cache-status-code/), read 24 Dec 2026):
   - it looks at the **end of the address**, not the type: `.webp`, `.jpg`, `.png`, `.mp4`, `.js`, `.css`, `.woff2`, `.svg`
     are kept; `.mov`, pages, JSON and an address with no file ending are not, whatever we answer;
   - an answer that **says nothing** is kept anyway: found (200, 206, 301) 2 hours, moved (302, 303) 20 minutes, **not
     found (404, 410) 3 minutes**; other statuses are not kept;
   - 512 MB a file at most (Free plan).

## What Pilotix answers

| What | Address | Said | Kept by Cloudflare |
|---|---|---|---|
| The app's files | `/assets/…` | a year, `immutable` | yes |
| Icons, couriers' pictures | `/couriers/…`, `/favicon.ico` | an hour | yes |
| Product and page photos | `/api/lp/hd`, `/pp`, `/img` | a year, `immutable` | yes |
| A product photo the server could not make in HD yet (its small copy instead) | `/api/lp/hd` | 5 minutes | yes, 5 minutes |
| Planned posts' photos and `.mp4` videos, Dellal's photos, AI Spy videos | `/api/lp/pic`, `/vid`, `/dp`, `/spyvid` | a year, `immutable` | yes |
| Planned posts' `.mov` videos | `/api/lp/vid/….mov` | a year, `immutable` | **no** (its ending) |
| A shop's tab icon, a wilaya's communes | `/api/lp/icon/<v>`, `/api/lp/geo/<n>` | a week, a month | **no** (no ending): the visitor's browser alone |
| A file that is not there | any | `no-store` | no |
| Anything whose route says nothing | `/api/…` | `no-store` (since S-02a) | no |

`docs/public-routes.md` says « Cloudflare keeps it » for every open door with no limit of its own: for the pages, the
icon, the communes and `.mov` read this table instead.

## S-02a — a missing photo or video is kept by nobody (24 Dec 2026)

**Found.** The photos and videos that are there already said « a year ». The ones that are not there said nothing: the
server answered `404` with no `Cache-Control` on every photo and video door. By Cloudflare's rules that 404 is kept
3 minutes: a video asked while it was still being sent, or a photo asked while the database did not answer, would stay
« not found » for everybody (Meta's download of a planned post too). Seen on local staging; not looked for on the live site.

**Change.** One rule for every answer of the server, `apps/server/src/keeprule.ts`: a route that does not say how long its
answer may be kept → `no-store`. The routes' own rules are not touched.

**Check.** `scripts/keeprule-test.mjs` (in CI): 26 of its checks fail on the server as it was, none now.

**Rollback.** Remove the `keepOnlyWhatIsSaid` line of `apps/server/src/main.ts`.

## Not measured yet

- **S-02b**: how much Cloudflare really answers by itself on the live site. The measure is ready (below); its first night, 25 Dec 2026, measured
  nothing (Cloudflare's robot check, 403): the owner is asked for the number of Cloudflare's own page (decision D52).

## S-02b1 — the measure (24 Dec 2026)

`.github/workflows/cdn-check.yml` runs `scripts/cdn-check.mjs` once a night (04:10 Algiers): one of the app's files, an
icon, a courier's picture, the app's video, a wilaya's communes and the tab icon, each read twice with a plain GET, and
Cloudflare's own word for each answer (`cf-cache-status`): `HIT` = its copy, `MISS` = fetched from us and may be kept,
`DYNAMIC` / `BYPASS` = not kept. The result is the run's notice « Cloudflare cache (S-02b) » and its report `cdn-check`.

- **It never works around the robot check.** The security exam's real-site checks, run from GitHub's machines too, are
  « unknown » every night so far (14–24 Dec 2026), most likely for that reason. If it is the same here, the notice says
  « nothing measured ». The same script can be run by the owner from his own computer.
- **It opens no landing page** (a visit would be counted). A shop's photo or video is read only when its public address
  is given by hand (`--file`); the report says its kind, never its address.
- **It is not the share of all visitors' requests**: that number is on Cloudflare's own page, Caching › Overview. Two
  reads from one place say whether a file can be kept near that place, nothing more.

**Check.** `scripts/cdn-check-test.mjs` (in CI, made-up sites only). **Rollback.** Delete the workflow.

## S-02c — a landing page on a small phone (24 Dec 2026)

**On local staging only, made-up pages and photos.** `scripts/landing-perf.mjs`: a page opened by a customer whose browser
has nothing kept, on the small phone of [phone-perf.md](phone-perf.md) (360 × 640, processor slowed 6×, the same connections:
`scripts/smallphone.mjs`). The time is the LCP: when the biggest thing of the first screen, the main photo, is drawn.
Median of 3 runs (lowest – highest), Chrome on the owner's PC, app code of `46aee3e85`.

| Page | 4G faible (target < 2.5 s) | 3G | 3G lent | Main photo |
|---|---|---|---|---|
| Its own photos, 2 pictures in the description | **0.90 s** (0.88 – 0.92) | 2.50 s (2.50 – 2.54) | 5.31 s (5.28 – 5.31) | 90 KB |
| The product's HD photo, no picture in the description | **0.93 s** (0.92 – 0.94) | 1.73 s (1.72 – 1.76) | 2.91 s (2.91 – 2.91) | 96 KB |
| Its own photos, the worst there can be (grain everywhere) | **1.59 s** (1.58 – 1.60) | — | — | 163 KB |
| The product's HD photo, the worst there can be | **1.90 s** (1.87 – 1.91) | 3.76 s (3.76 – 3.77) | 6.84 s (6.83 – 6.84) | 287 KB |
| The product's small photo, the heaviest allowed | **1.15 s** (1.14 – 1.16) | — | — | 140 KB |
| No photo | **0.73 s** (0.72 – 0.74) | — | — | — |

**The target is met on 4G faible for every page measured.** The page itself is 13–14 KB, the price and the title are drawn
after 0.8 s, and nothing moves while it loads (CLS 0).

**Not in these times:** opening the connection. Chrome's throttling adds one delay per request; a real phone first asks for the
name, then opens TCP and TLS, and the line speeds up little by little: about 4 delays more, so roughly 0.6 s on 4G faible
(an estimate, not measured). An ordinary page stays near 1.5 s; the worst HD photo comes to about 2.5 s, the limit. Not measured
either: the live road (Cloudflare, HTTP/2), a real phone, Meta's and TikTok's scripts (the staging browser reaches nothing outside
the PC), group pages. How heavy the shops' real photos are is not known here.

**Slow points found, each its own row:**

1. **S-02d (done, below) — the description's pictures take the line from the main photo.** They are « lazy », but Chrome asks for a lazy
   picture long before it is on the screen, and earlier still on a slow connection: on 3G both were asked before the main
   photo had arrived. Nearly the same main photo without them: 1.73 s instead of 2.50 s on 3G, 2.91 s instead of 5.31 s on 3G lent. No
   difference on 4G faible. The gallery's small photos already wait for the main one.
2. **S-02e (done, below) — the server's HD copies have no weight limit.** The editor aims for 100 KB at most at 720 px and
   lowers the quality (to 0.30 at the least) to get there; the server makes its copy at a fixed quality. The same worst photo:
   163 KB from the editor (over its aim even at 0.30), 287 KB from the server.

**Run it again:** `bash scripts/staging-local.sh --keep`, then `node scripts/landing-perf.mjs` (options at its top).
**Rollback.** A script and this page only: revert the commit.

## S-02d — the description's pictures wait for the main photo (24 Dec 2026)

**Change.** A small script just before the description (`shared/landing.ts › HOLD_JS`, only on a page with a main photo and
such a picture) puts the address of the description's pictures and of « Pourquoi nous » aside as each one is read, with an
empty picture of the same size in its place. They come back, still « lazy », when the main photo is there, or failed, or
after 10 s. The HTML keeps the real addresses: the ads' checks, which run no script, see every picture.

**Measured** the same way as S-02c, the same day on the same PC, page « its own photos, 2 pictures in the description »
(median of 3, lowest – highest):

| | 4G faible | 3G | 3G lent |
|---|---|---|---|
| Before | 0.95 s (0.95 – 0.96) | 2.47 s (2.44 – 2.54) | 5.32 s (5.31 – 5.32) |
| After | 0.93 s (0.91 – 0.94) | **1.68 s** (1.66 – 1.69) | **2.79 s** (2.78 – 2.80) |

No other photo is asked before the main one is there. The page weighs 0.5 KB more. Looked at in Chrome too: nothing moves
(CLS 0), every picture shows after scrolling down, also in TikTok's in-app browser (which gets the plain page) and when the
main photo fails; without JavaScript the pictures are asked as before. Not checked: a real phone, Safari.

**Check.** `core/test/landing-hold.test.ts`. **Rollback.** Revert the commit: the pictures are « lazy » only, as before.

## S-02e — a weight limit for the server's HD copies (25 Dec 2026)

**Change.** The light copies the server makes of a product's HD photo (`dellal-server.ts › landingHd`) follow the editor's
limits, now one rule for both (`shared/landing.ts › LANDING_PHOTO_CAP`): 10 KB at 160 px, 50 KB at 480, 100 KB at 720, 150 KB
at 960. A copy under its limit is the same as before, byte for byte. A copy over it is made again at the best quality
that fits, never under 30 (the editor's lowest): the limit is an aim, not a promise. The JPEG for Meta's and TikTok's
catalogs is not touched. The copies already kept stay as they are: a photo already shown on a page keeps its weight.
A photo sent to a Meta ad from Pilotix uses the 960 px copy, so a very detailed one goes there lighter too.

**Measured** the same way as S-02c on the same PC, 25 Dec 2026, 4G faible (median of 3, lowest – highest):

| The product's HD photo | Before | After |
|---|---|---|
| Ordinary | 0.93 s (0.92 – 0.93), 96 KB | 0.94 s (0.92 – 0.94), 96 KB |
| The worst there can be | 1.90 s (1.90 – 1.91), 287 KB | **1.40 s** (1.39 – 1.41), 188 KB |

The worst photo on slower connections, after (before: S-02c's table): 3G 2.72 s instead of 3.76 s, 3G lent 4.79 s instead of
6.84 s. It stays over the aim at the lowest quality (the editor's own copy: 163 KB). The first customer, for whom the copy
is made, waited about the same on 4G faible (1.86 s against 1.92 s, one visit each); making a copy over the limit takes the
server 2 to 5 times longer (up to about a second more), once per photo and width. Not known: how many real photos are over the limit.

**Check.** `core/test/hdweight.test.ts`. **Rollback.** Revert the commit: the next copies have the fixed quality again; those
already made lighter stay so.
