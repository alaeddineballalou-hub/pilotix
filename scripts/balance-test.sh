#!/usr/bin/env bash
# S-01: the requests shared between 2 copies of the website, with the real boxes (deploy/docker-compose.yml, SECOND_COPY=1)
# and the real Caddy rules (deploy/Caddyfile), on the made-up demo shop, apart from anything else (its own project; one
# port, 127.0.0.1:18080; TWO_PROJECT and TWO_PORT for a second run beside). scripts/balance-test.mjs asks and checks. Then: back to one copy, and an older version.
#   bash scripts/balance-test.sh            (Docker, Node 22; a bit more than a minute once the image is built)
set -euo pipefail
cd "$(dirname "$0")/.."
export MSYS_NO_PATHCONV=1
P=${TWO_PROJECT:-pilotix-two}
AT=${TWO_PORT:-18080}
DIR=$(mktemp -d)
W="$DIR"
command -v cygpath >/dev/null && W=$(cygpath -m "$DIR")
ENVF="$W/ci.env"
# .invalid: no request of this copy ever reaches a real site
printf 'POSTGRES_PASSWORD=ci\nJWT_SECRET=balance-%s\nDOMAIN=pilotix.invalid\nWAL_HOST_DIR=/tmp/pilotix-two-wal\nSECOND_COPY=1\n' "$(head -c 32 /dev/urandom | base64 | tr -dc 'A-Za-z0-9')twotwotwotwo" > "$DIR/ci.env"
C="docker compose -p $P -f deploy/docker-compose.yml --env-file $ENVF"
CADDY=$P-caddy
failed=0
check() { if [ "$1" = 0 ]; then echo "✓ $2"; else echo "✗ $2"; failed=1; [ -z "${GITHUB_ACTIONS:-}" ] || echo "::error title=Two copies::$2"; fi; }
trap 'echo "✗ stopped at line $LINENO"; [ -z "${GITHUB_ACTIONS:-}" ] || echo "::error title=Two copies::stopped at line $LINENO"' ERR
end() {
  [ "$failed" = 0 ] || { $C logs --no-color --tail 30 server server2 || true; docker logs --tail 20 $CADDY || true; }
  docker rm -f $CADDY >/dev/null 2>&1 || true
  $C down -v -t 1 --remove-orphans >/dev/null 2>&1 || true
  rm -rf "$DIR"
}
trap end EXIT
HEALTH="fetch('http://127.0.0.1:3000/api/health').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"
up() { $C exec -T "$1" node -e "$HEALTH" >/dev/null 2>&1; }
says() { $C logs --no-color "$1" 2>/dev/null | grep -aF -- "$2" >/dev/null; }
wait_for() { for _ in $(seq 1 90); do "$@" && return 0; sleep 1; done; return 1; }
is() { "$@" && echo 0 || echo 1; }
boxes() { docker ps -aq --filter label=com.docker.compose.project=$P --filter label=com.docker.compose.service=server2; }

echo "== 1. two copies start (${SECONDS}s)"
$C build server >/dev/null 2>"$DIR/build.log" || { tail -30 "$DIR/build.log"; exit 1; }
$C build server2 worker >/dev/null 2>&1
$C up -d server server2 worker >/dev/null 2>&1
check "$(is wait_for up server)" "the first copy answers"
# the made-up demo shop. A real server refuses its people's public addresses (api.ts): they get others, then their
# accounts (migrate.js makes one for each person of a shop)
$C exec -T -e ALLOW_DEMO_SEED=1 -e DEMO_ORDERS=100 server node apps/server/dist/migrate.js demo >"$DIR/seed.log" 2>&1 || { tail -20 "$DIR/seed.log"; exit 1; }
$C exec -T postgres psql -U pilotix -d pilotix -qc "UPDATE profiles SET email = replace(email, '@demo.pilotix.dz', '@two-copies.test')"
$C exec -T server node apps/server/dist/migrate.js >"$DIR/seed.log" 2>&1 || { tail -20 "$DIR/seed.log"; exit 1; }
check "$(is wait_for up server2)" "the second copy answers"
check "$(is says server2 'The second copy waits for the site')" "it waited for the database steps of the first"
check "$(is says server2 'no job runs here')" "it runs no job"
check "$(is wait_for says worker 'Worker ready')" "the worker runs"
pools() { $C exec -T "$1" node -e "const {config:c}=require('/app/apps/server/dist/config.js');console.log(c.dbPoolMax+' '+c.dbPublicPoolMax)" | tr -d '\r'; }
check "$([ "$(pools server)/$(pools server2)/$(pools worker)" = '16 16/16 16/16 4' ] && echo 0 || echo 1)" "the database connections of dbpools.ts › TWO_COPIES ($(pools server) / $(pools server2) / $(pools worker))"

echo "== 2. the real Caddy rules in front (${SECONDS}s)"
node scripts/caddy-test.mjs --make "$W/caddy" >/dev/null
docker run -d --name $CADDY --network ${P}_default -e DOMAIN=pilotix.invalid -e SECOND_COPY=1 -p "127.0.0.1:$AT:8080" \
  -v "$W/caddy/Caddyfile:/etc/caddy/Caddyfile:ro" -v "$W/caddy/srv:/srv:ro" \
  caddy:2-alpine caddy run --config /etc/caddy/Caddyfile --adapter caddyfile >/dev/null
BASE=http://localhost:$AT PROJECT=$P node scripts/balance-test.mjs || failed=1

echo "== 3. an older version, without a second copy (${SECONDS}s)"
# the exact lines of deploy/update.sh, on a compose file without server2
tr -d '\r' < deploy/docker-compose.yml | awk '/^  server2:/{skip=1; next} skip && /^  [a-z#]/{skip=0} !skip' > "$DIR/old.yml"
tr -d '\r' < deploy/update.sh | sed -n "/^if ! grep -q '\^  server2:'/,/^fi$/p" | sed "s/project=pilotix /project=$P /; s#deploy/docker-compose.yml#$W/old.yml#" > "$DIR/gone.sh"
check "$([ -s "$DIR/gone.sh" ] && ! grep -q '^  server2:' "$DIR/old.yml" && [ -n "$(boxes)" ] && echo 0 || echo 1)" "the lines are in update.sh"
bash -euo pipefail "$DIR/gone.sh"
check "$([ -z "$(boxes)" ] && echo 0 || echo 1)" "its box is taken away"
check "$(is up server)" "the first copy still answers"

# deploy/second-copy.sh writes the switch, keeps every other line, and refuses another word (its install.sh: a stand-in)
mkdir -p "$DIR/sc/deploy"
cp deploy/second-copy.sh "$DIR/sc/deploy/"
echo 'echo "install $1 $(tr "\n" " " < deploy/.env)"' > "$DIR/sc/deploy/install.sh"
printf 'DOMAIN=pilotix.invalid\nSECOND_COPY=yes\nA=1\n' > "$DIR/sc/deploy/.env"
sc() { bash "$DIR/sc/deploy/second-copy.sh" "$@" 2>&1 | tail -1; }
check "$([ "$(sc on)" = 'install pilotix.invalid DOMAIN=pilotix.invalid A=1 SECOND_COPY=1 ' ] && [ "$(sc off)" = 'install pilotix.invalid DOMAIN=pilotix.invalid A=1 SECOND_COPY=0 ' ] && ! bash "$DIR/sc/deploy/second-copy.sh" yes 2>/dev/null && echo 0 || echo 1)" "second-copy.sh on / off"

echo "== 4. back to one copy (${SECONDS}s)"
$C up -d server2 >/dev/null 2>&1
check "$([ -n "$(boxes)" ] && echo 0 || echo 1)" "(two copies again)"
sed -i 's/^SECOND_COPY=1/SECOND_COPY=0/' "$DIR/ci.env"
$C up -d -t 1 server server2 worker >/dev/null 2>&1
check "$([ -z "$(boxes)" ] && echo 0 || echo 1)" "SECOND_COPY=0: the second box goes away"
check "$(is wait_for up server)" "the first answers"
check "$([ "$(pools server)" = '20 20' ] && echo 0 || echo 1)" "with the database connections of before ($(pools server))"

[ "$failed" = 0 ] && echo "✓ S-01: the requests shared between two copies (${SECONDS}s)" || { echo "✗ failed"; exit 1; }
