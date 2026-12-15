// NOEST has no payment API, but writes each payment on the parcels it pays (« verssement_admin_cust »): Pilotix makes
// them one payment « à récupérer » per day it paid, and « Reçu » puts it in a caisse — never by itself (the owner,
// 14 Dec 2026: choice 2, « automatic + 1 tap Reçu like ZR »).
import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { call, Ctx, Db } from '../index';
import { noestPaid } from '../couriers/noest';
import { cashOrders, feesToTake } from '../modules/cash';
import { courierTime, payRunAll } from '../modules/courierpay';
import { EMAILS, setup } from './harness';

let db: Db;
let as: (email: string, server?: Ctx['server']) => Promise<Ctx>;

before(async () => {
  ({ db, as } = await setup(250));
});

const bal = async (ctx: Ctx, caisse: string) => ((await call('caisse.view', ctx, { caisse })) as any).balance as number;

test('NOEST payment lines: paid, taken back, none — and its plain times are Algiers time', () => {
  const step = (event_key: string, date: string) => ({ event_key, event: event_key, date });
  assert.equal(noestPaid({ activity: [step('upload', '2026-12-05 12:00:00'), step('livre', '2026-12-06 16:25:00')] }), null);
  assert.deepEqual(noestPaid({ activity: [step('livre', '2026-12-06 16:25:00'), step('verssement_admin_cust', '2026-12-13 10:22:11')] }), { at: '2026-12-13 10:22:11', cancelled: false });
  assert.deepEqual(
    noestPaid({ activity: [step('livre', '2026-12-06 16:25:00'), step('verssement_admin_cust', '2026-12-13 10:22:11'), step('verssement_admin_cust_canceled', '2026-12-13 11:00:00')] }),
    { at: '2026-12-13 11:00:00', cancelled: true },
  );
  // paid again after being taken back
  assert.equal(noestPaid({ activity: [step('verssement_admin_cust', '2026-12-13'), step('verssement_admin_cust_canceled', '2026-12-13'), step('verssement_admin_cust', '2026-12-14')] })?.cancelled, false);
  // a corrected spelling counts too; nothing at all is not paid
  assert.equal(noestPaid({ activity: [step('versement_admin_cust', '2026-12-13 10:00:00')] })?.cancelled, false);
  assert.equal(noestPaid(undefined), null);
  assert.equal(courierTime('2026-12-13 10:22:11'), '2026-12-13T09:22:11.000Z');
  assert.equal(courierTime('2026-12-13T09:22:11Z'), '2026-12-13T09:22:11.000Z');
  assert.equal(courierTime(''), null);
  assert.equal(courierTime('pas une date'), null);
});

test('paid parcels become one payment « à récupérer », kept right, and « Reçu » puts it in the caisse once', async () => {
  const noest = Number((await db.query(`SELECT id FROM delivery_companies WHERE kind = 'noest' LIMIT 1`))[0].id);
  await db.query(`UPDATE delivery_companies SET credentials = '{"api_token":"t","user_guid":"g"}', active = true WHERE id = $1`, [noest]);
  // NOEST's own parcels: 4 delivered, not received; 1 back with its return fee waiting
  const del = await db.query(`SELECT id FROM orders WHERE follow_status = 'delivered' AND NOT cashed AND livreur_id IS NULL AND total > 2000 AND company_id <> $1 ORDER BY id LIMIT 4`, [noest]);
  assert.equal(del.length, 4);
  const T = ['NT-1', 'NT-2', 'NT-3', 'NT-4'];
  for (const [k, o] of del.entries()) await db.query('UPDATE orders SET company_id = $2, tracking = $3 WHERE id = $1', [o.id, noest, T[k]]);
  const ret = (await db.query(`SELECT id FROM orders WHERE follow_status = 'returned' AND livreur_id IS NULL AND company_id <> $1 ORDER BY id LIMIT 1`, [noest]))[0];
  await db.query('UPDATE orders SET company_id = $2, tracking = $3, fee_taken_at = NULL, fee_taken = NULL, fee_payment_id = NULL WHERE id = $1', [ret.id, noest, 'NT-R1']);
  // NOEST's other parcels (the demo's own) are out of this test: received already
  await db.query(`UPDATE orders SET cashed = true WHERE company_id = $1 AND follow_status = 'delivered' AND NOT (tracking = ANY($2))`, [noest, T]);
  await db.query(`UPDATE orders SET fee_taken_at = now() WHERE company_id = $1 AND tracking <> 'NT-R1' AND fee_taken_at IS NULL`, [noest]);
  const retFee = (await feesToTake(db)).find((f) => f.tracking === 'NT-R1')!;
  assert.ok(retFee && retFee.fee + retFee.weight > 0, 'the return fee waits');
  const net = new Map((await cashOrders(db, del.map((o: any) => Number(o.id)))).map((o) => [o.tracking, o.net]));

  // what NOEST says: 1, 2, 3 paid on the 13th (Algiers), 4 not paid yet
  let says: Record<string, { at: string; cancelled: boolean }> = {
    'NT-1': { at: '2026-12-13 10:22:11', cancelled: false },
    'NT-2': { at: '2026-12-13 10:22:11', cancelled: false },
    'NT-3': { at: '2026-12-13 10:22:12', cancelled: false },
  };
  const calls: string[] = [];
  const server = {
    courier: async (action: string, args: any) => {
      calls.push(action);
      if (action === 'paidParcels') return (args.items as { id: number; tracking: string }[]).filter((i) => says[i.tracking]).map((i) => ({ id: i.id, tracking: i.tracking, ...says[i.tracking] }));
      throw new Error('unexpected ' + action);
    },
  } as any;
  const admin = await as(EMAILS.admin, server);
  const view = async () => (await call('caisse.pay', admin, { companyId: noest })) as any;

  await call('caisse.paySync', admin, { companyId: noest });
  let v = await view();
  assert.equal(v.supported, true);
  assert.equal(v.mode, 'lines');
  assert.equal(v.canAsk, false, 'no « Demander le paiement » for NOEST');
  assert.equal(v.balance, null);
  assert.equal(v.payments.length, 1);
  let p = v.payments[0];
  const want = net.get('NT-1')! + net.get('NT-2')! + net.get('NT-3')! - (retFee.fee + retFee.weight);
  assert.equal(p.ref, 'NOEST-20261213');
  assert.equal(p.amount, want);
  assert.equal(p.done, false);
  assert.equal(p.inCaisse, false);
  assert.equal(p.place, 'NOEST Express');
  assert.deepEqual(p.details, { parcelsDelivered: 3, parcelsCancelled: 1 });
  const lines = (await call('caisse.payLines', admin, { id: p.id })) as any[];
  assert.deepEqual(lines.map((l) => l.tracking).sort(), ['NT-1', 'NT-2', 'NT-3', 'NT-R1']);
  assert.ok(lines.every((l) => l.orderId), 'each line is one of our orders');
  // the home: NOEST's payment waits, its box shows
  const home: any = await call('caisse.overview', admin, {});
  const card = home.companies.find((c: any) => c.companyId === noest);
  assert.equal(card.pay, 'lines');
  assert.equal(card.payWaiting, want);
  // NOEST has no payment request by API
  await assert.rejects(call('caisse.payRequest', admin, { companyId: noest }), /pas de demande de paiement/);

  // read again: nothing doubled
  await call('caisse.paySync', admin, { companyId: noest });
  v = await view();
  assert.equal(v.payments.length, 1);
  assert.equal(v.payments[0].amount, want);

  // NOEST takes 2 back, pays 4 on the 14th: 2 leaves, 4 is a second payment (its own day)
  says = { ...says, 'NT-2': { at: '2026-12-13 15:00:00', cancelled: true }, 'NT-4': { at: '2026-12-14 09:00:00', cancelled: false } };
  await call('caisse.paySync', admin, { companyId: noest });
  v = await view();
  assert.equal(v.payments.length, 2);
  p = v.payments.find((x: any) => x.ref === 'NOEST-20261213');
  const p14 = v.payments.find((x: any) => x.ref === 'NOEST-20261214');
  assert.equal(p.amount, net.get('NT-1')! + net.get('NT-3')! - (retFee.fee + retFee.weight));
  assert.equal(p14.amount, net.get('NT-4')!, 'the return fee comes out once, with the first payment');

  // 3 received by hand meanwhile (« Argent reçu »): it leaves the payment still to take
  await call('cash.receive', admin, { ids: [Number(del[2].id)] });
  await call('caisse.paySync', admin, { companyId: noest });
  p = ((await view()).payments as any[]).find((x) => x.ref === 'NOEST-20261213');
  assert.equal(p.amount, net.get('NT-1')! - (retFee.fee + retFee.weight));

  // nothing goes into a caisse by itself: the sync only prepares it
  const m0 = await bal(admin, 'main');
  await payRunAll(admin);
  assert.equal(await bal(admin, 'main'), m0);

  // « Reçu »: into the caisse, its parcel received, the return fee taken — nothing asked from NOEST
  const before = calls.length;
  const r: any = await call('caisse.payReceive', admin, { id: p.id });
  assert.equal(r.matched, 1);
  assert.equal(calls.slice(before).filter((a) => a !== 'paidParcels').length, 0, 'no call to NOEST to confirm');
  assert.equal(await bal(admin, 'main'), m0 + net.get('NT-1')! - (retFee.fee + retFee.weight));
  const o1 = (await db.query('SELECT cashed FROM orders WHERE id = $1', [del[0].id]))[0];
  assert.equal(o1.cashed, true);
  const r1 = (await db.query('SELECT fee_taken_at, fee_payment_id FROM orders WHERE id = $1', [ret.id]))[0];
  assert.ok(r1.fee_taken_at, 'the return fee is out');
  assert.equal(Number(r1.fee_payment_id), p.id);
  // twice: refused, the money is in once
  await assert.rejects(call('caisse.payReceive', admin, { id: p.id }), /déjà dans une caisse/);
  assert.equal(await bal(admin, 'main'), m0 + net.get('NT-1')! - (retFee.fee + retFee.weight));

  // NOEST still writes « versement » on 1: received already, no new payment for it
  await call('caisse.paySync', admin, { companyId: noest });
  v = await view();
  assert.equal(v.payments.filter((x: any) => !x.inCaisse).length, 1, 'only the 14th still waits');
  assert.equal(v.payments.find((x: any) => x.ref === 'NOEST-20261213').inCaisse, true);

  // the fast sync (every 5 minutes) reads no parcel again; the full one does
  calls.length = 0;
  await payRunAll(admin, { lines: false });
  assert.ok(!calls.includes('paidParcels'));
  await payRunAll(admin, { lines: true });
  assert.ok(calls.includes('paidParcels'));

  // « Montant reçu » (the owner, 15 Dec 2026: « 3 »): NOEST gave 1 200 DA more than Pilotix counted (it does not say
  // which returns it charged) — the caisse gets exactly the amount typed, Pilotix's count stays on the payment
  let w = ((await view()).payments as any[]).find((x) => x.ref === 'NOEST-20261214');
  assert.equal(w.inCaisse, false);
  assert.equal(w.counted, null);
  const counted = w.amount;
  const m1 = await bal(admin, 'main');
  const r2: any = await call('caisse.payReceive', admin, { id: w.id, received: counted + 1200 });
  assert.equal(r2.amount, counted + 1200);
  assert.equal(r2.counted, counted);
  assert.equal(r2.matched, 1);
  assert.equal(await bal(admin, 'main'), m1 + counted + 1200, 'the caisse gets exactly the amount typed');
  w = ((await view()).payments as any[]).find((x) => x.ref === 'NOEST-20261214');
  assert.equal(w.inCaisse, true);
  assert.equal(w.amount, counted + 1200, 'the payment says what was handed over');
  assert.equal(w.counted, counted, 'and keeps Pilotix’s count beside it');
  const h = (await db.query('SELECT net, note FROM cash_handovers WHERE id = $1', [r2.handoverId]))[0];
  assert.equal(Number(h.net), counted + 1200);
  assert.match(h.note, new RegExp(`${counted + 1200} DA reçus, Pilotix comptait ${counted} DA`));
  // the sync never changes a payment once received
  await call('caisse.paySync', admin, { companyId: noest });
  assert.equal(((await view()).payments as any[]).find((x) => x.ref === 'NOEST-20261214').amount, counted + 1200);

  // its versement cancelled, then received again with less: the caisse follows, Pilotix's first count is kept
  await call('cash.cancel', admin, { handoverId: r2.handoverId });
  assert.equal(await bal(admin, 'main'), m1);
  const r3: any = await call('caisse.payReceive', admin, { id: w.id, received: counted - 300 });
  assert.equal(await bal(admin, 'main'), m1 + counted - 300);
  assert.equal(r3.counted, counted);
  w = ((await view()).payments as any[]).find((x) => x.ref === 'NOEST-20261214');
  assert.equal(w.amount, counted - 300);
  assert.equal(w.counted, counted);

  // ZR's amount is ZR's own statement: never typed
  const zr = Number((await db.query(`SELECT id FROM delivery_companies WHERE kind = 'zr' LIMIT 1`))[0].id);
  const zp = Number((await db.query(`INSERT INTO courier_payments (company_id, ext_id, ref, amount, status) VALUES ($1, 'zr-typed', 'ZR-TYPED', 5000, 'Versement') RETURNING id`, [zr]))[0].id);
  await assert.rejects(call('caisse.payReceive', admin, { id: zp, received: 4000 }), /ne se change pas/);
  const z1 = (await db.query('SELECT done, imported_at FROM courier_payments WHERE id = $1', [zp]))[0];
  assert.equal(z1.done, false, 'refused before anything changed');
  assert.equal(z1.imported_at, null);
  // and an amount typed must be a whole number of DA, zero or more
  await assert.rejects(call('caisse.payReceive', admin, { id: zp, received: -5 }));
  await assert.rejects(call('caisse.payReceive', admin, { id: zp, received: 10.5 }));
});

test('the browser preview: NOEST « pays » its oldest parcels, one payment waits on the home', async () => {
  const fresh = await setup(250);
  const preview = await fresh.as(EMAILS.admin);
  const noest = Number((await fresh.db.query(`SELECT id FROM delivery_companies WHERE kind = 'noest' LIMIT 1`))[0].id);
  const home: any = await call('caisse.overview', preview, {});
  const card = home.companies.find((c: any) => c.companyId === noest);
  assert.ok(card, 'NOEST has parcels delivered, not received');
  assert.equal(card.pay, 'lines');
  assert.ok(card.payWaiting > 0, 'a payment « à récupérer » waits');
  const v: any = await call('caisse.pay', preview, { companyId: noest });
  assert.equal(v.payments.filter((p: any) => !p.inCaisse).length, 1);
  const m0 = await bal(preview, 'main');
  await call('caisse.payReceive', preview, { id: v.payments[0].id });
  assert.equal(await bal(preview, 'main'), m0 + v.payments[0].amount);
});
