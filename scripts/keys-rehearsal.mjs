// Changing the keys, rehearsed (ledger R-11, docs/secrets.md). Local staging only: made-up keys, the demo shop.
//
//   bash scripts/staging-local.sh          once (its PostgreSQL and Redis stay up, its server stops)
//   node scripts/keys-rehearsal.mjs        about a minute; report in .staging/keys-report.md
//
// Its own server (port 3040), restarted with each new key like « docker compose up -d server » does on the real one:
//   1. JWT_SECRET: every login ends, the passwords and the saved secrets still work; the old key back = the old logins back
//      and the planned change (R-11a): JWT_SECRET_OLD reads the old logins until its date, nobody logs in again
//   2. an outside key (the e-mail account's SMTP key): two keys valid at the provider during the change, so no e-mail is lost
//   3. the database password: changed in PostgreSQL first, then for the server
//   4. DATA_KEY: never alone (a saved courier key can no longer be read); with DATA_KEY_OLD beside it (R-11b) everything is
//      sealed again with the new key, then the old one goes; and back, so that staging keeps its own key
// It refuses any database but local staging's, and never reads deploy/.env.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createServer } from 'node:net';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const { Client } = createRequire(join(ROOT, 'apps/server/package.json'))('pg');
const STAGING = join(ROOT, '.staging');
const PORT = 3040;
const SMTP_PORT = 2640;
const API = `http://127.0.0.1:${PORT}/api`;
const DB_PASSWORD = 'pilotix_staging'; // scripts/staging-local.sh
const dbUrl = (password) => `postgres://pilotix:${password}@127.0.0.1:55432/pilotix`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const hex = () => randomBytes(32).toString('hex');
const lines = [];
const ok = (m) => (lines.push(`- ✓ ${m}`), console.log(`   ✓ ${m}`));
const step = (m) => (lines.push('', `## ${m}`, ''), console.log(`\n■ ${m}`));

if (!existsSync(join(STAGING, 'secrets'))) throw new Error('No local staging yet: bash scripts/staging-local.sh');
const DATA_KEY = /^DATA_KEY=(.+)$/m.exec(readFileSync(join(STAGING, 'secrets'), 'utf8'))?.[1].trim();
assert.ok(DATA_KEY, '.staging/secrets has no DATA_KEY');

// ---------------------------------------------------------------- the e-mail provider: it lets in the keys of `valid` only
const smtp = { valid: new Set(), mails: 0 };
const provider = createServer((sock) => {
  sock.setEncoding('utf8');
  let buf = '';
  let data = false;
  let inside = false;
  sock.write('220 made-up provider\r\n');
  sock.on('error', () => {});
  sock.on('data', (d) => {
    buf += d;
    for (;;) {
      const end = buf.indexOf(data ? '\r\n.\r\n' : '\r\n');
      if (end < 0) return;
      const line = buf.slice(0, end);
      buf = buf.slice(end + (data ? 5 : 2));
      if (data) {
        data = false;
        smtp.mails++;
        sock.write('250 queued\r\n');
        continue;
      }
      const c = line.slice(0, 4).toUpperCase();
      if (c === 'EHLO') sock.write('250-provider\r\n250 AUTH PLAIN\r\n');
      else if (c === 'AUTH') {
        const key = Buffer.from(line.split(' ')[2] || '', 'base64').toString('utf8').split('\0')[2];
        inside = smtp.valid.has(key);
        sock.write(inside ? '235 ok\r\n' : '535 wrong key\r\n');
      } else if (c === 'QUIT') sock.end('221 bye\r\n');
      else if (!inside) sock.write('530 log in first\r\n');
      else if (c === 'DATA') ((data = true), sock.write('354 go\r\n'));
      else sock.write('250 ok\r\n');
    }
  });
});

// ---------------------------------------------------------------- the server, with the keys of `keys`
const keys = { JWT_SECRET: hex(), DATA_KEY, SMTP_PASS: `old-${hex()}`, DATABASE_URL: dbUrl(DB_PASSWORD) };
const envOf = (k) => {
  const env = {
    ...process.env,
    ...k,
    PORT: String(PORT),
    REDIS_URL: 'redis://127.0.0.1:56379',
    PUBLIC_URL: `http://localhost:${PORT}`,
    SMTP_HOST: '127.0.0.1',
    SMTP_PORT: String(SMTP_PORT),
    SMTP_USER: 'rehearsal',
    MAIL_FROM: 'Pilotix rehearsal <noreply@pilotix.test>',
  };
  delete env.NODE_ENV;
  return env;
};
let server = null;
let done = null; // set once staging is being put back
let log = '';
const alive = async () => (await fetch(`${API}/health`).catch(() => null))?.ok === true;
async function stop() {
  if (!server || server.exitCode !== null || server.signalCode !== null) return;
  const gone = new Promise((r) => server.once('exit', r));
  server.kill('SIGTERM');
  await gone;
}
/** Restarts the server with these keys; the seconds it did not answer. */
async function restart() {
  const from = Date.now();
  await stop();
  if (done) throw new Error('interrupted'); // Ctrl+C meanwhile: no new server
  log = '';
  server = spawn(process.execPath, [join(ROOT, 'apps/server/dist/main.js')], { env: envOf(keys), stdio: ['ignore', 'pipe', 'pipe'] });
  server.stdout.on('data', (d) => (log += d));
  server.stderr.on('data', (d) => (log += d));
  while (!(await alive())) {
    if (server.exitCode !== null || Date.now() - from > 60_000) throw new Error('the server did not start');
    await sleep(200);
  }
  return ((Date.now() - from) / 1000).toFixed(1);
}
const post = (path, body, headers = {}) => fetch(`${API}/${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });
async function login(ua) {
  const r = await post('auth/login', { email: 'admin@demo.pilotix.dz', password: 'demo-pilotix' }, ua ? { 'User-Agent': ua } : {});
  assert.ok(r.ok, `login → ${r.status}`);
  const { token } = await r.json();
  assert.ok(token, 'login: no token');
  return token;
}
const read = async (token) => (await post('rpc/dellal.settings.get', {}, { Authorization: `Bearer ${token}` })).status;
const opens = async (token) => (await read(token)) < 300;
/** deploy/install.sh's own check of the e-mail account (mailcheck.js: it logs in, sends nothing). */
async function mailcheck(pass) {
  // never spawnSync: the made-up provider answers from this same process
  const p = spawn(process.execPath, [join(ROOT, 'apps/server/dist/mailcheck.js')], { env: envOf({ ...keys, SMTP_PASS: pass }), stdio: ['ignore', 'pipe', 'pipe'], timeout: 20_000 });
  let out = '';
  p.stdout.on('data', (d) => (out += d));
  p.stderr.on('data', (d) => (out += d));
  await new Promise((r) => p.once('close', r));
  return /^E-mail: OK/m.test(out) ? 'OK' : /^E-mail: FAILED/m.test(out) ? 'FAILED' : `? ${out}`;
}

const pg = new Client({ connectionString: dbUrl(DB_PASSWORD) });
await pg.connect();
let companyId = 0;
let before = null;
const HOOK = `rehearsal-hook-${hex()}`;
const hook = async () => (await post(`hooks/courier/${companyId}?key=${HOOK}`, { tracking: 'NOPE-REHEARSAL' })).status;
const PERSON = 'keys-rehearsal@pilotix.test';
let failed = null;
let moved = ''; // staging's secrets are (or may be) sealed with this key instead of its own
/** Staging as it was: its password, the courier's keys, no made-up person (also after Ctrl+C). */
const putBack = () =>
  (done ??= (async () => {
    await stop();
    provider.close();
    await pg.query(`ALTER USER pilotix PASSWORD '${DB_PASSWORD}'`);
    if (companyId) await pg.query('UPDATE public.delivery_companies SET credentials = $2::jsonb WHERE id = $1', [companyId, before]);
    await pg.query('DELETE FROM platform.accounts WHERE email = $1', [PERSON]);
    // never lost: staging's own key back, with this one beside it until its server has sealed everything again
    if (moved) {
      writeFileSync(join(STAGING, 'secrets'), `${readFileSync(join(STAGING, 'secrets'), 'utf8').trimEnd().replace(/^DATA_KEY_OLD=.*\n?/m, '')}\nDATA_KEY_OLD=${moved}\n`);
      console.log('   (stopped in the middle of the DATA_KEY change: DATA_KEY_OLD added to .staging/secrets, the next staging start repairs it)');
    }
    await pg.end();
  })());
for (const s of ['SIGINT', 'SIGTERM']) process.once(s, () => void putBack().finally(() => process.exit(130)));
try {
  if (await alive()) throw new Error(`port ${PORT} is already used`);
  await new Promise((r, j) => provider.once('error', j).listen(SMTP_PORT, '127.0.0.1', r));
  smtp.valid.add(keys.SMTP_PASS);
  // a courier's key as a shop saved it: the server seals it (DATA_KEY) at its start
  const c = (await pg.query('SELECT id, credentials::text AS t FROM public.delivery_companies ORDER BY id LIMIT 1')).rows[0];
  companyId = Number(c.id);
  before = c.t;
  await pg.query(`UPDATE public.delivery_companies SET credentials = COALESCE(credentials, '{}'::jsonb) || jsonb_build_object('webhook_key', $2::text) WHERE id = $1`, [companyId, HOOK]);
  await restart();
  for (let i = 0; ; i++) {
    const t = (await pg.query('SELECT credentials::text AS t FROM public.delivery_companies WHERE id = $1', [companyId])).rows[0].t;
    if (!t.includes(HOOK)) break;
    assert.ok(i < 60, 'the courier key was not sealed');
    await sleep(250);
  }

  step('JWT_SECRET');
  const web = await login();
  const phone = await login('Mozilla/5.0 PilotixApp');
  assert.ok((await opens(web)) && (await opens(phone)), 'the logins work before the change');
  const oldJwt = keys.JWT_SECRET;
  keys.JWT_SECRET = hex();
  ok(`the server restarted with the new key: ${await restart()} s without an answer`);
  assert.equal(await read(web), 401);
  assert.equal(await read(phone), 401);
  ok('every login made before is refused (401): a browser and the phone app');
  assert.ok(await opens(await login()));
  ok('the same e-mail and password open Pilotix again');
  assert.ok((await hook()) < 300, 'the saved courier key no longer works');
  ok('the saved secrets still work (a courier’s webhook key): they do not depend on JWT_SECRET');
  keys.JWT_SECRET = oldJwt;
  await restart();
  assert.ok(await opens(web));
  ok('rollback: the old key back, the old logins work again');

  step('JWT_SECRET, the planned change (JWT_SECRET_OLD)');
  // the lines of docs/secrets.md §1.1, with an end in a few seconds instead of 8 days
  const planned = hex();
  const until = Math.ceil(Date.now() / 1000) * 1000 + 15_000;
  Object.assign(keys, { JWT_SECRET: planned, JWT_SECRET_OLD: oldJwt, JWT_SECRET_OLD_UNTIL: `${new Date(until).toISOString().slice(0, 19)}Z` });
  await restart();
  assert.ok(Date.now() < until - 2000, 'this PC is too slow for the 15 s of the change');
  assert.ok((await opens(web)) && (await opens(phone)));
  ok('nobody logs in again: the browser and the phone app logins made before still open Pilotix');
  const fresh = await login();
  assert.ok(await opens(fresh));
  await sleep(Math.max(0, until - Date.now()) + 300);
  assert.equal(await read(web), 401);
  assert.equal(await read(phone), 401);
  assert.ok(await opens(fresh));
  ok('the date reached, with no restart: the old logins are refused (401), a login made during the change goes on');
  Object.assign(keys, { JWT_SECRET_OLD: '', JWT_SECRET_OLD_UNTIL: '' });
  await restart();
  assert.ok(await opens(fresh));
  ok('both lines taken away: the logins made during the change go on (the new key signed them)');

  step('An outside key: the e-mail account (SMTP_PASS)');
  const oldPass = keys.SMTP_PASS;
  const newPass = `new-${hex()}`;
  assert.equal(await mailcheck(newPass), 'FAILED');
  smtp.valid.add(newPass); // « create a second key » at the provider
  assert.equal(await mailcheck(oldPass), 'OK');
  assert.equal(await mailcheck(newPass), 'OK');
  ok('the second key made at the provider: both are accepted, nothing is cut yet');
  keys.SMTP_PASS = newPass;
  await restart();
  smtp.valid.delete(oldPass); // « delete the old key », only once the server uses the new one
  assert.equal(await mailcheck(newPass), 'OK');
  assert.equal(await mailcheck(oldPass), 'FAILED');
  ok('the server moved to the new key, then the old one deleted: the new one logs in, the old one is refused');
  const sent = smtp.mails;
  // (the demo shop's people have no account of the platform, so no reset e-mail: a made-up one, removed at the end)
  await pg.query(`INSERT INTO platform.accounts (email, name) VALUES ($1, 'Rehearsal') ON CONFLICT (email) DO NOTHING`, [PERSON]);
  assert.ok((await post('auth/forgot', { email: PERSON })).ok);
  for (let i = 0; i < 80 && smtp.mails === sent; i++) await sleep(250);
  assert.ok(smtp.mails > sent, 'no e-mail arrived with the new key');
  ok('a real e-mail (« Mot de passe oublié ») leaves with the new key');

  step('The database password (POSTGRES_PASSWORD)');
  const newDb = hex();
  await pg.query(`ALTER USER pilotix PASSWORD '${newDb}'`);
  assert.ok(await opens(await login()));
  ok('changed in PostgreSQL first: the running server keeps its open connections');
  keys.DATABASE_URL = dbUrl(newDb);
  ok(`then the server restarted with it: ${await restart()} s without an answer`);
  assert.ok(await opens(await login()));
  const old = new Client({ connectionString: dbUrl(DB_PASSWORD) });
  await assert.rejects(old.connect(), /password authentication failed/);
  await old.end().catch(() => null);
  ok('Pilotix works with the new password, the old one is refused');

  step('DATA_KEY (R-11b)');
  assert.ok((await hook()) < 300);
  keys.DATA_KEY = randomBytes(32).toString('base64');
  await restart();
  assert.equal(await hook(), 400);
  ok('changed alone, the saved courier key cannot be read: its own webhook is refused');
  keys.DATA_KEY = DATA_KEY;
  await restart();
  assert.ok((await hook()) < 300);
  ok('the first DATA_KEY back: the saved key works again, nothing was lost');
  /** The server's first look at the saved secrets has ended: nothing left with the old key. */
  const renewed = async () => {
    for (let i = 0; !/still with the old one: 0, opened by neither: 0, shops to look at again: 0/.test(log); i++) {
      assert.ok(i < 120, `the saved secrets were not all sealed again: ${log.split('\n').filter((l) => /DATA_KEY/.test(l)).join(' ')}`);
      await sleep(250);
    }
    return /DATA_KEY change: (\d+) saved/.exec(log)[1];
  };
  const next = randomBytes(32).toString('base64');
  moved = next;
  Object.assign(keys, { DATA_KEY: next, DATA_KEY_OLD: DATA_KEY });
  await restart();
  assert.ok((await hook()) < 300);
  ok(`the new key with the old one beside: the saved key works at once, ${await renewed()} saved secrets sealed again`);
  keys.DATA_KEY_OLD = '';
  await restart();
  assert.ok((await hook()) < 300);
  ok('the old key taken away: the saved key still works');
  Object.assign(keys, { DATA_KEY, DATA_KEY_OLD: next });
  await restart();
  await renewed();
  moved = '';
  keys.DATA_KEY_OLD = '';
  await restart();
  assert.ok((await hook()) < 300);
  ok('back: the two keys the other way round, then the first one alone');
} catch (e) {
  failed = e;
  console.log(`   ✗ FAILED: ${e.message}\n${log.split('\n').filter((l) => !/RouterExplorer|RoutesResolver|InstanceLoader/.test(l)).slice(-25).join('\n')}`);
} finally {
  await putBack();
}
writeFileSync(join(STAGING, 'keys-report.md'), `# Changing the keys: rehearsal of ${new Date().toISOString()}\n\n${failed ? `FAILED: ${failed.message}` : 'PASSED'} (local staging, made-up keys, Node ${process.version})\n${lines.join('\n')}\n`);
console.log(failed ? '\nKEYS REHEARSAL FAILED' : '\nKEYS REHEARSAL OK (report: .staging/keys-report.md)');
process.exit(failed ? 1 : 0);
