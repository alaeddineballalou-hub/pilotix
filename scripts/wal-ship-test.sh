#!/usr/bin/env bash
# The server's change log (WAL) sending — rehearsal (ledger S-07a2). Synthetic data only, on this computer only.
#
#   bash scripts/wal-ship-test.sh            (Docker needed; about a minute; leaves nothing behind but the report)
#
# Runs the real pieces: PostgreSQL started from deploy/docker-compose.yml with its own archive settings, and
# deploy/wal-ship.sh (every minute's sending, and the nightly full copy), with a made-up passphrase and a folder that
# stands for the Backblaze bucket (PILOTIX_TEST_REMOTE). Checks:
#   1. off while the 4 BACKUP_… lines are missing (nothing sent, nothing said every minute);
#   2. archive_mode on, archive_timeout 300 s, every finished WAL file archived (none refused), no half-written file sent;
#   3. a failed send keeps the sealed files and the clear WAL, and the next minute sends them;
#   4. after sending, the clear WAL files are gone from the server's folder; the bucket holds only sealed files;
#   5. from the bucket alone: decrypt the full copy and every WAL file, replay → every order is back;
#   6. the Doctor's copies of the status in the backups folder (S-07a3): archive off / on, waiting, the full copy.
# Nothing here reads, writes or reaches the production server, its database or its secrets.
set -euo pipefail
cd "$(dirname "$0")/.."
export MSYS_NO_PATHCONV=1

P=pilotix-walship-test
DIR=.staging/walship
REMOTE=$DIR/bucket
RESTORE=pilotix-walship-restore
IMAGE=postgres:16-alpine
host() { if command -v cygpath >/dev/null 2>&1; then cygpath -m "$PWD/$1"; else echo "$PWD/$1"; fi; }

cleanup() {
  docker compose -p "$P" -f deploy/docker-compose.yml --env-file "$DIR/.env" down -v >/dev/null 2>&1 || true
  docker rm -f "$RESTORE" >/dev/null 2>&1 || true
  docker volume rm -f "$RESTORE-data" >/dev/null 2>&1 || true
}
mkdir -p "$DIR"
touch "$DIR/.env"
trap cleanup EXIT
cleanup
rm -rf "$DIR"
mkdir -p "$DIR/wal" "$DIR/backups" "$REMOTE" "$DIR/restore/base" "$DIR/restore/wal"
chmod 777 "$DIR/wal" 2>/dev/null || true

PASS=$(openssl rand -hex 24)
# relative to the repository (deploy/wal-ship.sh runs from there): Git Bash's openssl cannot open /c/… paths
export PILOTIX_WAL_DIR="$DIR/wal" PILOTIX_BACKUP_DIR="$DIR/backups" PILOTIX_TEST_REMOTE="$REMOTE"
export PILOTIX_ENV_FILE="$DIR/.env"
export PILOTIX_COMPOSE="docker compose -p $P -f deploy/docker-compose.yml --env-file $DIR/.env"
FAIL=0
check() { if [ "$2" = "$3" ]; then echo "  ✓ $1"; else echo "  ✗ $1 (expected « $2 », got « $3 »)"; FAIL=1; fi; }
sql() { $PILOTIX_COMPOSE exec -T postgres psql -U pilotix -d pilotix -v ON_ERROR_STOP=1 -qtAc "$1"; }
files() { find "$1" -maxdepth 1 -type f ! -name '.*' | wc -l | tr -d ' '; }

base_env() {
  cat > "$DIR/.env" <<EOF
POSTGRES_PASSWORD=walship_test_only
JWT_SECRET=walship_test_only_not_a_secret
DOMAIN=example.test
WAL_HOST_DIR=$(host "$DIR/wal")
EOF
}

echo "== 1. off without the 4 BACKUP_… lines"
base_env
OUT=$(bash deploy/wal-ship.sh)
check "every minute: says nothing" "" "$OUT"
check "nightly: says it is off" "WAL: off (PG_ARCHIVE_MODE is not on in deploy/.env: the 4 BACKUP_… lines, then install.sh)" "$(bash deploy/wal-ship.sh base)"
check "the Doctor reads « archive off » (S-07a3)" "off" "$(sed -E 's/.*"archive":"([a-z]+)".*/\1/' "$DIR/backups/wal-status.json" 2>/dev/null)"

echo "== 1b. archiving on but a BACKUP_… line empty: said every minute, never silent"
printf 'PG_ARCHIVE_MODE=on\nBACKUP_B2_BUCKET=""\n' >> "$DIR/.env"
if ERR=$(bash deploy/wal-ship.sh 2>&1); then echo "  ✗ it said OK"; FAIL=1; else echo "  ✓ it fails: ${ERR:0:90}…"; fi
check "the status file says so" "false" "$(sed -E 's/.*"ok":(true|false).*/\1/' "$DIR/wal/.status.json" 2>/dev/null)"

echo "== 1c. disk guard: a full disk never stops a send that works; only what cannot be sent is dropped, and it is said"
base_env
printf 'BACKUP_B2_BUCKET=b\nBACKUP_B2_KEY_ID=k\nBACKUP_B2_KEY=k\nBACKUP_PASSPHRASE=%s\nPG_ARCHIVE_MODE=on\n' "$PASS" >> "$DIR/.env"
GUARD=$DIR/guard-bucket
for n in 000000010000000000000001 000000010000000000000002; do echo synthetic > "$DIR/wal/$n"; done
PILOTIX_TEST_REMOTE=$GUARD PILOTIX_WAL_FREE_MIN=101 bash deploy/wal-ship.sh >/dev/null 2>&1 || true
check "disk « full », bucket reachable: both files sent, none dropped" "2" "$(files "$GUARD/wal")"
for n in 000000010000000000000003 000000010000000000000004; do echo synthetic > "$DIR/wal/$n"; done
touch "$DIR/no-bucket"
ERR=$(PILOTIX_TEST_REMOTE=$DIR/no-bucket PILOTIX_WAL_FREE_MIN=101 bash deploy/wal-ship.sh 2>&1 >/dev/null || true)
check "disk « full », bucket out of reach: both dropped" "0" "$(files "$DIR/wal")"
case "$ERR" in *"DISK ALMOST FULL — 2 unsent"*) echo "  ✓ said: ${ERR:0:80}…" ;; *) echo "  ✗ not said (« $ERR »)"; FAIL=1 ;; esac
for n in 000000010000000000000005; do echo synthetic > "$DIR/wal/$n"; done
sed -i 's/^BACKUP_B2_KEY=k$/BACKUP_B2_KEY=""/' "$DIR/.env"
PILOTIX_WAL_FREE_MIN=101 bash deploy/wal-ship.sh >/dev/null 2>&1 || true
check "a BACKUP_… line empty: the guard still runs" "0" "$(files "$DIR/wal")"
check "nothing reached the real test bucket" "0" "$(find "$REMOTE" -type f | wc -l | tr -d ' ')"
rm -rf "$GUARD" "$DIR/no-bucket" "$DIR/wal/.out" "$DIR/wal/.status.json" "$DIR/wal/.last-sent"
check "nothing sent" "0" "$(find "$REMOTE" -type f | wc -l | tr -d ' ')"

echo "== 1c2. a big backlog (bucket away for days) and a « full » disk: the guard still works and says so"
base_env
printf 'BACKUP_B2_BUCKET=b\nBACKUP_B2_KEY_ID=k\nBACKUP_B2_KEY=k\nBACKUP_PASSPHRASE=%s\nPG_ARCHIVE_MODE=on\n' "$PASS" >> "$DIR/.env"
mkdir -p "$DIR/wal/.out/wal"
# 2 000 waiting files, already sealed (no openssl needed): their list is far over a pipe's 64 KB
for i in $(seq 1 2000); do n=$(printf '0000000100000000%08X' "$i"); : > "$DIR/wal/$n"; : > "$DIR/wal/.out/wal/$n.gz.enc"; done
echo synthetic > "$DIR/wal/00000002.history"
touch "$DIR/no-bucket"
RC=0
ERR=$(PILOTIX_TEST_REMOTE=$DIR/no-bucket PILOTIX_WAL_FREE_MIN=101 bash deploy/wal-ship.sh 2>&1 >/dev/null) || RC=$?
check "it ends as a failed send (exit 1), not cut off" "1" "$RC"
check "every unsent WAL file dropped" "0" "$(find "$DIR/wal" -maxdepth 1 -type f -name '????????????????????????' | wc -l | tr -d ' ')"
check "the .history file kept" "1" "$(find "$DIR/wal" -maxdepth 1 -name '*.history' | wc -l | tr -d ' ')"
check "their sealed copies dropped too (the .history one stays)" "00000002.history.gz.enc" "$(ls "$DIR/wal/.out/wal")"
case "$ERR" in *"DISK ALMOST FULL — 2000 unsent"*) echo "  ✓ said: DISK ALMOST FULL — 2000…" ;; *) echo "  ✗ not said (« ${ERR:0:200} »)"; FAIL=1 ;; esac
check "the status file says so" "false" "$(sed -E 's/.*"ok":(true|false).*/\1/' "$DIR/wal/.status.json" 2>/dev/null)"
rm -rf "$DIR/wal"/* "$DIR/wal/.out" "$DIR/wal/.status.json" "$DIR/no-bucket"

echo "== 1c3. a send cut short: what reached the bucket is not sent again; at most a batch a run"
GUARD=$DIR/guard-bucket
for i in 1 2 3 4 5; do echo "synthetic $i" > "$DIR/wal/00000001000000000000001$i"; done
PILOTIX_TEST_REMOTE=$GUARD PILOTIX_TEST_SEND_MAX=2 bash deploy/wal-ship.sh >/dev/null 2>&1 && { echo "  ✗ a cut send said OK"; FAIL=1; } || true
check "2 files reached the bucket" "2" "$(files "$GUARD/wal")"
check "their clear copies are gone, 3 wait" "3" "$(files "$DIR/wal")"
check "3 sealed copies wait" "3" "$(files "$DIR/wal/.out/wal")"
for i in 6 7; do echo "synthetic $i" > "$DIR/wal/00000001000000000000001$i"; done
PILOTIX_TEST_REMOTE=$GUARD PILOTIX_WAL_BATCH=1 bash deploy/wal-ship.sh >/dev/null 2>&1 || true
check "batch of 1: the 3 sealed before + 1 new sent (6 in the bucket)" "6" "$(files "$GUARD/wal")"
check "batch of 1: 1 waits for the next minute" "1" "$(files "$DIR/wal")"
LAST=$(PILOTIX_TEST_REMOTE=$GUARD bash deploy/wal-ship.sh 2>&1 || true)
check "next minute: all 7 in the bucket" "7" "$(files "$GUARD/wal")"
case "$LAST" in "WAL: 1 file(s) sent"*) echo "  ✓ only the one left was sent (none twice)" ;; *) echo "  ✗ « $LAST »"; FAIL=1 ;; esac
check "nothing waits" "0" "$(files "$DIR/wal")"
check "nothing reached the real test bucket" "0" "$(find "$REMOTE" -type f | wc -l | tr -d ' ')"
rm -rf "$GUARD" "$DIR/wal/.out" "$DIR/wal/.status.json" "$DIR/wal/.last-sent"

echo "== 1d. bucket out of reach night after night: one full copy at most stays on the server (never fills the disk)"
base_env
printf 'BACKUP_B2_BUCKET=b\nBACKUP_B2_KEY_ID=k\nBACKUP_B2_KEY=k\nBACKUP_PASSPHRASE=%s\nPG_ARCHIVE_MODE=on\n' "$PASS" >> "$DIR/.env"
# a made-up « docker compose » that answers pg_basebackup with synthetic bytes: no database, no Docker needed here
printf '#!/usr/bin/env bash\necho synthetic-full-copy\n' > "$DIR/fake-compose.sh"
mkdir -p "$DIR/wal/.out/base"
echo old > "$DIR/wal/.out/base/pilotix-base-2000-01-01.tar.gz.enc" # an older night's copy the bucket never took
echo old > "$DIR/backups/pilotix-base-2000-01-01.tar.gz"
touch "$DIR/no-bucket" # a file where the bucket folder should be: every send fails
for night in 1 2; do
  PILOTIX_COMPOSE="bash $DIR/fake-compose.sh" PILOTIX_TEST_REMOTE=$DIR/no-bucket bash deploy/wal-ship.sh base >/dev/null 2>&1 &&
    { echo "  ✗ night $night: it said OK"; FAIL=1; } || true
done
check "sealed full copies waiting on the server" "1" "$(find "$DIR/wal/.out/base" -type f -name '*.enc' | wc -l | tr -d ' ')"
check "the one waiting is tonight's" "pilotix-base-$(date +%F).tar.gz.enc" "$(basename "$(find "$DIR/wal/.out/base" -type f -name '*.enc')")"
check "clear full copies on the server" "1" "$(find "$DIR/backups" -name 'pilotix-base-*.tar.gz' | wc -l | tr -d ' ')"
check "the status file says the full copy failed" "false" "$(sed -E 's/.*"ok":(true|false).*/\1/' "$DIR/wal/.status-base.json")"

echo "== 1e. a send stuck holding the lock: the next minutes say so, never silent"
if command -v flock >/dev/null 2>&1; then
  echo $(($(date +%s) - 3600)) > "$DIR/wal/.running"
  flock "$DIR/wal/.lock" sleep 5 &
  HOLDER=$!
  sleep 1
  if ERR=$(bash deploy/wal-ship.sh 2>&1); then echo "  ✗ it said OK"; FAIL=1; else echo "  ✓ it fails: ${ERR:0:90}…"; fi
  check "the status file says it is stuck" "false" "$(sed -E 's/.*"ok":(true|false).*/\1/' "$DIR/wal/.status.json")"
  echo $(date +%s) > "$DIR/wal/.running"
  check "held for a short time: quiet (a slow send, not stuck)" "" "$(bash deploy/wal-ship.sh 2>&1)"
  wait "$HOLDER" || true
else
  echo "  - skipped: no flock here (the server always has it)"
fi
check "nothing reached the real test bucket (full copies)" "0" "$(find "$REMOTE" -type f | wc -l | tr -d ' ')"
rm -rf "$DIR/wal/.out" "$DIR/wal/.status.json" "$DIR/wal/.status-base.json" "$DIR/wal/.running" "$DIR/backups"/* "$DIR/fake-compose.sh" "$DIR/no-bucket"

echo "== 2. on: PostgreSQL from deploy/docker-compose.yml keeps its change log"
base_env
cat >> "$DIR/.env" <<EOF
BACKUP_B2_BUCKET=made-up-bucket
BACKUP_B2_KEY_ID=made-up-key-id
BACKUP_B2_KEY=made-up-key
BACKUP_PASSPHRASE=$PASS
PG_ARCHIVE_MODE=on
EOF
$PILOTIX_COMPOSE up -d postgres >/dev/null 2>&1
# pg_isready also answers for the image's first-start server, which then restarts: wait for the real one's setting
for _ in $(seq 1 90); do [ "$(sql 'SHOW archive_mode' 2>/dev/null)" = on ] && break; sleep 1; done
sleep 2
for _ in $(seq 1 30); do [ "$(sql 'SHOW archive_mode' 2>/dev/null)" = on ] && break; sleep 1; done
check "archive_mode" "on" "$(sql 'SHOW archive_mode')"
check "archive_timeout" "5min" "$(sql 'SHOW archive_timeout')"
sql "CREATE TABLE orders (id serial PRIMARY KEY, ref text NOT NULL, total int NOT NULL)"
sql "INSERT INTO orders (ref, total) SELECT 'night-' || g, 1000 + g FROM generate_series(1, 400) g"

echo "== 3. the nightly full copy"
OUT=$(bash deploy/wal-ship.sh base)
echo "  $OUT"
check "full copy sealed in the bucket" "1" "$(find "$REMOTE/base" -name 'pilotix-base-*.tar.gz.enc' | wc -l | tr -d ' ')"
check "one clear full copy kept on the server" "1" "$(find "$DIR/backups" -name 'pilotix-base-*.tar.gz' | wc -l | tr -d ' ')"
check "the Doctor reads the nightly full copy (S-07a3)" "true" "$(sed -E 's/.*"ok":(true|false).*/\1/' "$DIR/backups/wal-base-status.json" 2>/dev/null)"

echo "== 4. the day's orders, WAL archived"
sql "INSERT INTO orders (ref, total) SELECT 'day-' || g, 2000 + g FROM generate_series(1, 300) g"
SEG=$(sql "SELECT pg_walfile_name(pg_switch_wal())")
for _ in $(seq 1 60); do [ "$(sql "SELECT coalesce(last_archived_wal, '') >= '$SEG' FROM pg_stat_archiver")" = t ] && break; sleep 1; done
check "no WAL file refused by the archive" "0" "$(sql 'SELECT failed_count FROM pg_stat_archiver')"
check "no half-written file left" "0" "$(find "$DIR/wal" -maxdepth 1 -name '.*.tmp' | wc -l | tr -d ' ')"
WAITING=$(files "$DIR/wal")
[ "$WAITING" -gt 0 ] && echo "  ✓ $WAITING WAL file(s) waiting to leave" || { echo "  ✗ no WAL file archived"; FAIL=1; }

echo "== 5. the send fails (bucket out of reach): nothing lost"
mv "$REMOTE" "$REMOTE.away"
touch "$REMOTE" # a file where the folder should be: the copy fails
if bash deploy/wal-ship.sh >/dev/null 2>&1; then echo "  ✗ a failed send said OK"; FAIL=1; else echo "  ✓ the failed send says so (cron log)"; fi
check "clear WAL still on the server" "$WAITING" "$(files "$DIR/wal")"
check "sealed files kept for the next minute" "$WAITING" "$(files "$DIR/wal/.out/wal")"
check "the status file says the send failed (what S-07a3's Doctor reads)" "false" "$(sed -E 's/.*"ok":(true|false).*/\1/' "$DIR/wal/.status.json")"
check "the Doctor's copy says so, with its oldest waiting file (S-07a3)" "false 1" "$(sed -E 's/.*"ok":(true|false).*/\1/' "$DIR/backups/wal-status.json" 2>/dev/null) $(grep -c '"oldestWaiting":"20[0-9-]*T' "$DIR/backups/wal-status.json")"
rm -f "$REMOTE"; mv "$REMOTE.away" "$REMOTE"

echo "== 6. the next minute sends them"
OUT=$(bash deploy/wal-ship.sh)
echo "  $OUT"
check "WAL in the bucket" "$WAITING" "$(files "$REMOTE/wal")"
check "clear WAL gone from the server" "0" "$(files "$DIR/wal")"
check "nothing left waiting" "0" "$(files "$DIR/wal/.out/wal")"
check "a quiet minute says nothing" "" "$(bash deploy/wal-ship.sh)"
check "the bucket holds only sealed files (name)" "0" "$(find "$REMOTE" -type f ! -name '*.enc' | wc -l | tr -d ' ')"
UNSEALED=0
for f in $(find "$REMOTE" -type f); do [ "$(head -c 8 "$f")" = Salted__ ] || UNSEALED=$((UNSEALED + 1)); done
check "the bucket holds only sealed files (openssl header)" "0" "$UNSEALED"
check "the status file says the last send was good" "true" "$(sed -E 's/.*"ok":(true|false).*/\1/' "$DIR/wal/.status.json")"
check "the Doctor's copy: good, nothing waiting, archive on (S-07a3)" "true 0 on" "$(sed -E 's/.*"ok":(true|false),"waiting":([0-9]+),.*"archive":"([a-z]+)".*/\1 \2 \3/' "$DIR/backups/wal-status.json")"
EXPECT=$(sql "SELECT count(*) || ' ' || sum(total) FROM orders")

echo "== 7. the server is lost: restore from the bucket alone"
$PILOTIX_COMPOSE down -v >/dev/null 2>&1
rm -rf "$DIR/wal" "$DIR/backups"
dec() { BACKUP_PASSPHRASE="$PASS" openssl enc -d -aes-256-cbc -pbkdf2 -iter 200000 -in "$1" -pass env:BACKUP_PASSPHRASE; }
for f in "$REMOTE"/base/*.enc; do dec "$f" | gunzip -c > "$DIR/restore/base/base.tar"; done
for f in "$REMOTE"/wal/*.gz.enc; do dec "$f" | gunzip -c > "$DIR/restore/wal/$(basename "${f%.gz.enc}")"; done
cat > "$DIR/restore/start.sh" <<'EOS'
set -e
D=/var/lib/postgresql/data
tar -xf /restore/base/base.tar -C "$D"
printf "restore_command = 'cp /restore/wal/%%f %%p'\nrecovery_target_action = 'promote'\n" >> "$D/postgresql.auto.conf"
touch "$D/recovery.signal"
chown -R postgres:postgres "$D" /restore
chmod 700 "$D"
exec docker-entrypoint.sh postgres
EOS
docker create --name "$RESTORE" -v "$RESTORE-data:/var/lib/postgresql/data" --entrypoint sh "$IMAGE" /restore/start.sh >/dev/null
docker cp "$DIR/restore/." "$RESTORE:/restore" >/dev/null
docker start "$RESTORE" >/dev/null
for _ in $(seq 1 120); do
  [ "$(docker exec "$RESTORE" psql -U pilotix -d pilotix -qtAc 'SELECT pg_is_in_recovery()' 2>/dev/null)" = f ] && break; sleep 1
done
GOT=$(docker exec "$RESTORE" psql -U pilotix -d pilotix -qtAc "SELECT count(*) || ' ' || sum(total) FROM orders" 2>/dev/null || echo "not restored")
check "every order back (count, sum of totals)" "$EXPECT" "$GOT"
check "day orders (only in the WAL sent every minute)" "300" "$(docker exec "$RESTORE" psql -U pilotix -d pilotix -qtAc "SELECT count(*) FROM orders WHERE ref LIKE 'day-%'" 2>/dev/null || echo '?')"

rm -rf "$DIR"
mkdir -p .staging
{
  echo "# WAL sending — rehearsal $(date '+%Y-%m-%d %H:%M') (synthetic data)"
  echo; echo "Orders at the end: $EXPECT · restored from the bucket alone: $GOT · WAL files sent: $WAITING"
  echo "Result: $([ $FAIL = 0 ] && echo '**OK**' || echo '**FAILED**')"
} > .staging/walship-report.md
[ $FAIL = 0 ] || { echo; echo "WAL SENDING REHEARSAL FAILED"; exit 1; }
echo; echo "WAL SENDING REHEARSAL OK"
