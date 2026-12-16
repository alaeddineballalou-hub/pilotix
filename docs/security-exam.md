# Security exam (ledger P1-03, ROADMAP Phase 1 item 10)

The 27 points of the checklist video as automatic checks, a plain system with no AI inside. Built in small parts (split
13 Dec 2026, one run each):

| Part | What | Status |
|---|---|---|
| P1-03a | A change that carries a real key is refused by the build; the whole Git history scanned once | done |
| P1-03b | The exam's list in one place (`packages/shared`): each point, its expected value, where it is checked; the list of doors read from the code (routes, uploads, `docs/access-matrix.md`): a new door without its check fails the build | done |
| P1-03c | 3 quick checks on each build (seconds; none for a docs-only change) | done |
| P1-03d | The full exam once a night on a local test copy with synthetic data (scheduled workflow); reads Phase 1's own test results like a scoreboard instead of repeating them | done |
| P1-03d2 | « Prices checked on the server »: a landing order sent with a forged price or total is saved at the server's price (split from P1-03d) | done |
| P1-03e | About 20 read-only GET checks a night on pilotix.online (security headers; `/.env`, `/.git/config`, `/backup.sql`, source maps answer « not found »), marked by a header; never a login, never a form | done |
| P1-03f | The score in Doctor (« N known checks passed — not a guarantee »); an alert (P0-07) only when a point stays red 2 nights in a row or turns red on the real site | done |

## P1-03d2 — prices checked on the server

- **What was already true:** a landing page order is priced by the server alone. The page's form (`SubmitInput` in
  `packages/core/src/modules/landing.ts`) has no price, total, fee or discount field, so a forged one is dropped before
  the order is made; each piece costs its colour's own price, else the product's, else the page's (`unitPriceOf`), the
  delivery fee comes from the delivery grid (`createOrder` with no fee given), the discount only from a promo code the
  server checks. Nothing in the server changed in this part.
- **What pins it now:** `packages/core/src/test/landing-serverprice.test.ts` (4 tests): no price-like field in the form;
  an order sent with a forged price, unit price, total, subtotal, delivery fee, discount, stop-desk flag and « confirm »
  is saved exactly as the honest order (server unit price, grid fee, no discount, not confirmed); a forged price on each
  line keeps each colour's server price; an abandoned form (lead) keeps the server price too.
- **The night exam** reads it from Pilotix CI's « Core rules » job (`EXAM_SCOREBOARD['server-prices']`), never repeated. Since P4-04c « Core rules » is the job that gathers the core test shares (`core-share`, 5 runners): green only when every share is green.

## P1-03a — no key in the code

- **The shapes of a real key** live in one place: `packages/shared/src/secret-scan.ts` (`SECRET_SHAPES`: private key
  files, AWS, GitHub, Anthropic, OpenAI, Google, Stripe live, Slack, Telegram, Meta, SendGrid, npm, Cloudflare, a
  password written in a database or Redis address that is not a local one). A real `.env` or key file
  (`.pem`, `.key`, `id_rsa`…) is refused whatever it holds; `.env.example` passes.
- **Allowed on purpose**, exact values or one file only: AWS's own documentation example key (used by a signing test),
  and the Firebase app key in `mobile/android/app/google-services.json` (Google ships it inside every Android app; it
  names the Firebase project and opens nothing by itself — its limits are set in the Google Cloud console). The trap
  alarm's fake keys (`plx_live_…`, P1-01) have a shape of their own that no line matches.
- **The build** (job « Secret scan » of `.github/workflows/build.yml`, every push to `main` and every pull request):
  `scripts/secret-scan-test.mjs` (planted fake keys fail it, normal code passes, a key added then removed in the same
  push still fails, only the first 4 characters of a key are ever printed), then
  `scripts/secret-scan.mjs --base <previous main>`: every file kept today and every file version the push's commits
  write, read whole from Git (a base Git does not know — a new branch, a force-push, a manual run — reads the last 50
  commits instead, never none).
  No install, no secret, no network. Locally: `node scripts/secret-scan.mjs --base origin/main`.
- **The whole history, once** (13 Dec 2026, `node scripts/secret-scan.mjs --history`, every branch and tag of the
  GitHub copy): 59 096 file versions read, **no key and no key file found**. Run it again the same way after a new
  shape is added to `SECRET_SHAPES`.

## P1-03b — the exam's list and the doors, in one place

- **The 27 points** live in `packages/shared/src/security-exam.ts` (`EXAM_POINTS`): for each, what is checked, the
  value expected, the files that hold the rule or its check, the part that builds the check and whether it is built
  yet. 7 are built today (packages ×3 by P1-02, Git history and key steps by P1-03a, uploads and doors here); the others
  get their check in P1-03c/d/e (`part`). The ledger's 18 subjects become 27 points: security headers one point each
  (HTTPS carries HSTS), exposed files one point each (`/.env`, `/.git/config`, `/backup.sql`, source maps),
  packages three (P1-02a/b/c), and « every door has its check ». The expected header values are in `EXAM_HEADERS`,
  the files never served in `EXAM_HIDDEN_FILES` (read by P1-03d/e).
- **The doors**: every HTTP route of the server (`apps/server/src/api.ts`, `mcp.ts`, `platform.ts`; 121 today) is in
  `EXAM_DOORS` with its guard (`DOOR_GUARDS`): `session` (a shop login, then the roles and rights of
  `docs/access-matrix.md`), `platform` (staff), `login` (failures counted), `page` (reads only, rate limit),
  `form` (landing forms, rate limits, the server's price), `webhook` (the sender's key or signature, rate limit),
  `token` (a random code or signed ticket made by Pilotix), `mcp` (the assistant's OAuth token), `upload`. The 957 shop
  actions behind `POST /api/rpc/:name` are one door; each of them is pinned by `docs/access-matrix.md`.
- **Uploads**: the doors that take a file as it is, with their types and size limit (`EXAM_UPLOADS`): a planned post's
  video (`application/octet-stream`, 9 MB a piece) and an assistant's product photo (JPEG, PNG, WebP, 16 MB). Any other
  request body: 5 MB (`EXAM_DEFAULT_BODY_LIMIT`).
- **The build** (`packages/core/src/test/securityexam.test.ts`, in `npm test`) reads the routes from the code and fails
  on a new route not listed, a listed route gone, a route made public or no longer public without the list saying
  so, another path added to a route, a route decorator it cannot read, an upload type or limit of `main.ts` that
  differs from `EXAM_UPLOADS`, a point whose files are missing, a new controller file, and a route added around the
  controllers in any other server file (`.use(`, `.route(`, a call with a path like `.get('/…')`, or the web server
  — `getHttpAdapter()` / `getInstance()`, `HttpAdapterHost`, `getHttpServer()` — used anywhere but main.ts's known
  hooks, parsers and guards; a method called through brackets; the guards' `fastify` used for anything but a hook), and
  a hook on the web server not in the test's `SERVER_HOOKS` list (a hook runs before every route and could answer a
  request itself: a new hook is read and listed on purpose). It plants each of those in a copy of the code
  to prove it catches them. A new route: add its line to `EXAM_DOORS` with its guard, in the same commit.

Rollback of P1-03b: delete `security-exam.ts`, its line in `packages/shared/src/index.ts` and the test (nothing else
reads them yet).

## P1-03c — the build's quick checks

- **3 checks, under a second** (`scripts/security-quick.mjs`, CI job « Security exam (quick checks) » of
  `.github/workflows/build.yml`, every push to `main`, every pull request and a manual run): plain reads of a few files, no install,
  no server, no network, no secret. What each expects lives in `packages/shared/src/security-exam.ts`
  (`EXAM_QUICK_CHECKS` and the lists below); a change made on purpose updates its list in the same commit.
  - **raw-html** (point « text-not-script », now built): the web app (`apps/web/src`) writes raw HTML
    (`RAW_HTML_SHAPES`: `dangerouslySetInnerHTML`, `.innerHTML` / `.outerHTML =`, `insertAdjacentHTML`,
    `document.write`, `srcDoc`, `createContextualFragment`, `eval` / `new Function`) only in the 7 reviewed files
    of `EXAM_RAW_HTML`, as many times as listed, each with why no customer's text runs there. A new place, or one more
    in a listed file, fails until it is reviewed and listed; a place gone is taken off the list.
  - **headers** (guards « https » and the 4 header points in the code; P1-03e still checks the real site): the app's
    block `(platform)` of `deploy/Caddyfile` carries `EXAM_HEADERS` with their exact values (no « -Header » line
    removing one), and its Content-Security-Policy has `EXAM_CSP_REQUIRED` (`object-src 'none'`,
    `frame-ancestors 'none'`) and none of `EXAM_CSP_SCRIPT_REFUSED` (`'unsafe-inline'`, `'unsafe-eval'`, a bare `*`, `https:`, `http:`, `data:`, `blob:`) in
    `script-src` (or `default-src` without it), `script-src-elem` or `script-src-attr` (`'wasm-unsafe-eval'` is
    allowed: it lets WebAssembly start, never a script written in a page).
  - **hidden-files** (guards the 4 « exposed files » points in the code; P1-03e still checks the real site): no file of
    `apps/web/public` (copied as it is into the site) is a settings, key, database, copy or source map file
    (`EXAM_NEVER_PUBLIC` and `secret-scan.ts › isSecretFile`), and every `sourcemap` of `apps/web/vite.config.ts` is
    `'hidden'` or `false` (never `true` or `'inline'`, which would show the whole source to anyone).
- **None for a docs-only change**: the job's first step (`--base <previous main> --scope-only`) lists the files
  changed (a moved file counts its old path too); when every one is under `docs/` or a `.md` file (`EXAM_DOCS_ONLY`), the two other steps are skipped. A base
  Git does not know (a new branch, a force-push, a manual run) or an empty change: the checks run, never skipped.
- **Their own test** (`scripts/security-quick-test.mjs`, in the same job): the real code passes; in a
  throwaway copy, each raw HTML shape, each header removed or changed, each CSP part removed or loosened, each kind of
  file put in `public/`, and each source map setting that would send maps to browsers fails its check.
- Locally: `node --experimental-strip-types scripts/security-quick.mjs` (and `…-test.mjs`).
- Known limits: regex reads, a guard against ordinary edits, not a deliberate disguise (a raw HTML write through another
  name such as `el['innerHTML']`, `setHTMLUnsafe` or `(eval)(x)`, a header set by the server instead of Caddy, a site block that stops
  importing `(platform)`). The night exam (P1-03d) and the real site's checks (P1-03e) check
  the same points on a running copy.

Rollback of P1-03c: drop the job « Security exam (quick checks) » of `.github/workflows/build.yml` (the two scripts and
the lists in `security-exam.ts` change nothing else; « text-not-script » back to `built: false`).

## P1-03d — the night exam

- **Once a night** (workflow « Security exam (night) », `.github/workflows/security-night.yml`, 03:30 Algiers, and a
  manual run): a test copy made on the runner — PostgreSQL and Redis of its own, the synthetic demo shop (`seed:demo`),
  settings made up for it (no secret, never the production database), the web app built without source maps — with
  the **real** `deploy/Caddyfile` in front of it (`scripts/security-night.mjs --make-caddy`: only the site line and the
  server's address change). Never the real site (P1-03e does its read-only checks there).
- **Night checks** (`EXAM_NIGHT_CHECKS` in `packages/shared/src/security-exam.ts`, run by `scripts/security-night.mjs`):
  - **headers**: `/` and `/orders` through Caddy carry `EXAM_HEADERS` with their exact values and a CSP with
    `EXAM_CSP_REQUIRED` and no refused script source;
  - **hidden-files**: `/.env`, `/.git/config`, `/backup.sql` and source maps answer « not found », or the app page
    itself (the real Caddyfile answers an unknown path with it: the same body as `/`, nothing of the file); any other
    answer is red;
  - **cors**: a preflight and a call from another site get no `Access-Control-Allow-Origin`; the allowed address gets
    it (so the check is not empty);
  - **csrf**: a shop action with the demo administrator's login in a cookie only is refused (401); the same login in
    the Authorization header works;
  - **admin-doors**: the platform's doors refuse no session and a shop administrator's session (401 / 403);
  - **debug-off**: a broken body, an unknown action, a wrong body and a wrong login answer no stack trace or server file;
  - **env-vars**: the built server started in production with a short, example or missing `JWT_SECRET`, or no
    `DATABASE_URL`, stops before it listens and names the setting;
  - **password-storage**: every `password_hash` of the copy's database (every schema) is bcrypt of cost 12 or more
    (counts only, never a hash printed);
  - **keys-server-only**: the built web app (`apps/web/dist`) carries no key shape of `SECRET_SHAPES` (one-line bundles
    read in pieces).
- **The scoreboard** (fix 7: never tested twice; `EXAM_SCOREBOARD`): login lockout (the Redis counters' and the robot
  check's end-to-end tests), raw HTML (quick checks), doors and uploads (core tests), packages ×3 (package guard), Git
  history (secret scan) are read from Pilotix CI on main: the newest run of `build.yml` where each listed job or step
  ran (a step skipped on a docs-only change reads an older run; never run = « unknown », red).
- **The report**: artifact « security-exam-night » (`security-exam-night.json`, 30 days): each point `pass` / `fail` /
  `unknown` / `later` (its part not built yet), and « N of 27 known checks passed — not a guarantee » (P1-03f shows it
  in Doctor). Any red point fails the run.
- **Its own test** (`scripts/security-night-test.mjs`, in the job « Security exam (quick checks) » and first in the
  night run): every night check and scoreboard line names a real point, every job and step it reads exists in
  `build.yml`; **a removed or changed security header turns it red**; a made-up copy that answers well passes and each
  way of answering badly (a header gone, `/.env` served, another site allowed, a cookie login, an open platform door, a
  stack trace) turns only its own check red; weak hashes, a key in a built file and a server that starts with a bad
  setting are red; the scoreboard never guesses.
- Locally: `node --experimental-strip-types scripts/security-night-test.mjs`; the exam itself needs the copy (see the
  workflow's steps).
- Known limits: the copy is the demo shop, not a busy one; « prices checked on the server » is read from « Core rules » (P1-03d2, below);
  « each shop sees only its own rows » waits for Phase 1's own test. A whole-job failure of « Core rules » on main
  (even an unrelated flaky test) turns « doors », « uploads » and « server prices » red that night; a scoreboard GitHub could not answer
  turns its points « unknown » (red), the report is still written. `password-storage` reads every `password_hash`
  column: a copy with sign-up requests (stored `-` until set) would need that placeholder listed. The first real run is the first night after the
  push (this PC has no Docker or PostgreSQL: the live checks were proven on a made-up copy, the env-vars check on the
  real built server).

Rollback of P1-03d: delete `.github/workflows/security-night.yml` and the step « The night exam's own test » of
`build.yml` (the script and the lists change nothing else; the points back to `built: false`).

## P1-03e — the real site's checks

- **Once a night** (workflow « Security exam (real site) », `.github/workflows/security-real.yml`, 03:40 Algiers, after
  the night exam, and a manual run): `scripts/security-real.mjs` reads **pilotix.online** as anyone on the internet sees
  it. What it expects lives in `packages/shared/src/security-exam.ts` (`EXAM_REAL_SITE`, `EXAM_REAL_CHECKS`, and the
  night exam's `EXAM_HEADERS`, `EXAM_CSP_REQUIRED`, `EXAM_CSP_SCRIPT_REFUSED`, `EXAM_HIDDEN_FILES`).
- **It only reads**: every request goes through one function (`readOnlyReader`): `GET`, no body, no cookie, no login,
  no key, redirects never followed, only the site's own address (https and plain http), each marked
  « X-Pilotix-Exam: night-read-only » with its own user agent, at most 20 requests (about 15 today). The workflow
  installs nothing and has no secret (`contents: read` only).
- **The checks** (4, for the points « https », the 4 security headers and the 4 « exposed files »):
  - **https**: `http://pilotix.online/` answers a redirect to `https://pilotix.online/`;
  - **headers**: `/`, `/orders` and `/conditions` carry `EXAM_HEADERS` with their exact values (Strict-Transport-Security
    included) and a Content-Security-Policy with `EXAM_CSP_REQUIRED` and no refused script source (the night exam's
    own check, `security-night.mjs › headerProblems`);
  - **hidden-files**: `/.env`, `/.git/config`, `/backup.sql` answer « not found » or the app page itself (an HTML
    answer naming the same scripts as « / »; the real Caddyfile answers an unknown address with it): nothing of the file;
  - **hidden-sourcemaps**: `/assets/index.js.map`, `/sw.js.map` and the `.map` of the first 3 scripts the app's page
    names answer « not found »; those scripts carry no `sourceMappingURL` (the maps stay on the server, S-15e2).
- **The report**: artifact « security-exam-real » (`security-exam-real.json`, 30 days): each point `pass` / `fail` /
  `unknown` (Cloudflare showed its robot check, or the site did not answer: nothing proven, never green). Any point
  not green fails the run. P1-03f reads it next to the night exam's report (« turns red on the real site »).
- **Its own test** (`scripts/security-real-test.mjs`, in the job « Security exam (quick checks) » of `build.yml`):
  on made-up sites on the runner, never pilotix.online: every request received is a GET with no body, no cookie, no
  login and the marker, never more than 20 (also when the page names 12 scripts); another address and one request too
  many are refused before anything is sent; the script has one `fetch`, `GET` only, reads no setting; a site that
  answers well is green; **a removed or changed header**, a loosened CSP, no redirect to HTTPS (or one elsewhere),
  `/.env`, `/backup.sql` or `/.git/config` served, a source map served or pointed to each turn only their own check
  red; Cloudflare's robot check and no answer are « unknown ».
- Locally: `node --experimental-strip-types scripts/security-real-test.mjs` (made-up sites only). The checks themselves
  run only in the workflow.
- Known limits: Cloudflare sits in front of pilotix.online; if it shows its robot check to GitHub's machines every night,
  the points stay « unknown » (the run is red and says so) — the owner's Cloudflare settings decide, not the code. The
  backup door (`direct.pilotix.online`) is not read. The first real run is the first night after the push.

Rollback of P1-03e: delete `.github/workflows/security-real.yml` and the step « The real site's checks' own test » of
`build.yml` (the script and the lists change nothing else; the P1-03e points back to `built: false`).

## P1-03f — the score in Doctor

- **Kept each night** (workflow « Security exam (keep the report) », `.github/workflows/security-keep.yml`): when the
  night exam or the real site's checks end on main (red or green), its one job downloads that run's report and adds it
  to `night.json` / `real.json` on the data-only branch **`security-exam`** (never `main`, no code there), the last 14
  nights, newest first (`scripts/security-keep.mjs`). Only known points and states are kept (`@pilotix/shared ›
  examKeepOf`): no report can put text in Doctor. The night's time and commit come from GitHub (the run's start,
  `run_started_at`, and `head_sha`), never from the report, which a run that installed packages wrote: a report dated
  in the future could otherwise hide the real nights; a kept night dated more than 1 h ahead is dropped anyway. A run
  with no report is kept as « did not run ». The two exams keep no GitHub key of their own (their tests check it): only
  this job may write, and it installs nothing, so no package code runs next to its key.
- **Read by the server** (`apps/server/src/securityexam.ts`): both files from `raw.githubusercontent.com` (the public
  GitHub copy), at most once every 30 minutes, one read at a time, 5 s at most, no key. GitHub not answering keeps the
  last files read; once a read succeeded, the next ones run in the background (the Doctor never waits for GitHub; only
  the very first read can take up to 5 s); a file over 1 MB is not read. `SECURITY_EXAM_URL` changes the address,
  « off » turns it off.
- **Doctor › Serveur › « Examen de sécurité »** (`examVerdict` / `examDoctorItem` in `security-exam.ts`, fr/en/ar):
  « N sur 27 contrôles connus réussis — pas une garantie ». N = points that pass on last night's exam and are not red
  on the real site. « Red » for a point = failed or not proven (unknown).
  - **red** (e-mail + WhatsApp through `watchers.ts › alertStaff`, P0-07, once per 6 h): a point red on 2 nights in a
    row (the night exam, or the real site's checks). Only the nightly runs of the schedule count as nights (the keep job
    reads the run's trigger, `workflow_run.event`), one per day (two less than 16 h apart are one), and two more than
    48 h apart are not « in a row »; a run started by hand never adds a night: when it is the newest report and the
    point passes there, the point is clear; when it is red, the point shows yellow (1 night) until the nights say more;
    or a point that **failed** on pilotix.online (at once). A night-exam point « unknown » (not proven, e.g. Pilotix CI
    could not be read) 2 nights in a row alerts too: nothing proven for 2 nights is treated like red;
  - **yellow**: a point red one night only (Cloudflare's robot check on the real site one night is one), or no night
    report for more than 36 h / a run that broke before its report (« pas de rapport la nuit dernière »);
  - **green**: nothing red; **grey**: no report read yet (before the first night).
  - The list under it: each red point, how many nights in a row, « pilotix.online » and « ✗ » when the real site said so.
    « Résolu » hides it until the next report; « Ignorer » 7 days.
- **Its tests**: `packages/core/src/test/securityexam-score.test.ts` (one night yellow, two nights red, a gap or a green
  night breaks the row, runs started by hand never add a night (and a green one clears), a report dated in the future is not believed, a
  real-site failure red at once, Cloudflare unknown twice red, stale, none, what is kept),
  `scripts/security-keep-test.mjs` (job « Security exam (quick checks) »: the kept file, and the workflow writes only
  the branch, installs nothing, only runs on main), `scripts/security-score-test.mjs` (job « Server »: the reader asks
  at most every 30 min and in the background once it has files, keeps the last files, cleans what it reads, refuses a
  file over 1 MB, the Doctor's line, its « Résolu / Ignorer » and its French name in the alert e-mail).
- The alert e-mail / WhatsApp names it « Examen de sécurité : un point reste rouge 2 nuits de suite, ou a échoué sur
  pilotix.online » (`watchers.ts › TITLE`). One alert per 6 h for the line, whichever point (P0-07's rule).
- Known limits: the first score shows after the first night after the deploy; the branch is public like the repository
  (only point names and pass / fail, no detail text).

Rollback of P1-03f: remove the `examItem` line of `apps/server/src/doctor.ts` and delete `security-keep.yml` (the branch
`security-exam` can stay or be deleted; nothing else reads it).

## A key leaked

A key that reached GitHub stays readable in the history even once deleted from the files: deleting it is not enough,
**it must be replaced**, and only the owner can (he holds the accounts). The build says which file and which kind of key.

1. Open the service that gave the key (the build names it: GitHub, Google Cloud, Meta, Cloudflare, Backblaze…) and
   create a new key with the same rights.
2. Put the new key in the server's settings (`/opt/pilotix/deploy/.env`, never in Git) and restart at night with the
   usual « Déployer cette nuit », or in the shop's own settings screen when the key belongs to one shop.
3. In the same service, **delete the old key** (revoke). From then on the copy in the history opens nothing.
4. Remove the key from the file in a new commit (the build then passes) and keep it only in the settings.
5. Look at the service's log for use of the old key between the push and the revoke.

Rollback of P1-03a: drop the job « Secret scan » of `.github/workflows/build.yml` (the scan changes nothing else).
