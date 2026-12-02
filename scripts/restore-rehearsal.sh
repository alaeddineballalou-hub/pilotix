#!/usr/bin/env bash
# Restore rehearsal (ledger P0-06, docs/recovery.md): put a nightly backup into an isolated database on this computer,
# check it, start Pilotix on it with everything outside switched off, and time each step (RTO 2 h, RPO 15 min).
#
#   bash scripts/restore-rehearsal.sh <backup>      pilotix-YYYY-MM-DD.sql.gz (server copy) or .sql.gz.enc (Backblaze)
#   BACKUP_PASSPHRASE=… for a .enc file (asked if not set). STAGING_EXTERNAL=1: PostgreSQL already on 55432 (no Docker).
#
# Isolated by design: the staging PostgreSQL of scripts/staging-local.sh (port 55432), a separate database
# « pilotix_restore » dropped first; the server on port 3101 of this computer, with NO Redis (no background job:
# no courier sync, no message, no ad), no e-mail, no Firebase, and a made-up DATA_KEY (the saved courier keys and tokens
# stay unreadable, so nothing can call a company or Meta). Real data never leaves this computer: the report holds only
# counts and times, in .staging/restore-report.md (ignored by git). Delete the database after: --drop.
set -euo pipefail
cd "$(dirname "$0")/.."
PG=pilotix-staging-pg
PG_PORT=55432
PORT=3101
DIR=.staging
DB=pilotix_restore
mkdir -p "$DIR"

if [ "${1:-}" = "--drop" ]; then
  if [ "${STAGING_EXTERNAL:-0}" = 1 ]; then PGPASSWORD=pilotix_staging psql -h 127.0.0.1 -p $PG_PORT -U pilotix -d postgres -qc "DROP DATABASE IF EXISTS $DB WITH (FORCE)"
  else docker exec "$PG" psql -U pilotix -d postgres -qc "DROP DATABASE IF EXISTS $DB WITH (FORCE)"; fi
  echo "restored copy deleted"; exit 0
fi
FILE="${1:?usage: bash scripts/restore-rehearsal.sh <backup .sql.gz or .sql.gz.enc> | --drop}"
[ -f "$FILE" ] || { echo "no file $FILE"; exit 1; }

psql_() { if [ "${STAGING_EXTERNAL:-0}" = 1 ]; then PGPASSWORD=pilotix_staging psql -h 127.0.0.1 -p $PG_PORT -U pilotix -v ON_ERROR_STOP=1 "$@"; else docker exec -i "$PG" psql -U pilotix -v ON_ERROR_STOP=1 "$@"; fi; }
q() { psql_ -d $DB -tAc "$1"; }
T0=$(date +%s)
lap() { echo "$(( $(date +%s) - T0 ))"; }
step() { printf '\n== %s (%ss)\n' "$1" "$(lap)"; }

step "the staging database is up"
if [ "${STAGING_EXTERNAL:-0}" != 1 ]; then
  docker start "$PG" >/dev/null 2>&1 || { echo "run « bash scripts/staging-local.sh » once first (it makes $PG)"; exit 1; }
  for i in $(seq 1 60); do docker exec "$PG" pg_isready -U pilotix >/dev/null 2>&1 && break; sleep 1; done
fi
psql_ -d postgres -qc "SELECT 1" >/dev/null

step "read the backup"
SQL="$DIR/restore.sql.gz"
case "$FILE" in
  *.enc)
    if [ -z "${BACKUP_PASSPHRASE:-}" ]; then read -rsp "Phrase secrète des sauvegardes : " BACKUP_PASSPHRASE; echo; fi
    BACKUP_PASSPHRASE="$BACKUP_PASSPHRASE" openssl enc -d -aes-256-cbc -pbkdf2 -iter 200000 -in "$FILE" -out "$SQL" -pass env:BACKUP_PASSPHRASE
    ;;
  *) cp "$FILE" "$SQL" ;;
esac
gzip -t "$SQL"
T_READ=$(lap)

step "restore into an empty database « $DB »"
psql_ -d postgres -qc "DROP DATABASE IF EXISTS $DB WITH (FORCE)" -c "CREATE DATABASE $DB OWNER pilotix" >/dev/null
gunzip -c "$SQL" | psql_ -q -d $DB >"$DIR/restore.log" 2>&1 || { tail -20 "$DIR/restore.log"; exit 1; }
rm -f "$SQL"
T_RESTORE=$(lap)

step "counts and relationships"
count() { q "SELECT count(*) FROM $1" 2>/dev/null || echo "—"; }
ORPHANS=$(q "SELECT (SELECT count(*) FROM order_items i WHERE NOT EXISTS (SELECT 1 FROM orders o WHERE o.id = i.order_id))
  + (SELECT count(*) FROM order_events e WHERE NOT EXISTS (SELECT 1 FROM orders o WHERE o.id = e.order_id))
  + (SELECT count(*) FROM stock s WHERE NOT EXISTS (SELECT 1 FROM product_variants v WHERE v.id = s.variant_id))")
NEWEST=$(q "SELECT to_char(greatest((SELECT max(created_at) FROM orders), (SELECT max(at) FROM order_events)) AT TIME ZONE 'Africa/Algiers', 'YYYY-MM-DD HH24:MI')")
LAST_STEP=$(q "SELECT name FROM schema_migrations ORDER BY split_part(name, '_', 1)::int DESC LIMIT 1" 2>/dev/null || echo "?")
LAST_PSTEP=$(q "SELECT name FROM platform.migrations ORDER BY substring(name from 2 for 3)::int DESC LIMIT 1" 2>/dev/null || echo "?")
EXPECT_STEP=$(ls packages/core/src/migrations | grep -E '^[0-9]+_' | sort | tail -1 | sed 's/\.ts$//')

step "start Pilotix on the copy (no Redis, no e-mail, nothing outside)"
node -e "const c=require('crypto');console.log(c.randomBytes(32).toString('hex'));console.log(c.randomBytes(32).toString('base64'))" > "$DIR/restore.secrets"
NODE_ENV= PORT=$PORT DATABASE_URL="postgres://pilotix:pilotix_staging@127.0.0.1:$PG_PORT/$DB" REDIS_URL= SMTP_HOST= MAIL_FROM= PUBLIC_URL= \
  FIREBASE_SERVICE_ACCOUNT= JWT_SECRET="$(sed -n 1p "$DIR/restore.secrets")" DATA_KEY="$(sed -n 2p "$DIR/restore.secrets")" \
  node apps/server/dist/main.js >"$DIR/restore-server.log" 2>&1 &
SRV=$!
UP=0
for i in $(seq 1 90); do curl -fs "http://127.0.0.1:$PORT/api/health" >/dev/null 2>&1 && { UP=1; break; }; sleep 1; done
T_UP=$(lap)
LOGIN=$(curl -s -o /dev/null -w '%{http_code}' -X POST "http://127.0.0.1:$PORT/api/auth/login" -H 'Content-Type: application/json' -d '{"email":"nobody@restore.test","password":"wrong-password"}')
kill $SRV 2>/dev/null || true

step "report"
{
  echo "# Restore rehearsal — $(date '+%Y-%m-%d %H:%M')"
  echo
  echo "Backup: \`$(basename "$FILE")\` ($(du -h "$FILE" | cut -f1)) · newest order or event in it: **$NEWEST** (Algiers)"
  echo
  echo "| Step | Done at |"; echo "|---|---|"
  echo "| Backup read (decrypted if needed, checked) | ${T_READ} s |"
  echo "| Restored into an empty database | ${T_RESTORE} s |"
  echo "| Pilotix answers on the copy | ${T_UP} s ($([ $UP = 1 ] && echo up || echo 'DID NOT START'); login check answered $LOGIN) |"
  echo
  echo "| Rows | Count |"; echo "|---|---|"
  for t in platform.shops platform.staff orders order_items order_events customers products product_variants stock stock_movements cash_handovers; do echo "| \`$t\` | $(count $t) |"; done
  echo
  echo "Relationships: **$ORPHANS** orphan rows (order lines or events without their order, stock without its variant)."
  echo "Database steps in the copy: shop \`$LAST_STEP\` (code: \`$EXPECT_STEP\`), platform \`$LAST_PSTEP\`."
  echo
  echo "RTO: restore part ${T_UP} s of the 2 h budget (a new server's setup, DNS and the deploy come on top: docs/recovery.md)."
  echo "RPO: the copy ends at $NEWEST; data loss = time of the incident − that time (nightly copy: up to 24 h until S-07a)."
} > "$DIR/restore-report.md"
cat "$DIR/restore-report.md"
[ $UP = 1 ] && [ "$ORPHANS" = 0 ] || { echo; echo "REHEARSAL FAILED (see above, $DIR/restore-server.log)"; exit 1; }
echo; echo "REHEARSAL OK — delete the copy with: bash scripts/restore-rehearsal.sh --drop"
