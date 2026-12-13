# Security exam (ledger P1-03, ROADMAP Phase 1 item 10)

The 27 points of the checklist video as automatic checks, a plain system with no AI inside. Built in small parts (split
13 Dec 2026, one run each):

| Part | What | Status |
|---|---|---|
| P1-03a | A change that carries a real key is refused by the build; the whole Git history scanned once | done |
| P1-03b | The exam's list in one place (`packages/shared`): each point, its expected value, where it is checked; the list of doors read from the code (routes, uploads, `docs/access-matrix.md`): a new door without its check fails the build | todo |
| P1-03c | 2–3 quick checks on each build (seconds; none for a docs-only change) | todo |
| P1-03d | The full exam once a night on a local test copy with synthetic data (scheduled workflow); reads Phase 1's own test results like a scoreboard instead of repeating them | todo |
| P1-03e | About 20 read-only GET checks a night on pilotix.online (security headers; `/.env`, `/.git/config`, `/backup.sql`, source maps answer « not found »), marked by a header; never a login, never a form | todo |
| P1-03f | The score in Doctor (« N known checks passed — not a guarantee »); an alert (P0-07) only when a point stays red 2 nights in a row or turns red on the real site | todo |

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
