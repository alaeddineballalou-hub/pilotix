#!/usr/bin/env bash
# temporary (P3-07c): Play services stopped 3 s after each opening; provider on (5 openings), then off (12)
A=com.pilotix.app; P=com.google.android.gms/.fonts.provider.FontsProvider
cat > /tmp/ab.sh <<EOF
one() {
  am force-stop $A && while pidof $A >/dev/null; do sleep 0.2; done; pm grant $A android.permission.POST_NOTIFICATIONS
  logcat -b all -c; am start -W -n $A/.MainActivity >/dev/null 2>&1; sleep 3
  a=\$(pidof $A); g=\$(pidof com.google.android.gms.persistent); [ -n "\$g" ] || nog=\$((nog+1)); kill -9 \$g; sleep 3
  if [ -z "\$a" ] || [ "\$(pidof $A)" != "\$a" ]; then gone=\$((gone+1)); logcat -b events -d | grep -E "am_kill.*$A," | cut -c1-200 | tail -1; for w in 1 2 3; do sleep 4; echo "  after: pid=\$(pidof $A) page-socket=\$(grep -c webview_devtools_remote /proc/net/unix) screen=\$(dumpsys activity activities | grep topResumed | grep -c $A)"; done; fi
}
pm enable $P; gone=0; nog=0; for i in 1 2 3 4 5; do one; done; echo "AB provider on: gone \$gone of 5 (Play services not there: \$nog)"
pm disable $P; gone=0; nog=0; for i in 1 2 3 4 5 6 7 8 9 10 11 12; do one; done; echo "AB provider off: gone \$gone of 12 (Play services not there: \$nog)"
echo "AB still off: \$(dumpsys package com.google.android.gms | grep -c 'fonts.provider.FontsProvider\$')"
EOF
adb push /tmp/ab.sh /data/local/tmp/ab.sh >/dev/null; timeout 300 adb shell sh /data/local/tmp/ab.sh
