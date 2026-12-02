// NOEST like ZR (the owner, 2 Dec 2026: « same rules for check for ZR apply in NOEST everything », then « build 1 and 2 »):
//  1. its prices come from its API — NOEST's own documentation (v2.4 § 13) says « GET fees », the home price in
//     `tarif` and the bureau price in `tarif_stopdesk`. Pilotix asked with a POST and read the bureau price elsewhere,
//     so the import always failed (« Import des tarifs non disponible chez NOEST ») and its prices could not be typed.
//  2. its list of communes (§ 14, « GET get/communes/{wilaya} »): a commune NOEST does not deliver to is stopped before
//     « Confirmer », and a parcel leaves with NOEST's own spelling of the commune (modules/communelinks), as for ZR.
import assert from 'node:assert/strict';
import { afterEach, before, test } from 'node:test';
import { call, Ctx, Db } from '../index';
import { ADAPTERS } from '../couriers/adapters';
import { helpers } from '../couriers/load';
import { noestCommuneList, noestFees } from '../couriers/noest';
import type { CourierCompany, Parcel } from '../couriers/types';
import { hasList } from '../modules/communelinks';
import { EMAILS, setup } from './harness';

let db: Db;
let as: (email: string, server?: Ctx['server']) => Promise<Ctx>;
before(async () => {
  ({ db, as } = await setup(121));
});

const real = globalThis.fetch;
afterEach(() => (globalThis.fetch = real));

/** fake NOEST: the first route whose « METHOD path » matches answers; every call is recorded with its body */
function fake(routes: [RegExp, unknown][]) {
  const calls: { m: string; body: any }[] = [];
  globalThis.fetch = (async (u: string, o: any) => {
    const url = new URL(String(u));
    const m = `${o?.method ?? 'GET'} ${url.pathname}`;
    calls.push({ m, body: o?.body ? JSON.parse(String(o.body)) : null });
    const hit = routes.find(([re]) => re.test(m));
    return new Response(JSON.stringify(hit ? hit[1] : {}), { status: 200, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
  return calls;
}
const noest = () =>
  ({ id: 4, name: 'NOEST Express', kind: 'noest', secret: { api_token: 't', user_guid: 'g' }, settings: {}, statusMap: {}, shop: { name: 'Baby Joy', fromWilayaId: 16, fromWilaya: 'Alger' }, cacheKey: `t-noest-${Math.random()}` }) as unknown as CourierCompany;

/** the answer of NOEST's documentation (v2.4 § 13), with a wilaya at 0 at a bureau */
const FEES = {
  tarifs: {
    return: { '16': { tarif_id: 400, wilaya_id: 16, tarif: '300', tarif_stopdesk: '300' }, '9': { tarif_id: 400, wilaya_id: 9, tarif: '300', tarif_stopdesk: '300' } },
    delivery: {
      '16': { tarif_id: 399, wilaya_id: 16, tarif: '700', tarif_stopdesk: '300' },
      '9': { tarif_id: 399, wilaya_id: 9, tarif: '800', tarif_stopdesk: '350' },
      '33': { tarif_id: 399, wilaya_id: 33, tarif: '1900', tarif_stopdesk: '0' },
    },
  },
};

test('NOEST prices: asked with GET fees, home and bureau prices taken where NOEST puts them (was refused every night)', async () => {
  const calls = fake([[/^GET \/api\/public\/fees$/, FEES]]);
  const rows = await ADAPTERS.noest.fees!(noest());
  assert.deepEqual(
    calls.map((c) => c.m),
    ['GET /api/public/fees'],
    'one GET, no body (a POST was refused)',
  );
  assert.deepEqual(rows, [
    { wilayaId: 9, home: 800, desk: 350, returnFee: 300 },
    { wilayaId: 16, home: 700, desk: 300, returnFee: 300 },
    { wilayaId: 33, home: 1900, desk: null, returnFee: null },
  ]);
});

test('NOEST prices: a wilaya NOEST does not list has no row (it does not deliver there); no price list is an error, never « no prices »', () => {
  const rows = noestFees(FEES);
  assert.ok(!rows.some((r) => r.wilayaId === 50), 'Bordj Badji Mokhtar is not on its list');
  assert.throws(() => noestFees({}), /pas renvoyé sa liste de prix/);
  assert.throws(() => noestFees({ tarifs: {} }), /pas renvoyé sa liste de prix/);
  assert.deepEqual(noestFees({ tarifs: { delivery: { '99': { tarif: '500' }, x: { tarif: '500' } }, return: { '16': { tarif: '300' } } } }), [], 'not a wilaya');
  // review (2 Dec): without its return prices every return would cost 0 — refused, the old prices stay
  assert.throws(() => noestFees({ tarifs: { delivery: FEES.tarifs.delivery } }), /prix de retour/);
  assert.throws(() => noestFees({ tarifs: { delivery: FEES.tarifs.delivery, return: {} } }), /prix de retour/);
  assert.ok(!noestFees({ tarifs: { delivery: { '5': { tarif: 'abc' } }, return: { '5': { tarif: '300' } } } }).length, 'a wilaya without a readable price is no row');
});

test('NOEST communes: its list of a wilaya, only those it delivers to, its postal code as id', async () => {
  const calls = fake([
    [
      /^GET \/api\/public\/get\/communes\/5$/,
      [
        { nom: 'Batna', wilaya_id: 5, code_postal: '05001', is_active: 1 },
        { nom: 'Ghassira', wilaya_id: 5, code_postal: '05002', is_active: 1 },
        { nom: 'Maafa', wilaya_id: 5, code_postal: '05003', is_active: 0 },
      ],
    ],
  ]);
  assert.deepEqual(await ADAPTERS.noest.communes!(noest(), 5), [
    { id: '05001', name: 'Batna' },
    { id: '05002', name: 'Ghassira' },
  ]);
  assert.deepEqual(calls.map((c) => c.m), ['GET /api/public/get/communes/5']);
  assert.deepEqual(noestCommuneList([{ nom: 'Batna', wilaya_id: 6 }, { nom: ' ' }, { nom: 'Arris' }], 5), [{ id: 'Arris', name: 'Arris' }], 'another wilaya, no name: left out; no code: its name');
  // review (2 Dec): only an explicit « off » drops a commune; a { communes: [...] } answer is read too
  assert.deepEqual(
    noestCommuneList({ communes: [{ nom: 'Batna', is_active: 'true' }, { nom: 'Arris', is_active: '1' }, { nom: 'Seriana', is_active: 'false' }, { nom: 'Tazoult', is_active: 0 }] }, 5).map((c) => c.name),
    ['Batna', 'Arris'],
  );
  assert.equal(hasList('noest'), true, 'NOEST now has a list of communes: Sociétés de livraison › Communes, the check at « Confirmer »');
});

/** NOEST's communes of Alger (its own spellings) */
const ALGER = [
  { nom: 'BAB EZZOUAR', wilaya_id: 16, code_postal: '16021', is_active: 1 },
  { nom: 'Hydra', wilaya_id: 16, code_postal: '16024', is_active: 1 },
];
const parcel = (o: Partial<Parcel> = {}): Parcel => ({
  id: 7, ref: 'PX1007', customer_name: 'Amine Hamidi', phone: '0555123456', phone2: null, wilaya_id: 16, wilaya: 'Alger', wilaya_ar: 'الجزائر',
  commune: 'Bab Ezzouar', address: 'Cité 500 logements', is_stopdesk: false, stopdesk_ext_id: null, stopdesk_name: null, stopdesk_commune: null,
  stopdesk_wilaya_id: null, total: 4100, subtotal: 3500, delivery_fee: 600, products: '1 × Écharpe', items: [{ name: 'Écharpe', sku: 'ECH', price: 3500, qty: 1 }],
  pieces: 1, weight: 1, delivery_note: '', is_exchange: false, tracking: null, ext_id: null, ...o,
});

test('a NOEST parcel at home leaves with NOEST’s own spelling of the commune; one it does not have is not sent', async () => {
  const calls = fake([
    [/^GET \/api\/public\/get\/communes\/16$/, ALGER],
    [/^POST \/api\/public\/create\/order$/, { success: true, tracking: 'NT-1' }],
    [/./, { success: true }],
  ]);
  const c = noest();
  assert.equal((await ADAPTERS.noest.create(c, parcel(), helpers)).tracking, 'NT-1');
  assert.equal(calls.find((x) => x.m === 'POST /api/public/create/order')!.body.commune, 'BAB EZZOUAR');
  await assert.rejects(ADAPTERS.noest.create(c, parcel({ commune: 'Kouba' }), helpers), /Commune « Kouba » introuvable chez NOEST Express/);
  assert.equal(calls.filter((x) => x.m === 'POST /api/public/create/order').length, 1, 'Kouba never sent');
  // at a bureau NOEST needs the bureau only: its list of communes is not asked
  const n = calls.length;
  await ADAPTERS.noest.create(c, parcel({ is_stopdesk: true, stopdesk_ext_id: '16A', commune: 'Kouba' }), helpers);
  assert.ok(!calls.slice(n).some((x) => x.m.includes('/get/communes/')));
});

test('a NOEST address change at home sends NOEST’s own spelling of the new commune', async () => {
  const calls = fake([
    [/^GET \/api\/public\/get\/communes\/16$/, ALGER],
    [/./, { success: true }],
  ]);
  const item = { id: 7, tracking: 'NT-1', extId: null };
  await ADAPTERS.noest.change!(noest(), { kind: 'address', item, address: 'Rue 2', commune: 'Hydra', wilayaId: 16 } as any, helpers, parcel());
  assert.equal(calls.find((x) => x.m === 'POST /api/public/update/order')!.body.commune, 'Hydra');
});

/** a server whose couriers answer `communes` with NOEST's list of a wilaya; records the calls */
function server(list: { name: string; id?: string }[]) {
  const calls: { action: string; args: any }[] = [];
  return {
    calls,
    server: {
      courier: async (action: string, args: any) => {
        calls.push({ action, args });
        if (action !== 'communes') throw new Error(`unexpected ${action}`);
        return list;
      },
    } as unknown as Ctx['server'],
  };
}

test('« Confirmer » with NOEST at home: a commune NOEST does not deliver to is stopped, like ZR', async () => {
  const id = Number(
    (await db.query(`INSERT INTO delivery_companies (name, kind, credentials) VALUES ('NOEST Express', 'noest', '{"demo":true}') RETURNING id`))[0].id,
  );
  const v = (await db.query(`SELECT v.id, v.product_id FROM product_variants v JOIN products p ON p.id = v.product_id WHERE p.active AND v.active ORDER BY v.id LIMIT 1`))[0];
  const items = [{ productId: Number(v.product_id), variantId: Number(v.id), qty: 1 }];
  // NOEST's communes of Illizi: it has Illizi and Debdeb, not In Amenas
  const f = server([
    { id: '33001', name: 'Illizi' },
    { id: '33002', name: 'Debdeb' },
  ]);
  const samira = await as(EMAILS.conf, f.server);
  const check = async (commune: string, isStopdesk = false) => (await call('orders.confirmCheck', samira, { items, wilayaId: 33, commune, isStopdesk, companyId: id })) as any;
  assert.equal((await check('Illizi')).canConfirm, true);
  assert.deepEqual(f.calls[0], { action: 'communes', args: { companyId: id, wilayaId: 33 } });
  const r = await check('In Amenas');
  assert.equal(r.canConfirm, false);
  assert.equal(r.deliver.why, 'courierCommune');
  assert.equal(r.deliver.companyName, 'NOEST Express');
  // at a bureau: NOEST's bureau, not its list of communes
  assert.notEqual((await check('In Amenas', true)).deliver.why, 'courierCommune');
});
