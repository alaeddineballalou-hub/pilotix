// LOCKED — the owner's Suivi rules (1 Dec 2026: « make sure no other chat can override the logic we did here »).
// Do not change or remove what this file checks to make another change pass. Changing one of these rules needs the
// owner's own words, quoted in a commit message as « owner-rule: <his words, date> »: the night deploy refuses a line
// of this file changed or removed without it (.github/workflows/deploy.yml). Adding a new check here is fine.
// The list in words: CLAUDE.md › « Locked rules: Suivi ».
import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { call, Ctx, Db } from '../index';
import { relivreSql, relivreurSql } from '../modules/alerttouch';
import { EMAILS, setup } from './harness';

let db: Db;
let as: (email: string, server?: Ctx['server']) => Promise<Ctx>;
let suivi: Ctx;
const used = new Set<number>();

before(async () => {
  ({ db, as } = await setup(400));
  suivi = await as(EMAILS.suivi);
});

const companyOf = async (kind: string) => Number((await db.query('SELECT id FROM delivery_companies WHERE kind = $1 ORDER BY id LIMIT 1', [kind]))[0].id);
const st = async (id: number) => (await db.query('SELECT follow_status, sub_status FROM orders WHERE id = $1', [id]))[0];

/** A parcel at its destination that became an alert 4 hours ago, its company (ZR by default) saying `status`, followed
 *  by the suivi agent; no call, motif, réclamation or change yet. */
async function alertAt(status: string, kind = 'zr'): Promise<number> {
  const r = (
    await db.query(
      `SELECT o.id FROM orders o WHERE o.shipped_at IS NOT NULL AND o.tracking IS NOT NULL AND NOT o.is_exchange AND o.follow_status IN ('shipped', 'out_for_delivery', 'failed')
         AND NOT (o.id = ANY($1)) AND NOT EXISTS (SELECT 1 FROM claims c WHERE c.order_id = o.id) AND NOT EXISTS (SELECT 1 FROM parcel_changes p WHERE p.order_id = o.id)
       ORDER BY o.id LIMIT 1`,
      [[...used]],
    )
  )[0];
  const id = Number(r.id);
  used.add(id);
  await db.query(
    `UPDATE orders SET company_id = $2, follow_status = 'alert', sub_status = NULL, ext_status = $3, ext_id = $4, tracking = $5, cashed = false,
       is_stopdesk = false, stopdesk_id = NULL, livreur_id = NULL, delivered_at = NULL, follow_agent_id = $6, locked_by = NULL, locked_until = NULL WHERE id = $1`,
    [id, await companyOf(kind), status, `zr-uuid-${id}`, `16-OWN${id}-ZR`, suivi.session.profile.id],
  );
  await db.query(`DELETE FROM order_events WHERE order_id = $1 AND (kind IN ('call', 'suivi_motif') OR (kind = 'follow_status' AND to_value = 'alert'))`, [id]);
  await db.query(`INSERT INTO order_events (order_id, user_id, kind, from_value, to_value, note, at) VALUES ($1, NULL, 'follow_status', 'out_for_delivery', 'alert', $2, now() - interval '4 hours')`, [id, `ZR : ${status}`]);
  return id;
}
/** ZR delivered it (its own news) */
async function deliver(id: number) {
  await db.query(`UPDATE orders SET follow_status = 'delivered', sub_status = NULL, delivered_at = now() WHERE id = $1`, [id]);
  await db.query(`INSERT INTO order_events (order_id, user_id, kind, from_value, to_value, note, at) VALUES ($1, NULL, 'follow_status', 'out_for_delivery', 'delivered', 'ZR : Livré', now() + interval '1 second')`, [id]);
}
/** the suivi agent, with ZR answering as told */
const withZr = (answer: (action: string, args: any) => unknown) =>
  as(EMAILS.suivi, { courier: async (action: string, args: any) => answer(action, args), meta: async () => null, hashPassword: async (v: string) => v, publicUrl: 'https://pilotix.example' } as any);
const list = async (tab: string, extra: Record<string, unknown> = {}) => (await call('suivi.list', suivi, { tab, pageSize: 500, ...extra })) as any;
const idsOf = async (tab: string) => ((await list(tab)).rows as any[]).map((r) => r.id as number);
const card = async (id: number) => (await call('suivi.zrSwapCard', suivi, { tracking: String((await db.query('SELECT tracking FROM orders WHERE id = $1', [id]))[0].tracking) })) as any;

test('LOCKED « Relivrer »: the réclamation first, then « En livraison »; ZR not taking it keeps the alert', async () => {
  const id = await alertAt('Sortie en livraison · Ne répond pas 2');
  const refuses = await withZr((action) => {
    if (action === 'claim') throw new Error('Colis déjà en retour');
    return null;
  });
  await assert.rejects(call('suivi.resolve', refuses, { id, outcome: 'resolved', motif: 'driver_rude' }), /Le colis reste en alerte/);
  assert.deepEqual(await st(id), { follow_status: 'alert', sub_status: null });
  const takes = await withZr((action) => (action === 'claim' ? { extId: 'zr-claim-own', extRef: '16-OWN-R', status: 'En attente de traitement', category: null } : null));
  await call('suivi.resolve', takes, { id, outcome: 'resolved', motif: 'driver_rude' });
  assert.deepEqual(await st(id), { follow_status: 'out_for_delivery', sub_status: 'alert_traitee' });
  // the driver's three reasons are « Relivrer »'s; an address, a phone or a desk is « Modifier »'s
  const motifs: any = await call('suivi.motifs', suivi, {});
  const keys = (motifs.resolved as any[]).filter((m) => m.on).map((m) => m.key);
  for (const k of ['driver_rude', 'driver_cancelled', 'driver_no_call']) assert.ok(keys.includes(k), k);
});

test('LOCKED « Modifier »: back « En livraison » at once, no réclamation; delivered: « Sauvé », paid to who asked', async () => {
  const id = await alertAt('Sortie en livraison · Ne répond pas 2');
  const total = Number((await db.query('SELECT total FROM orders WHERE id = $1', [id]))[0].total);
  await call('parcel.change', suivi, { orderId: id, kind: 'amount', amount: total - 300, note: 'remise' });
  assert.deepEqual(await st(id), { follow_status: 'out_for_delivery', sub_status: 'alert_modifiee' });
  assert.equal((await db.query('SELECT count(*)::int AS n FROM claims WHERE order_id = $1', [id]))[0].n, 0);
  await deliver(id);
  const w = (await db.query(`SELECT ${relivreSql('o')} AS back, ${relivreurSql('o')} AS paid FROM orders o WHERE o.id = $1`, [id]))[0];
  assert.equal(w.back, true, '« Sauvé »');
  assert.equal(Number(w.paid), suivi.session.profile.id, 'paid like « Relivrer »');
});

test('LOCKED « Pas de réponse »: the next try at once; « Occupé » and the phone button keep it; the last one cancels the alert', async () => {
  const kind = (await db.query(`SELECT kind FROM delivery_companies WHERE kind NOT IN ('zr', 'own') ORDER BY id LIMIT 1`))[0].kind;
  const id = await alertAt('Client injoignable', kind);
  const tries = async () => (await list('alertes_encours')).extra[id]?.tries;
  await call('suivi.callResult', suivi, { id, result: 'no_answer' });
  assert.equal((await tries()).done, 1);
  await call('suivi.callResult', suivi, { id, result: 'busy' });
  await call('orders.logCall', suivi, { id });
  assert.equal((await tries()).done, 1, '« Occupé » and the phone button: the same try');
  await call('suivi.callResult', suivi, { id, result: 'no_answer' });
  assert.equal((await tries()).done, 2, 'tentative 2 at once');
  const r: any = await call('suivi.callResult', suivi, { id, result: 'no_answer' });
  assert.equal(r.cancelled?.tries, 3, 'the 3rd cancels it by itself');
  assert.equal((await st(id)).follow_status, 'returning');
  const m = (await db.query(`SELECT user_id, from_value, to_value FROM order_events WHERE order_id = $1 AND kind = 'suivi_motif' ORDER BY id DESC LIMIT 1`, [id]))[0];
  assert.deepEqual([m.from_value, m.to_value, Number(m.user_id)], ['lost', 'unreachable', suivi.session.profile.id], '« Perdu · Injoignable », the agent’s');
});

// Changed 3 Dec 2026 — the owner: « no swap only goes to swap when reaching three times the client and not respond or
// client cancel after calling him it should go out from suivi to be able to be swapable » (ZR's « Commande annulée » let a
// swap at once before)
test('LOCKED Suivi › Swap: only once the team closed the alert (its calls unanswered, or the customer cancelling on a call), only what ZR can still swap, and only there; swapped: « En livraison », « Sauvé » once delivered', async () => {
  // ZR « Commande annulée » alone (the driver's word): an alert to call, never in Swap; the bubble on ZR's « Swaps » the same
  const a = await alertAt('Sortie en livraison · Commande annulée');
  assert.ok(!(await idsOf('swap')).includes(a));
  assert.ok((await idsOf('alertes_new')).includes(a), 'a new alert, to call');
  assert.equal((await card(a)).allowed, false);
  // the customer cancels on a call (the phone button, then « Annuler »): out of the alerts, in Swap only; the bubble too
  await call('orders.logCall', suivi, { id: a });
  await call('suivi.act', suivi, { id: a, action: 'cancel', by: 'client' });
  assert.ok((await idsOf('swap')).includes(a));
  assert.ok(!(await idsOf('alertes_new')).includes(a) && !(await idsOf('alertes_encours')).includes(a));
  assert.equal((await card(a)).allowed, true);
  // ZR « Ne répond pas 3 »: only after the team's 3 « Pas de réponse » (then the alert cancels itself, into Swap)
  const b = await alertAt('Sortie en livraison · Ne répond pas 3');
  assert.ok(!(await idsOf('swap')).includes(b));
  for (let n = 0; n < 3; n++) await call('suivi.callResult', suivi, { id: b, result: 'no_answer' });
  assert.ok((await idsOf('swap')).includes(b));
  // never: on its way back, sent back on the road by the team, a 3rd swap, another company — each closed by the team
  // first where it matters, so only its own reason keeps it out
  const closes = async (id: number) => {
    await call('orders.logCall', suivi, { id });
    await call('suivi.act', suivi, { id, action: 'cancel', by: 'client' });
  };
  const back = await alertAt('Dispatch dans une autre wilaya · Commande annulée');
  await closes(back);
  const relivre = await alertAt('Sortie en livraison · Commande annulée');
  await db.query(`UPDATE orders SET follow_status = 'out_for_delivery', sub_status = 'alert_traitee' WHERE id = $1`, [relivre]);
  const [x, y, z] = [await alertAt('Sortie en livraison · Commande annulée'), await alertAt('Sortie en livraison · Commande annulée'), await alertAt('Sortie en livraison · Commande annulée')];
  await closes(z);
  const swapped = (to: number, from: number) =>
    db.query(`INSERT INTO order_events (order_id, user_id, kind, from_value, to_value, note, data, at) VALUES ($1, NULL, 'follow_status', 'to_prepare', 'out_for_delivery', 'Swap', jsonb_build_object('swap_from', $2::bigint), now() - interval '1 day')`, [to, from]);
  await swapped(y, x);
  await swapped(z, y);
  const kind = (await db.query(`SELECT kind FROM delivery_companies WHERE kind NOT IN ('zr', 'own') ORDER BY id LIMIT 1`))[0].kind;
  const other = await alertAt('Sortie en livraison · Commande annulée', kind);
  await db.query(`UPDATE orders SET follow_status = 'returning' WHERE id = $1`, [other]);
  const ids = await idsOf('swap');
  for (const [n, id] of Object.entries({ back, relivre, z, other })) assert.ok(!ids.includes(id), n);
  // a swap made in ZR (the bubble): the parcel on its new order « En livraison », out of Swap; delivered: « Sauvé »
  const to = Number(
    (await db.query(`SELECT id FROM orders WHERE conf_status = 'confirmed' AND NOT is_exchange AND NOT (id = ANY($1)) ORDER BY id DESC LIMIT 1`, [[...used]]))[0].id,
  );
  used.add(to);
  const w = (await db.query('SELECT wilaya_id FROM orders WHERE id = $1', [a]))[0].wilaya_id;
  await db.query(
    `UPDATE orders SET wilaya_id = $2, is_stopdesk = false, stopdesk_id = NULL, follow_status = 'to_prepare', sub_status = NULL, shipped_at = NULL, prepared_at = NULL,
       delivered_at = NULL, tracking = NULL, ext_id = NULL, ext_status = NULL, phone = '0661000555', phone2 = NULL, cashed = false WHERE id = $1`,
    [to, w],
  );
  await db.query('DELETE FROM order_items WHERE order_id = $1', [to]);
  await db.query(
    `INSERT INTO order_items (order_id, product_id, variant_id, name, variant_title, qty, unit_price, purchase_price, is_upsell, for_product_id)
     SELECT $2, product_id, variant_id, name, variant_title, qty, unit_price, purchase_price, is_upsell, for_product_id FROM order_items WHERE order_id = $1`,
    [a, to],
  );
  const amount = Math.round(Number((await db.query('SELECT total FROM orders WHERE id = $1', [to]))[0].total));
  const live = await withZr((action, args) => {
    if (action === 'track')
      return args.items.map((it: any) => ({ id: it.id, key: 'sortie_en_livraison', status: 'Sortie en livraison · Commande annulée', at: null, swapped: { count: 1, at: null, name: 'Nouveau', phones: ['+213661000555'], amount, tracking: '19-OWN-NEW-ZR', extId: it.extId } }));
    if (action === 'services') return [{ key: 'swapSameCity', price: 50 }, { key: 'swapOtherCity', price: 100 }];
    return null;
  });
  await call('delivery.syncOne', live, { orderId: a });
  assert.deepEqual(await st(to), { follow_status: 'out_for_delivery', sub_status: 'livraison_swappe' });
  assert.ok(!(await idsOf('swap')).includes(a), 'out of Swap');
  assert.ok(!(await idsOf('traites')).includes(to), 'not saved before it is delivered');
  await deliver(to);
  const saved = await list('traites');
  assert.ok(saved.rows.some((o: any) => o.id === to), '« Sauvé » once delivered');
  assert.equal(saved.extra[to].savedBy, suivi.session.profile.name, 'for the agent who made it');
});

// Added 2 Dec 2026 — the owner: « this in alert should go to new tab named blocked when something blocked we can't swap it
// until its done anuler or done livre »
test('LOCKED « Bloqué »: an open « Livré mais annulé » réclamation keeps the parcel out of Swap and of the alerts until ZR ends it', async () => {
  const id = await alertAt('Sortie en livraison · Commande annulée');
  const takes = await withZr((action) => (action === 'claim' ? { extId: 'zr-claim-held', extRef: '16-HELD', status: 'En attente de traitement', category: 'Mise à jour des situations' } : null));
  const c: any = await call('suivi.claimCreate', takes, { orderId: id, reason: 'delivpaid', details: 'Le client a reçu le colis et l’a payé', message: 'Bonjour…' });
  assert.ok((await idsOf('held')).includes(id));
  for (const tab of ['alertes_new', 'alertes_encours', 'swap']) assert.ok(!(await idsOf(tab)).includes(id), tab);
  // ZR closes it, keeping « Annulé »: Bloqué no more
  await db.query(`UPDATE claims SET status = 'resolved' WHERE id = $1`, [c.id]);
  assert.ok(!(await idsOf('held')).includes(id));
});

// Added 2 Dec 2026 — the owner, asked whether Pilotix should send « Livré mais annulé » by itself after ZR's « Encaissé »:
// « no when it said anbuller and we call find out is livrais we sent recalamation », then « b » (remove the automatic one)
test('LOCKED « Livré mais annulé »: never sent by Pilotix itself, even after ZR’s « Encaissé »; the team calls, then sends it', async () => {
  const id = await alertAt('Sortie en livraison');
  await db.query(`UPDATE orders SET follow_status = 'out_for_delivery', ext_status_at = now() - interval '1 hour' WHERE id = $1`, [id]);
  const sent: any[] = [];
  const zrSays = (email: string, key: string, status: string) =>
    as(email, {
      courier: async (action: string, args: any) =>
        action === 'track' ? [{ id, key, status, at: null }] : action === 'claim' ? (sent.push(args), { extId: 'zr-claim-auto', extRef: '16-AUTO', status: 'En attente de traitement', category: null }) : [],
      meta: async () => null,
      hashPassword: async (v: string) => v,
      publicUrl: 'https://pilotix.example',
    } as any);
  const zr = await companyOf('zr');
  // ZR: « Livré », « Encaissé », then « Commande annulée » (an agent's « Actualiser »)
  for (const [key, status] of [['livre', 'Livré'], ['encaisse', 'Encaissé'], ['sortie_en_livraison', 'Sortie en livraison · Commande annulée']])
    await call('delivery.sync', await zrSays(EMAILS.suivi, key, status), { companyId: zr });
  assert.equal((await st(id)).follow_status, 'alert', 'ZR took back its « Encaissé »: an alert, for the team to call');
  // the server's own sync, where it once went by itself
  await call('delivery.sync', await zrSays(EMAILS.admin, 'sortie_en_livraison', 'Sortie en livraison · Commande annulée'), {});
  // (only « Livré mais annulé »: the same sync may send other réclamations, e.g. « Sans nouvelles » after 5 days)
  const paid = () => sent.filter((a) => a.claim?.reason === 'delivpaid').length;
  assert.equal(paid(), 0, 'no « Livré mais annulé » sent to ZR by itself');
  assert.equal(Number((await db.query(`SELECT count(*)::int AS n FROM claims WHERE order_id = $1 AND reason = 'delivpaid'`, [id]))[0].n), 0, 'no « Livré mais annulé » made by Pilotix');
  assert.ok(!(await idsOf('held')).includes(id), 'not « Bloqué »: the team calls first');
  // the client got it: the team's « Livré mais annulé » sends it, in the agent's name, and only then « Bloqué »
  const c: any = await call('suivi.claimCreate', await zrSays(EMAILS.suivi, 'sortie_en_livraison', 'Sortie en livraison · Commande annulée'), { orderId: id, reason: 'delivpaid', details: 'Le client a reçu le colis et l’a payé', message: 'Bonjour…' });
  assert.equal(paid(), 1, 'sent by the team');
  assert.equal(Number((await db.query('SELECT created_by FROM claims WHERE id = $1', [c.id]))[0].created_by), suivi.session.profile.id);
  assert.ok((await idsOf('held')).includes(id));
});

test('LOCKED Suivi › Swap « only what ZR can still swap »: ZR’s own « no » at its last reading wins over its words (3 Dec 2026, 16-S9ZRCA7RJ0-ZR)', async () => {
  const { swapWayOf } = await import('@pilotix/shared');
  const parcel = { followStatus: 'returning', extStatus: 'Confirmé au bureau · Ne répond pas 3', shippedAt: '2026-11-28T10:31:00.000Z' };
  assert.equal(swapWayOf(parcel, 'zr'), 'api', 'ZR has not said: its words decide');
  assert.equal(swapWayOf({ ...parcel, extSwapOk: null }, 'zr'), 'api');
  assert.equal(swapWayOf({ ...parcel, extSwapOk: true }, 'zr'), 'api');
  assert.equal(swapWayOf({ ...parcel, extSwapOk: false }, 'zr'), null, 'ZR said no: never in Swap (on its way back, at its sorting center)');
  assert.equal(swapWayOf({ ...parcel, extStatus: 'Vers wilaya · Ne répond pas 3', extSwapOk: true }, 'zr'), null, 'its words still say no: a yes never adds one');
});

// Added 3 Dec 2026 — the owner's « okkey go ahed » to « «Annuler» stays locked until at least 1 call is saved » (with the
// rule above: « client cancel after calling him »)
test('LOCKED « Annuler » only after a call saved in Pilotix since the alert; the Confirmation’s calls never count', async () => {
  const id = await alertAt('Sortie en livraison · Commande annulée');
  const client = ((await call('suivi.motifs', suivi, {})) as any).lost.find((m: any) => m.on && m.client).key;
  await assert.rejects(call('suivi.act', suivi, { id, action: 'cancel', by: 'client' }), /appelez d’abord le client/);
  await assert.rejects(call('suivi.act', suivi, { id, action: 'cancel', by: 'early', note: 'doublon' }), /appelez d’abord le client/);
  await assert.rejects(call('suivi.resolve', suivi, { id, outcome: 'lost', motif: client }), /appelez d’abord le client/);
  assert.equal((await st(id)).follow_status, 'alert', 'nothing moved');
  // a call before the alert (the Confirmation's): not this alert's
  await db.query(`INSERT INTO order_events (order_id, user_id, kind, from_value, to_value, note, at) VALUES ($1, $2, 'call', NULL, NULL, NULL, now() - interval '5 days')`, [id, suivi.session.profile.id]);
  await assert.rejects(call('suivi.act', suivi, { id, action: 'cancel', by: 'client' }), /appelez d’abord le client/);
  // the phone button: « Annuler » opens
  await call('orders.logCall', suivi, { id });
  await call('suivi.act', suivi, { id, action: 'cancel', by: 'client' });
  assert.equal((await st(id)).follow_status, 'returning');
});

// Added 5 Dec 2026 — the owner's « 2 » to « a team note like this one is enough to cancel » (the livreur reached the
// customer, who refused: « client impolie … elle a refusé la commande 05/12 »)
test('LOCKED « Annuler » opens after a « Note équipe » written since the alert, as after a call', async () => {
  const id = await alertAt('Sortie en livraison · Commande annulée');
  await assert.rejects(call('suivi.act', suivi, { id, action: 'cancel', by: 'client' }), /appelez d’abord le client/);
  // the customer's own note (« Note origine ») and an empty one: not the team's
  await call('orders.note', suivi, { id, field: 'customer', note: 'appelez après 18h' });
  await assert.rejects(call('suivi.act', suivi, { id, action: 'cancel', by: 'client' }), /appelez d’abord le client/);
  await call('orders.note', suivi, { id, field: 'internal', note: 'le livreur l’a contacté, elle a refusé la commande' });
  const row = ((await call('suivi.list', suivi, { tab: 'alertes_new' })) as any).extra?.[id];
  if (row) assert.equal(row.called, true, 'the page opens « Annuler » too');
  await call('suivi.act', suivi, { id, action: 'cancel', by: 'client' });
  assert.equal((await st(id)).follow_status, 'returning');
});

// Added 12 Dec 2026 — the owner, after PX2636 (the customer wanted his parcel in another wilaya, which ZR does only as a
// swap): « WE NEED TO HAVE A WAY TO REDIRECT DIRECLTY TO SWAP SO IT APPEAR IN SWAP DIRECTLY », then « A » (a swap to the
// same customer keeps the same order)
/** One more ZR alert for the checks added later, taken from any order not used yet (the first 400 are all on the road
 *  by now): sent to its company 2 days ago, an alert 4 hours ago, ZR saying `status`. */
async function laterAlertAt(status: string): Promise<number> {
  const r = (
    await db.query(
      `SELECT o.id FROM orders o WHERE NOT o.is_exchange AND NOT (o.id = ANY($1)) AND NOT EXISTS (SELECT 1 FROM claims c WHERE c.order_id = o.id)
         AND NOT EXISTS (SELECT 1 FROM parcel_changes p WHERE p.order_id = o.id) AND EXISTS (SELECT 1 FROM order_items i WHERE i.order_id = o.id) ORDER BY o.id DESC LIMIT 1`,
      [[...used]],
    )
  )[0];
  const id = Number(r.id);
  used.add(id);
  await db.query(
    `UPDATE orders SET conf_status = 'confirmed', shipped_at = now() - interval '2 days', company_id = $2, follow_status = 'alert', sub_status = NULL, ext_status = $3, ext_id = $4,
       tracking = $5, ext_swap_ok = NULL, cashed = false, is_stopdesk = false, stopdesk_id = NULL, livreur_id = NULL, delivered_at = NULL, follow_agent_id = $6, locked_by = NULL, locked_until = NULL WHERE id = $1`,
    [id, await companyOf('zr'), status, `zr-uuid-${id}`, `16-LAT${id}-ZR`, suivi.session.profile.id],
  );
  await db.query(`DELETE FROM order_events WHERE order_id = $1 AND (kind IN ('call', 'suivi_motif', 'suivi_swap') OR (kind = 'follow_status' AND to_value = 'alert'))`, [id]);
  await db.query(`INSERT INTO order_events (order_id, user_id, kind, from_value, to_value, note, at) VALUES ($1, NULL, 'follow_status', 'out_for_delivery', 'alert', $2, now() - interval '4 hours')`, [id, `ZR : ${status}`]);
  return id;
}

test('LOCKED « Envoyer au Swap »: the team sends an alert ZR can swap to Swap itself, with its reason, no call needed; never without a reason, never what ZR cannot swap', async () => {
  const a = await laterAlertAt('Sortie en livraison · Commande annulée');
  await assert.rejects(call('suivi.act', suivi, { id: a, action: 'toSwap', note: ' ' }), /pourquoi/);
  assert.equal((await st(a)).follow_status, 'alert', 'nothing moved');
  await call('suivi.act', suivi, { id: a, action: 'toSwap', note: 'le client veut le bureau de Reghaia' });
  assert.ok((await idsOf('swap')).includes(a), 'in Swap at once');
  assert.ok(!(await idsOf('alertes_new')).includes(a) && !(await idsOf('alertes_encours')).includes(a), 'out of the alerts');
  assert.equal((await card(a)).allowed, true, 'the bubble on ZR’s « Swaps » the same');
  // what ZR does not swap (« Client absent »): refused, the alert stays
  const b = await laterAlertAt('Sortie en livraison · Client absent');
  await assert.rejects(call('suivi.act', suivi, { id: b, action: 'toSwap', note: 'le client veut Reghaia' }), /ZR ne permet pas de swap/);
  assert.equal((await st(b)).follow_status, 'alert');
});
