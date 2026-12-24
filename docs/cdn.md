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

- **S-02b**: how much Cloudflare really answers by itself on the live site. The measure is ready (below), no number yet.
- **S-02c**: how long a landing page takes on a small phone (LCP, target < 2.5 s), on local staging.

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
