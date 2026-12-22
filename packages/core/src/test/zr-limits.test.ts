// ZR's « Limites d'appels de l'API » (the owner's ZR account, 9 Dec 2026): 600 calls / 5 min per server IP, 200 / min
// per token, 120 / min for the parcel search, 10 / min for bulk. Pilotix keeps under them itself (zrgate.ts), so ZR never
// has to answer 429. The limits are made small and fast here so the test runs in seconds.
import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import { http } from '../couriers/util';
import { resetZrGate, shareZrGate, ZR_LIMITS, type ZrTake } from '../couriers/zrgate';

const real = globalThis.fetch;
const saved = JSON.parse(JSON.stringify(ZR_LIMITS));
beforeEach(() => resetZrGate());
afterEach(() => {
  globalThis.fetch = real;
  Object.assign(ZR_LIMITS.ip, saved.ip);
  Object.assign(ZR_LIMITS.token, saved.token);
  resetZrGate();
});

const ZR = 'https://api.zrexpress.app/api/v1/parcels/abc';
const ok = (headers: Record<string, string> = {}) => new Response('{"id":"x"}', { status: 200, headers: { 'content-type': 'application/json', ...headers } });

function fake(answer: (n: number) => Response) {
  const at: number[] = [];
  globalThis.fetch = (async () => {
    at.push(Date.now());
    return answer(at.length);
  }) as typeof fetch;
  return at;
}

test('the server never goes over its ZR limit, whoever calls (a burst, then an even pace)', async () => {
  // 20 a second, 5 at once
  Object.assign(ZR_LIMITS.ip, { n: 20, ms: 1000, burst: 5 });
  const at = fake(() => ok());
  const t0 = Date.now();
  await Promise.all(Array.from({ length: 25 }, () => http('ZR', ZR, { headers: { 'X-Api-Key': 'k' } })));
  assert.equal(at.length, 25);
  // 5 at once, the 20 others at 20 a second: about 1 s, never faster
  assert.ok(Date.now() - t0 >= 900, `too fast: ${Date.now() - t0} ms`);
  for (let i = 0; i + 10 < at.length; i++) assert.ok(at[i + 10] - at[i] >= 200, 'never 11 calls in 0.2 s after the burst');
});

test('two shops (two tokens) share the server’s limit', async () => {
  Object.assign(ZR_LIMITS.ip, { n: 10, ms: 1000, burst: 2 });
  const at = fake(() => ok());
  const t0 = Date.now();
  await Promise.all([...Array(6)].map((_, i) => http('ZR', ZR, { headers: { 'X-Api-Key': i % 2 ? 'shop-a' : 'shop-b' } })));
  assert.equal(at.length, 6);
  assert.ok(Date.now() - t0 >= 350, 'the 4 after the burst wait their turn');
});

test('ZR answers 429 with Retry-After: everybody waits, a person’s action is tried once more, a background read stops', async () => {
  const at = fake((n) => (n === 1 ? new Response('{"detail":"Too Many Requests"}', { status: 429, headers: { 'retry-after': '1', 'content-type': 'application/json' } }) : ok()));
  const t0 = Date.now();
  const r = await http('ZR', ZR, { headers: { 'X-Api-Key': 'k' } });
  assert.equal(r.id, 'x');
  assert.equal(at.length, 2);
  assert.ok(at[1] - at[0] >= 950, `waited the Retry-After: ${at[1] - at[0]} ms`);
  assert.ok(Date.now() - t0 < 5000);

  resetZrGate();
  fake(() => new Response('{"detail":"Too Many Requests"}', { status: 429, headers: { 'retry-after': '1', 'content-type': 'application/json' } }));
  await assert.rejects(http('ZR', ZR, { headers: { 'X-Api-Key': 'k' }, low: true }), (e: any) => e.status === 429 && !e.ourWait);
  // …and the next call (anybody's) waits the pause instead of hitting ZR again at once
  const at2 = fake(() => ok());
  const t1 = Date.now();
  await http('ZR', ZR, { headers: { 'X-Api-Key': 'k' } });
  assert.equal(at2.length, 1);
  assert.ok(Date.now() - t1 >= 900, 'waited ZR’s pause');
});

test('ZR says its window is used up (RateLimit-Remaining 0): nobody calls before its RateLimit-Reset', async () => {
  const at = fake((n) => (n === 1 ? ok({ 'ratelimit-remaining': '0', 'ratelimit-reset': '1' }) : ok()));
  await http('ZR', ZR, { headers: { 'X-Api-Key': 'k' } });
  await http('ZR', ZR, { headers: { 'X-Api-Key': 'k' } });
  assert.equal(at.length, 2);
  assert.ok(at[1] - at[0] >= 950, `waited the reset: ${at[1] - at[0]} ms`);
});

test('background reads leave a reserve for the people working', async () => {
  // 40 at once (the reserve is 15): background reads take 25, a person still gets through at once
  Object.assign(ZR_LIMITS.ip, { n: 1, ms: 60_000, burst: 40 });
  const at = fake(() => ok());
  for (let i = 0; i < 25; i++) await http('ZR', ZR, { headers: { 'X-Api-Key': 'k' }, low: true });
  assert.equal(at.length, 25);
  const t0 = Date.now();
  await http('ZR', ZR, { headers: { 'X-Api-Key': 'k' } });
  assert.ok(Date.now() - t0 < 300, 'the person did not wait');
});

test('other companies are not slowed down by ZR’s limits', async () => {
  Object.assign(ZR_LIMITS.ip, { n: 1, ms: 60_000, burst: 1 });
  const at = fake(() => ok());
  const t0 = Date.now();
  for (let i = 0; i < 5; i++) await http('NOEST', 'https://app.noest-dz.com/api/x');
  assert.equal(at.length, 5);
  assert.ok(Date.now() - t0 < 500);
});

test('S-11e1: with two processes the turns come from the shared buckets, ZR’s pauses are told to both', async () => {
  const takes: { t: ZrTake[]; low: boolean }[] = [];
  const pauses: [string, number][] = [];
  let answers: (number | null)[] = [40, 0];
  shareZrGate({
    take: async (t, low) => (takes.push({ t, low }), answers.length ? answers.shift()! : 0),
    pause: (k, ms) => void pauses.push([k, ms]),
  });
  const at = fake((n) => (n === 1 ? ok({ 'ratelimit-remaining': '0', 'ratelimit-reset': '0' }) : n === 2 ? ok({ 'ratelimit-remaining': '10', 'ratelimit-reset': '0' }) : ok()));
  const t0 = Date.now();
  await http('ZR', ZR, { headers: { 'X-Api-Key': 'k' } });
  assert.ok(Date.now() - t0 >= 38, 'waited what the shared buckets said');
  assert.equal(takes.length, 2, 'asked again after the wait');
  assert.deepEqual(takes[0].t.map((x) => [x.key, x.need]), [['ip', 1], ['token:k', 1]]);
  assert.equal(takes[0].t[0].rate, ZR_LIMITS.ip.n / ZR_LIMITS.ip.ms);
  await http('ZR', ZR, { headers: { 'X-Api-Key': 'k' }, low: true });
  // a background read keeps the reserve (15) in the server's bucket only
  assert.deepEqual([takes[2].low, takes[2].t.map((x) => x.need)], [true, [16, 1]]);
  assert.deepEqual(pauses, [['all', 0], ['low', 0]]);
  // the shared buckets not reachable (null, or an error): this process's own, the call still goes
  answers = [null];
  await http('ZR', ZR, { headers: { 'X-Api-Key': 'k' } });
  shareZrGate({ take: () => Promise.reject(new Error('Redis away')), pause: () => undefined });
  await http('ZR', ZR, { headers: { 'X-Api-Key': 'k' } });
  assert.equal(at.length, 4);
  // …on half of each limit (the other process does the same): 4 at once and 20 a second become 2 and 10
  resetZrGate();
  shareZrGate({ take: async () => null, pause: () => undefined });
  Object.assign(ZR_LIMITS.ip, { n: 20, ms: 1000, burst: 4 });
  const t1 = Date.now();
  await Promise.all([...Array(7)].map(() => http('ZR', ZR, { headers: { 'X-Api-Key': 'k' } })));
  assert.ok(Date.now() - t1 >= 450, `2 at once, 5 at 10 a second: ${Date.now() - t1} ms`);
});
