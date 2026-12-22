// S-11c: Meta's, TikTok's, the couriers' and the SMS gateway's webhooks saved in Redis first, answered 200, then worked with retries (hookqueue.ts).
//   1. in-process (built server, a real Redis, a made-up core): only what failed is tried again, a refusal is not, a
//      customer's messages keep their order, one answer for several messages, an answer cut in the middle is not run
//      twice, a website that only saves, Redis away; a courier that is away tried again, a slow one holding nobody else
//   2. real processes on the same database: a message taken with no worker running, the website killed, then worked once
//      by the worker; the worker killed in the middle of a message, then the message there once; the same call again: once;
//      a courier's call and an SMS report: a wrong key saves nothing, the right one is saved, then worked by the worker
//   Redis databases of its own (10 and 11): never the queue of the server on port 3000.
//   DATABASE_URL=… REDIS_URL=… JWT_SECRET=… node scripts/hookqueue-test.mjs [1|2]   (after npm run seed:demo; 1 or 2:
//   that part only, the two can run side by side)
import { spawn } from 'node:child_process';
import { createHmac } from 'node:crypto';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(join(ROOT, 'apps/server/package.json'));
let failed = 0;
function check(cond, label, extra) {
  console.log(`${cond ? '✓' : '✗'} ${label}${!cond && extra !== undefined ? ` — ${JSON.stringify(extra)?.slice(0, 500)}` : ''}`);
  if (!cond) failed++;
  // the failed check, on the run's page in GitHub
  if (!cond && process.env.GITHUB_ACTIONS) console.log(`::error title=hookqueue-test::${label} — ${String(JSON.stringify(extra) ?? '').slice(0, 1500)}`);
}
// a crash of this script, said there too
process.on('uncaughtExceptionMonitor', (e) => process.env.GITHUB_ACTIONS && console.log(`::error title=hookqueue-test crashed::${String(e?.stack ?? e).slice(0, 1500).replace(/\n/g, '%0A')}`));
const step = (s) => console.log(`→ ${s}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 15_000) => {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v || Date.now() > end) return v;
    await sleep(150);
  }
};
if (!process.env.REDIS_URL || !process.env.DATABASE_URL) {
  console.error('REDIS_URL and DATABASE_URL are needed');
  process.exit(1);
}
const redisDb = (n) => {
  const u = new URL(process.env.REDIS_URL);
  u.pathname = `/${n}`;
  return u.toString();
};
const IORedis = require('ioredis');
const { AppError } = require('@pilotix/core');
const { CourierError } = require('@pilotix/core/dist/couriers/util');
const { HookQueue, hookJobs, HOOK_QUEUE, COURIER_QUEUE, ANSWER_QUEUE } = require(join(ROOT, 'apps/server/dist/hookqueue.js'));
const { Queue } = require('bullmq');

// ---------------------------------------------------------------- 1. in-process
const PART = process.argv[2];
async function inProcess() {
const R1 = redisDb(10);
const r1 = new IORedis(R1, { maxRetriesPerRequest: 1 });
await r1.flushdb();
/** A made-up core: every call written down; `on` decides what an action does. */
const fakeCore = (on = {}, query = async () => []) => {
  const calls = [];
  const ref = { shop: { id: 7, slug: 'fake', status: 'active' }, db: { query }, rules: {}, status: {} };
  return {
    calls,
    ref,
    of: (name) => calls.filter((c) => c.name === name).map((c) => c.input),
    shop: async () => ref,
    forPublic: (r) => r,
    systemSession: async () => ({}),
    call: async (_ref, name, _s, input) => {
      calls.push({ name, input, at: Date.now() });
      return on[name] ? on[name](input) : {};
    },
  };
};
const desk = (c, works = true, url = R1) => {
  const d = new HookQueue(c);
  d.start(url, works);
  return d;
};

step('only what failed is tried again; a refusal is not');
{
  let away = 2;
  const c = fakeCore({
    'ads.issue': (x) => {
      if (x.objectId === 'b' && away-- > 0) throw new Error('database away');
      if (x.objectId === 'c') throw new AppError('bad_request', 'Champ invalide');
      return { ok: true };
    },
  });
  const d = desk(c);
  await d.take(hookJobs(c.ref, { adIssues: [{ objectId: 'a' }, { objectId: 'b' }, { objectId: 'c' }, { objectId: 'd' }], comments: [] }));
  await until(() => c.of('ads.issue').filter((x) => x.objectId === 'b').length === 3);
  await sleep(300);
  const n = (id) => c.of('ads.issue').filter((x) => x.objectId === id).length;
  check(n('b') === 3, 'an item that failed twice for a passing reason is done at the third try', c.of('ads.issue'));
  check(n('a') === 1 && n('d') === 1, 'the others are done once');
  check(n('c') === 1, 'a refused item is not tried again');
  await d.onModuleDestroy();
}

step('a message given up is kept in the Doctor: its shop, why, its tries (S-11d)');
{
  const doc = require(join(ROOT, 'apps/server/dist/doctor.js'));
  const c = fakeCore({ 'ads.issue': () => { throw new Error('database away for 0661234567'); } });
  const d = desk(c);
  const q = new Queue(HOOK_QUEUE, { connection: r1 });
  await q.add('adIssues', { shop: 7, kind: 'adIssues', list: [{ objectId: 'z' }] }, { attempts: 3, backoff: { type: 'exponential', delay: 100 }, removeOnFail: true });
  const mine = () => doc.doctorState.failedList().find((f) => f.name === 'hook-ad-issues');
  await until(mine);
  const f = mine();
  check(f?.shop === 'fake' && f.tries === 3 && f.count === 1 && f.why.includes('database away'), 'once, after its last try, with its shop, reason and tries', f);
  check(!JSON.stringify(f).includes('0661234567'), 'without the phone number', f);
  await d.onModuleDestroy();
  // a website that only saves reads the backlog too
  const w = desk(c, false);
  await w.take(hookJobs(c.ref, { statuses: [{ id: 'later' }] }));
  const { hooks } = await doc.readQueues();
  check(hooks.map((x) => x.name).join() === 'hooks,couriers,answers' && hooks[0].waiting === 1 && hooks[0].oldestWaitMs >= 0 && hooks[1].waiting === 0 && hooks[1].oldestWaitMs === null, 'each queue’s backlog, read by the website', hooks);
  await q.drain();
  await w.onModuleDestroy();
  check((await doc.readQueues()).hooks.length === 0, 'stopped: no queue read any more');
  await q.close();
  // no Redis at all: a message lost at its only try is kept too, even when its shop cannot be read
  const c3 = fakeCore({ 'leads.receive': () => { throw new Error('lead lost'); }, 'dellal.receive': () => ({ conversationId: 3, messageId: 30 }), 'dellal.answer': () => { throw new Error('answer lost'); } });
  const d3 = new HookQueue(c3);
  await d3.take(hookJobs(c3.ref, { leads: [{ id: 'l' }], incoming: [{ channel: 'tiktok', externalId: 'k', text: 'a', messageId: 'k9' }] }));
  const has = (name, why, shop) => doc.doctorState.failedList().some((f) => f.name === name && f.why === why && f.shop === shop && f.tries === 1);
  await until(() => has('hook-answer', 'answer lost', 'fake'), 5000);
  check(has('hook-leads', 'lead lost', 'fake') && has('hook-answer', 'answer lost', 'fake'), 'no Redis: a lost lead and a lost answer are kept', doc.doctorState.failedList());
  c3.shop = async () => { throw new Error('database gone'); };
  await d3.take(hookJobs(c3.ref, { statuses: [{ id: 's' }] }));
  await until(() => has('hook-statuses', 'database gone', 'shop-7'), 3000);
  check(has('hook-statuses', 'database gone', 'shop-7'), 'Redis and the database away: kept with the shop’s number', doc.doctorState.failedList());
}

step('a customer’s messages keep their order; one answer for the newest');
{
  let away = 1;
  let id = 0;
  const stored = [];
  const c = fakeCore({
    'dellal.receive': (m) => {
      if (m.text === '1' && away-- > 0) throw new Error('database away');
      stored.push(`${m.externalId}:${m.text}`);
      return { conversationId: m.externalId === 'x' ? 1 : 2, messageId: ++id };
    },
  });
  const d = desk(c);
  const m = (externalId, text) => ({ channel: 'tiktok', externalId, text, messageId: `${externalId}${text}` });
  await d.take(hookJobs(c.ref, { incoming: [m('x', '1'), m('x', '2'), m('y', '3')] }));
  await until(() => c.of('dellal.answer').length >= 2);
  await sleep(2500);
  check(stored.join() === 'y:3,x:1,x:2', 'the second message waits for the first; another customer’s does not', stored);
  check(c.of('dellal.answer').filter((x) => x.id === 1).length === 1 && c.of('dellal.answer').filter((x) => x.id === 2).length === 1, 'one answer per conversation, for its newest message', c.of('dellal.answer'));
  await d.onModuleDestroy();
}

step('an answer cut in the middle');
{
  let rows = [{ x: 1 }];
  const c = fakeCore({}, async () => rows);
  const d = desk(c, false);
  await d.answer({ shop: 7, conv: 5, msg: 50 }, true);
  check(c.of('dellal.answer').length === 0, 'it had already acted: not run again');
  rows = [];
  await d.answer({ shop: 7, conv: 5, msg: 50 }, true);
  check(c.of('dellal.answer').length === 1, 'it had done nothing: run again');
  await d.onModuleDestroy();
}

step('a second try knows it is one (a real queue)');
{
  // the message stored, the try cut before its answer was planned: found again and answered
  let n = 0;
  const c = fakeCore({ 'dellal.receive': () => { if (n++ === 0) throw new Error('cut after it was stored'); return null; } }, async () => [{ id: 70, conversation_id: 6 }]);
  const d = desk(c);
  await d.take(hookJobs(c.ref, { incoming: [{ channel: 'tiktok', externalId: 'k', text: 'a', messageId: 'k1' }] }));
  await until(() => c.of('dellal.answer').length);
  check(c.of('dellal.receive').length === 2 && c.of('dellal.answer').length === 1, 'stored by the cut try: answered by the next', c.calls);
  await d.onModuleDestroy();
  // the answer cut after it acted: its next try (15 s later) leaves it
  let tries = 0;
  const c2 = fakeCore({ 'dellal.receive': () => ({ conversationId: 8, messageId: 80 }), 'dellal.answer': () => { tries++; throw new Error('cut after it was sent'); } }, async () => [{ x: 1 }]);
  const d2 = desk(c2);
  await d2.take(hookJobs(c2.ref, { incoming: [{ channel: 'tiktok', externalId: 'l', text: 'a', messageId: 'l1' }] }));
  await until(() => tries);
  const aq = new Queue(ANSWER_QUEUE, { connection: r1 });
  const gone = await until(async () => Object.values(await aq.getJobCounts('waiting', 'delayed', 'active', 'failed')).every((x) => x === 0), 25_000);
  check(gone && tries === 1, 'an answer that acted before the cut is not run by the next try', tries);
  await aq.close();
  await d2.onModuleDestroy();
}

step('the last try leaves no message untried');
{
  const c = fakeCore({ 'dellal.receive': (m) => { if (m.text === '1') throw new Error('database away'); return null; } });
  const d = desk(c, false);
  const left = await d.work({ shop: 7, kind: 'incoming', list: ['1', '2', '3'].map((text) => ({ channel: 'tiktok', externalId: 'x', text, messageId: text })) }, { again: false, last: true });
  check(c.of('dellal.receive').length === 3 && left.length === 1, 'the two after a failed one are worked too', c.calls);
  await d.onModuleDestroy();
}

step('a website that only saves; the worker works it later');
{
  const web = fakeCore();
  const w = desk(web, false);
  await w.take(hookJobs(web.ref, { leads: [{ leadgenId: '1' }], echoes: [{ messageId: 'e' }] }));
  await sleep(500);
  const q = new Queue(HOOK_QUEUE, { connection: r1 });
  const n = await q.getJobCounts('waiting', 'delayed');
  check(web.calls.length === 0 && n.waiting === 1 && n.delayed === 1, 'saved, not worked there (a reply written outside waits its 4 s)', { calls: web.calls, n });
  await w.onModuleDestroy();
  const c = fakeCore();
  const d = desk(c);
  await until(() => c.of('leads.receive').length && c.of('dellal.outside').length);
  check(c.of('leads.receive').length === 1 && c.of('dellal.outside').length === 1, 'the worker does both, once', c.calls);
  await sleep(200);
  const left = await q.getJobCounts('waiting', 'delayed', 'active', 'completed', 'failed');
  check(Object.values(left).every((x) => x === 0), 'nothing of it stays in Redis once done', left);
  await q.close();
  await d.onModuleDestroy();
}

step('a courier’s call: tried again while the courier is away; a slow one holds no customer’s message');
{
  let away = 1;
  let free;
  const slow = new Promise((r) => (free = r));
  const locks = [];
  const c = fakeCore({
    'delivery.hookWork': async (x) => {
      if (x.companyId === 1 && away-- > 0) throw new CourierError('ZR ne répond pas', 502);
      if (x.companyId === 2) throw new CourierError('ZR refuse les clés API');
      if (x.companyId === 3) await slow;
    },
  });
  // an unpaid shop's parcels keep moving
  c.ref.status = { state: 'expired' };
  c.ref.rules = { locked: true };
  const real = c.call;
  c.call = (ref, name, s, x) => (name === 'delivery.hookWork' && locks.push(ref.rules.locked), real(ref, name, s, x));
  const d = desk(c);
  const courier = (companyId) => d.takeOrWork(hookJobs(c.ref, { courier: [{ companyId, trackings: ['T'], extIds: [] }] }));
  await courier(1);
  await courier(2);
  for (let i = 0; i < 25; i++) await courier(3);
  const n = (id) => c.of('delivery.hookWork').filter((x) => x.companyId === id).length;
  await until(() => n(3) >= 24);
  await d.takeOrWork(hookJobs(c.ref, { sms: [{ event: 'delivered', id: 's1' }] }));
  check(await until(() => c.of('notify.smsEvent').length === 1, 3000), 'an SMS report is worked while 25 courier calls wait on the courier', c.calls.length);
  free();
  await until(() => n(1) === 2 && n(3) === 25);
  await sleep(2500);
  check(n(1) === 2, 'the courier was away: done at the second try', n(1));
  check(n(2) === 1, 'the keys refused: not tried again', n(2));
  check(n(3) === 25, 'the slow ones once each', n(3));
  check(locks.length > 0 && locks.every((x) => x === false), 'worked for an unpaid shop too', locks);
  await d.onModuleDestroy();
}

step('Redis away: worked at once, as before');
{
  const c = fakeCore({ 'dellal.receive': () => ({ conversationId: 9, messageId: 90 }) });
  const d = desk(c, true, 'redis://127.0.0.1:1');
  const t = Date.now();
  await d.take(hookJobs(c.ref, { incoming: [{ channel: 'tiktok', externalId: 'z', text: 'a', messageId: 'z1' }] }));
  const took = Date.now() - t;
  await until(() => c.of('dellal.answer').length);
  check(took < 3000, 'the 200 waits 2 s at most', took);
  check(c.of('dellal.receive').length === 1 && c.of('dellal.answer').length === 1, 'the message stored and answered once', c.calls);
  await d.onModuleDestroy();
  const none = fakeCore();
  const d2 = desk(none, true, '');
  await d2.take(hookJobs(none.ref, { leads: [{ leadgenId: '2' }] }));
  await sleep(100);
  check(none.of('leads.receive').length === 1, 'no REDIS_URL: worked at once');
  await d2.onModuleDestroy();
  // a courier's call without Redis: worked before its answer, so a failure is said and the courier sends it again
  let down = true;
  const k = fakeCore({ 'delivery.hookWork': () => { if (down) throw new CourierError('ZR ne répond pas', 502); } });
  const d3 = desk(k, true, 'redis://127.0.0.1:1');
  const one = () => d3.takeOrWork(hookJobs(k.ref, { courier: [{ companyId: 1, trackings: ['T'], extIds: [] }] })).then(() => 'taken', () => 'error');
  const first = await one();
  down = false;
  const second = await one();
  check(first === 'error' && second === 'taken' && k.of('delivery.hookWork').length === 2, 'a courier’s call that failed is an error for the courier, taken when it sends again', { first, second });
  await sleep(1000); // (BullMQ's first refused connection said before the queues close)
  await d3.onModuleDestroy();
}
await r1.flushdb();
await r1.quit();
}
if (PART !== '2') await inProcess();

// ---------------------------------------------------------------- 2. real processes
async function realProcesses() {
const R2 = redisDb(11);
const r2 = new IORedis(R2, { maxRetriesPerRequest: 1 });
await r2.flushdb();
const { Pool } = require('pg');
const pool = new Pool({ connectionString: process.env.DATABASE_URL });
const PORT = 3070;
const API = `http://localhost:${PORT}/api`;
const procs = new Set();
let logs = '';
const start = (role) => {
  const p = spawn(process.execPath, [join(ROOT, 'apps/server/dist/main.js')], { env: { ...process.env, REDIS_URL: R2, PROCESS_ROLE: role, PORT: String(PORT), PUBLIC_URL: `http://localhost:${PORT}` }, stdio: ['ignore', 'pipe', 'pipe'] });
  for (const s of [p.stdout, p.stderr]) s.on('data', (d) => (logs += `[${role}] ${d}`));
  procs.add(p);
  p.done = new Promise((r) => p.on('exit', r));
  return p;
};
const kill = async (p) => {
  p.kill('SIGKILL');
  await p.done;
  procs.delete(p);
};
const SECRET = 'hookqueue-test-app-secret';
const KEY = 'secret_dellal_meta_app_secret';
let schema = '';
let before = null;
let company = null;
let smsRow = null;
try {
  schema = (await pool.query(`SELECT schema_name AS s FROM platform.shops ORDER BY id LIMIT 1`)).rows[0].s;
  const T = (t) => `"${schema}".${t}`;
  before = (await pool.query(`SELECT value FROM ${T('settings')} WHERE key = $1`, [KEY])).rows[0] ?? false;
  await pool.query(before ? `UPDATE ${T('settings')} SET value = to_jsonb($2::text) WHERE key = $1` : `INSERT INTO ${T('settings')} (key, value) VALUES ($1, to_jsonb($2::text))`, [KEY, SECRET]);
  const run = Date.now().toString(36);
  const send = async (user, mid, text) => {
    const body = JSON.stringify({ object: 'page', entry: [{ id: 'hq-page', time: Date.now(), messaging: [{ sender: { id: user }, recipient: { id: 'hq-page' }, timestamp: Date.now(), message: { mid, text } }] }] });
    const res = await fetch(`${API}/hooks/meta`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-hub-signature-256': `sha256=${createHmac('sha256', SECRET).update(body).digest('hex')}` }, body });
    return { status: res.status, data: await res.json().catch(() => null) };
  };
  const rows = async (mid) => Number((await pool.query(`SELECT count(*)::int AS n FROM ${T('conv_messages')} WHERE external_id = $1`, [mid])).rows[0].n);
  const answers = async (user) =>
    Number((await pool.query(`SELECT count(*)::int AS n FROM ${T('conv_messages')} m JOIN ${T('conversations')} c ON c.id = m.conversation_id WHERE c.external_id = $1 AND m.role = 'agent'`, [user])).rows[0].n);
  const health = () => until(async () => (await fetch(`${API}/health`).catch(() => null))?.ok, 40_000);

  step('taken with no worker, the website killed, then worked by the worker');
  let web = start('web');
  check(await health(), 'the website answers', logs.slice(-800));
  const u1 = `hq-u1-${run}`;
  const a = await send(u1, `hq-m1-${run}`, 'Salam');
  check(a.status < 300 && a.data?.received === 1, 'Meta gets its 200', a);
  await sleep(700);
  check((await rows(`hq-m1-${run}`)) === 0, 'not worked yet: it waits in Redis');
  // a courier's call and an SMS report, in the same moment without a worker
  const post = async (path, body) => {
    const res = await fetch(`${API}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    return { status: res.status, data: await res.json().catch(() => null) };
  };
  const c0 = (await pool.query(`SELECT id, credentials FROM ${T('delivery_companies')} WHERE kind = 'zr' ORDER BY id LIMIT 1`)).rows[0];
  company = c0;
  await pool.query(`UPDATE ${T('delivery_companies')} SET credentials = COALESCE(credentials, '{}'::jsonb) || '{"webhook_key":"hq-courier-key"}'::jsonb WHERE id = $1`, [c0.id]);
  const smsKey = (await pool.query(`SELECT value->>'hookKey' AS k FROM ${T('settings')} WHERE key = 'notify'`)).rows[0].k;
  smsRow = (await pool.query(`INSERT INTO ${T('notifications')} (shop_id, order_id, kind, status, channel, phone, body, sms_id, sent_at) SELECT shop_id, id, 'confirmed', 'sms', 'sms', '0555997799', 'Salam', $1, now() FROM ${T('orders')} ORDER BY id LIMIT 1 RETURNING id`, [`hq-sms-${run}`])).rows[0].id;
  const smsStatus = async () => (await pool.query(`SELECT sms_status AS s FROM ${T('notifications')} WHERE id = $1`, [smsRow])).rows[0].s;
  const report = { event: 'sms:delivered', payload: { messageId: `hq-sms-${run}` } };
  const parcel = { data: { trackingNumber: `NOPE-${run}` } };
  const cq = new Queue(COURIER_QUEUE, { connection: r2 });
  const hq = new Queue(HOOK_QUEUE, { connection: r2 });
  const had = await hq.getWaitingCount();
  const bad = [await post(`/hooks/courier/${c0.id}?key=wrong`, parcel), await post('/hooks/sms?key=wrong', report)];
  check(bad[0].status === 400 && bad[1].status === 401 && (await cq.getWaitingCount()) === 0 && (await hq.getWaitingCount()) === had, 'a wrong key: refused, nothing saved', bad);
  const good = [await post(`/hooks/courier/${c0.id}?key=hq-courier-key`, parcel), await post(`/hooks/sms?key=${smsKey}`, report)];
  check(good.every((x) => x.status < 300 && x.data?.ok === true), 'the right key: the courier and the SMS gateway get their 200', good);
  check((await cq.getWaitingCount()) === 1 && (await hq.getWaitingCount()) === had + 1 && (await smsStatus()) !== 'delivered', 'both saved, not worked yet');
  await kill(web);
  web = start('web');
  let worker = start('worker');
  check(await until(async () => (await smsStatus()) === 'delivered', 40_000), 'the worker writes the SMS report', logs.slice(-800));
  check(await until(async () => Object.values(await cq.getJobCounts('waiting', 'active', 'delayed', 'failed')).every((x) => x === 0)), 'and works the courier’s call', await cq.getJobCounts());
  await cq.close();
  await hq.close();
  check(await until(async () => (await rows(`hq-m1-${run}`)) === 1, 40_000), 'the worker stores it', logs.slice(-800));
  check(await until(async () => (await answers(u1)) === 1), 'and Dellal answers', { answers: await answers(u1), logs: logs.slice(-600) });
  await health();
  await send(u1, `hq-m1-${run}`, 'Salam');
  await sleep(3000);
  check((await rows(`hq-m1-${run}`)) === 1 && (await answers(u1)) === 1, 'Meta sends it again: still one message, one answer', [await rows(`hq-m1-${run}`), await answers(u1)]);

  step('the worker killed in the middle of a message');
  const u2 = `hq-u2-${run}`;
  // the chats' table held: the worker takes the message and cannot finish it
  const hold = await pool.connect();
  await hold.query('BEGIN');
  await hold.query(`LOCK TABLE ${T('conversations')} IN ACCESS EXCLUSIVE MODE`);
  const b = await send(u2, `hq-m2-${run}`, 'Le prix ?');
  check(b.status < 300, 'Meta gets its 200', b);
  const q = new Queue(HOOK_QUEUE, { connection: r2 });
  check(await until(async () => (await q.getActiveCount()) === 1), 'the worker is on it');
  await kill(worker);
  await hold.query('ROLLBACK');
  hold.release();
  await sleep(500);
  check((await rows(`hq-m2-${run}`)) === 0, 'killed before it was stored');
  worker = start('worker');
  check(await until(async () => (await rows(`hq-m2-${run}`)) === 1, 100_000), 'the next worker takes it up again: stored', logs.slice(-800));
  check(await until(async () => (await answers(u2)) === 1), 'and answered', { answers: await answers(u2), logs: logs.slice(-600) });
  await sleep(2500);
  check((await rows(`hq-m2-${run}`)) === 1 && (await answers(u2)) === 1, 'once', [await rows(`hq-m2-${run}`), await answers(u2)]);
  const aq = new Queue(ANSWER_QUEUE, { connection: r2 });
  check((await q.getFailedCount()) === 0 && (await aq.getFailedCount()) === 0, 'nothing given up');
  await q.close();
  await aq.close();
} finally {
  for (const p of [...procs]) await kill(p);
  if (company) await pool.query(`UPDATE "${schema}".delivery_companies SET credentials = $2::jsonb WHERE id = $1`, [company.id, company.credentials === null ? null : JSON.stringify(company.credentials)]);
  if (smsRow) await pool.query(`DELETE FROM "${schema}".notifications WHERE id = $1`, [smsRow]);
  if (before === false) await pool.query(`DELETE FROM "${schema}".settings WHERE key = $1`, [KEY]);
  else if (before) await pool.query(`UPDATE "${schema}".settings SET value = $2::jsonb WHERE key = $1`, [KEY, JSON.stringify(before.value)]);
  await pool.end();
  await r2.flushdb();
  await r2.quit();
}
}
if (PART !== '1') await realProcesses();
console.log(failed ? `\n${failed} check(s) failed` : '\nAll webhook queue checks passed');
process.exit(failed ? 1 : 0);
