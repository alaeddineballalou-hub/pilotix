// NOEST has no payment API, but writes each payment on the parcels it pays (« verssement_admin_cust »): Pilotix makes
// them one payment « à récupérer » per day it paid, and « Reçu » puts it in a caisse — never by itself (the owner,
// 14 Dec 2026: choice 2, « automatic + 1 tap Reçu like ZR »).
import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { call, Ctx, Db } from '../index';
import { noestBack, noestPaid } from '../couriers/noest';
import { cashOrders, feesToTake } from '../modules/cash';
import { courierTime, payRunAll } from '../modules/courierpay';
import { EMAILS, setup } from './harness';

let db: Db;
let as: (email: string, server?: Ctx['server']) => Promise<Ctx>;

before(async () => {
  ({ db, as } = await setup(250));
});

const bal = async (ctx: Ctx, caisse: string) => ((await call('caisse.view', ctx, { caisse })) as any).balance as number;

test('NOEST payment lines: paid, taken back, none; returns handed back — and its plain times are Algiers time', () => {
  const step = (event_key: string, date: string) => ({ event_key, event: event_key, date });
  assert.equal(noestPaid({ activity: [step('upload', '2026-12-05 12:00:00'), step('livre', '2026-12-06 16:25:00')] }), null);
  assert.deepEqual(noestPaid({ activity: [step('livre', '2026-12-06 16:25:00'), step('verssement_admin_cust', '2026-12-13 10:22:11')] }), { at: '2026-12-13 10:22:11', cancelled: false, received: null });
  assert.deepEqual(
    noestPaid({ activity: [step('livre', '2026-12-06 16:25:00'), step('verssement_admin_cust', '2026-12-13 10:22:11'), step('verssement_admin_cust_canceled', '2026-12-13 11:00:00')] }),
    { at: '2026-12-13 11:00:00', cancelled: true, received: null },
  );
  // paid again after being taken back
  assert.equal(noestPaid({ activity: [step('verssement_admin_cust', '2026-12-13'), step('verssement_admin_cust_canceled', '2026-12-13'), step('verssement_admin_cust', '2026-12-14')] })?.cancelled, false);
  // a corrected spelling counts too; nothing at all is not paid
  assert.equal(noestPaid({ activity: [step('versement_admin_cust', '2026-12-13 10:00:00')] })?.cancelled, false);
  assert.equal(noestPaid(undefined), null);
  // the shop confirming it received that money (« Montant reçu par le partenaire », its PV de caisse): PX2063, 14 Dec 2026
  const got = (event_key: string, date: string, event = '') => ({ event_key, event, date });
  assert.equal(noestPaid({ activity: [step('livre', '2026-12-06 17:23:00'), step('verssement_admin_cust', '2026-12-14 11:53:10'), got('validation_reception_cash_by_partener', '2026-12-14 11:53:10')] })?.received, '2026-12-14 11:53:10');
  assert.equal(noestPaid({ activity: [step('livre', '2026-12-06 17:23:00'), got('validation_reception_cash_by_partener', '2026-12-14 11:53:10'), step('verssement_admin_cust', '2026-12-14 11:53:10')] })?.received, '2026-12-14 11:53:10', 'written the same second, before it');
  assert.equal(noestPaid({ activity: [step('verssement_admin_cust', '2026-12-14 11:53:10'), got('autre_cle', '2026-12-14 12:00:00', 'Montant reçu par le partenaire')] })?.received, '2026-12-14 12:00:00', 'its words count too');
  assert.equal(noestPaid({ activity: [got('validation_reception_cash_by_partener', '2026-12-10 10:00:00'), step('verssement_admin_cust_canceled', '2026-12-10 11:00:00'), step('verssement_admin_cust', '2026-12-14 11:53:10')] })?.received, null, 'an older payment’s confirmation does not count');
  assert.equal(noestPaid({ activity: [step('verssement_admin_cust', '2026-12-14 11:53:10'), got('validation_reception_cash_by_partener', '2026-12-14 11:53:10'), step('verssement_admin_cust_canceled', '2026-12-14 12:00:00')] })?.received, null, 'taken back');
  // a return handed back to the shop (« Retour transmis au partenaire »), taken back (« Annulation retour transmis »)
  assert.equal(noestBack({ activity: [step('livraison_echoue_recu', '2026-12-10 10:00:00'), step('return_dispatched_to_partenaire', '2026-12-14 12:01:14')] }), '2026-12-14 12:01:14');
  assert.equal(noestBack({ activity: [step('return_dispatched_to_partenaire', '2026-12-14 12:01:14'), step('cancel_return_dispatched_to_partenaire', '2026-12-14 13:00:00')] }), null);
  assert.equal(noestBack({ activity: [step('return_dispatched_to_partenaire', '2026-12-14 12:01:14'), step('cancel_return_dispatched_to_partenaire', '2026-12-14 13:00:00'), step('colis_retour_transmit_to_partner', '2026-12-15 09:00:00')] }), '2026-12-15 09:00:00');
  assert.equal(noestBack({ activity: [step('retour_dispatched_to_partenaires', '2026-10-18 15:39:27')] }), '2026-10-18 15:39:27');
  assert.equal(noestBack({ activity: [step('verssement_admin_cust', '2026-12-14 11:53:10'), step('return_validated_by_partener', '2026-12-14 14:00:00')] }), null);
  assert.equal(noestBack(undefined), null);
  // its words count too, whatever the key (« Retour transmis au partenaire », « Annulation retour transmis »)
  const said = (event: string, date: string) => ({ event_key: 'autre_cle', event, date });
  assert.equal(noestBack({ activity: [said('Retour transmis au partenaire', '2026-12-14 12:01:14')] }), '2026-12-14 12:01:14');
  assert.equal(noestBack({ activity: [said('Retour transmis au partenaire', '2026-12-14 12:01:14'), said('Annulation retour transmis', '2026-12-14 13:00:00')] }), null);
  assert.equal(noestBack({ activity: [said('Montant transmis au partenaire', '2026-12-14 11:53:10')] }), null);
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
  // the return was handed back to the shop on the 12th: its fee goes with the first payment after that (the 13th)
  const backs: Record<string, string> = { 'NT-R1': '2026-12-12 16:00:00' };
  const calls: string[] = [];
  const server = {
    courier: async (action: string, args: any) => {
      calls.push(action);
      if (action === 'paidParcels') return (args.items as { id: number; tracking: string }[]).filter((i) => says[i.tracking]).map((i) => ({ id: i.id, tracking: i.tracking, ...says[i.tracking] }));
      if (action === 'handedBack') return (args.items as { id: number; tracking: string }[]).map((i) => ({ id: i.id, tracking: i.tracking, at: backs[i.tracking] ?? null }));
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

// NOEST's slip of 14 Dec 2026 (transaction 686503, 38 270 DA): its 11 parcels to the dinar as Pilotix counts them, plus
// two returns it handed back on 18 Oct (300 DA each) — and none of the six returns Pilotix had put in its payment (four
// handed back at 12:01, after it; two still on the road). A return's fee: only in the first payment after its handover.
test('a return’s fee goes only into the first NOEST payment after NOEST handed it back', async () => {
  const fresh = await setup(250);
  const db2 = fresh.db;
  const noest = Number((await db2.query(`SELECT id FROM delivery_companies WHERE kind = 'noest' LIMIT 1`))[0].id);
  await db2.query(`UPDATE delivery_companies SET credentials = '{"api_token":"t","user_guid":"g"}', active = true WHERE id = $1`, [noest]);
  const del = await db2.query(`SELECT id FROM orders WHERE follow_status = 'delivered' AND NOT cashed AND livreur_id IS NULL AND total > 2000 AND company_id <> $1 ORDER BY id LIMIT 3`, [noest]);
  const D = ['ND-1', 'ND-2', 'ND-3'];
  for (const [k, o] of del.entries()) await db2.query('UPDATE orders SET company_id = $2, tracking = $3 WHERE id = $1', [o.id, noest, D[k]]);
  const rets = await db2.query(`SELECT id FROM orders WHERE follow_status = 'returned' AND livreur_id IS NULL AND company_id <> $1 ORDER BY id LIMIT 3`, [noest]);
  assert.equal(rets.length, 3);
  const R = ['NR-1', 'NR-2', 'NR-3'];
  for (const [k, o] of rets.entries()) await db2.query('UPDATE orders SET company_id = $2, tracking = $3, fee_taken_at = NULL, fee_taken = NULL, fee_payment_id = NULL WHERE id = $1', [o.id, noest, R[k]]);
  await db2.query(`UPDATE orders SET cashed = true WHERE company_id = $1 AND follow_status = 'delivered' AND NOT (tracking = ANY($2))`, [noest, D]);
  await db2.query(`UPDATE orders SET fee_taken_at = now() WHERE company_id = $1 AND NOT (tracking = ANY($2)) AND fee_taken_at IS NULL`, [noest, R]);
  const fee = new Map((await feesToTake(db2)).filter((f) => R.includes(f.tracking!)).map((f) => [f.tracking!, f.fee + f.weight]));
  assert.equal(fee.size, 3, 'the three return fees wait');
  const net = new Map((await cashOrders(db2, del.map((o: any) => Number(o.id)))).map((o) => [o.tracking, o.net]));

  // NOEST pays 1 on the 13th at 10:00 and 2 on the 14th at 11:53; it handed NR-1 back on the 13th at 09:00 (before the
  // first), NR-2 on the 14th at 12:01 (after the second); NR-3 is still on the road
  const says: Record<string, { at: string; cancelled: boolean }> = { 'ND-1': { at: '2026-12-13 10:00:00', cancelled: false }, 'ND-2': { at: '2026-12-14 11:53:10', cancelled: false } };
  const backs: Record<string, string> = { 'NR-1': '2026-12-13 09:00:00', 'NR-2': '2026-12-14 12:01:14' };
  // the returns NOEST did not answer for this time (its reader ran out of time)
  const unread = new Set<string>();
  const calls: string[] = [];
  const server = {
    courier: async (action: string, args: any) => {
      calls.push(action);
      const items = args.items as { id: number; tracking: string }[];
      if (action === 'paidParcels') return items.filter((i) => says[i.tracking]).map((i) => ({ id: i.id, tracking: i.tracking, ...says[i.tracking] }));
      if (action === 'handedBack') return items.filter((i) => !unread.has(i.tracking)).map((i) => ({ id: i.id, tracking: i.tracking, at: backs[i.tracking] ?? null }));
      throw new Error('unexpected ' + action);
    },
  } as any;
  const admin = await fresh.as(EMAILS.admin, server);
  const view = async () => ((await call('caisse.pay', admin, { companyId: noest })) as any).payments as any[];
  const pay = async (ref: string) => (await view()).find((x) => x.ref === ref);
  const lines = async (id: number) => ((await call('caisse.payLines', admin, { id })) as any[]).map((l) => l.tracking).sort();

  await call('caisse.paySync', admin, { companyId: noest });
  assert.ok(calls.includes('handedBack'), 'the full sync reads the returns handed back');
  let p13 = await pay('NOEST-20261213');
  let p14 = await pay('NOEST-20261214');
  assert.equal(p13.amount, net.get('ND-1')! - fee.get('NR-1')!, 'NR-1, handed back before it, comes out of the 13th');
  assert.deepEqual(await lines(p13.id), ['ND-1', 'NR-1']);
  assert.equal(p14.amount, net.get('ND-2')!, 'NR-2, handed back after the 14th’s payment, is not in it; NR-3 in none');
  assert.deepEqual(await lines(p14.id), ['ND-2']);

  // the fast sync reads nothing and moves no return
  calls.length = 0;
  await payRunAll(admin, { lines: false });
  assert.ok(!calls.includes('handedBack') && !calls.includes('paidParcels'));
  assert.equal((await pay('NOEST-20261214')).amount, net.get('ND-2')!);
  assert.deepEqual(await lines(p13.id), ['ND-1', 'NR-1'], 'NR-1 stays in the 13th');
  assert.equal((await pay('NOEST-20261213')).amount, net.get('ND-1')! - fee.get('NR-1')!);

  // NOEST did not answer for NR-1 this time (time up): it stays where it was, never taken out as « not handed back »
  unread.add('NR-1');
  await call('caisse.paySync', admin, { companyId: noest });
  assert.deepEqual(await lines(p13.id), ['ND-1', 'NR-1']);
  unread.delete('NR-1');

  // NOEST pays 3 on the 15th: NR-2 (handed back on the 14th) comes out of it; NR-3 handed back on the 15th after it: not
  says['ND-3'] = { at: '2026-12-15 10:00:00', cancelled: false };
  backs['NR-3'] = '2026-12-15 15:00:00';
  await call('caisse.paySync', admin, { companyId: noest });
  const p15 = await pay('NOEST-20261215');
  assert.equal(p15.amount, net.get('ND-3')! - fee.get('NR-2')!);
  assert.deepEqual(await lines(p15.id), ['ND-3', 'NR-2']);
  assert.equal((await pay('NOEST-20261214')).amount, net.get('ND-2')!);

  // a return put in a payment before this rule (Pilotix put every waiting return in its oldest payment): out of it once
  // NOEST's handovers are read
  p14 = await pay('NOEST-20261214');
  const row = (await db2.query('SELECT lines FROM courier_payments WHERE id = $1', [p14.id]))[0];
  const old = (typeof row.lines === 'string' ? JSON.parse(row.lines) : row.lines) as any[];
  await db2.query('UPDATE courier_payments SET lines = $2, amount = amount - $3 WHERE id = $1', [p14.id, JSON.stringify([...old, { tracking: 'NR-3', customer: null, type: 'Retour', amount: -fee.get('NR-3')!, costs: 0, comment: null }]), fee.get('NR-3')!]);
  await call('caisse.paySync', admin, { companyId: noest });
  assert.equal((await pay('NOEST-20261214')).amount, net.get('ND-2')!, 'NR-3 was handed back after the 14th’s payment');
  assert.deepEqual(await lines(p14.id), ['ND-2']);

  // NOEST handed NR-2 back, then took that back: in no payment until it hands it back again
  delete backs['NR-2'];
  await call('caisse.paySync', admin, { companyId: noest });
  assert.equal((await pay('NOEST-20261215')).amount, net.get('ND-3')!);

  // « Reçu » that fails (a caisse that does not exist): the payment is not « done », the sync still keeps it right
  await assert.rejects(call('caisse.payReceive', admin, { id: p14.id, into: 'c999999', received: 100 }), /Caisse inconnue/);
  const z = (await db2.query('SELECT done, imported_at FROM courier_payments WHERE id = $1', [p14.id]))[0];
  assert.equal(z.done, false);
  assert.equal(z.imported_at, null);

  // a parcel of the payment received by hand since the last sync, and an amount typed smaller than its money: refused
  await call('cash.receive', admin, { ids: [Number(del[1].id)] });
  await assert.rejects(call('caisse.payReceive', admin, { id: p14.id, received: 10 }), /plus petit que l’argent de ses colis déjà reçu à la main/);

  // the 13th, as on NOEST's slip: NOEST gave 600 DA less than Pilotix counts (two old returns Pilotix never knew)
  p13 = await pay('NOEST-20261213');
  const m0 = await bal2(admin, 'main');
  const r: any = await call('caisse.payReceive', admin, { id: p13.id, received: p13.amount - 600 });
  assert.equal(await bal2(admin, 'main'), m0 + p13.amount - 600);
  assert.equal(r.counted, p13.amount);
  const f1 = (await db2.query('SELECT fee_payment_id FROM orders WHERE tracking = $1 AND company_id = $2', ['NR-1', noest]))[0];
  assert.equal(Number(f1.fee_payment_id), p13.id, 'NR-1’s fee taken once, in the payment NOEST took it from');
  assert.equal((await db2.query('SELECT done FROM courier_payments WHERE id = $1', [p13.id]))[0].done, true);
});
const bal2 = async (ctx: Ctx, caisse: string) => ((await call('caisse.view', ctx, { caisse })) as any).balance as number;

test('the browser preview: NOEST « pays » its oldest parcels and the shop received them: into the caisse by itself', async () => {
  const fresh = await setup(250);
  const preview = await fresh.as(EMAILS.admin);
  const noest = Number((await fresh.db.query(`SELECT id FROM delivery_companies WHERE kind = 'noest' LIMIT 1`))[0].id);
  const due = Number((await fresh.db.query(`SELECT count(*)::int AS n FROM orders WHERE company_id = $1 AND follow_status = 'delivered' AND NOT cashed AND livreur_id IS NULL`, [noest]))[0].n);
  assert.ok(due >= 3, 'NOEST has parcels delivered, not received');
  const m0 = await bal(preview, 'main');
  await call('caisse.overview', preview, {});
  const v: any = await call('caisse.pay', preview, { companyId: noest });
  assert.equal(v.payments.filter((p: any) => !p.inCaisse).length, 0, 'nothing to tap');
  const p = v.payments.find((x: any) => x.inCaisse);
  assert.ok(p, 'its payment went into the caisse by itself');
  assert.equal(await bal(preview, 'main'), m0 + p.amount);
});

// The owner, 15 Dec 2026: « i do not wanna tap i want it to be automatically ». NOEST writes « Montant reçu par le
// partenaire » when the shop takes the money (its PV de caisse code): that payment goes into the caisse by itself, at
// Pilotix's count; money received before the rule started (NOEST-20261214, a company just connected) waits for « Reçu ».
test('a NOEST payment the shop received there goes into the caisse by itself', async () => {
  const fresh = await setup(250);
  const db3 = fresh.db;
  const noest = Number((await db3.query(`SELECT id FROM delivery_companies WHERE kind = 'noest' LIMIT 1`))[0].id);
  await db3.query(`UPDATE delivery_companies SET credentials = '{"api_token":"t","user_guid":"g"}', active = true WHERE id = $1`, [noest]);
  const del = await db3.query(`SELECT id FROM orders WHERE follow_status = 'delivered' AND NOT cashed AND livreur_id IS NULL AND total > 2000 AND company_id <> $1 ORDER BY id LIMIT 4`, [noest]);
  const A = ['NA-1', 'NA-2', 'NA-3', 'NA-4'];
  for (const [k, o] of del.entries()) await db3.query('UPDATE orders SET company_id = $2, tracking = $3 WHERE id = $1', [o.id, noest, A[k]]);
  const ret = (await db3.query(`SELECT id FROM orders WHERE follow_status = 'returned' AND livreur_id IS NULL AND company_id <> $1 ORDER BY id LIMIT 1`, [noest]))[0];
  await db3.query('UPDATE orders SET company_id = $2, tracking = $3, fee_taken_at = NULL, fee_taken = NULL, fee_payment_id = NULL WHERE id = $1', [ret.id, noest, 'NAR-1']);
  await db3.query(`UPDATE orders SET cashed = true WHERE company_id = $1 AND follow_status = 'delivered' AND NOT (tracking = ANY($2))`, [noest, A]);
  await db3.query(`UPDATE orders SET fee_taken_at = now() WHERE company_id = $1 AND tracking <> 'NAR-1' AND fee_taken_at IS NULL`, [noest]);
  const rf = (await feesToTake(db3)).find((f) => f.tracking === 'NAR-1')!;
  const net = new Map((await cashOrders(db3, del.map((o: any) => Number(o.id)))).map((o) => [o.tracking, o.net]));
  // NOEST's own times (Algiers, plain), relative to now: each payment on its own day
  const D = 86_400_000;
  const now = Date.now();
  const alg = (ms: number) => new Date(ms + 3_600_000).toISOString().slice(0, 19).replace('T', ' ');
  const refOf = (ms: number) => `NOEST-${new Date(ms + 3_600_000).toISOString().slice(0, 10).replace(/-/g, '')}`;

  // NA-1 paid two days ago, its money taken at NOEST ten minutes ago; NAR-1 handed back three days ago
  const says: Record<string, { at: string; cancelled: boolean; received?: string | null }> = { 'NA-1': { at: alg(now - 2 * D), cancelled: false, received: alg(now - 600_000) } };
  const backs: Record<string, string> = { 'NAR-1': alg(now - 3 * D) };
  const server = {
    courier: async (action: string, args: any) => {
      const items = args.items as { id: number; tracking: string }[];
      if (action === 'paidParcels') return items.filter((i) => says[i.tracking]).map((i) => ({ id: i.id, tracking: i.tracking, ...says[i.tracking] }));
      if (action === 'handedBack') return items.map((i) => ({ id: i.id, tracking: i.tracking, at: backs[i.tracking] ?? null }));
      throw new Error('unexpected ' + action);
    },
  } as any;
  const admin = await fresh.as(EMAILS.admin, server);
  const pay = async (ref: string) => (((await call('caisse.pay', admin, { companyId: noest })) as any).payments as any[]).find((x) => x.ref === ref);
  const m0 = await bal(admin, 'main');

  // the first full read (the live case): received there → into the caisse at once, at Pilotix's count, its return fee
  // taken once
  let r: any = await call('caisse.paySync', admin, { companyId: noest });
  assert.equal(r.imported, 1);
  const p1 = await pay(refOf(now - 2 * D));
  assert.equal(p1.inCaisse, true);
  const want1 = net.get('NA-1')! - (rf.fee + rf.weight);
  assert.equal(p1.amount, want1);
  assert.equal(await bal(admin, 'main'), m0 + want1);
  assert.equal((await db3.query('SELECT cashed FROM orders WHERE tracking = $1 AND company_id = $2', ['NA-1', noest]))[0].cashed, true);
  assert.equal(Number((await db3.query('SELECT fee_payment_id FROM orders WHERE tracking = $1 AND company_id = $2', ['NAR-1', noest]))[0].fee_payment_id), p1.id);
  const h1 = (await db3.query('SELECT note FROM cash_handovers WHERE id = (SELECT handover_id FROM courier_payments WHERE id = $1)', [p1.id]))[0];
  assert.match(h1.note, /mis en caisse tout seul/);
  // read again: nothing twice
  r = await call('caisse.paySync', admin, { companyId: noest });
  assert.equal(r.imported, 0);
  assert.equal(await bal(admin, 'main'), m0 + want1);

  // NA-2 paid yesterday, its money not taken yet: it waits
  says['NA-2'] = { at: alg(now - D), cancelled: false, received: null };
  await call('caisse.paySync', admin, { companyId: noest });
  const p2 = await pay(refOf(now - D));
  assert.equal(p2.inCaisse, false);
  // the fast sync never puts money in a caisse, even a payment written received
  const row = (await db3.query('SELECT lines FROM courier_payments WHERE id = $1', [p2.id]))[0];
  const ls = (typeof row.lines === 'string' ? JSON.parse(row.lines) : row.lines) as any[];
  await db3.query('UPDATE courier_payments SET lines = $2 WHERE id = $1', [p2.id, JSON.stringify(ls.map((l) => ({ ...l, received: new Date().toISOString() })))]);
  await payRunAll(admin, { lines: false });
  assert.equal((await pay(refOf(now - D))).inCaisse, false);
  assert.equal(await bal(admin, 'main'), m0 + want1);
  // the full read: taken at NOEST now → in
  says['NA-2'].received = alg(now);
  r = await call('caisse.paySync', admin, { companyId: noest });
  assert.equal(r.imported, 1);
  assert.equal(await bal(admin, 'main'), m0 + want1 + net.get('NA-2')!);

  // money taken at NOEST three days ago, before the rule started (NOEST-20261214; a company just connected): it waits
  // for « Reçu », which still takes what NOEST really gave
  says['NA-3'] = { at: alg(now - 4 * D), cancelled: false, received: alg(now - 3 * D) };
  r = await call('caisse.paySync', admin, { companyId: noest });
  assert.equal(r.imported, 0);
  const p3 = await pay(refOf(now - 4 * D));
  assert.equal(p3.inCaisse, false);
  await call('caisse.payReceive', admin, { id: p3.id, received: p3.amount - 600 });
  const m3 = m0 + want1 + net.get('NA-2')! + p3.amount - 600;
  assert.equal(await bal(admin, 'main'), m3);

  // its caisse removed: the sync says so, the payment waits; into the company's caisse again (the bank) → in
  says['NA-4'] = { at: alg(now - 5 * D), cancelled: false, received: alg(now) };
  await db3.query(`UPDATE delivery_companies SET config = jsonb_set(config, '{pay}', '{"into":"c999999","autoAsk":false}'::jsonb) WHERE id = $1`, [noest]);
  await assert.rejects(call('caisse.paySync', admin, { companyId: noest }), /pas mis en caisse tout seul/);
  assert.equal((await pay(refOf(now - 5 * D))).inCaisse, false);
  await db3.query(`UPDATE delivery_companies SET config = jsonb_set(config, '{pay}', '{"into":"bank","autoAsk":false}'::jsonb) WHERE id = $1`, [noest]);
  const b0 = await bal(admin, 'bank');
  r = await call('caisse.paySync', admin, { companyId: noest });
  assert.equal(r.imported, 1);
  assert.equal(await bal(admin, 'bank'), b0 + net.get('NA-4')!);
  assert.equal(await bal(admin, 'main'), m3);

  // the start of the rule is set once: a second first read does not move it
  const cfg = (await db3.query('SELECT config FROM delivery_companies WHERE id = $1', [noest]))[0].config;
  const from = (typeof cfg === 'string' ? JSON.parse(cfg) : cfg).payAutoFrom;
  assert.ok(from && Date.parse(from) <= Date.now());
  await call('caisse.paySync', admin, { companyId: noest });
  const cfg2 = (await db3.query('SELECT config FROM delivery_companies WHERE id = $1', [noest]))[0].config;
  assert.equal((typeof cfg2 === 'string' ? JSON.parse(cfg2) : cfg2).payAutoFrom, from);
});
