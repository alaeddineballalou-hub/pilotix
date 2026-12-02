// C-06f2b2b2b2b1: the limits of Notifications (a case's text, the tester's reference, Réglages' WhatsApp id and SMS
// gateway) and Community Manager (reply / private message, the tester's comment and name, tone, notes, banned words)
// live once in `@pilotix/shared › NOTIFY_LIMITS` / `CM_LIMITS`; the server schemas (notify.ts, cm.ts) and the pages
// (notify/index, cm/index) read them. Same limits as before the move.
import test from 'node:test';
import assert from 'node:assert/strict';
import { CM_LIMITS, NOTIFY_LIMITS } from '@pilotix/shared';
import { notifyProcs, NOTIFY_KINDS } from '../modules/notify';
import { cmProcs } from '../modules/cm';

const s = (n: number) => 'a'.repeat(n);
const d = (n: number) => '1'.repeat(n);

test('NOTIFY_LIMITS and CM_LIMITS keep the limits the server always had', () => {
  assert.deepEqual(JSON.parse(JSON.stringify(NOTIFY_LIMITS)), {
    textMax: 700,
    refMax: 40,
    wabaIdMax: 40,
    smsUrlMax: 300,
    smsUserMax: 120,
    smsSecretMax: 500,
  });
  assert.deepEqual(JSON.parse(JSON.stringify(CM_LIMITS)), {
    replyMax: 1000,
    testBodyMax: 1500,
    testNameMax: 80,
    toneMax: 400,
    notesMax: 4000,
    bannedMax: 2000,
  });
});

test('notify.settings.save: a text, the WhatsApp id and the SMS gateway stop at their limit', () => {
  const L = NOTIFY_LIMITS;
  const cases = Object.fromEntries(NOTIFY_KINDS.map((k) => [k, false]));
  const base = { enabled: false, lang: 'fr', cases, texts: {}, whatsapp: false, sms: 'off', smsProvider: 'android', smsUrl: '', smsUser: '', quietFrom: 22, quietTo: 8, wabaId: '' };
  const ok = (over: object) => notifyProcs['notify.settings.save'].input.safeParse({ ...base, ...over }).success;
  assert.equal(ok({}), true);
  const tx = (n: number) => ok({ texts: { created: { fr: s(n) } } });
  assert.deepEqual([tx(L.textMax), tx(L.textMax + 1)], [true, false]);
  assert.deepEqual([ok({ wabaId: d(L.wabaIdMax) }), ok({ wabaId: d(L.wabaIdMax + 1) })], [true, false]);
  for (const [k, max] of [['smsUrl', L.smsUrlMax], ['smsUser', L.smsUserMax], ['smsSecret', L.smsSecretMax]] as const) {
    assert.equal(ok({ [k]: s(max) }), true, `${k} at ${max}`);
    assert.equal(ok({ [k]: s(max + 1) }), false, `${k} at ${max + 1}`);
  }
});

test('notify.preview and notify.test: the text and the order reference stop at their limit', () => {
  const L = NOTIFY_LIMITS;
  const pv = (over: object) => notifyProcs['notify.preview'].input.safeParse({ kind: 'created', ...over }).success;
  assert.deepEqual([pv({ text: s(L.textMax) }), pv({ text: s(L.textMax + 1) })], [true, false]);
  assert.deepEqual([pv({ ref: s(L.refMax) }), pv({ ref: s(L.refMax + 1) })], [true, false]);
  const te = (ref: string) => notifyProcs['notify.test'].input.safeParse({ phone: '0661234518', kind: 'created', ref }).success;
  assert.deepEqual([te(s(L.refMax)), te(s(L.refMax + 1))], [true, false]);
});

test('cm.reply, cm.private, cm.test and cm.settings.save stop at their limit', () => {
  const L = CM_LIMITS;
  for (const p of ['cm.reply', 'cm.private'] as const) {
    const ok = (body: string) => cmProcs[p].input.safeParse({ id: 1, body }).success;
    assert.deepEqual([ok(s(L.replyMax)), ok(s(L.replyMax + 1))], [true, false], p);
  }
  const tt = (over: object) => cmProcs['cm.test'].input.safeParse({ body: 'salam', ...over }).success;
  assert.deepEqual([tt({ body: s(L.testBodyMax) }), tt({ body: s(L.testBodyMax + 1) })], [true, false]);
  assert.deepEqual([tt({ authorName: s(L.testNameMax) }), tt({ authorName: s(L.testNameMax + 1) })], [true, false]);
  const base = { enabled: false, replyPublic: false, showPrice: false, sendPrivate: false, hideSpam: false, hidePhones: false, delaySec: 0, nightReplies: false, tone: '', notes: '', banned: '', channels: { facebook: false, instagram: false, tiktok: false } };
  const ok = (over: object) => cmProcs['cm.settings.save'].input.safeParse({ ...base, ...over }).success;
  assert.equal(ok({}), true);
  for (const [k, max] of [['tone', L.toneMax], ['notes', L.notesMax], ['banned', L.bannedMax]] as const) {
    assert.equal(ok({ [k]: s(max) }), true, `${k} at ${max}`);
    assert.equal(ok({ [k]: s(max + 1) }), false, `${k} at ${max + 1}`);
  }
});
