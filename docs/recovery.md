# Recovery: getting Pilotix back after a disaster (P0-06)

Targets (owner, ROADMAP): back online in **2 hours** (RTO), **15 minutes** of data lost at most (RPO).
Today the RPO is **not met**: the backup is nightly (03:15, kept 14 days on the server, an encrypted copy at Backblaze
since 1 Dec 2026), so a crash can lose up to a day. S-07a (WAL every 5 min, D16 answer A) closes that gap.

Going back after a bad update (an older app, or a database step fixed going forward) is a different thing: [rollback.md](rollback.md).

## Rehearsal

`scripts/restore-rehearsal.sh <backup>` restores a backup (`.sql.gz` from the server or `.sql.gz.enc` from Backblaze)
into an isolated database of local staging, checks counts and relationships, starts Pilotix on it with everything outside
switched off (no Redis = no job, no courier, no message; no e-mail; a made-up `DATA_KEY`), and times each step. Its
report (`.staging/restore-report.md`, counts and times only) stays on the computer. `--drop` deletes the copy after.

| When | Backup | Restore + checks + Pilotix up | Result |
|---|---|---|---|
| 2 Dec 2026 (cloud chat) | demo shop, encrypted like Backblaze's copy (828 kB) | 7 s; 0 orphan rows; database steps = code (`146_page_purchase`, `p046_agency_alerts`); wrong passphrase stops at once | ✓ procedure works |
| _to do on the PC (P0-06b)_ | the real night copy (`C:\Users\alaed\pilotix-backups\`, or the latest from Backblaze) | _measured there_ | _fills the RTO line below_ |

## Restore to a chosen minute (S-07a1, rehearsed; not on the server yet)

`bash scripts/pitr-rehearsal.sh` (Docker, synthetic data, ~25 s, leaves nothing behind but `.staging/pitr-report.md`)
proves the way S-07a will bring the database back to **any minute** (D16 answer A), with plain PostgreSQL 16 and the
same encryption as `deploy/backup.sh` — no new tool (no WAL-G):

1. PostgreSQL keeps its change log: `wal_level=replica`, `archive_mode=on`, `archive_timeout` (the server: 300 s),
   `archive_command='test ! -f /wal/%f && cp %p /wal/%f'` (never overwrites a file already archived).
2. A **physical** full copy (`pg_basebackup -Ft -z -X fetch`): the WAL can only be replayed on top of one; the nightly
   `pg_dump` stays as it is beside it.
3. Every finished WAL file gzipped, then sealed with `openssl enc -aes-256-cbc -pbkdf2 -iter 200000` under the backups'
   passphrase, then sent. A WAL file is always 16 MB, even after a quiet 5 minutes: gzip makes it under 1 MB
   (rehearsal: 5 files, 65 MB → 3.1 MB sealed). Without it, one every 5 min would send ~4.6 GB a day to Backblaze.
4. Restore: decrypt the full copy and the WAL, unpack the copy into an empty data folder, then
   `restore_command='cp /restore/wal/%f %p'`, `recovery_target_time='<the minute>'`, `recovery_target_action='promote'`
   and a `recovery.signal` file; PostgreSQL replays up to that minute and opens for writing.

| When | Data | From « server lost » to open for writing | Result |
|---|---|---|---|
| 2 Dec 2026 (autopilot, PC) | synthetic: 500 orders in the full copy, 300 only in the WAL, then every order deleted | 4 s (decrypt 1 s); 800/800 orders and their totals back, 0 written after the chosen minute, takes new orders | ✓ procedure works |

RPO with it: at most `archive_timeout` + the sending delay — planned 300 s + 60 s on the server, under the 15 min, but
the rehearsal sends once at the end, so the delay is measured only in S-07a3. Note for S-07a3: `archive_timeout` switches
the file only when something was written, so on a quiet server the newest WAL sent can be older than 5 min without
anything being lost (the Doctor compares it with the last write, not with the clock alone). Still to do: S-07a3 (the
Doctor shows the age of the newest WAL sent and turns red above 15 min).

### On the server (S-07a2, the owner's yes D26: it restarts PostgreSQL once, at a night deploy)

- `deploy/docker-compose.yml` › postgres: `archive_mode=${PG_ARCHIVE_MODE}`, `archive_timeout=300`, each finished WAL
  file copied to `/opt/pilotix-wal` (written as `.<name>.tmp`, then renamed, so only whole files are ever sent).
- `deploy/install.sh` turns it on only when `deploy/.env` has the 4 `BACKUP_…` lines of `deploy/backup.sh` (the same
  bucket and passphrase as the control room's off-site copy, which keeps its own settings in the database), and writes
  `PG_ARCHIVE_MODE=on|off` into `deploy/.env` so every `docker compose up` starts PostgreSQL the same way.
- `deploy/wal-ship.sh` every minute (cron `/etc/cron.d/pilotix-wal`, log `/var/log/pilotix-wal.log`): new WAL files
  gzipped, sealed, sent to `b2:<bucket>/wal/`, then deleted here; a failed send keeps them and the next minute retries.
- `deploy/backup.sh` at 03:15, after the `pg_dump`: `wal-ship.sh base` — a physical full copy (`pg_basebackup`) sealed
  and sent to `b2:<bucket>/base/`; then the bucket's `base/` and `wal/` files older than 8 days are deleted (a restore
  to any minute of the last 7 days). Only the newest full copy stays on the server (one clear, one sealed), sent or
  not: a bucket out of reach for many nights never piles full copies up on the database's disk. The full copy has its
  own lock, so its up to 2 hours never stop the minute's sending; every bucket call has a time limit (10 min for WAL,
  2 h for a full copy, then the rclone container is removed).
- Never silent: archiving on with a `BACKUP_…` line empty, a send the bucket refuses, a full copy that fails
  (`pg_basebackup` stops after 2 h), a send that has held the lock over 20 minutes — each says « WAL: NOT SENT … » in the log and in
  `/opt/pilotix-wal/.status.json` (the nightly full copy: `.status-base.json`, so a quiet minute never hides it; `at`, `ok`, `waiting`, `lastSent`, `error`; no secret), which S-07a3's Doctor reads
  to turn red and alert. Disk guard, only when a send failed or cannot work: under 10 % free, the oldest unsent WAL files are dropped (a gap in the
  restore to a minute, said in the log and the status) rather than let the database's disk fill; `.history` / `.backup`
  files are never dropped (it works with thousands of files waiting: rehearsal 1c2).
- After a long outage: at most 300 new files are sealed a run (oldest first), and a send cut short (10 min) keeps what
  already reached the bucket — those clear copies are deleted, so the backlog shrinks run after run (rehearsal 1c3).
- Known limits for S-07a3's Doctor: when `install.sh` runs while a database step is running (`up --no-recreate`),
  PostgreSQL keeps its old setting until the next install although `.env` says `PG_ARCHIVE_MODE=on`: the Doctor must
  compare with PostgreSQL's own `archive_mode` and `pg_stat_archiver`. `pg_basebackup -X fetch` can fail on a very busy
  night (loud; the next night retries).
- The bucket key needs the `deleteFiles` right for the 8-day clean-up (`--b2-hard-delete`); without it nothing is lost,
  the bucket only grows, and the log says so.
- First deploy of this change: the new PostgreSQL settings restart PostgreSQL **once** (a few seconds), even while
  archiving stays off; turning it on or off later restarts it once more.
- Rollback: `WAL_OFF=1` in `deploy/.env`, run `install.sh` (PostgreSQL restarts once); the nightly `pg_dump` and the
  control room's off-site copy are unchanged either way. The minute job then stops at once, so WAL files not yet sent
  stay in `/opt/pilotix-wal` (and `.out/`): first run `bash deploy/wal-ship.sh` by hand while archiving is still on, or
  delete that folder's content after the rollback.
- Restore: as in the rehearsal above, from `base/pilotix-base-<day>.tar.gz.enc` (decrypt, gunzip, `tar -xf` into the
  empty data folder) and every `wal/*.gz.enc` after it.

`bash scripts/wal-ship-test.sh` (Docker, synthetic data, ~1 min) runs these pieces as they are — PostgreSQL from
`deploy/docker-compose.yml`, `wal-ship.sh` every minute and at night, with a folder standing for the bucket — and checks:
off without the 4 lines; nothing half-written sent; a failed send loses nothing and the next minute sends it; restored
from the bucket alone, every order is back (2 Dec 2026: ✓, 700/700 orders, 5 WAL files; also: a BACKUP_… line empty → fails loudly, disk guard drops and says so, every bucket file has the openssl header).

## The day the server is lost (runbook)

Who decides: the owner. Write down the time the problem started (the RPO is measured from it).

1. **New server** (Contabo, Ubuntu): `curl -fsSL https://raw.githubusercontent.com/alaeddineballalou-hub/pilotix/main/deploy/install.sh | sudo bash -s -- pilotix.online`.
   It writes a new `deploy/.env` (new database password and `JWT_SECRET`: everyone logs in again, which is expected).
2. **The latest copy**: in Backblaze, bucket of D7, download the newest `pilotix-YYYY-MM-DD.sql.gz.enc` and
   `pilotix-keys.enc`. Decrypt both with the passphrase (kept away from the server, D7):
   `openssl enc -d -aes-256-cbc -pbkdf2 -iter 200000 -in <file>.enc -out <file>`.
3. **The secrets key**: put the `DATA_KEY=…` line of `pilotix-keys` (and `DATA_KEY_OLD=…` when it is there: a change of the key was going on, [secrets.md](secrets.md) §1.5) into the new `deploy/.env`. Without it the couriers'
   keys, Meta tokens and other saved secrets in the copy cannot be read (they must then be typed again).
4. **Restore** (the app stopped, the database empty):
   `docker compose -f deploy/docker-compose.yml --env-file deploy/.env stop worker server`
   `gunzip -c pilotix-YYYY-MM-DD.sql.gz | docker compose -f deploy/docker-compose.yml --env-file deploy/.env exec -T postgres psql -U pilotix -v ON_ERROR_STOP=1 pilotix`
   then `… start server worker`: the server runs the database steps added since the copy by itself (`migrate.js` at start).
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
