#!/usr/bin/env bash
# temporary (P3-07c): the real test's start, again and again on new emulators; what the phone says when its page is not there
cd "$(dirname "$0")/.."
D=.staging/app-smoke; mkdir -p $D
sed -e '/^echo "== an API of the app gone/,$d' -e 's#^  if \[ "\$code" != 0 \] && \[ "\$code" != "\$CRASHED" \]; then timeout.*#  if [ "$code" != 0 ]; then bash scripts/app-smoke-diag.sh || true; fi#' -e 's#node scripts/app-smoke.mjs#node scripts/lab.mjs#' scripts/app-smoke.sh > scripts/lab.sh
sed -e "s#^  step(\`\${EMAIL} logs in\`);#  console.log('SEEN after ' + (Date.now() - T0) + ' ms'); return;#" -e "s#^  openApp();\$#  globalThis.T0 = Date.now(); console.log(openApp().replace(/\\\\s+/g, ' '));#;" -e "s#() => location.origin === 'https://pilotix.online' .*#() => true);#" scripts/app-smoke.mjs > scripts/lab.mjs
node --check scripts/lab.mjs || exit 1
grep -n 'T0\|=> true' scripts/lab.mjs; grep -n 'diag\|lab.mjs' scripts/lab.sh
for i in $(seq 1 "$1"); do
  OUT_DIR=$PWD/$D/$i SMOKE_TRY=1 WAIT_MS=60000 timeout 420 bash scripts/lab.sh mobile/android/app/build/outputs/apk/debug/app-debug.apk 900000 > $D/$i.log 2>&1; code=$?
  R="$2.$i code=$code $(grep -hE 'SEEN|not seen|Status|started in|error' $D/$i.log | cut -c1-260 | tr '\n' '|')"
  echo "$R"; echo "$R" >> $D/all.txt
  if [ "$code" != 0 ]; then echo "::error title=RED $2.$i::$(cat $D/$i/diag.txt | cut -c1-230 | head -c 55000 | sed 's/%/%25/g' | tr -d '\r' | awk '{printf "%s%%0A",$0}')"; fi
  sleep 5
done
echo "::notice title=LAB $2::$(awk '{printf "%s%%0A",$0}' $D/all.txt)"
