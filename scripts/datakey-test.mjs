// End-to-end check of a change of DATA_KEY (ledger R-11b, docs/secrets.md §1.5): the real server, real keys, PostgreSQL.
// Its own database (made here, removed at the end) on the server of DATABASE_URL, port 3080, no Redis (no job runs).
//   1. one key: secrets saved readable are sealed with it
//   2. DATA_KEY new + DATA_KEY_OLD: everything still opens, everything is sealed again with the new key, the Doctor's line
//      says « may go »; the backup's key file holds both lines
//   3. DATA_KEY_OLD taken away: everything still opens
//   4. going back: the two keys the other way round, never the old file alone
//   5. a wrong old key, or the same one: the server starts, says so, breaks nothing; the right one put back repairs
//   DATABASE_URL=… node scripts/datakey-test.mjs        (after npm run build; the database user may create databases)
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { createDecipheriv, randomBytes } from 'node:crypto';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const serverRequire = createRequire(join(ROOT, 'apps/server/package.json'));
const { Client } = serverRequire('pg');
const webpush = serverRequire('web-push');
const PORT = Number(process.env.DATAKEY_PORT || 3080);
const API = `http://127.0.0.1:${PORT}/api`;
const DB = `pilotix_datakey_${randomBytes(4).toString('hex')}`;
const url = new URL(process.env.DATABASE_URL || 'postgres://pilotix:pilotix_dev_only@localhost:5432/pilotix');
const admin = new Client({ connectionString: url.href });
url.pathname = `/${DB}`;
const MARK = 'enc:v1:';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ok = (m) => console.log(`   ✓ ${m}`);
const newKey = () => randomBytes(32).toString('base64');
const envOf = (keys) => {
  const env = { ...process.env, DATABASE_URL: url.href, REDIS_URL: '', PORT: String(PORT), JWT_SECRET: 'datakey-test-0123456789abcdefghijklmnop', SMTP_HOST: '', DATA_KEY: '', DATA_KEY_OLD: '', ...keys };
  delete env.NODE_ENV;
  return env;
};

/** Which key sealed a value: tried by hand here, not with the server's own code. */
const opens = (key, v) => {
  try {
    const b = Buffer.from(v.slice(MARK.length), 'base64url');
    const d = createDecipheriv('aes-256-gcm', Buffer.from(key, 'base64'), b.subarray(0, 12));
    d.setAuthTag(b.subarray(b.length - 16));
    return Buffer.concat([d.update(b.subarray(12, b.length - 16)), d.final()]).toString('utf8');
  } catch {
    return null;
  }
};

let pg = null;
/** Every sealed value of the whole database, whatever its table (a place the pass forgets shows here). */
async function sealed() {
  const cols = (
    await pg.query(`SELECT c.table_schema AS s, c.table_name AS t, c.column_name AS c FROM information_schema.columns c JOIN information_schema.tables x USING (table_schema, table_name)
      WHERE x.table_type = 'BASE TABLE' AND c.table_schema NOT IN ('pg_catalog', 'information_schema') AND c.data_type IN ('text', 'character varying', 'jsonb', 'json')`)
  ).rows;
  const id = (x) => `"${x.replace(/"/g, '""')}"`;
  const parts = cols.map((c) => `SELECT '${c.s}.${c.t}.${c.c}' AS place, '=' || ${id(c.c)}::text AS v FROM ${id(c.s)}.${id(c.t)} WHERE strpos(${id(c.c)}::text, '${MARK}') > 0`);
  const out = [];
  for (let i = 0; i < parts.length; i += 200)
    for (const r of (await pg.query(parts.slice(i, i + 200).join(' UNION ALL '))).rows) for (const m of r.v.matchAll(/enc:v1:[A-Za-z0-9_-]+/g)) out.push({ place: r.place, v: m[0] });
  return out;
}

let server = null;
let log = '';
async function stop() {
  if (!server || server.exitCode !== null || server.signalCode !== null) return;
  const gone = new Promise((r) => server.once('exit', r));
  server.kill('SIGTERM');
  await gone;
}
/** Restarts the server with these keys, and waits for its first look at the saved secrets to end (`until`). */
async function start(keys, until) {
  await stop();
  log = '';
  server = spawn(process.execPath, [join(ROOT, 'apps/server/dist/main.js')], { env: envOf(keys), stdio: ['ignore', 'pipe', 'pipe'] });
  server.stdout.on('data', (d) => (log += d));
  server.stderr.on('data', (d) => (log += d));
  for (const from = Date.now(); !((await fetch(`${API}/health`).catch(() => null))?.ok && until.test(log)); await sleep(100)) {
    assert.ok(server.exitCode === null, 'the server stopped');
    assert.ok(Date.now() - from < 60_000, `not seen in 60 s: ${until}`);
  }
}
const HOOK = `hook-${randomBytes(8).toString('hex')}`;
let company = 0;
/** The courier's webhook is let in with its saved key only: the server really opens it. */
const hook = async (key = HOOK) => (await fetch(`${API}/hooks/courier/${company}?key=${key}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"tracking":"NOPE"}' })).status;
const run = promisify(execFile);
/** One look with the server's own files, in a process of its own (the Doctor's line, the backup's key file). */
const inServer = async (keys, code) => JSON.parse((await run(process.execPath, ['-e', code], { cwd: join(ROOT, 'apps/server'), env: envOf(keys) })).stdout.trim().split('\n').pop());

/** The saved pair as the server reads it, and a push service's header signed with it. */
const SIGN = `const { startSecretBox } = require('./dist/secretbox.js'); const { Client } = require('pg'); const w = require('web-push');
  (async () => { startSecretBox(process.env.DATA_KEY, process.env.DATA_KEY_OLD); const c = new Client({ connectionString: process.env.DATABASE_URL }); await c.connect();
    const k = (await c.query('SELECT public_key, private_key FROM public.push_keys')).rows[0]; await c.end();
    const h = w.getVapidHeaders('https://fcm.googleapis.com', 'mailto:test@pilotix.test', k.public_key, k.private_key, 'aes128gcm');
    console.log(JSON.stringify({ publicKey: k.public_key, privateKey: k.private_key, signed: /^vapid t=/.test(h.Authorization) })); })()`;

const [A, B, WRONG] = [newKey(), newKey(), newKey()];
const DONE = /still with the old one: 0, opened by neither: 0, shops to look at again: 0/;
try {
  console.log('\n■ Changing DATA_KEY (R-11b)');
  await admin.connect();
  await admin.query(`CREATE DATABASE ${DB}`);
  await run(process.execPath, [join(ROOT, 'apps/server/dist/migrate.js')], { env: envOf({ DATA_KEY: A }), maxBuffer: 1 << 26 });
  await run(process.execPath, [join(ROOT, 'apps/server/dist/migrate.js'), 'seed'], { env: envOf({ DATA_KEY: A, SEED_ADMIN_EMAIL: 'datakey@pilotix.test', SEED_ADMIN_PASSWORD: 'Datakey-Password-1' }) });
  pg = new Client({ connectionString: url.href });
  await pg.connect();
  // saved readable, one in each kind of place: a shop's setting, a courier, a control-room setting, a text column
  const shop = Number((await pg.query('SELECT id FROM platform.shops WHERE primary_shop')).rows[0].id);
  await pg.query(`INSERT INTO public.settings (shop_id, key, value) VALUES ($1, 'secret_meta_token', '"meta-token"')`, [shop]);
  company = Number((await pg.query(`INSERT INTO public.delivery_companies (shop_id, name, kind, credentials) VALUES ($1, 'Test', 'yalidine', jsonb_build_object('webhook_key', $2::text, 'api_token', 'tok')) RETURNING id`, [shop, HOOK])).rows[0].id);
  await pg.query(`INSERT INTO platform.settings (key, value) VALUES ('whatsapp_otp', '{"on":false,"token":"wa-token"}') ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`);
  await pg.query(`UPDATE platform.staff SET totp_secret = 'TOTPSECRET'`);
  const pair = webpush.generateVAPIDKeys(); // the shop's notifications key pair, as an older version saved it (R-11d)
  await pg.query(`INSERT INTO public.push_keys (shop_id, id, public_key, private_key) VALUES ($1, 1, $2, $3)`, [shop, pair.publicKey, pair.privateKey]);

  await start({ DATA_KEY: A }, /saved secrets sealed \(/);
  const first = await sealed();
  const plain = first.map((x) => opens(A, x.v)).sort();
  assert.ok(first.length >= 5 && !plain.includes(null), `sealed with the first key: ${first.map((x) => x.place)}`);
  for (const v of ['meta-token', HOOK, 'tok', 'wa-token', 'TOTPSECRET', pair.privateKey]) assert.ok(plain.includes(v), v);
  assert.ok((await hook()) < 300 && (await hook('wrong')) === 400);
  assert.ok(!/DATA_KEY/.test(log), 'one key: nothing said about a change');
  ok(`one key: ${first.length} saved secrets sealed with it, the courier's webhook let in`);

  // the notifications: the server reads the same pair, and the push library signs with it (nothing is sent)
  const signs = async (keys) =>
    assert.deepEqual(await inServer(keys, SIGN), { ...pair, signed: true }, 'the notifications key pair changed, or does not sign');
  assert.equal((await pg.query('SELECT public_key AS k FROM public.push_keys')).rows[0].k, pair.publicKey, 'the public half stays readable');
  await signs({ DATA_KEY: A });
  ok('the notifications key: its private half sealed, the same pair still signs');

  const isAll = async (key) => {
    const now = await sealed();
    assert.deepEqual(now.filter((x) => opens(key, x.v) === null).map((x) => x.place), [], 'not sealed with this key');
    assert.deepEqual(now.map((x) => opens(key, x.v)).sort(), plain, 'the secrets themselves changed');
  };
  await start({ DATA_KEY: B, DATA_KEY_OLD: A }, DONE);
  await isAll(B);
  assert.ok((await hook()) < 300 && (await hook('wrong')) === 400);
  assert.ok(log.includes(`${first.length} saved secrets sealed again with the new key`), log.split('\n').filter((l) => /Secrets/.test(l)).join('\n'));
  ok('the new key with the old one beside: every sealed value of the whole database moved to the new key, unchanged inside, the webhook let in');
  assert.deepEqual(await inServer({ DATA_KEY: B, DATA_KEY_OLD: A }, `console.log(JSON.stringify(require('./dist/secretbox.js').dataKeyLines()))`), `DATA_KEY=${B}\nDATA_KEY_OLD=${A}\n`);
  assert.deepEqual(await inServer({ DATA_KEY: B }, `console.log(JSON.stringify(require('./dist/secretbox.js').dataKeyLines()))`), `DATA_KEY=${B}\n`);
  ok("the backup's key file: both keys during the change, one otherwise");

  await start({ DATA_KEY: B }, /Server ready/);
  assert.ok((await hook()) < 300);
  await signs({ DATA_KEY: B });
  ok('the old key taken away: the webhook still let in, the notifications still signed');

  await start({ DATA_KEY: A, DATA_KEY_OLD: B }, DONE);
  await isAll(A);
  assert.ok((await hook()) < 300);
  ok('going back (the two keys the other way round): everything on the first key again');

  await start({ DATA_KEY: B, DATA_KEY_OLD: WRONG }, new RegExp(`opened by neither: ${first.length}`));
  assert.equal(await hook(), 400);
  await isAll(A);
  await start({ DATA_KEY: A, DATA_KEY_OLD: A }, /DATA_KEY_OLD is not used: DATA_KEY_OLD is the same/);
  assert.ok((await hook()) < 300);
  await start({ DATA_KEY: B, DATA_KEY_OLD: 'short' }, /DATA_KEY_OLD is not used: DATA_KEY_OLD is not 32 bytes/);
  await isAll(A);
  await start({ DATA_KEY: B, DATA_KEY_OLD: A }, DONE);
  await isAll(B);
  assert.ok((await hook()) < 300);
  ok('a wrong, short or same old key: the server starts and says so, nothing is overwritten; the right one put back repairs it');

  const lines = await inServer({}, `const { keyChangeItem: k } = require('./dist/keychange.js'); const p = { sealed: 0, shops: 3, renewed: 5, left: 0, lost: 0, failed: 0, lostAt: [], failedAt: [] };
    const s = (o) => { const i = k({ on: true, why: '', last: p, error: '', ...o }); return i && [i.id, i.level, (i.list || []).map((l) => l.n)]; };
    console.log(JSON.stringify([s({ on: false }), s({}), s({ last: null }), s({ last: { ...p, left: 2 } }), s({ last: { ...p, failed: 1 } }), s({ last: { ...p, lost: 4 } }), s({ on: false, why: 'x' }), s({ error: 'x' })]))`);
  assert.deepEqual(lines, [null, ['dataKeyDone', 'info', []], ['dataKey', 'warn', [0]], ['dataKey', 'warn', [2]], ['dataKey', 'warn', [1]], ['dataKey', 'bad', [4]], ['dataKey', 'bad', [0]], ['dataKey', 'warn', [0]]]);
  ok("the Doctor's line: none without a change, « may go » only when nothing is left, no shop was skipped and the look ended");
  console.log('\nAll DATA_KEY change checks passed.');
} catch (e) {
  console.log(`   ✗ FAILED: ${e.message}`);
  console.log(log.split('\n').filter((l) => !/RouterExplorer|RoutesResolver|InstanceLoader/.test(l)).slice(-25).join('\n'));
  process.exitCode = 1;
} finally {
  await stop();
  await pg?.end();
  await admin.query(`DROP DATABASE IF EXISTS ${DB} WITH (FORCE)`).catch(() => null);
  await admin.end();
}
