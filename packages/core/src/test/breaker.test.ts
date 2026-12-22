// S-14a: a courier that is down is not called for 2 minutes, then one test call decides (breaker.ts, couriers/util › http).
// The courier is a fake one that fails, then recovers; the clock is moved by hand.
import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import { BREAKER, breakerAsk, breakerClock, type BreakerEvent, noAnswer, onBreaker, resetBreakers, sameError } from '../breaker';
import { ADAPTERS } from '../couriers/adapters';
import type { CourierCompany, Parcel, TrackItem } from '../couriers/types';
import { http } from '../couriers/util';
import { setLateWait } from '../couriers/zr';
import { resetZrGate } from '../couriers/zrgate';

const real = globalThis.fetch;
const T0 = Date.parse('2026-12-22T13:29:30Z');
let now = T0;
beforeEach(() => {
  now = T0;
  breakerClock.now = () => now;
  resetBreakers();
  resetZrGate();
});
afterEach(() => {
  globalThis.fetch = real;
  breakerClock.now = () => Date.now();
  resetBreakers();
  resetZrGate();
  onBreaker(null);
  setLateWait(3000);
});

const json = (status: number, body: unknown = { id: 'x' }) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const cut = () => {
  throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } });
};
/** a fake courier: `answer` gets the call's number (1…) and its address */
function fake(answer: (n: number, url: string, method: string) => Response | Promise<Response>) {
  const calls: string[] = [];
  globalThis.fetch = (async (u: any, i: any) => {
    calls.push(`${i?.method ?? 'GET'} ${new URL(String(u)).pathname}`);
    return answer(calls.length, String(u), i?.method ?? 'GET');
  }) as typeof fetch;
  return calls;
}
const A = 'https://api.courier-a.com/v1/parcels';
const B = 'https://api.courier-b.com/v1/parcels';
const ask = (url = A, who = 'Rapide') => http(who, url).then(() => null, (e: any) => e);
const failTimes = async (n: number, url = A) => {
  for (let i = 0; i < n; i++) await ask(url);
};

test('down: 5 calls without an answer, then no call for 2 minutes, said with the time of the next try', async () => {
  const calls = fake(cut);
  for (let i = 0; i < 5; i++) {
    const e = await ask();
    assert.equal(e.status, 502);
    assert.ok(!e.notAsked);
    now += 1000;
  }
  const e = await ask();
  assert.equal(calls.length, 5, 'the 6th call never left');
  assert.equal(e.notAsked, true);
  assert.equal(e.status, 429);
  // opened at 14:29:34 Algiers + 2 min, rounded up
  assert.equal(e.message, 'Rapide ne répond pas, nouvel essai à 14:32');
  // another shop with the same company: the same stop; another company: not touched
  assert.equal((await ask(A, 'Rapide 2')).message, 'Rapide 2 ne répond pas, nouvel essai à 14:32');
  await ask(B);
  assert.equal(calls.length, 6);
});

test('after 2 minutes one test call only; answered: everything goes on', async () => {
  fake(cut);
  await failTimes(5);
  now += BREAKER.openMs - 1;
  assert.equal((await ask()).notAsked, true);
  now += 1;
  let answer!: (r: Response) => void;
  const calls = fake((n) => (n === 1 ? new Promise<Response>((r) => (answer = r)) : json(200)));
  const first = ask();
  await new Promise((r) => setTimeout(r, 5));
  const second = await ask();
  assert.equal(second.message, 'Rapide ne répond pas, nouvel essai en cours');
  assert.equal(calls.length, 1);
  answer(json(200));
  assert.equal(await first, null);
  assert.equal(await ask(), null);
  assert.equal(calls.length, 2);
});

test('the test call fails: 2 more minutes at once, not 5 more calls', async () => {
  fake(() => json(503));
  await failTimes(5);
  now += BREAKER.openMs;
  const calls = fake(() => json(503));
  assert.ok(!(await ask()).notAsked);
  assert.equal((await ask()).notAsked, true);
  assert.equal(calls.length, 1);
  now += BREAKER.openMs;
  fake(() => json(200));
  assert.equal(await ask(), null);
});

test('refused keys, a parcel not found, a plain 500 are answers: never a stop, and they start the count again', async () => {
  for (const s of [401, 403, 404, 422, 500]) {
    resetBreakers();
    const calls = fake(() => json(s, { message: 'non' }));
    await failTimes(12);
    assert.equal(calls.length, 12, `${s}`);
  }
  resetBreakers();
  const calls = fake((n) => (n % 5 === 0 ? json(404) : json(502)));
  await failTimes(20);
  assert.equal(calls.length, 20, 'a company half down is still called');
});

test('failures spread over a long time never stop the calls', async () => {
  const calls = fake(cut);
  for (let i = 0; i < 12; i++) {
    await ask();
    now += BREAKER.windowMs / 4 + 1;
  }
  assert.equal(calls.length, 12);
});

test('a call that left before the stop decides nothing when it fails, and reopens the calls when it is answered', () => {
  const late = breakerAsk('s') as any;
  const late2 = breakerAsk('s') as any;
  for (let i = 0; i < BREAKER.fails; i++) (breakerAsk('s') as any).fail();
  now += BREAKER.openMs - 1000;
  late.fail();
  now += 1000;
  const probe = breakerAsk('s') as any;
  assert.ok(!probe.stopped, 'the late failure did not push the next try back');
  // the test call not made after all (its ZR turn did not come): the next one is the test call
  probe.release();
  assert.ok(!(breakerAsk('s') as any).stopped);
  late2.ok();
  assert.ok(!(breakerAsk('s') as any).stopped);
  assert.ok(!(breakerAsk('s') as any).stopped);
});

// ------------------------------------------------------------------------------------------------------------ ZR
const zrCo = (id: number): CourierCompany => ({ id, name: 'ZR', kind: 'zr', secret: { api_key: `k${id}`, tenant: 't' }, settings: {}, statusMap: {}, shop: { name: 'S', fromWilayaId: 16, fromWilaya: 'Alger' }, cacheKey: `breaker-zr-${id}` }) as CourierCompany;
const items = (n: number): TrackItem[] => Array.from({ length: n }, (_, i) => ({ id: i + 1, tracking: `T${i + 1}`, extId: `p-${i + 1}` }));

test('ZR down in the middle of a sync: what was read is kept, the rest waits for the next one', async () => {
  const calls = fake((n) => (n <= 3 ? json(200, { id: 'x', state: { name: 'en_livraison', description: 'En livraison' } }) : cut()));
  const list = items(50);
  const out = await ADAPTERS.zr.track(zrCo(1), list);
  assert.equal(calls.length, 8, '3 read, 5 failures, then no call');
  assert.equal(out.filter((x: any) => !x.error).length, 3);
  assert.equal(out.length, 8);
  assert.equal(list.filter((x) => x.unread).length, 42);
  // ZR already known to be down: the sync says it, without a call
  await assert.rejects(ADAPTERS.zr.track(zrCo(1), items(3)), /ZR ne répond pas, nouvel essai à/);
  assert.equal(calls.length, 8);
});

// the companies read parcel by parcel (some try a list first: `first` calls before the first parcel is read)
const KEYS = { api_key: 'k', api_secret: 's', token: 't', key: 'k', id: 'i', api_token: 't', api_id: 'i', user_guid: 'g', store_id: '1' };
const co = (kind: string, settings: Record<string, unknown> = {}) => ({ ...zrCo(2), kind, name: kind, secret: KEYS, settings: { store_id: '1', base_url: `https://api.${kind}-test.com`, ...settings }, cacheKey: `breaker-${kind}` }) as unknown as CourierCompany;
const CUSTOM = { track: { method: 'GET', path: '/t/{tracking}', status_path: 'status' } };

test('Near and Maystro down in the middle of a sync: what was read is kept too', async () => {
  for (const kind of ['near', 'maystro'] as const) {
    resetBreakers();
    let up = true;
    const calls = fake(() => (up ? json(200, { current_status: 'en livraison', status: 31, updated_at: '2026-12-22' }) : cut()));
    // how many calls one parcel takes here, then the same company cut after its first parcel
    assert.equal((await ADAPTERS[kind].track(co(kind), items(1))).length, 1, kind);
    const perRead = calls.length;
    const answered = globalThis.fetch;
    globalThis.fetch = ((u: any, i: any) => {
      up = calls.length < 2 * perRead;
      return answered(u, i);
    }) as typeof fetch;
    const list = items(30);
    const out = await ADAPTERS[kind].track(co(kind), list);
    assert.equal(out.filter((x: any) => !x.error).length, 1, `${kind}: the parcel read is kept`);
    assert.equal(calls.length, 2 * perRead + BREAKER.fails, `${kind}: no call after the 5th failure`);
    assert.equal(list.filter((x) => x.unread).length, 30 - out.length, kind);
  }
});

test('every company known to be down: its sync says it, never a silent « nothing new », and makes no call', async () => {
  for (const kind of ['zr', 'near', 'maystro', 'zimou', 'ecom', 'elogistia', 'ecotrack', 'custom', 'yalidine', 'noest', 'zr_legacy', 'mdm'] as const) {
    const c = co(kind, kind === 'custom' ? CUSTOM : {});
    resetBreakers();
    const hosts = new Set<string>();
    fake((_n, u) => {
      hosts.add(new URL(u).host);
      return cut();
    });
    await ADAPTERS[kind].track(c, items(1)).catch(() => null);
    assert.ok(hosts.size >= 1, `${kind} was asked`);
    for (const h of hosts) for (let i = 0; i < 5; i++) (breakerAsk(h) as any).fail?.();
    const calls = fake(cut);
    await assert.rejects(ADAPTERS[kind].track(c, items(2)), /ne répond pas, nouvel essai à/, kind);
    assert.equal(calls.length, 0, kind);
  }
});

test('one shop’s key with a letter HTTP refuses: only that shop fails, the others go on (real fetch, nothing sent)', async () => {
  // (publicFetch's own way out of the server: the header is refused before any connection)
  for (let i = 0; i < 12; i++) {
    const e = await http('ZR', 'https://api.zrexpress.app/api/v1/x', { headers: { 'X-Api-Key': 'k\u200b' } }).then(() => null, (x: any) => x);
    assert.ok(e && !e.notAsked, `try ${i + 1}: ${e?.message}`);
  }
  assert.ok(!(breakerAsk('api.zrexpress.app') as any).stopped);
  assert.equal(noAnswer(Object.assign(new TypeError('Invalid character in header content'), { code: 'ERR_INVALID_CHAR' })), false);
  assert.equal(noAnswer(Object.assign(new Error('timeout'), { name: 'TimeoutError' })), true);
  assert.equal(noAnswer(Object.assign(new Error('x'), { code: 'ENOTFOUND' })), true);
});

test('the same company down at two times is one refusal in the history, another reason is a new one', () => {
  assert.ok(sameError('ZR ne répond pas, nouvel essai à 14:32', 'ZR ne répond pas, nouvel essai à 14:40'));
  assert.ok(!sameError('ZR : commune inconnue', 'ZR ne répond pas, nouvel essai à 14:40'));
  assert.ok(!sameError(null, 'ZR ne répond pas, nouvel essai à 14:40'));
});

const parcel = (retry: boolean): Parcel =>
  ({ id: 1, ref: 'PX77', customer_name: 'A B', phone: '0550000000', phone2: null, wilaya_id: 16, wilaya: 'Alger', wilaya_ar: null, commune: 'Alger Centre', address: 'x', is_stopdesk: false, stopdesk_ext_id: null, stopdesk_name: null, stopdesk_commune: null, stopdesk_wilaya_id: null, total: 1000, subtotal: 1000, delivery_fee: 0, products: '1 × P', items: [], pieces: 1, weight: 1, delivery_note: '', is_exchange: false, tracking: null, ext_id: null, retry }) as unknown as Parcel;

test('a parcel sent again while ZR is down is never made twice: the look-up not done stops the sending', async () => {
  fake(cut);
  await failTimes(5, 'https://api.zrexpress.app/api/v1/x');
  now += BREAKER.openMs;
  // the test call is on its way (another shop's): the look-up is stopped; then ZR is back before the parcel would leave
  const probe = breakerAsk('api.zrexpress.app') as any;
  const calls = fake(() => json(200, { items: [] }));
  const sent = ADAPTERS.zr.create(zrCo(3), parcel(true), {} as any);
  probe.ok();
  await assert.rejects(sent, (e: any) => e.notAsked === true && e.status === 429);
  assert.equal(calls.length, 0, 'no POST /parcels without having looked first');
});

test('the 5th failure is the sending of a parcel ZR made anyway: it is still looked for, and found', async () => {
  setLateWait(0);
  const calls = fake((_n, u, m) => {
    const path = new URL(u).pathname.replace('/api/v1', '');
    if (path === '/parcels/search/global') return json(200, [{ id: 'zr-1', externalId: 'PX77', trackingNumber: 'ZR-77' }]);
    if (path === '/hubs/search') return json(200, { items: [{ id: 'h-1', name: 'Bureau', address: {} }], hasNext: false, totalPages: 1 });
    if (m === 'POST' && path === '/parcels') {
      // the other shops' calls fail at the same moment: this one is the 5th
      for (let i = 0; i < 4; i++) (breakerAsk('api.zrexpress.app') as any).fail();
      return cut();
    }
    return json(200, { id: 'cu-1' });
  });
  const r: any = await ADAPTERS.zr.create(zrCo(4), { ...parcel(false), is_stopdesk: true, stopdesk_ext_id: 'h-1' }, {} as any);
  assert.deepEqual([r.tracking, r.extId], ['ZR-77', 'zr-1']);
  assert.equal(calls.filter((x) => x === 'POST /api/v1/parcels').length, 1, 'made once');
  // the look-up alone does not open the calls to everybody
  assert.equal((await ask('https://api.zrexpress.app/api/v1/x', 'ZR')).notAsked, true);
});

test('S-14b: the Doctor is told each stop once, each test call that fails, and the service answering again', async () => {
  const seen: BreakerEvent[] = [];
  onBreaker((e) => void seen.push(e));
  fake(cut);
  await failTimes(4);
  assert.equal(seen.length, 0, 'trouble without a stop says nothing');
  await failTimes(3);
  const service = 'api.courier-a.com';
  assert.deepEqual(seen, [{ service, kind: 'open', at: T0, until: T0 + BREAKER.openMs }]);
  now += BREAKER.openMs;
  await ask();
  assert.deepEqual(seen[1], { service, kind: 'again', at: now, until: now + BREAKER.openMs });
  now += BREAKER.openMs;
  fake(() => json(200));
  await ask();
  await ask();
  assert.deepEqual(seen.slice(2), [{ service, kind: 'closed', at: now, until: null }]);
});

test('S-14b: a Doctor that fails never breaks a courier call', async () => {
  onBreaker(() => {
    throw new Error('boom');
  });
  fake(cut);
  await failTimes(5);
  assert.equal((await ask()).notAsked, true);
  now += BREAKER.openMs;
  fake(() => json(200));
  assert.equal(await ask(), null);
});
