#!/usr/bin/env bash
# The tries of scripts/app-build.sh (ledger CI-03), with a made-up Gradle: no Android, no network, a few seconds.
#   bash scripts/app-build-test.sh
set -uo pipefail
cd "$(dirname "$0")/.."
T=$(mktemp -d)
trap 'rm -rf "$T"' EXIT
cat > "$T/gradlew" <<'G'
#!/usr/bin/env bash
# try n prints $T/n (or the last one there is) and stops with its first line as code
n=$(($(cat "$T/count") + 1)); echo "$n" > "$T/count"; echo "$*" > "$T/args"
f="$T/$n"; [ -f "$f" ] || f="$T/last"
tail -n +2 "$f"; exit "$(head -1 "$f")"
G
chmod +x "$T/gradlew"
export T
bad=0
# check <what> <tries wanted> <code wanted>
check() {
  echo 0 > "$T/count"
  PAUSES='0 0 0' GRADLEW="$T/gradlew" bash scripts/app-build.sh > "$T/out" 2>&1
  local code=$? tries; tries=$(cat "$T/count")
  if [ "$tries" = "$2" ] && [ "$code" = "$3" ] && [ "$(cat "$T/args")" = 'assembleDebug --no-daemon' ]; then echo "ok   $1"
  else echo "FAIL $1: $tries tries (wanted $2), code $code (wanted $3)"; cat "$T/out"; bad=1; fi
  rm -f "$T"/[0-9]* "$T/last"
}
wrong() { printf '1\n%s\n\nFAILURE: Build failed with an exception.\n\n* What went wrong:\n%s\n\n* Try:\n> Run with --info\n\nBUILD FAILED in 1m\n' "${2:-> Task :app:preBuild}" "$1"; }
good() { printf '0\nBUILD SUCCESSFUL in 1m\n'; }
GET="Could not GET 'https://repo.maven.apache.org/maven2/org/jdom/jdom2/2.0.6/jdom2-2.0.6.pom'."

good > "$T/last"; check 'a good build: one try' 1 0
wrong "   > $GET Received status code 429 from server: Too Many Requests" > "$T/1"; good > "$T/last"; check 'refused (429), then good' 2 0
wrong "   > $GET Received status code 503 from server: Service Unavailable" > "$T/1"; wrong '   > Read timed out' > "$T/2"; good > "$T/last"; check 'refused (503), no answer, then good' 3 0
printf '1\nDownloading https://services.gradle.org/distributions/gradle-8.14.3-all.zip\nException in thread "main" java.io.IOException: Server returned HTTP response code: 429 for URL: https://services.gradle.org/x.zip\n' > "$T/1"; good > "$T/last"; check 'Gradle itself refused, then good' 2 0
wrong "   > $GET Received status code 429 from server: Too Many Requests" > "$T/last"; check 'always refused: 4 tries, red' 4 1
grep -q 'still refused after 4 tries' "$T/out" || { echo 'FAIL the last words do not say it was refused'; bad=1; }
wrong 'Execution failed for task :app:compileDebugJavaWithJavac. > Compilation failed; see the compiler error output for details.' > "$T/last"; check 'code that does not compile: one try, red' 1 1
wrong 'Execution failed for task :app:processDebugResources. > Android resource linking failed' "$GET Received status code 429 from server: Too Many Requests" > "$T/last"; check 'refused higher in the log, stopped by the code: one try, red' 1 1
wrong '   > Could not find org.jdom:jdom2:9.9.9.' > "$T/last"; check 'a library that does not exist: one try, red' 1 1
wrong "   > $GET Received status code 403 from server: Forbidden" > "$T/last"; check 'forbidden (403): one try, red' 1 1
wrong "   > $GET Received status code 429 from server: Too Many Requests" > "$T/1"; wrong 'Compilation failed' > "$T/last"; check 'refused, then code that does not compile: stops there' 2 1
printf '1\nFAILURE: Build completed with 2 failures.\n\n1: Task failed with an exception.\n-----------\n* What went wrong:\nExecution failed for task :app:compileDebugJavaWithJavac.\n> Compilation failed\n\n* Try:\n> x\n\n2: Task failed with an exception.\n-----------\n* What went wrong:\n%s Received status code 429 from server: Too Many Requests\n\n* Try:\n> x\n' "$GET" > "$T/last"; check 'a refusal beside code that does not compile: one try, red' 1 1
wrong "   > Could not find org.jdom:jdom2:9.9.9.
   > $GET Received status code 429 from server: Too Many Requests" > "$T/last"; check 'a refusal beside a library that does not exist: one try, red' 1 1
for no in 'repo.maven.apache.org: Name or service not known' 'repo.maven.apache.org: Temporary failure in name resolution' 'java.net.UnknownHostException: repo.maven.apache.org' 'Premature end of Content-Length delimited message body'; do
  wrong "   > $no" > "$T/1"; good > "$T/last"; check "no answer ($no), then good" 2 0
done

# the pauses the workflow gets, and that they are really waited (a made-up sleep writes them down)
mkdir "$T/bin"; printf '#!/usr/bin/env bash\necho "$1" >> "$T/slept"\n' > "$T/bin/sleep"; chmod +x "$T/bin/sleep"
echo 0 > "$T/count"; wrong "   > $GET Received status code 429 from server: Too Many Requests" > "$T/last"
PATH="$T/bin:$PATH" GRADLEW="$T/gradlew" bash scripts/app-build.sh > "$T/out" 2>&1
if [ "$(paste -sd' ' "$T/slept")" = '60 180 300' ]; then echo 'ok   the pauses: 60, 180, 300 s'; else echo "FAIL the pauses: $(cat "$T/slept")"; bad=1; fi
exit $bad
