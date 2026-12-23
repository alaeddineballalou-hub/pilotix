#!/usr/bin/env bash
# temporary (P3-07c): the real test's start with the real website, again and again
cd "$(dirname "$0")/.."
D=.staging/app-smoke; mkdir -p $D
sed -e 's#^  if \[ "\$code" != 0 \] && \[ "\$code" != "\$CRASHED" \]; then timeout.*#  if [ "$code" != 0 ]; then bash scripts/app-smoke-diag.sh || true; elif [ -n "$AB" ]; then bash scripts/app-smoke-ab.sh; fi#' scripts/app-smoke.sh > scripts/lab.sh
grep -q app-smoke-diag scripts/lab.sh || exit 1
for i in $(seq 1 "$1"); do
  OUT_DIR=$PWD/$D/$i AB=$([ $i = 1 ] && echo 1) SMOKE_TRY=1 timeout 900 bash scripts/lab.sh mobile/android/app/build/outputs/apk/debug/app-debug.apk 900000 > $D/$i.log 2>&1; code=$?
  R="$2.$i code=$code $(grep -hE '^OK|^AB|^red, as|not seen|rror' $D/$i.log | cut -c1-300 | tr '\n' ' ')"
  echo "$R"; echo "$R" >> $D/all.txt
  if [ "$code" != 0 ]; then echo "::error title=RED $2.$i::$(tail -12 $D/$i.log; cut -c1-230 $D/$i/diag.txt | head -c 55000 | sed 's/%/%25/g' | tr -d '\r' | awk '{printf "%s%%0A",$0}')"; fi
  for w in $(seq 1 30); do pgrep -f qemu-system >/dev/null || break; sleep 1; done
done
echo "::notice title=LAB $2::$(awk '{printf "%s%%0A",$0}' $D/all.txt)"
