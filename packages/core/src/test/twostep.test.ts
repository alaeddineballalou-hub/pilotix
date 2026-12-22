// The optional second step of a shop person's login (ledger R-06a, platform/twostep.ts): turned on with the app's first
// code, each code and each backup code once (also two logins at the same moment), off with a code, reset by an
// administrator (every session of the person ends). The login routes themselves: scripts/twostep-test.mjs.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { migrate, migrateAll, pgliteTenancy, seedBase } from '../index';
import { accountByEmail, attachProfile, BACKUP_CODES, checkAccountPassword, hotp, twoStepCheck, twoStepConfirm, twoStepNewCodes, twoStepOff, twoStepReset, twoStepStart, twoStepState, unbase32 } from '../platform';

const OWNER = { email: 'owner@boutique.dz', password: 'Owner-Password-1', name: 'Amine' };

async function server() {
  const { PGlite } = await import('@electric-sql/pglite');
  const t = pgliteTenancy(new PGlite() as any);
  await migrate(t.shop('public'), (sql) => t.exec('public', sql));
  await seedBase(t.shop('public'), OWNER);
  await migrateAll(t);
  const p = (await t.shop('public').query('SELECT id FROM profiles WHERE email = $1', [OWNER.email]))[0];
  await attachProfile(t, 'public', Number(p.id));
  const acc = (await accountByEmail(t, OWNER.email))!;
  assert.ok(acc);
  return { t, acc, profileId: Number(p.id) };
}

test('the second step: on with a first code, each code once, backup codes, off, reset', async () => {
  const { t, acc, profileId } = await server();
  const at = (secret: string, ms: number) => hotp(unbase32(secret), Math.floor(ms / 30_000));
  let now = Date.now();
  assert.equal(acc.twoStep, false, 'off for everyone until the person turns it on');
  assert.deepEqual(await twoStepState(t, acc.id), { on: false, since: null, backupLeft: 0 });
  assert.equal(await twoStepCheck(t, acc.id, '123456', now), null, 'nothing to check while it is off');
  await assert.rejects(twoStepConfirm(t, acc.id, '000000', now), /Recommencez/, 'no code before a secret');

  // on: only once a code made from the secret is typed
  const { secret, uri } = await twoStepStart(t, acc.id);
  assert.match(uri, /^otpauth:\/\/totp\/Pilotix%3Aowner%40boutique\.dz\?secret=[A-Z2-7]{32}&issuer=Pilotix/);
  const right = await at(secret, now);
  const wrong = right === '000000' ? '111111' : '000000';
  await assert.rejects(twoStepConfirm(t, acc.id, wrong, now), /Code incorrect/);
  assert.equal((await checkAccountPassword(t, OWNER.email, OWNER.password))?.twoStep, false);
  const { codes } = await twoStepConfirm(t, acc.id, right, now);
  assert.equal(codes.length, BACKUP_CODES);
  assert.equal(new Set(codes).size, BACKUP_CODES);
  for (const c of codes) assert.match(c, /^[A-Z2-7]{5}-[A-Z2-7]{5}$/);
  assert.equal((await checkAccountPassword(t, OWNER.email, OWNER.password))?.twoStep, true, 'the login sees it');
  assert.equal((await twoStepState(t, acc.id)).backupLeft, BACKUP_CODES);
  await assert.rejects(twoStepStart(t, acc.id), /déjà active/, 'never replaced without a code');
  await assert.rejects(twoStepConfirm(t, acc.id, right, now), /Recommencez/);
  // no backup code readable in the database
  const kept = (await t.platform.query('SELECT totp_backup FROM platform.accounts WHERE id = $1', [acc.id]))[0].totp_backup as string[];
  assert.ok(kept.every((h) => /^[0-9a-f]{64}$/.test(h)));

  // the app's code: once, never an older one, never by two logins at the same moment
  assert.equal(await twoStepCheck(t, acc.id, right, now), null, 'the code that turned it on serves no more');
  now += 30_000;
  const both = await Promise.all([twoStepCheck(t, acc.id, await at(secret, now), now), twoStepCheck(t, acc.id, await at(secret, now), now)]);
  assert.deepEqual(both.filter(Boolean), ['app']);
  assert.equal(await twoStepCheck(t, acc.id, right, now), null, 'an older code');

  // a backup code: once, as typed by hand (small letters, no dash)
  assert.equal(await twoStepCheck(t, acc.id, codes[0].toLowerCase().replace('-', ' '), now), 'backup');
  assert.equal(await twoStepCheck(t, acc.id, codes[0], now), null, 'used');
  const twice = await Promise.all([twoStepCheck(t, acc.id, codes[1], now), twoStepCheck(t, acc.id, codes[1], now)]);
  assert.deepEqual(twice.filter(Boolean), ['backup']);
  assert.equal((await twoStepState(t, acc.id)).backupLeft, BACKUP_CODES - 2);
  for (const bad of ['', 'AAAAA-AAAAA', '12345', '1234567', "' OR 1=1 --"]) assert.equal(await twoStepCheck(t, acc.id, bad, now), null, bad);

  // new backup codes: the old ones stop
  await assert.rejects(twoStepNewCodes(t, acc.id, wrong, now), /Code incorrect/);
  const fresh = await twoStepNewCodes(t, acc.id, codes[2], now);
  assert.equal(fresh.codes.length, BACKUP_CODES);
  assert.equal(await twoStepCheck(t, acc.id, codes[3], now), null);

  // off only with a code; nothing stays
  await assert.rejects(twoStepOff(t, acc.id, wrong, now), /Code incorrect/);
  assert.equal((await twoStepState(t, acc.id)).on, true);
  await twoStepOff(t, acc.id, fresh.codes[0], now);
  const off = (await t.platform.query('SELECT totp_secret, totp_on, totp_step, totp_at, totp_backup FROM platform.accounts WHERE id = $1', [acc.id]))[0];
  assert.deepEqual([off.totp_secret, off.totp_on, off.totp_step, off.totp_at, off.totp_backup], [null, false, null, null, []]);
  assert.equal(await twoStepCheck(t, acc.id, fresh.codes[1], now), null);

  // reset: every session ends (the account's and each store profile's token version go up); nothing when it is off
  const tv = async () => Number((await t.shop('public').query('SELECT token_version FROM profiles WHERE id = $1', [profileId]))[0].token_version);
  const [tv0, atv0] = [await tv(), (await accountByEmail(t, OWNER.email))!.tokenVersion];
  assert.equal(await twoStepReset(t, acc.id), false);
  assert.equal(await tv(), tv0, 'not on: nobody is logged out');
  const again = await twoStepStart(t, acc.id);
  // another screen asks a new secret while the first one's code is checked: never on with a secret the phone does not have
  const code = await at(again.secret, now);
  const [on, other] = await Promise.allSettled([twoStepConfirm(t, acc.id, code, now), twoStepStart(t, acc.id)]);
  if (other.status === 'fulfilled') {
    assert.equal(on.status, 'rejected', 'the code was made from the older secret');
    assert.equal((await twoStepState(t, acc.id)).on, false);
    await twoStepConfirm(t, acc.id, await at(other.value.secret, now), now);
  } else assert.equal(on.status, 'fulfilled');
  assert.equal(await twoStepReset(t, acc.id), true);
  const after = (await accountByEmail(t, OWNER.email))!;
  assert.equal(after.twoStep, false);
  assert.equal(await tv(), tv0 + 1);
  assert.equal(after.tokenVersion, atv0 + 1);
});

test('the server: every proof of a person goes through the second step; only one’s own password turns it on', () => {
  const api = readFileSync(join(__dirname, '..', '..', '..', '..', 'apps', 'server', 'src', 'api.ts'), 'utf8').replace(/\r\n/g, '\n');
  const body = (name: string) => {
    const from = api.search(new RegExp(`\\n  (private )?async ${name}\\(`));
    assert.ok(from > 0, name);
    return api.slice(from, api.indexOf('\n  }\n', from));
  };
  for (const name of ['login', 'social', 'signupConfirm']) {
    assert.match(body(name), /return this\.proven\(/, name);
    assert.doesNotMatch(body(name), /this\.(proceed|enter|picker|pickTicket)\(/, `${name}: past the second step`);
  }
  // past it: only after its own code, or the phone step that follows it (its ticket is given by proceed)
  assert.equal((api.match(/this\.proceed\(/g) ?? []).length, 4, 'a new caller of proceed: does the second step come before it?');
  assert.equal((api.match(/this\.pickTicket\(/g) ?? []).length, 2, 'a new picker ticket: does the second step come before it?');
  assert.match(body('proven'), /if \(!acc\.twoStep\) return this\.proceed\(acc, shop\);/);
  assert.match(body('twoStepStart'), /core\.foreignPassword\(acc\)/);
  const start = body('twoStepStart');
  assert.ok(start.indexOf('if (acc.twoStep) throw') > 0 && start.indexOf('if (acc.twoStep) throw') < start.indexOf('this.twoStepTry('), 'a right password would empty the count of wrong codes while it is on');
  const reset = body('twoStepReset');
  for (const guard of [/mayUseRoute\(req\.session, 'auth\.twostep\.reset'\)/, /shop\.demo/, /ownerProfileId/, /adminMaySetPassword/]) assert.match(reset, guard);
  assert.match(body('twoStepAccount'), /shop\.demo/);
});
