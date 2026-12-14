// P1-07f: ZR's webhook calls are signed by Svix; the check refuses a wrong, missing or old signature.
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { test } from 'node:test';
import { svixSecretOk, svixSign, svixSigned, SVIX_TOLERANCE_S } from '../couriers/svix';

const SECRET = 'whsec_' + Buffer.from('0123456789abcdef0123456789abcdef').toString('base64');
const raw = '{"type":"parcel.state.updated","data":{"trackingNumber":"ZR-1"}}';
const now = 1_765_000_000_000;
const ts = String(Math.floor(now / 1000));

test('svix: a signature made the way Svix documents it is accepted (checked against node:crypto)', async () => {
  // Svix: base64(HMAC-SHA256(base64-decoded secret, `${id}.${timestamp}.${body}`)), sent as `v1,<sig>`
  const want = createHmac('sha256', Buffer.from(SECRET.slice(6), 'base64')).update(`msg_1.${ts}.${raw}`).digest('base64');
  assert.equal(await svixSign(SECRET, 'msg_1', ts, raw), `v1,${want}`);
  assert.equal(await svixSigned(SECRET, { id: 'msg_1', timestamp: ts, signature: `v1,${want}`, raw }, now), true);
  // several signatures (a secret being changed): one right v1 is enough
  assert.equal(await svixSigned(SECRET, { id: 'msg_1', timestamp: ts, signature: `v1,AAAA v1,${want}`, raw }, now), true);
});

test('svix: wrong signature, changed body, other id, missing call, old or future timestamp, all refused', async () => {
  const sig = await svixSign(SECRET, 'msg_1', ts, raw);
  const ok = { id: 'msg_1', timestamp: ts, signature: sig, raw };
  assert.equal(await svixSigned(SECRET, { ...ok, signature: 'v1,' + Buffer.from('nope').toString('base64') }, now), false);
  assert.equal(await svixSigned(SECRET, { ...ok, signature: sig.replace('v1,', 'v2,') }, now), false);
  assert.equal(await svixSigned(SECRET, { ...ok, raw: raw.replace('ZR-1', 'ZR-2') }, now), false);
  assert.equal(await svixSigned(SECRET, { ...ok, id: 'msg_2' }, now), false);
  assert.equal(await svixSigned(SECRET, null, now), false);
  assert.equal(await svixSigned(SECRET, { ...ok, timestamp: 'abc' }, now), false);
  // a recorded call played again later (or a clock far ahead) is refused; within the tolerance it passes
  assert.equal(await svixSigned(SECRET, ok, now + (SVIX_TOLERANCE_S + 1) * 1000), false);
  assert.equal(await svixSigned(SECRET, ok, now - (SVIX_TOLERANCE_S + 1) * 1000), false);
  assert.equal(await svixSigned(SECRET, ok, now + (SVIX_TOLERANCE_S - 1) * 1000), true);
  // another secret
  assert.equal(await svixSigned('whsec_' + Buffer.from('another-secret-another-secret!!').toString('base64'), ok, now), false);
});

test('svix: only a whsec_ secret counts as one', () => {
  assert.equal(svixSecretOk(SECRET), true);
  for (const s of ['', 'whsec_', 'whsec_short', SECRET.slice(6), 'whsec_ab cd==efghijklmnopqrstu', null, undefined, 42, { key: SECRET }]) assert.equal(svixSecretOk(s), false, String(s));
});
