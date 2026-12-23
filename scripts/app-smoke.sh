#!/usr/bin/env bash
# Android smoke test (ledger P3-07): the real Pilotix app, unchanged, on Android's emulator, against the test server that
# already runs on API_PORT (the demo shop) and the website in apps/web/dist. Workflow: .github/workflows/app-smoke.yml.
#
#   bash scripts/app-smoke.sh <the app's apk> <its build number>       (Linux with KVM and the Android SDK)
#
# Run a second time with the app of the download page (scripts/app-published.sh, R-07c) when its code is another one.
#
# The app opens https://pilotix.online and nothing else. Inside this throw-away emulator only, that name is this computer
# (the emulator's hosts file) and a certificate made for this run is trusted. When the emulator does not see it so, the
# test stops before the app is opened: it never reaches the live site.
#
# The emulator's old graphics (-gpu swiftshader_indirect) crash by themselves on GitHub, in versions 35, 36 and 37: with
# 37.3.10, 4 emulators of 5 within 8 journeys, none of 5 with swangle_indirect (measured 23 Dec 2026, P3-07b): keep swangle_indirect.
# Should the emulator still crash (a segmentation fault of its own): then, and only then, the
# whole test starts again once with a new emulator, with a warning on the run's page. A red with the emulator alive is red.
set -euo pipefail
cd "$(dirname "$0")/.."
CRASHED=75
if [ -z "${SMOKE_TRY:-}" ]; then
  code=0
  SMOKE_TRY=1 bash scripts/app-smoke.sh "$@" || code=$?
  if [ "$code" = "$CRASHED" ]; then
    echo "::warning::the Android emulator crashed by itself: one new try"
    code=0
    SMOKE_TRY=2 bash scripts/app-smoke.sh "$@" || code=$?
  fi
  exit "$code"
fi
APK=${1:?the apk}
export APP_BUILD=${2:?its build number}
export PATH="$ANDROID_HOME/platform-tools:$ANDROID_HOME/emulator:$PATH"
export ANDROID_AVD_HOME="$HOME/.android/avd"
T=$(mktemp -d)
export CERT_DIR="$T" OUT_DIR="${OUT_DIR:-$PWD/.staging/app-smoke}"
mkdir -p "$OUT_DIR" "$ANDROID_AVD_HOME"
IMAGE='system-images;android-33;google_apis;x86_64' # Android 13: the last one that reads its trusted certificates from /system
LOG="$OUT_DIR/emulator.log"

echo "== a certificate for this run"
openssl req -x509 -newkey rsa:2048 -nodes -days 2 -subj '/CN=Pilotix smoke test' -keyout "$T/ca.key" -out "$T/ca.pem" 2>/dev/null
openssl req -newkey rsa:2048 -nodes -subj '/CN=pilotix.online' -keyout "$T/site.key" -out "$T/site.csr" 2>/dev/null
printf 'subjectAltName=DNS:pilotix.online,DNS:direct.pilotix.online\nextendedKeyUsage=serverAuth\n' > "$T/ext"
openssl x509 -req -in "$T/site.csr" -CA "$T/ca.pem" -CAkey "$T/ca.key" -CAcreateserial -days 2 -extfile "$T/ext" -out "$T/site.pem" 2>/dev/null
CA="$(openssl x509 -subject_hash_old -noout -in "$T/ca.pem").0"

echo "== the emulator"
SDK="$ANDROID_HOME/cmdline-tools/latest/bin"
yes 2>/dev/null | "$SDK/sdkmanager" --licenses >/dev/null || true
"$SDK/sdkmanager" 'platform-tools' 'emulator' "$IMAGE" >/dev/null
echo no | "$SDK/avdmanager" create avd -n smoke -k "$IMAGE" --device pixel_5 --force >/dev/null
ulimit -c 0 # no core file: while it was written, a crashed emulator still looked alive and the test said red (P3-07b)
"$ANDROID_HOME/emulator/emulator" -avd smoke -no-window -noaudio -no-boot-anim -gpu swangle_indirect -no-snapshot -memory 3072 >"$LOG" 2>&1 &
EMU=$!
finish() {
  local code=$?
  # a red while it is dying: give it a few seconds to be dead, so that a crash is never taken for a red of the app (P3-07b)
  if [ "$code" != 0 ]; then for i in $(seq 1 10); do kill -0 "$EMU" 2>/dev/null || break; sleep 1; done; fi
  if [ "$code" != 0 ] && ! kill -0 "$EMU" 2>/dev/null; then echo "the emulator is dead"; tail -5 "$LOG"; code=$CRASHED; fi
  # the phone's own log, kept with the run's files: why the app did not answer
  if [ "$code" != 0 ] && [ "$code" != "$CRASHED" ]; then
    timeout 30 adb logcat -b all -d > "$OUT_DIR/logcat.txt" 2>/dev/null || true
    # and on the run's page: is the app there, is its screen, when did it start, what ended it (P3-07c)
    echo "the app's process: $(timeout 10 adb shell pidof com.pilotix.app 2>/dev/null || echo none)"
    timeout 20 adb shell dumpsys activity activities 2>/dev/null | grep -m1 topResumedActivity || true
    grep -aE 'am_(proc_start|proc_died|kill|crash|anr).*com\.pilotix\.app|FATAL EXCEPTION|Fatal signal' "$OUT_DIR/logcat.txt" | cut -c1-220 | tail -10 || true
  fi
  adb emu kill >/dev/null 2>&1 || true
  # really gone, so that a second run (the published app, R-07c) never talks to this one
  for i in $(seq 1 30); do kill -0 "$EMU" 2>/dev/null || break; sleep 1; done
  kill -9 "$EMU" 2>/dev/null || true
  rm -rf "$T"
  exit "$code"
}
trap finish EXIT
booted() { [ "$(adb shell getprop sys.boot_completed 2>/dev/null | tr -d '\r')" = 1 ]; }
for i in $(seq 1 120); do
  if booted; then echo "started in about $((i * 5)) s"; break; fi
  if ! kill -0 "$EMU" 2>/dev/null; then echo "::error::the Android emulator stopped by itself"; tail -40 "$LOG"; exit 1; fi
  sleep 5
done
booted || { echo "::error::the Android emulator did not start in 10 minutes"; tail -60 "$LOG"; exit 1; }
for i in $(seq 1 30); do adb shell pm path android >/dev/null 2>&1 && break; sleep 2; done

echo "== in this emulator, pilotix.online is this computer"
adb root >/dev/null; sleep 3; adb wait-for-device
printf '127.0.0.1 localhost\n::1 ip6-localhost\n10.0.2.2 pilotix.online direct.pilotix.online\n' > "$T/hosts"
adb push "$T/hosts" /data/local/tmp/hosts >/dev/null
adb push "$T/ca.pem" "/data/local/tmp/$CA" >/dev/null
cat > "$T/road.sh" <<EOF
set -e
C=/system/etc/security/cacerts
D=/data/local/tmp
mkdir -p \$D/ca
cp \$C/* \$D/$CA \$D/ca/
mount -t tmpfs tmpfs \$C
cp \$D/ca/* \$C/
chmod 755 \$C
chmod 644 \$C/* \$D/hosts
chcon u:object_r:system_file:s0 \$C \$C/* \$D/hosts
mount -o bind \$D/hosts /system/etc/hosts
echo "trusted certificates: \$(ls \$C | wc -l)"
EOF
adb push "$T/road.sh" /data/local/tmp/road.sh >/dev/null
# in the first process's view of the files, the one every app starts from
adb shell nsenter -t 1 -m sh /data/local/tmp/road.sh
# the network comes up a little after the start; any other address than 10.0.2.2 stops the test at once
for h in pilotix.online direct.pilotix.online; do
  SEEN=''
  for i in $(seq 1 45); do
    SEEN=$(adb shell "ping -c 1 -W 2 $h" 2>&1 | head -1 | tr -d '\r' || true)
    case "$SEEN" in PING*) break ;; esac
    sleep 2
  done
  case "$SEEN" in *"(10.0.2.2)"*) echo "$h → 10.0.2.2" ;; *) echo "::error::the emulator would open the real $h: stopped ($SEEN)"; exit 1 ;; esac
done

# Google Play services starts itself again now and then on a new phone (probably its own updates). Android then closes every app that
# had asked its fonts provider for something, this one too (seen in the phone's log, P3-07c: « depends on provider …
# FontsProvider in dying proc »): its page is gone with nothing wrong in Pilotix. In this emulator that provider is off, the
# rest of Play services stays. Not tried here, then: Google's downloaded fonts and emoji, and that closing by Android,
# which can happen on a real phone too.
FONTS=com.google.android.gms/.fonts.provider.FontsProvider
adb shell pm disable "$FONTS" | grep -q 'new state: disabled' || { echo "::error::the fonts provider of Google Play services is still on"; exit 1; }

echo "== the app"
adb install "$APK"
node scripts/app-smoke.mjs

echo "== an API of the app gone on purpose: the test must be red"
if BREAK=/api/auth/login WAIT_MS=25000 node scripts/app-smoke.mjs > "$OUT_DIR/broken.log" 2>&1; then
  cat "$OUT_DIR/broken.log"; echo "::error::the login API was taken away and the smoke test stayed green"; exit 1
fi
if ! grep -q 'not seen in 25 s: Accueil or the Confirmation list' "$OUT_DIR/broken.log"; then
  sed 's/::error:://' "$OUT_DIR/broken.log"; echo "::error::red for another reason than the missing API"; exit 1
fi
if ! grep -qx 'POST /api/auth/login 404' "$OUT_DIR/broken-asked.txt"; then
  echo "::error::the app never asked the API that was taken away"; exit 1
fi
echo "red, as it must be"
