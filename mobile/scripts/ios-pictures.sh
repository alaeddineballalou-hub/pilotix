#!/usr/bin/env bash
# Pictures of the Pilotix iPhone app on a small, a middle and a big iPhone (simulators on GitHub's online Mac: no Apple
# account needed). For each one: the start screen, then Pilotix's first page, in French, with a clean top bar (9:41,
# full battery), so the owner sees the pages sit between the top bar (clock, notch) and the home bar.
#   bash scripts/ios-pictures.sh <App.app built for the simulator> <folder for the pictures>
set -euo pipefail
APP="$1"
OUT="$2"
BUNDLE=com.pilotix.app
mkdir -p "$OUT"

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
  [ -n "$udid" ] || { echo "no simulator for $label"; return 0; }
  local name
  name=$(echo "$LIST" | jq -r --arg u "$udid" '[.devices[][] | select(.udid == $u)][0].name')
  echo "== $label: $name"
  xcrun simctl boot "$udid" 2>/dev/null || true
  xcrun simctl bootstatus "$udid" -b >/dev/null
  # the phone in French (Algeria), as the teams use it; read by apps launched after a restart
  xcrun simctl spawn "$udid" defaults write -g AppleLanguages -array fr
  xcrun simctl spawn "$udid" defaults write -g AppleLocale -string fr_DZ
  xcrun simctl shutdown "$udid"
  xcrun simctl boot "$udid"
  xcrun simctl bootstatus "$udid" -b >/dev/null
  xcrun simctl status_bar "$udid" override --time "9:41" --dataNetwork wifi --wifiMode active --wifiBars 3 \
    --cellularMode active --cellularBars 4 --batteryState charged --batteryLevel 100 || true
  xcrun simctl install "$udid" "$APP"
  xcrun simctl launch "$udid" "$BUNDLE"
  sleep 1.5
  xcrun simctl io "$udid" screenshot "$OUT/$label-1-demarrage.png"
  sleep 14
  xcrun simctl io "$udid" screenshot "$OUT/$label-2-page.png"
  sleep 10
  xcrun simctl io "$udid" screenshot "$OUT/$label-3-apres-25s.png"
  echo "$name" > "$OUT/$label-name.txt"
  xcrun simctl shutdown "$udid" || true
}

shoot "$SMALL" petit
shoot "$MIDDLE" moyen
shoot "$BIG" grand
ls -la "$OUT"
