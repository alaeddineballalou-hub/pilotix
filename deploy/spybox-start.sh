#!/usr/bin/env bash
# AI Spy's browser box, its spy reader and its spy guard (docker-compose.yml › spybrowser, spyreader, spyguard): built,
# started, and kept only on a sealed network. Called by deploy/install.sh once the site runs, and by GitHub's check of
# the box (.github/workflows/spybox.yml), the same way. Prints one line « AI Spy browser: OK / OFF / NOT STARTED … »
# and never fails: without the three, AI Spy reads pages as before (their own text only) and the site is not touched.
#   bash deploy/spybox-start.sh "<docker compose command with its env file>" [<env file, default deploy/.env>]
set -uo pipefail
C="${1:?usage: spybox-start.sh <compose command> [env file]}"
ENVF="${2:-deploy/.env}"
SPY="spyreader spyguard spybrowser"
off() {
  $C --profile spy stop $SPY >/dev/null 2>&1 || true
  echo "AI Spy browser: OFF ($1)"
}

if grep -q '^SPY_BROWSER_BOX=0' "$ENVF" 2>/dev/null; then
  off "SPY_BROWSER_BOX=0 in deploy/.env"
  exit 0
fi

# the box's network must hold no address of this machine. IPv4: Docker gives it none (« isolated », Docker 28+). IPv6:
# the kernel gives every network an address of its own; this file takes it away each time Docker makes the box's
# network again (after a restart too: udev applies it), and the line after the start takes it away now
echo 'net.ipv6.conf.pxspy.disable_ipv6 = 1' >/etc/sysctl.d/90-pilotix-spybox.conf 2>/dev/null || true
# and this machine refuses anything that comes from the box's network, whatever address it may hold there (set again at
# each start of the machine, before Docker)
bash "$(dirname "$0")/spybox-seal.sh" on || true

# the box's own image is built again on its newest base (security updates); the reader's and the guard's are the server's
LOG=$(mktemp)
if ! timeout 900 sh -c "$C --profile spy build --pull spybrowser && $C --profile spy build spyreader spyguard && $C --profile spy up -d $SPY" >"$LOG" 2>&1; then
  echo "AI Spy browser: NOT STARTED (AI Spy reads pages without it; the site is not touched)"
  tail -n 12 "$LOG" | cut -c1-200 | sed 's/^/    | /'
  rm -f "$LOG"
  exit 0
fi
rm -f "$LOG"
sysctl -q -w net.ipv6.conf.pxspy.disable_ipv6=1 >/dev/null 2>&1 || true

# no address at all: else a page could reach this machine's own services (SSH…), and the three stop
if ! ip link show pxspy >/dev/null 2>&1 || ip -o addr show dev pxspy | grep -q inet; then
  off "this server cannot seal the box's network: Docker 28 or newer is needed"
  ip -o addr show dev pxspy 2>/dev/null | cut -c1-160 | sed 's/^/    | /'
  exit 0
fi
# the three running for good (not starting again and again), the reader's door and the guard's control line in place
ready=0
for _ in $(seq 1 15); do
  # only the three: « ps » lists the site's own boxes too (postgres, server, web…), and on the server (3 Dec 2026) the
  # three were declared « not started properly » while they ran, and stopped
  running=$($C --profile spy ps --status running --services 2>/dev/null | grep -xE 'spybrowser|spyguard|spyreader' | sort | tr '\n' ' ')
  if [ "$running" = "spybrowser spyguard spyreader " ] &&
    $C --profile spy exec -T spyreader node -e "process.exit(require('fs').lstatSync('/run/spy/reader.sock').isSocket()?0:1)" >/dev/null 2>&1 &&
    $C --profile spy exec -T spyguard node -e "process.exit(require('fs').lstatSync('/run/spyctl/guard.sock').isSocket()?0:1)" >/dev/null 2>&1; then
    ready=1
    break
  fi
  sleep 2
done
if [ "$ready" != 1 ]; then
  off "they did not start properly; running: ${running:-none}"
  $C --profile spy logs --no-color --tail 4 $SPY 2>/dev/null | cut -c1-200 | sed 's/^/    | /'
  exit 0
fi
echo "AI Spy browser: OK (its box, reader and guard run, sealed)"
