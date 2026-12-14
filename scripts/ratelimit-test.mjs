// Check of the rate limits counted in Redis (ledger S-04; built server in apps/server/dist):
//   1. memory (no Redis): the numbers of `@pilotix/shared › LANDING_RATE_LIMITS`, the request after the limit refused,
//      an IPv6 /64 is one visitor, each door counted apart, a new window after the old one ends, normal use passes
//   2. Redis (REDIS_URL, own keys beside a real server): every copy shares the counters, a restart keeps them, the key
//      holds no address and ends with its window; Redis away → counted in memory, nothing refused because of it
//   3. Redis stalled (connected, then silent): one wait of ~300 ms, then left alone 5 s, still counted in memory
//   5. public pages, pictures and webhooks (S-04c): which door each address goes through, the 429 above the limit
//      (a real Fastify server with the guard), normal use passing
//   7. the app's own actions per person (S-04e): the shop's AuthGuard refuses the request after the limit with 429,
//      the plain message and Retry-After; other people, other shops, bad tokens and public routes are not counted
//   8. a landing page's order per phone number (S-04b, D30): the shared number, the order after it refused (silently,
//      by the order door), the same number written another way is one number, other numbers and other shops apart,
//      a number that is not a mobile never counted
//   9. the MCP connector (P1-04e): an assistant's calls per link and its photos per address, the same numbers as before
//      (120 and 30 a minute), shared by every copy in Redis and kept across a restart; the two doors of mcp.ts use them
//   node scripts/ratelimit-test.mjs
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(join(ROOT, 'apps/server/package.json'));
let failed = 0;
function check(cond, label, extra) {
  console.log(`${cond ? '✓' : '✗'} ${label}${!cond && extra !== undefined ? ` — ${JSON.stringify(extra).slice(0, 400)}` : ''}`);
  if (!cond) failed++;
}
const step = (s) => console.log(`→ ${s}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const R = require(join(ROOT, 'apps/server/dist/ratelimit.js'));
const { LANDING_RATE_LIMITS } = require(join(ROOT, 'packages/shared/dist/index.js'));

/** n requests from one address on one door: how many were refused */
async function send(ip, kind, n) {
  let refused = 0;
  for (let i = 0; i < n; i++) if (await R.overLanding(ip, kind)) refused++;
  return refused;
}

// ---------------------------------------------------------------- 1. memory
step('memory (no Redis): the shared numbers');
{
  check(LANDING_RATE_LIMITS.order.max === 30 && LANDING_RATE_LIMITS.order.windowMs === 600_000, 'a page order: 30 per 10 minutes, as before S-04', LANDING_RATE_LIMITS.order);
  const before = { order: 30, book: 12, code: 20, optin: 30, lead: 120, seen: 600, ack: 120 };
  check(
    Object.entries(before).every(([k, max]) => LANDING_RATE_LIMITS[k]?.max === max && LANDING_RATE_LIMITS[k]?.windowMs === 600_000) && Object.keys(LANDING_RATE_LIMITS).length === 7,
    'every door keeps the number it had before S-04 (same behavior)',
    LANDING_RATE_LIMITS,
  );
  R.clearRateMemory();
  check((await send('203.0.113.7', 'order', 30)) === 0, 'normal use passes: 30 orders from one address in 10 minutes');
  check((await send('203.0.113.7', 'order', 1)) === 1, 'the 31st is refused');
  check((await send('203.0.113.8', 'order', 1)) === 0, 'another address is not touched');
  check((await send('203.0.113.7', 'seen', 1)) === 0, 'another door of the same address is counted apart');
  check((await send('2001:db8:1:2::1', 'book', 12)) === 0 && (await send('2001:db8:1:2:ffff::9', 'book', 1)) === 1, 'an IPv6 /64 is one visitor');
  check((await send('2001:db8:1:3::1', 'book', 1)) === 0, 'the next /64 is another visitor');
  check((await send('::ffff:198.51.100.4', 'code', 20)) === 0 && (await send('198.51.100.4', 'code', 1)) === 1, 'an IPv4 written as IPv6 is the same visitor');
  // a short window: a new one starts after it
  R.clearRateMemory();
  const short = { max: 2, windowMs: 120 };
  const a = [await R.overRate('t', 'x', short), await R.overRate('t', 'x', short), await R.overRate('t', 'x', short)];
  await sleep(160);
  check(a.join() === 'false,false,true' && (await R.overRate('t', 'x', short)) === false, 'a new window starts once the old one ends', a);
  R.clearRateMemory();
}

// ---------------------------------------------------------------- 2. Redis
if (process.env.REDIS_URL) {
  step('Redis: shared by every copy, kept across a restart');
  const IORedis = require('ioredis');
  const r = new IORedis(process.env.REDIS_URL);
  const prefix = `pilotix:rl-test:${process.pid}:`;
  try {
    await R.keepRateLimits(process.env.REDIS_URL, prefix);
    check((await send('192.0.2.10', 'order', 20)) === 0, 'copy 1: 20 orders pass');
    // another copy of the server = its own memory, the same Redis
    R.clearRateMemory();
    check((await send('192.0.2.10', 'order', 10)) === 0 && (await send('192.0.2.10', 'order', 1)) === 1, 'copy 2 sees the 20 of copy 1: the 31st is refused');
    const keys = await r.keys(`${prefix}*`);
    check(keys.length === 1, 'one key for one address and one door', keys);
    check(keys.every((k) => !k.includes('192.0.2') && !k.includes('2001')), 'the key holds a fingerprint, never the address', keys);
    const ttl = await r.pttl(keys[0]);
    check(ttl > 0 && ttl <= 600_000, 'the key ends with its window (10 minutes)', ttl);
    // a restart: memory empty, Redis kept
    await R.stopRateLimits();
    R.clearRateMemory();
    await R.keepRateLimits(process.env.REDIS_URL, prefix);
    check((await send('192.0.2.10', 'order', 1)) === 1, 'after a restart (an update) the address is still over its limit');
    check((await send('192.0.2.11', 'order', 30)) === 0, 'normal use from another address still passes');
    // a short window in Redis
    const short = { max: 1, windowMs: 150 };
    const b = [await R.overRate('t', 'y', short), await R.overRate('t', 'y', short)];
    R.clearRateMemory();
    await sleep(220);
    check(b.join() === 'false,true' && (await R.overRate('t', 'y', short)) === false, 'Redis: a new window starts once the old one ends', b);
    await R.stopRateLimits();
  } finally {
    const left = await r.keys(`${prefix}*`);
    if (left.length) await r.del(...left);
    r.disconnect();
  }

} else {
  console.log('(REDIS_URL not set: the Redis part is checked in CI)');
}

// ---------------------------------------------------------------- 3. Redis away
{
  step('Redis away: counted in memory, nobody refused because of it');
  R.clearRateMemory();
  await R.keepRateLimits('redis://127.0.0.1:1', 'pilotix:rl-away:');
  const t0 = Date.now();
  check((await send('192.0.2.20', 'order', 30)) === 0 && (await send('192.0.2.20', 'order', 1)) === 1, 'the limit still holds, in memory');
  check(Date.now() - t0 < 3000, 'and no request waits for the missing Redis', Date.now() - t0);
  await R.stopRateLimits();
}

// ---------------------------------------------------------------- 4. Redis stalled (connected, then silent)
{
  step('Redis stalled: one wait of ~300 ms, then left alone, counted in memory');
  const net = await import('node:net');
  let silent = false;
  // a fake Redis: answers the client's start (CLIENT SETINFO…, INFO), one answer per command, then never again
  const fake = net.createServer((sock) =>
    sock.on('data', (d) => {
      if (silent) return;
      for (const cmd of d.toString().split(/(?:^|\r\n)\*\d+\r\n/).filter(Boolean)) {
        if (/^\$4\r\ninfo\r\n/i.test(cmd)) {
          const body = '# Server\r\nredis_version:7.0.0\r\nloading:0\r\n';
          sock.write(`$${Buffer.byteLength(body)}\r\n${body}\r\n`);
        } else sock.write('+OK\r\n');
      }
    }),
  );
  await new Promise((r) => fake.listen(0, '127.0.0.1', r));
  R.clearRateMemory();
  await R.keepRateLimits(`redis://127.0.0.1:${fake.address().port}`, 'pilotix:rl-stall:');
  silent = true;
  const t0 = Date.now();
  const refused = await send('192.0.2.30', 'book', 40);
  const took = Date.now() - t0;
  check(refused === 40 - LANDING_RATE_LIMITS.book.max, 'the limit still holds, in memory (12 pass, 28 refused)', refused);
  check(took >= R.RATE_REDIS_TIMEOUT_MS - 50, 'the first request waited for Redis', took);
  check(took < R.RATE_REDIS_TIMEOUT_MS * 3, 'and only once: Redis is left alone after it failed to answer', took);
  await R.stopRateLimits();
  fake.close();
}

// ---------------------------------------------------------------- 5. public pages, pictures, webhooks (S-04c)
{
  step('public pages, pictures and webhooks: which door, and its number');
  const { DOOR_RATE_LIMITS } = require(join(ROOT, 'packages/shared/dist/index.js'));
  check(
    DOOR_RATE_LIMITS.page.max === 1200 && DOOR_RATE_LIMITS.picture.max === 6000 && DOOR_RATE_LIMITS.webhook.max === 6000 && DOOR_RATE_LIMITS.webhookSender.max === 20000 && Object.values(DOOR_RATE_LIMITS).every((l) => l.windowMs === 600_000),
    'the numbers live in @pilotix/shared (pages 1200, pictures 6000, webhooks 6000 each and 20000 per sender, per 10 minutes)',
    DOOR_RATE_LIMITS,
  );
  const ip = '203.0.113.50';
  // what Fastify gives the guard: the route it found (its template, as Nest registers it under /api), never the address as sent
  const kind = (route) => R.doorOf(route, {}, 'pilotix.online', ip)?.kind ?? null;
  const pages = ['/api/lp/:slug', '/api/s/:shop/lp/:slug', '/api/lp/geo/:wilaya', '/api/s/:shop/lp/geo/:wilaya', '/api/s/:store/:slug', '/api/s/:store/llms.txt', '/api/domain', '/api/domain/:page', '/api/domain/*', '/api/domain/r/:code', '/api/r/:code', '/api/s/:shop/r/:code', '/api/reorder/:id/:token', '/api/s/:shop/reorder/:id/:token', '/api/legal', '/api/app', '/api/pro', '/api/pro/:code'];
  const pictures = ['hd', 'pp', 'img', 'vid', 'pic', 'dp'].flatMap((d) => [`/api/lp/${d}/:id/:file`, `/api/s/:shop/lp/${d}/:id/:file`]).concat(['/api/lp/icon/:v', '/api/lp/spyvid/:file', '/api/lp/ph/:id/:key']);
  const hooks = ['/api/hooks/meta', '/api/s/:shop/hooks/courier/:companyId', '/api/hooks/orders/:channel', '/api/hooks/sms', '/api/hooks/tiktok', '/api/hooks/meta-app', '/api/hooks/meta-deletion/:code', '/api/hooks/cron'];
  // the app's own actions, logins, the forms already counted by S-04a, the server's own checks, an address no route answers
  const others = ['/api/rpc/:name', '/api/auth/login', '/api/health', '/api/lp/:slug/order', '/api/s/:shop/lp/:slug/seen', '/api/lp/preview-host', '/api/landing-ready', '/api/domain-check', '/api/domain-echo', '/api/push/ack/:code', '/api/site/book', '/api/mcp', '/api/platform/auth/login', '/api/cm/video/:id/:key', undefined, ''];
  const wrong = [
    ...pages.filter((u) => kind(u) !== 'page'),
    ...pictures.filter((u) => kind(u) !== 'picture'),
    ...hooks.filter((u) => kind(u) !== 'webhook'),
    ...others.filter((u) => kind(u) !== null),
  ];
  check(wrong.length === 0, 'every public page, picture and webhook route is counted on its own door; nothing else is', wrong.map((u) => [u, kind(u)]));
  const keys = (params, host = 'x.dz', from = ip) => R.doorOf('/api/hooks/courier/:companyId', params, host, from).keys;
  check(keys({ companyId: '7' })[0][0] === 'webhookSender' && keys({ companyId: '7' })[1][0] === 'webhook', 'a webhook: its sender over every webhook first, then the webhook itself');
  check(keys({ companyId: '7' })[0][1] === keys({ companyId: '8' }, 'y.dz')[0][1], 'the sender key is the same whatever webhook it calls');
  check(keys({ companyId: '7' })[1][1] !== keys({ companyId: '8' })[1][1] && keys({ companyId: '7' })[1][1] !== keys({ companyId: '7' }, 'b.dz')[1][1], 'another courier company, or another shop (its own domain), is another webhook key');
  check(keys({ companyId: '7' })[1][1] !== keys({ companyId: '7' }, 'x.dz', '198.51.100.9')[1][1], 'and another sender too: a stranger flooding a webhook never blocks the real sender');
  check(!JSON.stringify(keys({ companyId: '7' })).includes('key='), "a webhook's key in its query is never counted (nor kept)");
  check(R.doorOf('/api/lp/:slug', {}, 'a.dz', '2001:db8:5:6::1').keys[0][1] === R.doorOf('/api/lp/hd/:id/:file', {}, 'b.dz', '2001:db8:5:6::99').keys[0][1], 'a page or a picture: counted per visitor (an IPv6 /64), whatever the shop');

  step('the server answers 429 above the limit, and normal use passes');
  const Fastify = require('fastify');
  const app = Fastify({ trustProxy: true });
  R.guardPublicDoors(app, ['https://pilotix.online']);
  let reached = 0;
  for (const url of ['/api/lp/:slug', '/api/lp/hd/:id/:file', '/api/hooks/courier/:id', '/api/s/:shop/hooks/meta', '/api/rpc/:name']) {
    app.get(url, async () => (reached++, { ok: true }));
    app.post(url, async () => (reached++, { ok: true }));
  }
  await app.ready();
  R.clearRateMemory();
  const hit = (url, from, method = 'GET', headers = {}) => app.inject({ method, url, headers: { 'x-forwarded-for': from, host: 'shop.example', ...headers } });
  // normal use: a visitor opens 40 landing pages with 30 pictures each, a courier sends 500 statuses
  const normal = [];
  for (let i = 0; i < 40; i++) {
    normal.push((await hit('/api/lp/robe-ete', '203.0.113.60')).statusCode);
    for (let j = 0; j < 30; j++) normal.push((await hit(`/api/lp/hd/${j}/480-a.webp`, '203.0.113.60')).statusCode);
  }
  for (let i = 0; i < 500; i++) normal.push((await hit('/api/hooks/courier/7?key=k', '198.51.100.20', 'POST')).statusCode);
  check(normal.every((s) => s === 200), 'normal use passes: 40 pages, 1200 pictures, 500 courier statuses', normal.filter((s) => s !== 200).length);
  // a flood: the page's limit from one address
  R.clearRateMemory();
  reached = 0;
  const codes = [];
  for (let i = 0; i < DOOR_RATE_LIMITS.page.max + 5; i++) codes.push((await hit('/api/lp/robe-ete', '203.0.113.61')).statusCode);
  const first429 = codes.indexOf(429);
  const last = await hit('/api/lp/robe-ete', '203.0.113.61');
  check(first429 === DOOR_RATE_LIMITS.page.max && codes.slice(first429).every((s) => s === 429), `the request after the limit (n° ${DOOR_RATE_LIMITS.page.max + 1}) gets 429, and every one after it`, first429);
  check(reached === DOOR_RATE_LIMITS.page.max, 'a refused request never reaches its route', reached);
  check(last.headers['retry-after'] === '60' && last.headers['cache-control'] === 'no-store' && /Trop de requêtes/.test(last.json().message), 'the 429 says « Trop de requêtes », when to try again, and is never cached', [last.headers, last.body]);
  const cors = await hit('/api/lp/robe-ete', '203.0.113.61', 'GET', { origin: 'https://pilotix.online' });
  check(cors.statusCode === 429 && cors.headers['access-control-allow-origin'] === 'https://pilotix.online', "the site's own pages can read the 429 (CORS, like the shield)", cors.headers);
  // another spelling of the same address is the same route, so the same door (S-04c review: %68 = h, %70 = p)
  check((await hit('/api/l%70/robe-ete', '203.0.113.61')).statusCode === 429 && (await hit('/api/lp/%72obe-ete', '203.0.113.61')).statusCode === 429, 'a percent-encoded address of the same page is counted too');
  check((await hit('/api/lp/robe-ete', '203.0.113.62')).statusCode === 200, 'another visitor still gets the page');
  check((await hit('/api/rpc/orders.list', '203.0.113.61', 'POST')).statusCode === 200, "the app's own actions of that address are not counted here");
  // a webhook flood
  R.clearRateMemory();
  let refused = 0;
  for (let i = 0; i < DOOR_RATE_LIMITS.webhook.max + 3; i++) if ((await hit('/api/hooks/courier/7', '198.51.100.21', 'POST')).statusCode === 429) refused++;
  check(refused === 3, 'a webhook above its limit gets 429', refused);
  check((await hit('/api/hooks/courier/7', '198.51.100.22', 'POST')).statusCode === 200, 'the same webhook from its real sender still passes');
  check((await hit('/api/%68ooks/courier/7', '198.51.100.21', 'POST')).statusCode === 429, 'a percent-encoded webhook address is the same webhook (S-04c review)');
  // one sender changing the address it calls (company, shop, host): every webhook together stays under webhookSender
  R.clearRateMemory();
  refused = 0;
  const S = DOOR_RATE_LIMITS.webhookSender.max;
  for (let i = 0; i < S + 3; i++) {
    const url = i % 2 ? `/api/hooks/courier/${i}` : `/api/s/shop${i}/hooks/meta`;
    if ((await hit(url, '198.51.100.23', 'POST', { host: `h${i}.example` })).statusCode === 429) refused++;
  }
  check(refused === 3, `one sender varying the webhook it calls is stopped after ${S} in 10 minutes`, refused);
  check((await hit('/api/hooks/courier/1', '198.51.100.24', 'POST')).statusCode === 200, 'another sender still passes');
  await app.close();
  // Redis away and a flood of new keys: memory stays bounded and each request stays fast (S-04c review)
  R.clearRateMemory();
  for (let i = 0; i < 60_000; i++) await R.overRate('flood', `k${i}`, { max: 5, windowMs: 600_000 });
  const t0 = Date.now();
  for (let i = 0; i < 2_000; i++) await R.overRate('flood', `n${i}`, { max: 5, windowMs: 600_000 });
  check(Date.now() - t0 < 1500, 'memory full of live counters: the oldest go, 2000 more requests stay fast', Date.now() - t0);
  R.clearRateMemory();
}

// ---------------------------------------------------------------- 6. sign-up, phone codes, password reset, logins (S-04d)
{
  step('logins, sign-up, phone codes, password reset (limits.ts): the same numbers, in memory');
  const L = require(join(ROOT, 'apps/server/dist/limits.js'));
  /** a door of limits.ts: check, then count the try as a failure (the way sign-up, codes and resets use it) */
  const tryDoor = (key, max) => {
    try {
      L.checkLogin(key, max);
    } catch (e) {
      return e?.getStatus?.() ?? 500;
    }
    L.failedLogin(key);
    return 200;
  };
  const doors = (key, max, n) => Array.from({ length: n }, () => tryDoor(key, max));
  L.clearLimitsMemory();
  const signup = doors('signup:203.0.113.70', 5, 6);
  check(signup.slice(0, 5).every((c) => c === 200) && signup[5] === 429, 'normal use passes, the try after the limit is refused with 429 (sign-up: 5 per address)', signup);
  check(tryDoor('signup:203.0.113.71', 5) === 200, 'another address is not touched');
  L.clearLogin('signup:203.0.113.70');
  check(tryDoor('signup:203.0.113.70', 5) === 200, 'cleared (a good password): the address passes again');
  L.clearLimitsMemory();

  if (process.env.REDIS_URL) {
    step('Redis: every copy counts the same failures, a good password clears them everywhere');
    const IORedis = require('ioredis');
    const r = new IORedis(process.env.REDIS_URL);
    const prefix = `pilotix:ll-test:${process.pid}:`;
    try {
      await L.shareLimits(process.env.REDIS_URL, prefix);
      const ip = 'reset:192.0.2.40';
      check(doors(ip, 10, 7).every((c) => c === 200), 'copy 1: 7 password resets from one address pass');
      await sleep(80);
      const keys = await r.keys(`${prefix}*`);
      check(keys.length === 1 && (await r.get(keys[0])) === '7', 'one shared counter, 7 failures in it', keys);
      check(keys.every((k) => !k.includes('192.0.2') && !k.includes('reset')), 'the key holds a fingerprint, never the address', keys);
      const ttl = await r.pttl(keys[0]);
      check(ttl > 0 && ttl <= 15 * 60_000, 'the key ends with its window (15 minutes)', ttl);
      // another copy of the server = its own memory, the same Redis
      L.clearLimitsMemory();
      const first = tryDoor(ip, 10);
      check(first === 200, 'copy 2: its first check never waits for Redis (decides on its own memory)');
      await sleep(80);
      check(L.failuresOf(ip) === 8, "copy 2 now counts copy 1's 7 failures and its own", L.failuresOf(ip));
      check(doors(ip, 10, 3).join() === '200,200,429', 'copy 2: the 11th try in all is refused, as one server would');
      // a good password on copy 2 clears the shared counter, even right after a failure (its late answer is ignored)
      L.failedLogin('mail:x@example.dz');
      L.clearLogin('mail:x@example.dz');
      await sleep(80);
      check(L.failuresOf('mail:x@example.dz') === 0, "a failure's late answer from Redis never undoes a good password");
      check((await r.keys(`${prefix}*`)).length === 1, 'and its shared counter is gone (only the reset address left)');
      // a restart without the 30 s snapshot: the shared counter still holds
      await L.stopSharingLimits();
      L.clearLimitsMemory();
      await L.shareLimits(process.env.REDIS_URL, prefix);
      L.checkLogin(ip, 999);
      await sleep(80);
      check(tryDoor(ip, 10) === 429, 'after a restart (an update) the address is still over its limit');
      await L.stopSharingLimits();
    } finally {
      const left = await r.keys(`${prefix}*`);
      if (left.length) await r.del(...left);
      r.disconnect();
      L.clearLimitsMemory();
    }
  } else {
    console.log('(REDIS_URL not set: the shared part is checked in CI)');
  }

  step('Redis away or stalled: counted in memory, no try waits');
  await L.shareLimits('redis://127.0.0.1:1', 'pilotix:ll-away:');
  let t0 = Date.now();
  const away = doors('code:192.0.2.50', 10, 11);
  check(away.slice(0, 10).every((c) => c === 200) && away[10] === 429 && Date.now() - t0 < 200, 'Redis away: the limit still holds, in memory, at once', [away, Date.now() - t0]);
  await L.stopSharingLimits();
  L.clearLimitsMemory();
  const net = await import('node:net');
  let silent = false;
  const fake = net.createServer((sock) =>
    sock.on('data', (d) => {
      if (silent) return;
      for (const cmd of d.toString().split(/(?:^|\r\n)\*\d+\r\n/).filter(Boolean)) {
        if (/^\$4\r\ninfo\r\n/i.test(cmd)) {
          const body = '# Server\r\nredis_version:7.0.0\r\nloading:0\r\n';
          sock.write(`$${Buffer.byteLength(body)}\r\n${body}\r\n`);
        } else sock.write('+OK\r\n');
      }
    }),
  );
  await new Promise((res) => fake.listen(0, '127.0.0.1', res));
  await L.shareLimits(`redis://127.0.0.1:${fake.address().port}`, 'pilotix:ll-stall:');
  silent = true;
  t0 = Date.now();
  const stalled = doors('code:192.0.2.51', 10, 40);
  check(stalled.filter((c) => c === 429).length === 30 && Date.now() - t0 < 200, 'Redis stalled: 10 pass, 30 refused, no try waits for it', [stalled.filter((c) => c === 429).length, Date.now() - t0]);
  await sleep(L.SHARED_TIMEOUT_MS + 100);
  check(L.failuresOf('code:192.0.2.51') === 10, 'its silence never changes the count');
  await L.stopSharingLimits();
  fake.close();
  L.clearLimitsMemory();
}

// ---------------------------------------------------------------- 7. the app's own actions per person (S-04e)
step("the app's own actions per person (S-04e): the shop's AuthGuard, 429 with a plain message");
{
  // the server's api module needs these two to load; nothing here signs or reads a real token
  process.env.JWT_SECRET ||= 'ratelimit-test-only-secret-0123456789abcdef';
  process.env.DATA_KEY ||= 'ab'.repeat(32);
  const { USER_RATE_LIMITS } = require(join(ROOT, 'packages/shared/dist/index.js'));
  const A = require(join(ROOT, 'apps/server/dist/api.js'));
  const MAX = USER_RATE_LIMITS.actions.max;
  check(MAX === 6000 && USER_RATE_LIMITS.actions.windowMs === 600_000, 'one limit per person: 6000 requests in 10 minutes', USER_RATE_LIMITS);
  R.clearRateMemory();
  // a guard whose session checks all pass (the token, its shop, the 30 s profile copy): only the count can refuse
  const shops = { 1: { shop: { id: 1, slug: 'one', status: 'active' }, db: {} }, 2: { shop: { id: 2, slug: 'two', status: 'active' }, db: {} } };
  let claims = { sub: 5, shop: 1, tv: 0 };
  const coreFake = { isRevoked: async () => false, shop: async ({ id }) => shops[id], primary: async () => shops[1], touch: () => {}, authEpoch: 0 };
  const guard = new A.AuthGuard({ verifyAsync: async () => claims }, coreFake, { getAllAndOverride: () => false });
  for (const key of ['1:5', '1:6', '2:5']) guard.cache.set(key, { s: { userId: Number(key.split(':')[1]) }, at: Date.now() + 3_600_000, tv: 0, ep: 0 });
  const req = () => ({ headers: { authorization: 'Bearer x' } });
  const ctx = (r) => ({ getHandler: () => null, getClass: () => null, switchToHttp: () => ({ getRequest: () => r }) });
  const run = async (n) => {
    const out = { ok: 0, refused: 0, other: [] };
    for (let i = 0; i < n; i++) {
      const r = req();
      try {
        if ((await guard.canActivate(ctx(r))) === true && r.session) out.ok++;
      } catch (e) {
        if (e?.getStatus?.() === 429) out.refused++;
        else out.other.push(e?.message);
      }
    }
    return out;
  };
  const first = await run(MAX);
  check(first.ok === MAX && first.refused === 0, `normal use passes: ${MAX} requests from one person in 10 minutes`, first);
  const r = req();
  let err = null;
  try {
    await guard.canActivate(ctx(r));
  } catch (e) {
    err = e;
  }
  check(err?.getStatus?.() === 429 && !r.session, 'the next one is refused with 429, and the request never gets a session (nothing done)', err?.message);
  // what the screen receives: the plain message and when to try again, through the server's own error filter
  const sent = { headers: {} };
  const res = { header: (k, v) => ((sent.headers[k.toLowerCase()] = v), res), status: (s) => ((sent.status = s), res), send: (b) => ((sent.body = b), res) };
  new A.ErrorFilter().catch(err, { switchToHttp: () => ({ getResponse: () => res }) });
  check(sent.status === 429 && sent.body?.message === R.TOO_MANY_ACTIONS && sent.headers['retry-after'] === '60' && Object.keys(sent.body).length === 1, 'the screen gets 429, the plain French message and Retry-After 60, nothing else', sent);
  check(/attendez quelques minutes/.test(R.TOO_MANY_ACTIONS), 'the message says what to do', R.TOO_MANY_ACTIONS);
  claims = { sub: 6, shop: 1, tv: 0 };
  check((await run(1)).ok === 1, 'another person of the same shop is not touched');
  claims = { sub: 5, shop: 2, tv: 0 };
  check((await run(1)).ok === 1, 'the same account number in another shop is counted apart');
  // a wrong token never uses up anybody's count: refused before it is counted
  R.clearRateMemory();
  claims = { sub: 5, shop: 1, tv: 0 };
  const bad = new A.AuthGuard({ verifyAsync: async () => Promise.reject(new Error('bad')) }, coreFake, { getAllAndOverride: () => false });
  for (let i = 0; i < MAX + 10; i++) await bad.canActivate(ctx(req())).catch(() => null);
  check((await run(1)).ok === 1, 'requests with a bad token are not counted against the person');
  // a public route is never counted
  R.clearRateMemory();
  const pub = new A.AuthGuard({ verifyAsync: async () => claims }, coreFake, { getAllAndOverride: () => true });
  for (let i = 0; i < MAX + 10; i++) await pub.canActivate(ctx(req()));
  check((await run(1)).ok === 1, 'a public route is not counted against anybody');
  // the counter itself
  check(typeof R.overUser === 'function' && (await R.overUser('9:9')) === false, 'a first request is never refused');

  // the first request after a login (no 30 s profile copy yet: the account read from its shop's database) is counted too
  R.clearRateMemory();
  const row = { id: 7, name: 'Agent', email: 'agent@example.test', phone: '', roles: ['agent'], language: 'fr', active: true, token_version: 0 };
  const db = { query: async (sql) => (/token_version/.test(sql) && !/SELECT \*/.test(sql) ? [{ token_version: 0 }] : [row]) };
  shops[3] = { shop: { id: 3, slug: 'three', status: 'active' }, db };
  const fresh = new A.AuthGuard({ verifyAsync: async () => ({ sub: 7, shop: 3, tv: 0 }) }, { ...coreFake, withShop: async (s) => s }, { getAllAndOverride: () => false });
  const r1 = req();
  check((await fresh.canActivate(ctx(r1))) === true && !!r1.session && fresh.cache.has('3:7'), 'a first request after login reads the account (no copy yet) and passes');
  fresh.cache.clear();
  for (let i = 0; i < MAX - 2; i++) await R.overUser('3:7');
  const r2 = req();
  check((await fresh.canActivate(ctx(r2))) === true, `the ${MAX}th request, read from the database, passes`);
  fresh.cache.clear();
  let e2 = null;
  await fresh.canActivate(ctx(req())).catch((e) => (e2 = e));
  check(e2?.getStatus?.() === 429, 'the next one read from the database (no copy) is refused with 429 too', e2?.message);

  // the demo shop: its accounts are shared by every visitor, so each visitor's address counts apart
  R.clearRateMemory();
  shops[4] = { shop: { id: 4, slug: 'demo', status: 'active', demo: true }, db: {} };
  const demo = new A.AuthGuard({ verifyAsync: async () => ({ sub: 1, shop: 4, tv: 0 }) }, coreFake, { getAllAndOverride: () => false });
  demo.cache.set('4:1', { s: { userId: 1 }, at: Date.now() + 3_600_000, tv: 0, ep: 0 });
  const visit = async (ip, n) => {
    let refused = 0;
    for (let i = 0; i < n; i++) await demo.canActivate(ctx({ ip, headers: { authorization: 'Bearer x' } })).catch((e) => e?.getStatus?.() === 429 && refused++);
    return refused;
  };
  check((await visit('198.51.100.20', MAX)) === 0 && (await visit('198.51.100.20', 1)) === 1, 'demo: one visitor looping is still stopped after the limit');
  check((await visit('198.51.100.21', 1)) === 0, 'demo: another visitor on the same shared account is not touched');
  check(A.countKey({ shop: { id: 1 } }, '1:5', { ip: '198.51.100.20' }) === '1:5', 'a real shop counts per account, whatever the address (an office or phones on many addresses)');
  R.clearRateMemory();
}

// ---------------------------------------------------------------- 8. a landing order per phone number (S-04b)
step('a landing page order per phone number (S-04b, D30: the same silent answer)');
{
  const { LANDING_PHONE_RATE_LIMITS } = require(join(ROOT, 'packages/shared/dist/index.js'));
  const MAX = LANDING_PHONE_RATE_LIMITS.order.max;
  check(MAX === 10 && LANDING_PHONE_RATE_LIMITS.order.windowMs === 600_000, 'one number: 10 orders per 10 minutes in a shop', LANDING_PHONE_RATE_LIMITS);
  R.clearRateMemory();
  const order = async (shop, phone, n) => {
    let refused = 0;
    for (let i = 0; i < n; i++) if (await R.overLandingPhone(shop, phone)) refused++;
    return refused;
  };
  check((await order(1, '0661234567', MAX)) === 0, `normal use passes: ${MAX} orders from one number`);
  check((await order(1, '0661234567', 1)) === 1, 'the next one is refused');
  check((await order(1, '+213 661 23 45 67', 1)) === 1 && (await order(1, '00213661234567', 1)) === 1 && (await order(1, '٠٦٦١٢٣٤٥٦٧', 1)) === 1, 'the same number written another way (+213, 00213, Arabic digits) is the same number');
  check((await order(1, 661234567, 1)) === 1, 'the number sent as a JSON number is the same number too (the order reads it so: S-04b review)');
  check((await order(1, '0771234567', 1)) === 0, 'another number is not touched');
  check((await order(2, '0661234567', 1)) === 0, 'the same number in another shop is counted apart');
  check((await order(1, '', 50)) === 0 && (await order(1, 'abc', 50)) === 0 && (await order(1, undefined, 50)) === 0 && (await order(1, { x: 1 }, 50)) === 0 && (await order(1, '021234567', 50)) === 0, 'no number, a bad one or a landline: never counted here (the order itself refuses it)');
  // the order door asks the address first, then the number: a refused address never counts against the number
  const api = (await import('node:fs')).readFileSync(join(ROOT, 'apps/server/src/api.ts'), 'utf8');
  const door = api.slice(api.indexOf('async landingOrder('), api.indexOf('async siteBook('));
  const ipAt = door.indexOf("overLanding(req.ip || 'unknown', 'order')");
  const phoneAt = door.indexOf('overLandingPhone(ref.shop.id, body?.phone)');
  check(ipAt > 0 && phoneAt > ipAt && !door.includes('429'), 'the order door checks the number after the address, with the same silent answer (no 429)');
  R.clearRateMemory();
}

// ---------------------------------------------------------------- 9. the MCP connector (P1-04e)
step("the MCP connector (P1-04e): calls per link and photos per address, in Redis like the others");
{
  const { MCP_RATE_LIMITS } = require(join(ROOT, 'packages/shared/dist/index.js'));
  check(
    MCP_RATE_LIMITS.calls.max === 120 && MCP_RATE_LIMITS.calls.windowMs === 60_000 && MCP_RATE_LIMITS.photos.max === 30 && MCP_RATE_LIMITS.photos.windowMs === 60_000,
    'the same numbers as before P1-04e: 120 calls per link and 30 photos per address, a minute',
    MCP_RATE_LIMITS,
  );
  const calls = async (grant, n) => {
    let refused = 0;
    for (let i = 0; i < n; i++) if (await R.overMcpCall(grant)) refused++;
    return refused;
  };
  const photos = async (ip, n) => {
    let refused = 0;
    for (let i = 0; i < n; i++) if (await R.overMcpPhoto(ip)) refused++;
    return refused;
  };
  R.clearRateMemory();
  check((await calls(7, 120)) === 0 && (await calls(7, 1)) === 1, 'memory: 120 calls of one link pass, the 121st is refused');
  check((await calls(8, 1)) === 0, 'another link is counted apart');
  check((await photos('203.0.113.20', 30)) === 0 && (await photos('203.0.113.20', 1)) === 1, 'memory: 30 photos from one address pass, the 31st is refused');
  check((await photos('203.0.113.21', 1)) === 0, 'another address is not touched');
  check((await photos('2001:db8:9:9::1', 30)) === 0 && (await photos('2001:db8:9:9:abcd::2', 1)) === 1, 'photos: an IPv6 /64 is one visitor');
  check((await calls(9, 1)) === 0 && (await photos('203.0.113.22', 1)) === 0, 'a link number and an address never share a counter');
  R.clearRateMemory();

  if (process.env.REDIS_URL) {
    const IORedis = require('ioredis');
    const r = new IORedis(process.env.REDIS_URL);
    const prefix = `pilotix:rl-test-mcp:${process.pid}:`;
    try {
      await R.keepRateLimits(process.env.REDIS_URL, prefix);
      check((await calls(41, 100)) === 0 && (await photos('192.0.2.40', 20)) === 0, 'Redis, copy 1: 100 calls of a link and 20 photos pass');
      R.clearRateMemory(); // another copy of the server: its own memory, the same Redis
      check((await calls(41, 20)) === 0 && (await calls(41, 1)) === 1, 'copy 2 sees the 100 calls of copy 1: the 121st is refused');
      check((await photos('192.0.2.40', 10)) === 0 && (await photos('192.0.2.40', 1)) === 1, 'copy 2 sees the 20 photos of copy 1: the 31st is refused');
      const keys = await r.keys(`${prefix}*`);
      check(keys.length === 2 && keys.every((k) => !k.includes('192.0.2') && !k.endsWith(':41')), 'two keys (the link, the address), fingerprints only', keys);
      const ttls = await Promise.all(keys.map((k) => r.pttl(k)));
      check(ttls.every((t) => t > 0 && t <= 60_000), 'each key ends with its window (1 minute)', ttls);
      await R.stopRateLimits();
      R.clearRateMemory(); // a restart (an update): memory empty, Redis kept
      await R.keepRateLimits(process.env.REDIS_URL, prefix);
      check((await calls(41, 1)) === 1 && (await photos('192.0.2.40', 1)) === 1, 'after a restart the link and the address are still over their limit');
      check((await calls(42, 120)) === 0, 'another link still passes');
      await R.stopRateLimits();
    } finally {
      const left = await r.keys(`${prefix}*`);
      if (left.length) await r.del(...left);
      r.disconnect();
    }
  }

  // the two doors of mcp.ts count through these, and nothing of their own is left in a copy's memory
  const src = (await import('node:fs')).readFileSync(join(ROOT, 'apps/server/src/mcp.ts'), 'utf8');
  const msg = src.slice(src.indexOf('async message('), src.indexOf('async message(') + 900);
  const pic = src.slice(src.indexOf('async photo('), src.indexOf('async photo(') + 900);
  check(/if \(await overMcpCall\(access\.grantId\)\) return fail\(429/.test(msg), "mcp.ts POST message: 429 through overMcpCall, per link");
  check(/if \(await overMcpPhoto\(req\.ip \|\| ''\)\) return reply\(429/.test(pic) && pic.indexOf('overMcpPhoto') < pic.indexOf('mcpPhotoAdd'), 'mcp.ts POST photo: 429 through overMcpPhoto, before the photo is read');
  check(!/new Map<[^>]*\{ n: number; until: number \}>/.test(src), 'mcp.ts keeps no counter of its own in memory');
  R.clearRateMemory();
}

console.log(failed ? `\n${failed} check(s) failed` : '\nAll rate-limit checks passed');
process.exit(failed ? 1 : 0);
