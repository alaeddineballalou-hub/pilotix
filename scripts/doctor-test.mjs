// End-to-end check of the two Doctors (after scripts/smoke-test.sh, same demo server, built server in apps/server/dist):
//   1. the server Doctor's memory (errors grouped, shops read from the line, caps, jobs late / failing / off) — in-process
//   2. the logger: every warning and error the server writes reaches the Doctor
//   3. POST /api/platform/doctor: who may call it, the shape of the answer, Redis, the database, the jobs really
//      running, a warning written by the server showing up
//   4. stats.doctor (Co-Pilot of a shop) over HTTP: the admin gets the whole shop, an agent only their own work
//   5. every sentence the app needs exists in French, English and Arabic
//   API=http://localhost:3000/api node scripts/doctor-test.mjs
import { spawn, spawnSync } from 'node:child_process';
import { createServer, connect as tcpConnect } from 'node:net';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { allMails, staffLogin } from './mailbox.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(join(ROOT, 'apps/server/package.json'));
const API = process.env.API || 'http://localhost:3000/api';
let failed = 0;
function check(cond, label, extra) {
  console.log(`${cond ? '✓' : '✗'} ${label}${!cond && extra !== undefined ? ` — ${JSON.stringify(extra).slice(0, 400)}` : ''}`);
  if (!cond) failed++;
}
const step = (s) => console.log(`→ ${s}`);
const MIN = 60_000;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------------------------------------------------------------- 1. the Doctor's memory
step('server Doctor: what it keeps');
const doc = require(join(ROOT, 'apps/server/dist/doctor.js'));
{
  const s = new doc.DoctorState();
  s.record('warn', 'Courier sync', '[shop-a] 3 problem(s): ZR 401 for parcel 123');
  s.record('warn', 'Courier sync', '[shop-a] 5 problem(s): ZR 401 for parcel 98765');
  let e = s.errors();
  check(e.length === 1 && e[0].count === 2, 'the same line with other numbers is one group, seen twice', e);
  check(e[0].shop === 'shop-a' && e[0].message.startsWith('5 problem(s)'), 'the shop is read from [slug], the last text is kept', e[0]);
  s.record('warn', 'Courier sync', '[shop-b] 3 problem(s): ZR 401 for parcel 123');
  s.record('error', 'Courier sync', '[shop-a] 3 problem(s): ZR 401 for parcel 123');
  e = s.errors();
  check(e.length === 3, 'another shop or another level is another group', e.length);
  check(e[0].level === 'error', 'errors come before warnings');
  s.record('error', 'API', new Error('Cannot read properties of undefined'));
  s.record('error', 'API', { code: 42 });
  s.record('error', 'API', '');
  e = s.errors();
  check(e.some((x) => x.message === 'Cannot read properties of undefined'), 'an Error is kept by its message');
  check(e.some((x) => x.message === '{"code":42}'), 'an object is kept as JSON');
  check(e.length === 5, 'an empty line is ignored', e.length);
  check(s.inLast(MIN, 'error') === 3 && s.inLast(MIN, 'warn') === 3, 'counts per level in the last minute');
  check(s.errors(Date.now() + 25 * 60 * MIN).length === 0, 'after 24 h everything is forgotten');
  const many = new doc.DoctorState();
  for (let i = 0; i < 600; i++) many.record('error', 'API', 'same');
  check(many.errors()[0].count === 500, 'one group keeps at most 500 times (memory stays small)', many.errors()[0].count);
  for (let i = 0; i < 450; i++) many.record('warn', `S${i}`, 'x');
  check(many.errors().length <= 400, 'at most 400 groups: the oldest go', many.errors().length);
  const long = new doc.DoctorState();
  long.record('error', 'API', 'x'.repeat(5000));
  check(long.errors()[0].message.length === 400, 'a long message is cut to 400 characters');
}

step('server Doctor: the jobs');
{
  const s = new doc.DoctorState();
  const t0 = s.startedAt;
  const st = (list, name) => list.find((j) => j.name === name)?.state;
  let l = s.jobList(t0 + MIN);
  check(l.length === 26 && l.every((j) => j.state === 'waiting'), 'just started: every job is waiting', l.map((j) => j.state));
  l = s.jobList(t0 + 6 * MIN);
  check(st(l, 'notify-run') === 'late' && st(l, 'courier-sync') === 'waiting', 'a job never seen after 3 runs + 2 min is late; a slow one still waits', l);
  s.job('notify-run', true);
  check(st(s.jobList(Date.now() + MIN), 'notify-run') === 'ok', 'a job that ran is OK');
  check(st(s.jobList(Date.now() + 10 * MIN), 'notify-run') === 'late', 'and late when it stops running');
  s.job('cm-sweep', true);
  s.job('cm-sweep', false, 'boom');
  l = s.jobList();
  const cm = l.find((j) => j.name === 'cm-sweep');
  check(cm.state === 'failing' && cm.lastError === 'boom' && cm.fails === 1 && cm.runs === 2, 'its last run failed: failing, with the error', cm);
  await sleep(5);
  s.job('cm-sweep', true);
  check(st(s.jobList(), 'cm-sweep') === 'ok', 'a good run after a failure: OK again');
  const off = spawnSync(process.execPath, ['-e', `const d=require(${JSON.stringify(join(ROOT, 'apps/server/dist/doctor.js'))});const s=new d.DoctorState();console.log(JSON.stringify(s.jobList().map(j=>j.state)))`], {
    env: { ...process.env, REDIS_URL: '' },
    encoding: 'utf8',
  });
  const offStates = JSON.parse(off.stdout.trim() || '[]');
  check(offStates.length === 26 && offStates.every((x) => x === 'off'), 'without Redis every job is "off"', off.stderr || offStates);
}

// ---------------------------------------------------------------- 1b. kept across a restart (ledger S-15a)
step('server Doctor: what it kept comes back after a restart');
{
  const a = new doc.DoctorState();
  a.record('error', 'API', '[shop-a] Cannot read x of order 12');
  a.record('error', 'API', '[shop-a] Cannot read x of order 13');
  a.record('warn', 'Courier sync', '[shop-b] ZR 401');
  a.job('cm-sweep', true);
  a.job('notify-run', false, 'boom');
  const snap = JSON.parse(JSON.stringify(a.snapshot()));
  const b = new doc.DoctorState(); // « the new server »
  b.record('error', 'API', '[shop-a] Cannot read x of order 99'); // seen again after the start
  await sleep(5);
  b.job('notify-run', true);
  b.restore(snap);
  const e = b.errors();
  const api = e.find((x) => x.source === 'API');
  check(e.length === 2 && api?.count === 3 && api.shop === 'shop-a', 'the same group before and after the restart counts both', e);
  check(e.some((x) => x.source === 'Courier sync' && x.shop === 'shop-b' && x.count === 1), 'a group only seen before the restart is back');
  check(b.inLast(MIN, 'error') === 3 && b.inLast(MIN, 'error', Date.now(), Date.now() + MIN) === 0, 'counts can leave out what came before a moment (this run only)');
  const jl = b.jobList();
  const nr = jl.find((j) => j.name === 'notify-run');
  check(nr.state === 'ok' && nr.runs === 2 && nr.fails === 1 && nr.lastError === 'boom', 'a job run since the start wins; the counts add up', nr);
  check(jl.find((j) => j.name === 'cm-sweep').state === 'ok', 'a job only seen before the restart keeps its last run');
  // a job that failed before the restart is still failing after it (the restart hides nothing)
  const c = new doc.DoctorState();
  c.restore(snap);
  check(c.jobList().find((j) => j.name === 'notify-run').state === 'failing', 'a job failing before the restart is still failing after it');
  // a job whose last good run is old (the server was down an hour) is not « late » at once: it gets its time to run
  const g = new doc.DoctorState();
  const hourAgo = Date.now() - 60 * MIN;
  g.restore({ v: 1, at: hourAgo, seen: [], jobs: [['notify-run', { runs: 5, fails: 0, lastOkAt: hourAgo, lastErrorAt: null, lastError: null }]] });
  const gst = (t) => g.jobList(t).find((j) => j.name === 'notify-run').state;
  check(gst(g.startedAt + MIN) === 'ok' && gst(g.startedAt + 6 * MIN) === 'late', 'after a long stop a job read back is not late at once, only if it still does not run', [gst(g.startedAt + MIN), gst(g.startedAt + 6 * MIN)]);
  // what is older than 24 h, in the future, malformed or unknown is left out, and nothing breaks
  const old = Date.now() - 25 * 60 * MIN;
  const d = new doc.DoctorState();
  d.restore({
    v: 1,
    at: old,
    seen: [{ level: 'error', source: 'API', shop: null, message: 'old', times: [old] }, { level: 'nope', source: 1 }, null, { level: 'warn', source: 'X', shop: null, message: 'future', times: [Date.now() + 60 * MIN] }],
    jobs: [['not-a-job', { runs: 3 }], ['cm-plan', null], 'x'],
  });
  d.restore(null);
  d.restore({ v: 2, seen: [{ level: 'error', source: 'A', shop: null, message: 'm', times: [Date.now()] }] });
  d.restore('garbage');
  check(d.errors().length === 0 && d.jobList().every((j) => j.runs === 0), 'old, future, malformed or unknown things are left out', d.errors());
  // the same limits as in memory
  const big = new doc.DoctorState();
  const now = Date.now();
  big.restore({ v: 1, at: now, seen: Array.from({ length: 450 }, (_, i) => ({ level: 'warn', source: `S${i}`, shop: null, message: 'x', times: Array.from({ length: 600 }, () => now - 1000) })), jobs: [] });
  const be = big.errors();
  check(be.length <= 400 && be.every((x) => x.count <= 500), 'read back with the same limits: 400 groups, 500 times', [be.length, Math.max(...be.map((x) => x.count))]);
  // « changes » moves with every change (the keeper writes only then)
  const ch = new doc.DoctorState();
  const c0 = ch.changes;
  ch.record('warn', 'X', 'y');
  ch.job('cm-plan', true);
  ch.clear();
  ch.resetJobs();
  // S-15d: « clear » also marks the 30-day groups « Résolu »: 4 changes, 5 counts (one more write, never one less)
  check(ch.changes - c0 === 5, 'every change is counted', ch.changes - c0);
}
if (process.env.REDIS_URL) {
  // a real restart: two processes, one after the other, on a key of their own (the demo server beside keeps its own)
  step('server Doctor: written to Redis when the server stops, read back when it starts');
  const dist = JSON.stringify(join(ROOT, 'apps/server/dist/doctor.js'));
  const key = JSON.stringify(`pilotix:doctor:test:${process.pid}`);
  const w = spawnSync(
    process.execPath,
    ['-e', `const d=require(${dist});(async()=>{await d.keepDoctor(process.env.REDIS_URL,d.doctorState,${key});d.doctorState.record('error','API','[shop-r] restart test 1');d.doctorState.job('ready-sync',false,'restart boom');await d.stopKeepingDoctor();})().catch(e=>{console.error(e);process.exit(1)})`],
    { env: process.env, encoding: 'utf8', timeout: 20_000, cwd: join(ROOT, 'apps/server') },
  );
  check(w.status === 0, 'the first server wrote what it kept when it stopped', w.stderr);
  const r = spawnSync(
    process.execPath,
    ['-e', `const d=require(${dist});(async()=>{await d.keepDoctor(process.env.REDIS_URL,d.doctorState,${key});const e=d.doctorState.errors().find(x=>x.message==='restart test 1');const j=d.doctorState.jobList().find(x=>x.name==='ready-sync');await d.stopKeepingDoctor();const R=require('ioredis');const c=new R(process.env.REDIS_URL);const ttl=await c.pttl(${key});await c.del(${key});c.disconnect();console.log(JSON.stringify({e,j,ttl}));})().catch(e=>{console.error(e);process.exit(1)})`],
    { env: process.env, encoding: 'utf8', timeout: 20_000, cwd: join(ROOT, 'apps/server') },
  );
  let got = {};
  try {
    got = JSON.parse(r.stdout.trim().split('\n').pop());
  } catch {
    /* checked below */
  }
  check(r.status === 0 && got.e?.shop === 'shop-r' && got.e?.level === 'error' && got.e?.count === 1, 'after the restart the error is still there, with its shop', r.stderr || got);
  check(got.j?.state === 'failing' && got.j?.lastError === 'restart boom', 'and the failing job is still failing', got.j);
  // S-15d: the error groups are kept 30 days, so the copy lives 31 days (the rest inside it is still cut at 24 h)
  check(got.ttl > 30 * 24 * 60 * MIN && got.ttl <= 31 * 24 * 60 * MIN, 'the copy in Redis is forgotten after 31 days', got.ttl);

  // Redis late at the start (the whole machine rebooted): the saved copy is read once Redis answers, never written over
  step('server Doctor: Redis late at the start, the saved copy is not lost');
  const R = require('ioredis');
  const ru = new URL(process.env.REDIS_URL);
  const lateKey = `pilotix:doctor:test-late:${process.pid}`;
  const rc = new R(process.env.REDIS_URL);
  const t = Date.now() - 10 * MIN;
  await rc.set(lateKey, JSON.stringify({ v: 1, at: t, seen: [{ level: 'error', source: 'API', shop: 'shop-old', message: 'before the reboot', times: [t] }], jobs: [] }), 'PX', 60 * MIN);
  // a door in front of Redis: closed at first (every connection cut), then open
  let open = false;
  const door = createServer((sock) => {
    if (!open) return sock.destroy();
    const up = tcpConnect(Number(ru.port || 6379), ru.hostname);
    sock.pipe(up).pipe(sock);
    sock.on('error', () => up.destroy());
    up.on('error', () => sock.destroy());
  });
  await new Promise((ok) => door.listen(0, '127.0.0.1', ok));
  const doorUrl = `redis://127.0.0.1:${door.address().port}`;
  const child = spawn(
    process.execPath,
    ['-e', `const d=require(${dist});(async()=>{await d.keepDoctor(${JSON.stringify(doorUrl)},d.doctorState,${JSON.stringify(lateKey)},300);d.doctorState.record('error','API','[shop-new] after the start');console.log('started');await new Promise(r=>setTimeout(r,5000));const e=d.doctorState.errors().map(x=>x.message);await d.stopKeepingDoctor();console.log(JSON.stringify(e));process.exit(0)})().catch(e=>{console.error(e);process.exit(1)})`],
    { env: process.env, cwd: join(ROOT, 'apps/server') },
  );
  let out = '';
  let err = '';
  child.stdout.on('data', (b) => (out += b));
  child.stderr.on('data', (b) => (err += b));
  const done = new Promise((ok) => child.on('exit', ok));
  for (let i = 0; i < 100 && !out.includes('started'); i++) await sleep(50);
  await sleep(1000); // a few saves are tried while Redis is away
  open = true;
  const code = await done;
  door.close();
  let seenNow = [];
  try {
    seenNow = JSON.parse(out.trim().split('\n').pop());
  } catch {
    /* checked below */
  }
  const kept = JSON.parse((await rc.get(lateKey)) ?? 'null');
  await rc.del(lateKey);
  rc.disconnect();
  check(code === 0 && seenNow.includes('before the reboot') && seenNow.includes('after the start'), 'once Redis answers, the saved errors come back beside the new ones', err || seenNow);
  const msgs = (kept?.seen ?? []).map((x) => x.message);
  check(msgs.includes('before the reboot') && msgs.includes('after the start'), 'and the copy in Redis keeps both: it was never written over', msgs);
}

// ---------------------------------------------------------------- 2. the logger
step('server Doctor: the logger');
{
  const before = doc.doctorState.errors().length;
  const log = new doc.DoctorLogger();
  log.setLogLevels(['error', 'warn']);
  log.warn('[shop-z] Commandes: 3 ligne(s) refusée(s)', 'Sheets sync');
  log.error('Something broke', 'Error: Something broke\n    at x (y.js:1:1)', 'API');
  log.error('No context given');
  const e = doc.doctorState.errors();
  check(e.length === before + 3, 'every warning and error reaches the Doctor', e.length - before);
  check(e.some((x) => x.source === 'Sheets sync' && x.shop === 'shop-z' && x.level === 'warn'), 'with the part of the server that wrote it and the shop');
  check(e.some((x) => x.source === 'API' && x.message === 'Something broke'), 'the stack is not taken for the source');
  check(e.some((x) => x.source === 'Pilotix' && x.message === 'No context given'), 'no context: "Pilotix"');
}

// ---------------------------------------------------------------- 3. the control room's Doctor over HTTP
async function req(path, body, token, headers = {}) {
  const r = await fetch(API + path, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}), ...headers }, body: JSON.stringify(body ?? {}) });
  const text = await r.text();
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    data = text;
  }
  return { status: r.status, data };
}

step('control room Doctor: who may open it');
// a demo server has no Pilotix staff (demo accounts never become staff): one is added for the test
const { Pool } = require('pg');
const bcrypt = require(createRequire(join(ROOT, 'packages/core/package.json')).resolve('bcryptjs'));
const pool = new Pool({ connectionString: process.env.DATABASE_URL });
const run = Date.now().toString(36);
const OWNER = { email: `owner-${run}@pilotix.test`, password: 'Owner-Password-1' };
await pool.query(`INSERT INTO platform.staff (name, email, password_hash, role) VALUES ('Owner Test', $1, $2, 'owner')`, [OWNER.email, await bcrypt.hash(OWNER.password, 10)]);
await pool.end();

check((await req('/platform/doctor')).status === 401, 'no token: refused');
let r = await req('/auth/login', { email: 'admin@demo.pilotix.dz', password: 'demo-pilotix' });
const SHOP_ADMIN = r.data.token;
check((await req('/platform/doctor', {}, SHOP_ADMIN)).status === 401, 'a shop token (even an admin) is not a staff token');
// with e-mails on the server, the control room asks for a code sent by e-mail (read from the test mailbox)
r = await staffLogin(API, OWNER.email, OWNER.password);
check(r.status === 201 && r.data.token, 'the owner logs in to the control room', r.data);
const OWN = r.data.token;
let SUPPORT = null;
for (const role of ['support', 'manager']) {
  const email = `${role}-${run}@pilotix.test`;
  r = await req('/platform/rpc/p.staff.save', { name: `Test ${role}`, email, role, active: true, password: 'Staff-Password-1' }, OWN);
  check(r.status === 201, `the owner adds a ${role}`, r.data);
  const tok = (await staffLogin(API, email, 'Staff-Password-1')).data.token;
  if (role === 'support') SUPPORT = tok;
  const d = await req('/platform/doctor', {}, tok);
  if (role === 'support') check(d.status === 403, 'support staff: refused', d);
  else check(d.status === 201 && Array.isArray(d.data.items), 'a manager: allowed', d.status);
}

step('control room Doctor: the answer');
// a warning the server writes itself: a request through a proxy while TRUST_PROXY is not set
await req('/auth/login', { email: 'admin@demo.pilotix.dz', password: 'demo-pilotix' }, undefined, { 'X-Forwarded-For': '10.1.2.3' });
r = await req('/platform/doctor', {}, OWN);
check(r.status === 201, 'the owner gets the report', r.status);
const R = r.data;
// every API request counted per day (S-15b): the requests of this test are in today's numbers, routes as patterns only
check(Array.isArray(R.api) && R.api.length === 7 && R.api[0].requests > 0, 'API counts: the last 7 days, today with this test’s requests', R.api?.[0]);
check((R.api ?? []).every((d) => d.errorRate >= 0 && d.errorRate <= 1 && d.p95Ms >= 0 && d.requests >= d.errors + d.refused), 'API counts: a clean error rate and p95 every day', R.api);
check(R.caches?.length === 6 && R.caches.find((c) => c.name === 'sessions').today.hits > 0 && R.caches.find((c) => c.name === 'shops').today.misses > 0, 'memory caches: today’s reads of this server (S-03a)', R.caches);
{
  // the shop's own sign-in check counts too: 20 requests of one person, at least 20 more reads (the control room's few aside)
  const reads = (rep) => ((x) => x.hits + x.misses)(rep.caches.find((c) => c.name === 'sessions').today);
  const before = reads((await req('/platform/doctor', {}, OWN)).data);
  for (let i = 0; i < 20; i++) await req('/rpc/me.get', {}, SHOP_ADMIN);
  const after = reads((await req('/platform/doctor', {}, OWN)).data);
  check(after - before >= 20, 'memory caches: the shops’ signed-in people are counted', { before, after });
}
check((R.api?.[0]?.slowest ?? []).every((x) => /^[A-Z]+ (\/api\/|\(no route\)|\(other\))/.test(x.route) && !/@|demo/.test(x.route)), 'API counts: routes are patterns (no e-mail, no shop)', R.api?.[0]?.slowest);
{
  const h = await fetch(`${API}/health`);
  check(/^[0-9a-f]{12}$/.test(h.headers.get('x-request-id') ?? ''), 'every answer carries its request id', h.headers.get('x-request-id'));
  // the real server (main.ts): the caller cannot choose it (review round 1)
  const c = await fetch(`${API}/health`, { headers: { 'x-request-id': 'chosen-by-caller', 'request-id': 'chosen' } });
  const cid = c.headers.get('x-request-id') ?? '';
  check(/^[0-9a-f]{12}$/.test(cid) && cid !== h.headers.get('x-request-id'), 'a caller sending its own id gets a new one', cid);
  // a made-up action name never reaches the counts (review round 1: it was kept even when refused with 401)
  await fetch(`${API}/rpc/zz.0660123456`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
  const after = (await req('/platform/doctor', {}, OWN)).data.api?.[0]?.slowest ?? [];
  check(after.every((x) => !x.route.includes('0660123456')), 'a made-up action name is not in the counts', after);
}
const LEVEL = { bad: 0, warn: 1, info: 2, ok: 3 };
const score = Math.max(5, 100 - R.items.reduce((s, i) => s + (i.level === 'bad' ? 15 : i.level === 'warn' ? 5 : 0), 0));
check(R.score === score, 'the score matches the items', { score: R.score, expected: score });
check(R.items.every((x, i, a) => i === 0 || LEVEL[a[i - 1].level] <= LEVEL[x.level]), 'worst first');
check(new Set(R.items.map((i) => i.id)).size === R.items.length, 'one item per check');
for (const g of ['cpu', 'memory', 'disk', 'dbConnections']) check(R.gauges[g] === null || (R.gauges[g] >= 0 && R.gauges[g] <= 1), `gauge ${g} between 0 and 1`, R.gauges[g]);
check(R.gauges.cpu !== null && R.gauges.memory !== null && R.gauges.dbConnections !== null, 'processor, memory and database are measured');
const F = R.facts;
check(F.cores >= 1 && F.memoryTotalMb > 0 && F.appUptimeS >= 0 && F.serverUptimeS > 0 && /^v\d+/.test(F.node), 'facts about the machine', F);
check(F.dbSizeMb > 0 && F.dbPingMs >= 0 && F.dbPingMs < 1000, 'the database answers and has a size', F);
const it = (id) => R.items.find((i) => i.id === id);
for (const id of ['cpu', 'memory', 'disk', 'restarted', 'dbPing', 'dbConnections', 'dbSlow', 'redis', 'jobs', 'jobBacklog', 'jobFails', 'courierDelay', 'errors', 'silentShops', 'config']) check(!!it(id), `check "${id}" answered`, R.items.map((i) => i.id));
check(!it('dbDown') && !it('redisDown') && !it('redisOff'), 'database and Redis are up');
check(it('redis')?.level === 'ok', 'Redis answers fast', it('redis'));
check(it('dbPing')?.level === 'ok', 'the database answers fast', it('dbPing'));
check(it('restarted')?.level === 'warn', 'the server just started: said', it('restarted'));
// CI runs without NODE_ENV=production nor TRUST_PROXY; e-mails go to the test mailbox when SMTP_HOST is set
check(
  it('config')?.level === 'warn' && it('config').list.some((l) => l.label.startsWith('SMTP_HOST')) === !process.env.SMTP_HOST && it('config').list.every((l) => l.unit === 'text'),
  'missing settings listed',
  it('config'),
);
check(['ok', 'warn'].includes(it('silentShops')?.level) && !(it('silentShops').list ?? []).some((l) => /démo|demo/i.test(l.label)), 'silent shops checked (the demo shop is never counted)', it('silentShops'));
// 25 since the demo shop's nightly refill (demo-reset) went away (25 Nov 2026: the demo lives only in the Pilotix artifact); 26 with « reconcile » (P2-08)
check(R.jobs.length === 26 && R.jobs.every((j) => ['ok', 'late', 'failing', 'waiting', 'off'].includes(j.state)), 'the 26 jobs with a state', R.jobs);
// S-11d: the failed jobs kept, and each queue's backlog
check(Array.isArray(R.failedJobs) && R.failedJobs.every((f) => f.name && f.why !== undefined && f.tries >= 1 && f.count >= 1 && f.lastAt), 'the failed jobs kept, each with its reason and tries', R.failedJobs);
check(R.queues?.map((q) => q.name).join() === 'jobs,hooks,couriers,answers,mails' && R.queues.every((q) => q.waiting >= 0 && q.active >= 0 && q.delayed >= 0), 'each queue with its backlog', R.queues);
check(R.errors.some((e) => e.level === 'warn' && /TRUST_PROXY/.test(e.message)), 'a warning the server wrote shows in the report', R.errors);
for (const i of R.items) for (const l of i.list ?? []) check(Number.isFinite(l.n) && typeof l.label === 'string', `${i.id}: a clean line`, l);

step('control room Doctor: the jobs really run (up to 2 minutes)');
let jobOk = false;
for (let i = 0; i < 24 && !jobOk; i++) {
  const d = (await req('/platform/doctor', {}, OWN)).data;
  jobOk = d.jobs.find((j) => j.name === 'notify-run')?.state === 'ok' && d.jobs.find((j) => j.name === 'landing-run')?.state === 'ok';
  if (!jobOk) await sleep(5000);
}
check(jobOk, 'the jobs that run every minute are seen running');

// ---------------------------------------------------------------- the browser watcher (web lib/watch)
step('browser watcher: a screen tells the Doctor (errors, loops, slow actions)');
const rep = (items, tok = SHOP_ADMIN) => req('/client-report', { items }, tok);
check((await rep([{ kind: 'loop', page: 'accueil', message: 'stats.overview demandé 60 fois en 10 s', device: 'computer' }], null)).status === 401, 'no token: refused');
check((await rep([])).status === 400, 'an empty report is refused');
check((await rep([{ kind: 'virus', page: 'x', message: 'y', device: 'computer' }])).status === 400, 'an unknown kind is refused');
check((await rep(Array.from({ length: 11 }, () => ({ kind: 'error', page: 'x', message: 'y', device: 'phone' })))).status === 400, 'more than 10 at once is refused');
r = await rep([
  { kind: 'loop', page: 'accueil', message: 'stats.overview demandé 60 fois en 10 s', device: 'computer' },
  { kind: 'error', page: 'commandes', message: 'Cannot read properties of undefined (reading "wilaya") — 0555123456', device: 'phone' },
  { kind: 'slow', page: 'suivi', message: 'orders.list a pris 9 s', device: 'computer' },
]);
check(r.status === 201 || r.status === 200, 'a good report is taken', r);
{
  const errs = (await req('/platform/doctor', {}, OWN)).data.errors;
  const loop = errs.find((x) => x.source === 'Navigateur · accueil');
  check(loop?.level === 'error' && /Boucle : stats\.overview/.test(loop.message) && loop.shop, 'the loop is in the control room, with the page and the store', loop);
  const crash = errs.find((x) => x.source === 'Navigateur · commandes');
  check(crash && !crash.message.includes('0555123456') && /téléphone/.test(crash.message), 'the error too, phone number hidden, the device said', crash);
  check(errs.find((x) => x.source === 'Navigateur · suivi')?.level === 'warn', 'a slow action is a warning, not an error');
}
// S-15e: an error carries the last steps on that screen and which copy of Pilotix; its 30-day group keeps them
check((await rep([{ kind: 'error', page: 'x', message: 'y', device: 'phone', steps: Array.from({ length: 11 }, () => 'Page a') }])).status === 400, 'more than 10 steps is refused');
check((await rep([{ kind: 'error', page: 'x', message: 'y', device: 'phone', copy: 'extension-pirate' }])).status === 400, 'an unknown copy is refused');
r = await rep([{ kind: 'error', page: 'depot', message: 'Cannot read properties of null (reading "commune")', device: 'phone', copy: 'app', steps: ['Page accueil', 'Lien → depot', 'Bouton « Scanner »'] }]);
check(r.status === 201 || r.status === 200, 'an error with its steps is taken', r);
{
  const hist = (await req('/platform/doctor', {}, OWN)).data.history ?? [];
  const g = hist.find((x) => x.source === 'Navigateur · depot');
  check(g?.sample?.copy === 'app' && g.sample.page === 'depot' && g.sample.steps.join(' | ') === 'Page accueil | Lien → depot | Bouton « Scanner »' && g.sample.role, 'the 30-day group shows the page, the copy, the role and the steps', g);
}
let limited = false;
for (let i = 0; i < 61 && !limited; i++) limited = (await rep([{ kind: 'slow', page: 'x', message: 'z', device: 'computer' }])).status === 429;
check(limited, 'one screen cannot flood the server (60 reports per 15 minutes)');

// ---------------------------------------------------------------- the bug detector (watchers.ts)
step('bug detector: the judge (early warnings from 7 days of measures)');
const W = require(join(ROOT, 'apps/server/dist/watchers.js'));
{
  const H = 60 * MIN;
  const D = 24 * H;
  const t0 = Date.now() - 3 * D;
  check(W.slope([1, 2, 3].map((x) => ({ x, y: x }))) === null, 'too few measures: no trend');
  check(Math.abs(W.slope([0, 1, 2, 3, 4, 5].map((x) => ({ x, y: 2 * x + 1 }))) - 2) < 1e-9, 'the trend of a straight line is its slope');
  const sample = (at, o = {}) => ({ at, v: 'v1', disk: 0.5, rss: 300 * 1048576, db: 100, errH: 0, brH: 0, ...o });
  // the disk: +3 % a day, at 80 % now → full (95 %) in 5 days
  const disk = Array.from({ length: 37 }, (_, i) => sample(t0 + i * 2 * H, { disk: 0.71 + (0.09 * i) / 36 }));
  const ds = W.judge(disk, t0 + 72 * H, 0).find((i) => i.id === 'diskSoon');
  check(ds && ds.level === 'warn' && ds.params.days >= 4.5 && ds.params.days <= 5.5 && ds.params.pct === 80, 'the disk full in ~5 days is told in advance', ds);
  const fast = disk.map((s, i) => ({ ...s, disk: 0.5 + (0.44 * i) / 36 }));
  check(W.judge(fast, t0 + 72 * H, 0).find((i) => i.id === 'diskSoon')?.level === 'bad', 'full within 3 days: red');
  check(!W.judge(disk.map((s) => ({ ...s, disk: 0.6 })), t0 + 72 * H, 0).some((i) => i.id === 'diskSoon'), 'a disk that does not grow: nothing to say');
  // the memory: since the start, always up, x3 → a leak; flat → nothing
  const start = Date.now() - 8 * H;
  const leak = Array.from({ length: 48 }, (_, i) => sample(start + i * 10 * MIN, { rss: (200 + i * 15) * 1048576 }));
  const ml = W.judge(leak, Date.now(), start).find((i) => i.id === 'memoryLeak');
  check(ml && ml.params.to > ml.params.from && ml.params.hours >= 7, 'memory growing without end since the start: a leak', ml);
  check(!W.judge(leak.map((s) => ({ ...s, rss: 500 * 1048576 })), Date.now(), start).some((i) => i.id === 'memoryLeak'), 'memory that stays the same: no leak');
  check(!W.judge(leak, Date.now(), Date.now() - H).some((i) => i.id === 'memoryLeak'), 'only since the last start (a restart gives it back), and after 6 hours');
  // errors after an update: 1/h before, 9/h since → red; 2/h since → nothing
  const before = Array.from({ length: 12 }, (_, i) => sample(t0 + i * H, { v: 'old', errH: 1 }));
  const after = Array.from({ length: 4 }, (_, i) => sample(t0 + (13 + i) * H, { v: 'new-abc', errH: 9 }));
  const ea = W.judge([...before, ...after], t0 + 17 * H, 0).find((i) => i.id === 'errorsAfterUpdate');
  check(ea?.level === 'bad' && ea.params.now === 9 && ea.params.before === 1 && ea.params.version === 'new-abc', 'errors x9 since the update: red, with the version', ea);
  check(!W.judge([...before, ...after.map((s) => ({ ...s, errH: 2 }))], t0 + 17 * H, 0).some((i) => i.id === 'errorsAfterUpdate'), 'a few more errors: nothing to say');
}

step('bug detector: « Lancer les tests » (robot, outside services, data checker)');
check((await req('/platform/doctor/watch', {}, SUPPORT ?? undefined)).status === 403, 'support staff cannot run it');
check((await req('/platform/doctor/watch', {})).status === 401, 'no token: refused');
{
  // a mistake the data checker must find: a negative stock in a real shop
  const pg2 = new Pool({ connectionString: process.env.DATABASE_URL });
  const st = (await pg2.query(`SELECT variant_id, warehouse_id, qty FROM public.stock ORDER BY variant_id LIMIT 1`)).rows[0];
  if (st) await pg2.query(`UPDATE public.stock SET qty = -3 WHERE variant_id = $1 AND warehouse_id = $2`, [st.variant_id, st.warehouse_id]);
  const mailsBefore = allMails().length;
  r = await req('/platform/doctor/watch', {}, OWN);
  check(r.status === 201 && r.data.robot && Array.isArray(r.data.robot.steps), 'the owner runs the tests: the report has the robot', r.data?.robot);
  const steps = Object.fromEntries((r.data.robot?.steps ?? []).map((x) => [x.name, x]));
  check(steps.api?.ok, 'the robot reaches the server (API)', steps.api);
  const pg0 = new Pool({ connectionString: process.env.DATABASE_URL });
  const hasDemo = (await pg0.query(`SELECT count(*)::int AS n FROM platform.shops WHERE is_demo AND NOT primary_shop AND status = 'active'`)).rows[0].n > 0;
  await pg0.end();
  for (const n of ['orders.list', 'orders.counts', 'stats.overview']) check(steps[n]?.ok && steps[n].ms >= 0, `the robot's « ${n} » works`, steps[n]);
  // the test order only where data is made up (the demo shop); never in a real shop
  if (hasDemo) check(steps['orders.create']?.ok, 'the robot makes and deletes a test order in the demo shop', steps['orders.create']);
  else check(!steps['orders.create'], 'no demo shop: the robot only reads (no test order in a real shop)', steps['orders.create']);
  const W1 = r.data.items;
  const di = W1.find((i) => i.id === 'dataIssues');
  check(!st || (di && ['warn', 'bad'].includes(di.level) && di.list.some((l) => /stock négatif/.test(l.label) && l.n >= 1)), 'the data checker finds the negative stock', di);
  check(!(di?.list ?? []).some((l) => /démo|demo/i.test(l.label)), 'the demo shop is never checked (its data is made up)');
  check(W1.some((i) => i.id === 'robot') && W1.some((i) => i.id === 'browser'), 'the robot and the screens are in the report', W1.map((i) => i.id));
  check(!process.env.SMTP_HOST || W1.find((i) => i.id === 'smtp')?.level === 'ok', 'e-mails go out (the test mailbox answers)', W1.find((i) => i.id === 'smtp'));
  check(W1.some((i) => i.id === 'certs'), 'the certificates are checked', W1.map((i) => i.id));
  // no test order is left in the real shop
  check(!(await pg2.query(`SELECT 1 FROM public.orders WHERE customer_name = 'Robot Pilotix'`)).rows.length, 'no test order is left in a real shop');
  if (st) await pg2.query(`UPDATE public.stock SET qty = $3 WHERE variant_id = $1 AND warehouse_id = $2`, [st.variant_id, st.warehouse_id, st.qty]);
  // the measures for the judge are kept
  const smp = (await pg2.query(`SELECT value FROM platform.settings WHERE key = 'doctor_samples'`)).rows[0]?.value;
  check(Array.isArray(smp) && smp.length >= 1 && smp[smp.length - 1].rss > 0, 'a measure is kept for the early warnings', smp?.slice(-1));
  // a red alert goes to the owner by e-mail (once per 6 hours)
  const red = W1.filter((i) => i.level === 'bad');
  if (process.env.SMTP_HOST && red.length) {
    await sleep(1500);
    const got = allMails().slice(mailsBefore).filter((m) => m.to === OWNER.email && /alerte/i.test(m.subject));
    check(got.length === 1, 'a red alert is e-mailed to the owner', { red: red.map((i) => i.id), got: got.map((m) => m.subject) });
    // a 2nd run may tell a new red alert (e.g. the robot failing a 2nd time); a 3rd run with the same alerts sends nothing
    await req('/platform/doctor/watch', {}, OWN);
    await sleep(1500);
    const second = allMails().slice(mailsBefore).filter((m) => m.to === OWNER.email && /alerte/i.test(m.subject)).length;
    await req('/platform/doctor/watch', {}, OWN);
    await sleep(1500);
    const again = allMails().slice(mailsBefore).filter((m) => m.to === OWNER.email && /alerte/i.test(m.subject));
    check(again.length === second, 'the same alert is not e-mailed again at once', { second, now: again.length });
  }
  await pg2.end();
}

// ---------------------------------------------------------------- « Résolu » / « Ignorer »
step('control room Doctor: « Résolu » and « Ignorer » on the alerts no page can fix');
const DISMISSABLE = ['restarted', 'errors', 'courierSync', 'jobs', 'jobBacklog', 'jobFails', 'courierDelay', 'dbSlow', 'dbPoolFull', 'silentShops', 'config', 'redisOff', 'robot', 'browser', 'socialLinks', 'certs', 'backup', 'dataIssues', 'reconcile', 'lateNumbers', 'diskSoon', 'memoryLeak', 'errorsAfterUpdate', 'wal', 'errorsNew', 'trap', 'securityExam', 'securityExamStale', 'bill'];
// the list above is written by hand on purpose (a second look at every new button); it must say the same as the server's
// own list, so a new alert with buttons fails here at once, not on the day that alert first turns orange (ledger CI-01:
// « securityExam » was left out and CI went red only when the real nightly exam turned orange, 14 Dec 2026)
{
  const server = Object.keys(doc.DISMISSABLE).sort();
  const here = [...DISMISSABLE].sort();
  check(JSON.stringify(server) === JSON.stringify(here), 'the test and the server list the same alerts with buttons', { serverOnly: server.filter((x) => !here.includes(x)), testOnly: here.filter((x) => !server.includes(x)) });
}
r = await req('/platform/doctor', {}, OWN);
let D1 = r.data;
check(D1.items.every((i) => !i.actions || (DISMISSABLE.includes(i.id) && ['bad', 'warn'].includes(i.level))), 'only those alerts, and only when they are a problem, have the buttons', D1.items.filter((i) => i.actions));
check(!D1.items.find((i) => i.id === 'cpu')?.actions, 'the processor has no button (nothing to hide)');
const restarted = D1.items.find((i) => i.id === 'restarted');
check(restarted?.level === 'warn' && restarted.actions?.includes('solve'), 'just after a start: « Pilotix vient de redémarrer » can be solved', restarted);
r = await req('/platform/doctor/dismiss', { id: 'restarted', kind: 'solve' }, OWN);
check(r.status === 201 && !r.data.items.some((i) => i.id === 'restarted'), '« Résolu »: the restart alert is gone', r.data.items?.map((i) => i.id));
r = await req('/platform/doctor', {}, OWN);
check(!r.data.items.some((i) => i.id === 'restarted'), '…and stays gone on the next check');
check(r.data.score === Math.max(5, 100 - r.data.items.reduce((s, i) => s + (i.level === 'bad' ? 15 : i.level === 'warn' ? 5 : 0), 0)), 'the score counts only what is shown');
r = await req('/platform/doctor/dismiss', { id: 'config', kind: 'ignore' }, OWN);
const cm = r.data.muted?.find((m) => m.id === 'config');
check(r.status === 201 && !r.data.items.some((i) => i.id === 'config') && cm && Date.parse(cm.until) - Date.now() > 6.9 * 86400000 && cm.by === 'Owner Test', '« Ignorer »: the settings alert is hidden 7 days, listed as ignored', r.data.muted);
r = await req('/platform/doctor/dismiss', { id: 'config', kind: 'restore' }, OWN);
check(r.data.items.some((i) => i.id === 'config') && !r.data.muted?.some((m) => m.id === 'config'), '« Ré-afficher »: it is back');
const solvedAt = Date.now();
r = await req('/platform/doctor/dismiss', { id: 'errors', kind: 'solve' }, OWN);
check(r.status === 201 && r.data.items.find((i) => i.id === 'errors')?.level === 'ok', '« Résolu » on the errors: they are forgotten', r.data.items?.find((i) => i.id === 'errors'));
if (process.env.REDIS_URL) {
  // …and written down at once, so a restart does not bring them back (S-15a)
  const R = require('ioredis');
  const rc = new R(process.env.REDIS_URL);
  let snap = null;
  try {
    snap = JSON.parse((await rc.get(doc.DOCTOR_KEY)) ?? 'null');
  } catch {
    /* checked below */
  }
  rc.disconnect();
  check(snap?.at >= solvedAt && !snap.seen.some((g) => g.level === 'error'), '« Résolu » on the errors is saved at once: a restart does not bring them back', snap && { at: snap.at, solvedAt, errors: snap.seen.filter((g) => g.level === 'error').length });
}
check((await req('/platform/doctor/dismiss', { id: 'config', kind: 'solve' }, OWN)).status === 400, 'an action the alert does not allow is refused');
check((await req('/platform/doctor/dismiss', { id: 'cpu', kind: 'ignore' }, OWN)).status === 400, 'an alert a page can fix cannot be hidden');
check((await req('/platform/doctor/dismiss', { id: 'config', kind: 'delete' }, OWN)).status === 400, 'an unknown action is refused');
check((await req('/platform/doctor/dismiss', { id: 'config', kind: 'ignore' })).status === 401, 'no token: refused');
check((await req('/platform/doctor/dismiss', { id: 'config', kind: 'ignore' }, SUPPORT)).status === 403, 'support staff cannot hide alerts');

// ---------------------------------------------------------------- 4. Pilotix Doctor of a shop over HTTP
step('Pilotix Doctor of a shop');
r = await req('/rpc/stats.doctor', {}, SHOP_ADMIN);
// 15 checks, and the owner's 2 agent pay checks (people without a pay plan, payments not received)
check(r.status === 201 && Array.isArray(r.data.items) && r.data.items.length === 17 && r.data.score >= 5, 'the shop admin gets the report', r.data);
const SHOP = r.data;
const agent = (await req('/auth/login', { email: 'samira@demo.pilotix.dz', password: 'demo-pilotix' })).data.token;
r = await req('/rpc/stats.doctor', {}, agent);
check(r.status === 201 && r.data.scope?.mine === true && r.data.items.every((i) => ['confirmation', 'team'].includes(i.area)), 'a confirmation agent gets only their own work', r.data);

// ---------------------------------------------------------------- R-07b: the phone apps in use
step('control room Doctor: how many logins are on each phone app');
{
  // two builds nobody has, new at each run (the marks stay in Redis 30 days)
  const build = 100_000 + (Date.now() % 899_998);
  const say = (b, token) => req('/rpc/me.get', {}, token, { 'X-Pilotix-App': String(b) });
  const seen = async (b) => (await req('/platform/doctor', {}, OWN)).data.apps?.find((a) => a.build === b);
  await say(build, SHOP_ADMIN);
  await say(build, SHOP_ADMIN);
  await say(build, agent);
  await say(build, 'not-a-token');
  let a = await seen(build);
  check(a?.week === 2 && a?.month === 2, 'two logins, however many requests; a refused token is not counted', a);
  check((await say('86, 57', agent)).status === 201 && (await seen(build))?.week === 2, 'a wrong header: ignored, the request answered');
  await say(build + 1, agent);
  a = [(await seen(build))?.week, (await seen(build + 1))?.week];
  check(a[0] === 1 && a[1] === 1, 'an app updated: its login moves to the new build', a);
}

// ---------------------------------------------------------------- 5. the sentences
step('every sentence exists in French, English and Arabic');
const SHOP_IDS = ['stockOut', 'stockSoon', 'notCalled', 'lateCallbacks', 'confRate', 'confRateDrop', 'fakeOrders', 'weakAgents', 'meVsTeam', 'notShipped', 'stuckParcels', 'openAlerts', 'returns', 'returnsUp', 'badWilayas', 'ordersDrop', 'ordersOk', 'adIssues', 'cashLate', 'payNoPlan', 'payNotReceived'];
const SERVER_IDS = ['cpu', 'memory', 'disk', 'restarted', 'dbPing', 'dbConnections', 'dbSlow', 'dbDown', 'dbPoolFull', 'redisOff', 'redisDown', 'redis', 'workerDown', 'jobs', 'jobBacklog', 'jobFails', 'courierDelay', 'errors', 'courierSync', 'silentShops', 'config', 'turnstile', 'turnstileOff',
  // the bug detector (watchers.ts)
  'robot', 'robotWaiting', 'browser', 'smtp', 'certs', 'socialLinks', 'backup', 'dataIssues', 'diskSoon', 'memoryLeak', 'errorsAfterUpdate',
  // errors of 30 days: new since the update, or back after « Résolu » (S-15d)
  'errorsNew',
  // DATA_KEY being changed (keychange.ts, R-11b)
  'dataKey', 'dataKeyDone',
  // the stock and the money compared each night (core reconcile.ts, P2-08)
  'reconcile', 'reconcileOld', 'reconcileWaiting',
  // the team boards and the stats compared with the orders, the same night (core latecheck.ts, S-10c)
  'lateNumbers', 'lateNumbersOld', 'lateNumbersWaiting'];
// the ids the code can give (read from its source): none may be missing from the lists above
const src = readFileSync(join(ROOT, 'packages/core/src/modules/doctor.ts'), 'utf8') + readFileSync(join(ROOT, 'apps/server/src/doctor.ts'), 'utf8') + readFileSync(join(ROOT, 'apps/server/src/watchers.ts'), 'utf8') + readFileSync(join(ROOT, 'apps/server/src/keychange.ts'), 'utf8') + readFileSync(join(ROOT, 'packages/core/src/modules/reconcile.ts'), 'utf8') + readFileSync(join(ROOT, 'packages/core/src/modules/latecheck.ts'), 'utf8');
const inCode = new Set([...src.matchAll(/\bid: (?:[^,{}]*\? )?'([a-zA-Z]+)'(?: : '([a-zA-Z]+)')?/g)].flatMap((m) => [m[1], m[2]].filter(Boolean)));
for (const id of inCode) check(SHOP_IDS.includes(id) || SERVER_IDS.includes(id), `id "${id}" of the code is known to this test`);
const has = (o, path) => path.split('.').reduce((x, k) => (x && typeof x === 'object' ? x[k] : undefined), o) !== undefined;
const hasText = (o, path) => has(o, path) || has(o, `${path}_one`) || has(o, `${path}_other`);
const seen = new Set([...SHOP.items, ...R.items].map((i) => i.id));
for (const lang of ['fr', 'en', 'ar']) {
  const L = JSON.parse(readFileSync(join(ROOT, `apps/web/src/locales/${lang}/doctor.json`), 'utf8'));
  const miss = [];
  for (const id of [...SHOP_IDS, ...SERVER_IDS]) {
    for (const k of ['title', 'short']) if (!hasText(L, `c.${id}.${k}`)) miss.push(`c.${id}.${k}`);
    // the checks that can be a problem need "why" and "fix"
    if (!['confRate', 'returns', 'ordersOk'].includes(id)) for (const k of ['why', 'fix']) if (!hasText(L, `c.${id}.${k}`)) miss.push(`c.${id}.${k}`);
  }
  for (const id of seen) if (!hasText(L, `c.${id}.title`)) miss.push(`seen ${id}`);
  for (const a of ['stock', 'confirmation', 'team', 'depot', 'delivery', 'sales', 'ads', 'cash', 'server', 'database', 'jobs', 'code', 'shops', 'config']) if (!has(L, `area.${a}`)) miss.push(`area.${a}`);
  for (const j of R.jobs) if (!has(L, `job.${j.name}`)) miss.push(`job.${j.name}`);
  for (const st of ['ok', 'late', 'failing', 'waiting', 'off']) if (!has(L, `jobs.st.${st}`)) miss.push(`jobs.st.${st}`);
  for (const lv of ['bad', 'warn', 'ok', 'info']) if (!has(L, `tag.${lv}`)) miss.push(`tag.${lv}`);
  for (const k of ['say.bad', 'say.warn', 'u.days', 'u.hours', 'gauge.cores']) if (!hasText(L, k)) miss.push(k);
  if (lang === 'ar') for (const f of ['zero', 'one', 'two', 'few', 'many', 'other']) if (!has(L, `c.stockOut.title_${f}`)) miss.push(`plural ${f}`);
  check(!miss.length, `${lang}: every Doctor sentence is there`, miss);
  // {{x}} in a sentence must be a number the check sends (the sentences shown for each item's level)
  const bad = [];
  for (const i of [...SHOP.items, ...R.items]) {
    const c = L.c[i.id] ?? {};
    const keys = i.level === 'bad' || i.level === 'warn' ? ['title', i.params?.amount !== undefined ? 'whyMoney' : 'why', 'fix'] : [i.level === 'info' ? 'info' : 'okTitle', 'short'];
    for (const k of keys) {
      const texts = Object.entries(c).filter(([kk]) => kk === k || kk.startsWith(`${k}_`)).map(([, v]) => String(v));
      for (const t of texts) for (const m of t.matchAll(/\{\{(\w+)\}\}/g)) if (m[1] !== 'count' && !(m[1] in (i.params ?? {}))) bad.push(`${i.id} (${i.level}).${k}: {{${m[1]}}}`);
    }
  }
  check(!bad.length, `${lang}: no sentence waits for a number that never comes`, bad);
  const plat = JSON.parse(readFileSync(join(ROOT, `apps/web/src/locales/${lang}/platform.json`), 'utf8'));
  const dash = JSON.parse(readFileSync(join(ROOT, `apps/web/src/locales/${lang}/dashboard.json`), 'utf8'));
  check(!!plat.nav.doctor && !!dash.areas.doctor, `${lang}: the menu names (control room, dashboard tab)`);
}

console.log(failed ? `\n${failed} check(s) failed` : '\nAll Doctor checks passed');
process.exit(failed ? 1 : 0);
