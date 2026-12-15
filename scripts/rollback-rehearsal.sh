#!/usr/bin/env bash
# Rollback rehearsal (ledger P3-06, docs/rollback.md): on a throw-away local copy with the synthetic demo shop only,
#   1. today's version (this folder) runs: database steps, demo shop, server, smoke test;
#   2. the app is put back to an OLDER version of main on the SAME database (its own steps run, as at a server start):
#      it must start, read and write orders;
#   3. a database step that goes wrong is fixed going forward (scripts/rollback-steps.cjs: a step that fails, a step
#      that ran but is wrong);
#   4. today's version comes back on that database (roll forward) and must start, read and write again.
# Times and results go to .rollback/report.md (no names, synthetic data only).
#
#   bash scripts/rollback-rehearsal.sh            older version = the main version just before the newest database step
#   bash scripts/rollback-rehearsal.sh <sha>      older version = that version of main
#   bash scripts/rollback-rehearsal.sh --down     delete the rehearsal's containers and folder
#
# Needs: Docker, Node 22, bash, curl, git. Its own containers (pilotix-rollback-*), ports (PostgreSQL 55443, Redis
# 56380, server 3110, mails 2627) and made-up secrets; never reads deploy/.env, never talks to pilotix.online.
set -euo pipefail
cd "$(dirname "$0")/.."
ROOT=$PWD

PG=pilotix-rollback-pg
RD=pilotix-rollback-redis
PG_PORT=55443
RD_PORT=56380
PORT=3110
SMTP=2627
DIR=.rollback
OLDDIR="$DIR/old"

down() {
  for p in server smtp; do [ -f "$ROOT/$DIR/$p.pid" ] && kill "$(cat "$ROOT/$DIR/$p.pid")" 2>/dev/null || true; rm -f "$ROOT/$DIR/$p.pid"; done
  docker rm -f "$PG" "$RD" >/dev/null 2>&1 || true
}
if [ "${1:-}" = --down ]; then
  down
  git worktree remove --force "$OLDDIR" 2>/dev/null || true
  rm -rf "$DIR"
  echo "rollback rehearsal deleted"
  exit 0
fi

OLD="${1:-}"
if [ -z "$OLD" ]; then
  last=$(git log -1 --format=%H HEAD -- packages/core/src/migrations packages/core/src/platform/schema.ts)
  OLD=$(git rev-parse "$last^")
fi
OLD=$(git rev-parse --verify "$OLD^{commit}")
NEW=$(git rev-parse HEAD)
git merge-base --is-ancestor "$OLD" "$NEW" || { echo "$OLD is not an older version of this one"; exit 2; }
[ "$OLD" != "$NEW" ] || { echo "the older version is this one"; exit 2; }

step() { printf '\n== %s (%ss)\n' "$1" "$SECONDS"; }
mkdir -p "$DIR/mails"
REPORT="$DIR/report.md"
: >"$DIR/times"
: >"$DIR/journeys"
mark() { echo "$1|$2" >>"$DIR/times"; }

node -e "const c=require('crypto');console.log('JWT_SECRET='+c.randomBytes(32).toString('hex'));console.log('DATA_KEY='+c.randomBytes(32).toString('base64'))" >"$DIR/secrets"
set -a
# shellcheck disable=SC1091
. "$DIR/secrets"
DATABASE_URL="postgres://pilotix:pilotix_rollback@127.0.0.1:$PG_PORT/pilotix"
REDIS_URL="redis://127.0.0.1:$RD_PORT"
PUBLIC_URL="http://localhost:$PORT"
SMTP_HOST=127.0.0.1
SMTP_PORT=$SMTP
MAIL_FROM="Pilotix rollback <noreply@pilotix.test>"
MAILS_DIR="$ROOT/$DIR/mails"
set +a
export PORT
unset NODE_ENV
API="http://localhost:$PORT/api"
# every program the rehearsal starts gets only these variables (env -i): no real key or token exported in the caller's
# shell reaches a server that runs its timed jobs on the demo shop
RUNENV=(PATH="$PATH" ROLLBACK_REHEARSAL=1)
for v in HOME USERPROFILE SYSTEMROOT SystemRoot WINDIR TEMP TMP APPDATA LOCALAPPDATA COMSPEC PATHEXT; do [ -n "${!v:-}" ] && RUNENV+=("$v=${!v}"); done
for v in DATABASE_URL REDIS_URL PUBLIC_URL SMTP_HOST SMTP_PORT MAIL_FROM MAILS_DIR JWT_SECRET DATA_KEY PORT; do RUNENV+=("$v=${!v}"); done
appenv() { env -i "${RUNENV[@]}" "$@"; }
pgq() { docker exec "$PG" psql -U pilotix -d pilotix -tA "$@"; }
trap 'down' EXIT

step "older version $(git log -1 --format='%h %cs' "$OLD"), today's $(git log -1 --format='%h %cs' "$NEW")"
echo "database steps between them:"
git diff --name-status "$OLD" "$NEW" -- packages/core/src/migrations packages/core/src/platform/schema.ts | sed 's/^/  /'
# what an app rollback cannot take back: the steps after the older version that remove or rename (docs/rollback.md)
# (a list to read, not a proof: a step can still break the older app in a way no word shows; read the steps too)
STEPS_PATHS=(packages/core/src/migrations packages/core/src/db.ts packages/core/src/platform)
risky=$(git diff "$OLD" "$NEW" -- "${STEPS_PATHS[@]}" | grep -E '^\+' | grep -vE '^\+export const (PLATFORM_)?MIGRATIONS' | grep -iE 'DROP (TABLE|COLUMN|CONSTRAINT|INDEX|DEFAULT|FUNCTION|TRIGGER|VIEW)|RENAME|NOT NULL|ALTER COLUMN [a-z_]+ (SET DATA )?TYPE|ADD CONSTRAINT|CHECK *\(|UNIQUE|^\+[[:space:]]*(UPDATE|DELETE)[[:space:]]' || true)
if [ -z "$risky" ]; then
  echo "  nothing flagged (no drop, rename, NOT NULL, type change, constraint, UNIQUE, UPDATE or DELETE): still read the steps"
else
  echo "  lines an app rollback may not take back (check them):"; echo "$risky" | sed 's/^/    /'
fi

step "database and Redis (Docker, fresh)"
down
docker run -d --rm --name "$PG" -e POSTGRES_DB=pilotix -e POSTGRES_USER=pilotix -e POSTGRES_PASSWORD=pilotix_rollback \
  -p "127.0.0.1:$PG_PORT:5432" postgres:16-alpine >/dev/null
docker run -d --rm --name "$RD" -p "127.0.0.1:$RD_PORT:6379" redis:7-alpine >/dev/null
for i in $(seq 1 60); do docker exec "$PG" pg_isready -U pilotix -d pilotix >/dev/null 2>&1 && break; sleep 1; done
sleep 2
docker exec "$PG" pg_isready -U pilotix -d pilotix >/dev/null

build() { # $1 = folder
  (cd "$1" && { [ -d node_modules/@pilotix/core ] || { npm ci --ignore-scripts --no-audit --no-fund -w @pilotix/shared -w @pilotix/core -w @pilotix/server >/dev/null && npm rebuild esbuild msgpackr-extract >/dev/null; }; } \
    && npm run build -w @pilotix/shared >/dev/null && npm run build -w @pilotix/core >/dev/null && npm run build -w @pilotix/server >/dev/null)
}
start() { # $1 = folder, $2 = label: the server start of the Docker image (apps/server/Dockerfile): steps, then the app
  local t0=$SECONDS
  ! curl -fs "$API/health" >/dev/null 2>&1 || { echo "something already answers on port $PORT: stop it first (the rehearsal would test the wrong version)"; exit 1; }
  (cd "$1" && appenv node apps/server/dist/migrate.js) >"$DIR/migrate-$2.log" 2>&1 || { tail -30 "$DIR/migrate-$2.log"; exit 1; }
  (cd "$1" && exec env -i "${RUNENV[@]}" node apps/server/dist/main.js) >"$DIR/server-$2.log" 2>&1 & echo $! >"$DIR/server.pid"
  for i in $(seq 1 90); do curl -fs "$API/health" >/dev/null 2>&1 && break; sleep 1; done
  curl -fs "$API/health" >/dev/null || { echo "server ($2) did not start:"; tail -40 "$DIR/server-$2.log"; exit 1; }
  mark "start $2 (steps + server up)" "$((SECONDS - t0))"
  head -8 "$DIR/migrate-$2.log" | sed 's/^/  steps: /'
}
stop() {
  [ -f "$DIR/server.pid" ] && kill "$(cat "$DIR/server.pid")" 2>/dev/null || true
  for i in $(seq 1 30); do curl -fs "$API/health" >/dev/null 2>&1 || break; sleep 1; done
  ! curl -fs "$API/health" >/dev/null 2>&1 || { echo "the server did not stop: the next start would test the wrong version"; exit 1; }
  rm -f "$DIR/server.pid"
}
j() { node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{const o=JSON.parse(s);const v=eval('o'+process.argv[1]);console.log(typeof v==='object'?JSON.stringify(v):v)})" "$1"; }
rpc() { curl -fsS -X POST "$API/rpc/$2" -H "Authorization: Bearer $1" -H 'Content-Type: application/json' -d "$3"; }
login() { curl -fsS -X POST "$API/auth/login" -H 'Content-Type: application/json' -d "{\"email\":\"$1\",\"password\":\"demo-pilotix\"}" | j .token; }
journey() { # $1 = label, $2 = phone ending: the app reads and writes on this database
  local ADMIN CONF before after O OID PID VID
  ADMIN=$(login admin@demo.pilotix.dz); CONF=$(login samira@demo.pilotix.dz)
  before=$(rpc "$ADMIN" orders.list '{"pageSize":1}' | j .total)
  [ "$before" -ge 100 ]
  [ -z "${SHIPPED:-}" ] || [ "$(rpc "$ADMIN" orders.get "{\"id\":$SHIPPED}" | j .followStatus)" = shipped ]
  PID=$(rpc "$ADMIN" orders.list '{"pageSize":1}' | j '.rows[0].items[0].productId')
  VID=$(rpc "$ADMIN" orders.list '{"pageSize":1}' | j '.rows[0].items[0].variantId')
  O=$(rpc "$CONF" orders.create "{\"customerName\":\"Rollback $1\",\"phone\":\"07709900$2\",\"wilayaId\":16,\"commune\":\"Hydra\",\"items\":[{\"productId\":$PID,\"variantId\":$VID,\"qty\":1}]}")
  OID=$(echo "$O" | j .id)
  rpc "$CONF" orders.setConf "{\"ids\":[$OID],\"status\":\"confirmed\"}" >/dev/null
  [ "$(rpc "$CONF" orders.get "{\"id\":$OID}" | j .followStatus)" = to_prepare ]
  after=$(rpc "$ADMIN" orders.list '{"pageSize":1}' | j .total)
  [ "$after" -eq $((before + 1)) ]
  echo "  $1: $before orders read, order $OID written and confirmed$([ -n "${SHIPPED:-}" ] && echo ", order $SHIPPED still shipped")"
}
steps_count() { pgq -c "SELECT (SELECT count(*) FROM schema_migrations) || ' shop steps, ' || (SELECT count(*) FROM platform.migrations) || ' platform steps'"; }

step "today's version: build"
build "$ROOT"
step "today's version: steps, demo shop, start, smoke test"
appenv node apps/server/dist/migrate.js >"$DIR/migrate-first.log" 2>&1 || { tail -30 "$DIR/migrate-first.log"; exit 1; }
appenv node apps/server/dist/migrate.js demo >"$DIR/seed.log" 2>&1 || { tail -30 "$DIR/seed.log"; exit 1; }
node scripts/smtp-sink.cjs "$SMTP" "$MAILS_DIR" >"$DIR/mails.log" 2>&1 & echo $! >"$DIR/smtp.pid"
start "$ROOT" new
API="$API" bash scripts/smoke-test.sh >"$DIR/smoke.log" 2>&1 || { tail -20 "$DIR/smoke.log"; exit 1; }
echo "  smoke test passed"
SHIPPED=$(pgq -c "SELECT id FROM orders WHERE phone = '0661223344' AND follow_status = 'shipped' ORDER BY id DESC LIMIT 1")
[ -n "$SHIPPED" ] || { echo "the smoke test's shipped order was not found"; exit 1; }
journey new 01 | tee -a "$DIR/journeys"
S1=$(steps_count); echo "  $S1"

step "older version: its own copy and build"
t0=$SECONDS
if [ ! -d "$OLDDIR" ] || [ "$(git -C "$OLDDIR" rev-parse HEAD 2>/dev/null)" != "$OLD" ]; then
  git worktree remove --force "$OLDDIR" 2>/dev/null || rm -rf "$OLDDIR"
  git worktree add -q --detach "$OLDDIR" "$OLD" >/dev/null 2>&1
fi
build "$OLDDIR"
mark "older version built (on this PC; the server builds its own)" "$((SECONDS - t0))"

step "APP ROLLBACK: the older version on the same database"
stop
start "$OLDDIR" old
journey old 02 | tee -a "$DIR/journeys"
S2=$(steps_count); echo "  $S2"
[ "$S1" = "$S2" ] && echo "  no step was undone (the database keeps today's steps)" || { echo "steps changed: $S1 → $S2"; exit 1; }
stop

step "FORWARD FIX of a database step (server stopped, as during an update)"
t0=$SECONDS
appenv node scripts/rollback-steps.cjs | tee "$DIR/steps.log"
mark "forward-fix rehearsal (A + B)" "$((SECONDS - t0))"

step "the older version starts on the fixed database (unknown steps in the list do not stop it)"
start "$OLDDIR" old-after-fix
journey old-after-fix 03 | tee -a "$DIR/journeys"
stop

step "ROLL FORWARD: today's version back"
start "$ROOT" forward
journey forward 04 | tee -a "$DIR/journeys"
stop

cat >"$REPORT" <<EOF
# Rollback rehearsal — $(date -u +%Y-%m-%dT%H:%MZ)

- Today's version: $(git log -1 --format='%h %cs' "$NEW"); older version: $(git log -1 --format='%h %cs' "$OLD")
- Database: throw-away local PostgreSQL 16, synthetic demo shop ($(pgq -c "SELECT count(*) FROM orders") orders at the end)
- Steps between them: $(git diff --name-only "$OLD" "$NEW" -- packages/core/src/migrations | wc -l | tr -d ' ') shop step file(s) changed or added; flagged lines: $([ -z "$risky" ] && echo none || echo "$(echo "$risky" | wc -l | tr -d ' ') (see the run's output)")
- Result: app rollback OK (older version started, read and wrote; no step undone), forward fix OK (A + B), roll forward OK
- Total: ${SECONDS}s

Journeys (orders read by the app, one written and confirmed each time):

$(sed 's/^ *//; s/^/- /' "$DIR/journeys")

| Phase | Seconds |
|---|---|
$(sed 's/^\(.*\)|\(.*\)$/| \1 | \2 |/' "$DIR/times")
EOF
echo
cat "$REPORT"
echo
echo "ROLLBACK REHEARSAL OK in ${SECONDS}s (report: $REPORT)"
