#!/usr/bin/env bash
# temporary (P3-07c): the old and the new way to make the app new, then opened at once, 15 times each on a busy phone
A=com.pilotix.app
cat > /tmp/ab.sh <<EOF
for b in 1 2 3 4; do (while true; do :; done) & done
old=0; new=0
for i in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15; do
  pm clear $A >/dev/null; pm grant $A android.permission.POST_NOTIFICATIONS; am start -W -n $A/.MainActivity >/dev/null 2>&1; sleep 4
  dumpsys activity activities | grep -q "ActivityRecord.*$A/.MainActivity" || old=\$((old+1))
  am force-stop $A && while pidof $A >/dev/null; do sleep 0.2; done && find /data/user/0/$A /data/user_de/0/$A -mindepth 1 -delete || echo "AB: reset failed"; pm grant $A android.permission.POST_NOTIFICATIONS
  am start -W -n $A/.MainActivity >/dev/null 2>&1; sleep 4
  dumpsys activity activities | grep -q "ActivityRecord.*$A/.MainActivity" || new=\$((new+1))
done
echo "AB app gone: old way \$old of 15, new way \$new of 15"
kill \$(jobs -p)
EOF
adb push /tmp/ab.sh /data/local/tmp/ab.sh >/dev/null; timeout 420 adb shell sh /data/local/tmp/ab.sh
