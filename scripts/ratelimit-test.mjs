// Check of the rate limits counted in Redis (ledger S-04; built server in apps/server/dist):
//   1. memory (no Redis): the numbers of `@pilotix/shared › LANDING_RATE_LIMITS`, the request after the limit refused,
//      an IPv6 /64 is one visitor, each door counted apart, a new window after the old one ends, normal use passes
//   2. Redis (REDIS_URL, own keys beside a real server): every copy shares the counters, a restart keeps them, the key
//      holds no address and ends with its window; Redis away → counted in memory, nothing refused because of it;
//   3. Redis stalled (connected, then silent): one wait of ~300 ms, then left alone 5 s, still counted in memory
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

console.log(failed ? `\n${failed} check(s) failed` : '\nAll rate-limit checks passed');
process.exit(failed ? 1 : 0);
