// Check of what each small memory cache of the server answers (ledger S-03a; built server in apps/server/dist):
//   1. the counts: hits and misses per cache and day, days forgotten, put back
//   2. the server's own caches (shops, settings, system account): read once = a miss, again = a hit, cleared or too old = a miss
//   3. Redis (REDIS_URL, own keys beside a real server): the website's and the worker's reads added together, kept across
//      a restart, Redis away → kept in memory and added once; never a part of the count shown as all of it
//   node scripts/cachestats-test.mjs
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
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const D = 86_400_000;
const C = require(join(ROOT, 'apps/server/dist/cachestats.js'));
const { apiDayOf } = require(join(ROOT, 'apps/server/dist/apistats.js'));
const core = require('@pilotix/core');
const { CACHE_NAMES } = require('@pilotix/shared');
const now = Date.parse('2026-12-24T10:00:00Z');
const today = apiDayOf(now);
const of = (rep, name) => rep.find((c) => c.name === name);

step('the counts');
{
  const s = new C.CacheStats();
  s.count('shops', false, now);
  s.count('shops', true, now);
  s.count('shops', true, now);
  s.count('shops', true, now - 6 * D);
  s.count('shops', true, now - 7 * D);
  const rep = await C.cacheReport(s, now);
  check(same(rep.map((c) => c.name), [...CACHE_NAMES]), 'every cache is listed, also one nobody read');
  check(same(of(rep, 'shops').today, { hits: 2, misses: 1 }) && same(of(rep, 'shops').week, { hits: 3, misses: 1 }), 'today, and 7 days (the 8th left out)', of(rep, 'shops'));
  check(same(of(rep, 'rights').week, { hits: 0, misses: 0 }) && of(rep, 'rights').keptMs === core.CACHE_MS.rights, 'nothing read: zeros');
  const t = s.take();
  s.count('shops', true, now);
  s.putBack(t);
  check(same(s.pending(today).get('shops'), { hits: 3, misses: 1 }), 'put back adds to what was counted since', s.pending(today).get('shops'));
  s.count('shops', true, now + C.CACHE_DAYS_KEPT * D);
  check(s.pending(today).size === 0, `days older than ${C.CACHE_DAYS_KEPT} are forgotten`);
  core.cacheMeter.count = () => {
    throw new Error('broken');
  };
  core.noteCache('shops', true);
  check(true, 'a broken count never fails the read');
  core.cacheMeter.count = null;
}

step('the server’s own caches');
{
  // the real CoreService methods over a stand-in database
  const { CoreService } = require(join(ROOT, 'apps/server/dist/core.service.js'));
  const reads = [];
  core.cacheMeter.count = (name, hit) => reads.push(`${name}:${hit ? 'hit' : 'miss'}`);
  const svc = Object.create(CoreService.prototype);
  Object.assign(svc, { cache: new Map(), settingsCache: null, sys: new Map(), authEpoch: 0, t: { platform: { query: async () => [] }, shop: () => ({}) } });
  const took = () => reads.splice(0);
  await svc.settings();
  await svc.settings();
  check(same(took(), ['settings:miss', 'settings:hit']), 'settings: read, then from memory');
  await svc.shop({ id: 999 });
  await svc.shop({ id: 999 });
  await svc.shop({ id: 998 });
  check(same(took(), ['shops:miss', 'shops:hit', 'shops:miss']), 'shops: each one read once');
  svc.invalidate();
  await svc.settings();
  await svc.shop({ id: 999 });
  check(same(took(), ['settings:miss', 'shops:miss']), 'cleared (a change in the control room): read again');
  const real = Date.now;
  Date.now = () => real() + core.CACHE_MS.shops + 1;
  try {
    await svc.settings();
    await svc.shop({ id: 999 });
  } finally {
    Date.now = real;
  }
  check(same(took(), ['settings:miss', 'shops:miss']), 'older than its time: read again');
  const ref = { shop: { id: 5, slug: 'x' }, db: {} };
  svc.sys.set(5, { at: Date.now(), s: Promise.resolve({}) });
  await svc.systemSession(ref);
  check(same(took(), ['system:hit']), 'a shop’s system account: from memory');
  svc.sys.clear();
  await svc.systemSession({ shop: { id: 5, slug: 'x' }, db: { query: async () => [] } }).catch(() => null);
  check(same(took(), ['system:miss']), 'a shop’s system account not kept: read');
  const { boutiqueRights } = require(join(ROOT, 'packages/core/dist/modules/rights.js'));
  const db = { query: async () => [{ value: {} }] };
  await boutiqueRights(db);
  await boutiqueRights(db);
  check(same(took(), ['rights:miss', 'rights:hit']), 'role rights: read, then from memory');
  core.cacheMeter.count = null;
}

if (process.env.REDIS_URL) {
  step('Redis');
  const IORedis = require('ioredis').default ?? require('ioredis');
  const r = new IORedis(process.env.REDIS_URL);
  const prefix = `test:cache:${process.pid}:`;
  const start = (url, s) => C.keepCacheStats(url, s, 3_600_000, prefix);
  try {
    let s = new C.CacheStats();
    await start(process.env.REDIS_URL, s);
    core.noteCache('boards', true);
    check((await C.cacheReport(s)).find((c) => c.name === 'boards').today.hits === 1, 'started: the core’s caches are counted');
    s.take();
    s.count('sessions', true, now);
    s.count('sessions', false, now);
    const going = C.sendCacheStats(s);
    check(same(of(await C.cacheReport(s, now), 'sessions').today, { hits: 1, misses: 1 }), 'asked during a send: nothing missing');
    await going;
    await C.sendCacheStats(s);
    s.count('sessions', true, now);
    check(same(of(await C.cacheReport(s, now), 'sessions').today, { hits: 2, misses: 1 }), 'Redis and what waits, each read once');
    await C.stopKeepingCacheStats(s);
    // the other process (worker): its own reads, added
    s = new C.CacheStats();
    await start(process.env.REDIS_URL, s);
    s.count('sessions', true, now);
    await C.stopKeepingCacheStats(s);
    s = new C.CacheStats();
    await start(process.env.REDIS_URL, s);
    check(same(of(await C.cacheReport(s, now), 'sessions').today, { hits: 3, misses: 1 }), 'both processes added together, kept across a restart');
    check((await r.pttl(prefix + today)) > C.CACHE_DAYS_KEPT * D, 'forgotten by itself after its days');
    // one day refused by Redis (its key is not a hash): that day kept, the other in, nothing twice
    const bad = apiDayOf(now - D);
    await r.set(prefix + bad, 'x');
    s.count('shops', true, now - D);
    s.count('shops', true, now);
    await C.sendCacheStats(s);
    check((await C.cacheReport(s, now)) === null, 'a day that cannot be read: « not available », never a part of the count');
    await r.del(prefix + bad);
    await C.sendCacheStats(s);
    check(same(of(await C.cacheReport(s, now), 'shops'), { name: 'shops', keptMs: core.CACHE_MS.shops, today: { hits: 1, misses: 0 }, week: { hits: 2, misses: 0 } }), 'sent again later: each read once');
    await C.stopKeepingCacheStats(s);
    s = new C.CacheStats();
    await start('redis://127.0.0.1:1', s);
    s.count('shops', true, now);
    await C.sendCacheStats(s);
    check((await C.cacheReport(s, now)) === null && s.pending(today).get('shops').hits === 1, 'Redis away: kept in memory, the Doctor says « not available »');
    await C.stopKeepingCacheStats(s);
  } finally {
    const keys = await r.keys(`${prefix}*`);
    if (keys.length) await r.del(...keys);
    r.disconnect();
    core.cacheMeter.count = null;
  }
} else console.log('(no REDIS_URL: the Redis part is skipped)');

console.log(failed ? `\n${failed} check(s) failed` : '\nall checks passed');
process.exit(failed ? 1 : 0);
