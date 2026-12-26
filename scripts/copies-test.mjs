// S-05c: what is left in one copy's memory with 2+ copies of the website (the list: docs/copies.md). Built server, a real
// Redis (its own database, 10); each « copy » is its own copy of the server's modules with its own Redis connections.
//   1. wrong passwords (limits.ts): a good password on one copy clears the count of all, a copy that starts knows the
//      failures of all, many tries at the very same moment: each copy lets its own limit through once, never more
//   2. the phone app's one-time proof (integrity.ts): sent to two copies at the same moment, one takes it (the database)
//   3. « Lancer les tests » (watchers.ts): run on one copy, shown by the other; the last one that ran wins
//   4. « Changer les clés secrètes » of Turnstile: asked on two copies at once, done once
//   5. one answer at a time for one person (core turns.ts, R-15): two copies on a real PostgreSQL, no connection held
//   6. left in each copy's memory on purpose, with what it costs: the trap alarm's lines, the shops' domains, the couriers' breaker
//   DATABASE_URL=… REDIS_URL=… node scripts/copies-test.mjs   (after npm run migrate)
import { createRequire } from 'node:module';
import { dirname, join, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(join(ROOT, 'apps/server/package.json'));
if (!process.env.REDIS_URL || !process.env.DATABASE_URL) {
  console.error('REDIS_URL and DATABASE_URL are needed');
  process.exit(1);
}
const at = new URL(process.env.REDIS_URL);
at.pathname = '/10';
const REDIS = at.toString();
Object.assign(process.env, { REDIS_URL: REDIS, PROCESS_ROLE: 'web', SMTP_HOST: '', PLAY_INTEGRITY_MODE: 'required' });
process.env.JWT_SECRET ||= 'copies-test-only-secret-0123456789abcdef';
let failed = 0;
function check(cond, label, extra) {
  console.log(`${cond ? '✓' : '✗'} ${label}${!cond && extra !== undefined ? ` — ${JSON.stringify(extra)?.slice(0, 500)}` : ''}`);
  if (!cond) failed++;
}
const step = (s) => console.log(`→ ${s}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 3000) => {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(20)) if (await fn()) return true;
  return false;
};

const DIST = join(ROOT, 'apps/server/dist') + sep;
const BREAKER = join(ROOT, 'packages/core/dist/breaker.js');
const TURNS = join(ROOT, 'packages/core/dist/modules/turns.js');
/** The server's modules as one more copy of the website has them: its own memory, its own name (port). */
function copy(port) {
  for (const k of Object.keys(require.cache)) if (k.startsWith(DIST) || k === BREAKER || k === TURNS) delete require.cache[k];
  process.env.PORT = String(port);
  const names = ['config', 'bothlock', 'limits', 'cacheclear', 'integrity', 'doctor', 'watchers', 'turnstile', 'trap'];
  return { ...Object.fromEntries(names.map((f) => [f, require(`${DIST}${f}.js`)])), breaker: require(BREAKER), turns: require(TURNS) };
}
const IORedis = require('ioredis');
const { Pool } = require('pg');
const r = new IORedis(REDIS, { maxRetriesPerRequest: 1 });
const pool = new Pool({ connectionString: process.env.DATABASE_URL });
const conns = [];
const open = () => (conns.push(new IORedis(REDIS)), conns.at(-1));
await r.flushdb();
const [a, b] = [copy(1), copy(2)];
const quiet = { tellCopies: null, clearFromCopy() {} };

try {
  // ---------------------------------------------------------------- 1. wrong passwords
  step('wrong passwords: one count for all the copies');
  const refused = (c, key, max, held) => {
    try {
      c.limits.checkLogin(key, max, held);
      return false;
    } catch (e) {
      return e.getStatus() === 429;
    }
  };
  const wrong = (c, key, n) => {
    for (let i = 0; i < n; i++) c.limits.failedLogin(key);
  };
  // (Redis channels are one for the whole server: a real server beside this script listens on this one too)
  const listeners = async () => Number((await r.pubsub('NUMSUB', a.cacheclear.CACHE_CLEAR_CHANNEL))[1]);
  const others = await listeners();
  for (const c of [a, b]) {
    await c.limits.keepLimits(REDIS);
    c.cacheclear.wireCacheClear(quiet, open(), open());
  }
  check(await until(async () => (await listeners()) >= others + 2), 'both copies listen to each other');
  const mail = 'mail:someone@pilotix.test:203.0.113';
  wrong(b, mail, 5);
  await until(async () => (await r.keys('pilotix:ll:*')).length === 1);
  check(refused(b, mail, 5), 'copy B: 5 wrong passwords, refused');
  a.limits.clearLogin(mail); // a good password on A, or the control room opened the account again there
  check(await until(() => b.limits.failuresOf(mail) === 0), 'cleared on A: B forgets them at once', b.limits.failuresOf(mail));
  check(!refused(b, mail, 5), 'B lets the person in');
  await sleep(100);
  check(a.limits.failuresOf(mail) === 0 && b.limits.failuresOf(mail) === 0 && !(await r.keys('pilotix:ll:*')).length, 'and nothing brings them back');
  // B fails again just after: a new count, the same on both
  wrong(b, mail, 2);
  await sleep(50);
  a.limits.failuresOf(mail);
  check(await until(() => a.limits.failuresOf(mail) === 2), 'wrong again after it: counted from there, on both', a.limits.failuresOf(mail));
  // the words on the channel: fingerprints only, junk dropped
  const heard = [];
  const spy = open();
  await spy.subscribe(a.cacheclear.CACHE_CLEAR_CHANNEL);
  spy.on('message', (_c, m) => JSON.parse(m).c?.k === 'login' && heard.push(m));
  a.limits.clearLogin(mail);
  await until(() => heard.length > 0);
  await sleep(100);
  check(heard.length === 1 && !/someone|203\.0/.test(heard[0]), 'told once, never passed on, its fingerprint only (no e-mail, no address)', heard);
  const bad = [{ k: 'login' }, { k: 'login', key: 5 }, { k: 'login', key: 'x' }, { k: 'login', key: `${'a'.repeat(24)}\n` }].map((c) => a.cacheclear.decodeClear(JSON.stringify({ from: 'x', c })));
  check(bad.every((x) => x === null), 'a word of another shape is dropped', bad);

  // told only once the shared counter is gone; an answer asked before the clear never brings the count back
  const late = 'mail:late@pilotix.test:203.0.113';
  wrong(a, late, 4);
  await until(async () => (await r.keys('pilotix:ll:*')).length === 1);
  const sharedKey = (await r.keys('pilotix:ll:*'))[0];
  b.limits.failuresOf(late); // asked now, answered after the next line
  b.limits.forgetLogin(sharedKey.slice('pilotix:ll:'.length));
  await sleep(150);
  check(b.limits.failuresOf(late) === 0, 'an answer from Redis asked before the clear never brings the count back', b.limits.failuresOf(late));
  const tell = a.limits.limitNews.cleared;
  let there = null;
  a.limits.limitNews.cleared = () => void r.exists(sharedKey).then((n) => (there = n));
  a.limits.clearLogin(late);
  await until(() => there !== null);
  a.limits.limitNews.cleared = tell;
  check(there === 0, 'the other copies are told once the shared counter is gone', there);

  // the snapshot is one for all the copies: the last one written has only what its writer knew
  const [onA, onB] = ['login:198.51.100.1', 'login:198.51.100.2'];
  wrong(a, onA, 4);
  wrong(b, onB, 3);
  await until(async () => (await r.keys('pilotix:ll:*')).length === 2);
  await a.limits.saveLimits();
  await b.limits.saveLimits();
  const c3 = copy(3);
  await c3.limits.keepLimits(REDIS);
  check(refused(c3, onA, 4) && refused(c3, onB, 3), 'a copy that starts refuses at its very first check what the others counted', [c3.limits.failuresOf(onA), c3.limits.failuresOf(onB)]);
  await c3.limits.stopKeepingLimits();

  // many tries at the very same moment, on both: each copy counts the ones it is still checking by itself
  const burst = 'mail:burst@pilotix.test:203.0.113';
  const passed = [a, b].map((c) => Array.from({ length: 50 }, () => refused(c, burst, 5, true)).filter((x) => !x).length);
  check(passed.join() === '5,5', '50 at once on each copy: 5 pass on each, once', passed);
  for (const c of [a, b]) wrong(c, burst, 5);
  await sleep(1100); // (a counter is asked to Redis once a second at most)
  for (const c of [a, b]) c.limits.failuresOf(burst);
  await sleep(100);
  check(refused(a, burst, 5, true) && refused(b, burst, 5, true) && a.limits.failuresOf(burst) === 10, 'then refused on both for the rest of the 15 minutes', a.limits.failuresOf(burst));

  // ---------------------------------------------------------------- 2. the phone app's one-time proof
  step('the phone app’s one-time proof');
  const core = require('@pilotix/core');
  const t = { platform: { query: async (sql, p) => (await pool.query(sql, p)).rows } };
  // each copy's own answer from memory: « not used yet », as when the word of the other has not come
  const book = { isRevoked: async () => false, revoke: (id, exp) => core.revokeToken(t, id, exp) };
  const { PLAY_INTEGRITY } = require('@pilotix/core/dist/appintegrity');
  const nonce = a.integrity.newNonce();
  const verdict = async () => ({
    requestDetails: { requestPackageName: PLAY_INTEGRITY.packageName, nonce, timestampMillis: Date.now() },
    appIntegrity: { appRecognitionVerdict: PLAY_INTEGRITY.app, packageName: PLAY_INTEGRITY.packageName, certificateSha256Digest: a.config.config.playIntegrity.certs },
    deviceIntegrity: { deviceRecognitionVerdict: [PLAY_INTEGRITY.device] },
  });
  const headers = { 'user-agent': 'Mozilla/5.0 (Linux; Android 14) PilotixApp/1', [PLAY_INTEGRITY.header]: 'token' };
  const two = await Promise.all([a, b].map((c) => c.integrity.phoneLogin(headers, book, verdict)));
  check(two.filter(Boolean).length === 1, 'the same proof sent to two copies at the same moment: one phone session', two);
  const c4 = copy(4);
  check((await c4.integrity.phoneLogin(headers, book, verdict)) === false, 'and none on a copy that starts after');
  const id = `pi-test-${Date.now()}`;
  const ends = [await core.revokeToken(t, id, new Date(Date.now() + 60_000)), await core.revokeToken(t, id, new Date(Date.now() + 60_000)), await core.revokeToken(t, '', new Date())];
  check(ends.join() === 'true,false,false', 'written down once; what cannot be written is not a first use', ends);
  await pool.query('DELETE FROM platform.revoked_tokens WHERE jti = $1 OR jti LIKE $2', [id, `pi:%`]);

  // ---------------------------------------------------------------- 3. « Lancer les tests »
  step('« Lancer les tests »: run on one copy, shown by all');
  const { CoreService } = require(`${DIST}core.service.js`);
  const service = new CoreService();
  for (const c of [a, b]) await c.doctor.keepDoctor(REDIS, undefined, undefined, 60_000);
  const robot = async (c) => (await c.doctor.serverDoctor(service)).robot;
  const ran = (c, ms, name) => {
    Object.assign(c.watchers.watchState, { robot: { at: ms, shop: name, steps: [{ name: 'health', ok: true, ms: 5 }] }, runs: c.watchers.watchState.runs + 1 });
    c.doctor.doctorState.changes++;
  };
  check((await robot(a)) === null && (await robot(b)) === null, 'nothing ran yet: neither shows any');
  const T = Date.now() - 60_000;
  ran(a, T, 'run on A');
  await a.doctor.saveDoctor();
  check((await robot(a))?.shop === 'run on A' && (await robot(b))?.shop === 'run on A', 'run on A: B shows it too', await robot(b));
  await r.set('pilotix:doctor:worker', JSON.stringify({ v: 1, at: T + 1000, watch: { robot: { at: T + 1000, shop: 'the worker’s', steps: [] }, robotFailedBefore: [], outside: null, data: null, runs: 1 } }));
  check((await robot(a))?.shop === 'the worker’s' && (await robot(b))?.shop === 'the worker’s', 'the worker’s next one: both show it');
  ran(b, T + 2000, 'run on B');
  await b.doctor.saveDoctor();
  check((await robot(a))?.shop === 'run on B' && (await robot(b))?.shop === 'run on B', 'run on B after it: both show that one');
  await r.set('pilotix:doctor:state:2', JSON.stringify({ v: 1, at: Date.now(), watch: { robot: 'junk' } }));
  check((await robot(a)) !== undefined, 'a place that cannot be read: the report still answers');
  for (const c of [a, b]) await c.doctor.stopKeepingDoctor();
  await service.onModuleDestroy();

  // ---------------------------------------------------------------- 4. Turnstile's keys
  step('Turnstile’s secret keys changed: once');
  for (const c of [a, b]) await c.bothlock.keepBothLock(REDIS, 'web');
  const widgets = [{ sitekey: 'k1', secret: 's0', name: 'Pilotix 1', domains: ['one.test'] }];
  const query = async (sql, p = []) => {
    if (/^SELECT value FROM platform\.settings/.test(sql)) return p[0] === 'cloudflare_turnstile' ? [{ value: { accountId: 'a'.repeat(32), token: 't'.repeat(30) } }] : [];
    if (/FROM platform\.turnstile_widgets/.test(sql) && /^\s*SELECT/.test(sql)) return structuredClone(widgets);
    return [];
  };
  let rotations = 0;
  const real = globalThis.fetch;
  globalThis.fetch = async (url) => {
    if (/rotate_secret/.test(String(url))) rotations++;
    await sleep(200);
    return new Response(JSON.stringify({ success: true, result: { secret: `s${rotations}` } }), { status: 200 });
  };
  try {
    const fake = { t: { platform: { query } } };
    const both = await Promise.all([a, b].map((c) => c.turnstile.rotateTurnstile(fake).then(() => 'done', (e) => e.message)));
    check(rotations === 1 && both.filter((x) => x === 'done').length === 1 && both.some((x) => /déjà en cours/.test(x)), 'pressed on two copies at once: one changes them, the other is told', { rotations, both });
    check((await b.turnstile.rotateTurnstile(fake).then(() => 'done', (e) => e.message)) === 'done' && rotations === 2, 'over: it may be asked again', rotations);
  } finally {
    globalThis.fetch = real;
  }

  // ---------------------------------------------------------------- 5. one answer at a time for one person
  step('one answer at a time for one person, whatever the copy (R-15)');
  const services = [new CoreService(), new CoreService()];
  try {
    const shop = (await pool.query(`SELECT id FROM platform.shops WHERE status = 'active' ORDER BY id LIMIT 1`)).rows[0].id;
    const dbs = await Promise.all(services.map(async (s) => (await s.shop({ id: shop })).db));
    const turn = (i, key, fn, o) => [a, b][i % 2].turns.inTurn(dbs[i % 2], shop, key, fn, o);
    const left = async () => Number((await pool.query(`SELECT count(*)::int AS n FROM answer_turns WHERE key LIKE 'test:%'`)).rows[0].n);
    let [inside, most] = [0, 0];
    const answer = (ms) => async () => {
      most = Math.max(most, ++inside);
      await sleep(ms);
      inside--;
    };
    await Promise.all(Array.from({ length: 6 }, (_, i) => turn(i, 'test:one', answer(100))));
    check(most === 1 && (await left()) === 0, '6 answers for one person asked at once on two copies: one after the other, the turns given back', most);
    most = 0;
    // more than the connections of both copies: an answer that held one while the AI writes would stop the others
    const people = 120;
    await Promise.all(Array.from({ length: people }, (_, i) => turn(i, `test:p${i}`, answer(3000))));
    check(most === people && (await left()) === 0, `${people} persons at once: all answered at the same time, no database connection held`, most);
    // a copy that died: its turn is not moved on
    await pool.query(`INSERT INTO answer_turns (shop_id, key, holder, ends_at) VALUES ($1, 'test:dead', 'gone', now() + interval '1 second')`, [shop]);
    const t0 = Date.now();
    await turn(0, 'test:dead', answer(1));
    check(Date.now() - t0 >= 700 && (await left()) === 0, 'the turn of a copy that died ends by itself, not before', Date.now() - t0);
    let kept = true;
    const long = turn(0, 'test:long', () => sleep(2500), { turnMs: 1000 }).then(() => (kept = false));
    await sleep(200);
    await turn(1, 'test:long', async () => check(!kept, 'an answer longer than a turn keeps it to its end'), { turnMs: 1000 });
    await long;
  } finally {
    await pool.query(`DELETE FROM answer_turns WHERE key LIKE 'test:%'`);
    for (const s of services) await s.onModuleDestroy();
  }

  // ---------------------------------------------------------------- 6. left in each copy's memory on purpose
  step('left in each copy’s memory, and what it costs');
  const lines = [];
  const now = Date.now();
  for (const c of [a, b]) {
    const alarm = new c.trap.TrapAlarm(async (e) => void lines.push(e));
    for (let i = 0; i < 30; i++) alarm.note({ copy: 'web', how: 'key' }, { ip: '203.0.113.9', method: 'GET', headers: {} }, now + i);
  }
  check(lines.length === 2, 'the trap alarm: the same address on two copies, one journal line from each in 10 minutes', lines.length);
  const rows = [{ copy: 'web', how: 'key', ip: '203.0.113.9', lines: lines.length, last: new Date(now).toISOString() }];
  check(a.trap.trapItem(rows).params.count === 1, '… still one address in the Doctor');
  let many = 0;
  for (const c of [a, b]) {
    const alarm = new c.trap.TrapAlarm(async () => void many++);
    const minute = Math.floor(now / 60_000) * 60_000;
    for (let i = 0; i < 60; i++) alarm.note({ copy: 'web', how: 'key' }, { ip: `203.0.${i}.9`, method: 'GET', headers: {} }, minute + i);
  }
  check(many === 40, '60 addresses in a minute: 20 journal lines from each copy', many);
  // a shop's own domain, looked at by each copy
  const site = () => Object.assign(Object.create(CoreService.prototype), { domainFails: new Map(), log: { log() {} }, t: { platform: { query: async () => [{ id: 1, domain: 'shop.test' }] } } });
  const [s1, s2] = [site(), site()];
  for (let i = 0; i < 2; i++) await s1.checkShopDomains(async () => ({ ok: false }));
  const apart = [s1.shopDomainLive(1), s2.shopDomainLive(1)];
  for (let i = 0; i < 2; i++) await s2.checkShopDomains(async () => ({ ok: false }));
  check(apart.join() === 'false,true' && !s2.shopDomainLive(1), 'a shop’s domain that stops answering: each copy finds it at its own 2nd look', apart);
  const down = (c) => {
    let calls = 0;
    for (let i = 0; i < 20; i++) {
      const pass = c.breaker.breakerAsk('api.down.test');
      if (pass.stopped) continue;
      calls++;
      pass.fail();
    }
    return calls;
  };
  check(a.breaker !== b.breaker && [down(a), down(b)].join() === '5,5', 'a courier that is down: each copy stops by itself after its 5 calls');
} catch (e) {
  check(false, e.stack);
} finally {
  for (const c of [a, b]) {
    await c.limits.stopKeepingLimits();
    await c.doctor.stopKeepingDoctor();
    c.bothlock.stopBothLock();
  }
  for (const c of conns) c.disconnect();
  await r.flushdb().catch(() => null);
  r.disconnect();
  await pool.end();
}

console.log(failed ? `\n✗ ${failed} check(s) failed` : '\n✓ S-05c: nothing that matters stays in one copy’s memory');
process.exit(failed ? 1 : 0);
