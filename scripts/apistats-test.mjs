// Check of the API counts per route and per day and of the request id (ledger S-15b; built server in apps/server/dist):
//   1. the counts: routes as patterns (no value of the request), time boxes and p95, error rate, caps, days kept
//   2. a small Nest + Fastify app with the server's own hooks and logger: every log line of a request carries its id
//      (after an await, after the body is read, console.* too), the caller cannot choose it, the Doctor's groups do not
//      get it, each request is counted under its pattern
//   3. Redis (REDIS_URL, own keys beside a real server): added every send, kept across a restart, Redis away → kept in
//      memory and added later, never twice
//   node scripts/apistats-test.mjs
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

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
const H = 3_600_000;
const D = 24 * H;

const A = require(join(ROOT, 'apps/server/dist/apistats.js'));
const doc = require(join(ROOT, 'apps/server/dist/doctor.js'));

// ---------------------------------------------------------------- 1. the counts
step('API counts: routes, boxes, p95, error rate');
{
  check(A.apiRouteOf('POST', '/api/rpc/:name', { name: 'orders.list' }) === 'POST /api/rpc/orders.list', 'an action of the core is counted under its name');
  check(A.apiRouteOf('POST', '/api/rpc/:name', { name: 'orders.nope' }) === 'POST /api/rpc/:name', 'an unknown action stays the pattern');
  // review round 1: a caller (even not logged in: 401 before any 404) could put any action-shaped text in the counts
  for (const name of ['zz.0660123456', 'a.bjohnexamplecom', 'x.y', '0660123456', 'constructor', '__proto__', 'toString'])
    check(A.apiRouteOf('POST', '/api/rpc/:name', { name }) === 'POST /api/rpc/:name', `a made-up name (${name}) stays the pattern`);
  check(A.apiRouteOf('GET', '/api/s/:shop/lp/:slug', { shop: 'ma-boutique', slug: 'robe' }) === 'GET /api/s/:shop/lp/:slug', 'other routes: the pattern, never the shop or the page');
  check(A.apiRouteOf('GET', undefined, {}) === 'GET (no route)', 'an unknown address: « (no route) », not the address');
  check(A.apiRouteOf('OPTIONS', '/api/rpc/:name', {}) === null && A.apiRouteOf('HEAD', '/api/health', {}) === null, 'CORS checks and HEAD are not counted');
  check(A.apiRouteOf('GET', '/api/health', {}) === null, 'the health check (monitors) is not counted');

  check(A.p95Of([0, 0, 0]) === 0, 'p95 of nothing: 0');
  const b = new Array(A.API_TIME_BOXES.length + 1).fill(0);
  b[0] = 95; // ≤ 5 ms
  b[5] = 5; // ≤ 200 ms
  check(A.p95Of(b) === 5, '95 of 100 under 5 ms: p95 = 5 ms', A.p95Of(b));
  b[0] = 94;
  b[5] = 6;
  check(A.p95Of(b) === 200, '94 under 5 ms, 6 at 200 ms: p95 = 200 ms', A.p95Of(b));
  const slow = new Array(A.API_TIME_BOXES.length + 1).fill(0);
  slow[A.API_TIME_BOXES.length] = 3;
  check(A.p95Of(slow) === 60000, 'slower than a minute: p95 = 60000 (« a minute or more »)');

  const now = Date.parse('2026-12-02T10:00:00Z');
  const s = new A.ApiStats();
  for (let i = 0; i < 90; i++) s.count('POST /api/rpc/orders.list', 201, 3, now);
  for (let i = 0; i < 5; i++) s.count('POST /api/rpc/orders.list', 403, 40, now);
  for (let i = 0; i < 5; i++) s.count('POST /api/rpc/orders.save', 500, 1200, now);
  const day = A.summarize('2026-12-02', s.pending('2026-12-02'));
  check(day.requests === 100 && day.errors === 5 && day.refused === 5, '100 requests: 5 errors (5xx), 5 refused (4xx)', day);
  check(day.errorRate === 0.05, 'error rate = 5xx / requests (4xx not counted)', day.errorRate);
  check(day.p95Ms === 50, 'p95 over the day', day.p95Ms);
  check(day.avgMs === Math.round((90 * 3 + 5 * 40 + 5 * 1200) / 100), 'average time', day.avgMs);
  check(day.slowest[0].route === 'POST /api/rpc/orders.save' && day.slowest[0].p95Ms === 1500 && day.slowest[0].errors === 5, 'the slowest route first', day.slowest);
  check(A.apiDayOf(Date.parse('2026-12-02T23:30:00Z')) === '2026-12-03', 'the day is Algiers’ (UTC+1): 23:30 UTC is the next day');
  check(A.summarize('x', new Map()).requests === 0 && A.summarize('x', new Map()).errorRate === 0, 'a day without requests: zeros, no NaN');

  // Redis fields round trip
  const back = A.fromFields(Object.fromEntries(A.toFields(s.pending('2026-12-02')).map(([f, v]) => [f, String(v)])));
  check(JSON.stringify(A.summarize('d', back)) === JSON.stringify(A.summarize('d', s.pending('2026-12-02'))), 'written as Redis fields and read back: the same day');
  check(A.fromFields({ 'x\tzz': '3', nofield: '1', 'y\tn': 'abc', 'z\tb99': '4' }).size === 0, 'unknown or broken fields are ignored');

  // take / put back
  const t = s.take();
  check(s.pending('2026-12-02').size === 0 && t.get('2026-12-02').size === 2, 'take empties what is waiting');
  s.count('POST /api/rpc/orders.list', 200, 3, now);
  s.putBack(t);
  check(s.pending('2026-12-02').get('POST /api/rpc/orders.list').n === 96, 'put back adds to what was counted since', s.pending('2026-12-02').get('POST /api/rpc/orders.list').n);

  // caps
  const many = new A.ApiStats();
  for (let i = 0; i < A.API_MAX_ROUTES + 50; i++) many.count(`POST /api/rpc/a.b${i}`, 200, 1, now);
  const routes = many.pending('2026-12-02');
  check(routes.size === A.API_MAX_ROUTES + 1 && routes.get(A.API_OTHER).n === 50, `at most ${A.API_MAX_ROUTES} routes a day, the rest under « other »`, routes.size);
  many.take();
  many.count('POST /api/rpc/a.zzz', 200, 1, now);
  check(many.pending('2026-12-02').has(A.API_OTHER), 'the cap holds after a send too');
  many.count('POST /api/rpc/a.b1', 200, 1, now + D);
  check(many.pending('2026-12-03').has('POST /api/rpc/a.b1'), 'a new day starts with no route counted');
  const old = new A.ApiStats();
  old.count('GET /x', 200, 1, now);
  old.count('GET /x', 200, 1, now + A.API_DAYS_KEPT * D);
  check(old.pending('2026-12-02').size === 0, `days older than ${A.API_DAYS_KEPT} are forgotten`);
}

// ---------------------------------------------------------------- 2. the request id, in a small Nest + Fastify app
step('request id: on every log line of a request');
{
  const { Controller, Get, Post, Module, Logger, Body } = require('@nestjs/common');
  const { NestFactory } = require('@nestjs/core');
  const { FastifyAdapter } = require('@nestjs/platform-fastify');

  // what the logger prints (stdout / stderr), kept to be read
  const lines = [];
  const wOut = process.stdout.write.bind(process.stdout);
  const wErr = process.stderr.write.bind(process.stderr);
  const capture = (w) => (chunk, ...rest) => {
    const text = String(chunk);
    if (text.includes('S15B') && !/^[✓✗→]/.test(text)) {
      lines.push(text);
      return true;
    }
    return w(chunk, ...rest);
  };
  process.stdout.write = capture(wOut);
  process.stderr.write = capture(wErr);
  A.tagConsole();

  class C {
    async slow() {
      await sleep(20);
      new Logger('S15B').warn('S15B after an await');
      console.warn('[core] S15B from console.warn');
      return { ok: 1 };
    }
    async echo(body) {
      await sleep(5);
      new Logger('S15B').error('S15B after the body, order 98765');
      return { got: body?.x ?? null };
    }
  }
  Controller()(C);
  Get('slow')(C.prototype, 'slow', Object.getOwnPropertyDescriptor(C.prototype, 'slow'));
  Post('echo')(C.prototype, 'echo', Object.getOwnPropertyDescriptor(C.prototype, 'echo'));
  Body()(C.prototype, 'echo', 0);
  class M {}
  Module({ controllers: [C] })(M);

  const stats = new A.ApiStats();
  const logger = new doc.DoctorLogger();
  logger.setLogLevels(['error', 'warn', 'log']);
  const app = await NestFactory.create(M, new FastifyAdapter({ genReqId: A.newRequestId, requestIdHeader: false }), { logger });
  A.watchRequests(app.getHttpAdapter().getInstance(), stats);
  app.setGlobalPrefix('api');
  await app.listen(0, '127.0.0.1');
  const base = `${await app.getUrl()}/api`.replace('[::1]', '127.0.0.1');
  try {
    const [r1, r2] = await Promise.all([fetch(`${base}/slow`, { headers: { 'x-request-id': 'chosen-by-caller', 'request-id': 'chosen' } }), fetch(`${base}/slow`)]);
    const id1 = r1.headers.get('x-request-id');
    const id2 = r2.headers.get('x-request-id');
    check(/^[0-9a-f]{12}$/.test(id1 ?? '') && /^[0-9a-f]{12}$/.test(id2 ?? ''), 'every answer carries x-request-id (12 hex characters)', [id1, id2]);
    check(id1 !== id2, 'two requests at the same time: two ids');
    check(id1 !== 'chosen-by-caller' && id1 !== 'chosen', 'the caller cannot choose the id');
    const r3 = await fetch(`${base}/echo`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ x: 'y'.repeat(20000) }) });
    const id3 = r3.headers.get('x-request-id');
    check(r3.status === 201 && (await r3.json()).got?.length === 20000, 'the body is read as before');
    // a body that arrives slowly, in pieces: it is read in the socket's events, outside the request's context
    // (review round 1: the request id must survive it)
    const parts = [`{"x":"${'z'.repeat(3000)}`, `${'z'.repeat(3000)}"}`];
    const slowBody = new ReadableStream({
      async pull(c) {
        await sleep(40);
        const p = parts.shift();
        if (p === undefined) c.close();
        else c.enqueue(new TextEncoder().encode(p));
      },
    });
    const r4 = await fetch(`${base}/echo`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: slowBody, duplex: 'half' });
    const id4 = r4.headers.get('x-request-id');
    check(r4.status === 201 && (await r4.json()).got?.length === 6000, 'a body sent slowly, in pieces, is read as before');
    await fetch(`${base}/nowhere/0660123456`);
    await sleep(50);
    check(lines.some((l) => l.includes(`req=${id4}`) && l.includes('after the body')), 'a body sent slowly: the line after it still carries the id', lines.filter((l) => l.includes('after the body')));
    const of = (id) => lines.filter((l) => l.includes(`req=${id}`));
    check(of(id1).some((l) => l.includes('after an await')) && of(id2).some((l) => l.includes('after an await')), 'a line written after an await carries its own request’s id', lines);
    check(of(id1).some((l) => l.includes('from console.warn')) && of(id2).some((l) => l.includes('from console.warn')), 'a line written with console.warn carries it too', lines);
    check(of(id3).some((l) => l.includes('after the body')), 'a line written after the body was read carries it', lines);
    check(lines.filter((l) => l.includes('S15B after')).every((l) => /req=[0-9a-f]{12}/.test(l)), 'no line of a request without an id', lines);
    new Logger('S15B').warn('S15B outside any request');
    console.warn('S15B console outside');
    check(lines.filter((l) => l.includes('outside')).every((l) => !l.includes('req=')), 'outside a request: no id');
    const groups = doc.doctorState.errors().filter((e) => e.message.includes('S15B'));
    check(groups.length >= 1 && groups.every((e) => !e.message.includes('req=')), 'the Doctor groups the lines without the id (one group, not one per request)', groups);
    check(groups.find((e) => e.message.includes('after an await'))?.count === 2, 'the two requests’ same line: one group seen twice', groups);

    const day = stats.pending(A.apiDayOf(Date.now()));
    check(day.get('GET /api/slow')?.n === 2 && day.get('POST /api/echo')?.n === 2, 'each request counted under its pattern', [...day.keys()]);
    check(day.get('GET (no route)')?.c4 === 1, 'an unknown address: counted as refused, under « (no route) »', [...day.keys()]);
    check([...day.keys()].every((k) => !/0660|98765|chosen/.test(k)), 'no value of the request in the routes', [...day.keys()]);
    check(day.get('GET /api/slow').ms >= 2 * 15, 'the time is counted', day.get('GET /api/slow'));
  } finally {
    await app.close();
    process.stdout.write = wOut;
    process.stderr.write = wErr;
  }
}

// ---------------------------------------------------------------- 3. kept in Redis
if (process.env.REDIS_URL) {
  step('API counts: kept in Redis across a restart');
  const IORedis = require('ioredis');
  const r = new IORedis(process.env.REDIS_URL);
  const prefix = `pilotix:test-api:${Date.now().toString(36)}:`;
  const today = A.apiDayOf(Date.now());
  try {
    let s = new A.ApiStats();
    await A.keepApiStats(process.env.REDIS_URL, s, 3_600_000, prefix);
    for (let i = 0; i < 10; i++) s.count('POST /api/rpc/orders.list', i < 2 ? 500 : 200, 30);
    await A.sendApiStats(s);
    check(s.pending(today).size === 0, 'sent: nothing left waiting');
    let h = await r.hgetall(prefix + today);
    check(h['POST /api/rpc/orders.list\tn'] === '10' && h['POST /api/rpc/orders.list\tc5'] === '2', 'added into Redis', h);
    check((await r.pttl(prefix + today)) > (A.API_DAYS_KEPT - 1) * D, `kept ${A.API_DAYS_KEPT} days and more`);
    await Promise.all([A.sendApiStats(s), A.sendApiStats(s)]);
    s.count('POST /api/rpc/orders.list', 200, 30);
    await Promise.all([A.sendApiStats(s), A.sendApiStats(s)]);
    h = await r.hgetall(prefix + today);
    check(h['POST /api/rpc/orders.list\tn'] === '11', 'sent twice at once: counted once', h['POST /api/rpc/orders.list\tn']);
    // the server stops (the last counts sent), a new one starts
    s.count('POST /api/rpc/orders.list', 200, 30);
    await A.stopKeepingApiStats(s);
    s = new A.ApiStats();
    await A.keepApiStats(process.env.REDIS_URL, s, 3_600_000, prefix);
    s.count('POST /api/rpc/orders.list', 200, 30);
    let days = await A.apiDays(2, s);
    check(days.length === 2 && days[0].day === today, 'the last days, today first', days.map((d) => d.day));
    check(days[0].requests === 13 && days[0].errors === 2, 'after a restart: what Redis holds + what waits (12 + 1)', days[0]);
    check(days[1].requests === 0, 'yesterday: nothing (own keys)', days[1]);
    // Redis gone: counted in memory, added once it is back, never twice
    await A.stopKeepingApiStats(s);
    check((await r.hget(prefix + today, "POST /api/rpc/orders.list	n")) === "13", "stopping sends what was waiting");
    await r.del(prefix + today);
    s = new A.ApiStats();
    await A.keepApiStats('redis://127.0.0.1:1', s, 3_600_000, prefix);
    s.count('POST /api/rpc/orders.list', 200, 30);
    await A.sendApiStats(s);
    check(s.pending(today).get('POST /api/rpc/orders.list')?.n === 1, 'Redis away: kept in memory');
    days = await A.apiDays(1, s);
    check(days[0].requests === 1, 'Redis away: the day still shows what is in memory', days[0]);
    await A.stopKeepingApiStats(s);
    await A.keepApiStats(process.env.REDIS_URL, s, 3_600_000, prefix);
    await A.sendApiStats(s);
    await A.sendApiStats(s);
    h = await r.hgetall(prefix + today);
    check(h['POST /api/rpc/orders.list\tn'] === '1', 'Redis back: added once', h);
    // review round 1: Redis answers but refuses one day's commands (its key is not a hash): that day is kept and sent
    // later, the other day is in at once and never added twice
    const yday = A.apiDayOf(Date.now() - D);
    await r.set(prefix + yday, 'not a hash');
    s.count('POST /api/rpc/orders.list', 200, 30);
    s.count('POST /api/rpc/orders.list', 200, 30, Date.now() - D);
    await A.sendApiStats(s);
    check(s.pending(yday).get('POST /api/rpc/orders.list')?.n === 1 && s.pending(today).size === 0, 'one day refused by Redis: kept in memory, the other day sent', [s.pending(yday).size, s.pending(today).size]);
    check((await r.hget(prefix + today, 'POST /api/rpc/orders.list\tn')) === '2', 'the day that went through: in Redis');
    await r.del(prefix + yday);
    await A.sendApiStats(s);
    check((await r.hget(prefix + yday, 'POST /api/rpc/orders.list\tn')) === '1' && (await r.hget(prefix + today, 'POST /api/rpc/orders.list\tn')) === '2', 'the refused day sent later, the other one not twice');
    // review round 2: Redis drops between the check and the send (the whole MULTI fails): everything kept, added once
    // when it answers again (ioredis' own MULTI made to fail here, for this check only)
    s.count('POST /api/rpc/orders.list', 200, 30);
    const realMulti = IORedis.prototype.multi;
    IORedis.prototype.multi = function () {
      const fake = { hincrby: () => fake, pexpire: () => fake, exec: () => Promise.reject(new Error('Connection is closed.')) };
      return fake;
    };
    try {
      await A.sendApiStats(s);
    } finally {
      IORedis.prototype.multi = realMulti;
    }
    check(s.pending(today).get('POST /api/rpc/orders.list')?.n === 1, 'the whole send failed: the counts are kept in memory');
    check((await r.hget(prefix + today, 'POST /api/rpc/orders.list\tn')) === '2', 'the whole send failed: nothing half-written');
    await A.sendApiStats(s);
    await A.sendApiStats(s);
    check((await r.hget(prefix + today, 'POST /api/rpc/orders.list\tn')) === '3' && s.pending(today).size === 0, 'Redis answers again: added once');
    // review round 1: the server stops while the minute's send is running: what was counted after it is sent too
    s.count('POST /api/rpc/orders.list', 200, 30);
    const running = A.sendApiStats(s);
    s.count('POST /api/rpc/orders.list', 200, 30);
    await A.stopKeepingApiStats(s);
    await running;
    check((await r.hget(prefix + today, 'POST /api/rpc/orders.list\tn')) === '5', 'stopping during a send: nothing lost', await r.hget(prefix + today, 'POST /api/rpc/orders.list\tn'));
  } finally {
    const keys = await r.keys(`${prefix}*`);
    if (keys.length) await r.del(...keys);
    r.disconnect();
  }
} else console.log('(no REDIS_URL: the Redis part is skipped)');

console.log(failed ? `\n${failed} check(s) failed` : '\nall checks passed');
process.exit(failed ? 1 : 0);
