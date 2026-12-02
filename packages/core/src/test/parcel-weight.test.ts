// « Poids écrit sur le colis » (the owner, 2 Dec 2026: « keep only the kg in the product for its real weight and then …
// give option in courier setting: give the real weight or 1 kg weight »): each company that gets its parcels by API is
// set, in « Tarifs », to the products' real weight (each product's kg × its quantity: NOEST charges the real weight and
// fines a false one) or to 1 kg on every parcel (ZR). Never set: the real weight, as before.
import assert from 'node:assert/strict';
import { afterEach, before, test } from 'node:test';
import { call, Ctx, Db } from '../index';
import { runCourier } from '../couriers/index';
import { withParcelWeight } from '../couriers/load';
import type { Parcel } from '../couriers/types';
import { declaredKg, parcelWeightOf } from '../modules/courierfees';
import { EMAILS, setup } from './harness';

let db: Db;
let as: (email: string, server?: Ctx['server']) => Promise<Ctx>;
before(async () => {
  ({ db, as } = await setup(40));
});

const real = globalThis.fetch;
afterEach(() => (globalThis.fetch = real));

test('the choice: 1 kg always or the real weight; never chosen = the real weight (as before)', () => {
  assert.equal(parcelWeightOf(null), 'real');
  assert.equal(parcelWeightOf({}), 'real');
  assert.equal(parcelWeightOf({ parcelWeight: 'one' }), 'one');
  assert.equal(parcelWeightOf('{"parcelWeight":"one","overweight":{"perKg":0}}'), 'one', 'as the database gives it');
  assert.equal(parcelWeightOf({ parcelWeight: 'kilo' }), 'real', 'anything else: the real weight');
  const p = { id: 1, weight: 17 } as Parcel;
  assert.equal(withParcelWeight({ parcelWeight: 'one' }, p).weight, 1);
  assert.equal(withParcelWeight({ parcelWeight: 'real' }, p), p);
  assert.equal(withParcelWeight({}, p), p);
  // what Pilotix says it declared (the order card, « Surpoids »)
  assert.equal(declaredKg(7.4), 7);
  assert.equal(declaredKg(7.4, 'one'), 1);
  assert.equal(declaredKg(0.3), 1, 'never under 1 kg');
});

/** a NOEST company with real keys (never asked: fetch is faked) */
async function noestCompany(config: object = {}) {
  return Number(
    (
      await db.query(`INSERT INTO delivery_companies (name, kind, credentials, config) VALUES ('NOEST Express', 'noest', $1, $2) RETURNING id`, [
        JSON.stringify({ api_token: 't', user_guid: 'g' }),
        JSON.stringify(config),
      ])
    )[0].id,
  );
}

/** an order at home in Hydra (Alger): 2 × a product of 8,5 kg */
async function heavyOrder(companyId: number) {
  const o = (await db.query(`SELECT o.id FROM orders o WHERE EXISTS (SELECT 1 FROM order_items i WHERE i.order_id = o.id) ORDER BY o.id LIMIT 1`))[0];
  const id = Number(o.id);
  const it = (await db.query(`SELECT id, product_id FROM order_items WHERE order_id = $1 ORDER BY id`, [id]))[0];
  await db.query(`DELETE FROM order_items WHERE order_id = $1 AND id <> $2`, [id, it.id]);
  await db.query(`UPDATE order_items SET qty = 2 WHERE id = $1`, [it.id]);
  await db.query(`UPDATE products SET weight_kg = 8.5 WHERE id = $1`, [it.product_id]);
  await db.query(`UPDATE orders SET company_id = $2, wilaya_id = 16, commune = 'Hydra', is_stopdesk = false, stopdesk_id = NULL WHERE id = $1`, [id, companyId]);
  return id;
}

/** fake NOEST: its communes of Alger, and every new parcel's weight (« poids ») */
function fakeNoest() {
  const sent: number[] = [];
  globalThis.fetch = (async (u: string, o: any) => {
    const path = new URL(String(u)).pathname;
    if (/\/get\/communes\/16$/.test(path)) return Response.json([{ nom: 'Hydra', wilaya_id: 16, code_postal: '16024', is_active: 1 }]);
    if (/\/create\/order$/.test(path)) {
      sent.push(JSON.parse(String(o.body)).poids);
      return Response.json({ success: true, tracking: `NT-${sent.length}` });
    }
    return Response.json({ success: true });
  }) as typeof fetch;
  return sent;
}

test('a parcel leaves with its real weight by default, 1 kg once the company is set to « 1 kg toujours »', async () => {
  const co = await noestCompany({ overweight: { freeKg: 5, perKg: 50, onReturn: true } });
  const id = await heavyOrder(co);
  const admin = await as(EMAILS.admin);
  const sent = fakeNoest();
  const send = async () => ((await runCourier('send', { companyId: co, ids: [id] }, admin)) as any[])[0];

  assert.equal((await send()).ok, true);
  assert.deepEqual(sent, [17], 'never set: 2 × 8,5 kg = 17 kg, as before');
  const info = (await call('delivery.feesInfo', admin, { companyId: co })) as any;
  assert.equal(info.parcelWeight, 'real');

  assert.deepEqual(await call('delivery.saveParcelWeight', admin, { companyId: co, mode: 'one' }), { parcelWeight: 'one' });
  assert.equal(((await call('delivery.feesInfo', admin, { companyId: co })) as any).parcelWeight, 'one');
  const cfg = (await db.query('SELECT config FROM delivery_companies WHERE id = $1', [co]))[0].config;
  assert.deepEqual((typeof cfg === 'string' ? JSON.parse(cfg) : cfg).overweight, { freeKg: 5, perKg: 50, onReturn: true }, 'its « Surpoids » kept');
  assert.equal((await send()).ok, true);
  assert.deepEqual(sent, [17, 1], '« 1 kg toujours »: 1 kg, whatever the products');
  // « Aperçu de l’envoi » shows what goes
  assert.equal(((await call('delivery.preview', admin, { companyId: co, orderId: id })) as any).parcel.weight, 1);

  await call('delivery.saveParcelWeight', admin, { companyId: co, mode: 'real' });
  await send();
  assert.deepEqual(sent, [17, 1, 17], 'back to the real weight');
});

test('the order card says the weight Pilotix declared: 1 kg for a company set to « 1 kg toujours »', async () => {
  const co = await noestCompany();
  const id = await heavyOrder(co);
  await db.query(`UPDATE orders SET tracking = 'NT-9', courier_fees = $2 WHERE id = $1`, [id, JSON.stringify({ delivery: 700, ret: 300, kg: 17 })]);
  const admin = await as(EMAILS.admin);
  const declared = async () => ((await call('orders.get', admin, { id })) as any).courierFees.declaredKg;
  assert.equal(await declared(), 17);
  await call('delivery.saveParcelWeight', admin, { companyId: co, mode: 'one' });
  assert.equal(await declared(), 1);
});

test('only the administrator sets it, and only for a company that gets its parcels by API', async () => {
  const co = await noestCompany();
  await assert.rejects(call('delivery.saveParcelWeight', await as(EMAILS.manager), { companyId: co, mode: 'one' }));
  const own = Number((await db.query(`INSERT INTO delivery_companies (name, kind, credentials) VALUES ('Mes livreurs', 'own', '{}') RETURNING id`))[0].id);
  const admin = await as(EMAILS.admin);
  assert.equal(((await call('delivery.feesInfo', admin, { companyId: own })) as any).parcelWeight, null, 'our own livreurs: no weight to send');
  await assert.rejects(call('delivery.saveParcelWeight', admin, { companyId: own, mode: 'one' }), /aucun poids à lui envoyer/);
});
