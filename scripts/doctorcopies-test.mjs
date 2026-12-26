// S-05b: the Doctor with 2+ copies of the website (apps/server/src/doctorcopies.ts, doctor.ts).
//   1. in-process (built server, no Redis): the same error seen by two copies is one group, whichever copy is read first
//   2. with Redis (a database of its own): each copy has a place of its own and none writes over another's; the next copy
//      that starts goes on from the lines of one that stopped; a place lost, or none free; « Résolu » on a stopped copy's
//      lines; the silent worker's alert leaves from one copy, and from another one once the first is gone
//   3. two real copies of the website (ports 3062, 3063): an error on a screen of each is in the Doctor of both, once;
//      « Résolu » pressed on one is done on both; one killed: its lines stay, and are still there once when it is back
//   DATABASE_URL=… REDIS_URL=… JWT_SECRET=… MAILS_DIR=… node scripts/doctorcopies-test.mjs   (after npm run seed:demo,
//   with scripts/smtp-sink.cjs running: the control room's login asks for a code by e-mail)
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { dirname, join, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { staffLogin } from './mailbox.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(join(ROOT, 'apps/server/package.json'));
const DIST = join(ROOT, 'apps/server/dist');
const REDIS_URL = process.env.REDIS_URL ?? '';
let failed = 0;
function check(cond, label, extra) {
  console.log(`${cond ? '✓' : '✗'} ${label}${!cond && extra !== undefined ? ` — ${JSON.stringify(extra).slice(0, 500)}` : ''}`);
  if (!cond) failed++;
}
const step = (s) => console.log(`→ ${s}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 20_000) => {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(200)) if (await fn()) return true;
  return false;
};

/** The server's modules as one more copy of the website has them: its own memory, its own name (port). */
function copy(port, redis) {
  for (const k of Object.keys(require.cache)) if (k.startsWith(DIST + sep)) delete require.cache[k];
  Object.assign(process.env, { PORT: String(port), PROCESS_ROLE: 'web', REDIS_URL: redis });
  const doc = require(join(DIST, 'doctor.js'));
  return { doc, places: require(join(DIST, 'doctorcopies.js')), watchers: require(join(DIST, 'watchers.js')), state: doc.doctorState };
}

// ---------------------------------------------------------------- 1. in-process
step('one error seen by two copies');
{
  const { doc } = copy(1, '');
  const T = Date.now() - 60_000;
  const group = (o) => ({ v: 1, history: [['k', { level: 'error', source: 'API', message: 'boom', firstAt: T, lastAt: T, count: 1, firstVersion: 'aaaaaaa', lastVersion: 'aaaaaaa', shops: [], people: [], resolvedAt: null, backAt: null, ...o }]] });
  const both = (a, b) => [[a, b], [b, a]].map((sites) => doc.combinedDoctor(new doc.DoctorState('bbbbbbb'), null, 'web', Date.now(), sites.map(group)).history30());
  const same = (l, ok) => l.every((h) => h.length === 1 && ok(h[0]));
  const seen = both({ count: 2 }, { firstAt: T - 9000, lastAt: T + 5000, count: 3, message: 'boom', lastVersion: 'bbbbbbb', firstVersion: '9999999' });
  check(same(seen, (h) => h.count === 5 && h.lastAt === new Date(T + 5000).toISOString() && h.firstAt === new Date(T - 9000).toISOString() && h.firstVersion === '9999999' && h.lastVersion === 'bbbbbbb'), 'one group: both counts, the first and the last time of both', seen);
  const again = both({ resolvedAt: T + 1000 }, { lastAt: T + 5000 });
  check(same(again, (h) => h.cameBack), '« Résolu » on one, seen later by the other: it came back', again);
  const done = both({ resolvedAt: T + 1000 }, { resolvedAt: T + 1050, lastAt: T + 1020 });
  check(same(done, (h) => !h.cameBack), '« Résolu » on both: solved', done);
  const old = both({ resolvedAt: T + 1000 }, { backAt: T - 500, lastAt: T - 400 });
  check(same(old, (h) => !h.cameBack), 'came back before that « Résolu »: solved', old);
  const back = both({ resolvedAt: T + 1000 }, { backAt: T + 2000, lastAt: T + 3000 });
  check(same(back, (h) => h.cameBack), 'came back after it: still came back', back);
  check(doc.combinedDoctor(new doc.DoctorState('v'), null, 'web', Date.now(), [null, 'x', { v: 2 }, { v: 1, fails: 3, failed: 'x' }]).history30().length === 0, 'a copy that cannot be read is left out');
}

if (!REDIS_URL || !process.env.DATABASE_URL) {
  console.log('(no REDIS_URL / DATABASE_URL: the rest is skipped)');
  console.log(failed ? `\n✗ ${failed} check(s) failed` : '\n✓ S-05b, in-process part');
  process.exit(failed ? 1 : 0);
}

const IORedis = require('ioredis');
const { Pool } = require('pg');
const u = new URL(REDIS_URL);
u.pathname = '/6';
const REDIS = u.toString();
const r = new IORedis(REDIS, { maxRetriesPerRequest: 1 });
const pool = new Pool({ connectionString: process.env.DATABASE_URL });
await r.flushdb();
const json = async (k) => JSON.parse((await r.get(k)) ?? 'null');
const messages = (state) => state.errors().map((e) => [e.message, e.count]).sort();

// ---------------------------------------------------------------- 2. places, « Résolu », the alert
try {
  step('a place for each copy');
  const EVERY = 300; // the lease: 0.9 s
  const a = copy(1, REDIS);
  const b = copy(2, REDIS);
  const { placeKey, leaseKey } = a.places;
  check(placeKey(1) === a.doc.DOCTOR_KEY, 'the first place is the key a single website always used (an older version finds its lines there)');
  a.state.record('error', 'API', 'only on A');
  b.state.record('error', 'API', 'only on B');
  a.state.record('error', 'API', 'on both');
  b.state.record('error', 'API', 'on both');
  await a.doc.keepDoctor(REDIS, undefined, undefined, EVERY);
  await b.doc.keepDoctor(REDIS, undefined, undefined, EVERY);
  await a.doc.saveDoctor();
  await b.doc.saveDoctor();
  const all = [['on both', 2], ['only on A', 1], ['only on B', 1]];
  const eq = (x, y) => JSON.stringify(x) === JSON.stringify(y);
  check((await json(placeKey(1)))?.seen.length === 2 && (await json(placeKey(2)))?.seen.length === 2, 'each copy writes in its own place');
  const va = messages(await a.doc.doctorView());
  const vb = messages(await b.doc.doctorView());
  check(eq(va, all) && eq(vb, all), 'the report of each has the lines of both, each counted once', [va, vb]);
  await sleep(4 * EVERY);
  check((await r.get(leaseKey(1))) && (await r.get(leaseKey(2))), 'nothing new to write: the places are still held');

  step('the next copy that starts goes on from the lines of one that stopped');
  await a.doc.stopKeepingDoctor();
  check(!(await r.get(leaseKey(1)))?.endsWith(':1') && eq(messages(await b.doc.doctorView()), all), 'stopped: it holds no place, its lines are still in the report');
  const c = copy(3, REDIS);
  await c.doc.keepDoctor(REDIS, undefined, undefined, EVERY);
  await c.doc.saveDoctor();
  // (the one that stayed may be moving to the first place just now: any two places will do, one each)
  const holders = async () => (await r.mget(...[1, 2, 3, 4, 5, 6, 7, 8].map(leaseKey))).filter(Boolean).map((x) => x.split(':').pop()).sort();
  const oneEachHeld = await until(async () => eq(await holders(), ['2', '3']), 5000);
  const seen3 = [messages(await b.doc.doctorView()), messages(await c.doc.doctorView())];
  check(oneEachHeld && seen3.every((x) => eq(x, all)), 'the two copies hold one place each, each line still once', [await holders(), seen3]);

  step('one website killed by an update: the next one ends in the first place');
  await b.doc.stopKeepingDoctor();
  await c.doc.stopKeepingDoctor();
  await r.flushdb();
  const old1 = copy(6, REDIS);
  old1.state.record('error', 'API', 'before the update');
  old1.state.breaker({ service: 'api.down.com', kind: 'open', at: Date.now(), until: Date.now() + 120_000 });
  await old1.doc.keepDoctor(REDIS, undefined, undefined, 60_000);
  await old1.doc.saveDoctor();
  await r.pexpire(leaseKey(1), 700); // killed: its lease ends a little later
  const new1 = copy(7, REDIS);
  await new1.doc.keepDoctor(REDIS, undefined, undefined, EVERY);
  new1.state.record('error', 'API', 'after the update');
  await new1.doc.saveDoctor();
  const second = !!(await json(placeKey(2)));
  const oneEach = [['after the update', 1], ['before the update', 1]];
  const v1 = messages(await new1.doc.doctorView());
  await until(async () => (await r.get(leaseKey(1)))?.endsWith(':7') && !(await r.exists(placeKey(2))), 5000);
  await new1.doc.saveDoctor();
  const first1 = new a.doc.DoctorState();
  first1.restore(await json(placeKey(1)));
  check(second && eq(v1, oneEach) && eq(messages(first1), oneEach) && !(await r.exists(placeKey(2), leaseKey(2))), 'first in the second place, then in the first one with the lines of both, once: an older version finds them all', [second, v1, messages(first1), await r.keys('*')]);
  check(eq(messages(await new1.doc.doctorView()), oneEach) && first1.history30().every((h) => h.count === 1), 'its own report too', messages(await new1.doc.doctorView()));

  const calls = (x) => x.breakerList().map((s) => [s.service, s.state, s.days.reduce((n, d) => n + d.n, 0)]);
  check(eq(calls(old1.state), [['api.down.com', 'open', 1]]) && eq(calls(new1.state), [['api.down.com', 'closed', 1]]), 'an outside service stopped by the old one is called again by the new one, its stop still counted once', [calls(old1.state), calls(new1.state)]);

  step('a copy that lost its place to a new one: nothing counted twice');
  await r.del(leaseKey(1)); // Redis away for it longer than its lease
  const new2 = copy(8, REDIS);
  await new2.doc.keepDoctor(REDIS, undefined, undefined, EVERY);
  const taken = (await r.get(leaseKey(1)))?.endsWith(':8');
  new1.state.record('error', 'API', 'after the loss');
  new1.state.record('error', 'API', 'before the update');
  await until(async () => (await json(placeKey(2)))?.seen.length === 2, 5000);
  await new2.doc.saveDoctor();
  const three = [['after the loss', 1], ['after the update', 1], ['before the update', 2]];
  const [w1, w2] = [await new1.doc.doctorView(), await new2.doc.doctorView()];
  check(taken && eq(messages(w1), three) && eq(messages(w2), three), 'the new holder has the lines written there, the other one keeps only what came after', [taken, messages(w1), messages(w2)]);
  check(w1.history30().find((h) => h.message === 'before the update')?.count === 2, 'the 30-day counts too', w1.history30());
  // Redis emptied, and a new copy first: the old one's lines are nowhere else
  await new2.doc.stopKeepingDoctor();
  await new1.doc.saveDoctor();
  const kept = messages(new1.state);
  await r.multi().flushdb().set(leaseKey(1), 'web:new:1', 'PX', 60_000).set(leaseKey(2), 'web:new:1', 'PX', 60_000).exec();
  await sleep(3 * EVERY);
  await new1.doc.saveDoctor();
  check(kept.length > 0 && eq(messages(new1.state), kept) && (await r.exists(placeKey(3))) === 1, 'Redis emptied and its place taken: its lines are kept', [kept, messages(new1.state)]);
  await new1.doc.stopKeepingDoctor();
  await r.flushdb();
  await b.doc.keepDoctor(REDIS, undefined, undefined, EVERY);
  await b.doc.saveDoctor();
  await c.doc.keepDoctor(REDIS, undefined, undefined, EVERY);
  await c.doc.saveDoctor();

  step('a place lost, or none free');
  const mine = 'web:elsewhere:9';
  const dead = new c.doc.DoctorState();
  dead.record('error', 'API', 'left in the next place');
  await r.set(placeKey(3), JSON.stringify(dead.snapshot()));
  await r.set(leaseKey(2), mine); // another copy took it while Redis was away for this one
  const theirs = await r.get(placeKey(2));
  c.state.record('error', 'API', 'after the loss');
  await c.doc.saveDoctor();
  const third = await json(placeKey(3));
  check((await r.get(placeKey(2))) === theirs && (await r.get(leaseKey(3)))?.endsWith(':3') && ['after the loss', 'left in the next place'].every((m) => third?.seen.some((s) => s.message === m)), 'never written over the new holder’s: it takes another place with the lines left there, nothing is lost', third?.seen);
  check((await a.places.savePlace(r, 2, 'web:me:1', 1000, '{}', 1000)) === false && (await r.get(placeKey(2))) === theirs, 'a place held by another is never written, even when it was lost a moment before');
  for (let n = 1; n <= a.places.DOCTOR_PLACES; n++) await r.set(leaseKey(n), mine);
  const before = await r.mget(...[1, 2, 3].map(placeKey));
  c.state.record('error', 'API', 'no place');
  await c.doc.saveDoctor();
  check(eq(await r.mget(...[1, 2, 3].map(placeKey)), before) && messages(await c.doc.doctorView()).some(([m]) => m === 'no place'), 'every place held by others: in memory only, nothing written over');
  await r.del(leaseKey(4));
  await c.doc.saveDoctor();
  check((await json(placeKey(4)))?.seen.some((s) => s.message === 'no place'), 'a place free again: written there');

  step('« Résolu » on the lines of a copy that stopped');
  await b.doc.stopKeepingDoctor();
  await c.doc.stopKeepingDoctor();
  await r.flushdb();
  const { CoreService } = require(join(DIST, 'core.service.js'));
  const core = new CoreService();
  const keptRow = (await pool.query("SELECT value FROM platform.settings WHERE key = 'doctor_dismissed'")).rows[0];
  const d = copy(4, REDIS);
  const e = copy(5, REDIS);
  await d.doc.keepDoctor(REDIS, undefined, undefined, EVERY);
  await e.doc.keepDoctor(REDIS, undefined, undefined, EVERY);
  const sub = new IORedis(REDIS);
  await sub.subscribe(d.doc.DOCTOR_CMD_CHANNEL);
  const heard = [];
  sub.on('message', (_c, m) => Promise.all([d.doc.resolveFromPeer(m), e.doc.resolveFromPeer(m)]).then((x) => heard.push(x)));
  // a place nobody holds: an error of an older version, « new » only for a copy that knows the versions
  const gone = new d.doc.DoctorState('ccccccc', { startedAt: Date.now() - 1000 });
  gone.record('error', 'API', 'left by a stopped copy');
  await r.set(placeKey(5), JSON.stringify(gone.snapshot()), 'PX', 3_600_000);
  e.state.record('error', 'API', 'live on E');
  await e.doc.saveDoctor();
  check((await d.doc.doctorView()).errors().length === 2, 'both lines are in the report');
  await d.doc.dismissDoctor(core, 'errors', 'solve', 'test');
  check((await d.doc.doctorView()).errors().length === 0 && (await e.doc.doctorView()).errors().length === 0, 'gone from the report of both copies, right after the click', messages(await d.doc.doctorView()));
  check(eq(heard[0], [false, true]), 'the one that pressed leaves its own word aside, the other does it', heard);
  check((await r.pttl(placeKey(5))) > 0 && !(await r.get(leaseKey(5))), 'the stopped copy’s place: free again, and it still ends by itself');
  // killed a moment ago: its lease has not ended, it cannot hear
  const killed = new d.doc.DoctorState();
  killed.record('error', 'API', 'just killed');
  await r.set(placeKey(6), JSON.stringify(killed.snapshot()), 'PX', 3_600_000);
  await r.set(leaseKey(6), 'web:killed:1', 'PX', 3000);
  await sleep(5);
  const k0 = messages(await d.doc.doctorView());
  await d.doc.dismissDoctor(core, 'errors', 'solve', 'test');
  const k1 = [messages(await d.doc.doctorView()), messages(await e.doc.doctorView())];
  await r.del(leaseKey(6));
  await d.doc.dismissDoctor(core, 'browser', 'solve', 'test');
  await sleep(5);
  check(eq(k0, [['just killed', 1]]) && eq(k1, [[], []]) && !messages(await e.doc.doctorView()).length, 'a copy killed a moment ago, which cannot hear: gone from the report too, and for good', [k0, k1, messages(await e.doc.doctorView())]);
  // the same error again after the click, on a live copy, while the killed one still seems alive
  await r.set(placeKey(6), JSON.stringify(killed.snapshot()), 'PX', 3_600_000);
  await r.set(leaseKey(6), 'web:killed:1', 'PX', 2500);
  await sleep(5);
  await d.doc.dismissDoctor(core, 'errors', 'solve', 'test');
  await sleep(5);
  e.state.record('error', 'API', 'just killed');
  await e.doc.saveDoctor();
  const later = [];
  for (const x of [d, e]) later.push((await x.doc.doctorView()).newErrorsItem().level);
  check(eq(later, ['bad', 'bad']) && eq(messages(await d.doc.doctorView()), [['just killed', 1]]), 'the same error after the click: it came back, on both', [later, messages(await d.doc.doctorView())]);
  // once its lease has ended its saved lines are done for good, not only while the « Résolu » is remembered
  await until(async () => !(await r.get(leaseKey(6))), 4000);
  await d.doc.dismissDoctor(core, 'errors', 'solve', 'test');
  await r.set(placeKey(6), JSON.stringify(killed.snapshot(Date.now())), 'PX', 3_600_000);
  await r.set(leaseKey(6), 'web:killed:1', 'PX', 600);
  await sleep(5);
  await d.doc.dismissDoctor(core, 'errors', 'solve', 'test');
  const cleaned = await until(async () => (await json(placeKey(6)))?.seen.length === 0, 6000);
  await r.rename('pilotix:doctor:solved', 'solved-aside'); // 10 minutes later
  const after10 = messages(await d.doc.doctorView());
  await r.rename('solved-aside', 'pilotix:doctor:solved');
  check(cleaned && !after10.length, 'its lines are done for good once its lease has ended', after10);
  await r.del(placeKey(5), placeKey(6));
  // a stopped copy that starts again reads its lines without what was solved meanwhile
  await r.set(placeKey(3), JSON.stringify({ ...killed.snapshot(), at: Date.now() - 60_000 }));
  for (const n of [1, 2]) check(!!(await r.get(leaseKey(n))), `place ${n} is held`);
  const f = copy(9, REDIS);
  await f.doc.keepDoctor(REDIS, undefined, undefined, EVERY);
  check((await r.get(leaseKey(3)))?.endsWith(':9') && f.state.errors().length === 0, 'the next copy in its place does not bring them back', messages(f.state));
  await f.doc.stopKeepingDoctor();
  await r.del(placeKey(3));
  // « came back » known by one copy, « Résolu » pressed on the other
  e.state.record('error', 'API', 'live on E');
  await e.doc.saveDoctor();
  const level = async (x) => (await x.doc.doctorView()).newErrorsItem().level;
  const l1 = [await level(d), await level(e)];
  await d.doc.dismissDoctor(core, 'errorsNew', 'solve', 'test');
  check(eq(l1, ['bad', 'bad']) && eq([await level(d), await level(e)], ['ok', 'ok']), 'an error that came back on E, « Résolu » on D: solved on both', [l1, await level(d), await level(e)]);
  // solved on D, then seen for the first time by E: only the two together know that it came back
  d.state.record('error', 'API', 'moves');
  d.state.clear();
  await sleep(5);
  e.state.record('error', 'API', 'moves');
  await d.doc.saveDoctor();
  await e.doc.saveDoctor();
  const l2 = [await level(d), await level(e)];
  const own = e.state.newErrorKeys().length;
  await d.doc.dismissDoctor(core, 'errorsNew', 'solve', 'test'); // E does not know by itself that it is one: it is told which
  check(own === 0 && eq(l2, ['bad', 'bad']) && eq([await level(d), await level(e)], ['ok', 'ok']), 'solved on D, seen again by E: it came back; « Résolu » ends it', [l2, await level(d), await level(e)]);
  sub.disconnect();
  if (keptRow) await pool.query("UPDATE platform.settings SET value = $1 WHERE key = 'doctor_dismissed'", [JSON.stringify(keptRow.value)]);

  step('the silent worker’s alert: one copy tells');
  const told = { d: 0, e: 0 };
  const watch = (x, name) => x.watchers.startWorkerWatch(core, 'web', 200, 0, async () => void told[name]++);
  watch(d, 'd');
  watch(e, 'e');
  await sleep(1500);
  const first = told.d ? 'd' : 'e';
  const other = first === 'd' ? 'e' : 'd';
  check(told[first] >= 3 && told[other] === 0, 'two copies look, one sends', told);
  (first === 'd' ? d : e).watchers.stopWorkerWatch();
  await sleep(1500);
  check(told[other] > 0, 'the one that sent is gone: the other sends after its turn', told);
  d.watchers.stopWorkerWatch();
  e.watchers.stopWorkerWatch();
  await r.del('pilotix:doctor:teller');
  await pool.query("DELETE FROM platform.settings WHERE key = 'doctor_teller'");
  const query = (sql, args) => core.t.platform.query(sql, args);
  const down = () => Promise.reject(new Error('down'));
  const ask = (x, name, red, q, ttl = 60_000) => x.places.myTurnToTell(red, q, ttl, name);
  check((await ask(d, 'D', r, query)) && !(await ask(e, 'E', r, query)), 'Redis there: one of them');
  check(!(await ask(e, 'E', null, query)) && (await ask(d, 'D', null, query)), 'Redis away: the database, the same one');
  check(!(await ask(e, 'E', null, down)) && (await ask(d, 'D', null, down)), 'both away: the same one again');
  await pool.query("DELETE FROM platform.settings WHERE key = 'doctor_teller'");
  const race = await Promise.all([ask(d, 'D', null, query, 300), ask(e, 'E', null, query, 300)]);
  check(race.filter(Boolean).length === 1, 'Redis away, both ask at once: one', race);
  await sleep(400);
  check(await ask(race[0] ? e : d, race[0] ? 'E' : 'D', null, query, 300), 'its turn ended in the database: the other one');
  const hung = { status: 'ready', eval: () => new Promise(() => {}) };
  const t0 = Date.now();
  await d.places.myTurnToTell(hung, down, 300, 'D', 200);
  check(Date.now() - t0 < 1500, 'a Redis that never answers does not hold the alert', Date.now() - t0);
  await pool.query("DELETE FROM platform.settings WHERE key = 'doctor_teller'");
  await d.doc.stopKeepingDoctor();
  await e.doc.stopKeepingDoctor();
  await core.onModuleDestroy();
} catch (e) {
  check(false, `places: ${e.stack}`);
}

// ---------------------------------------------------------------- 3. two real copies
const procs = [];
let logs = '';
try {
  step('two real copies of the website (ports 3062, 3063)');
  await r.flushdb();
  const start = (port) => {
    const p = spawn(process.execPath, [join(DIST, 'main.js')], { env: { ...process.env, REDIS_URL: REDIS, PROCESS_ROLE: 'web', PORT: String(port), PUBLIC_URL: 'http://localhost:3062' }, stdio: ['ignore', 'pipe', 'pipe'] });
    for (const s of [p.stdout, p.stderr]) s.on('data', (x) => (logs += `[${port}] ${x}`));
    procs.push(p);
    return p;
  };
  const A = 'http://localhost:3062/api';
  const B = 'http://localhost:3063/api';
  const up = (api) => until(async () => (await fetch(`${api}/health`).catch(() => null))?.ok, 60_000);
  let pa = start(3062);
  start(3063);
  check((await Promise.all([up(A), up(B)])).every(Boolean), 'both answer');
  const bcrypt = require(createRequire(join(ROOT, 'packages/core/package.json')).resolve('bcryptjs'));
  const run = Date.now().toString(36);
  const OWNER = { email: `copies-${run}@pilotix.test`, password: 'Owner-Password-1' };
  await pool.query(`INSERT INTO platform.staff (name, email, password_hash, role) VALUES ('Copies Test', $1, $2, 'owner')`, [OWNER.email, await bcrypt.hash(OWNER.password, 10)]);
  const staff = (await staffLogin(A, OWNER.email, OWNER.password)).data?.token;
  const post = async (api, path, token, body = {}) => {
    const res = await fetch(api + path, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body) });
    return { status: res.status, data: await res.json().catch(() => null) };
  };
  const shop = (await post(A, '/auth/login', null, { email: 'admin@demo.pilotix.dz', password: 'demo-pilotix' })).data?.token;
  check(!!staff && !!shop, 'the control room and a shop log in');
  const words = { A: `ecran alpha ${run}`, B: `ecran beta ${run}` };
  const say = (api, message) => post(api, '/client-report', shop, { items: [{ kind: 'error', page: 'orders', device: 'phone', message }] });
  const sent = [await say(A, words.A), await say(B, words.B)];
  check(sent.every((x) => x.status < 300), 'an error on a screen of each', sent);
  const seen = async (api) => {
    const errors = (await post(api, '/platform/doctor', staff)).data?.errors ?? [];
    return Object.values(words).map((w) => errors.filter((x) => x.message.includes(w.replace(/\d{6,}/g, '')) || x.message.includes(w)).reduce((n, x) => n + x.count, 0)).join();
  };
  const everywhere = (want, apis = [A, B]) => until(async () => (await Promise.all(apis.map(seen))).every((x) => x === want), 25_000);
  check(await everywhere('1,1'), 'the Doctor of each copy shows both, once', [await seen(A), await seen(B)]);
  // killed, no time to say goodbye
  pa.kill('SIGKILL');
  await sleep(500);
  check((await seen(B)) === '1,1', 'one killed: its lines stay in the other’s Doctor', await seen(B));
  pa = start(3062);
  check(await up(A), 'it is back');
  check(await everywhere('1,1'), 'back in its own place: each line still once', [await seen(A), await seen(B)]);
  const places = (await r.keys('pilotix:doctor:state*')).sort();
  check(places.length === 2, 'two copies, two places', places);
  // killed again, and « Résolu » pressed before anyone can know it
  pa.kill('SIGKILL');
  await sleep(300);
  await post(B, '/platform/doctor/dismiss', staff, { id: 'browser', kind: 'solve' });
  check((await seen(B)) === '0,0', '« Résolu » right after a copy was killed: gone', await seen(B));
  start(3062);
  check((await up(A)) && (await everywhere('0,0')), 'and not brought back by the copy that starts again', [await seen(A), await seen(B)]);
  check((await Promise.all([say(A, words.A), say(B, words.B)])).every((x) => x.status < 300) && (await everywhere('1,1')), 'the same errors again: shown again', [await seen(A), await seen(B)]);
  const t = Date.now();
  const solved = await post(B, '/platform/doctor/dismiss', staff, { id: 'browser', kind: 'solve' });
  const now = [await seen(A), await seen(B)];
  check(solved.status < 300 && now.every((x) => x === '0,0'), '« Résolu » pressed on one: gone from both, right after the click', { status: solved.status, now, ms: Date.now() - t });
  await pool.query('DELETE FROM platform.staff WHERE email = $1', [OWNER.email]);
} catch (e) {
  check(false, `two copies: ${e.stack}`);
} finally {
  for (const p of procs) p.kill();
  await r.flushdb().catch(() => null);
  r.disconnect();
  await pool.end();
  if (failed) console.log(logs.slice(-3000));
}

console.log(failed ? `\n✗ ${failed} check(s) failed` : '\n✓ S-05b: the Doctor with several copies of the website');
process.exit(failed ? 1 : 0);
