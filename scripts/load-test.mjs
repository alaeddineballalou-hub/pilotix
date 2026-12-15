#!/usr/bin/env node
// Load test (ledger R-08), on LOCAL STAGING ONLY: how many people Pilotix holds at once. Never on pilotix.online.
//
//   TRUST_PROXY=loopback bash scripts/staging-local.sh --big --keep     staging with P4-01's big made-up data
//   DATABASE_URL=postgres://pilotix:pilotix_staging@127.0.0.1:55432/pilotix node scripts/load-test.mjs
//
// Plays people at the same time, at each level of LEVELS (default 100, 500, 1000), HOLD seconds each (default 60):
//   - agents at work (AGENT_SHARE of them, default 30 %): the load shops' confirmation agents (seed:load), each with its
//     live-updates connection open (Socket.IO /live), list « à appeler » (orders.list), open an order (orders.get), read
//     the counts (orders.counts) and confirm some (orders.setConf), with a few seconds' pause between clicks like a person;
//   - customers on a landing page (the others): the demo shop's live pages: view the page (GET lp/:slug), read the
//     page's signed challenge the way the browser does, wait like a person filling the form, solve the page's small
//     proof of work and order (POST lp/:slug/order); then the next customer.
// Each made-up person has its own address (X-Forwarded-For, which only a server started with TRUST_PROXY believes), as
// real customers do: the per-address limits (shared › rate-limits.ts) are not what this measures.
//
// Records per level: p50 / p95 / p99 per action, error rate, requests per second, the server's memory, the database's
// open connections (DATABASE_URL), live connections that failed; and the first thing that breaks (a level with more
// than MAX_ERRORS of its requests failed, or p95 above SLOW_MS, stops the climb). Writes .staging/load-<time>.json and
// prints a Markdown summary for docs/load.md. Made-up data only, its own made-up phones (06 99…).
import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import vm from 'node:vm';
import os from 'node:os';
import { monitorEventLoopDelay } from 'node:perf_hooks';

const API = (process.env.API || 'http://localhost:3100/api').replace(/\/+$/, '');
const host = new URL(API).hostname;
if (!['localhost', '127.0.0.1', '::1', '[::1]'].includes(host)) {
  console.error(`refused: ${host} is not local staging (this test never runs on a live server)`);
  process.exit(2);
}
const ORIGIN = new URL(API).origin;
const LOCAL = ['localhost', '127.0.0.1', '::1', '[::1]'];
if (process.env.DATABASE_URL && !LOCAL.includes(new URL(process.env.DATABASE_URL).hostname)) {
  console.error('refused: DATABASE_URL is not local staging');
  process.exit(2);
}
const LEVELS = (process.env.LEVELS || '100,500,1000').split(',').map(Number).filter((n) => n > 0);
const HOLD = Number(process.env.HOLD || 60) * 1000;
const RAMP = Number(process.env.RAMP || 10) * 1000;
const AGENT_SHARE = Number(process.env.AGENT_SHARE || 0.3);
const SHOPS = Number(process.env.LOAD_SHOPS || 5);
const AGENTS = Number(process.env.LOAD_AGENTS || 40);
const MAX_ERRORS = Number(process.env.MAX_ERRORS || 0.05);
const SLOW_MS = Number(process.env.SLOW_MS || 2000);
const TIMEOUT = 30_000;
const PASS = 'demo-pilotix';
const UA = 'Mozilla/5.0 (Linux; Android 13; SM-A145F) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36';

const require = createRequire(new URL('../apps/web/package.json', import.meta.url));
const { io } = require('socket.io-client');
const pg = createRequire(new URL('../apps/server/package.json', import.meta.url))('pg');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const rnd = (a, b) => a + Math.random() * (b - a);
const pick = (a) => a[Math.floor(Math.random() * a.length)];

// ---------------------------------------------------------------- measures
let stats = null;
function newStats() {
  return { t: {}, codes: {}, errors: 0, refused: 0, refusedWhy: {}, requests: 0, samples: [], socketFail: 0, socketOk: 0, events: 0, orders: 0, firstErrors: [] };
}
// A failure: the server failed (5xx), refused for load (429), lost a session (401 / 403), or did not answer in time.
// A 400 / 404 / 409 is the app's own answer to that click (e.g. an order another agent changed meanwhile): counted
// apart as « refused », with its message, not as a failure.
const failed = (code) => typeof code !== 'number' || code >= 500 || code === 429 || code === 401 || code === 403;
function note(action, ms, code, body = '') {
  if (!stats) return;
  (stats.t[action] ||= []).push(ms);
  const k = `${action} ${code}`;
  stats.codes[k] = (stats.codes[k] || 0) + 1;
  stats.requests++;
  if (failed(code)) {
    stats.errors++;
    if (stats.firstErrors.length < 10) stats.firstErrors.push(`${new Date().toISOString()} ${action} → ${code} ${String(body).slice(0, 160)}`);
  } else if (code >= 400) {
    stats.refused++;
    const m = `${action} → ${code} ${String(body).slice(0, 160)}`;
    stats.refusedWhy[m] = (stats.refusedWhy[m] || 0) + 1;
  }
}
async function timed(action, url, init) {
  const t0 = performance.now();
  let code = 0;
  try {
    const r = await fetch(url, { ...init, signal: AbortSignal.timeout(TIMEOUT) });
    code = r.status;
    const body = await r.text();
    note(action, performance.now() - t0, code, body);
    return { code, body };
  } catch (e) {
    code = e?.name === 'TimeoutError' ? 'timeout' : `net:${e?.cause?.code || e?.name || 'error'}`;
    note(action, performance.now() - t0, code);
    return { code, body: '' };
  }
}
const pct = (a, p) => (a.length ? a[Math.min(a.length - 1, Math.floor((a.length - 1) * p))] : null);

// ---------------------------------------------------------------- made-up addresses and phones
let ipSeq = 0;
const nextIp = () => {
  const n = ++ipSeq;
  return `10.${100 + Math.floor(n / 65536) % 100}.${Math.floor(n / 256) % 256}.${n % 256}`;
};
const phone = () => `0699${String(Math.floor(Math.random() * 1e6)).padStart(6, '0')}`;

// ---------------------------------------------------------------- setup: agents' sessions, the pages
async function login(email, ip) {
  const r = await fetch(`${API}/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': ip }, body: JSON.stringify({ email, password: PASS }) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.token) throw new Error(`login ${email}: ${r.status} ${JSON.stringify(j).slice(0, 200)}`);
  return j.token;
}
async function rpc(tok, name, body, ip, action = name) {
  const r = await timed(action, `${API}/rpc/${name}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${tok}`, 'Content-Type': 'application/json', 'X-Forwarded-For': ip },
    body: JSON.stringify(body ?? {}),
  });
  let j = null;
  try { j = JSON.parse(r.body); } catch {}
  return { code: r.code, j };
}

const agents = [];
console.log(`load test on ${API}: levels ${LEVELS.join(', ')}, ${HOLD / 1000} s each, ${Math.round(AGENT_SHARE * 100)} % agents`);
for (let s = 1; s <= SHOPS; s++)
  for (let a = 1; a <= AGENTS; a++) {
    const email = `agent${a}@load-${s}.pilotix.test`;
    const ip = `10.20.${s}.${a}`;
    try {
      agents.push({ email, ip, token: await login(email, ip) });
    } catch (e) {
      console.error(String(e.message));
      if (!agents.length && a === 1 && s === 1) process.exit(1);
    }
  }
console.log(`${agents.length} agents logged in`);
const admin = await login('admin@demo.pilotix.dz', '10.20.0.1');
const pagesR = await rpc(admin, 'landing.list', {}, '10.20.0.1');
const pages = (Array.isArray(pagesR.j) ? pagesR.j : []).filter((p) => p.active).map((p) => p.slug);
if (!pages.length) throw new Error('no live landing page in the demo shop (seed:demo)');
console.log(`${pages.length} landing pages: ${pages.slice(0, 5).join(', ')}…`);

function readPage(html) {
  const m = html.match(/<script>(\(function\(\)\{var a=[\s\S]*?)<\/script>/);
  if (!m) return null;
  const ctx = { document: { write() {} } };
  ctx.window = ctx;
  vm.createContext(ctx);
  vm.runInContext(m[1], ctx, { timeout: 2000 });
  return ctx.__LP ?? null;
}
const zeroBits = (hex) => {
  let n = 0;
  for (const ch of hex) {
    const v = parseInt(ch, 16);
    if (v === 0) { n += 4; continue; }
    return n + Math.clz32(v) - 28;
  }
  return n;
};
const solve = (ch, bits) => {
  for (let n = 0; ; n++) if (zeroBits(createHash('sha256').update(`${ch}:${n}`).digest('hex')) >= bits) return String(n);
};

// ---------------------------------------------------------------- the made-up people
let level = 0;
let running = false;
const on = (lv) => running && level === lv;
async function agentLoop(ag, lv) {
  const sock = io(ORIGIN, { path: '/live', auth: { token: ag.token }, transports: ['websocket'], reconnection: false, extraHeaders: { 'X-Forwarded-For': ag.ip } });
  let opened = false;
  sock.on('connect', () => { opened = true; if (stats) stats.socketOk++; });
  sock.on('connect_error', () => { if (stats) stats.socketFail++; });
  sock.on('disconnect', () => { if (on(lv) && opened && stats) stats.socketFail++; });
  sock.on('event', () => { if (stats) stats.events++; });
  try {
    while (on(lv)) {
      const list = await rpc(ag.token, 'orders.list', { pageSize: 50, conf: ['new'] }, ag.ip);
      await sleep(rnd(1000, 3000));
      if (!on(lv)) break;
      const rows = list.j?.rows ?? [];
      if (rows.length) {
        const o = pick(rows);
        await rpc(ag.token, 'orders.get', { id: o.id }, ag.ip);
        await sleep(rnd(2000, 5000));
        if (!on(lv)) break;
        if (Math.random() < 0.3) await rpc(ag.token, 'orders.setConf', { ids: [o.id], status: 'confirmed' }, ag.ip);
      }
      if (Math.random() < 0.3) await rpc(ag.token, 'orders.counts', {}, ag.ip);
      await sleep(rnd(1000, 3000));
    }
  } finally {
    sock.close();
  }
}
async function customerLoop(lv) {
  while (on(lv)) {
    const ip = nextIp();
    const slug = pick(pages);
    const h = { 'User-Agent': UA, 'X-Forwarded-For': ip, 'Accept-Language': 'fr,ar;q=0.8' };
    const page = await timed('lp page', `${API}/lp/${slug}`, { headers: { ...h, Accept: 'text/html' } });
    let C = null;
    try { C = page.code === 200 ? readPage(page.body) : null; } catch {}
    if (!C?.ch) { await sleep(rnd(1000, 3000)); continue; }
    await sleep(rnd(8000, 20000)); // reading the page, filling the form
    if (!on(lv)) break;
    const variant = Array.isArray(C.vi) && C.vi.length ? (C.vi[0]?.id ?? null) : null;
    const body = {
      name: 'Client Charge', phone: phone(), wilaya: 16, commune: 'Hydra', variant, qty: 1, hp: '',
      ch: C.ch, pw: solve(C.ch, Number(C.bits) || 13), t: 15_000, ki: 30, wd: false, sc: 60, ps: false, tz: 'Africa/Algiers', mt: 5,
      fp: `fp${ip}`, did: `d${ip}`, vid: C.vid || '', utm: {}, url: `${ORIGIN}/lp/${slug}`,
    };
    const r = await timed('lp order', `${API}/lp/${slug}/order`, { method: 'POST', headers: { ...h, 'Content-Type': 'application/json', 'Sec-Fetch-Site': 'same-origin' }, body: JSON.stringify(body) });
    if (typeof r.code === 'number' && r.code >= 200 && r.code < 300 && stats) stats.orders++;
    await sleep(rnd(1000, 4000));
  }
}

// ---------------------------------------------------------------- the server's memory, the database's connections
function serverPid() {
  if (process.env.SERVER_PID) return Number(process.env.SERVER_PID);
  const port = new URL(API).port || '80';
  try {
    if (os.platform() === 'win32') {
      const out = execFileSync('powershell', ['-NoProfile', '-Command', `(Get-NetTCPConnection -LocalPort ${port} -State Listen | Select-Object -First 1).OwningProcess`], { encoding: 'utf8' });
      return Number(out.trim()) || null;
    }
    const out = execFileSync('sh', ['-c', `ss -ltnpH "sport = :${port}" | grep -o 'pid=[0-9]*' | head -1 | cut -d= -f2`], { encoding: 'utf8' });
    return Number(out.trim()) || null;
  } catch {
    return null;
  }
}
const PID = serverPid();
/** the server's memory (MB) and the CPU time it has used so far (ms; one core busy for 1 s = 1000) */
function serverUse() {
  if (!PID) return { mb: null, cpuMs: null };
  try {
    if (os.platform() === 'win32') {
      const out = execFileSync('powershell', ['-NoProfile', '-Command', `$p = Get-Process -Id ${PID}; "$($p.WorkingSet64) $($p.TotalProcessorTime.TotalMilliseconds)"`], { encoding: 'utf8' });
      const [ws, cpu] = out.trim().split(/\s+/).map(Number);
      return { mb: Math.round(ws / 1048576), cpuMs: cpu };
    }
    const m = readFileSync(`/proc/${PID}/status`, 'utf8').match(/VmRSS:\s+(\d+)/);
    const st = readFileSync(`/proc/${PID}/stat`, 'utf8').split(') ')[1].split(' ');
    return { mb: m ? Math.round(Number(m[1]) / 1024) : null, cpuMs: (Number(st[11]) + Number(st[12])) * 10 };
  } catch {
    return { mb: null, cpuMs: null };
  }
}
const memMB = () => serverUse().mb;
const db = process.env.DATABASE_URL ? new pg.Client({ connectionString: process.env.DATABASE_URL }) : null;
if (db) await db.connect();
async function dbConns() {
  if (!db) return null;
  const r = await db.query(`SELECT count(*)::int AS n, count(*) FILTER (WHERE state = 'active')::int AS active,
    count(*) FILTER (WHERE wait_event_type = 'Lock')::int AS locked FROM pg_stat_activity WHERE datname = current_database() AND pid <> pg_backend_pid()`);
  return r.rows[0];
}

// ---------------------------------------------------------------- the levels
const results = [];
for (const atOnce of LEVELS) {
  const lv = ++level;
  const nAgents = Math.round(atOnce * AGENT_SHARE);
  const nCust = atOnce - nAgents;
  console.log(`\n== ${atOnce} at once (${nAgents} agents, ${nCust} customers): ramp ${RAMP / 1000} s, hold ${HOLD / 1000} s`);
  stats = newStats();
  running = true;
  const t0 = Date.now();
  const loops = [];
  for (let i = 0; i < atOnce; i++) {
    const delay = (RAMP * i) / atOnce;
    loops.push(sleep(delay).then(() => (on(lv) ? (i < nAgents ? agentLoop(agents[i % agents.length], lv) : customerLoop(lv)) : null)));
  }
  const use0 = serverUse();
  const mem0 = use0.mb;
  let memMax = mem0;
  // this test's own program: when its clock runs late, the times it measures are too long (the test, not the server)
  const lag = monitorEventLoopDelay({ resolution: 20 });
  lag.enable();
  let cpuMax = 0;
  let last = use0;
  let lastAt = Date.now();
  let conns = { n: 0, active: 0, locked: 0 };
  while (Date.now() - t0 < RAMP + HOLD) {
    await sleep(2000);
    const u = serverUse();
    const m = u.mb;
    if (m != null) memMax = Math.max(memMax ?? 0, m);
    if (u.cpuMs != null && last.cpuMs != null) cpuMax = Math.max(cpuMax, Math.round(((u.cpuMs - last.cpuMs) / Math.max(1, Date.now() - lastAt)) * 100));
    last = u;
    lastAt = Date.now();
    const c = await dbConns().catch(() => null);
    if (c) conns = { n: Math.max(conns.n, c.n), active: Math.max(conns.active, c.active), locked: Math.max(conns.locked, c.locked) };
    if (Math.round((Date.now() - t0) / 2000) % 5 === 0) console.log(`  ${Math.round((Date.now() - t0) / 1000)} s · ${stats.requests} requests · ${stats.errors} errors · memory ${m ?? '?'} MB · db ${c ? `${c.n} open, ${c.active} busy` : '?'}`);
  }
  running = false;
  const secs = (Date.now() - t0) / 1000;
  lag.disable();
  const cpuAvg = use0.cpuMs != null && last.cpuMs != null ? Math.round(((last.cpuMs - use0.cpuMs) / (secs * 1000)) * 100) : null;
  const clientLagP99 = Math.round(lag.percentile(99) / 1e6);
  await Promise.race([Promise.all(loops), sleep(TIMEOUT + 5000)]);
  const actions = {};
  for (const [a, arr] of Object.entries(stats.t)) {
    arr.sort((x, y) => x - y);
    actions[a] = { n: arr.length, p50: Math.round(pct(arr, 0.5)), p95: Math.round(pct(arr, 0.95)), p99: Math.round(pct(arr, 0.99)), max: Math.round(arr[arr.length - 1]) };
  }
  const all = Object.values(stats.t).flat().sort((x, y) => x - y);
  const res = {
    level: atOnce, agents: nAgents, agentAccounts: Math.min(nAgents, agents.length), customers: nCust, seconds: Math.round(secs), requests: stats.requests, rps: Math.round((stats.requests / secs) * 10) / 10,
    errors: stats.errors, errorRate: stats.requests ? Math.round((stats.errors / stats.requests) * 10000) / 100 : 0,
    refused: stats.refused, refusedWhy: stats.refusedWhy,
    p95: Math.round(pct(all, 0.95) ?? 0), actions, codes: stats.codes, ordersPlaced: stats.orders,
    live: { ok: stats.socketOk, failed: stats.socketFail, events: stats.events },
    memoryMB: { start: mem0, max: memMax }, dbConnections: conns, firstErrors: stats.firstErrors,
    serverCpu: { avgPct: cpuAvg, maxPct: cpuMax }, clientLagP99Ms: clientLagP99,
  };
  results.push(res);
  console.log(`\n  p95 ${res.p95} ms · errors ${res.errorRate} % · ${res.rps} req/s · memory max ${memMax ?? '?'} MB · db max ${conns.n} open / ${conns.active} busy · live ok ${stats.socketOk}, failed ${stats.socketFail} · server CPU avg ${cpuAvg ?? '?'} % max ${cpuMax} % (of one core) · this test's lag p99 ${clientLagP99} ms`);
  const slowest = Object.entries(actions).filter(([a]) => a !== 'lp order').sort((x, y) => y[1].p95 - x[1].p95)[0];
  if (res.errorRate / 100 > MAX_ERRORS || (slowest && slowest[1].p95 > SLOW_MS)) {
    res.broke = res.errorRate / 100 > MAX_ERRORS ? `errors ${res.errorRate} % > ${MAX_ERRORS * 100} %` : `${slowest[0]} p95 ${slowest[1].p95} ms > ${SLOW_MS} ms`;
    console.log(`  FIRST LIMIT at ${atOnce}: ${res.broke}; the climb stops here`);
    break;
  }
  await sleep(5000);
}
if (db) await db.end();

// ---------------------------------------------------------------- the report
mkdirSync('.staging', { recursive: true });
const file = `.staging/load-${new Date().toISOString().replace(/[:.]/g, '-')}.json`;
writeFileSync(file, JSON.stringify({ api: API, at: new Date().toISOString(), node: process.version, levels: LEVELS, hold: HOLD / 1000, results }, null, 2));
console.log(`\nwritten ${file}\n`);
console.log("| At once | Requests/s | p95 all | Errors | Refused (the app's answer) | Memory max | DB connections max (busy) | Server CPU avg / max (one core = 100 %) | Test's own lag p99 | Live failed | First limit |");
console.log('|---|---|---|---|---|---|---|---|---|---|---|');
for (const r of results)
  console.log(`| ${r.level} | ${r.rps} | ${r.p95} ms | ${r.errorRate} % | ${r.refused} | ${r.memoryMB.max ?? '?'} MB | ${r.dbConnections.n} (${r.dbConnections.active}) | ${r.serverCpu.avgPct ?? '?'} / ${r.serverCpu.maxPct} % | ${r.clientLagP99Ms} ms | ${r.live.failed} | ${r.broke ?? '—'} |`);
console.log('\n| At once | Action | n | p50 | p95 | p99 | max |\n|---|---|---|---|---|---|---|');
for (const r of results) for (const [a, s] of Object.entries(r.actions)) console.log(`| ${r.level} | ${a} | ${s.n} | ${s.p50} | ${s.p95} | ${s.p99} | ${s.max} |`);
process.exit(0);
