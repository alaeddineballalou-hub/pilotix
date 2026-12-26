#!/usr/bin/env bash
# S-01 (docs/copies.md): the second copy of the website, on or off. The owner's decision, never by itself.
#   sudo bash /opt/pilotix/deploy/second-copy.sh on     (or: off)
# It writes SECOND_COPY=1 (or 0) in deploy/.env, then deploy/install.sh starts what is needed (the site restarts, a few
# seconds), with the version that runs now.
set -euo pipefail
case "${1:-}" in on) N=1 ;; off) N=0 ;; *) echo "on or off?  sudo bash deploy/second-copy.sh on" >&2; exit 2 ;; esac
cd "$(dirname "$0")/.."
ENV=deploy/.env
[ -f "$ENV" ] || { echo "ERROR: no $ENV here (Pilotix is not installed)." >&2; exit 1; }
tmp=$(mktemp "$ENV.XXXXXX")
chmod 600 "$tmp"
grep -vE '^SECOND_COPY=' "$ENV" > "$tmp" || true
printf 'SECOND_COPY=%s\n' "$N" >> "$tmp"
mv "$tmp" "$ENV"
echo "==> Second copy of the website: $1"
DOMAIN=$(grep -E '^DOMAIN=' "$ENV" | tail -1 | cut -d= -f2-)
PILOTIX_KEEP_VERSION=1 exec bash deploy/install.sh "$DOMAIN"
