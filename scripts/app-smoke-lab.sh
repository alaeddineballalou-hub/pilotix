#!/usr/bin/env bash
# temporary (P3-07c)
cd "$(dirname "$0")/.."
D=$PWD/.staging/app-smoke; mkdir -p $D
sed -e '/^node scripts\/app-smoke.mjs/,$d' scripts/app-smoke.sh > scripts/lab.sh; echo 'bash scripts/app-smoke-ab.sh' >> scripts/lab.sh
OUT_DIR=$D SMOKE_TRY=1 bash scripts/lab.sh mobile/android/app/build/outputs/apk/debug/app-debug.apk 900000 > $D/1.log 2>&1
echo "::notice title=LAB $2::code=$? $(sed -n '/^Success/,$p' $D/1.log | head -c 50000 | sed 's/%/%25/g' | tr -d '\r' | awk '{printf "%s%%0A",$0}')"
