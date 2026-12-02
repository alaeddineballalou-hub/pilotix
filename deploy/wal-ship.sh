#!/usr/bin/env bash
# The database's change log (WAL) sent off the server (ledger S-07a2, D16 answer A; rehearsed by scripts/pitr-rehearsal.sh
# and scripts/wal-ship-test.sh, explained in docs/recovery.md « Restore to a chosen minute »). With it the database can
# be brought back to any minute of the last 7 days, losing at most ~6 minutes (RPO 15 min), not up to a day.
#
#   bash deploy/wal-ship.sh          every minute (cron, set by install.sh): the finished WAL files PostgreSQL put in
#                                    /opt/pilotix-wal (archive_command, deploy/docker-compose.yml) are gzipped, sealed
#                                    with BACKUP_PASSPHRASE and sent to b2:<bucket>/wal/, then deleted here
#   bash deploy/wal-ship.sh base     every night (deploy/backup.sh): a physical full copy (pg_basebackup), sealed and
#                                    sent to b2:<bucket>/base/; then the copies older than 8 days are removed there
#
# Off (does nothing, says so) until deploy/.env has the 4 BACKUP_… lines of deploy/backup.sh: PostgreSQL keeps its
# change log only then (install.sh › PG_ARCHIVE_MODE). Same encryption as deploy/backup.sh: to read a file back,
#   openssl enc -d -aes-256-cbc -pbkdf2 -iter 200000 -in <f>.gz.enc | gunzip > <f>
# Rollback: WAL_OFF=1 in deploy/.env, run install.sh: archiving off (PostgreSQL restarts once), the nightly pg_dump
# unchanged.
set -euo pipefail
cd "$(dirname "$0")/.."
MODE=${1:-ship}
ENV_FILE=${PILOTIX_ENV_FILE:-deploy/.env}
C=${PILOTIX_COMPOSE:-docker compose -f deploy/docker-compose.yml --env-file $ENV_FILE}
WAL=${PILOTIX_WAL_DIR:-/opt/pilotix-wal}
BACKUPS=${PILOTIX_BACKUP_DIR:-/opt/pilotix-backups}
# rehearsal only (scripts/wal-ship-test.sh): a folder that stands for the bucket, so no test ever reaches Backblaze
TEST_REMOTE=${PILOTIX_TEST_REMOTE:-}

setting() { grep -E "^$1=" "$ENV_FILE" 2>/dev/null | tail -1 | cut -d= -f2- | sed -E 's/^"(.*)"$/\1/' || true; }
BUCKET=$(setting BACKUP_B2_BUCKET)
KEY_ID=$(setting BACKUP_B2_KEY_ID)
KEY=$(setting BACKUP_B2_KEY)
PASS=$(setting BACKUP_PASSPHRASE)
if [ -z "$BUCKET" ] || [ -z "$KEY_ID" ] || [ -z "$KEY" ] || [ -z "$PASS" ]; then
  [ "$MODE" = base ] && echo "WAL: off (the 4 BACKUP_… lines in deploy/.env)"
  exit 0
fi
if [ "${#PASS}" -lt 16 ]; then
  echo "WAL: NOT SENT — BACKUP_PASSPHRASE must have 16 characters or more" >&2
  exit 1
fi
# PostgreSQL keeps its change log only when install.sh turned it on (it writes PG_ARCHIVE_MODE=on into deploy/.env)
if [ "$(setting PG_ARCHIVE_MODE)" != on ]; then
  [ "$MODE" = base ] && echo "WAL: off (PG_ARCHIVE_MODE is not on in deploy/.env: run install.sh, or WAL_OFF=1 is set)"
  exit 0
fi

# one run at a time (a slow send must not be overtaken by the next minute's)
mkdir -p "$WAL"
if command -v flock >/dev/null 2>&1; then # always on the server (Ubuntu); not in Git Bash, where the rehearsal runs once
  exec 8>"$WAL/.lock"
  flock -n 8 || exit 0
fi

OUT="$WAL/.out" # sealed files waiting to leave (kept when the send fails: sent again next minute)
mkdir -p "$OUT"
seal() { gzip -1 -c "$1" | BACKUP_PASSPHRASE="$PASS" openssl enc -aes-256-cbc -pbkdf2 -iter 200000 -salt -out "$2" -pass env:BACKUP_PASSPHRASE; }
# every file of $OUT/<sub> to the bucket's <sub>/ folder; the ones sent are removed from $OUT/<sub>
send() {
  local sub=$1
  if [ -n "$TEST_REMOTE" ]; then
    mkdir -p "$TEST_REMOTE/$sub"
    local f
    for f in "$OUT/$sub"/*; do [ -f "$f" ] && cp "$f" "$TEST_REMOTE/$sub/" && rm -f "$f"; done
    return 0
  fi
  docker run --rm -v "$OUT/$sub:/data" \
    -e RCLONE_CONFIG_B2_TYPE=b2 -e RCLONE_CONFIG_B2_ACCOUNT="$KEY_ID" -e RCLONE_CONFIG_B2_KEY="$KEY" \
    rclone/rclone:1 move /data "b2:$BUCKET/$sub" --no-traverse --quiet
}
# copies older than 8 days removed from the bucket (only after a new full copy is there, so a restore always has a
# full copy and every WAL file after it)
prune() {
  if [ -n "$TEST_REMOTE" ]; then
    find "$TEST_REMOTE/base" "$TEST_REMOTE/wal" -type f -mtime +8 -delete 2>/dev/null || true
    return 0
  fi
  local sub
  for sub in base wal; do
    docker run --rm -e RCLONE_CONFIG_B2_TYPE=b2 -e RCLONE_CONFIG_B2_ACCOUNT="$KEY_ID" -e RCLONE_CONFIG_B2_KEY="$KEY" \
      rclone/rclone:1 delete "b2:$BUCKET/$sub" --min-age 8d --quiet
  done
}

if [ "$MODE" = ship ]; then
  # PostgreSQL writes each file as .<name>.tmp, then renames it (archive_command): a name without the dot is complete
  mkdir -p "$OUT/wal"
  rm -f "$OUT/wal"/.*.part 2>/dev/null || true # a seal cut short by a stop: made again below
  sealed=()
  for f in "$WAL"/*; do
    [ -f "$f" ] || continue
    name=$(basename "$f")
    if [ ! -f "$OUT/wal/$name.gz.enc" ]; then
      seal "$f" "$OUT/wal/.$name.part"
      mv "$OUT/wal/.$name.part" "$OUT/wal/$name.gz.enc"
    fi
    sealed+=("$f")
  done
  [ "${#sealed[@]}" = 0 ] && [ -z "$(ls "$OUT/wal")" ] && exit 0
  send wal
  # sent: the clear copies sealed in this run are not kept here (a file that arrived meanwhile waits for the next
  # minute; the database still has its own copy until its next checkpoint)
  for f in "${sealed[@]}"; do rm -f "$f"; done
  echo "WAL: ${#sealed[@]} file(s) sent ($(date -u +%FT%TZ))"
  exit 0
fi

if [ "$MODE" = base ]; then
  mkdir -p "$OUT/base" "$BACKUPS"
  F="$BACKUPS/pilotix-base-$(date +%F).tar.gz"
  # the whole data folder as it is now, with the WAL needed to open it (-X fetch): a restore replays the WAL sent
  # after it up to the chosen minute (docs/recovery.md)
  if ! $C exec -T postgres pg_basebackup -U pilotix -D - -Ft -X fetch -c fast | gzip -1 > "$F" || ! [ -s "$F" ]; then
    echo "WAL: full copy FAILED" >&2
    rm -f "$F"
    exit 1
  fi
  rm -f "$OUT/base"/.*.part 2>/dev/null || true
  P="$OUT/base/.$(basename "$F").part"
  BACKUP_PASSPHRASE="$PASS" openssl enc -aes-256-cbc -pbkdf2 -iter 200000 -salt -in "$F" -out "$P" -pass env:BACKUP_PASSPHRASE
  mv "$P" "$OUT/base/$(basename "$F").enc"
  send base
  prune
  # only the newest full copy is kept on this server (the bucket keeps 8 days)
  find "$BACKUPS" -name 'pilotix-base-*.tar.gz' ! -name "$(basename "$F")" -delete
  echo "WAL: full copy sent ($(basename "$F"), $(du -h "$F" | cut -f1)); copies older than 8 days removed from the bucket"
  exit 0
fi

echo "unknown mode « $MODE » (ship or base)" >&2
exit 1
