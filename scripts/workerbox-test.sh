#!/usr/bin/env bash
# S-11e2: the live server's two boxes with the real images (deploy/docker-compose.yml › server, worker), on made-up
# settings and an empty database, apart from anything else (its own project, no port open):
#   1. the worker waits for the database steps, then runs the jobs; the server runs none
#   2. the worker stops cleanly, the site keeps answering
#   3. SERVER_ROLE=all: the server runs the jobs again, the worker rests; and back
#   4. going back to a version without a worker (deploy/update.sh): its box is taken away
#   bash scripts/workerbox-test.sh            (Docker; about a minute once the image is built)
set -euo pipefail
cd "$(dirname "$0")/.."
export MSYS_NO_PATHCONV=1
P=pilotix-wbox
DIR=$(mktemp -d)
ENVF="$DIR/ci.env"
command -v cygpath >/dev/null && ENVF=$(cygpath -m "$ENVF")
# .invalid: no request of this copy ever reaches a real site
printf 'POSTGRES_PASSWORD=ci\nJWT_SECRET=workerbox-%s\nDOMAIN=pilotix.invalid\nWAL_HOST_DIR=/tmp/pilotix-wbox-wal\n' "$(head -c 32 /dev/urandom | base64 | tr -dc 'A-Za-z0-9')wboxwboxwboxwbox" > "$DIR/ci.env"
C="docker compose -p $P -f deploy/docker-compose.yml --env-file $ENVF"
failed=0
# (a failed check shows on GitHub's page too: the job's log needs a login)
check() { if [ "$1" = 0 ]; then echo "✓ $2"; else echo "✗ $2"; failed=1; [ -z "${GITHUB_ACTIONS:-}" ] || echo "::error title=Worker box::$2"; fi; }
trap 'echo "✗ stopped at line $LINENO"; [ -z "${GITHUB_ACTIONS:-}" ] || echo "::error title=Worker box::stopped at line $LINENO"' ERR
end() { [ "$failed" = 0 ] || { $C logs --no-color --tail 40 server worker || true; }; $C down -v --remove-orphans >/dev/null 2>&1 || true; rm -rf "$DIR" deploy/docker-compose.wbox-old.yml; }
trap end EXIT
HEALTH="fetch('http://127.0.0.1:3000/api/health').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"
up() { $C exec -T server node -e "$HEALTH" >/dev/null 2>&1; }
says() { $C logs --no-color "$1" 2>/dev/null | grep -aF -- "$2" >/dev/null; }
wait_for() { for _ in $(seq 1 90); do "$@" && return 0; sleep 1; done; return 1; }
is() { "$@" && echo 0 || echo 1; }
first() { $C logs --no-color -t --no-log-prefix "$1" 2>/dev/null | grep -aF -m1 -- "$2" | cut -d' ' -f1 || true; }

echo "== 1. both boxes"
$C build server worker >/dev/null 2>"$DIR/build.log" || { tail -30 "$DIR/build.log"; exit 1; }
$C up -d server worker >/dev/null 2>&1
check "$(is wait_for says worker 'Worker ready')" "the worker runs"
check "$(is up)" "the site answers"
check "$(is says worker 'The worker waits for the site')" "the worker waited for the database steps"
a=$(first server 'Server ready'); b=$(first worker 'Worker ready')
check "$([ -n "$a" ] && [ -n "$b" ] && [[ "$a" < "$b" ]] && echo 0 || echo 1)" "the worker started after the site ($a, $b)"
check "$(is says server 'no job runs here')" "the server runs no job"
# (asked of Docker itself: « docker compose port » words « none » differently from one version to the next)
open_ports() { docker inspect -f '{{range $p, $b := .NetworkSettings.Ports}}{{range $b}}{{$p}} {{end}}{{end}}{{range $p, $b := .HostConfig.PortBindings}}{{$p}} {{end}}' "$1"; }
w=$($C ps -q worker)
check "$([ -n "$w" ] && [ -z "$(open_ports "$w" | tr -d ' ')" ] && echo 0 || echo 1)" "the worker opens no port"
sleep 2
ran() { [ -n "$($C exec -T redis redis-cli get pilotix:doctor:worker | grep -o '"runs":[1-9]' | head -1)" ]; }
check "$(is wait_for ran)" "jobs run in the worker (its Doctor copy)"

echo "== 2. the worker stopped"
$C stop worker >/dev/null 2>&1
code=$(docker inspect -f '{{.State.ExitCode}}' "$($C ps -aq worker)")
check "$([ "$code" != 137 ] && echo 0 || echo 1)" "it stopped by itself, not killed (exit $code)"
check "$(is up)" "the site still answers"

echo "== 3. SERVER_ROLE=all, and back"
echo SERVER_ROLE=all >> "$DIR/ci.env"
$C up -d server worker >/dev/null 2>&1
check "$(is wait_for says worker 'Worker at rest')" "the worker rests"
check "$(is wait_for up)" "the site answers"
check "$(is says server 'no job runs here' | tr 01 10)" "the server runs the jobs"
grep -v '^SERVER_ROLE=' "$DIR/ci.env" > "$DIR/x" && cat "$DIR/x" > "$DIR/ci.env"
$C up -d server worker >/dev/null 2>&1
check "$(is wait_for says worker 'Worker ready')" "back: the worker runs the jobs"
check "$(is says server 'no job runs here')" "back: the server runs none"

echo "== 4. an older version, without a worker"
# this compose file as it was: no worker, the server with no PROCESS_ROLE; and the exact lines of deploy/update.sh
OLDYML=deploy/docker-compose.wbox-old.yml
tr -d '\r' < deploy/docker-compose.yml | awk '/^  worker:/{skip=1; next} skip && /^  [a-z#]/{skip=0} !skip' | grep -v 'PROCESS_ROLE: ' > "$OLDYML"
tr -d '\r' < deploy/update.sh | sed -n "/^if ! grep -q '\^  worker:'/,/^fi$/p" | sed "s/project=pilotix /project=$P /; s#deploy/docker-compose.yml#$OLDYML#; s/^    \$C build$/    \$C build server/" > "$DIR/gone.sh"
check "$([ -s "$DIR/gone.sh" ] && ! grep -q '^  worker:' "$OLDYML" && echo 0 || echo 1)" "the lines are in update.sh"
C="${C/deploy\/docker-compose.yml/$OLDYML}"
gone() { C="$C" bash -euo pipefail "$DIR/gone.sh" 2>&1 | tail -3; }
boxes() { docker ps -q --filter label=com.docker.compose.project=$P --filter label=com.docker.compose.service=worker; }
# a database step under way: refused, the worker still runs
$C exec -T -d postgres psql -U pilotix -d pilotix -c "SELECT pg_sleep(600) /* ALTER TABLE */"
sleep 1
said=$(gone || true)
check "$(case "$said" in *"a database step is running"*) [ -n "$(boxes)" ] && echo 0 || echo 1 ;; *) echo 1 ;; esac)" "a database step running: nothing touched, the worker runs"
$C exec -T postgres psql -U pilotix -d pilotix -qtAc "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE query LIKE '%pg_sleep%' AND pid <> pg_backend_pid()" >/dev/null
gone
check "$([ -z "$(boxes)" ] && echo 0 || echo 1)" "the worker's box is taken away"
check "$(is wait_for up)" "that version's server answers"
check "$(is says server 'no job runs here' | tr 01 10)" "and runs the jobs itself"

[ "$failed" = 0 ] && echo "✓ S-11e2: the server and the worker as two boxes" || { echo "✗ failed"; exit 1; }
