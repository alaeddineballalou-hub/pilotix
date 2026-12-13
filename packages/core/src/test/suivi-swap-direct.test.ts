// « Envoyer au Swap » (the owner, 12 Dec 2026, after PX2636: the customer wanted his parcel at a Reghaia (Alger) stop desk
// while it was in Blida — ZR refuses that as a modification, « The requested change is not permitted », and does it only
// as a swap): « WE NEED TO HAVE A WAY TO REDIRECT DIRECLTY TO SWAP SO IT APPEAR IN SWAP DIRECTLY », then « A » — a swap
// made in ZR's space to the same customer keeps the same order: its new number, place and amount, back « En livraison ».
import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { call, Ctx, Db } from '../index';
import { zrPlace, swapSeen } from '../couriers/zr';
import { EMAILS, setup } from './harness';
import { savedSql, saverSql } from '../modules/alerttouch';
import { getSetting, setSetting } from '../settings';

let db: Db;
let as: (email: string, server?: Ctx['server']) => Promise<Ctx>;
let suivi: Ctx;
const used = new Set<number>();

before(async () => {
  ({ db, as } = await setup(300));
  suivi = await as(EMAILS.suivi);
});

const zrId = async () => Number((await db.query(`SELECT id FROM delivery_companies WHERE kind = 'zr' ORDER BY id LIMIT 1`))[0].id);
const order = async (id: number) => (await db.query('SELECT * FROM orders WHERE id = $1', [id]))[0];

/** A ZR parcel that became an alert 4 hours ago, ZR saying `status`, followed by the suivi agent; nothing done yet. */
async function alertAt(status: string): Promise<number> {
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
    `UPDATE orders SET company_id = $2, follow_status = 'alert', sub_status = NULL, ext_status = $3, ext_id = $4, tracking = $5, cashed = false, wilaya_id = 9,
       is_stopdesk = false, stopdesk_id = NULL, livreur_id = NULL, delivered_at = NULL, follow_agent_id = $6, locked_by = NULL, locked_until = NULL WHERE id = $1`,
    [id, await zrId(), status, `zr-uuid-${id}`, `09-DIR${id}-ZR`, suivi.session.profile.id],
  );
  await db.query(`DELETE FROM order_events WHERE order_id = $1 AND (kind IN ('call', 'suivi_motif', 'suivi_swap') OR (kind = 'follow_status' AND to_value = 'alert'))`, [id]);
  await db.query(`INSERT INTO order_events (order_id, user_id, kind, from_value, to_value, note, at) VALUES ($1, NULL, 'follow_status', 'out_for_delivery', 'alert', $2, now() - interval '4 hours')`, [id, `ZR : ${status}`]);
  return id;
}
const list = async (tab: string) => (await call('suivi.list', suivi, { tab, pageSize: 500 })) as any;
const idsOf = async (tab: string) => ((await list(tab)).rows as any[]).map((r) => r.id as number);
/** the suivi agent, ZR reading the parcel as swapped (in its own space) to `swapped` */
const zrSwapped = (swapped: Record<string, unknown>) =>
  as(EMAILS.suivi, {
    courier: async (action: string, args: any) => {
      if (action === 'track')
        return args.items.map((it: any) => ({ id: it.id, key: 'sortie_en_livraison', status: 'Sortie en livraison · Commande annulée', at: null, swapped: { count: 1, at: null, extId: it.extId, ...swapped } }));
      if (action === 'services') return [{ key: 'swapSameCity', price: 50 }, { key: 'swapOtherCity', price: 100 }];
      return null;
    },
    meta: async () => null,
    hashPassword: async (v: string) => v,
    publicUrl: 'https://pilotix.example',
  } as any);

test('« Envoyer au Swap » with its reason: in Swap at once, no call; the line says « Envoyé au swap » and why', async () => {
  const a = await alertAt('Sortie en livraison · Commande annulée');
  assert.ok(!(await idsOf('swap')).includes(a), 'ZR’s « Commande annulée » alone: an alert to call');
  await call('suivi.act', suivi, { id: a, action: 'toSwap', note: 'le client veut le bureau de Reghaia' });
  const s = await list('swap');
  assert.ok(s.rows.some((r: any) => r.id === a), 'in Swap');
  assert.equal(s.extra[a].swapWhy, 'asked');
  assert.match(String(s.extra[a].swapNote), /Reghaia/);
  assert.ok(!(await idsOf('alertes_new')).includes(a) && !(await idsOf('alertes_encours')).includes(a));
  const ev = await db.query(`SELECT note FROM order_events WHERE order_id = $1 AND kind = 'suivi_swap' AND to_value = 'asked'`, [a]);
  assert.equal(ev.length, 1, 'said once in its history, in the agent’s name');
});

test('« Envoyer au Swap » refused: no reason, not an alert, what ZR cannot swap now, a parcel swapped twice', async () => {
  const a = await alertAt('Sortie en livraison · Commande annulée');
  await assert.rejects(call('suivi.act', suivi, { id: a, action: 'toSwap', note: 'ok' }), /pourquoi/);
  await assert.rejects(call('suivi.act', suivi, { id: a, action: 'toSwap' }), /pourquoi/);
  const road = await alertAt('Sortie en livraison · Commande annulée');
  await db.query(`UPDATE orders SET follow_status = 'out_for_delivery' WHERE id = $1`, [road]);
  await assert.rejects(call('suivi.act', suivi, { id: road, action: 'toSwap', note: 'le client veut Reghaia' }), /n’est pas en alerte/);
  const absent = await alertAt('Sortie en livraison · Client absent');
  await assert.rejects(call('suivi.act', suivi, { id: absent, action: 'toSwap', note: 'le client veut Reghaia' }), /ZR ne permet pas de swap/);
  // ZR's own « no » at its last reading
  const no = await alertAt('Sortie en livraison · Commande annulée');
  await db.query(`UPDATE orders SET ext_swap_ok = false WHERE id = $1`, [no]);
  await assert.rejects(call('suivi.act', suivi, { id: no, action: 'toSwap', note: 'le client veut Reghaia' }), /ZR ne permet pas de swap/);
  // given to another customer twice already
  const [x, y, z] = [await alertAt('Sortie en livraison · Commande annulée'), await alertAt('Sortie en livraison · Commande annulée'), await alertAt('Sortie en livraison · Commande annulée')];
  const swapped = (to: number, from: number) =>
    db.query(`INSERT INTO order_events (order_id, user_id, kind, from_value, to_value, note, data, at) VALUES ($1, NULL, 'follow_status', 'to_prepare', 'out_for_delivery', 'Swap', jsonb_build_object('swap_from', $2::bigint), now() - interval '1 day')`, [to, from]);
  await swapped(y, x);
  await swapped(z, y);
  await assert.rejects(call('suivi.act', suivi, { id: z, action: 'toSwap', note: 'le client veut Reghaia' }), /déjà swappé 2 fois/);
  for (const id of [a, absent, no, z]) assert.equal((await order(id)).follow_status, 'alert', 'nothing moved');
});

test('ZR’s new alert after « Envoyer au Swap »: back to the calls (the old reason no longer opens Swap)', async () => {
  const a = await alertAt('Sortie en livraison · Commande annulée');
  await call('suivi.act', suivi, { id: a, action: 'toSwap', note: 'le client veut Reghaia' });
  assert.ok((await idsOf('swap')).includes(a));
  await db.query(`UPDATE orders SET follow_status = 'alert' WHERE id = $1`, [a]);
  await db.query(`INSERT INTO order_events (order_id, user_id, kind, from_value, to_value, note, at) VALUES ($1, NULL, 'follow_status', 'returning', 'alert', 'ZR : Commande annulée', now() + interval '1 second')`, [a]);
  assert.ok(!(await idsOf('swap')).includes(a), 'an alert again, to call');
});

test('choice A: the swap made in ZR to the same customer, another wilaya — the same order takes its new number, stop desk and amount, « En livraison », out of Swap; read again: nothing more', async () => {
  const a = await alertAt('Sortie en livraison · Commande annulée');
  await call('suivi.act', suivi, { id: a, action: 'toSwap', note: 'le client veut le bureau de Reghaia' });
  const before = await order(a);
  const zr = await zrId();
  await db.query(`INSERT INTO stopdesks (company_id, wilaya_id, commune, name, address, ext_id) VALUES ($1, 16, 'Reghaia', 'Hub Reghaia 16', 'Reghaia', 'hub-reghaia')`, [zr]);
  const desk = (await db.query(`SELECT id FROM stopdesks WHERE company_id = $1 AND ext_id = 'hub-reghaia'`, [zr]))[0];
  const amount = Math.round(Number(before.total)) - 200;
  const live = await zrSwapped({
    name: before.customer_name,
    phones: [`+213${String(before.phone).slice(1)}`],
    amount,
    tracking: '16-REROUTE1-ZR',
    place: { type: 'pickup-point', hubId: 'hub-reghaia', hubName: 'Hub Reghaia 16', wilayaCode: 16, city: 'Alger', district: 'Reghaia', street: null },
  });
  const r: any = await call('delivery.syncOne', live, { orderId: a });
  assert.equal(r.swaps.length, 1);
  const o = await order(a);
  assert.equal(o.follow_status, 'out_for_delivery');
  assert.equal(o.sub_status, 'livraison_swappe');
  assert.equal(o.tracking, '16-REROUTE1-ZR');
  assert.equal(o.is_stopdesk, true);
  assert.equal(Number(o.stopdesk_id), Number(desk.id));
  assert.equal(Number(o.wilaya_id), 16);
  assert.equal(Math.round(Number(o.total)), amount, 'what ZR collects now');
  assert.ok(!(await idsOf('swap')).includes(a), 'out of Swap');
  const line = (await db.query(`SELECT note FROM order_events WHERE order_id = $1 AND kind = 'follow_status' AND to_value = 'out_for_delivery' ORDER BY at DESC, id DESC LIMIT 1`, [a]))[0];
  assert.match(String(line.note), /swappé vers le même client.*Hub Reghaia 16.*nouveau n° 16-REROUTE1-ZR.*frais swap 100 DA \(autre wilaya\)/);
  // no other order took it
  assert.equal(Number((await db.query(`SELECT count(*)::int AS n FROM orders WHERE tracking = '16-REROUTE1-ZR'`))[0].n), 1);
  // read again: done once
  const again: any = await call('delivery.syncOne', live, { orderId: a });
  assert.equal(again.swaps.length, 0);
});

test('choice A delivered: a « Commande sauvée », paid to the one who pressed « Envoyer au Swap » (the owner, 12 Dec 2026: « yes »)', async () => {
  const a = await alertAt('Sortie en livraison · Commande annulée');
  await call('suivi.act', suivi, { id: a, action: 'toSwap', note: 'le client veut une autre wilaya' });
  const before = await order(a);
  const live = await zrSwapped({ name: before.customer_name, phones: [`+213${String(before.phone).slice(1)}`], amount: Math.round(Number(before.total)), tracking: '16-REROUTE2-ZR', place: null });
  assert.equal(((await call('delivery.syncOne', live, { orderId: a })) as any).swaps.length, 1);
  const who = async () => (await db.query(`SELECT ${savedSql('o')} AS saved, ${saverSql('o')} AS saver FROM orders o WHERE o.id = $1`, [a]))[0];
  assert.ok(!(await idsOf('traites')).includes(a), 'on the road: not saved yet');
  // ZR delivers it
  await db.query(`UPDATE orders SET follow_status = 'delivered', sub_status = NULL, delivered_at = now() + interval '1 second' WHERE id = $1`, [a]);
  await db.query(`INSERT INTO order_events (order_id, user_id, kind, from_value, to_value, note, at) VALUES ($1, NULL, 'follow_status', 'out_for_delivery', 'delivered', 'ZR : Livré', now() + interval '1 second')`, [a]);
  const w = await who();
  assert.equal(w.saved, true, 'saved');
  assert.equal(Number(w.saver), Number(suivi.session.profile.id), 'the one who sent it to Swap: « Sauvée par », the one paid');
  assert.ok((await idsOf('traites')).includes(a), 'in « Commandes sauvées »');
  // a plain delivery without any swap is still no « Commande sauvée »
  const b = await alertAt('Sortie en livraison · Client absent');
  await db.query(`UPDATE orders SET follow_status = 'delivered', delivered_at = now() WHERE id = $1`, [b]);
  assert.ok(!(await idsOf('traites')).includes(b));
});

test('a parcel already on the road again (the order a swap gave it to) is never moved as « the same customer »', async () => {
  const a = await alertAt('Sortie en livraison · Commande annulée');
  await db.query(`UPDATE orders SET follow_status = 'out_for_delivery', sub_status = 'livraison_swappe' WHERE id = $1`, [a]);
  const o = await order(a);
  const live = await zrSwapped({ name: o.customer_name, phones: [`+213${String(o.phone).slice(1)}`], amount: Math.round(Number(o.total)), tracking: '16-OTHER-NUM-ZR', place: null });
  await call('delivery.syncOne', live, { orderId: a });
  assert.equal((await order(a)).tracking, o.tracking, 'its number kept');
});

test('ZR’s place on a swap: a stop desk with its hub and wilaya number, or a home', () => {
  assert.deepEqual(zrPlace({ deliveryType: 'pickup-point', deliveryAddress: { hubId: 'h-1', hubName: 'Hub Reghaia 16', cityTerritoryCode: '16', city: 'Alger', district: 'Reghaia' } }), {
    type: 'pickup-point',
    hubId: 'h-1',
    hubName: 'Hub Reghaia 16',
    wilayaCode: 16,
    city: 'Alger',
    district: 'Reghaia',
    street: null,
  });
  assert.equal(zrPlace({ deliveryType: 'home', deliveryAddress: { cityTerritoryCode: '09', district: 'Bouinan', street: 'Cité 5' } })?.wilayaCode, 9);
  assert.equal(zrPlace({}), null);
  const s = swapSeen({ swap: { count: 1 }, trackingNumber: '16-X-ZR', customer: { phone: { number1: '+213551518141' } }, deliveryType: 'pickup-point', deliveryAddress: { hubId: 'h-1', cityTerritoryCode: '16' } });
  assert.equal(s.swapped?.place?.hubId, 'h-1');
});

test('choice A fills the Suivi box: the alert back on the road, its agent’s chef goes into its agent manager box (second-model review, 13 Dec 2026)', async () => {
  const nadia = suivi.session.profile.id;
  const yacine = (await as(EMAILS.manager)).session.profile.id;
  const teams0 = await getSetting(db, 'teams');
  // Nadia in Yacine's team for this test only
  await setSetting(db, 'teams', (teams0 as any[]).map((t, k) => (k === 0 ? { ...t, agentIds: [...t.agentIds, nadia] } : t)));
  try {
    // swapped in ZR straight from the alert, without « Envoyer au Swap » (which already fills the box: the alert leaves
    // to « Retour » then, a treated alert)
    const a = await alertAt('Sortie en livraison · Commande annulée');
    await db.query('UPDATE orders SET follow_manager_id = NULL WHERE id = $1', [a]);
    const before = await order(a);
    const live = await zrSwapped({ name: before.customer_name, phones: [`+213${String(before.phone).slice(1)}`], amount: Math.round(Number(before.total)), tracking: '16-REROUTE3-ZR', place: null });
    assert.equal(((await call('delivery.syncOne', live, { orderId: a })) as any).swaps.length, 1);
    const o = await order(a);
    assert.equal(o.follow_status, 'out_for_delivery');
    assert.equal(Number(o.follow_manager_id), yacine, 'Nadia’s chef in its box');
  } finally {
    await setSetting(db, 'teams', teams0);
  }
});
