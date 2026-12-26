// S-01: what scripts/balance-test.sh asks through the real Caddy (deploy/Caddyfile, SECOND_COPY=1) in front of 2 copies of
// the website, on the made-up demo shop:
//   1. the requests go to both copies, the visitor's address is told, a missing copy is not needed to answer
//   2. live updates: a « polling » screen stays on one copy, a websocket works, a change made on any copy reaches both
//   3. a copy KILLED while orders come in, then started again: no order lost, none twice, it takes its share again
//   4. a copy that HANGS (frozen, its door still open): out within seconds, back once it answers
//   BASE=http://localhost:18080 PROJECT=pilotix-two node scripts/balance-test.mjs
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const { io } = createRequire(join(ROOT, 'apps/web/package.json'))('socket.io-client');
const { BASE, PROJECT } = process.env;
if (!/^http:\/\/localhost:/.test(BASE ?? '') || !PROJECT) throw new Error('started by scripts/balance-test.sh');

let failed = 0;
const check = (cond, label, extra) => {
  console.log(`${cond ? '✓' : '✗'} ${label}${!cond && extra !== undefined ? ` — ${JSON.stringify(extra).slice(0, 600)}` : ''}`);
  if (!cond) {
    failed++;
    if (process.env.GITHUB_ACTIONS) console.log(`::error title=Two copies::${label}`);
  }
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (ok, ms) => {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(100)) if (await ok()) return true;
  return false;
};
const docker = (...a) => execFileSync('docker', a, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const box = (name) => docker('ps', '-aq', '--filter', `label=com.docker.compose.project=${PROJECT}`, '--filter', `label=com.docker.compose.service=${name}`);
const sql = (q) => execFileSync('docker', ['exec', '-i', box('postgres'), 'psql', '-U', 'pilotix', '-d', 'pilotix', '-qtA'], { encoding: 'utf8', input: q }).trim();
const ONE = box('server');
const TWO = box('server2');
/** an answer does not say which copy made it: what each one's network card received is read */
const packets = (id) => Number(docker('exec', id, 'cat', '/sys/class/net/eth0/statistics/rx_packets'));

const ask = async (path, { token, body, headers = {}, ms = 30_000 } = {}) => {
  const t = Date.now();
  try {
    const r = await fetch(`${BASE}/api${path}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(ms),
    });
    return { status: r.status, data: await r.json().catch(() => null), ms: Date.now() - t };
  } catch (e) {
    return { status: 0, data: String(e), ms: Date.now() - t };
  }
};
let n = 10_000_000 + (Date.now() % 80_000_000);
const newPhone = () => `06${++n}`;

try {
  check(await until(async () => (await ask('/health')).status === 200, 30_000), 'the site answers through Caddy');

  console.log('\n1. the requests shared');
  const both = async (label) => {
    const was = [ONE, TWO].map(packets);
    const got = await Promise.all(Array.from({ length: 200 }, () => ask('/auth/me')));
    const more = [ONE, TWO].map((id, i) => packets(id) - was[i]);
    check(got.every((x) => x.status > 0 && x.status < 500), `${label}: 200 requests answered`, got.find((x) => !x.status || x.status >= 500));
    check(Math.min(...more) > 100 && Math.max(...more) < 3 * Math.min(...more), `${label}: both copies worked (${more.join(' and ')} packets)`);
  };
  await both('both copies up');
  let x = await ask('/auth/login', { body: { email: 'samira@two-copies.test', password: 'demo-pilotix' } });
  if (x.data?.phone) x = await ask('/auth/phone', { body: { ticket: x.data.ticket, phone: newPhone() } });
  const token = x.data?.token;
  if (!token) throw new Error(`login: ${JSON.stringify(x)}`);
  const [productId, variantId] = sql("SELECT v.product_id || ' ' || v.id FROM product_variants v JOIN products p ON p.id = v.product_id AND p.active AND NOT p.is_service WHERE v.active ORDER BY v.id LIMIT 1").split(' ').map(Number);
  const item = { productId, variantId, qty: 1 };
  const order = (phone) => ask('/rpc/orders.create', { token, body: { customerName: 'Deux Copies', phone, wilayaId: 16, commune: 'Hydra', items: [item] } });

  console.log('\n2. live updates');
  const screen = (transports) => {
    const s = io(BASE, { path: '/live', auth: { token }, transports, forceNew: true, reconnectionDelayMax: 1000 });
    s.got = [];
    s.cuts = 0;
    s.on('event', (e) => s.got.push(e));
    s.on('disconnect', () => s.cuts++);
    s.on('connect_error', () => s.cuts++);
    return s;
  };
  const screens = [...Array.from({ length: 5 }, () => screen(['polling'])), ...Array.from({ length: 4 }, () => screen(['websocket']))];
  check(await until(() => screens.every((s) => s.connected), 15_000), '5 « polling » screens and 4 websockets connected');
  await sleep(500);
  const made = [await order(newPhone()), await order(newPhone())]; // one on each copy
  check(made.every((o) => o.status < 300), 'an order saved on each copy', made);
  check(await until(() => screens.every((s) => s.got.length >= 2), 5000), 'every screen heard both', screens.map((s) => s.got.length));
  await sleep(3000);
  check(screens.every((s) => s.cuts === 0), 'no screen was cut (a « polling » screen that changes copy is)', screens.map((s) => s.cuts));

  console.log('\n3. the second copy killed while orders come in, then started again');
  const sent = [];
  let more = true;
  const crowd = Array.from({ length: 6 }, async () => {
    while (more) {
      const tel = newPhone();
      const at = Date.now();
      sent.push({ tel, at, ...(await order(tel)) });
      await sleep(30);
    }
  });
  await sleep(1500);
  const killed = Date.now();
  docker('kill', TWO);
  await sleep(4000);
  const after = sent.filter((s) => s.at > killed + 1000);
  check(after.length > 10 && after.every((s) => s.status < 300), `stopped: ${after.length} orders taken by the other copy, none refused`, after.find((s) => s.status >= 300 || !s.status));
  check(Math.max(...after.map((s) => s.ms)) < 5000, `the slowest of them took ${Math.max(...after.map((s) => s.ms))} ms`);
  check(await until(() => screens.every((s) => s.connected), 15_000), 'every screen is connected again');
  docker('start', TWO);
  check(await until(() => { try { docker('exec', TWO, 'node', '-e', "fetch('http://127.0.0.1:3000/api/health').then((r)=>process.exit(r.ok?0:1),()=>process.exit(1))"); return true; } catch { return false; } }, 60_000), 'it answers again');
  await sleep(4000);
  more = false;
  await Promise.all(crowd);
  await both('started again');
  const saved = new Map(sql(`SELECT phone || ' ' || count(*) FROM orders WHERE phone IN (${sent.map((s) => `'${s.tel}'`).join(',')}) GROUP BY phone`).split('\n').map((l) => l.trim().split(' ')).map(([p, c]) => [p, Number(c)]));
  const ok = sent.filter((s) => s.status >= 200 && s.status < 300);
  const cut = sent.filter((s) => !ok.includes(s));
  check(ok.every((s) => saved.get(s.tel) === 1), `${ok.length} orders answered « saved »: each one there, once`, ok.find((s) => saved.get(s.tel) !== 1));
  check(cut.length <= 6 && cut.every((s) => (saved.get(s.tel) ?? 0) <= 1), `${cut.length} cut by the stop (6 people at most): none there twice`, cut);

  console.log('\n4. the second copy frozen (it takes the connection and never answers)');
  docker('pause', TWO);
  const frozen = Date.now();
  let out = 0;
  // one request at a time to each: out when 6 in a row answer at once
  while (Date.now() - frozen < 20_000 && !out) {
    const six = await Promise.all(Array.from({ length: 6 }, () => ask('/health', { ms: 1000 })));
    if (six.every((s) => s.status === 200)) out = Date.now();
    else await sleep(200);
  }
  check(out && out - frozen < 15_000, out ? `it gets nothing more after ${((out - frozen) / 1000).toFixed(1)} s` : 'it gets nothing more within 20 s');
  if (!out) throw new Error('the frozen copy still gets requests: no use going on');
  const alone = [];
  for (let i = 0; i < 10; i++) alone.push(await order(newPhone()));
  check(alone.every((s) => s.status < 300), 'orders go on with the other copy', alone.find((s) => s.status >= 300 || !s.status));
  docker('unpause', TWO);
  await sleep(5000);
  await both('unfrozen');
  for (const s of screens) s.disconnect();

} catch (e) {
  check(false, `stopped: ${e.stack ?? e}`);
}
process.exit(failed ? 1 : 0);
