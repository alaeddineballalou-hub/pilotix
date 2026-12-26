#!/usr/bin/env bash
# S-01: the real Caddy rules for 2 copies (deploy/Caddyfile, SECOND_COPY=1) in front of two small stand-ins
# (scripts/caddy-copies-test.mjs --copy): broken uploads take no copy out, a cut request is never sent again.
#   bash scripts/caddy-copies-test.sh       (Docker, Node 22; about 20 seconds)
set -euo pipefail
cd "$(dirname "$0")/.."
export MSYS_NO_PATHCONV=1
P=${TWO_PROJECT:-pilotix-copies}
AT=${TWO_PORT:-18085}
D=$(mktemp -d); W=$D; H=$PWD
command -v cygpath >/dev/null && { W=$(cygpath -m "$D"); H=$(cygpath -m "$PWD"); }
end() { docker rm -f "$P-1" "$P-2" "$P-caddy" >/dev/null 2>&1 || true; docker network rm "$P" >/dev/null 2>&1 || true; rm -rf "$D"; }
trap end EXIT
docker network create "$P" >/dev/null
for n in 1 2; do
  docker run -d --init --name "$P-$n" --network "$P" --network-alias "$([ $n = 1 ] && echo server || echo server2)" -e COPY=$n \
    -v "$H/scripts/caddy-copies-test.mjs:/t.mjs:ro" node:22-alpine node /t.mjs --copy >/dev/null
done
node scripts/caddy-test.mjs --make "$W/caddy" >/dev/null
docker run -d --name "$P-caddy" --network "$P" -e DOMAIN=pilotix.invalid -e SECOND_COPY=1 -p "127.0.0.1:$AT:8080" \
  -v "$W/caddy/Caddyfile:/etc/caddy/Caddyfile:ro" -v "$W/caddy/srv:/srv:ro" \
  caddy:2-alpine caddy run --config /etc/caddy/Caddyfile --adapter caddyfile >/dev/null
PORT=$AT node scripts/caddy-copies-test.mjs
