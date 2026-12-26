// S-11b: the website and the worker (PROCESS_ROLE=web / worker, S-11a) as one for the screens and the Doctor.
//   1. in-process (built server, no Redis): the Doctor judged from both processes (combinedDoctor), the live relay with a
//      bus of its own (a worker's update reaches the website's listeners, nothing with PROCESS_ROLE unset, junk dropped)
//      S-05a: with 2 copies of the website, an update made on one reaches the other's listeners once, never passed on
//   2. two processes on the same database and Redis (a database of its own in Redis: never the server on port 3000's
//      queue): a worker and a website on port 3060. The website runs no job and its Doctor shows the worker's job runs
//      (none « late »); an update published by a worker reaches a screen of the website over Socket.IO; « Résolu » on
//      the jobs in the website's Doctor starts the worker's jobs again from now.
//   3. S-11e1 (Redis only): ZR's limits are one budget for both processes, its pauses reach both, each counts alone while
//      Redis is away; the website sends the red alerts when the worker is silent, never while it writes its copy
//   DATABASE_URL=… REDIS_URL=… JWT_SECRET=… MAILS_DIR=… node scripts/split-test.mjs   (after npm run seed:demo, with
//   scripts/smtp-sink.cjs running: the control room's login asks for a code by e-mail)
import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { staffLogin } from './mailbox.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(join(ROOT, 'apps/server/package.json'));
let failed = 0;
function check(cond, label, extra) {
  console.log(`${cond ? '✓' : '✗'} ${label}${!cond && extra !== undefined ? ` — ${JSON.stringify(extra).slice(0, 400)}` : ''}`);
  if (!cond) failed++;
}
const step = (s) => console.log(`→ ${s}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const MIN = 60_000;

const doc = require(join(ROOT, 'apps/server/dist/doctor.js'));
const relay = require(join(ROOT, 'apps/server/dist/liverelay.js'));

// ---------------------------------------------------------------- 1. in-process
step('the Doctor judged from both processes');
{
  // a second ahead: the lines recorded below (at the real time) are before it
  const now = Date.now() + 1000;
  // the worker started 40 min ago; one job ran 2 min ago, one failed, one never ran
  const worker = new doc.DoctorState('v1', { startedAt: now - 40 * MIN });
  worker.job('notify-run', true, undefined, now - 2 * MIN);
  worker.job('auto-run', false, 'boom', now - MIN);
  worker.record('error', 'Courier sync', '[shop-w] worker error');
  // the website: no job runs there, but it read back old job lines from before the switch (a run 3 h ago)
  const web = new doc.DoctorState('v1');
  web.job('notify-run', true, undefined, now - 180 * MIN);
  web.job('sheets-sync', true, undefined, now - 180 * MIN);
  web.record('error', 'API', 'web error');
  const wSnap = worker.snapshot(now);
  check(wSnap.startedAt === now - 40 * MIN && typeof wSnap.jobsSince === 'number', 'a copy says when its process started and its last « Résolu » on the jobs', wSnap.startedAt);

  const v = doc.combinedDoctor(web, wSnap, 'web', now);
  const job = (s, n) => s.jobList(now).find((j) => j.name === n);
  check(job(v, 'notify-run').state === 'ok' && job(v, 'notify-run').runs === 1, 'website: the worker’s run counts (ok, 1 run; not the website’s old one)', job(v, 'notify-run'));
  check(job(v, 'auto-run').state === 'failing', 'website: the worker’s failed job is failing', job(v, 'auto-run'));
  check(job(v, 'sheets-sync').runs === 0, 'website: its own old job lines are left out', job(v, 'sheets-sync'));
  check(v.startedAt === now - 40 * MIN, 'website: the jobs’ clock is the worker’s (a job that never ran is late from the worker’s start)', v.startedAt);
  check(job(v, 'courier-sync').state === 'waiting' && job(v, 'doctor-watch').state === 'late', 'website: 40 min after the worker’s start, a 10-min job never run is late, a 30-min one still waiting', [job(v, 'doctor-watch'), job(v, 'courier-sync')]);
  const msgs = v.errors(now).map((e) => e.message);
  check(msgs.includes('worker error') && msgs.includes('web error'), 'website: the errors of both', msgs);
  check(v.inLast(60 * MIN, 'error', now) === 2, 'website: counted once each', v.inLast(60 * MIN, 'error', now));

  // the worker's own Doctor watch: its own jobs, the website's errors too
  const w = doc.combinedDoctor(worker, web.snapshot(now), 'worker', now);
  check(job(w, 'notify-run').runs === 1 && job(w, 'sheets-sync').runs === 0, 'worker: its own jobs only (never the website’s old lines)', [job(w, 'notify-run'), job(w, 'sheets-sync')]);
  check(w.errors(now).length === 2, 'worker: judges the website’s errors too', w.errors(now));

  // no copy from the worker yet: its jobs wait, then turn late from the website's own start (a worker that never came)
  const none = doc.combinedDoctor(web, null, 'web', now);
  check(none.jobList(now).every((j) => j.runs === 0) && none.errors(now).length === 1, 'website, no worker copy yet: no job run, its own errors', none.jobList(now).filter((j) => j.runs));
  check(doc.combinedDoctor(web, { v: 2, junk: true }, 'web', now).jobList(now).every((j) => j.runs === 0), 'an unreadable copy is left out');

  // PROCESS_ROLE unset: the process's own state, the same object (as before)
  check(doc.combinedDoctor(web, wSnap, 'all', now) === web, 'PROCESS_ROLE unset: its own Doctor, unchanged');

  // « Résolu » on the jobs in the worker: the website's view counts again from then
  worker.resetJobs();
  const after = doc.combinedDoctor(web, worker.snapshot(), 'web');
  check(after.jobList().every((j) => j.runs === 0 && j.state !== 'late'), '« Résolu » on the jobs reaches the website’s view through the copy', after.jobList().filter((j) => j.runs || j.state === 'late'));
  check(doc.resolveLines(new doc.DoctorState(), 'cpu') === false && doc.resolveLines(new doc.DoctorState(), 'jobs') === true, '« Résolu » forgets lines only for the alerts that have them');
}

step('the live relay (a bus of its own)');
{
  let said = 0;
  class FakeBus {
    constructor(hub) {
      this.hub = hub;
      this.ev = new EventEmitter();
      this.channels = new Set();
      hub.add(this);
    }
    async publish(ch, msg) {
      if (ch === relay.LIVE_CHANNEL && ++said > 200) {
        console.log('✗ an update heard is passed on again: it never ends');
        process.exit(1);
      }
      for (const b of this.hub) if (b.channels.has(ch)) b.ev.emit('message', ch, msg);
      return 1;
    }
    async subscribe(...chs) {
      for (const c of chs) this.channels.add(c);
    }
    on(e, fn) {
      this.ev.on(e, fn);
    }
  }
  const fakeCore = () => {
    const ls = new Set();
    const got = [];
    return {
      got,
      onLive(fn) {
        ls.add(fn);
        return () => ls.delete(fn);
      },
      emitLive(shop, e) {
        for (const l of ls) l(shop, e);
      },
      listen() {
        ls.add((shop, e) => got.push([shop, e]));
      },
    };
  };
  const hub = new Set();
  const workerCore = fakeCore();
  const webCore = fakeCore();
  webCore.listen();
  const resolved = { web: [], worker: [] };
  const offW = await relay.wireRelay(workerCore, 'worker', new FakeBus(hub), new FakeBus(hub), (m) => resolved.worker.push(m));
  const offWeb = await relay.wireRelay(webCore, 'web', new FakeBus(hub), new FakeBus(hub), (m) => resolved.web.push(m));
  workerCore.emitLive(7, { type: 'orders' });
  workerCore.emitLive(8, { type: 'inbox', privateInbox: true, data: { to: [3], quiet: [] } });
  await sleep(20);
  check(webCore.got.length === 2 && webCore.got[0][0] === 7 && webCore.got[0][1].type === 'orders', 'a worker’s update reaches the website’s listeners, with its shop', webCore.got);
  check(webCore.got[1][1].privateInbox === true && webCore.got[1][1].data.to[0] === 3, 'a private bell line keeps who it is for', webCore.got[1]);
  // the website's own updates are not sent back (no loop), junk is dropped
  webCore.emitLive(9, { type: 'orders' });
  const bus = new FakeBus(hub);
  for (const junk of ['{', JSON.stringify({ shop: 0, e: { type: 'orders' } }), JSON.stringify({ shop: 1.5, e: { type: 'orders' } }), JSON.stringify({ shop: 3, e: { type: 'hack' } }), JSON.stringify({ shop: 3 })]) await bus.publish(relay.LIVE_CHANNEL, junk);
  await sleep(20);
  check(webCore.got.length === 3 && webCore.got[2][0] === 9, 'the website’s own update is done once here, junk is dropped', webCore.got);
  await bus.publish(doc.DOCTOR_CMD_CHANNEL, JSON.stringify({ id: 'jobs', from: 'web' }));
  await sleep(20);
  check(resolved.worker.length === 1 && resolved.web.length === 1, '« Résolu » is heard by both processes (each one leaves its own aside)', resolved);
  offW();
  workerCore.emitLive(7, { type: 'orders' });
  await sleep(20);
  check(webCore.got.length === 3, 'stopped: no more updates sent');
  // S-05a: two copies of the website
  const secondCore = fakeCore();
  secondCore.listen();
  const offSecond = await relay.wireRelay(secondCore, 'web', new FakeBus(hub), new FakeBus(hub), () => null);
  const n = webCore.got.length;
  said = 0;
  webCore.emitLive(11, { type: 'order', id: 5 });
  await sleep(20);
  check(webCore.got.length === n + 1 && secondCore.got.length === 1 && secondCore.got[0][0] === 11 && secondCore.got[0][1].id === 5, 'two copies: an update made on one reaches the screens of both, once each', [webCore.got.slice(n), secondCore.got]);
  check(said === 1, 'said once, never passed on (no loop)', said);
  secondCore.emitLive(12, { type: 'orders' });
  await sleep(20);
  check(webCore.got.length === n + 2 && secondCore.got.length === 2, 'and the other way', [webCore.got.slice(n), secondCore.got]);
  const TYPES = ['order', 'orderNote', 'orders', 'presence', 'chat', 'sav', 'stock', 'settings', 'inbox', 'rdv', 'lead'];
  const lost = TYPES.filter((type) => relay.decodeLive(relay.encodeLive(5, { type }))?.e.type !== type);
  check(!lost.length, 'every type of update passes (a new lead too)', lost);
  check(relay.decodeLive(JSON.stringify({ shop: 5, e: { type: 'toString' } })) === null, 'a type that is none of them is dropped');
  offWeb();
  offSecond();
  webCore.emitLive(11, { type: 'orders' });
  await sleep(20);
  check(secondCore.got.length === 2, 'stopped: nothing more is said');
  // PROCESS_ROLE unset: nothing is wired
  const allCore = fakeCore();
  const allBus = new FakeBus(hub);
  await relay.wireRelay(allCore, 'all', allBus, allBus);
  check(allBus.channels.size === 0, 'PROCESS_ROLE unset: no relay');
  check(relay.decodeLive(relay.encodeLive(5, { type: 'stock', id: 2 }))?.e.id === 2, 'an update read back as written');
}

step('the worker’s watch and the screens’ errors, judged from both (S-11b review)');
{
  const watchers = require(join(ROOT, 'apps/server/dist/watchers.js'));
  const now = Date.now() + 1000;
  // the worker's robot failed the same step twice in a row: red on the worker, and on the website through the copy
  const robot = { at: now - MIN, shop: 'demo', steps: [{ name: 'orders.counts', ok: false, ms: 10, error: 'boom' }] };
  const copy = { robot, robotFailedBefore: ['orders.counts'], outside: null, data: null, runs: 4 };
  const worker = new doc.DoctorState('v1', { startedAt: now - 40 * MIN });
  const snap = { ...worker.snapshot(now), watch: copy };
  const web = new doc.DoctorState('v1');
  web.record('error', 'Navigateur (écran)', 'Boucle : the list asks again and again');
  const v = doc.combinedDoctor(web, JSON.parse(JSON.stringify(snap)), 'web', now);
  const w = watchers.newerWatch(watchers.watchState, watchers.watchFrom(v.peerWatch));
  const items = watchers.watchItems([], now, w, v);
  const rob = items.find((i) => i.id === 'robot');
  check(rob?.level === 'bad', 'website: the worker’s robot broken twice is red (not « waiting »)', items.map((i) => [i.id, i.level]));
  check(watchers.robotReport(w)?.shop === 'demo', 'website: the robot’s report is the worker’s');
  check(!items.some((i) => i.id === 'robotWaiting'), 'website: no « robot waiting » once the worker ran it');
  // the worker's own watch judges the website's screen errors: the loop is red there too (its alert e-mail)
  const wv = doc.combinedDoctor(worker, web.snapshot(now), 'worker', now);
  const br = watchers.watchItems([], now, watchers.watchFrom(copy), wv).find((i) => i.id === 'browser');
  check(br?.level === 'bad', 'worker: a loop on a screen of the website is red in its watch', br);
  // a website that ran « Lancer les tests » after the worker shows its own
  const own = watchers.watchFrom({ ...copy, robot: { ...robot, at: now, steps: [{ name: 'orders.counts', ok: true, ms: 5 }] } });
  check(watchers.newerWatch(own, watchers.watchFrom(copy)) === own, 'the watch that ran last is shown');
  check(watchers.watchFrom(null) === null && watchers.watchFrom({ robot: { at: 'x' } }).robot === null, 'a missing or malformed watch copy is left out');
}

step('the relay never holds the start (Redis away)');
{
  const stuck = { publish: async () => 1, subscribe: () => new Promise(() => {}), on() {} };
  const fake = { onLive: () => () => true, emitLive() {} };
  const started = await Promise.race([relay.wireRelay(fake, 'web', stuck, stuck).then(() => true), sleep(500).then(() => false)]);
  check(started, 'a subscription that never answers does not stop the website from starting');
}

// ---------------------------------------------------------------- 2. two processes
if (!process.env.REDIS_URL || !process.env.DATABASE_URL) {
  console.log('(no REDIS_URL / DATABASE_URL: the two-process part is skipped)');
} else {
  // a Redis database of its own: the server on port 3000 (PROCESS_ROLE unset) never takes these jobs
  const u = new URL(process.env.REDIS_URL);
  u.pathname = '/9';
  const REDIS = u.toString();
  const IORedis = require('ioredis');
  const r = new IORedis(REDIS, { maxRetriesPerRequest: 1 });
  await r.flushdb();
  const PORT = 3060;
  const API = `http://localhost:${PORT}/api`;
  const procs = [];
  let logs = '';
  const start = (role, env = {}) => {
    const p = spawn(process.execPath, [join(ROOT, 'apps/server/dist/main.js')], { env: { ...process.env, REDIS_URL: REDIS, PROCESS_ROLE: role, PORT: String(PORT), PUBLIC_URL: `http://localhost:${PORT}`, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
    p.stdout.on('data', (d) => (logs += `[${role}] ${d}`));
    p.stderr.on('data', (d) => (logs += `[${role}] ${d}`));
    procs.push(p);
    return p;
  };
  try {
    step('two processes: a worker and a website (port 3060)');
    start('worker');
    start('web');
    let up = false;
    for (let i = 0; i < 80 && !up; i++) {
      up = !!(await fetch(`${API}/health`).catch(() => null))?.ok;
      if (!up) await sleep(500);
    }
    check(up, 'the website answers');
    // the worker's Doctor copy (every 10 s) with its first runs
    let wk = null;
    for (let i = 0; i < 90; i++) {
      const raw = await r.get(doc.WORKER_DOCTOR_KEY);
      wk = raw ? JSON.parse(raw) : null;
      if (wk?.jobs?.some(([n, j]) => j.runs > 0 && doc.JOB_EVERY[n])) break;
      await sleep(1000);
    }
    // the Doctor watches the jobs of JOB_EVERY (the others run but are not listed there, as with one process)
    const ran = (wk?.jobs ?? []).filter(([n, j]) => j.runs > 0 && doc.JOB_EVERY[n]).map(([n]) => n);
    check(ran.length > 0, 'the worker ran jobs and wrote them in its own Doctor copy', ran);
    check(/PROCESS_ROLE=web: no job runs here/.test(logs) && /Worker ready/.test(logs), 'the website runs no job, the worker does', logs.slice(-600));

    // the control room's Doctor on the website: the worker's runs, none late
    const { Pool } = require('pg');
    const bcrypt = require(createRequire(join(ROOT, 'packages/core/package.json')).resolve('bcryptjs'));
    const pool = new Pool({ connectionString: process.env.DATABASE_URL });
    const run = Date.now().toString(36);
    const OWNER = { email: `split-${run}@pilotix.test`, password: 'Owner-Password-1' };
    await pool.query(`INSERT INTO platform.staff (name, email, password_hash, role) VALUES ('Split Test', $1, $2, 'owner')`, [OWNER.email, await bcrypt.hash(OWNER.password, 10)]);
    await pool.end();
    const staff = (await staffLogin(API, OWNER.email, OWNER.password)).data?.token;
    check(!!staff, 'control room login on the website');
    const post = async (path, body = {}, token = staff) => {
      const res = await fetch(API + path, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: JSON.stringify(body) });
      return { status: res.status, data: await res.json().catch(() => null) };
    };
    const rep = (await post('/platform/doctor')).data;
    const jobs = rep?.jobs ?? [];
    const seen = jobs.filter((j) => j.runs > 0).map((j) => j.name);
    check(ran.every((n) => seen.includes(n)), 'the website’s Doctor shows the worker’s job runs', { ran, seen });
    check(!jobs.some((j) => j.state === 'late'), 'no job « late » on the website (it runs none, the worker does)', jobs.filter((j) => j.state === 'late'));
    // « Résolu » on the jobs, pressed on the website: the worker counts again from now
    const t = Date.now();
    const d = await post('/platform/doctor/dismiss', { id: 'jobs', kind: 'solve' });
    check(d.status < 300, '« Résolu » on the jobs answered', d);
    const after = JSON.parse((await r.get(doc.WORKER_DOCTOR_KEY)) || '{}');
    check(after.jobsSince >= t && after.at >= t, 'the worker started its jobs again from the « Résolu » (its copy written at once)', { jobsSince: after.jobsSince, t });

    step('a worker’s live update reaches a screen of the website');
    const login = await fetch(`${API}/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: 'admin@demo.pilotix.dz', password: 'demo-pilotix' }) }).then((x) => x.json());
    check(!!login?.token, 'a shop admin logs in on the website');
    const shopId = JSON.parse(Buffer.from(String(login.token).split('.')[1], 'base64url').toString()).shop ?? 1;
    const { io } = require(createRequire(join(ROOT, 'apps/web/package.json')).resolve('socket.io-client'));
    const sock = io(`http://localhost:${PORT}`, { path: '/live', auth: { token: login.token }, transports: ['websocket'] });
    const events = [];
    sock.on('event', (e) => events.push(e));
    await new Promise((ok) => {
      sock.on('connect', ok);
      setTimeout(ok, 5000);
    });
    check(sock.connected, 'the screen is connected');
    await sleep(300);
    // what the worker's relay sends (liverelay.ts › encodeLive), on the same channel
    await r.publish(relay.LIVE_CHANNEL, relay.encodeLive(Number(shopId), { type: 'orders', id: 4242 }));
    for (let i = 0; i < 30 && !events.some((e) => e.id === 4242); i++) await sleep(100);
    const got = events.find((e) => e.id === 4242);
    check(got?.type === 'orders' && got?.shop === Number(shopId), 'the update reaches the shop’s screen, with its shop', events);
    await r.publish(relay.LIVE_CHANNEL, relay.encodeLive(Number(shopId) + 100000, { type: 'orders', id: 4343 }));
    await sleep(500);
    check(!events.some((e) => e.id === 4343), 'another shop’s update does not reach it');
    sock.close();
  } catch (e) {
    check(false, `two processes: ${e.message}`);
  } finally {
    for (const p of procs) p.kill();
    await r.flushdb().catch(() => null);
    r.disconnect();
    if (failed) console.log(logs.slice(-3000));
  }
}

// ---------------------------------------------------------------- 3. S-11e1
if (process.env.REDIS_URL) {
  const u = new URL(process.env.REDIS_URL);
  u.pathname = '/8';
  const REDIS = u.toString();
  const IORedis = require('ioredis');
  const r = new IORedis(REDIS, { maxRetriesPerRequest: 1 });
  await r.flushdb();
  try {
    step('ZR’s limits: one budget for the website and the worker');
    // each « process »: its own copy of the gate and of the server's module, its own Redis connection
    const GATE = require.resolve('@pilotix/core/dist/couriers/zrgate');
    const SHARE = join(ROOT, 'apps/server/dist/zrshare.js');
    const load = async (role, url = REDIS) => {
      delete require.cache[require.resolve(GATE)];
      delete require.cache[require.resolve(SHARE)];
      const gate = require(GATE);
      const share = require(SHARE);
      await share.keepZrShared(url, role);
      return { gate, share };
    };
    const URL_ZR = 'https://api.zrexpress.app/api/v1/parcels/x';
    const err = (m) => new Error(m);
    // as many calls as it can in `ms`, on 4 lanes
    const flood = async (p, token, ms, low = false) => {
      const end = Date.now() + ms;
      let n = 0;
      const lane = async () => {
        while (Date.now() < end) {
          await p.gate.zrTurn(URL_ZR, 'GET', token, low, 'ZR', err);
          if (Date.now() < end) n++;
        }
      };
      await Promise.all([lane(), lane(), lane(), lane()]);
      return n;
    };
    const small = { n: 100, ms: 5000, burst: 10 }; // 20 a second, 10 at once
    const clean = async () => {
      const k = await r.keys('pilotix:zr:*');
      if (k.length) await r.del(...k);
    };
    let a = await load('web');
    let b = await load('worker');
    for (const p of [a, b]) Object.assign(p.gate.ZR_LIMITS.ip, small);
    const [na, nb] = await Promise.all([flood(a, 'shop-a', 3000), flood(b, 'shop-b', 3000)]);
    // 10 at once + 20 a second for 3 s = 70 together (alone, each would make 70)
    check(na + nb <= 72 && na + nb >= 55, 'both together stay under the server’s one limit', { na, nb });
    check(na > 5 && nb > 5, 'each gets its share', { na, nb });
    const keys = await r.keys('pilotix:zr:*');
    check(keys.length > 0 && !keys.some((k) => /shop-/.test(k)), 'a shop’s key is never written in Redis', keys);
    // ZR refuses one process: the other waits too
    await clean();
    a.gate.zrHeard(429, new Headers({ 'retry-after': '1' }));
    await sleep(100);
    const t0 = Date.now();
    await b.gate.zrTurn(URL_ZR, 'GET', 'shop-b', false, 'ZR', err);
    check(Date.now() - t0 >= 800, 'a 429 heard by one makes the other wait', Date.now() - t0);
    // Redis just too slow for one: its pause still reaches the other
    await clean();
    const slow = new IORedis(REDIS, { maxRetriesPerRequest: 1, enableOfflineQueue: false, commandTimeout: 300 });
    await new Promise((ok) => slow.once('ready', ok));
    const real = slow.eval.bind(slow);
    let fail = 2;
    slow.eval = (...x) => (fail-- > 0 ? Promise.reject(new Error('Command timed out')) : real(...x));
    const one = a.share.redisZrShared(slow);
    check((await one.take([{ key: 'ip', rate: 1, burst: 1, need: 1 }], false)) === null, 'too slow: not reachable (counted alone)');
    one.pause('all', 60_000);
    await sleep(1500);
    check(Number(await r.pttl('pilotix:zr:pause:all')) > 50_000, 'a pause that did not go through is told again', await r.pttl('pilotix:zr:pause:all'));
    slow.disconnect();
    a.share.stopZrShared();
    b.share.stopZrShared();
    // one process: Redis is never asked
    await clean();
    a = await load('all');
    await a.gate.zrTurn(URL_ZR, 'GET', 'k', false, 'ZR', err);
    check((await r.keys('pilotix:zr:*')).length === 0, 'PROCESS_ROLE unset: in memory, as before');
    // Redis away (nothing on that port): the call goes at once
    b = await load('worker', 'redis://127.0.0.1:1');
    const t1 = Date.now();
    await b.gate.zrTurn(URL_ZR, 'GET', 'k', false, 'ZR', err);
    check(Date.now() - t1 < 500, 'Redis away: counted alone, the call is not held', Date.now() - t1);
    b.share.stopZrShared();

    step('the red alerts when the worker is silent');
    const watchers = require(join(ROOT, 'apps/server/dist/watchers.js'));
    const { config } = require(join(ROOT, 'apps/server/dist/config.js'));
    config.redisUrl = REDIS;
    let sent = 0;
    const alert = async () => void sent++;
    await doc.keepDoctor(REDIS, new doc.DoctorState('v1'), 'pilotix:doctor:test-web', 60_000);
    watchers.startWorkerWatch({}, 'all', 100, 700, alert);
    watchers.startWorkerWatch({}, 'worker', 100, 700, alert);
    await sleep(1000);
    check(sent === 0, 'one process, or the worker itself: no watch');
    const word = () => r.set(doc.WORKER_DOCTOR_KEY, JSON.stringify({ v: 1, at: Date.now() }));
    await word();
    const beat = setInterval(() => void word(), 100);
    watchers.startWorkerWatch({}, 'web', 100, 700, alert);
    await sleep(1500);
    check(sent === 0, 'the worker writes its copy: the website sends nothing', sent);
    clearInterval(beat);
    await sleep(400);
    check(sent === 0, '… nor right after its last word', sent);
    await sleep(900);
    check(sent > 0, 'the worker silent: the red alerts leave from the website', sent);
    watchers.stopWorkerWatch();
    // the real alert: the worker silent for 21 minutes (this clock moved forward), the real Doctor, the real e-mail
    if (process.env.DATABASE_URL && process.env.MAILS_DIR) {
      const { CoreService } = require(join(ROOT, 'apps/server/dist/core.service.js'));
      const c = new CoreService();
      const role = config.processRole;
      const clock = Date.now;
      const told = async () => (await c.t.platform.query("SELECT value FROM platform.settings WHERE key = 'doctor_alerted'"))[0]?.value ?? {};
      const before = await told();
      const mails = () => readdirSync(process.env.MAILS_DIR).filter((f) => f.endsWith('.json')).filter((f) => /T.che.*arr.t/i.test(JSON.stringify(readFileSync(join(process.env.MAILS_DIR, f), 'utf8')))).length;
      try {
        config.processRole = 'web';
        await r.set(doc.WORKER_DOCTOR_KEY, JSON.stringify({ v: 1, at: clock() }));
        const ids = async () => (await doc.serverDoctor(c)).items.filter((i) => i.level === 'bad').map((i) => i.id);
        check(!(await ids()).includes('workerDown'), 'the worker heard: no red alert about it');
        Date.now = () => clock() + 21 * MIN;
        check((await ids()).includes('workerDown'), 'silent for 21 minutes: red', await ids());
        await c.t.platform.query("INSERT INTO platform.settings (key, value, updated_at) VALUES ('doctor_alerted', $1, now()) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value", [JSON.stringify({ dataIssues: Date.now() })]);
        const n0 = mails();
        await watchers.alertStaff(c, true);
        await sleep(300);
        const n1 = mails();
        const t = await told();
        check(n1 > n0 && t.workerDown > 0, 'the e-mail left, with its name in French', { n0, n1, t });
        check(t.dataIssues > 0, 'what the worker had told stays told');
        await watchers.alertStaff(c, true);
        await sleep(300);
        check(mails() === n1, 'never twice in 6 hours', { n1, now: mails() });
        // Redis away, then back: the worker gets the time to write its copy again (no false alert)
        await doc.stopKeepingDoctor(new doc.DoctorState('v1'));
        check(!(await ids()).includes('workerDown'), 'Redis away: « Redis arrêté » says it, not the worker');
        await doc.keepDoctor(REDIS, new doc.DoctorState('v1'), 'pilotix:doctor:test-web', 60_000);
        check(!(await ids()).includes('workerDown'), 'Redis just back: no false « stopped »', await ids());
        config.processRole = 'worker';
        check(!(await ids()).includes('workerDown'), 'the worker never says it of itself');
      } finally {
        Date.now = clock;
        config.processRole = role;
        await c.t.platform.query("UPDATE platform.settings SET value = $1 WHERE key = 'doctor_alerted'", [JSON.stringify(before)]);
        await c.onModuleDestroy();
      }
    }
    await doc.stopKeepingDoctor(new doc.DoctorState('v1'));
  } catch (e) {
    check(false, `S-11e1: ${e.stack}`);
  } finally {
    await r.flushdb().catch(() => null);
    r.disconnect();
  }
}

console.log(failed ? `\n✗ ${failed} check(s) failed` : '\n✓ S-11b: the website and the worker as one');
process.exit(failed ? 1 : 0);
