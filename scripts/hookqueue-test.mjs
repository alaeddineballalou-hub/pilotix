// S-11c: Meta's and TikTok's webhooks saved in Redis first, answered 200, then worked with retries (hookqueue.ts).
//   1. in-process (built server, a real Redis, a made-up core): only what failed is tried again, a refusal is not, a
//      customer's messages keep their order, one answer for several messages, an answer cut in the middle is not run
//      twice, a website that only saves, Redis away
//   2. real processes on the same database: a message taken with no worker running, the website killed, then worked once
//      by the worker; the worker killed in the middle of a message, then the message there once; the same call again: once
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
const { HookQueue, hookJobs, HOOK_QUEUE, ANSWER_QUEUE } = require(join(ROOT, 'apps/server/dist/hookqueue.js'));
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
  await kill(web);
  web = start('web');
  let worker = start('worker');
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
