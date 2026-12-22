// End-to-end check of the optional second step of a shop person's login (ledger R-06a, core platform/twostep.ts) on the
// running demo server: a team member turns it on (password, then the app's first code), the login then gives no session
// and no store before the code, each code and backup code once, wrong codes counted (429), off with a code, reset by an
// administrator only (the person's sessions end), never in someone else's place.
//   API=http://localhost:3000/api DATABASE_URL=… node scripts/twostep-test.mjs      (no waiting: a few seconds)
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const { Client } = createRequire(join(ROOT, 'apps/server/package.json'))('pg');
const API = process.env.API || 'http://localhost:3000/api';
const run = Date.now().toString(36).slice(-6);
const ok = (m) => console.log(`   ✓ ${m}`);

async function call(method, path, body, token) {
  const r = await fetch(API + path, { method, headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, data: await r.json().catch(() => null) };
}
const post = (path, body, token) => call('POST', path, body ?? {}, token);
async function must(p, what) {
  const r = await p;
  assert.ok(r.status < 300, `${what}: ${r.status} ${JSON.stringify(r.data)}`);
  return r.data;
}
const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
function unbase32(s) {
  let bits = 0;
  let value = 0;
  const out = [];
  for (const c of s) {
    value = (value << 5) | ALPHABET.indexOf(c);
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}
/** The app's code for a step (RFC 6238), as the phone would show it. */
function codeAt(secret, step) {
  const msg = Buffer.alloc(8);
  msg.writeUInt32BE(step >>> 0, 4);
  const h = createHmac('sha1', unbase32(secret)).update(msg).digest();
  const o = h[h.length - 1] & 0xf;
  return String((((h[o] & 0x7f) << 24) | (h[o + 1] << 16) | (h[o + 2] << 8) | h[o + 3]) % 1_000_000).padStart(6, '0');
}
const stepNow = () => Math.floor(Date.now() / 30_000);
/** Six digits that are none of the codes accepted now. */
function wrongCode(secret) {
  const good = [-2, -1, 0, 1, 2].map((d) => codeAt(secret, stepNow() + d));
  return ['000000', '111111', '222222', '333333', '444444', '555555'].find((c) => !good.includes(c));
}

const pg = new Client({ connectionString: process.env.DATABASE_URL });
await pg.connect();
let n = 0;
const newPhone = () => `07${String(parseInt(run, 36) % 1000).padStart(3, '0')}${String(++n).padStart(5, '0')}`;
const made = [];
async function member(admin, name, roles) {
  const who = { email: `twostep-${name}-${run}@pilotix.test`, password: 'Two-Step-Password-1' };
  const u = await must(post('/rpc/users.create', { phone: newPhone(), name, email: who.email, password: who.password, roles, language: 'fr' }, admin), 'users.create');
  made.push(who.email);
  who.id = u.id;
  let r = await must(post('/auth/login', { email: who.email, password: who.password }), 'first login');
  if (r.phone) r = await must(post('/auth/phone', { ticket: r.ticket, phone: newPhone() }), 'phone');
  assert.ok(r.token, `no second step yet: straight in ${JSON.stringify(r).slice(0, 200)}`);
  who.token = r.token;
  return who;
}

try {
  console.log('\n■ The second step of a shop person’s login');
  const admin = (await must(post('/auth/login', { email: 'admin@demo.pilotix.dz', password: 'demo-pilotix' }), 'demo admin')).token;
  const a = await member(admin, 'agent', ['sav']);
  const b = await member(admin, 'autre', ['sav']);
  assert.equal((await call('GET', '/auth/twostep/state', null, a.token)).data.on, false);
  ok('off for everyone: the login is as before');

  // an administrator chose this password: they could turn it on in the person's place
  const early = await post('/auth/twostep/start', { password: a.password }, a.token);
  assert.equal(early.status, 400);
  assert.match(early.data.message, /choisi par un administrateur/);
  // as a link sent to the e-mail does (« Mot de passe oublié »)
  await pg.query("UPDATE platform.accounts SET password_by = 'self', password_owner = NULL, email_verified_at = now() WHERE email = ANY($1)", [[a.email, b.email]]);
  ok('refused while the password is one an administrator chose');

  // on: the password, then the first code
  assert.equal((await post('/auth/twostep/start', { password: 'Wrong-Password-1' }, a.token)).status, 400);
  assert.equal((await post('/auth/twostep/start', { password: a.password })).status, 401, 'not without a session');
  const { secret } = await must(post('/auth/twostep/start', { password: a.password }, a.token), 'start');
  assert.equal((await post('/auth/twostep/confirm', { code: wrongCode(secret) }, a.token)).status, 400);
  const first = stepNow() - 1;
  const { codes } = await must(post('/auth/twostep/confirm', { code: codeAt(secret, first) }, a.token), 'confirm');
  assert.equal(codes.length, 10);
  const kept = (await pg.query('SELECT totp_secret, totp_backup FROM platform.accounts WHERE email = $1', [a.email])).rows[0];
  assert.ok(!JSON.stringify(kept.totp_backup).includes(codes[0].replace('-', '')), 'backup codes only hashed');
  if (process.env.DATA_KEY) assert.ok(kept.totp_secret.startsWith('enc:v1:'), 'the secret is sealed');
  ok('turned on with the password and the app’s first code; 10 backup codes shown once, kept hashed');

  // the login: nothing before the code
  const l1 = await must(post('/auth/login', { email: a.email, password: a.password }), 'login');
  assert.equal(l1.twoStep, true);
  assert.deepEqual(Object.keys(l1).sort(), ['account', 'shop', 'ticket', 'twoStep'], 'no session, no store, no picker');
  assert.equal((await post('/auth/pick', { ticket: l1.ticket, shop: 1 })).status, 401, 'its ticket opens no store');
  assert.equal((await post('/auth/add-store/ticket', { ticket: l1.ticket })).status, 401);
  assert.equal((await post('/rpc/me.get', {}, l1.ticket)).status, 401, 'nor is it a session');
  assert.equal((await post('/auth/twostep', { ticket: l1.ticket, code: wrongCode(secret) })).status, 401);
  assert.equal((await post('/auth/twostep', { ticket: l1.ticket, code: codeAt(secret, first) })).status, 401, 'the code that turned it on serves no more');
  assert.equal((await post('/auth/twostep', { ticket: 'x.y.z', code: codes[0] })).status, 401);
  const good = codeAt(secret, first + 1);
  const twice = await Promise.all([post('/auth/twostep', { ticket: l1.ticket, code: good }), post('/auth/twostep', { ticket: l1.ticket, code: good })]);
  assert.deepEqual(twice.map((r) => r.status).sort(), [201, 401], 'two at once: one enters');
  const s2 = twice.find((r) => r.status === 201).data;
  assert.equal(s2.session.profile.email, a.email);
  ok('the login asks the code before any store; a wrong, old or used code is refused, also two at the same moment');

  const l2 = await must(post('/auth/login', { email: a.email, password: a.password }), 'login');
  assert.ok((await must(post('/auth/twostep', { ticket: l2.ticket, code: codes[0].toLowerCase() }), 'backup')).token);
  assert.equal((await post('/auth/twostep', { ticket: l2.ticket, code: codes[0] })).status, 401);
  assert.equal((await call('GET', '/auth/twostep/state', null, s2.token)).data.backupLeft, 9);
  ok('a backup code opens once');

  // reset: administrators only, never oneself
  assert.equal((await post('/auth/twostep/reset', { id: a.id }, b.token)).status, 403, 'an agent resets nobody');
  assert.equal((await post('/auth/twostep/reset', { id: b.id }, admin)).status, 400, 'not on: nothing to reset');
  // someone who owns another boutique: no administrator of this one touches their login
  const other = (await pg.query('SELECT id, owner_account_id FROM platform.shops WHERE id <> 1 ORDER BY id LIMIT 1')).rows[0];
  if (other) {
    await pg.query('UPDATE platform.shops SET owner_account_id = (SELECT id FROM platform.accounts WHERE email = $2) WHERE id = $1', [other.id, a.email]);
    const no = await post('/auth/twostep/reset', { id: a.id }, admin);
    await pg.query('UPDATE platform.shops SET owner_account_id = $2 WHERE id = $1', [other.id, other.owner_account_id]);
    assert.equal(no.status, 403, JSON.stringify(no.data));
    ok('never reset for someone who owns another boutique');
  } else console.log('   – no second boutique here: that refusal not checked');
  const l3 = await must(post('/auth/login', { email: a.email, password: a.password }), 'login');
  await must(post('/auth/twostep/reset', { id: a.id }, admin), 'reset');
  assert.equal((await post('/rpc/me.get', {}, s2.token)).status, 401, 'the person’s sessions end');
  assert.equal((await post('/auth/twostep', { ticket: l3.ticket, code: codes[1] })).status, 401, 'a login under way starts again');
  const back = await must(post('/auth/login', { email: a.email, password: a.password }), 'login');
  assert.ok(back.token, 'the password alone again');
  ok('an administrator’s reset: the password alone opens again, every session before it ended');

  // off by the person, with a code; new backup codes
  const s = await must(post('/auth/twostep/start', { password: a.password }, back.token), 'start');
  const c1 = (await must(post('/auth/twostep/confirm', { code: codeAt(s.secret, stepNow()) }, back.token), 'confirm')).codes;
  const c2 = (await must(post('/auth/twostep/codes', { code: c1[0] }, back.token), 'codes')).codes;
  assert.equal((await post('/auth/twostep/off', { code: c1[1] }, back.token)).status, 400, 'the old backup codes stopped');
  await must(post('/auth/twostep/off', { code: c2[0] }, back.token), 'off');
  assert.ok((await must(post('/auth/login', { email: a.email, password: a.password }), 'login')).token);
  ok('new backup codes replace the old ones; off with a code');

  // 5 wrong codes per account, the right one refused after them
  const t = await must(post('/auth/twostep/start', { password: b.password }, b.token), 'start');
  const cb = (await must(post('/auth/twostep/confirm', { code: codeAt(t.secret, stepNow()) }, b.token), 'confirm')).codes;
  const lb = await must(post('/auth/login', { email: b.email, password: b.password }), 'login');
  const tries = await Promise.all(Array.from({ length: 8 }, () => post('/auth/twostep', { ticket: lb.ticket, code: wrongCode(t.secret) })));
  assert.equal(tries.filter((r) => r.status === 401).length, 5, `8 at once: 5 looked at (${tries.map((r) => r.status)})`);
  assert.equal((await post('/auth/twostep', { ticket: lb.ticket, code: cb[0] })).status, 429, 'then 15 minutes');
  // the password (known) never gives new tries: « start » while it is on empties no count
  assert.equal((await post('/auth/twostep/start', { password: b.password }, b.token)).status, 400);
  assert.equal((await post('/auth/twostep/off', { code: cb[0] }, b.token)).status, 429, 'still counted after « start »');
  ok('5 wrong codes per account, even sent at the same moment, then 429');
  console.log('\nAll second step checks passed.');
} catch (e) {
  console.log(`   ✗ FAILED: ${e.message}`);
  process.exitCode = 1;
} finally {
  for (const email of made) {
    await pg.query('UPDATE profiles SET active = false WHERE email = $1', [email]).catch(() => null);
    await pg.query('DELETE FROM platform.accounts WHERE email = $1', [email]).catch(() => null);
  }
  await pg.end();
}
