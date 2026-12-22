// End-to-end check of the optional second step of a shop person's login (ledger R-06a, R-06b1, core platform/twostep.ts) on the
// running demo server: a team member turns it on (password, then the app's first code), the login then gives no session
// and no store before the code, each code and backup code once, wrong codes counted (429; 10 in a day told to the person), off with a code, reset by an
// administrator only (the person's sessions end), never in someone else's place; by the control room for the others; each
// change in the journal, and by e-mail when the server sends them (SMTP_HOST + MAILS_DIR, scripts/mailbox.mjs).
//   API=http://localhost:3000/api DATABASE_URL=… node scripts/twostep-test.mjs      (no waiting: a few seconds)
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { mailCount, mailTo, staffLogin } from './mailbox.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const need = createRequire(join(ROOT, 'apps/server/package.json'));
const { Client } = need('pg');
const bcrypt = createRequire(join(ROOT, 'packages/core/package.json'))('bcryptjs');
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
const STAFF = { email: `twostep-staff-${run}@pilotix.test`, password: 'Two-Step-Staff-1' };
const mails0 = mailCount();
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
  // an account from before « who chose it » was kept: not sure either
  await pg.query('UPDATE platform.accounts SET password_by = NULL, password_owner = NULL, email_verified_at = now() WHERE email = $1', [a.email]);
  assert.equal((await post('/auth/twostep/start', { password: a.password }, a.token)).status, 400);
  // as a link sent to the e-mail does (« Mot de passe oublié »)
  await pg.query("UPDATE platform.accounts SET password_by = 'self', password_owner = NULL, email_verified_at = now() WHERE email = ANY($1)", [[a.email, b.email]]);
  ok('refused while the password is one an administrator chose');

  // on: the password, then the first code
  assert.equal((await post('/auth/twostep/start', { password: 'Wrong-Password-1' }, a.token)).status, 400);
  assert.equal((await post('/auth/twostep/start', { password: a.password })).status, 401, 'not without a session');
  const { secret } = await must(post('/auth/twostep/start', { password: a.password }, a.token), 'start');
  assert.equal((await post('/auth/twostep/confirm', { code: wrongCode(secret) }, a.token)).status, 400);
  const first = stepNow() - 1;
  const other = await must(post('/auth/login', { email: a.email, password: a.password }), 'another phone');
  const { codes, token: kept1 } = await must(post('/auth/twostep/confirm', { code: codeAt(secret, first) }, a.token), 'confirm');
  assert.equal(codes.length, 10);
  assert.equal((await post('/rpc/me.get', {}, other.token)).status, 401, 'the other phone is logged out');
  assert.equal((await post('/rpc/me.get', {}, a.token)).status, 401, 'so is the token before it');
  a.token = kept1;
  await must(post('/rpc/me.get', {}, a.token), 'this session goes on with its new token');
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
  const otherShop = (await pg.query('SELECT id, owner_account_id FROM platform.shops WHERE id <> 1 ORDER BY id LIMIT 1')).rows[0];
  if (otherShop) {
    await pg.query('UPDATE platform.shops SET owner_account_id = (SELECT id FROM platform.accounts WHERE email = $2) WHERE id = $1', [otherShop.id, a.email]);
    const no = await post('/auth/twostep/reset', { id: a.id }, admin);
    await pg.query('UPDATE platform.shops SET owner_account_id = $2 WHERE id = $1', [otherShop.id, otherShop.owner_account_id]);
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
  const on1 = await must(post('/auth/twostep/confirm', { code: codeAt(s.secret, stepNow()) }, back.token), 'confirm');
  const c1 = on1.codes;
  back.token = on1.token;
  const c2 = (await must(post('/auth/twostep/codes', { code: c1[0] }, back.token), 'codes')).codes;
  assert.equal((await post('/auth/twostep/off', { code: c1[1] }, back.token)).status, 400, 'the old backup codes stopped');
  await must(post('/auth/twostep/off', { code: c2[0] }, back.token), 'off');
  assert.ok((await must(post('/auth/login', { email: a.email, password: a.password }), 'login')).token);
  ok('new backup codes replace the old ones; off with a code');

  // 5 wrong codes per account, the right one refused after them
  const t = await must(post('/auth/twostep/start', { password: b.password }, b.token), 'start');
  const on2 = await must(post('/auth/twostep/confirm', { code: codeAt(t.secret, stepNow()) }, b.token), 'confirm');
  const cb = on2.codes;
  b.token = on2.token;
  const lb = await must(post('/auth/login', { email: b.email, password: b.password }), 'login');
  const tries = await Promise.all(Array.from({ length: 8 }, () => post('/auth/twostep', { ticket: lb.ticket, code: wrongCode(t.secret) })));
  assert.equal(tries.filter((r) => r.status === 401).length, 5, `8 at once: 5 looked at (${tries.map((r) => r.status)})`);
  assert.equal((await post('/auth/twostep', { ticket: lb.ticket, code: cb[0] })).status, 429, 'then 15 minutes');
  // the password (known) never gives new tries: « start » while it is on empties no count
  assert.equal((await post('/auth/twostep/start', { password: b.password }, b.token)).status, 400);
  assert.equal((await post('/auth/twostep/off', { code: cb[0] }, b.token)).status, 429, 'still counted after « start »');
  ok('5 wrong codes per account, even sent at the same moment, then 429');

  // slow tries (R-06b2): 4 wrong codes, never 5 in a row — the person is told at the 10th of the day, once; a right code
  // in between empties the count of 15 minutes, never the day's
  const c = await member(admin, 'lent', ['sav']);
  await pg.query("UPDATE platform.accounts SET password_by = 'self', password_owner = NULL, email_verified_at = now() WHERE email = $1", [c.email]);
  const sc = await must(post('/auth/twostep/start', { password: c.password }, c.token), 'start');
  const on3 = await must(post('/auth/twostep/confirm', { code: codeAt(sc.secret, stepNow()) }, c.token), 'confirm');
  let cc = on3.codes;
  c.token = on3.token;
  const told = async () => (await pg.query("SELECT count(*)::int AS n FROM platform.audit WHERE action = 'twostep.wrongDay' AND details->>'email' = $1", [c.email])).rows[0].n;
  for (const k of [4, 4, 1]) {
    for (let i = 0; i < k; i++) assert.equal((await post('/auth/twostep/off', { code: wrongCode(sc.secret) }, c.token)).status, 400);
    cc = (await must(post('/auth/twostep/codes', { code: cc[0] }, c.token), 'a right code')).codes;
  }
  await new Promise((r) => setTimeout(r, 300));
  assert.equal(await told(), 0, '9 in the day: not yet');
  for (let i = 0; i < 3; i++) assert.equal((await post('/auth/twostep/off', { code: wrongCode(sc.secret) }, c.token)).status, 400);
  await new Promise((r) => setTimeout(r, 300));
  assert.equal(await told(), 1, 'the 10th tells, the next ones do not again');
  ok('10 wrong codes in a day, never 5 in a row: the person is told once');

  // Utilisateurs: an administrator sees who has it on, nobody else
  assert.deepEqual((await must(call('GET', `/auth/twostep/of?id=${c.id}`, null, admin), 'of')), { on: true });
  assert.deepEqual((await must(call('GET', `/auth/twostep/of?id=${a.id}`, null, admin), 'of')), { on: false });
  assert.equal((await call('GET', `/auth/twostep/of?id=${c.id}`, null, c.token)).status, 403);
  assert.equal((await call('GET', `/auth/twostep/of?id=${c.id}`)).status, 401);
  assert.equal((await call('GET', '/auth/twostep/of?id=x', null, admin)).status, 400);
  ok('« is it on » : administrators only');

  // the control room: for the ones no administrator may touch; the wrong codes typed before count no more
  await pg.query(`INSERT INTO platform.staff (name, email, password_hash, role) VALUES ('Two-step Test', $1, $2, 'manager')`, [STAFF.email, await bcrypt.hash(STAFF.password, 10)]);
  const staff = (await must(staffLogin(API, STAFF.email, STAFF.password), 'control room')).token;
  const shopId = Number((await pg.query("SELECT id FROM platform.shops WHERE schema_name = 'public'")).rows[0].id);
  const ask = { id: shopId, email: b.email, reason: 'Rappelé au numéro du compte' };
  assert.equal((await post('/platform/rpc/p.shops.twoStepReset', ask, admin)).status, 401, 'never with a shop’s session');
  assert.equal((await post('/platform/rpc/p.shops.twoStepReset', { ...ask, email: 'nobody@pilotix.test' }, staff)).status, 400);
  const done = await must(post('/platform/rpc/p.shops.twoStepReset', ask, staff), 'p.shops.twoStepReset');
  assert.equal(done.mail, undefined);
  assert.equal((await post('/rpc/me.get', {}, b.token)).status, 401, 'every session ends');
  const b2 = await must(post('/auth/login', { email: b.email, password: b.password }), 'login');
  assert.ok(b2.token, 'the password alone again');
  await must(post('/auth/twostep/start', { password: b.password }, b2.token), 'no longer blocked by the wrong codes');
  ok('the control room takes it off: sessions ended, the password alone, the count of wrong codes empty');

  // the journal: one line per change (written just after the answer)
  const want = { [a.email]: ['codes', 'off', 'on', 'on', 'reset'], [b.email]: ['on', 'staffReset', 'wrong'], [c.email]: ['codes', 'codes', 'codes', 'on', 'wrongDay'] };
  for (const [email, list] of Object.entries(want)) {
    let got = [];
    for (let i = 0; i < 20; i++) {
      got = (await pg.query("SELECT action FROM platform.audit WHERE action LIKE 'twostep.%' AND details->>'email' = $1", [email])).rows.map((r) => r.action.slice(8)).sort();
      if (got.length >= list.length) break;
      await new Promise((r) => setTimeout(r, 100));
    }
    assert.deepEqual(got, list, email);
  }
  ok('each change is one line of the control room’s journal, the 5 wrong codes too (once)');
  if (process.env.SMTP_HOST) {
    for (const [who, re] of [[a, /étapes activée/], [a, /Nouveaux codes/], [a, /étapes désactivée/], [a, /administrateur de votre boutique a retiré/], [b, /codes incorrects/], [b, /équipe Pilotix a retiré/], [c, /Dix codes incorrects/]]) await mailTo(who.email, mails0, re);
    ok('and an e-mail to the person for each');
  } else console.log('   – no SMTP here: the e-mails are not checked');
  console.log('\nAll second step checks passed.');
} catch (e) {
  console.log(`   ✗ FAILED: ${e.message}`);
  process.exitCode = 1;
} finally {
  for (const email of made) {
    await pg.query('UPDATE profiles SET active = false WHERE email = $1', [email]).catch(() => null);
    await pg.query('DELETE FROM platform.accounts WHERE email = $1', [email]).catch(() => null);
  }
  await pg.query('DELETE FROM platform.staff WHERE email = $1', [STAFF.email]).catch(() => null);
  await pg.end();
}
