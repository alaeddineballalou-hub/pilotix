#!/usr/bin/env bash
# The app people really have (ledger R-07c, docs/old-apps.md): takes the app of the download page and says whether
# « Android smoke test » must try it too. Used by .github/workflows/app-smoke.yml, before scripts/app-smoke.sh.
#
#   bash scripts/app-published.sh <where to put the apk>       (FORCE=true: try it even when its code is this version's)
#
# Writes to $GITHUB_OUTPUT (or the screen): try=yes|no, build=<its number>, plugins=<the app's plugins it knows>.
# Read only: the download page and its git tag are public, no key is used, nothing is published.
# The page is being replaced (mobile.yml, a few seconds) or GitHub does not answer: asked again, then red. Never a silent « no ».
set -euo pipefail
cd "$(dirname "$0")/.."
APK=${1:?where to put the apk}
PAGE=${PAGE_URL:-https://github.com/alaeddineballalou-hub/pilotix/releases/download/app-test}
REPO=${REPO_URL:-https://github.com/alaeddineballalou-hub/pilotix}
PAUSE=${PAUSE:-20}
CARD=$(mktemp)
trap 'rm -f "$CARD"' EXIT
field() { node -e 'const v = JSON.parse(require("fs").readFileSync(0, "utf8"))[process.argv[1]]; console.log(v ?? "")' "$1" < "$CARD"; }

# the card, the app and the tag must be the same publication
take() {
  curl -fLsS --max-time 60 "$PAGE/app-version.json" -o "$CARD" || return 1
  BUILD=$(field build) && SHORT=$(field sha) && SIZE=$(field size) || return 1
  [[ "$BUILD" =~ ^[1-9][0-9]*$ && "$SHORT" =~ ^[0-9a-f]{7,40}$ ]] || { echo "the version card is not readable"; return 1; }
  git fetch -q --no-tags --depth 1 "$REPO" refs/tags/app-test || return 1
  SHA=$(git rev-parse 'FETCH_HEAD^{commit}') || return 1
  [[ "$SHA" == "$SHORT"* ]] || { echo "the card says $SHORT, the download page's tag is ${SHA::9}"; return 1; }
  curl -fLsS --max-time 180 "$PAGE/pilotix-test.apk" -o "$APK" || return 1
  [ "$(wc -c < "$APK" | tr -d ' ')" = "$SIZE" ] || { echo "the app has not the size its card says"; return 1; }
}
for i in 1 2 3 4 5; do
  if take; then break; fi
  if [ "$i" = 5 ]; then echo "::error::the app of the download page could not be taken: the app people have was not tried"; exit 1; fi
  sleep "$PAUSE"
done

# git diff: 0 = the same, 1 = different, anything else = it could not compare
same=0
git diff --quiet "$SHA" HEAD -- mobile ':(exclude,glob)mobile/**/*.md' || same=$?
case "$same" in 0 | 1) ;; *) echo "::error::the app's code could not be compared"; exit 1 ;; esac

# the plugins that app knows, from its own code: one added later is not asked of it
PLUGINS=$(git grep -h -A3 '@CapacitorPlugin(' "$SHA" -- mobile/android/app/src/main/java | grep -oE '\bname = "[A-Za-z]+"' | cut -d'"' -f2 | sort -u | paste -sd' ' -) || true
# every plugin of its code, or red: one whose name is not read would silently not be asked
MADE=$({ git grep -h '^ *@CapacitorPlugin\b' "$SHA" -- mobile/android/app/src/main/java || true; } | wc -l | tr -d ' ')
[ "$MADE" -gt 0 ] && [ "$(wc -w <<< "$PLUGINS" | tr -d ' ')" = "$MADE" ] || { echo "::error::the published app has $MADE plugins, names read: ${PLUGINS:-none}"; exit 1; }

TRY=yes
if [ "$same" = 0 ] && [ "${FORCE:-}" != true ]; then TRY=no; fi
if [ "$same" = 0 ]; then WHAT="the same code as this version's app"; else WHAT="another code than this version's app"; fi
echo "the app people have: build $BUILD (${SHA::9}), $WHAT, plugins: $PLUGINS → tried: $TRY"
printf 'try=%s\nbuild=%s\nplugins=%s\n' "$TRY" "$BUILD" "$PLUGINS" >> "${GITHUB_OUTPUT:-/dev/stdout}"
