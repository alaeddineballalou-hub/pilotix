// (3 Dec 2026, the owner: « no swap only goes to swap when reaching three times the client and not respond or client
// cancel after calling him it should go out from suivi to be able to be swapable » — a parcel is in Swap only once the
// team closed its alert: ZR's « Commande annulée » alone keeps it an alert, to call.)
// Suivi › Swap (the owner, 1 Dec 2026: « swap happens in Suivi… in Swap it shows only what can be swapped; once done it
// disappears from there and goes back to En livraison; it counts only once delivered, in Sauvé » — and « for now the
// swap button deactivated, bientôt: continue in ZR, the bubble there »). Every case: what ZR still lets swap is there,
// and there only (never in Nouvelles alertes or En cours); never what ZR sends back already, another company's parcel, a
// parcel swapped twice, or one the team sent back on the road; the bubble on ZR's « Swaps » page says the same; a swap
// seen at ZR leaves Swap for En livraison on its new order, saved once delivered, for the agent who made it.
import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { call, Ctx, Db } from '../index';
import { OTHER_BOUTIQUE } from '../modules/boutiquework';
import { ZR_CARD_FAN } from '../modules/fanout';
import { EMAILS, setup } from './harness';

let db: Db;
let as: (email: string, server?: Ctx['server']) => Promise<Ctx>;
let suivi: Ctx;
const used = new Set<number>();

before(async () => {
  // enough parcels on the road for every case (the swappable / waiting cases of 3 Dec 2026 take three more)
  ({ db, as } = await setup(650));
  suivi = await as(EMAILS.suivi);
});

const companyOf = async (kind: string) => Number((await db.query('SELECT id FROM delivery_companies WHERE kind = $1 ORDER BY id LIMIT 1', [kind]))[0].id);
const row = async (id: number) => (await db.query('SELECT follow_status, sub_status FROM orders WHERE id = $1', [id]))[0];

/** A parcel on the road that became an alert 4 hours ago, its company (ZR by default) saying `status`, followed by the
 *  suivi agent, nobody's call or motif yet. */
async function alertAt(status: string, kind = 'zr'): Promise<number> {
  const r = (
    await db.query(
      `SELECT o.id FROM orders o WHERE o.shipped_at IS NOT NULL AND o.tracking IS NOT NULL AND NOT o.is_exchange AND o.follow_status IN ('shipped', 'out_for_delivery', 'failed')
         AND NOT (o.id = ANY($1)) AND NOT EXISTS (SELECT 1 FROM claims c WHERE c.order_id = o.id) ORDER BY o.id LIMIT 1`,
      [[...used]],
    )
  )[0];
  const id = Number(r.id);
  used.add(id);
  await db.query(
    `UPDATE orders SET company_id = $2, follow_status = 'alert', sub_status = NULL, ext_status = $3, ext_id = $4, tracking = $5, cashed = false,
       follow_agent_id = $6, locked_by = NULL, locked_until = NULL WHERE id = $1`,
    [id, await companyOf(kind), status, `zr-uuid-${id}`, `16-SWT${id}-ZR`, suivi.session.profile.id],
  );
  await db.query(`DELETE FROM order_events WHERE order_id = $1 AND (kind IN ('call', 'suivi_motif') OR (kind = 'follow_status' AND to_value = 'alert'))`, [id]);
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
/** a call of the suivi agent, no answer, `hoursAgo` (an hour apart: each one a try) */
const callAgo = (id: number, hoursAgo: number) =>
  db.query(`INSERT INTO order_events (order_id, user_id, kind, from_value, to_value, note, at) VALUES ($1, $2, 'call', NULL, 'no_answer', 'Pas de réponse', now() - make_interval(hours => $3))`, [id, suivi.session.profile.id, hoursAgo]);
/** the customer cancels on the phone: a call saved (the phone button), then « Annuler » — the alert closed by the team */
const customerCancels = async (id: number, who: Ctx = suivi) => {
  await call('orders.logCall', who, { id });
  await call('suivi.act', who, { id, action: 'cancel', by: 'client' });
};
/** `to` got the parcel of `from` (a swap made at ZR, a day ago) */
const swappedFrom = (to: number, from: number) =>
  db.query(`INSERT INTO order_events (order_id, user_id, kind, from_value, to_value, note, data, at) VALUES ($1, NULL, 'follow_status', 'to_prepare', 'out_for_delivery', 'Swap', jsonb_build_object('swap_from', $2::bigint), now() - interval '1 day')`, [to, from]);
const list = async (tab: string, extra: Record<string, unknown> = {}, who: Ctx = suivi) => (await call('suivi.list', who, { tab, pageSize: 500, ...extra })) as any;
const idsOf = async (tab: string, extra: Record<string, unknown> = {}) => ((await list(tab, extra)).rows as any[]).map((r) => r.id as number);
const counts = async () => (await call('suivi.counts', suivi, {})) as any;
const card = async (id: number, who: Ctx = suivi) => (await call('suivi.zrSwapCard', who, { tracking: String((await db.query('SELECT tracking FROM orders WHERE id = $1', [id]))[0].tracking) })) as any;
/** ZR as Pilotix reads it (its « track »): `status` for every parcel asked, and a swap made in its own space if given */
const zrSays = (status: () => string, swapped?: () => unknown, swapOk?: () => boolean) =>
  ({
    courier: async (action: string, args: any) => {
      if (action === 'track')
        return args.items.map((it: any) => ({
          id: it.id,
          key: 'sortie_en_livraison',
          status: status(),
          at: null,
          ...(swapped ? { swapped: { ...(swapped() as object), extId: it.extId } } : {}),
          // ZR's own « swap.isEligibleForSwap » (the owner, 3 Dec 2026)
          ...(swapOk ? { swapOk: swapOk() } : {}),
        }));
      if (action === 'services') return [{ key: 'swapSameCity', price: 50 }, { key: 'swapOtherCity', price: 100 }];
      return null;
    },
    meta: async () => null,
    hashPassword: async (s: string) => s,
    publicUrl: 'https://pilotix.example',
  }) as unknown as Ctx['server'];

test('ZR « Commande annulée » alone: an alert to call, not in Swap; the customer cancelling on a call: in Swap only, counted there, « Client a annulé »', async () => {
  const a = await alertAt('Sortie en livraison · Commande annulée');
  assert.ok(!(await idsOf('swap')).includes(a), 'the driver’s word alone: no swap');
  assert.ok((await idsOf('alertes_new')).includes(a), 'a new alert, to call');
  const c0 = await card(a);
  assert.equal(c0.allowed, false);
  assert.match(String(c0.why), /l’équipe a fermé l’alerte/);
  const before = await counts();
  await customerCancels(a);
  const s = await list('swap');
  assert.ok(s.rows.some((r: any) => r.id === a), 'in Swap');
  assert.equal(s.extra[a].swapWhy, 'client');
  // its counter (the owner, 3 Dec 2026, choice 1 « Compteurs »): an order waits for it, or none yet
  assert.equal(s.extra[a].bucket, s.extra[a].match ? 'swappable' : 'nomatch');
  assert.ok((await idsOf('swap', { bucket: s.extra[a].bucket })).includes(a));
  assert.ok(!(await idsOf('swap', { bucket: s.extra[a].bucket === 'swappable' ? 'nomatch' : 'swappable' })).includes(a));
  assert.ok(!(await idsOf('alertes_new')).includes(a), 'not a new alert');
  assert.ok(!(await idsOf('alertes_encours')).includes(a), 'not in progress');
  const after = await counts();
  assert.equal(after.swap, before.swap + 1);
  assert.equal(after.alertes_new + after.alertes_encours, before.alertes_new + before.alertes_encours - 1, 'out of the alerts, never counted with them');
  assert.equal(after.swap, s.total, 'the row’s number is the list’s');
  assert.equal(s.buckets.all, s.total);
  assert.equal(s.buckets.swappable + s.buckets.nomatch, s.total, 'every line is one or the other');
  // the bubble on ZR's « Swaps »: the same, with the orders that can take it
  const b = await waitingLike(a);
  const c = await card(a);
  assert.equal(c.allowed, true);
  assert.ok(c.cands.some((x: any) => x.id === b));
});

test('ZR « Ne répond pas 3 »: an alert until the team’s 3 calls, then in Swap (« Ne répond pas »); the bubble the same', async () => {
  const a = await alertAt('Sortie en livraison · Ne répond pas 3');
  assert.ok(!(await idsOf('swap')).includes(a), 'not before the calls');
  assert.ok((await idsOf('alertes_new')).includes(a), 'a new alert to call');
  const c0 = await card(a);
  assert.equal(c0.allowed, false);
  assert.match(String(c0.why), /3 appels sans réponse, ou le client a annulé au téléphone \(0\/3 appels faits\)/);
  await callAgo(a, 3);
  await callAgo(a, 2);
  assert.ok(!(await idsOf('swap')).includes(a), '2 calls: not yet');
  assert.ok((await idsOf('alertes_encours')).includes(a), 'called: in progress');
  // the 3rd « Pas de réponse » closes the alert by itself
  await call('suivi.callResult', suivi, { id: a, result: 'no_answer' });
  const s = await list('swap');
  assert.ok(s.rows.some((r: any) => r.id === a), 'the 3 calls made: in Swap');
  assert.equal(s.extra[a].swapWhy, 'calls');
  assert.ok(!(await idsOf('alertes_encours')).includes(a), 'out of En cours');
  assert.equal((await card(a)).allowed, true);
});

test('« Annuler » (Perdu) after a call: for the customer’s own reason, in Swap « Client a annulé »; before any call: refused; too early (not his reason) never', async () => {
  const a = await alertAt('Sortie en livraison · Ne répond pas 3');
  await assert.rejects(call('suivi.resolve', suivi, { id: a, outcome: 'lost', motif: 'refused' }), /appelez d’abord le client/);
  await call('orders.logCall', suivi, { id: a });
  await call('suivi.resolve', suivi, { id: a, outcome: 'lost', motif: 'refused' });
  assert.equal((await row(a)).follow_status, 'returning');
  const s = await list('swap');
  assert.ok(s.rows.some((r: any) => r.id === a), 'ZR still has it at its destination: in Swap');
  assert.equal(s.extra[a].swapWhy, 'client', 'the customer said no himself');
  // « Annuler » (since 1 Dec 2026 its own button): the customer said it on the phone — a call saved first (3 Dec 2026)
  const c = await alertAt('Sortie en livraison · Ne répond pas 3');
  await assert.rejects(call('suivi.act', suivi, { id: c, action: 'cancel', by: 'client' }), /appelez d’abord le client/);
  await customerCancels(c);
  const s2 = await list('swap');
  assert.ok(s2.rows.some((r: any) => r.id === c), '« Annuler » after the call: in Swap at once');
  assert.equal(s2.extra[c].swapWhy, 'client');
  assert.equal((await card(c)).allowed, true);
  const b = await alertAt('Sortie en livraison · Ne répond pas 3');
  await call('orders.logCall', suivi, { id: b });
  await call('suivi.resolve', suivi, { id: b, outcome: 'lost', motif: 'unreachable', early: true, note: 'numéro coupé' });
  assert.ok(!(await idsOf('swap')).includes(b), 'cancelled too early: no swap');
  assert.match(String((await card(b)).why), /3 appels sans réponse/);
});

test('ZR « Ne répond pas 3 », the team’s 3 « Pas de réponse »: the alert cancels itself and the parcel goes to Swap', async () => {
  const a = await alertAt('Sortie en livraison · Ne répond pas 3');
  for (const n of [1, 2]) {
    const r: any = await call('suivi.callResult', suivi, { id: a, result: 'no_answer' });
    assert.equal(r.cancelled, null, `try ${n}`);
    assert.ok((await idsOf('alertes_encours')).includes(a), 'still an alert to call');
  }
  const r: any = await call('suivi.callResult', suivi, { id: a, result: 'no_answer' });
  assert.deepEqual(r.cancelled, { tries: 3, swap: true }, 'cancelled, and ZR still takes a swap');
  assert.equal((await row(a)).follow_status, 'returning');
  const s = await list('swap');
  assert.ok(s.rows.some((x: any) => x.id === a), 'in Swap');
  assert.equal(s.extra[a].swapWhy, 'calls', '« Ne répond pas »: never answered the calls');
  assert.equal((await card(a)).allowed, true);
});

test('never in Swap: ZR sending it back already, another delivery company, a parcel swapped twice — the bubble says why', async () => {
  // PX1250: ZR's « Commande annulée » on its way back already — nothing to swap any more
  const back = await alertAt('Dispatch dans une autre wilaya · Commande annulée');
  await customerCancels(back);
  assert.ok(!(await idsOf('swap')).includes(back));
  assert.equal((await card(back)).allowed, false);
  // another company (no swap API): its swap by hand is « bientôt » (the owner, 1 Dec 2026)
  const kind = (await db.query(`SELECT kind FROM delivery_companies WHERE kind NOT IN ('zr', 'own') ORDER BY id LIMIT 1`))[0].kind;
  const other = await alertAt('Sortie en livraison · Commande annulée', kind);
  await db.query(`UPDATE orders SET follow_status = 'returning' WHERE id = $1`, [other]);
  assert.ok(!(await idsOf('swap')).includes(other), 'another company');
  // ZR: 2 swaps at most — the parcel already went to two other customers
  const x = await alertAt('Sortie en livraison · Commande annulée');
  const y = await alertAt('Sortie en livraison · Commande annulée');
  const z = await alertAt('Sortie en livraison · Commande annulée');
  await customerCancels(y);
  await customerCancels(z);
  await swappedFrom(y, x);
  await swappedFrom(z, y);
  const ids = await idsOf('swap');
  assert.ok(!ids.includes(z), 'swapped twice');
  assert.ok(ids.includes(y), 'once: still');
  const c = await card(z);
  assert.equal(c.allowed, false);
  assert.match(String(c.why), /Déjà swappé 2 fois : ZR n’en permet que 2/);
});

test('sent back on the road by the team (« Relivrer », « Modifier »): out of Swap; ZR’s new « Commande annulée »: an alert again, in Swap once the team closes it', async () => {
  const a = await alertAt('Sortie en livraison · Commande annulée');
  assert.ok(!(await idsOf('swap')).includes(a), 'an alert to call first');
  // « Relivrer »: ZR's « Commande annulée » is still its last word, but older than the team's choice
  await db.query(`UPDATE orders SET follow_status = 'out_for_delivery', sub_status = 'alert_traitee' WHERE id = $1`, [a]);
  assert.ok(!(await idsOf('swap')).includes(a), 'relivré: not to swap');
  assert.match(String((await card(a)).why), /Relivré par l’équipe/);
  // « Modifier » the same
  await db.query(`UPDATE orders SET sub_status = 'alert_modifiee' WHERE id = $1`, [a]);
  assert.ok(!(await idsOf('swap')).includes(a), 'modifié: not to swap');
  assert.match(String((await card(a)).why), /Modifié par l’équipe/);
  // ZR's livreur goes out again, and the customer cancels again: ZR's new words
  let status = 'Sortie en livraison';
  const live = await as(EMAILS.suivi, zrSays(() => status));
  await call('delivery.syncOne', live, { orderId: a });
  assert.equal((await row(a)).follow_status, 'out_for_delivery', 'on the road');
  assert.ok(!(await idsOf('swap')).includes(a));
  status = 'Sortie en livraison · Commande annulée';
  await call('delivery.syncOne', live, { orderId: a });
  assert.deepEqual(await row(a), { follow_status: 'alert', sub_status: null });
  assert.ok(!(await idsOf('swap')).includes(a), 'an alert again, to call');
  await customerCancels(a);
  assert.ok((await idsOf('swap')).includes(a), 'the customer cancels on a call: in Swap again');
});

test('a swap made in ZR with the bubble: out of Swap, its new order « En livraison »; delivered, a « Commande sauvée » for the agent', async () => {
  const a = await alertAt('Sortie en livraison · Commande annulée');
  const b = await waitingLike(a);
  await db.query(`UPDATE orders SET phone = '0661000444', phone2 = NULL WHERE id = $1`, [b]);
  const total = Math.round(Number((await db.query('SELECT total FROM orders WHERE id = $1', [b]))[0].total));
  await customerCancels(a);
  assert.ok((await idsOf('swap')).includes(a));
  // the bubble reads the parcel again once ZR's « Continuer » is pressed: in the agent's name
  const live = await as(EMAILS.suivi, zrSays(() => 'Sortie en livraison · Commande annulée', () => ({ count: 1, at: null, name: 'Nouveau client', phones: ['+213661000444'], amount: total, tracking: '19-SWT-NEW-ZR' })));
  const r: any = await call('delivery.syncOne', live, { orderId: a });
  assert.equal(r.swaps.length, 1);
  assert.deepEqual(await row(a), { follow_status: 'cancelled', sub_status: 'annule_swappe' });
  assert.deepEqual(await row(b), { follow_status: 'out_for_delivery', sub_status: 'livraison_swappe' });
  const ids = await idsOf('swap');
  assert.ok(!ids.includes(a) && !ids.includes(b), 'out of Swap');
  // on the road with its new customer: not saved yet (« it counts only once delivered »)
  assert.ok(!(await idsOf('traites')).includes(b));
  await db.query(`UPDATE orders SET follow_status = 'delivered', sub_status = NULL, delivered_at = now() WHERE id = $1`, [b]);
  await db.query(`INSERT INTO order_events (order_id, user_id, kind, from_value, to_value, note, at) VALUES ($1, NULL, 'follow_status', 'out_for_delivery', 'delivered', 'ZR : Livré', now())`, [b]);
  const l = await list('traites');
  assert.ok(l.rows.some((x: any) => x.id === b), 'delivered: a « Commande sauvée »');
  assert.equal(l.extra[b].savedHow, 'swap');
  assert.equal(l.extra[b].savedBy, suivi.session.profile.name, 'the agent who made it with the bubble (paid to him)');
});

test('Swap’s « Commandes qui attendent »: the confirmed orders at the depot asking for exactly its products', async () => {
  const a = await alertAt('Sortie en livraison · Commande annulée');
  await customerCancels(a);
  const waiting = async () => Number((await list('swap')).extra[a].waiting);
  const b = await waitingLike(a);
  const n = await waiting();
  assert.ok(n >= 1, 'the waiting order with its products');
  // one more of a product: another parcel, never this one
  const line = Number((await db.query('SELECT min(id) AS id FROM order_items WHERE order_id = $1', [b]))[0].id);
  await db.query('UPDATE order_items SET qty = qty + 1 WHERE id = $1', [line]);
  assert.equal(await waiting(), n - 1);
  await db.query('UPDATE order_items SET qty = qty - 1 WHERE id = $1', [line]);
  assert.equal(await waiting(), n);
  // sent already (it has its own parcel on the road): no longer waiting
  await db.query(`UPDATE orders SET shipped_at = now(), follow_status = 'shipped' WHERE id = $1`, [b]);
  assert.equal(await waiting(), n - 1);
});

test('ZR’s own « no » wins (the owner, 3 Dec 2026: 16-S9ZRCA7RJ0-ZR in Pilotix’s Swap, not in ZR’s): « Confirmé au bureau » at its sorting center — out of Swap and the bubble; its « yes » again: back', async () => {
  const a = await alertAt('Confirmé au bureau · Ne répond pas 3');
  // the customer said no on the phone: the team cancelled it (« En retour » by a person, after its call), ZR still has it
  await call('orders.logCall', suivi, { id: a });
  await call('suivi.act', suivi, { id: a, action: 'cancel', by: 'client' });
  assert.equal((await row(a)).follow_status, 'returning');
  assert.ok((await idsOf('swap')).includes(a), 'ZR has not said yet: its words decide, in Swap');
  // ZR reads it again: the same words (« Confirmé au bureau » is written at its sorting center too), and its own « no »
  let ok = false;
  const live = await as(EMAILS.suivi, zrSays(() => 'Confirmé au bureau · Ne répond pas 3', undefined, () => ok));
  await call('delivery.syncOne', live, { orderId: a });
  assert.equal((await db.query('SELECT ext_swap_ok FROM orders WHERE id = $1', [a]))[0].ext_swap_ok, false, 'ZR’s answer is kept');
  assert.equal((await row(a)).follow_status, 'returning', 'nothing else moves');
  assert.ok(!(await idsOf('swap')).includes(a), 'ZR no longer swaps it: out of Swap');
  assert.ok(!(await idsOf('alertes_new')).includes(a) && !(await idsOf('alertes_encours')).includes(a), 'and in no alert list');
  const c = await card(a);
  assert.equal(c.allowed, false, 'the bubble on ZR’s « Swaps » says the same');
  assert.match(String(c.why), /ne le swappe plus/);
  // ZR says yes again: in Swap again
  ok = true;
  await call('delivery.syncOne', live, { orderId: a });
  assert.equal((await db.query('SELECT ext_swap_ok FROM orders WHERE id = $1', [a]))[0].ext_swap_ok, true);
  assert.ok((await idsOf('swap')).includes(a), 'ZR’s yes: in Swap');
  assert.equal((await card(a)).allowed, true);
  // ZR's « no » is about that parcel only: a swap taking it elsewhere forgets it on both orders
  ok = false;
  await call('delivery.syncOne', live, { orderId: a });
  assert.equal((await db.query('SELECT ext_swap_ok FROM orders WHERE id = $1', [a]))[0].ext_swap_ok, false);
  const b = await waitingLike(a);
  const total = Math.round(Number((await db.query('SELECT total FROM orders WHERE id = $1', [b]))[0].total));
  await db.query(`UPDATE orders SET phone = '0661000555', phone2 = NULL WHERE id = $1`, [b]);
  const moved = await as(EMAILS.suivi, zrSays(() => 'Confirmé au bureau · Ne répond pas 3', () => ({ count: 1, at: null, name: 'Nouveau client', phones: ['+213661000555'], amount: total, tracking: '16-SWT-NOK-ZR' }), () => false));
  const r: any = await call('delivery.syncOne', moved, { orderId: a });
  assert.equal(r.swaps.length, 1, 'the swap made in ZR is seen');
  for (const id of [a, b]) assert.equal((await db.query('SELECT ext_swap_ok FROM orders WHERE id = $1', [id]))[0].ext_swap_ok, null, 'a new tracking: ZR’s old answer forgotten');
});

test('« Swappable » / « En attente de match » (the owner, 3 Dec 2026, choice 1 « Compteurs »): one order for one parcel — two parcels and one order: one swap; two orders: two', async () => {
  const a = await alertAt('Sortie en livraison · Commande annulée');
  const b = await alertAt('Sortie en livraison · Commande annulée');
  // in Swap once the team closed their alerts (the owner, 3 Dec 2026)
  await customerCancels(a);
  await customerCancels(b);
  // both ask for exactly the same products, a quantity no order of the demo asks for, in the same wilaya
  await db.query('UPDATE order_items SET qty = 37 WHERE order_id = $1', [a]);
  const w = (await db.query('SELECT wilaya_id FROM orders WHERE id = $1', [a]))[0].wilaya_id;
  await db.query('UPDATE orders SET wilaya_id = $2 WHERE id = $1', [b, w]);
  await db.query('DELETE FROM order_items WHERE order_id = $1', [b]);
  await db.query(
    `INSERT INTO order_items (order_id, product_id, variant_id, name, variant_title, qty, unit_price, purchase_price, is_upsell, for_product_id)
     SELECT $2, product_id, variant_id, name, variant_title, qty, unit_price, purchase_price, is_upsell, for_product_id FROM order_items WHERE order_id = $1`,
    [a, b],
  );
  const s0 = await list('swap');
  for (const id of [a, b]) {
    assert.equal(s0.extra[id].waiting, 0, 'no order asks for them yet');
    assert.equal(s0.extra[id].match, null);
    assert.equal(s0.extra[id].bucket, 'nomatch', '« En attente de match »');
  }
  assert.equal(s0.buckets.swappable + s0.buckets.nomatch, s0.total);
  // one order for them: one swap only
  const x = await waitingLike(a);
  const s1 = await list('swap');
  assert.equal(s1.extra[a].waiting, 1);
  assert.equal(s1.extra[b].waiting, 1, 'both could take it');
  const got = [a, b].filter((id) => s1.extra[id].bucket === 'swappable');
  assert.equal(got.length, 1, 'one order: one swap, the other waits');
  const other = got[0] === a ? b : a;
  assert.equal(s1.extra[got[0]].match.id, x);
  assert.equal(s1.extra[got[0]].match.ref, (await db.query('SELECT ref FROM orders WHERE id = $1', [x]))[0].ref);
  assert.equal(s1.extra[other].bucket, 'nomatch');
  assert.equal(s1.buckets.swappable, s0.buckets.swappable + 1, 'the counter: one more to swap');
  assert.ok((await idsOf('swap', { bucket: 'swappable' })).includes(got[0]), 'its counter is a filter');
  assert.ok((await idsOf('swap', { bucket: 'nomatch' })).includes(other));
  const rows = (await list('swap')).rows.map((r: any) => r.id);
  assert.ok(rows.indexOf(got[0]) < rows.indexOf(other), 'the ones to swap now first');
  // a search showing only the other one says the same: who takes the order is decided over the whole list
  const trk = String((await db.query('SELECT tracking FROM orders WHERE id = $1', [other]))[0].tracking);
  const only = await list('swap', { q: trk });
  assert.ok(only.rows.some((r: any) => r.id === other), 'found by its tracking');
  assert.equal(only.extra[other].bucket, 'nomatch', 'a search never gives it the order the other one takes');
  // a second order: each its own
  const y = await waitingLike(a);
  const s2 = await list('swap');
  assert.equal(s2.extra[a].bucket, 'swappable');
  assert.equal(s2.extra[b].bucket, 'swappable');
  assert.deepEqual(new Set([s2.extra[a].match.id, s2.extra[b].match.id]), new Set([x, y]), 'never the same order twice');
});

test('who sees Swap: a confirmation agent her own orders’ parcels only; a marketer never', async () => {
  const samira = await as(EMAILS.conf);
  const rania = await as(EMAILS.conf2);
  const mine = await alertAt('Sortie en livraison · Commande annulée');
  const hers = await alertAt('Sortie en livraison · Commande annulée');
  await db.query('UPDATE orders SET agent_id = $2 WHERE id = $1', [mine, samira.session.profile.id]);
  await db.query('UPDATE orders SET agent_id = $2 WHERE id = $1', [hers, rania.session.profile.id]);
  await customerCancels(mine);
  await customerCancels(hers);
  const ids = ((await list('swap', {}, samira)).rows as any[]).map((r) => r.id);
  assert.ok(ids.includes(mine), 'her own order’s parcel');
  assert.ok(!ids.includes(hers), 'never another agent’s');
  await assert.rejects(call('suivi.list', await as(EMAILS.marketer), { tab: 'swap' }));
});

test('the bubble over several stores (« Tous les vendeurs », « Toutes les boutiques »): the store that has the parcel, with it', () => {
  const s = (id: number) => ({ id, name: `Boutique ${id}` });
  const parcel = { id: 7, ref: 'PX7' };
  assert.deepEqual(ZR_CARD_FAN.merge([{ seller: s(1), out: { found: false } }, { seller: s(2), out: { found: true, allowed: true, parcel } }], {}), { found: true, allowed: true, parcel, seller: s(2) });
  // the one that lets swap first (an order id is each store's own: the tracking number is the parcel)
  assert.equal(ZR_CARD_FAN.merge([{ seller: s(1), out: { found: true, allowed: false, parcel } }, { seller: s(2), out: { found: true, allowed: true, parcel } }], {}).seller.id, 2);
  assert.equal(ZR_CARD_FAN.merge([{ seller: s(1), out: { found: true, allowed: false, parcel } }], {}).seller.id, 1);
  assert.deepEqual(ZR_CARD_FAN.merge([{ seller: s(1), out: { found: false } }], {}), { found: false });
  assert.deepEqual(ZR_CARD_FAN.merge([], {}), { found: false });
  // an order of another boutique: the bubble's card and « Relire » run there
  assert.ok(OTHER_BOUTIQUE.has('suivi.zrSwapCard') && OTHER_BOUTIQUE.has('delivery.syncOne'));
});
