#!/usr/bin/env bash
# Pictures of the Pilotix iPhone app on a small, a middle and a big iPhone (simulators on GitHub's online Mac: no Apple
# account needed). For each one: the start screen, then Pilotix's first page, in French, with a clean top bar (9:41,
# full battery), so the owner sees the pages sit between the top bar (clock, notch) and the home bar.
#   bash scripts/ios-pictures.sh <App.app built for the simulator> <folder for the pictures>
# Every simulator step has a time limit: a stuck simulator is skipped, never a stuck build (2 Dec 2026: a reboot hung).
set -uo pipefail
APP="$1"
OUT="$2"
BUNDLE=com.pilotix.app
mkdir -p "$OUT"

say() { echo "[$(date +%H:%M:%S)] $*"; }
# limit SECONDS command…: the command, stopped after SECONDS
limit() { local s="$1"; shift; perl -e 'alarm shift; exec @ARGV' "$s" "$@"; }

LIST=$(xcrun simctl list devices available -j)
# the last iPhone (by name) whose name matches, on an iOS runtime
pick() {
  echo "$LIST" | jq -r --arg re "$1" '[.devices | to_entries[] | select(.key | test("iOS")) | .value[] | select(.name | test($re))] | sort_by(.name) | last | .udid // empty'
}
SMALL=$(pick '^iPhone SE')
[ -n "$SMALL" ] || SMALL=$(pick '^iPhone [0-9]+e$')
MIDDLE=$(pick '^iPhone [0-9]+$')
BIG=$(pick 'Pro Max$')

shoot() {
  local udid="$1" label="$2"
  [ -n "$udid" ] || { say "no simulator for $label"; return 0; }
  local name
  name=$(echo "$LIST" | jq -r --arg u "$udid" '[.devices[][] | select(.udid == $u)][0].name')
  say "$label: $name — booting"
  limit 60 xcrun simctl boot "$udid" || true
  limit 300 xcrun simctl bootstatus "$udid" -b >/dev/null || { say "$label: did not boot in time, skipped"; limit 60 xcrun simctl shutdown "$udid"; return 0; }
  limit 30 xcrun simctl status_bar "$udid" override --time "9:41" --dataNetwork wifi --wifiMode active --wifiBars 3 \
    --cellularMode active --cellularBars 4 --batteryState charged --batteryLevel 100 || true
  say "$label: installing"
  limit 120 xcrun simctl install "$udid" "$APP" || { say "$label: install failed"; return 0; }
  say "$label: opening Pilotix (in French)"
  # the app in French (Algeria), as the teams use it, without restarting the phone
  limit 60 xcrun simctl launch "$udid" "$BUNDLE" -AppleLanguages "(fr)" -AppleLocale fr_DZ || { say "$label: launch failed"; return 0; }
  sleep 1.5
  limit 30 xcrun simctl io "$udid" screenshot "$OUT/$label-1-demarrage.png" || true
  sleep 14
  limit 30 xcrun simctl io "$udid" screenshot "$OUT/$label-2-page.png" || true
  sleep 10
  limit 30 xcrun simctl io "$udid" screenshot "$OUT/$label-3-apres-25s.png" || true
  echo "$name" > "$OUT/$label-name.txt"
  limit 60 xcrun simctl shutdown "$udid" || true
  say "$label: done"
}

shoot "$SMALL" petit
shoot "$MIDDLE" moyen
shoot "$BIG" grand
ls -la "$OUT"
