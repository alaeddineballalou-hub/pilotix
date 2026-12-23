#!/usr/bin/env bash
# temporary (P3-07c)
A=com.pilotix.app; F="$OUT_DIR/diag.txt"
{
  P=$(adb shell pidof $A | tr -d '\r'); echo "pid: $P"
  echo "== sockets"; adb shell 'cat /proc/net/unix | grep -i devtools'
  echo "== ps"; adb shell "ps -A -o PID,PPID,ETIME,S,NAME | grep -iE 'pilotix|webview|gms|anr'"
  echo "== focus"; adb shell "dumpsys window | grep -E 'mCurrentFocus|mFocusedApp'; dumpsys activity activities | grep -E 'ResumedActivity|state=' | head -12"
  echo "== events"; adb logcat -b events -d | grep -E 'pilotix' | tail -45
  echo "== log"; adb logcat -d > "$OUT_DIR/logcat.txt"
  grep -E "pilotix|WebView|chromium|ANR|cr_|Capacitor|WindowManager: |$(echo $P | cut -d' ' -f1) " "$OUT_DIR/logcat.txt" | grep -v 'adbd' | cut -c1-210 | head -170
  echo "== main thread"; adb shell "kill -3 $P; sleep 4; cat \$(ls -t /data/anr/* | head -1)" | tr -d '\r' | awk '/"main"/{p=1} p{print; if(++n>45) exit}'
  echo "== opened once more"; adb shell am start -W -n $A/.MainActivity; sleep 8; adb shell 'cat /proc/net/unix | grep -i devtools'
} > "$F" 2>&1
