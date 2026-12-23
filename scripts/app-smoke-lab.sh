#!/usr/bin/env bash
# temporary (P3-07c): the whole test, final script, on new emulators; then the old and new reset compared
cd "$(dirname "$0")/.."
D=.staging/app-smoke; mkdir -p $D
awk '{print} $0=="echo \"red, as it must be\""{print "[ -z \"$AB\" ] || bash scripts/app-smoke-ab.sh"}' scripts/app-smoke.sh > scripts/lab.sh
grep -q app-smoke-ab scripts/lab.sh || exit 1
enc() { sed 's/%/%25/g' | tr -d '\r' | awk '{printf "%s%%0A",$0}'; }
for i in $(seq 1 "$1"); do
  OUT_DIR=$PWD/$D/$i AB=$([ $i = 1 ] && echo 1) SMOKE_TRY=1 timeout 700 bash scripts/lab.sh mobile/android/app/build/outputs/apk/debug/app-debug.apk 900000 > $D/$i.log 2>&1; code=$?
  R="$2.$i code=$code $(grep -hE '^OK|^AB|^red, as|not seen|rror' $D/$i.log | cut -c1-300 | tr '\n' ' ')"
  echo "$R"; echo "$R" >> $D/all.txt
  if [ "$code" != 0 ]; then echo "::error title=RED $2.$i::$( { tail -25 $D/$i.log; echo ==; grep -aE 'com.pilotix.app|lmkd|lowmemory|tombstone|DEBUG  *:|libc  *:|webview.*(crash|died|kill)|Force stopping|Killing' $D/$i/logcat.txt | grep -avE 'PackageManager|notification_cancel' | cut -c1-230 | tail -130; } | enc)"; fi
  for w in $(seq 1 30); do pgrep -f qemu-system >/dev/null || break; sleep 1; done
done
echo "::notice title=LAB $2::$(enc < $D/all.txt)"
