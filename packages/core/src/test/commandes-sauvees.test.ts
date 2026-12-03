// « Commandes sauvées » (the owner, 30 Nov 2026): « we name it order sauvé, either by swap or by réclamation », counted
// only once delivered (« always by delivered ») and paid to the one who saved it; and his swap rule, read with ZR's own
// « Swaps » rules: « swap can happen only if annulé par le client, or client ne répond pas in En cours after all attempts »
// — ZR's « Ne répond pas 3 » alone is not enough. Since 3 Dec 2026 (the owner: « no swap only goes to swap when reaching
// three times the client and not respond or client cancel after calling him it should go out from suivi to be able to be
// swapable »), ZR's « Commande annulée » alone neither: the team closes the alert first.
import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { call, Ctx, Db } from '../index';
import { saverSql, swappedInSql } from '../modules/alerttouch';
import { EMAILS, setup } from './harness';

let db: Db;
let as: (email: string) => Promise<Ctx>;
let suivi: Ctx;
const used = new Set<number>();

before(async () => {
  ({ db, as } = await setup(300));
  suivi = await as(EMAILS.suivi);
});

const zrId = async () => Number((await db.query(`SELECT id FROM delivery_companies WHERE kind = 'zr' LIMIT 1`))[0].id);
const refOf = async (id: number) => String((await db.query('SELECT ref FROM orders WHERE id = $1', [id]))[0].ref);

/** A ZR parcel at its destination, an alert for 4 hours, ZR saying `status`, followed by the suivi agent. */
async function zrAlert(status: string): Promise<number> {
  const r = (
    await db.query(
      `SELECT o.id FROM orders o WHERE o.shipped_at IS NOT NULL AND o.tracking IS NOT NULL AND NOT o.is_exchange AND NOT (o.id = ANY($1))
         AND NOT EXISTS (SELECT 1 FROM claims c WHERE c.order_id = o.id) ORDER BY o.id LIMIT 1`,
      [[...used]],
    )
  )[0];
  const id = Number(r.id);
  used.add(id);
  await db.query(
    `UPDATE orders SET company_id = $2, follow_status = 'alert', sub_status = NULL, ext_status = $3, ext_id = $4, tracking = $5, cashed = false,
       follow_agent_id = $6, locked_by = NULL, locked_until = NULL WHERE id = $1`,
    [id, await zrId(), status, `zr-uuid-${id}`, `16-SAVE${id}-ZR`, suivi.session.profile.id],
  );
  await db.query(`DELETE FROM order_events WHERE order_id = $1 AND kind IN ('call', 'suivi_motif')`, [id]);
  await db.query(`INSERT INTO order_events (order_id, user_id, kind, from_value, to_value, note, at) VALUES ($1, NULL, 'follow_status', 'out_for_delivery', 'alert', $2, now() - interval '4 hours')`, [id, `ZR : ${status}`]);
  return id;
}
/** A confirmed order waiting at the depot (no parcel yet) asking exactly for `from`'s products, in its wilaya, at home. */
async function waitingLike(from: number): Promise<number> {
  const r = (await db.query(`SELECT id FROM orders WHERE conf_status = 'confirmed' AND NOT is_exchange AND NOT (id = ANY($1)) ORDER BY id DESC LIMIT 1`, [[...used]]))[0];
  const to = Number(r.id);
  used.add(to);
  const w = (await db.query('SELECT wilaya_id FROM orders WHERE id = $1', [from]))[0].wilaya_id;
  await db.query(
    `UPDATE orders SET wilaya_id = $2, is_stopdesk = false, stopdesk_id = NULL, follow_status = 'to_prepare', sub_status = NULL, shipped_at = NULL, prepared_at = NULL,
       delivered_at = NULL, tracking = NULL, ext_id = NULL, ext_status = NULL, label_url = NULL, cashed = false WHERE id = $1`,
    [to, w],
  );
  await db.query('DELETE FROM order_items WHERE order_id = $1', [to]);
  await db.query(
    `INSERT INTO order_items (order_id, product_id, variant_id, name, variant_title, qty, unit_price, purchase_price, is_upsell, for_product_id)
     SELECT $2, product_id, variant_id, name, variant_title, qty, unit_price, purchase_price, is_upsell, for_product_id FROM order_items WHERE order_id = $1`,
    [from, to],
  );
  return to;
}
/** a call of the suivi agent, no answer, `hoursAgo` (calls an hour apart are each a try: 3 calls, 60 minutes apart) */
const callAgo = (id: number, hoursAgo: number) =>
  db.query(`INSERT INTO order_events (order_id, user_id, kind, from_value, to_value, note, at) VALUES ($1, $2, 'call', NULL, 'no_answer', 'Pas de réponse', now() - make_interval(hours => $3))`, [id, suivi.session.profile.id, hoursAgo]);
/** ZR delivered it */
async function deliver(id: number) {
  await db.query(`UPDATE orders SET follow_status = 'delivered', sub_status = NULL, delivered_at = now() WHERE id = $1`, [id]);
  await db.query(`INSERT INTO order_events (order_id, user_id, kind, from_value, to_value, note, at) VALUES ($1, NULL, 'follow_status', 'out_for_delivery', 'delivered', 'ZR : Livré', now())`, [id]);
}
/** the customer cancels on the phone: a call saved, then « Annuler » — the alert closed by the team */
const customerCancels = async (id: number) => {
  await call('orders.logCall', suivi, { id });
  await call('suivi.act', suivi, { id, action: 'cancel', by: 'client' });
};
const sauvees = async () => (await call('suivi.list', suivi, { tab: 'traites', pageSize: 500 })) as any;
const saver = async (id: number) => (await db.query(`SELECT ${saverSql('o')} AS who, ${swappedInSql('o')} AS swapped FROM orders o WHERE o.id = $1`, [id]))[0];

test('Swap: ZR’s « Ne répond pas 3 » or « Commande annulée » alone is not enough — the team closes the alert first (its calls, or the customer cancelling on a call)', async () => {
  const a = await zrAlert('Sortie en livraison · Ne répond pas 3');
  const b = await waitingLike(a);
  // no call yet: no « Swap » on its line, and the server says why
  const l: any = await call('suivi.list', suivi, { tab: 'alertes_new', q: await refOf(a) });
  assert.match(String(l.extra[a]?.swapBlock), /3 appels sans réponse, ou le client a annulé au téléphone \(0\/3 appels faits\)/);
  await assert.rejects(call('suivi.swap', suivi, { fromId: a, toId: b }), /Swap seulement quand l’équipe a fermé l’alerte/);
  // two calls: still not
  await callAgo(a, 3);
  await callAgo(a, 2);
  await assert.rejects(call('suivi.swap', suivi, { fromId: a, toId: b }), /\(2\/3 appels faits\)/);
  // the third « Pas de réponse » closes the alert by itself: the swap is made, its line says nothing against it any more
  await call('suivi.callResult', suivi, { id: a, result: 'no_answer' });
  const l2: any = await call('suivi.list', suivi, { tab: 'swap', q: await refOf(a) });
  assert.equal(l2.extra[a]?.swapBlock ?? null, null);
  const r: any = await call('suivi.swap', suivi, { fromId: a, toId: b });
  assert.deepEqual([r.from.subStatus, r.to.subStatus], ['annule_swappe', 'livraison_swappe']);
  // ZR « Commande annulée »: the driver's word — not before the team talked to the customer
  const c = await zrAlert('Sortie en livraison · Commande annulée');
  const d = await waitingLike(c);
  await assert.rejects(call('suivi.swap', suivi, { fromId: c, toId: d }), /Swap seulement quand l’équipe a fermé l’alerte/);
  await customerCancels(c);
  const r2: any = await call('suivi.swap', suivi, { fromId: c, toId: d });
  assert.equal(r2.to.subStatus, 'livraison_swappe');
});

test('« Perdu » with a swap: a ZR parcel never straight from its alert (it is closed first); « annulé trop tôt » never — nothing written', async () => {
  // the customer refused on the phone (a call saved): ZR's parcel is swapped only once the alert is closed (3 Dec 2026)
  const a = await zrAlert('Sortie en livraison · Ne répond pas 3');
  const b = await waitingLike(a);
  await call('orders.logCall', suivi, { id: a });
  await assert.rejects(call('suivi.resolve', suivi, { id: a, outcome: 'lost', motif: 'refused', swapTo: b }), /l’équipe a fermé l’alerte/);
  assert.equal((await db.query('SELECT follow_status FROM orders WHERE id = $1', [a]))[0].follow_status, 'alert', 'still an alert');
  assert.equal((await db.query(`SELECT count(*)::int AS n FROM order_events WHERE order_id = $1 AND kind = 'suivi_motif'`, [a]))[0].n, 0, 'nothing written');
  // closed « Perdu » for his own reason: then the swap
  await call('suivi.resolve', suivi, { id: a, outcome: 'lost', motif: 'refused' });
  const r: any = await call('suivi.swap', suivi, { fromId: a, toId: b });
  assert.equal(r.to.subStatus, 'livraison_swappe', 'swapped');
  // « Injoignable » before the calls, with a reason: lost too early — no swap, nothing written
  const c = await zrAlert('Sortie en livraison · Ne répond pas 3');
  const d = await waitingLike(c);
  await call('orders.logCall', suivi, { id: c });
  await assert.rejects(call('suivi.resolve', suivi, { id: c, outcome: 'lost', motif: 'unreachable', early: true, note: 'numéro coupé', swapTo: d }), /swap seulement quand l’équipe a fermé l’alerte/);
  assert.equal((await db.query('SELECT follow_status FROM orders WHERE id = $1', [c]))[0].follow_status, 'alert', 'still an alert');
  assert.equal((await db.query(`SELECT count(*)::int AS n FROM order_events WHERE order_id = $1 AND kind = 'suivi_motif'`, [c]))[0].n, 0);
});

test('« Commandes sauvées »: a swapped order once delivered — saved by who made the swap, paid to him; not before', async () => {
  const a = await zrAlert('Sortie en livraison · Commande annulée');
  const b = await waitingLike(a);
  await customerCancels(a);
  await call('suivi.swap', suivi, { fromId: a, toId: b });
  // on the road with its new customer: not saved yet
  assert.ok(!(await sauvees()).rows.some((x: any) => x.id === b), 'not before it is delivered');
  await deliver(b);
  const l = await sauvees();
  assert.ok(l.rows.some((x: any) => x.id === b), 'delivered: a « Commande sauvée »');
  assert.equal(l.extra[b].savedHow, 'swap');
  assert.equal(l.extra[b].swapFrom, await refOf(a), 'the order whose customer did not take the parcel');
  assert.equal(l.extra[b].savedBy, suivi.session.profile.name, '« Sauvée par » who made the swap');
  const w = await saver(b);
  assert.equal(w.swapped, true);
  assert.equal(Number(w.who), suivi.session.profile.id, 'paid to who made the swap (the suivi pay, from 1 Dec 2026)');
  assert.equal(((await call('suivi.counts', suivi, {})) as any).traites, l.total, 'the row’s number is the list’s');
  // the first order (its customer did not take it) is never a saved one
  assert.ok(!l.rows.some((x: any) => x.id === a));
});

test('a swap Pilotix saw alone in ZR’s space: saved by who closed the first order « Perdu »; nobody when nobody did', async () => {
  const a = await zrAlert('Sortie en livraison · Commande annulée');
  const b = await waitingLike(a);
  await customerCancels(a);
  await call('suivi.swap', suivi, { fromId: a, toId: b });
  // as when Pilotix reads it in ZR's « Swaps » by itself: nobody's line
  await db.query(`UPDATE order_events SET user_id = NULL WHERE order_id = ANY($1) AND kind IN ('follow_status', 'sub_status')`, [[a, b]]);
  await deliver(b);
  assert.equal((await saver(b)).who, null, 'nobody decided it in Pilotix: nobody paid');
  await db.query(`INSERT INTO order_events (order_id, user_id, kind, from_value, to_value, note, at) VALUES ($1, $2, 'suivi_motif', 'lost', 'refused', 'Refus du client', now() - interval '2 hours')`, [a, suivi.session.profile.id]);
  assert.equal(Number((await saver(b)).who), suivi.session.profile.id, 'the one who closed its alert « Perdu »');
});

test('« Commandes sauvées » counters: Réclamation · Swap · Toutes — a tap shows only those, each line tagged', async () => {
  const all = await sauvees();
  assert.deepEqual(Object.keys(all.buckets).sort(), ['all', 'reclamation', 'swap']);
  assert.equal(all.buckets.all, all.total);
  assert.equal(all.buckets.reclamation + all.buckets.swap, all.total, 'every saved order is one or the other');
  assert.ok(all.buckets.swap >= 1, 'the swaps saved above');
  for (const k of ['reclamation', 'swap'] as const) {
    const one = (await call('suivi.list', suivi, { tab: 'traites', pageSize: 500, bucket: k })) as any;
    assert.equal(one.total, all.buckets[k], `${k}: the filter shows what its counter says`);
    assert.ok(one.rows.every((o: any) => one.extra[o.id].savedHow === (k === 'swap' ? 'swap' : 'relivrer')), `${k}: only those`);
  }
});

test('the Pilotix bubble on ZR’s « Swaps »: the same rule — no order before all the calls, then the orders', async () => {
  const a = await zrAlert('Sortie en livraison · Ne répond pas 3');
  const b = await waitingLike(a);
  const tracking = String((await db.query('SELECT tracking FROM orders WHERE id = $1', [a]))[0].tracking);
  // ZR would take it (« Ne répond pas 3 »), the team never called: the bubble shows no order, and says why
  const before: any = await call('suivi.zrSwapCard', suivi, { tracking });
  assert.equal(before.found, true);
  assert.equal(before.allowed, false);
  assert.match(String(before.why), /3 appels sans réponse, ou le client a annulé au téléphone \(0\/3 appels faits\)/);
  assert.equal(before.cands, undefined, 'no order to copy into ZR');
  // the three calls made (the 3rd closes the alert): the orders that can take it
  await callAgo(a, 3);
  await callAgo(a, 2);
  await call('suivi.callResult', suivi, { id: a, result: 'no_answer' });
  const after: any = await call('suivi.zrSwapCard', suivi, { tracking });
  assert.equal(after.allowed, true);
  assert.ok(after.cands.some((x: any) => x.id === b), 'the waiting order with the same products');
  // ZR « Commande annulée »: not before the team talked to the customer (3 Dec 2026), then the orders
  const c = await zrAlert('Sortie en livraison · Commande annulée');
  await waitingLike(c);
  const t2 = String((await db.query('SELECT tracking FROM orders WHERE id = $1', [c]))[0].tracking);
  assert.equal(((await call('suivi.zrSwapCard', suivi, { tracking: t2 })) as any).allowed, false);
  await customerCancels(c);
  assert.equal(((await call('suivi.zrSwapCard', suivi, { tracking: t2 })) as any).allowed, true);
});
