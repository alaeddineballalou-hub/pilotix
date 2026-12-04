#!/bin/sh
# S-15e2: the site's source maps out of what it serves. Moves every *.map of the built site (<dist>) to <maps> (same
# paths), then stops (exit 1) if a map file, or a « //# sourceMappingURL= » line pointing to one, is still in the site.
# deploy/web.Dockerfile runs it; scripts/sourcemap-test.mjs checks it.
#   sh scripts/private-maps.sh apps/web/dist /maps
set -eu
dist="$1"
maps="$2"
mkdir -p "$maps"
cd "$dist"
find . -name '*.map' -type f | while read -r f; do
  mkdir -p "$maps/$(dirname "$f")"
  mv "$f" "$maps/$f"
done
if [ -n "$(find . -name '*.map')" ]; then
  echo "private-maps: a source map is still in the site" >&2
  exit 1
fi
if grep -rlE '^(//|/\*)[#@] sourceMappingURL=' --include='*.js' --include='*.mjs' --include='*.css' . >&2; then
  echo "private-maps: the files above still point to a source map" >&2
  exit 1
fi
echo "private-maps: $(find "$maps" -name '*.map' -type f | wc -l | tr -d ' ') map(s) kept out of the site"
