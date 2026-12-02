# Recovery: getting Pilotix back after a disaster (P0-06)

Targets (owner, ROADMAP): back online in **2 hours** (RTO), **15 minutes** of data lost at most (RPO).
Today the RPO is **not met**: the backup is nightly (03:15, kept 14 days on the server, an encrypted copy at Backblaze
since 1 Dec 2026), so a crash can lose up to a day. S-07a (WAL every 5 min, D16 answer A) closes that gap.

## Rehearsal

`scripts/restore-rehearsal.sh <backup>` restores a backup (`.sql.gz` from the server or `.sql.gz.enc` from Backblaze)
into an isolated database of local staging, checks counts and relationships, starts Pilotix on it with everything outside
switched off (no Redis = no job, no courier, no message; no e-mail; a made-up `DATA_KEY`), and times each step. Its
report (`.staging/restore-report.md`, counts and times only) stays on the computer. `--drop` deletes the copy after.

| When | Backup | Restore + checks + Pilotix up | Result |
|---|---|---|---|
| 2 Dec 2026 (cloud chat) | demo shop, encrypted like Backblaze's copy (828 kB) | 7 s; 0 orphan rows; database steps = code (`146_page_purchase`, `p046_agency_alerts`); wrong passphrase stops at once | ✓ procedure works |
| _to do on the PC (P0-06b)_ | the real night copy (`C:\Users\alaed\pilotix-backups\`, or the latest from Backblaze) | _measured there_ | _fills the RTO line below_ |

## The day the server is lost (runbook)

Who decides: the owner. Write down the time the problem started (the RPO is measured from it).

1. **New server** (Contabo, Ubuntu): `curl -fsSL https://raw.githubusercontent.com/alaeddineballalou-hub/pilotix/main/deploy/install.sh | sudo bash -s -- pilotix.online`.
   It writes a new `deploy/.env` (new database password and `JWT_SECRET`: everyone logs in again, which is expected).
2. **The latest copy**: in Backblaze, bucket of D7, download the newest `pilotix-YYYY-MM-DD.sql.gz.enc` and
   `pilotix-keys.enc`. Decrypt both with the passphrase (kept away from the server, D7):
   `openssl enc -d -aes-256-cbc -pbkdf2 -iter 200000 -in <file>.enc -out <file>`.
3. **The secrets key**: put the `DATA_KEY=…` line of `pilotix-keys` into the new `deploy/.env`. Without it the couriers'
   keys, Meta tokens and other saved secrets in the copy cannot be read (they must then be typed again).
4. **Restore** (the app stopped, the database empty):
   `docker compose -f deploy/docker-compose.yml --env-file deploy/.env stop server`
   `gunzip -c pilotix-YYYY-MM-DD.sql.gz | docker compose -f deploy/docker-compose.yml --env-file deploy/.env exec -T postgres psql -U pilotix -v ON_ERROR_STOP=1 pilotix`
   then `… start server`: it runs the database steps added since the copy by itself (`migrate.js` at start).
5. **Point the site at it**: Cloudflare › DNS: `pilotix.online` (and `direct.`, `go.`) to the new address; GitHub ›
   Settings › Secrets: `DEPLOY_HOST`; the shops' own domains follow by themselves (Caddy asks for their certificates).
6. **Check**: `https://pilotix.online/api/health`; log in; control room › Doctor all green; Doctor › Tâches shows the
   courier sync running; the counts look like the last rehearsal's. Tell the shops what was lost: everything after the
   copy's newest order (the rehearsal report prints it).

## Rolling back a bad update (runbook)

- **App only** (no database step in it): the owner asks, then deploy the previous `main` version that was live
  (`state/board.liveSha` of the Deploy page): `gh workflow run deploy.yml -f source=urgent -f sha=<that sha>`
  (CLAUDE.md §5). Minutes.
- **With a database step**: steps only add (tables, columns with `IF NOT EXISTS`) and are never undone (CLAUDE.md
  « Database steps »), so the older app runs on the newer database; roll the app back as above. A step that broke
  something is fixed **forward**: a new step at the end (or `db-step-fix:` when the step stopped the server).
  Every step is forward-only: there is no « down » step to run.
- **Data written wrong by a bug**: never restore the whole database over live orders. Restore the copy beside it (the
  rehearsal script), compare, and correct only the rows concerned, each correction a decision (AGENTS.md §8).

## RTO today

| Part | Time | Source |
|---|---|---|
| New server + install | unmeasured (estimate 20–40 min) | to measure once on a spare server |
| Download + decrypt + restore | demo: 7 s; real: P0-06b | `scripts/restore-rehearsal.sh` |
| DNS through Cloudflare | minutes | Cloudflare proxied records |
| **Total** | **Unverified** until P0-06b | the recovery gate stays failed until measured under 2 h |
