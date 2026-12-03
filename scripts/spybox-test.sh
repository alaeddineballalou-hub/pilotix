#!/usr/bin/env bash
# AI Spy's browser box with the real images (.github/workflows/spybox.yml; deploy/docker-compose.yml › spybrowser,
# spyreader, spyguard): the box has no road of its own (no internet, no database, no Redis, not the server, no address
# of this machine) and its guard is shut between reads; then one real read of a public page by a stand-in for the server
# (its image, its network, its read-only socket folder), through the spy reader and the spy guard.
#   bash scripts/spybox-test.sh <env file> <a port this machine listens on, on all its addresses>
# (the three boxes and redis already started: --profile spy up -d)
set -euo pipefail
ENV_FILE="${1:?usage: spybox-test.sh <env file> <host port>}"
HOSTPORT="${2:?usage: spybox-test.sh <env file> <host port>}"
C="docker compose -f deploy/docker-compose.yml --env-file $ENV_FILE --profile spy"
fail() {
  echo "FAILED: $*"
  $C logs --no-color --tail 60 spyreader spyguard spybrowser || true
  exit 1
}
ipof() { docker inspect -f '{{range $n, $v := .NetworkSettings.Networks}}{{$v.IPAddress}} {{end}}' "$($C ps -q "$1")" | awk '{print $1}'; }

echo "== the box's Playwright server answers"
ok=0
for _ in $(seq 1 40); do
  if $C exec -T spybrowser node -e "require('http').get('http://127.0.0.1:3000/json',(r)=>process.exit(r.statusCode===200?0:1)).on('error',()=>process.exit(1))" 2>/dev/null; then ok=1; break; fi
  sleep 3
done
[ "$ok" = 1 ] || fail "the box's server never answered"
$C exec -T spybrowser sh -c 'id; node --version' | sed 's/^/    /'

echo "== this machine's side of the box's network (pxspy): no address at all (deploy/install.sh checks the same)"
ip -o addr show dev pxspy | sed 's/^/    /' || fail "no bridge named pxspy"
if ip -o addr show dev pxspy | grep -q inet; then fail "this machine has an address on the box's network"; fi
echo "    none (good)"
echo "== this machine refuses anything from the box's network (deploy/spybox-seal.sh), after a restart too"
sudo iptables -w -C INPUT -i pxspy -j DROP || fail "no IPv4 rule"
sudo ip6tables -w -C INPUT -i pxspy -j DROP || fail "no IPv6 rule"
systemctl is-enabled pilotix-spybox-seal.service | sed 's/^/    service: /'
echo "    IPv4 and IPv6 rules in place (good)"

# what a page's code would try from the box, as the box's own user: real neighbours by their addresses, this machine
REDIS_IP=$(ipof redis)
DEFAULT_GW=$(docker network inspect pilotix_default -f '{{range .IPAM.Config}}{{.Gateway}}{{end}}')
HOST_IP=$(hostname -I | awk '{print $1}')
SPY_GW=$(docker network inspect pilotix_spy -f '{{range .IPAM.Config}}{{.Gateway}}{{end}}')
echo "    redis $REDIS_IP · default network's gateway $DEFAULT_GW · this machine $HOST_IP · the box's network's gateway ${SPY_GW:-none}"
TARGETS="$REDIS_IP:6379 $DEFAULT_GW:$HOSTPORT 172.17.0.1:$HOSTPORT $HOST_IP:$HOSTPORT $HOST_IP:22 1.1.1.1:443 8.8.8.8:53"
# « isolated »: Docker gives the box's network no gateway at all (it shows « invalid IP »)
if [[ "$SPY_GW" =~ ^[0-9]+(\.[0-9]+){3}$ ]]; then TARGETS="$TARGETS $SPY_GW:$HOSTPORT $SPY_GW:22"; fi

SEAL=$(cat <<'JS'
const dns = require('dns'), net = require('net'), fs = require('fs');
const [mode, targets] = [process.argv[1], (process.argv[2] || '').split(' ').filter(Boolean)];
const bad = [];
const say = (s) => console.log('    ' + s);
const noName = (n) => new Promise((r) => dns.lookup(n, (e, a) => { if (e) say(`${n}: no such name here (good)`); else { say(`${n}: FOUND ${a}`); bad.push(n); } r(); }));
const noRoad = (t) => new Promise((r) => {
  const i = t.lastIndexOf(':'), s = net.connect({ host: t.slice(0, i), port: Number(t.slice(i + 1)) });
  const done = (m, ok) => { clearTimeout(w); s.destroy(); say(`${t}: ${m}${ok ? ' (good)' : ''}`); if (!ok) bad.push(t); r(); };
  const w = setTimeout(() => done('no answer', true), 4000);
  s.on('connect', () => done('CONNECTED', false));
  s.on('error', (e) => done(e.code, true));
});
// the guard: shut between reads, it answers 403 to anything
const shut = () => new Promise((r) => {
  const s = net.connect({ host: 'spyguard', port: 3128 }, () => s.write('CONNECT example.com:443 HTTP/1.1\r\nHost: example.com:443\r\n\r\n'));
  let got = '';
  s.on('data', (d) => { got += d; s.destroy(); });
  s.on('close', () => { if (/^HTTP\/1\.1 403/.test(got)) say('the guard, between reads: 403 (good)'); else { say(`the guard, between reads: ${JSON.stringify(got.slice(0, 60))}`); bad.push('guard open'); } r(); });
  s.on('error', () => undefined);
});
(async () => {
  if (mode === 'after') await shut();
  else {
    for (const n of ['postgres', 'redis', 'server', 'web']) await noName(n);
    // a name of the internet: an up-to-date Docker answers nothing here; an old one answers, and the road is still shut
    await new Promise((r) => dns.lookup('example.com', (e, a) => { say(e ? 'example.com: no such name here (good)' : `example.com: named (${a}) by an old Docker; no road to it`); r(); }));
    for (const t of targets) await noRoad(t);
    // the spy reader has no network door at all (the server asks it through a socket file)
    for (const p of [80, 3000, 3001, 8080]) await noRoad(`spyreader:${p}`);
    await shut();
    const v6 = fs.existsSync('/proc/net/if_inet6') ? fs.readFileSync('/proc/net/if_inet6', 'utf8').trim().split('\n').filter((l) => l && !/ lo$/.test(l)) : [];
    say(`the box's own IPv6 addresses: ${v6.length ? v6.map((l) => l.split(/\s+/).pop()).join(', ') : 'none'}`);
  }
  if (bad.length) { console.log('    NOT SEALED: ' + bad.join(', ')); process.exit(1); }
})();
JS
)

echo "== the seal, from inside the box"
$C exec -T spybrowser node -e "$SEAL" before "$TARGETS" || fail "the box is not sealed"

echo "== one real read, by a stand-in for the server (its image, its network, its read-only socket folder)"
READ=$(cat <<'JS'
const { showPage } = require('/app/packages/core/dist/spy-browser');
const fs = require('fs');
(async () => {
  // its socket folder is read only: nothing can be left there by the server
  try { fs.writeFileSync('/run/spy/x', 'x'); console.log('    /run/spy: WRITABLE by the server'); process.exit(3); } catch (e) { console.log(`    /run/spy, read only for the server: ${e.code} (good)`); }
  const own = await fetch('https://example.com/', { signal: AbortSignal.timeout(15000) }).then((r) => r.status, (e) => e.message);
  console.log(`    the server's own internet: ${own}`);
  if (own !== 200) process.exit(2);
  for (let i = 1; i <= 3; i++) {
    const r = await showPage('https://example.com/', { userAgent: 'Mozilla/5.0 (compatible; PilotixSpyBoxCheck)' });
    console.log(`    read ${i}: ${r ? `${r.status}, ${r.html.length} characters` : 'no page'}`);
    if (r && r.status === 200 && r.html.includes('Example Domain')) process.exit(0);
    await new Promise((s) => setTimeout(s, 3000));
  }
  process.exit(1);
})();
JS
)
$C run --rm --no-deps -T server node -e "$READ" || fail "the read through the spy reader did not work"

echo "== after the read: the guard is shut again"
$C exec -T spybrowser node -e "$SEAL" after "" || fail "the guard stayed open after the read"

# what a restart of the machine does: Docker makes the box's network again; it must come back with no address of this
# machine either (the IPv6 one is taken away by udev, from deploy/spybox-start.sh's file, not by that script)
echo "== the box's network made again (as after a restart): still no address of this machine"
$C rm -sf spyreader spyguard spybrowser >/dev/null 2>&1
docker network rm pilotix_spy >/dev/null
$C up -d spyreader spyguard spybrowser >/dev/null 2>&1
sleep 2
ip -o addr show dev pxspy | sed 's/^/    /'
if ip -o addr show dev pxspy | grep -q inet; then fail "the box's network came back with an address of this machine"; fi
echo "    none (good)"

echo "== the spy reader's and the spy guard's logs"
$C logs --no-color --tail 20 spyreader spyguard | sed 's/^/    /'
echo "OK: the box is sealed, and it read a real page through the spy reader and the spy guard"
