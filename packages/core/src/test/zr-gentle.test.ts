// ZR's parcel reads are rate limited (docs.zrexpress.app › « Webhooks vs Polling », read 9 Dec 2026). Pilotix read every
// parcel in one burst: ZR answered 429 « trop de demandes » and the whole round was thrown away (Doctor, 9 Dec 2026
// 08:01, 38 times). Now a pause between reads, and the parcels read before a lasting 429 are kept.
import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { setZrReadGap, zr } from '../couriers/zr';
import type { CourierCompany } from '../couriers/types';

const c = { id: 1, name: 'ZR', kind: 'zr', secret: { api_key: 'k', tenant: 't' }, settings: {}, statusMap: {}, shop: { name: 'S', fromWilayaId: 16, fromWilaya: 'Alger' } } as unknown as CourierCompany;
const real = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = real;
  setZrReadGap(300);
});
const items = [1, 2, 3, 4].map((n) => ({ id: n, tracking: `T-${n}`, extId: `p-${n}` }));

/** fake ZR: answers the first `ok` reads, then 429 (« retry after » almost nothing) for every read after */
function fakeZr(ok: number) {
  const at: number[] = [];
  globalThis.fetch = (async () => {
    at.push(Date.now());
    if (at.length > ok) return new Response('{"detail":"Too Many Requests"}', { status: 429, headers: { 'retry-after': '0.01', 'content-type': 'application/json' } });
    return new Response(JSON.stringify({ id: `p-${at.length}`, state: { name: 'En livraison', description: 'En livraison' } }), { status: 200, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
  return at;
}

test('a pause between two parcel reads at ZR', async () => {
  setZrReadGap(60);
  const at = fakeZr(99);
  const out = await zr.track!(c, items);
  assert.equal(out.length, 4);
  for (let i = 1; i < at.length; i++) assert.ok(at[i] - at[i - 1] >= 55, `gap ${at[i] - at[i - 1]} ms`);
});

test('ZR says « too many » after 2 parcels (and again after the wait): the 2 read are kept, not thrown away', async () => {
  setZrReadGap(0);
  fakeZr(2);
  const out = await zr.track!(c, items);
  assert.deepEqual(out.map((x: any) => x.id), [1, 2]);
  assert.ok(out.every((x: any) => x.status === 'En livraison'));
});

test('ZR says « too many » from the first read: said, as before (nothing to keep)', async () => {
  setZrReadGap(0);
  fakeZr(0);
  await assert.rejects(zr.track!(c, items), /trop de demandes/);
});
