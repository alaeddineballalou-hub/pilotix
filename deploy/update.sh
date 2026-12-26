#!/usr/bin/env bash
# Updates Pilotix on this server: a database backup, then the code from GitHub (the version asked for, else the latest main).
# Run by the GitHub "Deploy" button (through an SSH key that can run nothing else), or by hand:  sudo /opt/pilotix/deploy/update.sh
# Everything is inside { } so bash reads the whole file before running it (git pull may change this file).
{
set -euo pipefail
trap 'echo "ERROR: the update stopped at line $LINENO. Nothing else was changed; the site keeps the previous version." >&2' ERR
cd /opt/pilotix
# The version to put live. The Deploy button sends « update <version> »: the one its check approved (the owner's yes,
# with Pilotix CI green). Without it (by hand, or an older Deploy button) the latest main, as before. Until 20 Nov 2026
# it always took the latest main: a push that landed seconds after the check went live without the owner's yes.
WANT="${1:-}"
MODE=update
case "${SSH_ORIGINAL_COMMAND:-}" in
  "" | update) ;;
  "update "*) WANT="${SSH_ORIGINAL_COMMAND#update }" ;;
  # the server's secrets kept in GitHub, sent by the Deploy button right after the update (below)
  secrets) MODE=secrets ;;
  *) echo "ERROR: unknown request « ${SSH_ORIGINAL_COMMAND} » (only « update », « update <version> » or « secrets »). Nothing was changed." >&2; exit 1 ;;
esac
if [ -n "$WANT" ] && ! [[ "$WANT" =~ ^[0-9a-f]{40}$ ]]; then
  echo "ERROR: « $WANT » is not a version (40 characters, 0-9 a-f). Nothing was changed." >&2
  exit 1
fi
# one update at a time
exec 9>/var/lock/pilotix-update
flock -n 9 || { echo "An update is already running."; exit 1; }
C="docker compose -f deploy/docker-compose.yml --env-file deploy/.env"
DOMAIN=$(grep -E '^DOMAIN=' deploy/.env | cut -d= -f2-)

# « secrets » (25 Nov 2026): the Firebase key of the Pilotix Android app's notifications (GitHub secret
# FIREBASE_SERVICE_ACCOUNT, so nobody pastes it here). It comes on the SSH connection's input, never on a command line or
# in a log: one line « FIREBASE_SERVICE_ACCOUNT_B64=<base64> ». Written into deploy/.env (kept by install.sh); the server
# restarts only when it changed (a few seconds). Only that name is taken.
if [ "$MODE" = secrets ]; then
  changed=0
  while IFS= read -r line || [ -n "$line" ]; do
    [ -n "$line" ] || continue
    name="${line%%=*}"
    value="${line#*=}"
    if [ "$name" != FIREBASE_SERVICE_ACCOUNT_B64 ]; then
      echo "ERROR: unknown secret « ${name:0:40} » (only FIREBASE_SERVICE_ACCOUNT_B64). Nothing was changed." >&2
      exit 1
    fi
    if ! [[ "$value" =~ ^[A-Za-z0-9+/=]+$ ]] || [ "${#value}" -gt 20000 ]; then
      echo "ERROR: $name is not a base64 text. Nothing was changed." >&2
      exit 1
    fi
    if [ "$(grep -E "^$name=" deploy/.env | head -1 | cut -d= -f2-)" = "$value" ]; then
      echo "Secret: $name already there"
      continue
    fi
    tmp=$(mktemp deploy/.env.XXXXXX)
    chmod 600 "$tmp"
    grep -vE "^$name=" deploy/.env > "$tmp" || true
    printf '%s=%s\n' "$name" "$value" >> "$tmp"
    mv "$tmp" deploy/.env
    changed=1
    echo "Secret: $name updated"
  done
  if [ "$changed" = 1 ]; then
    echo "==> The server takes the new secret (it restarts, a few seconds)"
    $C up -d --no-build server worker
    $C up -d --no-build server2 # the second copy of the website, when there is one (S-01)
  fi
  exit 0
fi

echo "==> Backup before the update"
mkdir -p /opt/pilotix-backups
B="/opt/pilotix-backups/before-update-$(date +%F-%H%M).sql.gz"
$C exec -T postgres pg_dump -U pilotix pilotix | gzip > "$B"
echo "    $B ($(du -h "$B" | cut -f1))"

echo "==> Code"
PREV=$(git rev-parse HEAD)
git fetch -q origin
if [ -n "$WANT" ]; then
  # a version of main only (never another branch); an older one is allowed (going back to it)
  if ! git merge-base --is-ancestor "$WANT" origin/main 2>/dev/null; then
    echo "ERROR: version $WANT is not on main (or too old for this server's copy). Nothing else was changed; the site keeps the previous version." >&2
    exit 1
  fi
  git reset -q --hard "$WANT"
else
  git reset -q --hard origin/main
fi
git log -1 --format='    %h %s'
# going back to a version of before the worker's box (ledger S-11e2): its server runs the jobs itself, and Docker would keep
# the old box running beside it (the jobs twice, with two versions). Its images are built first, while everything runs as
# before; then the worker ends its jobs and is taken away (it holds no data), and that server starts at once
if ! grep -q '^  worker:' deploy/docker-compose.yml; then
  OLD=$(docker ps -aq --filter label=com.docker.compose.project=pilotix --filter label=com.docker.compose.service=worker)
  if [ -n "$OLD" ]; then
    echo "    this version has no worker box: built first, then the box is taken away"
    # stopped before the end: this folder goes back to the version that still runs (else set-email.sh would start the
    # older server beside the worker)
    trap '[ -z "${PREV:-}" ] || git reset -q --hard "$PREV"' EXIT
    export APP_VERSION="$(git rev-parse --short=12 HEAD 2>/dev/null || true)"
    $C build
    # a long database step under way: install.sh would keep the server as it is (the website only), so nothing is touched
    BUSY=$($C exec -T postgres psql -U pilotix -d pilotix -tAc "SELECT count(*) FROM pg_stat_activity WHERE datname = 'pilotix' AND state = 'active' AND pid <> pg_backend_pid() AND (query ILIKE '%px_tenantize%' OR query ILIKE '%px_move_shop%' OR query ILIKE '%ALTER TABLE%' OR query ILIKE '%CREATE INDEX%')" | tr -dc '0-9')
    if [ "${BUSY:-0}" -gt 0 ]; then
      echo "ERROR: a database step is running: go back to this version once it is done. The site and its jobs are as before." >&2
      exit 1
    fi
    # shellcheck disable=SC2086
    docker stop -t 30 $OLD >/dev/null
    if ! $C up -d server; then
      # shellcheck disable=SC2086
      docker start $OLD >/dev/null || true
      echo "ERROR: this version's server did not start. The worker is started again." >&2
      exit 1
    fi
    # shellcheck disable=SC2086
    docker rm -f $OLD >/dev/null
    trap - EXIT
  fi
fi

# S-01: going back to a version of before the second copy of the website: its box would stay, with the newer version. It
# holds no data: taken away (« server » alone answers meanwhile)
if ! grep -q '^  server2:' deploy/docker-compose.yml; then
  SECOND_BOX=$(docker ps -aq --filter label=com.docker.compose.project=pilotix --filter label=com.docker.compose.service=server2)
  if [ -n "$SECOND_BOX" ]; then
    echo "    this version has no second copy of the website: its box is taken away"
    # shellcheck disable=SC2086
    docker rm -f $SECOND_BOX >/dev/null
  fi
fi

# the new version is built while the old one keeps running; the switch itself takes a few seconds. install.sh keeps
# this version (it never pulls a later push)
PILOTIX_KEEP_VERSION=1 exec bash deploy/install.sh "$DOMAIN" </dev/null
}
