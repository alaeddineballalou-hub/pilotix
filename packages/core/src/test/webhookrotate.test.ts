// « Changer la clé » of the two webhook keys a shop could not change before (ledger P1-04c2, docs/webhook-keys.md): the
// SMS hook key (hooks/sms) and the Message AI agent's verify token (hooks/tiktok; Meta's one-time check of hooks/meta).
// A new key at once, the old one is no longer what the doors compare, a form opened before cannot put it back, and only
// the shop's admin can do it.
import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { call, Ctx } from '../index';
import { EMAILS, setup } from './harness';

let as: (email: string) => Promise<Ctx>;
before(async () => {
  ({ as } = await setup(60));
});

test('SMS hook key: a new key at once, the door compares the new one, an older form keeps it', async () => {
  const admin = await as(EMAILS.admin);
  const before: any = await call('notify.settings.get', admin, {});
  const old = before.settings.hookKey as string;
  assert.ok(old, 'a key exists');
  const r: any = await call('notify.rotateHookKey', admin, {});
  assert.match(r.hookKey, /^sms-[a-z2-9]{24}$/);
  assert.notEqual(r.hookKey, old);
  // what api.ts › smsHook compares the sender's key with
  const door: any = await call('notify.hookKey', admin, {});
  assert.equal(door.hookKey, r.hookKey);
  const after: any = await call('notify.settings.get', admin, {});
  assert.equal(after.settings.hookKey, r.hookKey, 'the page shows the new address');
  // the settings form opened before the change, saved after it: the new key stays
  await call('notify.settings.save', admin, { ...before.settings, smsSecret: '' });
  assert.equal(((await call('notify.hookKey', admin, {})) as any).hookKey, r.hookKey);
  // twice = two different keys
  const again: any = await call('notify.rotateHookKey', admin, {});
  assert.notEqual(again.hookKey, r.hookKey);
});

test('verify token: a new token at once, hooks/tiktok and hooks/meta compare the new one, an older form keeps it', async () => {
  const admin = await as(EMAILS.admin);
  const before: any = await call('dellal.settings.get', admin, {});
  const old = before.settings.verifyToken as string;
  assert.ok(old, 'a token exists');
  const r: any = await call('dellal.rotateVerifyToken', admin, {});
  assert.match(r.verifyToken, /^dellal-[a-z2-9]{24}$/);
  assert.notEqual(r.verifyToken, old);
  // what api.ts › tiktokHook and metaVerify compare with
  const routing: any = await call('dellal.routing', admin, {});
  assert.equal(routing.verifyToken, r.verifyToken);
  // the rest of the settings is untouched
  const after: any = await call('dellal.settings.get', admin, {});
  assert.deepEqual({ ...after.settings, verifyToken: old }, before.settings);
  // the settings form opened before the change, saved after it: the new token stays
  await call('dellal.settings.save', admin, { ...before.settings, secrets: {} });
  assert.equal(((await call('dellal.routing', admin, {})) as any).verifyToken, r.verifyToken);
});

test('only the shop admin changes a key', async () => {
  const admin = await as(EMAILS.admin);
  const key = ((await call('notify.hookKey', admin, {})) as any).hookKey;
  const token = ((await call('dellal.routing', admin, {})) as any).verifyToken;
  for (const who of [EMAILS.conf, EMAILS.suivi, EMAILS.marketer]) {
    const s = await as(who);
    await assert.rejects(call('notify.rotateHookKey', s, {}), (e: any) => e.code === 'forbidden', `${who}: notify.rotateHookKey`);
    await assert.rejects(call('dellal.rotateVerifyToken', s, {}), (e: any) => e.code === 'forbidden', `${who}: dellal.rotateVerifyToken`);
  }
  assert.equal(((await call('notify.hookKey', admin, {})) as any).hookKey, key, 'refused: the key is unchanged');
  assert.equal(((await call('dellal.routing', admin, {})) as any).verifyToken, token, 'refused: the token is unchanged');
});
