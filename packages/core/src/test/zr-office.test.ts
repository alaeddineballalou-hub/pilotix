// The ZR office holding a parcel, in the opened alert (the owner, 2 Dec 2026: « when alerting it should give me the
// number of the ZR office where it is, to call them », his choice 1): its last office, else its livreur's, else its stop
// desk; the name and phones from ZR's bureaus list (« Nos Bureaux »), in our format, each once.
import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import type { CourierCompany } from '../couriers/types';
import { hubPhones, zr } from '../couriers/zr';

const real = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = real;
});

let n = 0;
/** a company of its own each time: ZR's bureaus list is kept an hour per company */
const company = () => ({ id: 1, name: 'ZR', kind: 'zr', secret: { api_key: 'k', tenant: 't' }, settings: {}, statusMap: {}, shop: { name: 'Test', fromWilayaId: 16, fromWilaya: 'Alger' }, cacheKey: `office-test-${++n}` }) as CourierCompany;
const json = (x: unknown, status = 200) => new Response(JSON.stringify(x), { status, headers: { 'Content-Type': 'application/json' } });
/** ZR's own bureaus (as « Nos Bureaux » shows them, 2 Dec 2026) */
const BUREAUS = [
  { id: 'h-blida', name: 'Hub Blida 09 مكتب البليدة', isPickupPoint: true, phone: '+213656935847' },
  { id: 'h-adrar', name: 'Hub Adrar 01 مكتب أدرار', isPickupPoint: true, phone: '+213661110053, +213661110053' },
  { id: 'h-oran', name: 'Hub Canastel 31', isPickupPoint: true, phone: { number1: '+213770601317', number2: '0770 60 13 18' } },
  { id: 'h-tri', name: 'Centre de tri Blida', isPickupPoint: false, phone: null },
];
/** ZR's API: the parcel, its (empty) history and SMS, and its bureaus list (or a failure) */
function fakeZr(parcel: any, o: { hubsDown?: boolean; hubsSlow?: number } = {}) {
  const seen: string[] = [];
  globalThis.fetch = (async (u: string, init: any = {}) => {
    const path = String(u).replace(/^.*\/api\/v1/, '');
    seen.push(`${init.method ?? 'GET'} ${path}`);
    if (path === '/hubs/search') {
      if (o.hubsSlow) await new Promise((r) => setTimeout(r, o.hubsSlow));
      return o.hubsDown ? json({ title: 'Server error' }, 500) : json({ items: BUREAUS, hasNext: false });
    }
    if (/\/(state|sms)-history$/.test(path)) return json([]);
    if (path.startsWith('/parcels/')) return json({ id: 'p1', trackingNumber: '16-OFFICE-ZR', state: { name: 'en_livraison', description: 'En livraison' }, ...parcel });
    return json({}, 404);
  }) as typeof fetch;
  return seen;
}
const info = (c: CourierCompany, office = true) => zr.parcel!(c, { id: 1, tracking: '16-OFFICE-ZR', extId: 'p1' }, { office });

test('ZR’s phones in our format, each once: a text with two numbers, { number1, number2 }, a list', () => {
  assert.deepEqual(hubPhones('+213770386357, +213770386205'), ['0770386357', '0770386205']);
  assert.deepEqual(hubPhones('+213661110053, +213661110053'), ['0661110053'], 'ZR often writes the same number twice');
  assert.deepEqual(hubPhones({ number1: '+213770601317', number2: '0770 60 13 18' }), ['0770601317', '0770601318']);
  assert.deepEqual(hubPhones(['+213656935847']), ['0656935847']);
  assert.deepEqual(hubPhones(null), []);
  assert.deepEqual(hubPhones('n/a'), []);
  // two numbers with only a space, a dash, « et » or a line between them; spaces and dots inside a number; landlines
  assert.deepEqual(hubPhones('+213770386357 +213770386205'), ['0770386357', '0770386205']);
  assert.deepEqual(hubPhones('0770 38 63 57 - 0770.38.62.05'), ['0770386357', '0770386205']);
  assert.deepEqual(hubPhones('0661110053 et 0550372615\n+213 21 23 45 67'), ['0661110053', '0550372615', '021234567']);
  assert.deepEqual(hubPhones('+2130770386357'), ['0770386357'], 'the 0 kept after +213');
});

test('the office where the parcel is now: its name and phones from « Nos Bureaux »', async () => {
  fakeZr({ lastLocationHubId: 'h-blida', deliveryPerson: { firstName: 'Samir', lastName: 'B.', phone: { number1: '+213770000000' }, hub: { id: 'h-adrar', name: 'Hub Adrar 01' } } });
  const r = await info(company());
  assert.deepEqual(r.office, { name: 'Hub Blida 09 مكتب البليدة', phones: ['0656935847'], hubId: 'h-blida' });
  assert.equal(r.livreur?.name, 'Samir B.', 'the livreur stays as before');
  // his number in our format too (the owner, 2 Dec 2026: « add livreur phone number on all screen »)
  assert.equal(r.livreur?.phone, '0770000000');
});

test('its last place a sorting centre without a phone (in ZR’s list): its livreur’s office with its number; else its stop desk', async () => {
  fakeZr({ lastLocationHubId: 'h-tri', deliveryPerson: { firstName: 'Samir', hub: { id: 'h-oran', name: 'Hub Canastel 31' } } });
  assert.deepEqual((await info(company())).office, { name: 'Hub Canastel 31', phones: ['0770601317', '0770601318'], hubId: 'h-oran' });
  fakeZr({ deliveryAddress: { hubId: 'h-adrar', hubName: 'Stopdesk Adrar' } });
  assert.deepEqual((await info(company())).office, { name: 'Hub Adrar 01 مكتب أدرار', phones: ['0661110053'], hubId: 'h-adrar' });
});

test('« Nos Bureaux » out of reach: the office’s name alone, the parcel still read; no office known: none', async () => {
  fakeZr({ lastLocationHubId: 'h-unknown', deliveryPerson: { firstName: 'Samir', hub: { id: 'h-oran', name: 'Hub Canastel 31' } } }, { hubsDown: true });
  const r = await info(company());
  assert.deepEqual(r.office, { name: 'Hub Canastel 31', phones: [], hubId: 'h-oran' });
  assert.equal(r.state, 'En livraison');
  fakeZr({});
  assert.equal((await info(company())).office, null);
});

test('ZR’s bureaus list is read once an hour, not at each opened alert', async () => {
  const c = company();
  const seen = fakeZr({ lastLocationHubId: 'h-blida' });
  await info(c);
  await info(c);
  assert.equal(seen.filter((x) => x === 'POST /hubs/search').length, 1);
});

test('only when asked (the screens): a swap or the nightly checks never ask ZR’s bureaus list', async () => {
  const seen = fakeZr({ lastLocationHubId: 'h-blida' });
  const r = await info(company(), false);
  assert.equal(r.office, null);
  assert.equal(seen.filter((x) => x === 'POST /hubs/search').length, 0);
});

test('ZR’s bureaus list failing: asked again only a minute later; slow: the parcel’s panel waits 3 s at most', async () => {
  const c = company();
  const seen = fakeZr({ lastLocationHubId: 'h-blida', deliveryPerson: { firstName: 'Samir', hub: { id: 'h-blida', name: 'Hub Blida 09' } } }, { hubsDown: true });
  for (let i = 0; i < 3; i++) assert.deepEqual((await info(c)).office, { name: 'Hub Blida 09', phones: [], hubId: 'h-blida' });
  assert.equal(seen.filter((x) => x === 'POST /hubs/search').length, 1, 'one try, then a minute without asking');
  fakeZr({ lastLocationHubId: 'h-blida', deliveryPerson: { firstName: 'Samir', hub: { id: 'h-blida', name: 'Hub Blida 09' } } }, { hubsSlow: 5_000 });
  const t0 = Date.now();
  const slow = await info(company());
  assert.ok(Date.now() - t0 < 4_500, `waited ${Date.now() - t0} ms`);
  assert.deepEqual(slow.office, { name: 'Hub Blida 09', phones: [], hubId: 'h-blida' }, 'the name, while the list comes');
});

// PX2636 (the owner, 12 Dec 2026: « LIKE THIS »): « Modifier » locks the wilaya of a parcel ZR has locked, as ZR's own
// « Demande de modification » window does; a parcel not locked yet is changed directly, any wilaya
test('« Modifier »: the wilaya kept for a parcel ZR has locked (its own window locks it), free before pickup', async () => {
  fakeZr({ state: { name: 'Sortie en livraison', isLocked: true } });
  assert.equal((await info(company(), false)).sameWilayaOnly, true);
  fakeZr({ state: { name: 'Prêt à expédier', isLocked: false } });
  assert.equal((await info(company(), false)).sameWilayaOnly, false);
});
