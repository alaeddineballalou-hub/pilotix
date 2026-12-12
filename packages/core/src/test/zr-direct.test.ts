// ZR: a parcel not locked yet (not picked up) is changed directly; a locked one gets a modification request.
import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { setLateWait, zr } from '../couriers/zr';
import type { CourierCompany } from '../couriers/types';

const c = { id: 1, name: 'ZR', kind: 'zr', secret: { api_key: 'k', tenant: 't' }, settings: {}, statusMap: {}, shop: { name: 'S', fromWilayaId: 16, fromWilaya: 'Alger' } } as unknown as CourierCompany;
const item = { id: 7, tracking: '15-ABC-ZR', extId: 'p-1' };
const real = globalThis.fetch;
afterEach(() => (globalThis.fetch = real));

/** fake ZR: answers the parcel with this lock state and records every call */
function fakeZr(locked: boolean | undefined, refuseRequest = false) {
  const calls: string[] = [];
  globalThis.fetch = (async (u: string, o: any) => {
    const m = `${o?.method ?? 'GET'} ${String(u).replace(/^.*\/api\/v1/, '')}`;
    calls.push(m);
    const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { 'content-type': 'application/json' } });
    if (m === 'GET /parcels/p-1') return json({ id: 'p-1', state: locked === undefined ? { name: 'x' } : { name: 'x', isLocked: locked }, customer: { name: 'Ali' } });
    if (m === 'POST /parcel-modification-requests')
      return refuseRequest ? json({ detail: 'The parcel with the identifier p-1 is not in a locked state and can be modified directly.' }, 400) : json({ id: 'req-9' });
    return json({});
  }) as typeof fetch;
  return calls;
}

test('not locked: the amount is changed directly, applied at once', async () => {
  const calls = fakeZr(false);
  const r: any = await zr.change!(c, { item, kind: 'amount', amount: 3400 }, {} as any, null);
  assert.equal(r.approved, true);
  assert.equal(r.direct, true);
  assert.ok(calls.includes('PATCH /parcels/p-1/amount'));
  assert.ok(!calls.some((x) => x.includes('modification-requests')));
});

test('not locked: the phone is changed directly on the customer', async () => {
  const calls = fakeZr(false);
  const r: any = await zr.change!(c, { item, kind: 'phone', phone: '0555123456' }, {} as any, null);
  assert.equal(r.direct, true);
  assert.ok(calls.includes('PATCH /parcels/p-1/customer'));
});

test('locked: a modification request, waiting for ZR', async () => {
  const calls = fakeZr(true);
  const r: any = await zr.change!(c, { item, kind: 'amount', amount: 3400 }, {} as any, null);
  assert.equal(r.approved, null);
  assert.equal(r.extId, 'req-9');
  assert.ok(calls.includes('POST /parcel-modification-requests'));
});

test('lock state unknown and ZR says « modify directly »: done directly', async () => {
  const calls = fakeZr(undefined, true);
  const r: any = await zr.change!(c, { item, kind: 'amount', amount: 3400 }, {} as any, null);
  assert.equal(r.direct, true);
  assert.ok(calls.includes('PATCH /parcels/p-1/amount'));
});

// ---------------------------------------------------------------- leak 3: one order, never two parcels at ZR
const parcel = { id: 9, ref: 'BJ-1234', customer_name: 'Ali', phone: '0555123456', phone2: null, wilaya_id: 16, wilaya: 'Alger', wilaya_ar: '', commune: 'Hydra', address: 'x', is_stopdesk: false, stopdesk_ext_id: null, stopdesk_name: null, stopdesk_commune: null, stopdesk_wilaya_id: null, total: 3000, subtotal: 2600, delivery_fee: 400, products: '1 × X', items: [{ name: 'X', sku: null, price: 2600, qty: 1 }], pieces: 1, weight: 1, delivery_note: '', is_exchange: false, tracking: null, ext_id: null } as any;

test('sent again after a failed try: the parcel ZR already made for the order is taken back, not made twice', async () => {
  const calls: string[] = [];
  globalThis.fetch = (async (u: string, o: any) => {
    const m = `${o?.method ?? 'GET'} ${String(u).replace(/^.*\/api\/v1/, '')}`;
    calls.push(m);
    if (m.startsWith('GET /parcels/search/global')) return new Response(JSON.stringify([{ id: 'p-77', trackingNumber: '16-XYZ-ZR', externalId: 'BJ-1234' }]), { status: 200, headers: { 'content-type': 'application/json' } });
    return new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
  const r: any = await zr.create!(c, { ...parcel, retry: true }, {} as any);
  assert.deepEqual([r.tracking, r.extId], ['16-XYZ-ZR', 'p-77']);
  assert.ok(!calls.some((x) => x.startsWith('POST /parcels')), 'no second parcel');
});

test('ZR made the parcel but its number could not be read: kept with its id, never seen as refused', async () => {
  globalThis.fetch = (async (u: string, o: any) => {
    const m = `${o?.method ?? 'GET'} ${String(u).replace(/^.*\/api\/v1/, '')}`;
    if (m === 'POST /parcels') return new Response(JSON.stringify({ id: 'p-88' }), { status: 201, headers: { 'content-type': 'application/json' } });
    if (m === 'GET /parcels/p-88') return new Response('{"detail":"boom"}', { status: 500, headers: { 'content-type': 'application/json' } });
    if (m === 'POST /hubs/search') return new Response(JSON.stringify({ items: [{ id: 'h-1', name: 'Bureau', address: {} }], hasNext: false, totalPages: 1 }), { status: 200, headers: { 'content-type': 'application/json' } });
    return new Response('{"id":"cu-1"}', { status: 200, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
  const r: any = await zr.create!(c, { ...parcel, is_stopdesk: true, stopdesk_ext_id: 'h-1' }, {} as any).catch((e: Error) => ({ error: e.message }));
  assert.equal(r.extId, 'p-88', JSON.stringify(r));
});

test('ZR does not answer in time: Pilotix looks for the parcel at once, by itself, and keeps it (no « Renvoyer » needed)', async () => {
  setLateWait(0);
  const calls: string[] = [];
  globalThis.fetch = (async (u: string, o: any) => {
    const m = `${o?.method ?? 'GET'} ${String(u).replace(/^.*\/api\/v1/, '')}`;
    calls.push(m);
    if (m === 'POST /parcels') throw Object.assign(new Error('aborted'), { name: 'AbortError' });
    if (m.startsWith('GET /parcels/search/global')) return new Response(JSON.stringify([{ id: 'p-99', trackingNumber: '16-LATE-ZR', externalId: 'BJ-1234' }]), { status: 200, headers: { 'content-type': 'application/json' } });
    if (m === 'POST /hubs/search') return new Response(JSON.stringify({ items: [{ id: 'h-1', name: 'Bureau', address: {} }], hasNext: false, totalPages: 1 }), { status: 200, headers: { 'content-type': 'application/json' } });
    return new Response('{"id":"cu-1"}', { status: 200, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
  const r: any = await zr.create!(c, { ...parcel, is_stopdesk: true, stopdesk_ext_id: 'h-1' }, {} as any);
  assert.deepEqual([r.tracking, r.extId], ['16-LATE-ZR', 'p-99']);
  assert.equal(calls.filter((x) => x === 'POST /parcels').length, 1, 'made once');
});

test('ZR clearly refuses (wrong address…): no search, the refusal is shown', async () => {
  setLateWait(0);
  const calls: string[] = [];
  globalThis.fetch = (async (u: string, o: any) => {
    const m = `${o?.method ?? 'GET'} ${String(u).replace(/^.*\/api\/v1/, '')}`;
    calls.push(m);
    if (m === 'POST /parcels') return new Response('{"detail":"Adresse invalide"}', { status: 400, headers: { 'content-type': 'application/json' } });
    if (m === 'POST /hubs/search') return new Response(JSON.stringify({ items: [{ id: 'h-1', name: 'Bureau', address: {} }], hasNext: false, totalPages: 1 }), { status: 200, headers: { 'content-type': 'application/json' } });
    return new Response('{"id":"cu-1"}', { status: 200, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
  await assert.rejects(zr.create!(c, { ...parcel, is_stopdesk: true, stopdesk_ext_id: 'h-1' }, {} as any), /Adresse invalide/);
  assert.ok(!calls.some((x) => x.startsWith('GET /parcels/search')));
});

// ---------------------------------------------------------------- ZR says « not locked », its change says « locked »
// PX1312 (27 Nov 2026): out for delivery, « Commune erronée »; ZR's state said isLocked: false, so Pilotix changed it
// directly and ZR answered « … is in a locked state and cannot be modified ». A modification request instead.
function fakeLockedLiar() {
  const calls: string[] = [];
  const bodies: Record<string, any> = {};
  globalThis.fetch = (async (u: string, o: any) => {
    const m = `${o?.method ?? 'GET'} ${String(u).replace(/^.*\/api\/v1/, '')}`;
    calls.push(m);
    if (o?.body) bodies[m] = JSON.parse(o.body);
    const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { 'content-type': 'application/json' } });
    if (m === 'GET /parcels/p-1') return json({ id: 'p-1', state: { name: 'En livraison', isLocked: false }, customer: { name: 'Ali' }, deliveryAddress: { cityTerritoryId: 'w-52', districtTerritoryId: 'd-1', street: 'x' } });
    if (m.startsWith('PATCH /parcels/p-1/')) return json({ detail: 'The parcel with the identifier p-1 is in a locked state and cannot be modified' }, 400);
    if (m === 'POST /hubs/search') return json({ items: [{ id: 'h-1', name: 'Hub Beni Abbes 52', address: { cityTerritoryId: 'w-52', districtTerritoryId: 'd-2' } }], hasNext: false, totalPages: 1 });
    if (m === 'POST /parcel-modification-requests') return json({ id: 'req-9' });
    return json({});
  }) as typeof fetch;
  return { calls, bodies };
}

test('ZR says « not locked » but refuses the direct change as « locked »: a modification request, waiting for ZR', async () => {
  const { calls } = fakeLockedLiar();
  const r: any = await zr.change!(c, { item, kind: 'amount', amount: 3400 }, {} as any, null);
  assert.equal(r.approved, null);
  assert.equal(r.extId, 'req-9');
  assert.ok(!r.direct, 'not shown as « Modifié directement »');
  assert.deepEqual(calls, ['GET /parcels/p-1', 'PATCH /parcels/p-1/amount', 'POST /parcel-modification-requests']);
});

test('the same for Domicile → Stop desk: the request carries the stop desk (pickup-point) and its hub', async () => {
  const { calls, bodies } = fakeLockedLiar();
  const r: any = await zr.change!(c, { item, kind: 'delivery', stopdesk: true, hubExtId: 'h-1', wilayaId: 52, commune: 'Beni-Abbes' }, {} as any, parcel);
  assert.equal(r.approved, null);
  assert.equal(r.extId, 'req-9');
  assert.ok(calls.includes('PATCH /parcels/p-1/deliveryAddress'));
  const req = bodies['POST /parcel-modification-requests'];
  assert.equal(req.deliveryType, 'pickup-point');
  assert.equal(req.hubId, 'h-1');
  assert.equal(req.parcelId, 'p-1');
  // ZR's own site sends no address with a stop desk: with one, ZR refuses (PX2167, 8 Dec 2026)
  assert.ok(!('deliveryAddress' in req), JSON.stringify(req));
});

test('another refusal of the direct change is shown as it is (no request sent)', async () => {
  const calls: string[] = [];
  globalThis.fetch = (async (u: string, o: any) => {
    const m = `${o?.method ?? 'GET'} ${String(u).replace(/^.*\/api\/v1/, '')}`;
    calls.push(m);
    const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { 'content-type': 'application/json' } });
    if (m === 'GET /parcels/p-1') return json({ id: 'p-1', state: { name: 'x', isLocked: false }, customer: { name: 'Ali' } });
    if (m === 'PATCH /parcels/p-1/amount') return json({ detail: 'Amount must be positive' }, 400);
    return json({});
  }) as typeof fetch;
  await assert.rejects(zr.change!(c, { item, kind: 'amount', amount: 3400 }, {} as any, null), /Amount must be positive/);
  assert.ok(!calls.some((x) => x.includes('modification-requests')));
});

test('« Pas encore enlevé » never shown for a ZR parcel ZR already has (taken_at)', async () => {
  const { takenNotDirect } = await import('../modules/parcels');
  const info = { direct: true, canModify: true };
  assert.equal(takenNotDirect({ kind: 'zr', taken_at: '2026-11-24T15:54:00Z' }, info).direct, false);
  assert.equal(takenNotDirect({ kind: 'zr', taken_at: null }, info).direct, true, 'not taken yet: still direct');
  assert.equal(takenNotDirect({ kind: 'yalidine', taken_at: '2026-11-24T15:54:00Z' }, info).direct, true, 'other companies unchanged');
});

// ---------------------------------------------------------------- PX1658 (the owner, 5 Dec 2026): already at the office
test('« Stop desk » for a parcel ZR already has at that office (« Confirmé au bureau »): nothing asked from ZR, done', async () => {
  const calls: string[] = [];
  globalThis.fetch = (async (u: string, o: any) => {
    const m = `${o?.method ?? 'GET'} ${String(u).replace(/^.*\/api\/v1/, '')}`;
    calls.push(m);
    const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { 'content-type': 'application/json' } });
    if (m === 'GET /parcels/p-1') return json({ id: 'p-1', deliveryType: 'pickup-point', deliveryAddress: { hubId: 'h-1' }, state: { name: 'Confirmé au bureau', isLocked: true } });
    if (m === 'POST /hubs/search') return json({ items: [{ id: 'h-1', name: 'Hub Mostaganem', isPickupPoint: true, address: { cityTerritoryId: 'c', districtTerritoryId: 'd' } }], hasNext: false, totalPages: 1 });
    if (m.startsWith('POST /hubs/')) return json({ id: 'h-1', name: 'Hub Mostaganem', isPickupPoint: true, address: { cityTerritoryId: 'c', districtTerritoryId: 'd' } });
    if (m === 'POST /parcel-modification-requests') return json({ detail: "Parcel p-1 is set to 'Pickup Point' delivery. Please switch to 'Home' if you want to set a delivery address." }, 400);
    return json({});
  }) as typeof fetch;
  const r: any = await zr.change!(c, { item, kind: 'delivery', stopdesk: true, hubExtId: 'h-1' } as any, {} as any, { ...parcel, wilaya_id: 27, commune: 'Mesra' });
  assert.equal(r.approved, true);
  assert.equal(r.direct, true);
  assert.ok(!calls.some((x) => x.includes('modification-requests') || x.startsWith('PATCH')), calls.join(' | '));
});

// ---------------------------------------------------------------- PX2058 (the owner, 7 Dec 2026): already in a return bag
test('a parcel ZR put in a return bag: never sent, the reason in plain French, even when ZR says « eligible »', async () => {
  const calls: string[] = [];
  globalThis.fetch = (async (u: string, o: any) => {
    const m = `${o?.method ?? 'GET'} ${String(u).replace(/^.*\/api\/v1/, '')}`;
    calls.push(m);
    const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { 'content-type': 'application/json' } });
    if (m === 'GET /parcels/p-1') return json({ id: 'p-1', canBeReturned: true, bagId: 'bag-7', isEligibleForModification: true, deliveryType: 'pickup-point', state: { name: 'Vers wilaya', isLocked: true } });
    return json({ detail: "The modification for the parcel with id 'p-1' cannot be created for a parcel flagged as can-be-returned and already in a return bag." }, 400);
  }) as typeof fetch;
  await assert.rejects(zr.change!(c, { item, kind: 'delivery', stopdesk: false, wilayaId: 23, commune: 'Annaba' } as any, {} as any, { ...parcel }), /sac retour/);
  assert.ok(!calls.some((x) => x.includes('modification-requests') || x.startsWith('PATCH')), calls.join(' | '));
});

test('ZR’s refusal it did not say before: in plain French', async () => {
  const { zrChangeError } = await import('../couriers/zr');
  assert.match(zrChangeError("… cannot be created for a parcel flagged as can-be-returned and already in a return bag."), /sac retour/);
  assert.match(zrChangeError("Parcel x is set to 'Pickup Point' delivery. Please switch to 'Home' …"), /stop desk/);
  assert.equal(zrChangeError('something new'), 'something new');
});

// ---------------------------------------------------------------- PX2167 (the owner, 8 Dec 2026: « fix it once for all »)
// ZR's own site (app.zrexpress.app, its « Demande de modification » window) sends a stop desk as
// { deliveryType: 'pickup-point', hubId } with NO deliveryAddress, and a home as { deliveryType: 'home',
// deliveryAddress } with no hubId. This fake ZR refuses exactly like the real one when both come.
function strictZr(parcel: Record<string, unknown>, hubsList: any[] = []) {
  const calls: string[] = [];
  const bodies: Record<string, any> = {};
  globalThis.fetch = (async (u: string, o: any) => {
    const m = `${o?.method ?? 'GET'} ${String(u).replace(/^.*\/api\/v1/, '')}`;
    calls.push(m);
    if (o?.body) bodies[m] = JSON.parse(o.body);
    const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { 'content-type': 'application/json' } });
    if (m === 'GET /parcels/p-1') return json({ id: 'p-1', customer: { name: 'Ali' }, ...parcel });
    if (m === 'POST /hubs/search') return json({ items: hubsList, hasNext: false, totalPages: 1 });
    if (m === 'POST /parcel-modification-requests') {
      const b = bodies[m];
      if (b.deliveryType === 'pickup-point' && b.deliveryAddress)
        return json({ detail: "Parcel p-1 is set to 'Pickup Point' delivery. Please switch to 'Home' if you want to set a delivery address." }, 400);
      if (b.deliveryType === 'pickup-point' && !b.hubId) return json({ detail: 'hubId is required' }, 400);
      if (b.deliveryType === 'home' && !b.deliveryAddress) return json({ detail: 'deliveryAddress is required' }, 400);
      return json({ id: 'req-9' });
    }
    return json({});
  }) as typeof fetch;
  return { calls, bodies };
}
/** a company of its own each time: ZR's hub list is kept per company for an hour */
let nth = 0;
const fresh = () => { const n = ++nth; return { ...c, id: 1000 + n, secret: { api_key: `k-${n}`, tenant: `t-${n}` } } as unknown as CourierCompany; };
const HUBS = [
  { id: 'h-1', name: 'Hub Ghardaia 47', isPickupPoint: true, address: { cityTerritoryId: 'w-47', districtTerritoryId: 'd-47', street: 'Rue du hub 1' } },
  { id: 'h-2', name: 'Hub Metlili 47', isPickupPoint: true, address: { cityTerritoryId: 'w-47', districtTerritoryId: 'd-48', street: 'Rue du hub 2' } },
];

test('PX2167: at home, out for delivery → « Vers un stop desk »: ZR accepts (hub only, no address)', async () => {
  const { bodies } = strictZr({ deliveryType: 'home', state: { name: 'Sortie en livraison', isLocked: true }, deliveryAddress: { cityTerritoryId: 'w-47', districtTerritoryId: 'd-47', street: 'x' } }, HUBS);
  const r: any = await zr.change!(fresh(), { item, kind: 'delivery', stopdesk: true, hubExtId: 'h-1', amount: 8950 } as any, {} as any, { ...parcel, wilaya_id: 47, commune: 'Ghardaia' });
  assert.equal(r.extId, 'req-9');
  assert.deepEqual(bodies['POST /parcel-modification-requests'], { parcelId: 'p-1', deliveryType: 'pickup-point', hubId: 'h-1', amount: 8950 });
});

test('already at a stop desk → another stop desk: ZR accepts (the new hub only)', async () => {
  const { bodies } = strictZr({ deliveryType: { value: 'pickup-point', name: 'Pickup Point' }, deliveryAddress: { hubId: 'h-1' }, state: { name: 'Confirmé au bureau', isLocked: true } }, HUBS);
  const r: any = await zr.change!(fresh(), { item, kind: 'delivery', stopdesk: true, hubExtId: 'h-2' } as any, {} as any, { ...parcel, wilaya_id: 47, commune: 'Metlili' });
  assert.equal(r.extId, 'req-9');
  assert.deepEqual(bodies['POST /parcel-modification-requests'], { parcelId: 'p-1', deliveryType: 'pickup-point', hubId: 'h-2' });
});

test('the amount alone on a parcel ZR has at a stop desk: its type and hub kept, no address (ZR accepts)', async () => {
  const { bodies } = strictZr({ deliveryType: 'pickup-point', deliveryAddress: { hubId: 'h-1', cityTerritoryId: 'w-47', districtTerritoryId: 'd-47' }, state: { name: 'Confirmé au bureau', isLocked: true } });
  const r: any = await zr.change!(fresh(), { item, kind: 'amount', amount: 7000 }, {} as any, null);
  assert.equal(r.extId, 'req-9');
  assert.deepEqual(bodies['POST /parcel-modification-requests'], { parcelId: 'p-1', deliveryType: 'pickup-point', hubId: 'h-1', amount: 7000 });
});

test('the amount alone on a parcel at home: home and its address kept, no hub (ZR accepts)', async () => {
  const { bodies } = strictZr({ deliveryType: 'home', deliveryAddress: { cityTerritoryId: 'w-47', districtTerritoryId: 'd-47', street: 'Cité 5' }, state: { name: 'En livraison', isLocked: true } });
  await zr.change!(fresh(), { item, kind: 'amount', amount: 7000 }, {} as any, null);
  const b = bodies['POST /parcel-modification-requests'];
  assert.equal(b.deliveryType, 'home');
  assert.deepEqual(b.deliveryAddress, { cityTerritoryId: 'w-47', districtTerritoryId: 'd-47', street: 'Cité 5' });
  assert.ok(!('hubId' in b));
});

test('« Vers le domicile »: home with its address, never a hub', async () => {
  const { zrRequestBody } = await import('../couriers/zr');
  const address = { cityTerritoryId: 'w-47', districtTerritoryId: 'd-47', street: 'Cité 5' };
  assert.deepEqual(zrRequestBody('p-1', 'home', { hubId: 'h-1', address }), { parcelId: 'p-1', deliveryType: 'home', deliveryAddress: address });
  assert.deepEqual(zrRequestBody('p-1', 'pickup-point', { hubId: 'h-1', address }, 5000), { parcelId: 'p-1', deliveryType: 'pickup-point', hubId: 'h-1', amount: 5000 });
  assert.throws(() => zrRequestBody('p-1', 'pickup-point', { address }), /bureau/);
});

test('not locked yet: a stop desk is changed directly with the hub’s own address, as ZR’s site does', async () => {
  const { calls, bodies } = strictZr({ deliveryType: 'pickup-point', deliveryAddress: { hubId: 'h-1' }, state: { name: 'Prêt à expédier', isLocked: false } }, HUBS);
  const r: any = await zr.change!(fresh(), { item, kind: 'delivery', stopdesk: true, hubExtId: 'h-2' } as any, {} as any, { ...parcel, wilaya_id: 47, commune: 'Metlili' });
  assert.equal(r.direct, true);
  assert.ok(!calls.some((x) => x.includes('modification-requests')));
  assert.deepEqual(bodies['PATCH /parcels/p-1/deliveryAddress'], { parcelId: 'p-1', deliveryAddress: { cityTerritoryId: 'w-47', districtTerritoryId: 'd-48', street: 'Rue du hub 2' }, hubId: 'h-2' });
});

test('ZR’s delivery type, however ZR writes it', async () => {
  const { zrType } = await import('../couriers/zr');
  assert.equal(zrType({ deliveryType: 'pickup-point' }), 'pickup-point');
  assert.equal(zrType({ deliveryType: { value: 'pickup-point', name: 'Pickup Point' } }), 'pickup-point');
  assert.equal(zrType({ deliveryType: { name: 'Pickup Point' } }), 'pickup-point');
  assert.equal(zrType({ deliveryType: 'home' }), 'home');
  assert.equal(zrType({ deliveryType: { value: 'home', name: 'Home' } }), 'home');
  assert.equal(zrType({}), '');
});

test('ZR still refusing an address on a stop desk: the true reason, and ZR’s own words', async () => {
  const { zrChangeError } = await import('../couriers/zr');
  const m = zrChangeError("Parcel x is set to 'Pickup Point' delivery. Please switch to 'Home' if you want to set a delivery address.");
  assert.match(m, /seulement le bureau/);
  assert.match(m, /Pickup Point/);
  assert.doesNotMatch(m, /a déjà ce colis/);
});

// ---------------------------------------------------------------- PX2636 (the owner, 12 Dec 2026: « LIKE THIS »)
// Blida, out for delivery → a Reghaia (Alger) stop desk: ZR answered only « The requested change is not permitted ». Its
// own « Demande de modification » window locks the parcel's wilaya: Pilotix says why and sends nothing.
const OTHER_HUBS = [
  { id: 'h-bougara', name: 'Hub Bougara 09', isPickupPoint: true, address: { cityTerritoryId: 'w-09', districtTerritoryId: 'd-bougara', street: 'Bougara' } },
  { id: 'h-reghaia', name: 'Hub Reghaia 16', isPickupPoint: true, address: { cityTerritoryId: 'w-16', districtTerritoryId: 'd-reghaia', street: 'Reghaia' } },
];
const BLIDA_LOCKED = { deliveryType: 'home', state: { name: 'Sortie en livraison', isLocked: true }, deliveryAddress: { city: 'Blida', cityTerritoryId: 'w-09', districtTerritoryId: 'd-bouinan', street: 'Bouinan' } };

test('PX2636: a parcel ZR has locked, to a stop desk of another wilaya: refused in plain French, nothing sent to ZR', async () => {
  const { calls } = strictZr(BLIDA_LOCKED, OTHER_HUBS);
  await assert.rejects(zr.change!(fresh(), { item, kind: 'delivery', stopdesk: true, hubExtId: 'h-reghaia' } as any, {} as any, { ...parcel, wilaya_id: 9, commune: 'Bouinan' }), /ne change pas la wilaya.*\(Blida\).*swap/);
  assert.ok(!calls.some((x) => x.includes('modification-requests') || x.startsWith('PATCH')), calls.join(' | '));
});

test('PX2636: the same parcel to a stop desk of its own wilaya: the request goes, as before', async () => {
  const { bodies } = strictZr(BLIDA_LOCKED, OTHER_HUBS);
  const r: any = await zr.change!(fresh(), { item, kind: 'delivery', stopdesk: true, hubExtId: 'h-bougara' } as any, {} as any, { ...parcel, wilaya_id: 9, commune: 'Bouinan' });
  assert.equal(r.extId, 'req-9');
  assert.deepEqual(bodies['POST /parcel-modification-requests'], { parcelId: 'p-1', deliveryType: 'pickup-point', hubId: 'h-bougara' });
});

test('PX2636: another wilaya only when ZR says both; ZR’s « not permitted » in plain French, its words kept', async () => {
  const { zrOtherWilaya, zrChangeError } = await import('../couriers/zr');
  assert.equal(zrOtherWilaya(BLIDA_LOCKED, { cityTerritoryId: 'w-09' }), null, 'same wilaya');
  assert.equal(zrOtherWilaya({ deliveryAddress: {} }, { cityTerritoryId: 'w-16' }), null, 'ZR did not say where it is: ZR decides');
  assert.equal(zrOtherWilaya(BLIDA_LOCKED, null), null, 'no new place (the amount alone)');
  assert.match(zrOtherWilaya(BLIDA_LOCKED, { cityTerritoryId: 'w-16' }) ?? '', /\(Blida\)/);
  const m = 'The requested change is not permitted for parcel with ID 597c0a39-ffab-4bea-8d9d-a0acf48cf159.';
  const fr = zrChangeError(m);
  assert.match(fr, /autre wilaya/);
  assert.ok(fr.endsWith(m), 'ZR’s own words stay, for its support');
});
