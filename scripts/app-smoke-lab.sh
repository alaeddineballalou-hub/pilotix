#!/usr/bin/env bash
# temporary (P3-07c): the real test's start with the real website, again and again
cd "$(dirname "$0")/.."
D=.staging/app-smoke; mkdir -p $D
sed -e '/^echo "== an API of the app gone/,$d' -e 's#^  if \[ "\$code" != 0 \] && \[ "\$code" != "\$CRASHED" \]; then timeout.*#  if [ "$code" != 0 ]; then bash scripts/app-smoke-diag.sh || true; fi#' -e 's#node scripts/app-smoke.mjs#for o in 1 2 3 4 5 6; do echo "open $o"; node scripts/lab.mjs; done#' scripts/app-smoke.sh > scripts/lab.sh
sed -e "s#^  step(\`\${EMAIL} logs in\`);#  console.log('SEEN after ' + (Date.now() - T0) + ' ms'); return;#" -e "s#^  openApp();\$#  globalThis.T0 = Date.now(); console.log(openApp().replace(/\\\\s+/g, ' '));#;" scripts/app-smoke.mjs > scripts/lab.mjs
node --check scripts/lab.mjs || exit 1
for i in $(seq 1 "$1"); do
  OUT_DIR=$PWD/$D/$i SMOKE_TRY=1 WAIT_MS=60000 timeout 600 bash scripts/lab.sh mobile/android/app/build/outputs/apk/debug/app-debug.apk 900000 > $D/$i.log 2>&1; code=$?
  R="$2.$i code=$code $(grep -hE '^open|SEEN|not seen|error' $D/$i.log | sed 's/SEEN after//' | cut -c1-200 | tr '\n' ' ')"
  echo "$R"; echo "$R" >> $D/all.txt
  if [ "$code" != 0 ]; then echo "::error title=RED $2.$i::$(cut -c1-230 $D/$i/diag.txt | head -c 55000 | sed 's/%/%25/g' | tr -d '\r' | awk '{printf "%s%%0A",$0}')"; fi
  for w in $(seq 1 30); do pgrep -f qemu-system >/dev/null || break; sleep 1; done
done
echo "::notice title=LAB $2::$(awk '{printf "%s%%0A",$0}' $D/all.txt)"
