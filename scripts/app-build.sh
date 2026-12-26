#!/usr/bin/env bash
# Builds the test app of « Android smoke test » (.github/workflows/app-smoke.yml; ledger CI-03). When the place its
# libraries come from refuses a download (429 « Too Many Requests », 408, 5xx, or no answer), the build is tried again
# after a pause: Gradle keeps what it already took, so each try asks for less. Any other failure (code that does not
# compile, a library that does not exist: 404) stops at once, on its first try, with Gradle's own answer.
#
#   bash scripts/app-build.sh        (after `npm ci` and `npx cap sync android` in mobile/)
#
# PAUSES: seconds before each new try. GRADLEW: the build's command, another one in scripts/app-build-test.sh.
# Rollback: put `./gradlew assembleDebug --no-daemon` back in the workflow.
set -uo pipefail
cd "$(dirname "$0")/../mobile/android" || exit 1
read -ra WAITS <<< "${PAUSES-60 180 300}"
LOG=$(mktemp)
trap 'rm -f "$LOG"' EXIT

# only the reason Gradle gives for stopping (or the wrapper's, which takes Gradle itself): a download refused then
# found elsewhere, higher in the log, is not the reason. A real error beside a refusal is a real error: no new try
refused() {
  local why
  why=$(sed -n '/^\* What went wrong:/,/^\* Try:/p; /^Exception in thread "main"/,$p' "$LOG")
  if grep -qE 'Compilation (failed|error)|Could not find ' <<< "$why"; then return 1; fi
  grep -qE \
    -e 'Received status code (408|429|5[0-9][0-9]) from server' \
    -e 'Server returned HTTP response code: (408|429|5[0-9][0-9]) for URL' \
    -e '(Read|[Cc]onnect(ion)?) timed out|Connection (reset|refused)|Remote host terminated the handshake' \
    -e 'Temporary failure in name resolution|Name or service not known|UnknownHostException' \
    -e 'Premature end of Content-Length|Downloading from .* failed: timeout' <<< "$why"
}

for ((n = 0; ; n++)); do
  "${GRADLEW:-./gradlew}" assembleDebug --no-daemon 2>&1 | tee "$LOG"
  code=${PIPESTATUS[0]}
  [ "$code" = 0 ] && exit 0
  refused || exit "$code"
  if [ "$n" -ge "${#WAITS[@]}" ]; then echo "a download was still refused after $((n + 1)) tries: not a fault of this version"; exit "$code"; fi
  echo "try $((n + 1)): a download was refused; the build is tried again in ${WAITS[n]} s"
  sleep "${WAITS[n]}"
done
