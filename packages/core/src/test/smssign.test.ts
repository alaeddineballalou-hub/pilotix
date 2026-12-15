// P1-07g: SMS Gateway for Android signs its webhook calls (X-Signature = hex HMAC-SHA256 of the raw body followed by
// X-Timestamp). When the shop keeps the app's signing key, hooks/sms (`notify.hookAuth`) needs the hook key AND a right
// signature; without a signing key, the hook key alone as before.
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { before, test } from 'node:test';
import { call, Ctx } from '../index';
import { smsSign, smsSigned, SMS_SIGN_TOLERANCE_S } from '../smssign';
import { EMAILS, setup } from './harness';

const KEY = 'Ab3dEf7hIj';
const raw = '{"event":"sms:delivered","payload":{"messageId":"m-1","phoneNumber":"+213550000001"}}';
const now = 1_765_000_000_000;
const ts = String(Math.floor(now / 1000));

test('smssign: a signature made the way the app documents it is accepted (checked against node:crypto)', async () => {
  const want = createHmac('sha256', KEY).update(raw + ts).digest('hex');
  assert.equal(await smsSign(KEY, raw, ts), want);
  assert.equal(await smsSigned(KEY, { signature: want, timestamp: ts, raw }, now), true);
  assert.equal(await smsSigned(KEY, { signature: want.toUpperCase(), timestamp: ts, raw }, now), true, 'hex in capitals');
});

test('smssign: wrong signature, changed body, other key, missing call, old or future timestamp, all refused', async () => {
  const sig = await smsSign(KEY, raw, ts);
  const ok = { signature: sig, timestamp: ts, raw };
  assert.equal(await smsSigned(KEY, { ...ok, signature: '00'.repeat(32) }, now), false);
  assert.equal(await smsSigned(KEY, { ...ok, raw: raw.replace('delivered', 'failed') }, now), false);
  assert.equal(await smsSigned('another-key', ok, now), false);
  assert.equal(await smsSigned('', ok, now), false);
  assert.equal(await smsSigned(KEY, null, now), false);
  assert.equal(await smsSigned(KEY, { ...ok, timestamp: 'abc' }, now), false);
  assert.equal(await smsSigned(KEY, { ...ok, signature: '' }, now), false);
  // the timestamp is inside the signature: another timestamp with the same signature is refused
  assert.equal(await smsSigned(KEY, { ...ok, timestamp: String(Number(ts) + 1) }, now), false);
  const late = now + (SMS_SIGN_TOLERANCE_S + 1) * 1000;
  const early = now - (SMS_SIGN_TOLERANCE_S + 1) * 1000;
  assert.equal(await smsSigned(KEY, ok, late), false, 'a recorded call played again later');
  assert.equal(await smsSigned(KEY, ok, early), false, 'a timestamp far ahead');
  assert.equal(await smsSigned(KEY, ok, now + (SMS_SIGN_TOLERANCE_S - 1) * 1000), true, 'within the tolerance');
});

let as: (email: string) => Promise<Ctx>;
before(async () => {
  ({ as } = await setup(60));
});

test('hooks/sms: no signing key = the hook key alone; with one, the right key AND a right signature', async () => {
  const admin = await as(EMAILS.admin);
  const g: any = await call('notify.settings.get', admin, {});
  const key = g.settings.hookKey as string;
  assert.equal(g.meta.smsSignKey, false);
  const t = String(Math.floor(Date.now() / 1000));
  const auth = async (k: string, signed: unknown) => ((await call('notify.hookAuth', admin, { key: k, signed })) as any).ok;

  // today's behaviour: the key alone, a signature or not
  assert.equal(await auth(key, null), true);
  assert.equal(await auth(key, { signature: 'nope', timestamp: t, raw }), true);
  assert.equal(await auth('sms-wrong', null), false);
  assert.equal(await auth('', null), false);

  // the shop pastes the app's signing key
  await call('notify.settings.save', admin, { ...g.settings, texts: {}, smsSecret: '', smsSignKey: KEY });
  const after: any = await call('notify.settings.get', admin, {});
  assert.equal(after.meta.smsSignKey, true, 'kept');
  assert.ok(!JSON.stringify(after).includes(KEY), 'never sent back to the page');

  const good = { signature: await smsSign(KEY, raw, t), timestamp: t, raw };
  assert.equal(await auth(key, good), true, 'right key + right signature');
  assert.equal(await auth(key, { ...good, signature: await smsSign('other', raw, t) }), false, 'right key + wrong signature');
  assert.equal(await auth(key, null), false, 'right key, no signature');
  assert.equal(await auth('sms-wrong', good), false, 'wrong key + right signature');
  const old = String(Number(t) - SMS_SIGN_TOLERANCE_S - 60);
  assert.equal(await auth(key, { signature: await smsSign(KEY, raw, old), timestamp: old, raw }), false, 'old call');

  // a save that leaves the field empty keeps the key
  await call('notify.settings.save', admin, { ...after.settings, texts: {}, smsSecret: '', smsSignKey: '' });
  assert.equal(((await call('notify.settings.get', admin, {})) as any).meta.smsSignKey, true);
  assert.equal(await auth(key, null), false);

  // « Retirer la clé de signature »: back to the key alone
  await call('notify.settings.save', admin, { ...after.settings, texts: {}, smsSecret: '', smsSignKey: null });
  assert.equal(((await call('notify.settings.get', admin, {})) as any).meta.smsSignKey, false);
  assert.equal(await auth(key, null), true);
});

test('only the shop admin sets the signing key or asks hooks/sms’s check', async () => {
  const admin = await as(EMAILS.admin);
  const g: any = await call('notify.settings.get', admin, {});
  for (const who of [EMAILS.conf, EMAILS.suivi, EMAILS.marketer]) {
    const s = await as(who);
    await assert.rejects(call('notify.settings.save', s, { ...g.settings, texts: {}, smsSignKey: 'x' }), (e: any) => e.code === 'forbidden', who);
    await assert.rejects(call('notify.hookAuth', s, { key: g.settings.hookKey }), (e: any) => e.code === 'forbidden', who);
  }
  assert.equal(((await call('notify.settings.get', admin, {})) as any).meta.smsSignKey, false);
});
