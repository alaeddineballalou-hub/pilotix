#!/usr/bin/env bash
# temporary (P3-07c): kill-* = the cause provoked; storm-* = whole journeys, Play services stopped every 12 s; plain-* = whole journeys
cd "$(dirname "$0")/.."
echo
D=$PWD/.staging/app-smoke; mkdir -p $D; APK=mobile/android/app/build/outputs/apk/debug/app-debug.apk
say() { echo "::notice title=LAB $1::$(head -c 3600 | sed 's/%/%25/g' | tr -d '\r' | awk '{printf "%s%%0A",$0}')"; }
case "$2" in
kill-*)
  sed -e '/^node scripts\/app-smoke.mjs/,$d' scripts/app-smoke.sh > scripts/lab.sh; echo 'bash scripts/app-smoke-ab.sh' >> scripts/lab.sh
  OUT_DIR=$D SMOKE_TRY=1 bash scripts/lab.sh $APK 900000 > $D/1.log 2>&1; { echo "code=$?"; sed -n '/^Success/,$p' $D/1.log; } | say "$2" ;;
*)
  for i in $(seq 1 "$1"); do
    K=''
    if [[ $2 = storm-* ]]; then (while sleep 12; do "$ANDROID_HOME/platform-tools/adb" shell 'pidof com.pilotix.app >/dev/null && kill -9 $(pidof com.google.android.gms.persistent) && echo killed' 2>/dev/null; done > $D/kills-$i.txt) & K=$!; fi
    OUT_DIR=$D/$i SMOKE_TRY=1 timeout 600 bash scripts/app-smoke.sh $APK 900000 > $D/$i.log 2>&1; code=$?
    [ -z "$K" ] || kill $K
    { echo "$2.$i code=$code kills=$(grep -c killed $D/kills-$i.txt 2>/dev/null)"; if [ $code = 0 ]; then grep -hE '^OK|^red, as' $D/$i.log; else tail -14 $D/$i.log | cut -c1-230; fi; } >> $D/all.txt
    for w in $(seq 1 30); do pgrep -f qemu-system >/dev/null || break; sleep 1; done
  done
  say "$2" < $D/all.txt ;;
esac
