// Check of « who is still on an old phone app » (ledger R-07b; built server in apps/server/dist):
//   1. the count: one mark per session and day, under the last build seen, 7 and 30 days, caps, wrong headers ignored
//   2. Redis (REDIS_URL, own keys beside a real server): kept across a restart, two server copies count a session once,
//      Redis away → kept in memory and sent later
//   node scripts/appbuilds-test.mjs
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
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const D = 86_400_000;
const B = require(join(ROOT, 'apps/server/dist/appbuilds.js'));
const { apiDayOf } = require(join(ROOT, 'apps/server/dist/apistats.js'));
const now = Date.now();
const today = apiDayOf(now);
const short = (r) => r.map((x) => [x.build, x.week, x.month, x.lastDay]);

console.log('→ the count');
{
  const b = new B.AppBuilds();
  b.mark('s1', 57, now - 3 * D); // updated since: counts under 86 only
  b.mark('s2', 57, now - 10 * D); // not seen for 10 days
  b.mark('s3', 0, now - 40 * D); // more than 30 days ago
  b.mark('s1', 86, now);
  b.mark('s1', 86, now);
  b.mark('s4', 86, now - 6 * D);
  b.mark('s5', 86, now - 7 * D);
  let r = await B.appBuildReport(b, now);
  check(same(short(r), [[86, 2, 3, today], [57, 0, 1, apiDayOf(now - 10 * D)]]), 'each session once, under its last build; 7 and 30 days; the newest build first', r);
  b.mark('s4', 57, now); // an older app put back: the last one seen counts
  r = await B.appBuildReport(b, now);
  check(same(short(r), [[86, 1, 2, today], [57, 1, 2, today]]), 'the last build seen counts, even an older one', r);

  const h = new B.AppBuilds();
  for (const v of [undefined, '', 'abc', '-3', '86, 57', '99999999', ['86']]) B.noteAppBuild({ 'x-pilotix-app': v }, 'j', h);
  B.noteAppBuild(undefined, 'j', h);
  check(h.pending(today).size === 0, 'no header or a wrong one: nothing marked, nothing thrown');
  B.noteAppBuild({ 'x-pilotix-app': '86' }, 'session-id-1', h);
  B.noteAppBuild({ 'x-pilotix-app': '86' }, 'session-id-1', h);
  const keys = [...h.pending(today).keys()];
  check(keys.length === 1 && /^[0-9a-f]{16}$/.test(keys[0]), 'one mark a day, under a fingerprint, never the session id', keys);

  const many = new B.AppBuilds();
  for (let i = 0; i < B.APP_BUILD_MAX + 50; i++) many.mark(`s${i}`, 86, now);
  many.mark('s1', 87, now);
  check(many.pending(today).size === B.APP_BUILD_MAX && many.pending(today).get('s1') === 87, `at most ${B.APP_BUILD_MAX} sessions a day; those known still move`);

  const daily = new B.AppBuilds();
  daily.mark('s1', 86, now - D);
  daily.take(); // sent
  daily.mark('s1', 86, now);
  check(daily.pending(today).get('s1') === 86, 'the same build the next day: marked again (a phone used every day stays in « 7 days »)');

  const back = new B.AppBuilds();
  back.mark('s1', 57, now);
  const taken = back.take();
  back.mark('s1', 86, now);
  back.putBack(taken);
  check(back.pending(today).get('s1') === 86, 'a failed send put back never hides a newer mark');
}

if (process.env.REDIS_URL) {
  console.log('→ kept in Redis');
  const IORedis = require('ioredis');
  const r = new IORedis(process.env.REDIS_URL);
  const prefix = `pilotix:test-appbuild:${now.toString(36)}:`;
  const start = (url, b) => B.keepAppBuilds(url, b, 3_600_000, prefix);
  try {
    let b = new B.AppBuilds();
    await start(process.env.REDIS_URL, b);
    b.mark('s2', 57, now - D);
    b.mark('s1', 57, now);
    await Promise.all([B.sendAppBuilds(b), B.sendAppBuilds(b)]);
    check(b.pending(today).size === 0 && same(await r.hgetall(prefix + today), { s1: '57' }), 'sent: one field per session, the build only');
    check((await r.pttl(prefix + today)) > (B.APP_BUILD_DAYS - 1) * D, 'kept 30 days and more');
    b.mark('s1', 57, now);
    check(b.pending(today).size === 0, 'the same build again: nothing to write');
    b.mark('s3', 86, now);
    await B.stopKeepingAppBuilds(b); // the server stops: the last marks sent
    b = new B.AppBuilds(); // a new one, or a second copy: it knows nothing of the first
    await start(process.env.REDIS_URL, b);
    b.mark('s3', 86, now);
    b.mark('s1', 86, now); // updated, not sent yet
    let rep = await B.appBuildReport(b, now);
    check(same(short(rep), [[86, 2, 2, today], [57, 1, 1, apiDayOf(now - D)]]), 'after a restart: Redis and what waits, each session once', rep);
    await r.hset(prefix + today, 'x', 'not a build');
    check((await B.appBuildReport(b, now)).length === 2, 'a broken line is ignored');
    await B.stopKeepingAppBuilds(b);
    // Redis away: kept in memory, then sent
    b = new B.AppBuilds();
    await start('redis://127.0.0.1:1', b);
    b.mark('s9', 90, now);
    await B.sendAppBuilds(b);
    rep = await B.appBuildReport(b, now);
    check(rep === null && b.pending(today).get('s9') === 90, 'Redis away: kept in memory; the Doctor says « not available », never a part of the count', rep);
    await B.stopKeepingAppBuilds(b);
    await start(process.env.REDIS_URL, b);
    // one day refused by Redis (its key is not a hash): everything kept and sent again later
    await r.set(prefix + apiDayOf(now - 2 * D), 'x');
    b.mark('s8', 57, now - 2 * D);
    await B.sendAppBuilds(b);
    check(b.pending(today).size === 1, 'refused: kept for the next time');
    await r.del(prefix + apiDayOf(now - 2 * D));
    await B.sendAppBuilds(b);
    check((await r.hget(prefix + today, 's9')) === '90' && (await r.hget(prefix + apiDayOf(now - 2 * D), 's8')) === '57' && b.pending(today).size === 0, 'Redis back: sent');
    await B.stopKeepingAppBuilds(b);
  } finally {
    const keys = await r.keys(`${prefix}*`);
    if (keys.length) await r.del(...keys);
    r.disconnect();
  }
} else console.log('(no REDIS_URL: the Redis part is skipped)');

console.log(failed ? `\n${failed} check(s) failed` : '\nall checks passed');
process.exit(failed ? 1 : 0);
