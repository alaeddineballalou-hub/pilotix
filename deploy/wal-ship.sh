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

# the same reading as install.sh › wal_setting (quotes taken off): both always agree on « set » or « not set »
setting() { grep -E "^$1=" "$ENV_FILE" 2>/dev/null | tail -1 | cut -d= -f2- | sed -E 's/^"(.*)"$/\1/' || true; }
BUCKET=$(setting BACKUP_B2_BUCKET)
KEY_ID=$(setting BACKUP_B2_KEY_ID)
KEY=$(setting BACKUP_B2_KEY)
PASS=$(setting BACKUP_PASSPHRASE)
MISSING=0
if [ -z "$BUCKET" ] || [ -z "$KEY_ID" ] || [ -z "$KEY" ] || [ -z "$PASS" ]; then MISSING=1; fi
# PostgreSQL keeps its change log only when install.sh turned it on (it writes PG_ARCHIVE_MODE=on into deploy/.env)
# the Doctor's copy of the status (S-07a3): the server reads /opt/pilotix-backups (mounted read only as /backups), never
# /opt/pilotix-wal (PostgreSQL's own folder, mode 700). Whole, then renamed; a failed copy never stops the sending
doctor_copy() { { cp "$1" "$BACKUPS/.$2.tmp" && mv -f "$BACKUPS/.$2.tmp" "$BACKUPS/$2"; } 2>/dev/null || true; }
if [ "$(setting PG_ARCHIVE_MODE)" != on ]; then
  # off: only « archive off » is said to the Doctor, so it can compare deploy/.env with PostgreSQL's own archive_mode
  # (an install during a database step keeps the old one, S-07a2 review)
  if [ "$MODE" = ship ] && [ -d "$BACKUPS" ]; then
    { printf '{"at":"%s","ok":true,"waiting":0,"lastSent":"","error":"","archive":"off"}\n' "$(date -u +%FT%TZ)" \
      > "$BACKUPS/.wal-status.json.tmp" && mv -f "$BACKUPS/.wal-status.json.tmp" "$BACKUPS/wal-status.json"; } 2>/dev/null || true
  fi
  [ "$MODE" = base ] && echo "WAL: off (PG_ARCHIVE_MODE is not on in deploy/.env: the 4 BACKUP_… lines, then install.sh)"
  exit 0
fi

mkdir -p "$WAL"
# what the Doctor reads (S-07a3): the last good send, the files waiting, the last error — never a secret
# the nightly full copy has its own file, so a quiet minute never hides a failed full copy (the Doctor reads both)
STATUS_FILE=.status.json
[ "$MODE" = base ] && STATUS_FILE=.status-base.json
# oldestWaiting: when PostgreSQL archived the oldest file not sent yet (its file time). The Doctor counts the writes
# outside the bucket from there: a quiet server makes no WAL, so the age of the last send alone is not a loss
oldest_waiting() {
  local s
  s=$(find "$WAL" -maxdepth 1 -type f ! -name '.*' -printf '%T@\n' 2>/dev/null | sort -n | awk 'NR == 1 { printf "%d", $1 }') || true
  [ -z "$s" ] || date -u -d "@$s" +%FT%TZ 2>/dev/null || true
}
status() {
  printf '{"at":"%s","ok":%s,"waiting":%s,"oldestWaiting":"%s","lastSent":"%s","error":"%s","archive":"on"}\n' \
    "$(date -u +%FT%TZ)" "$1" "$(find "$WAL" -maxdepth 1 -type f ! -name '.*' | wc -l | tr -d ' ')" "$(oldest_waiting)" \
    "$(cat "$WAL/.last-sent" 2>/dev/null || true)" "$2" > "$WAL/.$STATUS_FILE.tmp" &&
    mv -f "$WAL/.$STATUS_FILE.tmp" "$WAL/$STATUS_FILE" # whole, then renamed
  if [ "$MODE" = base ]; then doctor_copy "$WAL/$STATUS_FILE" wal-base-status.json; else doctor_copy "$WAL/$STATUS_FILE" wal-status.json; fi
}
# disk guard: never let WAL that could NOT be sent fill the disk the database lives on. Run only when a send failed or
# cannot work (never before a send: what a send would clear is never dropped). Under 10 % free, the oldest waiting
# clear WAL files are dropped (a restore to a minute then has a gap; the nightly pg_dump is untouched), and it is said.
FREE_MIN=${PILOTIX_WAL_FREE_MIN:-10}
free_pct() { df -P "$WAL" | awk 'NR==2 { gsub("%", "", $5); print 100 - $5 }'; }
DROPPED=0
guard() {
  [ "$MODE" = ship ] || return 0
  [ "$(free_pct)" -lt "$FREE_MIN" ] || return 0
  # the list read once, oldest first; only ordinary WAL files (24 characters): a .history or .backup file matters more
  # to a restore, and is tiny. A pipe cut short here (head) stopped the script under pipefail when thousands of files
  # waited (review of 3 Dec 2026: exit 141, no status written): a process substitution's exit never stops it
  local f
  while IFS= read -r f; do
    [ "$(free_pct)" -lt "$FREE_MIN" ] || break
    rm -f "$f" "$WAL/.out/wal/$(basename "$f").gz.enc"
    DROPPED=$((DROPPED + 1))
  done < <(find "$WAL" -maxdepth 1 -type f -name '????????????????????????' | sort)
  [ "$DROPPED" = 0 ] || echo "WAL: DISK ALMOST FULL — $DROPPED unsent WAL file(s) dropped (a restore to a minute has a gap)" >&2
}
# after a send cut short (rclone move: a file leaves $OUT/wal only once the bucket has it), the clear copies of the files
# already sent are removed, so a long backlog shrinks run after run instead of being sent again from the start
sealed=()
forget_sent() {
  [ "$MODE" = ship ] || return 0
  local f
  for f in "${sealed[@]+"${sealed[@]}"}"; do
    [ -f "$WAL/.out/wal/$(basename "$f").gz.enc" ] || rm -f "$f"
  done
}
fail() {
  echo "WAL: NOT SENT — $1" >&2
  forget_sent
  guard
  status false "$1$([ "$DROPPED" = 0 ] || echo "; disk almost full: $DROPPED WAL file(s) dropped")"
  exit 1
}

# one run at a time (a slow send must not be overtaken by the next minute's; the guard never deletes a file another
# run is sending). The nightly full copy has its own lock: it touches other files ($OUT/base, $BACKUPS), so its up to
# 2 hours never stop the minute's sending. Every rclone call has a time limit (rcl), so no run holds a lock for long;
# a minute that finds the lock held for over 20 minutes says so (status file, error) instead of leaving in silence
if command -v flock >/dev/null 2>&1; then # always on the server (Ubuntu); not in Git Bash, where the rehearsal runs once
  if [ "$MODE" = base ]; then
    exec 8>"$WAL/.lock-base"
    flock -n 8 || fail "full copy NOT MADE: another full copy is still running"
  else
    exec 8>"$WAL/.lock"
    if ! flock -n 8; then
      started=$(cat "$WAL/.running" 2>/dev/null || true)
      case "$started" in '' | *[!0-9]*) exit 0 ;; esac
      if [ $(($(date +%s) - started)) -gt "${PILOTIX_WAL_STUCK:-1200}" ]; then
        msg="a send has held the lock since $(date -u -d "@$started" +%FT%TZ) (over 20 minutes): stuck"
        echo "WAL: NOT SENT — $msg" >&2
        status false "$msg"
        exit 1
      fi
      exit 0
    fi
    date +%s > "$WAL/.running"
    trap 'rm -f "$WAL/.running"' EXIT
  fi
fi

# archiving is on but the sending cannot work: said every minute, and the disk guard still runs (the WAL piles up here)
[ "$MISSING" = 1 ] && fail "archiving is on (PG_ARCHIVE_MODE=on) but a BACKUP_… line of deploy/.env is empty: fill it, or WAL_OFF=1 and install.sh"
[ "${#PASS}" -lt 16 ] && fail "BACKUP_PASSPHRASE must have 16 characters or more"

OUT="$WAL/.out" # sealed files waiting to leave (kept when the send fails: sent again next minute)
mkdir -p "$OUT"
seal() { gzip -1 -c "$1" | BACKUP_PASSPHRASE="$PASS" openssl enc -aes-256-cbc -pbkdf2 -iter 200000 -salt -out "$2" -pass env:BACKUP_PASSPHRASE; }
# rclone in a container for at most $1 seconds ($2: a folder to mount as /data, or empty); past the limit the
# container itself is removed (stopping the docker client alone would leave it running)
rcl() {
  local secs=$1 vol=$2 name="pilotix-wal-rclone-$$-$RANDOM" rc=0
  shift 2
  timeout "$secs" docker run --rm --name "$name" ${vol:+-v "$vol:/data"} \
    -e RCLONE_CONFIG_B2_TYPE=b2 -e RCLONE_CONFIG_B2_ACCOUNT="$KEY_ID" -e RCLONE_CONFIG_B2_KEY="$KEY" \
    rclone/rclone:1 "$@" || rc=$?
  if [ "$rc" = 124 ]; then docker rm -f "$name" >/dev/null 2>&1 || true; fi
  return "$rc"
}
# every file of $OUT/<sub> to the bucket's <sub>/ folder; the ones sent are removed from $OUT/<sub>
# (at most 10 minutes for the minute's WAL, 2 hours for the nightly full copy)
send() {
  local sub=$1
  if [ -n "$TEST_REMOTE" ]; then
    # called as « send … || fail »: set -e is off in here, so every step says its own failure
    mkdir -p "$TEST_REMOTE/$sub" 2>/dev/null || return 1
    local f n=0
    for f in "$OUT/$sub"/*; do
      [ -f "$f" ] || continue
      # PILOTIX_TEST_SEND_MAX: the bucket stops answering after that many files (a send cut short, rehearsal only)
      [ -z "${PILOTIX_TEST_SEND_MAX:-}" ] || [ "$n" -lt "$PILOTIX_TEST_SEND_MAX" ] || return 1
      n=$((n + 1))
      cp "$f" "$TEST_REMOTE/$sub/" || return 1
      rm -f "$f"
    done
    return 0
  fi
  local secs=600
  [ "$sub" = base ] && secs=7200
  rcl "$secs" "$OUT/$sub" move /data "b2:$BUCKET/$sub" --no-traverse --quiet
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
    rcl 600 "" delete "b2:$BUCKET/$sub" --min-age 8d --b2-hard-delete --quiet ||
      echo "WAL: old copies NOT removed from the bucket (the key needs the deleteFiles right): it grows, nothing is lost" >&2
  done
}

if [ "$MODE" = ship ]; then
  # PostgreSQL writes each file as .<name>.tmp, then renames it (archive_command): a name without the dot is complete
  mkdir -p "$OUT/wal"
  rm -f "$OUT/wal"/.*.part 2>/dev/null || true # a seal cut short by a stop: made again below
  # at most $BATCH new files sealed a run, oldest first (the names sort by time): after a long outage each run sends a
  # part within its 10 minutes, and the next minute goes on (files sealed before are always sent: never twice)
  BATCH=${PILOTIX_WAL_BATCH:-300}
  new=0
  for f in "$WAL"/*; do
    [ -f "$f" ] || continue
    name=$(basename "$f")
    if [ ! -f "$OUT/wal/$name.gz.enc" ]; then
      [ "$new" -lt "$BATCH" ] || break
      new=$((new + 1))
      seal "$f" "$OUT/wal/.$name.part" || fail "sealing $name failed (gzip or openssl; disk full?)"
      mv "$OUT/wal/.$name.part" "$OUT/wal/$name.gz.enc" || fail "sealing $name failed (could not rename)"
    fi
    sealed+=("$f")
  done
  if [ "${#sealed[@]}" = 0 ] && [ -z "$(ls "$OUT/wal")" ]; then
    [ "$DROPPED" -gt 0 ] || status true ""
    exit 0
  fi
  send wal || fail "the bucket did not take the WAL files (they wait here; sent again next minute)"
  # sent: the clear copies sealed in this run are not kept here (a file that arrived meanwhile waits for the next
  # minute; the database still has its own copy until its next checkpoint)
  for f in "${sealed[@]}"; do rm -f "$f"; done
  date -u +%FT%TZ > "$WAL/.last-sent"
  [ "$DROPPED" -gt 0 ] || status true ""
  echo "WAL: ${#sealed[@]} file(s) sent ($(cat "$WAL/.last-sent"))"
  exit 0
fi

if [ "$MODE" = base ]; then
  mkdir -p "$OUT/base" "$BACKUPS"
  F="$BACKUPS/pilotix-base-$(date +%F).tar.gz"
  # the whole data folder as it is now, with the WAL needed to open it (-X fetch): a restore replays the WAL sent
  # after it up to the chosen minute (docs/recovery.md)
  # at most 2 hours (it waits for the last WAL file to be archived: a stuck archive must not hold the lock forever)
  # (-X fetch: on a very busy database a WAL file can be recycled before it is copied; the run then fails loudly and
  # the next night tries again — the WAL sent every minute is unaffected)
  # (timeout inside the container: stopping the docker client alone would leave pg_basebackup running there)
  if ! $C exec -T postgres timeout 7200 pg_basebackup -U pilotix -D - -Ft -X fetch -c fast | gzip -1 > "$F" || ! [ -s "$F" ]; then
    rm -f "$F"
    fail "full copy FAILED (pg_basebackup stopped or took over 2 hours)"
  fi
  rm -f "$OUT/base"/.*.part 2>/dev/null || true
  P="$OUT/base/.$(basename "$F").part"
  BACKUP_PASSPHRASE="$PASS" openssl enc -aes-256-cbc -pbkdf2 -iter 200000 -salt -in "$F" -out "$P" -pass env:BACKUP_PASSPHRASE ||
    { rm -f "$P"; fail "full copy NOT SEALED (openssl; disk full?)"; }
  mv "$P" "$OUT/base/$(basename "$F").enc" || fail "full copy NOT SEALED (could not rename)"
  # only the newest full copy is kept on this server, sent or not (the bucket keeps 8 days): a bucket out of reach for
  # many nights never piles full copies up on the database's disk; an older unsent one is replaced by tonight's
  find "$OUT/base" -maxdepth 1 -type f -name 'pilotix-base-*.tar.gz.enc' ! -name "$(basename "$F").enc" -delete
  find "$BACKUPS" -maxdepth 1 -name 'pilotix-base-*.tar.gz' ! -name "$(basename "$F")" -delete
  send base || fail "the bucket did not take the full copy (it waits here; tonight's replaces it next night)"
  prune
  status true ""
  echo "WAL: full copy sent ($(basename "$F"), $(du -h "$F" | cut -f1)); copies older than 8 days removed from the bucket"
  exit 0
fi

echo "unknown mode « $MODE » (ship or base)" >&2
exit 1
