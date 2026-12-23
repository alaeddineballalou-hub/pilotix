// S-11f: the small gaps between the website and the worker (PROCESS_ROLE=web / worker). Built server, a real Redis (its own
// database, 11), a made-up Cloudflare and a made-up platform database in this script. Each « process » is its own copy of the
// server's modules with its own Redis connection.
//   1. one lock for both (bothlock.ts): one runs, the other waits or is told; kept while the work lasts, ends by itself
//   2. Turnstile: two syncs at once make one widget; a new account saved during a sync waits for it
//   3. the buttons beside the timer's run: the Doctor's tests, the companies' look, the off-site copy
//   4. DATA_KEY being changed: what the website finds is what the worker (which sends the red alerts) says
//   REDIS_URL=… node scripts/bothlock-test.mjs
import { randomBytes } from 'node:crypto';
import { createRequire } from 'node:module';
import { dirname, join, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(join(ROOT, 'apps/server/package.json'));
if (!process.env.REDIS_URL) {
  console.error('REDIS_URL is needed');
  process.exit(1);
}
const at = new URL(process.env.REDIS_URL);
at.pathname = '/11';
const REDIS = at.toString();
Object.assign(process.env, { PUBLIC_URL: 'https://pilotix.test', SMTP_HOST: '', BACKUPS_DIR: join(ROOT, 'no-such-folder') });
let failed = 0;
function check(cond, label, extra) {
  console.log(`${cond ? '✓' : '✗'} ${label}${!cond && extra !== undefined ? ` — ${JSON.stringify(extra)?.slice(0, 500)}` : ''}`);
  if (!cond) failed++;
  if (!cond && process.env.GITHUB_ACTIONS) console.log(`::error title=bothlock-test::${label} — ${String(JSON.stringify(extra) ?? '').slice(0, 1500)}`);
}
const step = (s) => console.log(`→ ${s}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const DIST = join(ROOT, 'apps/server/dist') + sep;
async function load(role, url = REDIS) {
  for (const k of Object.keys(require.cache)) if (k.startsWith(DIST)) delete require.cache[k];
  const p = Object.fromEntries(['config', 'secretbox', 'bothlock', 'turnstile', 'offsite', 'watchers', 'courierWatch', 'keychange'].map((f) => [f, require(`${DIST}${f}.js`)]));
  p.config.config.processRole = role;
  await p.bothlock.keepBothLock(url, role);
  return p;
}
const IORedis = require('ioredis');
const r = new IORedis(REDIS, { maxRetriesPerRequest: 1 });
await r.flushdb();
const web = await load('web');
const worker = await load('worker');
const KEY = 'pilotix:one:';

step('one lock for both processes');
{
  const [a, b] = [web.bothlock, worker.bothlock];
  let runs = 0;
  const work = (ms) => async () => (runs++, await sleep(ms), 'done');
  const both = await Promise.all([a.oneForBoth('x', work(400)), b.oneForBoth('x', work(400))]);
  check(runs === 1 && both.filter((v) => v === 'done').length === 1 && (both[0] === a.BUSY || both[1] === b.BUSY), 'at the same instant: one runs, the other is told', { runs });
  check((await r.exists(`${KEY}x`)) === 0, 'given back after');
  let on = 0;
  let most = 0;
  const alone = async () => ((most = Math.max(most, ++on)), await sleep(300), on--, 'ok');
  const w = await Promise.all([a.oneForBoth('x', alone, 5000), b.oneForBoth('x', alone, 5000)]);
  check(w.join() === 'ok,ok' && most === 1, 'told to wait: both run, one after the other', { w: w.map(String), most });
  const t0 = Date.now();
  await Promise.all([a.oneForBoth('x', work(500)), b.oneForBoth('y', work(500))]);
  check(Date.now() - t0 < 900, 'another work is not held', Date.now() - t0);
  const long = a.oneForBoth('x', work(1500), 0, 400);
  await sleep(1200);
  check((await b.heldForBoth('x')) && (await b.oneForBoth('x', work(1))) === b.BUSY, 'a work longer than the lock keeps it');
  await long;
  check((await b.oneForBoth('x', async () => Promise.reject(new Error('boom'))).catch((e) => e.message)) === 'boom' && !(await a.heldForBoth('x')), 'a work that fails gives it back, its error is told');
  await r.set(`${KEY}x`, 'a process killed', 'PX', 700);
  check((await a.oneForBoth('x', async () => 'after', 3000)) === 'after', 'a process killed in the middle: its lock ends by itself');
  await a.oneForBoth('x', () => r.set(`${KEY}x`, 'another'));
  check((await r.get(`${KEY}x`)) === 'another', 'another process’s lock is never taken away');
  await r.flushdb();
  const one = await load('all');
  let seen = 1;
  await one.bothlock.oneForBoth('x', async () => (seen = await r.dbsize()));
  check(seen === 0, 'PROCESS_ROLE unset: Redis is not asked, as before', seen);
  const cut = await load('web', 'redis://127.0.0.1:1');
  const t1 = Date.now();
  check((await cut.bothlock.oneForBoth('x', async () => 'ran')) === 'ran' && Date.now() - t1 < 1500 && !(await cut.bothlock.heldForBoth('x')), 'Redis away: the work runs all the same', Date.now() - t1);
  cut.bothlock.stopBothLock();
}

// a made-up platform database: the settings, the widgets, the shops' domains
const db = { settings: new Map(), widgets: [], domains: [] };
let broken = false;
const query = async (sql, p = []) => {
  if (broken) throw new Error('database away');
  if (/^SELECT value FROM platform\.settings/.test(sql)) return db.settings.has(p[0]) ? [{ value: structuredClone(db.settings.get(p[0])) }] : [];
  if (/^SELECT key, value::text AS raw FROM platform\.settings/.test(sql)) return p[0].filter((k) => db.settings.has(k)).map((k) => ({ key: k, raw: JSON.stringify(db.settings.get(k)) }));
  if (/^INSERT INTO platform\.settings/.test(sql)) return db.settings.set(p[0], JSON.parse(p[1])), [];
  if (/^SELECT sitekey, secret, name, domains/.test(sql)) return structuredClone(db.widgets);
  if (/^INSERT INTO platform\.turnstile_widgets/.test(sql)) return db.widgets.push({ sitekey: p[0], secret: p[1], name: p[2], domains: p[3] }), [];
  if (/^UPDATE platform\.turnstile_widgets SET domains/.test(sql)) return (db.widgets.find((w) => w.sitekey === p[0]).domains = p[1]), [];
  if (/^DELETE FROM platform\.turnstile_widgets$/.test(sql)) return (db.widgets = []), [];
  if (/lower\(domain\) AS d/.test(sql)) return db.domains.map((d) => ({ d }));
  return [];
};
const core = { t: { platform: { query } }, jobShops: async () => [] };

step('Turnstile: one sync at a time');
{
  const A = 'a'.repeat(32);
  const B = 'b'.repeat(32);
  const calls = [];
  const real = globalThis.fetch;
  let n = 0;
  globalThis.fetch = async (url, o = {}) => {
    const account = String(url).match(/accounts\/(\w+)/)[1];
    const method = o.method ?? 'GET';
    if (method !== 'GET') calls.push(`${method} ${account[0]}`);
    await sleep(300);
    const result = method === 'POST' ? { sitekey: `k${++n}`, secret: `s${n}` } : method === 'GET' ? [] : {};
    return new Response(JSON.stringify({ success: true, result }), { status: 200 });
  };
  try {
    db.settings.set('cloudflare_turnstile', { accountId: A, token: 't'.repeat(30) });
    const [x, y] = await Promise.all([web.turnstile.syncTurnstile(core), worker.turnstile.syncTurnstile(core)]);
    check(calls.join() === 'POST a' && db.widgets.length === 1 && x.widgets.length === 1 && y.widgets.length === 1, 'the website’s and the worker’s at once: one widget made', { calls, w: db.widgets });
    // a domain ready while the worker's sync, already past its reading, is still running
    db.domains = ['one.test'];
    const first = worker.turnstile.syncTurnstile(core);
    await sleep(100);
    db.domains = ['one.test', 'two.test'];
    await web.turnstile.syncTurnstile(core);
    await first;
    check(db.widgets[0].domains.includes('two.test'), 'a domain changed during the other’s sync is not forgotten', db.widgets);
    calls.length = 0;
    db.domains.push('three.test');
    const old = worker.turnstile.syncTurnstile(core);
    await sleep(50);
    await web.turnstile.saveTurnstileConfig(core, { accountId: B, token: 'u'.repeat(30) });
    await old;
    check(calls[0] === 'PUT a' && calls[1] === 'POST b' && calls.filter((c) => c.endsWith('a')).length === 1 && db.settings.get('cloudflare_turnstile').accountId === B && db.widgets.length === 1, 'a new account saved during a sync: after it, and it stays', { calls, w: db.widgets });
  } finally {
    globalThis.fetch = real;
  }
}

step('the buttons beside the timer’s run');
{
  db.settings.set('backup_offsite', { bucket: 'made-up-bucket', keyId: 'k'.repeat(25), key: 'x'.repeat(31), passphrase: 'p'.repeat(20), lastError: 'an earlier try' });
  let end;
  const busy = new Promise((ok) => (end = ok));
  const held = ['doctor-watch', 'courier-watch', 'offsite'].map((n) => worker.bothlock.oneForBoth(n, () => busy));
  await sleep(100);
  check((await web.watchers.runWatch(core)) === false && web.watchers.watchState.runs === 0, 'the Doctor’s tests: told they already run');
  check((await web.courierWatch.watchRunning()) === true && (await web.courierWatch.watchNow(core, 'x')) === null, 'the companies’ look: the same');
  const e = await web.offsite.sendOffsite(core, true).catch((x) => x);
  check(e?.code === 'conflict' && /déjà en cours/.test(e.message), 'the off-site copy, by its button: said', e?.message);
  check((await web.offsite.sendOffsite(core)).lastError === null, '… by the timer: left to the other, no error');
  end();
  await Promise.all(held);
  check((await web.courierWatch.watchRunning()) === false && !(await r.keys(`${KEY}*`)).length, 'over: free again');
}

step('DATA_KEY being changed: the worker knows what the website found');
{
  const [k1, k2, k3] = [0, 0, 0].map(() => randomBytes(32));
  const sealed = web.secretbox.seal(k3, 'a token');
  db.settings.set('cloudflare_turnstile', { accountId: 'c', token: sealed });
  const line = async (p, role, now) => {
    const i = p.keychange.keyChangeItem(await p.keychange.keyChangeState(core.t, role, now));
    return i && `${i.id} ${i.level}`;
  };
  worker.secretbox.startSecretBox(k2.toString('base64'));
  check((await line(worker, 'worker')) === null, 'no change: no line');
  for (const p of [web, worker]) p.secretbox.startSecretBox(k2.toString('base64'), k1.toString('base64'));
  check((await line(worker, 'worker')) === 'dataKey warn', 'nothing found yet: under way, not red');
  web.keychange.keepSealed(core.t);
  for (let i = 0; i < 50 && !db.settings.get('doctor_keychange')?.last; i++) await sleep(50);
  await sleep(50);
  check((await line(web, 'web')) === 'dataKey bad' && (await line(worker, 'worker')) === 'dataKey bad', 'a key neither opens: red on the website and in the worker', db.settings.get('doctor_keychange'));
  check(!JSON.stringify(db.settings.get('doctor_keychange')).includes(sealed.slice(0, 20)), 'only names and numbers are saved');
  check((await line(worker, 'worker', Date.now() + 31 * 60_000)) === 'dataKey warn', 'a result too old is not believed');
  broken = true;
  check((await line(worker, 'worker')) === 'dataKey warn', 'the database away: the Doctor goes on');
  broken = false;
  // started again with the right old key: the red of before is gone at once, then all is sealed again
  const again = await load('web');
  again.secretbox.startSecretBox(k2.toString('base64'), k3.toString('base64'));
  let saves = [];
  const watched = { platform: { query: (s, p) => (p?.[0] === 'doctor_keychange' && saves.push(JSON.parse(p[1]).last), query(s, p)) } };
  again.keychange.keepSealed(watched);
  for (let i = 0; i < 50 && saves.length < 2; i++) await sleep(50);
  check(saves[0] === null && saves[1]?.lost === 0, 'a new start forgets the result of before, then tells its own', saves);
  again.bothlock.stopBothLock();
}

await r.flushdb();
r.disconnect();
web.bothlock.stopBothLock();
worker.bothlock.stopBothLock();
console.log(failed ? `\n✗ ${failed} check(s) failed` : '\n✓ S-11f: once at a time, for the website and the worker');
process.exit(failed ? 1 : 0);
