#!/usr/bin/env bash
# Restore to a chosen minute — rehearsal (ledger S-07a1, docs/recovery.md). Synthetic data only, on this computer only.
#
#   bash scripts/pitr-rehearsal.sh            (Docker needed; about 25 seconds; leaves nothing behind)
#
# What it proves, the way S-07a will run on the server (D16 answer A):
#   1. a PostgreSQL 16 that keeps its change log (WAL): archive_mode on, each finished WAL file copied aside
#      (archive_command), a new file at least every ARCHIVE_TIMEOUT seconds (the server will use 300 s = 5 min);
#   2. a full copy (pg_basebackup), then more orders, then « the mistake » (every order deleted) at a known minute;
#   3. the full copy and the WAL files (WAL gzipped first) encrypted like deploy/backup.sh (openssl aes-256-cbc, pbkdf2 200 000)
#      into a folder that stands for Backblaze — with a made-up passphrase, never the real one;
#   4. « the server is lost »: the database, its change log and the clear copies are deleted;
#   5. from the encrypted files only: decrypt, put the full copy back, replay the WAL up to the minute BEFORE the
#      mistake (recovery_target_time), and check every order written before it is back and nothing after it.
# Each step is timed; the report goes to .staging/pitr-report.md (ignored by git). Nothing here reads, writes or
# reaches the production server, its database or its secrets.
set -euo pipefail
cd "$(dirname "$0")/.."
export MSYS_NO_PATHCONV=1 # Git Bash on Windows: keep the container paths (/wal, /restore) as they are

IMAGE=postgres:16-alpine
SRC=pilotix-pitr-src
DST=pilotix-pitr-restore
V_SRC=pilotix-pitr-src-data
V_WAL=pilotix-pitr-wal
V_DST=pilotix-pitr-restore-data
ARCHIVE_TIMEOUT=${ARCHIVE_TIMEOUT:-60}
DIR=.staging/pitr
OFFSITE=$DIR/offsite # stands for the Backblaze bucket: only encrypted files ever go there
PASS=$(openssl rand -hex 24) # made-up passphrase, this run only

cleanup() {
  docker rm -f "$SRC" "$DST" >/dev/null 2>&1 || true
  docker volume rm -f "$V_SRC" "$V_WAL" "$V_DST" >/dev/null 2>&1 || true
}
trap cleanup EXIT
cleanup
rm -rf "$DIR"
mkdir -p "$OFFSITE/base" "$OFFSITE/wal" "$DIR/clear" "$DIR/restore/base" "$DIR/restore/wal"

T0=$(date +%s)
step() { printf '\n== %s (%ss)\n' "$1" "$(( $(date +%s) - T0 ))"; }
sql() { docker exec -i "$1" psql -U pilotix -d pilotix -v ON_ERROR_STOP=1 -qtAc "$2"; }
seal() { BACKUP_PASSPHRASE="$PASS" openssl enc -aes-256-cbc -pbkdf2 -iter 200000 -salt -in "$1" -out "$2" -pass env:BACKUP_PASSPHRASE; }
# WAL files are 16 MB each even when a quiet 5 minutes fills a few kB of them: compressed before sealing (gzip -1)
sealz() { gzip -1 -c "$1" | BACKUP_PASSPHRASE="$PASS" openssl enc -aes-256-cbc -pbkdf2 -iter 200000 -salt -out "$2" -pass env:BACKUP_PASSPHRASE; }
unsealz() { BACKUP_PASSPHRASE="$PASS" openssl enc -d -aes-256-cbc -pbkdf2 -iter 200000 -in "$1" -pass env:BACKUP_PASSPHRASE | gunzip -c > "$2"; }
unseal() { BACKUP_PASSPHRASE="$PASS" openssl enc -d -aes-256-cbc -pbkdf2 -iter 200000 -in "$1" -out "$2" -pass env:BACKUP_PASSPHRASE; }
ready() { for _ in $(seq 1 90); do docker exec "$1" pg_isready -h 127.0.0.1 -U pilotix >/dev/null 2>&1 && return 0; sleep 1; done; echo "$1 did not start"; docker logs "$1" | tail -20; return 1; }
# copy the finished WAL files out of the archive, seal each once (a file already sent is never sent again)
ship() {
  rm -rf "$DIR/clear/wal"
  docker cp "$SRC:/wal/." "$DIR/clear/wal" >/dev/null
  local n=0 f
  for f in "$DIR"/clear/wal/*; do
    [ -f "$f" ] || continue
    [ -f "$OFFSITE/wal/$(basename "$f").gz.enc" ] && continue
    sealz "$f" "$OFFSITE/wal/$(basename "$f").gz.enc"; n=$((n + 1))
  done
  echo "$n WAL file(s) sealed and sent"
}

step "a database that keeps its change log (archive_timeout ${ARCHIVE_TIMEOUT}s)"
docker run -d --name "$SRC" -e POSTGRES_USER=pilotix -e POSTGRES_PASSWORD=pitr_rehearsal_only -e POSTGRES_DB=pilotix \
  -v "$V_SRC:/var/lib/postgresql/data" -v "$V_WAL:/wal" "$IMAGE" \
  -c wal_level=replica -c archive_mode=on -c "archive_timeout=$ARCHIVE_TIMEOUT" \
  -c 'archive_command=test ! -f /wal/%f && cp %p /wal/%f' >/dev/null
docker exec -u root "$SRC" chown postgres:postgres /wal
ready "$SRC"
sql "$SRC" "CREATE TABLE orders (id serial PRIMARY KEY, ref text NOT NULL, total int NOT NULL, created_at timestamptz NOT NULL DEFAULT now())"
sql "$SRC" "INSERT INTO orders (ref, total) SELECT 'night-' || g, 1000 + g FROM generate_series(1, 500) g"

step "the nightly full copy (pg_basebackup), sealed and sent"
docker exec "$SRC" pg_basebackup -U pilotix -D /tmp/base -Ft -z -X fetch -c fast
docker cp "$SRC:/tmp/base/." "$DIR/clear/base" >/dev/null
for f in "$DIR"/clear/base/*; do seal "$f" "$OFFSITE/base/$(basename "$f").enc"; done
BASE_SIZE=$(du -sh "$OFFSITE/base" | cut -f1)

step "the day's orders, then the mistake at a known minute"
sql "$SRC" "INSERT INTO orders (ref, total) SELECT 'day-' || g, 2000 + g FROM generate_series(1, 300) g"
sleep 2
TARGET=$(sql "$SRC" "SELECT now()")
EXPECT=$(sql "$SRC" "SELECT count(*) || ' ' || sum(total) FROM orders")
sleep 2
sql "$SRC" "DELETE FROM orders"
sql "$SRC" "INSERT INTO orders (ref, total) SELECT 'after-' || g, 9 FROM generate_series(1, 7) g"
SEG=$(sql "$SRC" "SELECT pg_walfile_name(pg_switch_wal())")
for _ in $(seq 1 60); do
  [ "$(sql "$SRC" "SELECT coalesce(last_archived_wal, '') >= '$SEG' FROM pg_stat_archiver")" = t ] && break; sleep 1
done
FAILED=$(sql "$SRC" "SELECT failed_count FROM pg_stat_archiver")
[ "$FAILED" = 0 ] || { echo "the archive refused $FAILED WAL file(s)"; docker logs "$SRC" | tail -20; exit 1; }
ship
WAL_FILES=$(ls "$OFFSITE/wal" | wc -l | tr -d ' ')
WAL_SIZE=$(du -sh "$OFFSITE/wal" | cut -f1)

step "the server is lost: database, change log and clear copies deleted"
docker rm -f "$SRC" >/dev/null
docker volume rm -f "$V_SRC" "$V_WAL" >/dev/null
rm -rf "$DIR/clear"
R0=$(date +%s)

step "decrypt the full copy and the WAL from the off-site folder"
for f in "$OFFSITE"/base/*.enc; do unseal "$f" "$DIR/restore/base/$(basename "${f%.enc}")"; done
for f in "$OFFSITE"/wal/*.gz.enc; do unsealz "$f" "$DIR/restore/wal/$(basename "${f%.gz.enc}")"; done
T_DECRYPT=$(( $(date +%s) - R0 ))

step "a new database from the full copy, its change log replayed up to $TARGET"
cat > "$DIR/restore/start.sh" <<'EOS'
set -e
D=/var/lib/postgresql/data
tar -xzf /restore/base/base.tar.gz -C "$D"
cat >> "$D/postgresql.auto.conf" <<EOF
restore_command = 'cp /restore/wal/%f %p'
recovery_target_time = '$TARGET'
recovery_target_action = 'promote'
EOF
touch "$D/recovery.signal"
chown -R postgres:postgres "$D" /restore
chmod 700 "$D"
exec docker-entrypoint.sh postgres
EOS
docker create --name "$DST" -e TARGET="$TARGET" -v "$V_DST:/var/lib/postgresql/data" --entrypoint sh "$IMAGE" /restore/start.sh >/dev/null
docker cp "$DIR/restore/." "$DST:/restore" >/dev/null
docker start "$DST" >/dev/null
ready "$DST"
for _ in $(seq 1 120); do [ "$(sql "$DST" "SELECT pg_is_in_recovery()" 2>/dev/null)" = f ] && break; sleep 1; done
T_UP=$(( $(date +%s) - R0 ))

step "check: every order before the mistake is back, nothing after it"
GOT=$(sql "$DST" "SELECT count(*) || ' ' || sum(total) FROM orders")
AFTER=$(sql "$DST" "SELECT count(*) FROM orders WHERE ref LIKE 'after-%'")
NIGHT=$(sql "$DST" "SELECT count(*) FROM orders WHERE ref LIKE 'night-%'")
DAY=$(sql "$DST" "SELECT count(*) FROM orders WHERE ref LIKE 'day-%'")
WRITABLE=$(sql "$DST" "INSERT INTO orders (ref, total) VALUES ('new', 1) RETURNING 'yes'")
STOPPED=$(docker logs "$DST" 2>&1 | grep -oE 'recovery stopping before [^,]*' | head -1 || true)
T_TOTAL=$(( $(date +%s) - R0 ))
OK=0
[ "$GOT" = "$EXPECT" ] && [ "$AFTER" = 0 ] && [ "$WRITABLE" = yes ] && OK=1

{
  echo "# Restore to a chosen minute — rehearsal $(date '+%Y-%m-%d %H:%M') (synthetic data)"
  echo
  echo "Full copy (sealed): $BASE_SIZE · WAL files sent (sealed): $WAL_FILES ($WAL_SIZE) · archive_timeout: ${ARCHIVE_TIMEOUT} s"
  echo "Chosen minute: \`$TARGET\` (just before every order was deleted). PostgreSQL: \`${STOPPED:-?}\`."
  echo
  echo "| Check | Expected | Got |"; echo "|---|---|---|"
  echo "| orders (count, sum of totals) at the chosen minute | $EXPECT | $GOT |"
  echo "| night orders (in the full copy) / day orders (only in the WAL) | 500 / 300 | $NIGHT / $DAY |"
  echo "| orders written after the chosen minute | 0 | $AFTER |"
  echo "| the restored database takes new orders | yes | $WRITABLE |"
  echo
  echo "| Restore step (from « server lost ») | Done at |"; echo "|---|---|"
  echo "| Full copy + WAL decrypted | ${T_DECRYPT} s |"
  echo "| Database up, WAL replayed to the minute, open for writing | ${T_UP} s |"
  echo "| Checked | ${T_TOTAL} s |"
  echo
  echo "RPO with this setup: at most archive_timeout + the sending delay (planned for the server: 300 s + 60 s < 15 min; measured in S-07a3)."
  echo "Result: $([ $OK = 1 ] && echo '**OK**' || echo '**FAILED**')"
} > "$DIR/../pitr-report.md"
cat "$DIR/../pitr-report.md"
rm -rf "$DIR" # the files were synthetic; nothing to keep but the report
[ $OK = 1 ] || { echo; echo "REHEARSAL FAILED"; exit 1; }
echo; echo "REHEARSAL OK"
