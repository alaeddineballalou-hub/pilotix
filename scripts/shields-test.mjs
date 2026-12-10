// Check of the Pilotix shield (ledger P1-00; built core in packages/core/dist, built server in apps/server/dist):
//   1. the rules: which paths a shield may cover, how a request's path is read, which shield catches a request
//   2. the server's own hook on a small Fastify app: « Bloquer » answers 503 with Retry-After, « Surveiller » blocks
//      nothing and counts, the end time lifts it on the second, the protected doors always answer, the counts reach the
//      database, a database that does not answer keeps the last list
//   3. end to end on a running server (API, DATABASE_URL: CI job « Server »): a shield put up from the control room
//      closes its door within 10 s, « Lever » opens it again, the protected routes refuse a shield, the journal has it
//   node scripts/shields-test.mjs
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(join(ROOT, 'apps/server/package.json'));
require('reflect-metadata');
let failed = 0;
function check(cond, label, extra) {
  console.log(`${cond ? '✓' : '✗'} ${label}${!cond && extra !== undefined ? ` — ${JSON.stringify(extra).slice(0, 400)}` : ''}`);
  if (!cond) failed++;
}
const step = (s) => console.log(`→ ${s}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const MIN = 60_000;

const core = require(join(ROOT, 'packages/core/dist/index.js'));
const S = require(join(ROOT, 'apps/server/dist/shields.js'));

// ---------------------------------------------------------------- 1. the rules
step('the rules: paths, protected doors, which shield catches a request');
{
  const ok = (raw) => {
    try {
      return core.cleanShieldPath(raw);
    } catch (e) {
      return `!${e.message}`;
    }
  };
  check(ok('/api/hooks/cron') === '/api/hooks/cron', 'an exact path');
  check(ok(' /API/Hooks/Orders/* ') === '/api/hooks/orders/*', 'a prefix: trimmed, lower case, its slash kept');
  check(ok('/api/rpc/orders.create') === '/api/rpc/orders.create', 'one action of the app');
  for (const bad of ['', '/health', '/api/', '/api/*', '/*', '*', '/api/hooks/*/x', '/api/hooks?key=1', '/api/hooks x', '/api/s/boutique/hooks/cron', 'x'.repeat(201)])
    check(ok(bad).startsWith('!'), `refused: « ${bad.slice(0, 40)} »`, ok(bad));
  for (const prot of ['/api/health', '/api/health/', '/API/HEALTH', '/api/h*', '/api/platform/auth/login', '/api/platform/auth/*', '/api/platform/*', '/api/platform/rpc/*', '/api/platform/rpc/p.*', '/api/platform/rpc/p.shields.add', '/api/platform/rpc/p.shields.*', '/api/platform/rpc/p.me', '/api/platform/rpc/p.dashboard', '/api/platform/./auth/login', '/api/x/../health'])
    check(/ne peut pas être fermée/.test(ok(prot)), `a protected door refuses a shield: ${prot}`, ok(prot));
  check(ok('/api/platform/rpc/p.shops.create') === '/api/platform/rpc/p.shops.create', 'another control-room action can be closed');

  const now = Date.parse('2026-12-04T10:00:00Z');
  const end = new Date(now + 30 * MIN).toISOString();
  const sh = (method, path, mode = 'block', extra = {}) => ({ id: Math.floor(Math.random() * 1e6), method, path, mode, endsAt: end, liftedAt: null, reason: 'test', ...extra });
  const cron = sh('POST', '/api/hooks/cron');
  const orders = sh('*', '/api/hooks/orders/*');
  const list = [cron, orders];
  check(core.shieldFor(list, 'POST', '/api/hooks/cron?key=abc', now) === cron, 'exact path, query ignored');
  check(core.shieldFor(list, 'GET', '/api/hooks/cron', now) === null, 'another method passes');
  check(core.shieldFor(list, 'POST', '/api/hooks/cron/x', now) === null, 'exact means exact');
  check(core.shieldFor(list, 'POST', '/api/hooks/orders/site-1', now) === orders, 'a prefix catches what is under it');
  check(core.shieldFor(list, 'POST', '/api/s/ma-boutique/hooks/orders/site-1', now) === orders, 'the same door of another shop (/api/s/<shop>/…)');
  check(core.shieldFor(list, 'POST', '//api//hooks/./orders/x', now) === orders, 'double slashes and « . » do not get past it');
  check(core.shieldFor(list, 'POST', '/api/hooks/%63ron', now) === cron, 'percent-escapes do not get past it');
  check(core.shieldFor(list, 'POST', '/api/hooks/x/../cron', now) === cron, '« .. » does not get past it');
  check(core.shieldFor(list, 'POST', '/API/HOOKS/CRON', now) === cron, 'capitals do not get past it');
  check(core.shieldFor(list, 'POST', '/api/hooks/orders/%2e%2e', now) === orders && core.shieldFor(list, 'POST', '/api/hooks/orders/..', now) === orders, '« .. » at the end does not get out of a prefix the router still sends there (review round 2)');
  check(core.shieldFor([sh('*', '/api/hooks/*')], 'GET', '/api/hooks/a/%2e%2e/%2e%2e/rpc/x', now) !== null && core.shieldFor([sh('*', '/api/*')], 'GET', '/api/health', now) === null, '… nor in the middle, and /api/health itself stays open');
  check(core.shieldFor(list, 'POST', 'http://evil.example/api/hooks/cron', now) === cron && core.shieldFor(list, 'POST', 'HTTPS://x:1/api/hooks/cron?k=1', now) === cron, 'an absolute-form request line does not get past it (review round 1)');
  check(core.shieldFor([sh('*', '/api/*')], 'GET', 'http://evil.example/api/health', now) === null, '… nor turns a protected door into a closed one');
  check(core.shieldFor([sh('GET', '/api/lp/x')], 'HEAD', '/api/lp/x', now) !== null, 'GET covers HEAD (the same route)');
  check(core.shieldFor(list, 'POST', '/api/hooks/cron', now + 30 * MIN) === null, 'the end time lifts it');
  check(core.shieldFor([sh('POST', '/api/hooks/cron', 'block', { liftedAt: new Date(now).toISOString() })], 'POST', '/api/hooks/cron', now) === null, 'a lifted shield catches nothing');
  const watch = sh('POST', '/api/hooks/cron', 'watch');
  check(core.shieldFor([watch, cron], 'POST', '/api/hooks/cron', now) === cron, '« Bloquer » wins over « Surveiller »');
  check(core.shieldFor([watch], 'POST', '/api/hooks/cron', now) === watch, '« Surveiller » alone is found (to count)');
  // a shield written straight into the table (never through the control room) still never closes a protected door
  const wide = [sh('*', '/api/*'), sh('*', '/*')];
  for (const p of ['/api/health', '/api/platform/auth/login', '/api/platform/auth/code', '/api/platform/rpc/p.shields.lift', '/api/platform/rpc/p.me', '/api/s/x/../../health'])
    check(core.shieldFor(wide, 'POST', p, now) === null, `never closed, whatever the table holds: ${p}`);
  check(core.shieldFor(wide, 'POST', '/api/rpc/orders.list', now) !== null, '… while the rest is');
  check(core.shieldRetryAfter({ endsAt: end }, now) === 1800, 'Retry-After: until the end');
  check(core.shieldRetryAfter({ endsAt: new Date(now + 5 * 3600_000).toISOString() }, now) === 3600 && core.shieldRetryAfter({ endsAt: new Date(now + 5000).toISOString() }, now) === 60, '… an hour at most, a minute at least');
}

// ---------------------------------------------------------------- 2. the hook on a small Fastify app, the database
step('the server hook: 503 + Retry-After, « Surveiller » counts, the end time, the protected doors');
const { PGlite } = await import(pathToFileURL(createRequire(join(ROOT, 'packages/core/package.json')).resolve('@electric-sql/pglite')).href);
const t = core.pgliteTenancy(new PGlite());
await core.migrate(t.shop('public'), (sql) => t.exec('public', sql));
await core.seedBase(t.shop('public'), { email: 'owner@boutique.dz', password: 'Owner-Password-1', name: 'Amine' });
await core.migrateAll(t);
const { staff } = await core.staffLogin(t, 'owner@boutique.dz', 'Owner-Password-1');
let clock = Date.now();
const owner = { t, staff, now: () => clock };
const p = (name, input = {}) => core.platformCall(name, owner, input);
{
  const gate = new S.ShieldGate();
  const fastify = require('fastify')();
  S.guardRequests(fastify, gate, ['https://pilotix.online']);
  let handled = 0;
  for (const url of ['/api/hooks/cron', '/api/hooks/orders/:id', '/api/health', '/api/platform/auth/login', '/api/rpc/:name'])
    fastify.route({ method: ['GET', 'POST'], url, handler: async () => (handled++, { ok: true }) });
  await fastify.ready();
  const hit = (method, url, headers = {}) => fastify.inject({ method, url, headers, payload: method === 'POST' ? {} : undefined });

  // the control room puts one up (watch first)
  const w = await p('p.shields.add', { method: 'POST', path: '/api/hooks/cron', mode: 'watch', reason: 'faux appels', minutes: 30 });
  check(w.mode === 'watch' && w.path === '/api/hooks/cron', 'put up from the control room');
  await gate.refresh(t, clock);
  let r = await hit('POST', '/api/hooks/cron');
  check(r.statusCode === 200 && handled === 1, '« Surveiller » blocks nothing', r.statusCode);
  await hit('POST', '/api/hooks/cron');
  await gate.refresh(t, clock);
  const counted = (await p('p.shields.list')).active.find((s) => s.id === w.id);
  check(counted?.hits === 2 && counted.lastHitAt, '… and counts what it would have blocked (written to the database)', counted);

  await p('p.shields.mode', { id: w.id, mode: 'block' });
  r = await hit('POST', '/api/hooks/cron');
  check(r.statusCode === 200, 'not yet in this process before its next read (10 s at most)');
  await gate.refresh(t, clock);
  const before = handled;
  r = await hit('POST', '/api/hooks/cron');
  check(r.statusCode === 503 && handled === before, '« Bloquer »: 503, the route never runs', r.statusCode);
  check(Number(r.headers['retry-after']) >= 60 && Number(r.headers['retry-after']) <= 3600, 'with Retry-After', r.headers['retry-after']);
  check(/fermée un moment/.test(r.json().message), 'and a plain French message', r.json());
  r = await hit('GET', '/api/hooks/cron');
  check(r.statusCode === 200, 'another method of the same path passes');
  r = await hit('POST', '/api/hooks/cron', { origin: 'https://pilotix.online' });
  check(r.statusCode === 503 && r.headers['access-control-allow-origin'] === 'https://pilotix.online', 'the site itself can read the 503 (CORS)', r.headers);
  r = await hit('POST', '/api/hooks/cron', { origin: 'https://evil.example' });
  check(r.statusCode === 503 && !r.headers['access-control-allow-origin'], '… another site cannot');
  check(core.shieldFor([{ method: '*', path: '/api/hooks/*', mode: 'block', endsAt: new Date(clock + MIN).toISOString(), liftedAt: null }], 'OPTIONS', '/api/hooks/cron', clock) === null, 'a browser CORS check (OPTIONS) is never stopped');

  // a shield on the whole API written straight into the table: the protected doors still answer
  await t.platform.query(`INSERT INTO platform.shields (method, path, mode, reason, ends_at) VALUES ('*', '/api/*', 'block', 'test', now() + interval '1 hour')`);
  await gate.refresh(t, clock);
  check((await hit('GET', '/api/health')).statusCode === 200, '/api/health always answers');
  check((await hit('POST', '/api/platform/auth/login')).statusCode === 200, 'the Pilotix team’s login always answers');
  check((await hit('POST', '/api/rpc/orders.list')).statusCode === 503, 'the rest of the API is closed by it');
  await t.platform.query(`UPDATE platform.shields SET lifted_at = now() WHERE path = '/api/*'`);

  // the end time: lifts itself on the second, even before the next read
  const s2 = await p('p.shields.add', { method: '*', path: '/api/hooks/orders/*', mode: 'block', reason: 'commandes en masse', minutes: 5 });
  await gate.refresh(t, clock);
  check((await hit('POST', '/api/hooks/orders/12')).statusCode === 503, 'a prefix shield closes its door');
  const real = Date.now;
  Date.now = () => Date.parse(s2.endsAt) + 1000;
  try {
    check((await hit('POST', '/api/hooks/orders/12')).statusCode === 200, 'its end time opens it again at once');
  } finally {
    Date.now = real;
  }

  // « Lever »
  await p('p.shields.lift', { id: w.id });
  await gate.refresh(t, clock);
  check((await hit('POST', '/api/hooks/cron')).statusCode === 200, '« Lever » opens it again');
  await assertRejects(() => p('p.shields.lift', { id: w.id }), /déjà levé/, 'lifting twice: refused');

  // the database does not answer: the last list stays applied
  await p('p.shields.add', { method: 'POST', path: '/api/hooks/cron', mode: 'block', reason: 'encore', minutes: 30 });
  await gate.refresh(t, clock);
  const broken = { platform: { query: async () => Promise.reject(new Error('down')) } };
  await gate.refresh(broken, clock);
  check((await hit('POST', '/api/hooks/cron')).statusCode === 503, 'a database that does not answer keeps the last list');
  await gate.refresh(t, clock);

  // the Doctor shows every live shield
  const item = S.shieldItem(gate.live(clock), clock);
  check(item.id === 'shields' && item.level === 'warn' && item.list.length === gate.live(clock).length && item.href === '#/platform/shields', 'the Doctor lists the live shields', item);
  check(S.shieldItem([], clock).level === 'ok', '… and says when there is none');
  await fastify.close();
}

step('the control room: checks, limits, who, the journal');
{
  await assertRejects(() => p('p.shields.add', { method: '*', path: '/api/health', mode: 'block', reason: 'test', minutes: 30 }), /ne peut pas être fermée/, 'a protected door refuses a shield');
  await assertRejects(() => p('p.shields.add', { method: '*', path: '/api/hooks/cron', mode: 'block', reason: 'test', minutes: 24 * 60 + 1 }), /24 h/, 'more than 24 h: refused');
  await assertRejects(() => p('p.shields.add', { method: '*', path: '/api/hooks/cron', mode: 'block', reason: '', minutes: 30 }), /raison/, 'no reason: refused');
  await assertRejects(() => p('p.shields.add', { method: 'TRACE', path: '/api/hooks/cron', mode: 'block', reason: 'test', minutes: 30 }), /.+/, 'an unknown method: refused');
  await p('p.staff.save', { name: 'Sara', email: 'sara@pilotix.dz', role: 'support', active: true, password: 'Sara-Password-1' });
  const support = { t, staff: (await core.staffLogin(t, 'sara@pilotix.dz', 'Sara-Password-1')).staff, now: () => clock };
  await assertRejects(() => core.platformCall('p.shields.list', support, {}), /Réservé/, 'support staff cannot see or put shields');
  await assertRejects(() => core.platformCall('p.shields.add', support, { method: '*', path: '/api/hooks/cron', mode: 'block', reason: 'test', minutes: 30 }), /Réservé/, '…nor put one up');
  const log = await p('p.audit.list', { limit: 50 });
  for (const a of ['shields.add', 'shields.mode', 'shields.lift']) check(log.some((x) => x.action === a), `the journal has « ${a} »`);
  clock += 6 * MIN; // the 5-minute prefix shield has ended by itself
  const list = await p('p.shields.list');
  check(list.ended.some((s) => s.liftedAt) && list.ended.some((s) => !s.liftedAt), 'the list keeps the lifted and the ended ones', list.ended.length);
}

async function assertRejects(fn, re, label) {
  try {
    await fn();
    check(false, label, 'no error');
  } catch (e) {
    check(re.test(e?.message ?? ''), label, e?.message);
  }
}

// ---------------------------------------------------------------- 3. end to end on a running server
const API = process.env.API || 'http://localhost:3000/api';
let up = false;
try {
  up = (await fetch(`${API}/health`)).ok;
} catch {
  up = false;
}
if (!up || !process.env.DATABASE_URL) console.log('→ (no running server with DATABASE_URL: part 3 skipped, it runs in CI)');
else {
  step('end to end: from the control room to every request within 10 s');
  const { staffLogin } = await import('./mailbox.mjs');
  const { Pool } = require('pg');
  const bcrypt = require(createRequire(join(ROOT, 'packages/core/package.json')).resolve('bcryptjs'));
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  const run = Date.now().toString(36);
  const OWNER = { email: `shield-${run}@pilotix.test`, password: 'Owner-Password-1' };
  await pool.query(`INSERT INTO platform.staff (name, email, password_hash, role) VALUES ('Shield Test', $1, $2, 'owner')`, [OWNER.email, await bcrypt.hash(OWNER.password, 10)]);
  await pool.end();
  const req = async (path, body, token) => {
    const r = await fetch(API + path, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body ?? {}) });
    let data = await r.text();
    try {
      data = JSON.parse(data);
    } catch {
      /* text */
    }
    return { status: r.status, data, retry: r.headers.get('retry-after') };
  };
  const OWN = (await staffLogin(API, OWNER.email, OWNER.password)).data.token;
  check(!!OWN, 'the owner logs in to the control room');
  const door = `/hooks/cron`;
  const before = (await req(door, {})).status;
  check(before !== 503, `the door answers as usual first (${before})`);
  const add = await req('/platform/rpc/p.shields.add', { method: 'POST', path: `/api${door}`, mode: 'block', reason: 'test de bout en bout', minutes: 5 }, OWN);
  check(add.status === 201 && add.data.id, 'put up from the control room', add.data);
  const t0 = Date.now();
  let closed = false;
  while (Date.now() - t0 < 12_000) {
    const r = await req(door, {});
    if (r.status === 503) {
      closed = true;
      check(Number(r.retry) >= 60, 'with Retry-After', r.retry);
      break;
    }
    await sleep(500);
  }
  check(closed && Date.now() - t0 <= 11_000, `closed within 10 s (${Date.now() - t0} ms)`);
  check((await fetch(`${API}/health`)).ok, '/api/health still answers');
  const prot = await req('/platform/rpc/p.shields.add', { method: '*', path: '/api/platform/auth/login', mode: 'block', reason: 'test', minutes: 5 }, OWN);
  check(prot.status === 400 && /ne peut pas être fermée/.test(prot.data?.message ?? ''), 'a protected route refuses a shield', prot);
  const lift = await req('/platform/rpc/p.shields.lift', { id: add.data.id }, OWN);
  check(lift.status === 201 && lift.data.liftedAt, '« Lever »', lift.data);
  const t1 = Date.now();
  let open = false;
  while (Date.now() - t1 < 12_000) {
    if ((await req(door, {})).status !== 503) {
      open = true;
      break;
    }
    await sleep(500);
  }
  check(open, `opened again within 10 s (${Date.now() - t1} ms)`);
  const doctor = await req('/platform/doctor', {}, OWN);
  check(doctor.data?.items?.some((i) => i.id === 'shields'), 'the Doctor has its shields line');
}

console.log(failed ? `\n${failed} check(s) failed` : '\nall shield checks passed');
process.exit(failed ? 1 : 0);
