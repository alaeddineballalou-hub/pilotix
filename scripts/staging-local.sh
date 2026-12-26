#!/usr/bin/env bash
# Local staging (ledger P0-05): a throw-away Pilotix with the demo shop, apart from everything else, in one command.
#
#   bash scripts/staging-local.sh            build, empty the staging database, fill it with the demo shop, start the
#                                            server, run the smoke test, stop the server (every run starts fresh)
#   bash scripts/staging-local.sh --keep     same, and leave the server running (http://localhost:3100) for a look
#   bash scripts/staging-local.sh --fresh    also delete the PostgreSQL container and its volume first
#   bash scripts/staging-local.sh --down     stop and delete the staging containers and their data
#   bash scripts/staging-local.sh --big      also add big made-up data (ledger P4-01): shops load-1…load-5, each with
#                                            50,000 orders over 12 months, 40 agents, 3 couriers (seed:load; owners
#                                            owner@load-<n>.pilotix.test, password demo-pilotix). Sizes: LOAD_SHOPS,
#                                            LOAD_ORDERS, LOAD_AGENTS, LOAD_COURIERS, LOAD_MONTHS
#   bash scripts/staging-local.sh --two      2 copies of the website (ports 3101, 3102) and the worker, one address in front
#                                            (http://localhost:3100, scripts/spread.mjs) that gives each request to the
#                                            other copy; after the smoke test, the critical journeys over both and one copy
#                                            stopped and started again (scripts/two-copies-test.mjs, ledger S-05d)
#   STAGING_EXTERNAL=1 bash scripts/staging-local.sh   no Docker: PostgreSQL 16 (user/password pilotix/pilotix_staging,
#                                            database pilotix) and Redis already listen on 55432 and 56379
#
# Needs: Docker (Docker Desktop on Windows), Node 22, bash (Git Bash on Windows), curl.
# Safe by design: its own containers (pilotix-staging-*), its own ports (PostgreSQL 55432, Redis 56379, server 3100,
# mails 2626), only the synthetic demo shop (seed:demo), and secrets made up for this copy (never the live ones). It never
# reads deploy/.env and never talks to pilotix.online. Mails go to .staging/mails/*.json, nowhere else.
set -euo pipefail
cd "$(dirname "$0")/.."

PG=pilotix-staging-pg
RD=pilotix-staging-redis
VOL=pilotix-staging-pgdata
PG_PORT=55432
RD_PORT=56379
PORT=3100
SMTP=2626
DIR=.staging
KEEP=0
BIG=0
TWO=0
PIDS="server.pid copy-a.pid copy-b.pid worker.pid smtp.pid"

# stops what an earlier or this run started (by the process numbers it wrote down)
stop_all() {
  local f
  for f in $PIDS; do
    if [ -f "$DIR/$f" ]; then kill "$(cat "$DIR/$f")" 2>/dev/null || true; rm -f "$DIR/$f"; fi
  done
}

for a in "$@"; do
  case "$a" in
    --keep) KEEP=1 ;;
    --big) BIG=1 ;;
    --two) TWO=1 ;;
    --fresh) docker rm -f "$PG" >/dev/null 2>&1 || true; docker volume rm "$VOL" >/dev/null 2>&1 || true ;;
    --down)
      stop_all
      docker rm -f "$PG" "$RD" >/dev/null 2>&1 || true
      docker volume rm "$VOL" >/dev/null 2>&1 || true
      rm -rf "$DIR"
      echo "staging stopped and deleted"
      exit 0 ;;
    *) echo "unknown option: $a (use --keep, --fresh, --down, --big or --two)" >&2; exit 2 ;;
  esac
done

step() { printf '\n== %s (%ss)\n' "$1" "$SECONDS"; }
mkdir -p "$DIR/mails"

# made-up secrets for this copy only, kept between runs so its saved settings stay readable
if [ ! -f "$DIR/secrets" ]; then
  node -e "const c=require('crypto');console.log('JWT_SECRET='+c.randomBytes(32).toString('hex'));console.log('DATA_KEY='+c.randomBytes(32).toString('base64'))" > "$DIR/secrets"
fi
set -a
# shellcheck disable=SC1091
. "$DIR/secrets"
DATABASE_URL="postgres://pilotix:pilotix_staging@127.0.0.1:$PG_PORT/pilotix"
REDIS_URL="redis://127.0.0.1:$RD_PORT"
PUBLIC_URL="http://localhost:$PORT"
SMTP_HOST=127.0.0.1
SMTP_PORT=$SMTP
MAIL_FROM="Pilotix staging <noreply@pilotix.test>"
MAILS_DIR="$PWD/$DIR/mails"
set +a
export PORT
unset NODE_ENV

pgq() { if [ "${STAGING_EXTERNAL:-0}" = 1 ]; then PGPASSWORD=pilotix_staging psql -h 127.0.0.1 -p "$PG_PORT" -U pilotix -d pilotix "$@"; else docker exec "$PG" psql -U pilotix -d pilotix "$@"; fi; }
if [ "${STAGING_EXTERNAL:-0}" = 1 ]; then
step "database and Redis (already running: STAGING_EXTERNAL=1)"
pgq -tAc "SELECT 1" >/dev/null
else
step "database and Redis (Docker)"
docker volume create "$VOL" >/dev/null
docker start "$PG" >/dev/null 2>&1 || docker run -d --name "$PG" -e POSTGRES_DB=pilotix -e POSTGRES_USER=pilotix \
  -e POSTGRES_PASSWORD=pilotix_staging -p "127.0.0.1:$PG_PORT:5432" -v "$VOL:/var/lib/postgresql/data" postgres:16-alpine >/dev/null
docker start "$RD" >/dev/null 2>&1 || docker run -d --name "$RD" -p "127.0.0.1:$RD_PORT:6379" redis:7-alpine >/dev/null
for i in $(seq 1 60); do docker exec "$PG" pg_isready -U pilotix -d pilotix >/dev/null 2>&1 && break; sleep 1; done
docker exec "$PG" pg_isready -U pilotix -d pilotix >/dev/null
fi

step "install and build (shared, core, server)"
# no package script runs, only the allowed ones run again (ledger P1-02c, scripts/install-scripts-check.mjs)
[ -d node_modules/@pilotix/core ] || { npm ci --ignore-scripts --no-audit --no-fund -w @pilotix/shared -w @pilotix/core -w @pilotix/server && npm rebuild esbuild msgpackr-extract; }
npm run build -w @pilotix/shared >/dev/null && npm run build -w @pilotix/core >/dev/null && npm run build -w @pilotix/server >/dev/null

step "empty database (the smoke test needs a fresh demo shop)"
stop_all
pgq -d postgres -qc "DROP DATABASE IF EXISTS pilotix WITH (FORCE)" -c "CREATE DATABASE pilotix OWNER pilotix" >/dev/null

step "database steps (migrate)"
npm run migrate -w @pilotix/server >"$DIR/migrate.log" 2>&1 || { tail -30 "$DIR/migrate.log"; exit 1; }

step "demo shop (seed:demo)"
npm run seed:demo -w @pilotix/server >"$DIR/seed.log" 2>&1 || { tail -30 "$DIR/seed.log"; exit 1; }

if [ "$BIG" = 1 ]; then
  step "big made-up data (seed:load, P4-01)"
  ALLOW_LOAD_SEED=1 npm run seed:load -w @pilotix/server >"$DIR/load.log" 2>&1 || { tail -30 "$DIR/load.log"; exit 1; }
  grep -E "^load-|Load data" "$DIR/load.log"
fi

step "start (mails to $DIR/mails, server on :$PORT)"
if curl -fs "http://localhost:$PORT/api/health" >/dev/null 2>&1; then
  echo "port $PORT is already used by another server: stop it first (bash scripts/staging-local.sh --down)"; exit 1
fi
node scripts/smtp-sink.cjs "$SMTP" "$MAILS_DIR" >"$DIR/mails.log" 2>&1 & echo $! >"$DIR/smtp.pid"
if [ "$TWO" = 1 ]; then
  # the pools of 3 processes that fit in PostgreSQL's 100 connections (core dbpools.ts › TWO_COPIES)
  pools() { node -p "const p=require('./packages/core/dist/dbpools').TWO_COPIES.$1;p.team+' '+p.customers"; }
  read -r WT WC <<<"$(pools website)"
  read -r KT KC <<<"$(pools worker)"
  PORT=3101 PROCESS_ROLE=web DB_POOL_MAX=$WT DB_PUBLIC_POOL_MAX=$WC node apps/server/dist/main.js >"$DIR/copy-a.log" 2>&1 & echo $! >"$DIR/copy-a.pid"
  PORT=3102 PROCESS_ROLE=web DB_POOL_MAX=$WT DB_PUBLIC_POOL_MAX=$WC node apps/server/dist/main.js >"$DIR/copy-b.log" 2>&1 & echo $! >"$DIR/copy-b.pid"
  PROCESS_ROLE=worker DB_POOL_MAX=$KT DB_PUBLIC_POOL_MAX=$KC node apps/server/dist/main.js >"$DIR/worker.log" 2>&1 & echo $! >"$DIR/worker.pid"
  for p in 3101 3102; do
    for i in $(seq 1 60); do curl -fs "http://localhost:$p/api/health" >/dev/null && break; sleep 1; done
    curl -fs "http://localhost:$p/api/health" >/dev/null || { echo "the copy on $p did not start:"; tail -40 "$DIR"/copy-?.log; exit 1; }
  done
  COPIES=3101,3102 node scripts/spread.mjs >"$DIR/server.log" 2>&1 & echo $! >"$DIR/server.pid"
else
  node apps/server/dist/main.js >"$DIR/server.log" 2>&1 & echo $! >"$DIR/server.pid"
fi
for i in $(seq 1 60); do curl -fs "http://localhost:$PORT/api/health" >/dev/null && break; sleep 1; done
curl -fs "http://localhost:$PORT/api/health" >/dev/null || { echo "server did not start:"; tail -40 "$DIR/server.log"; exit 1; }

step "smoke test"
ok=0
API="http://localhost:$PORT/api" bash scripts/smoke-test.sh && ok=1

if [ "$TWO" = 1 ] && [ "$ok" = 1 ]; then
  step "the critical journeys over 2 copies, one stopped and started again"
  node scripts/two-copies-test.mjs || ok=0
fi

if [ "$KEEP" = 0 ]; then stop_all; fi
echo
if [ "$ok" = 1 ]; then
  echo "STAGING OK in ${SECONDS}s: demo shop, smoke test passed$([ "$TWO" = 1 ] && echo ", 2 copies of the website")$([ "$KEEP" = 1 ] && echo " — server still running on http://localhost:$PORT (password demo-pilotix)")"
else
  echo "STAGING FAILED after ${SECONDS}s: $([ "$TWO" = 1 ] && echo "smoke test or the journeys over 2 copies (logs: $DIR/copy-a.log, copy-b.log, worker.log)" || echo "smoke test (server log: $DIR/server.log)")"; exit 1
fi
