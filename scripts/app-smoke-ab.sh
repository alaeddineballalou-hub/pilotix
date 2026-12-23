#!/usr/bin/env bash
# temporary (P3-07c): the new reset only, 40 openings on a busy phone; what the phone says each time the app is gone
A=com.pilotix.app
cat > /tmp/ab.sh <<EOF
for b in 1 2 3 4; do (while true; do :; done) & done
gone=0
for i in \$(seq 1 40); do
  am force-stop $A && while pidof $A >/dev/null; do sleep 0.2; done && find /data/user/0/$A /data/user_de/0/$A -mindepth 1 -delete >/dev/null; pm grant $A android.permission.POST_NOTIFICATIONS
  logcat -b all -c; am start -W -n $A/.MainActivity >/dev/null 2>&1; sleep 4
  dumpsys activity activities > /data/local/tmp/d 2>&1
  if ! grep -q "ActivityRecord.*$A/.MainActivity" /data/local/tmp/d; then
    gone=\$((gone+1)); echo "GONE at \$i pid=\$(pidof $A) dump=\$(wc -l < /data/local/tmp/d) \$(head -c 150 /data/local/tmp/d | tr '\n' ' ')"
    logcat -b all -d | grep -E '$A|FATAL|Fatal signal|lmkd|lowmemory|DEBUG  *:|AndroidRuntime|libc  *:' | grep -vE 'PackageManager|notification_cancel|dex2oat|am_pss' | grep -E "am_|wm_|FATAL|Fatal|lmkd|lowmemory|died|Kill|Force|AndroidRuntime" | cut -c1-190 | tail -14
  fi
done
echo "AB new way gone \$gone of 40"
kill \$(jobs -p)
EOF
adb push /tmp/ab.sh /data/local/tmp/ab.sh >/dev/null; timeout 400 adb shell sh /data/local/tmp/ab.sh
