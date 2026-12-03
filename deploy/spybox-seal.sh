#!/usr/bin/env bash
# AI Spy's browser box: this machine refuses anything that comes from the box's network (its bridge pxspy), whatever
# address the machine may hold there (independent review, 3 Dec 2026: the IPv6 one the kernel gives every network, if
# udev were late after a restart). Set by deploy/spybox-start.sh before the box starts; a service sets it again at each
# start of the machine, before Docker. Nothing else goes through pxspy to this machine: the box, its reader and its
# guard talk to each other through the bridge itself, never through the machine.
#   sudo deploy/spybox-seal.sh on | status
set -euo pipefail
UNIT=/etc/systemd/system/pilotix-spybox-seal.service
HERE=$(cd "$(dirname "$0")" && pwd)

case "${1:-status}" in
  on)
    for t in iptables ip6tables; do
      command -v "$t" >/dev/null 2>&1 || continue
      "$t" -w -C INPUT -i pxspy -j DROP 2>/dev/null || "$t" -w -I INPUT -i pxspy -j DROP
    done
    # after a restart: this first, then Docker (the box's network comes back with Docker)
    if [ -d /etc/systemd/system ] && [ "${NO_UNIT:-}" != 1 ]; then
      printf '[Unit]\nDescription=Pilotix AI Spy: this machine refuses anything from the browser box network (pxspy)\nBefore=docker.service\n[Service]\nType=oneshot\nRemainAfterExit=yes\nEnvironment=NO_UNIT=1\nExecStart=/bin/bash %s/spybox-seal.sh on\n[Install]\nWantedBy=multi-user.target\n' "$HERE" >"$UNIT"
      systemctl daemon-reload && systemctl enable pilotix-spybox-seal.service >/dev/null 2>&1 || true
    fi
    ;;
  status)
    if iptables -w -C INPUT -i pxspy -j DROP 2>/dev/null; then echo "on: this machine refuses the box's network"; else echo "off"; fi
    ;;
  *) echo "usage: $0 on | status" >&2; exit 2 ;;
esac
