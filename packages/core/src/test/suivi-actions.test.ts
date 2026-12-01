// Suivi › the opened alert (the owner, 1 Dec 2026): « Relivrer · Annuler · Modifier ». « Relivrer » always sends the
// réclamation first, and only then is the parcel back « En livraison » (the company not taking it: the alert stays, and
// the same réclamation goes again next time); « Modifier » sends the parcel back « En livraison » at once, without a
// réclamation — delivered, it is « Sauvé » and paid like « Relivrer »; the company refusing the change makes it an alert
// again, and its same status read again never does. The driver's three reasons join « Relivrer »; an address, a phone or
// a desk is « Modifier »'s.
import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { call, Ctx, Db } from '../index';
import { relivreSql, relivreurSql } from '../modules/alerttouch';
import { EMAILS, setup } from './harness';

let db: Db;
let as: (email: string, server?: Ctx['server']) => Promise<Ctx>;
let suivi: Ctx;
let zr: number;
const used = new Set<number>();

before(async () => {
  ({ db, as } = await setup(200));
  suivi = await as(EMAILS.suivi);
  zr = Number((await db.query(`SELECT id FROM delivery_companies WHERE kind = 'zr' ORDER BY id LIMIT 1`))[0].id);
});

const ZR_SAYS = 'Sortie en livraison · Ne répond pas 2';
/** A ZR parcel at home, an alert for 4 hours (ZR saying ZR_SAYS), followed by the suivi agent, no réclamation yet. */
async function zrAlert(): Promise<number> {
  const r = (
    await db.query(
      `SELECT o.id FROM orders o WHERE o.conf_status = 'confirmed' AND NOT o.is_exchange AND NOT (o.id = ANY($1))
         AND NOT EXISTS (SELECT 1 FROM claims c WHERE c.order_id = o.id) AND NOT EXISTS (SELECT 1 FROM parcel_changes p WHERE p.order_id = o.id)
       ORDER BY o.id LIMIT 1`,
      [[...used]],
    )
  )[0];
  const id = Number(r.id);
  used.add(id);
  await db.query(
    `UPDATE orders SET company_id = $2, follow_status = 'alert', sub_status = NULL, ext_status = $3, ext_id = $4, tracking = $5, cashed = false,
       is_stopdesk = false, stopdesk_id = NULL, livreur_id = NULL, shipped_at = now() - interval '2 days', taken_at = now() - interval '2 days',
       delivered_at = NULL, returning_at = NULL, returned_at = NULL, follow_agent_id = $6, locked_by = NULL, locked_until = NULL WHERE id = $1`,
    [id, zr, ZR_SAYS, `zr-uuid-${id}`, `16-ACT${id}-ZR`, suivi.session.profile.id],
  );
  await db.query(`DELETE FROM order_events WHERE order_id = $1 AND kind IN ('call', 'suivi_motif')`, [id]);
  await db.query(`INSERT INTO order_events (order_id, user_id, kind, from_value, to_value, note, at) VALUES ($1, NULL, 'follow_status', 'out_for_delivery', 'alert', $2, now() - interval '4 hours')`, [id, `ZR : ${ZR_SAYS}`]);
  return id;
}
const st = async (id: number) => (await db.query('SELECT follow_status, sub_status FROM orders WHERE id = $1', [id]))[0];
const claimsOf = async (id: number) => db.query(`SELECT id, status, ext_id, ext_error, details FROM claims WHERE order_id = $1 ORDER BY id`, [id]);
/** ZR delivered it (its own news) */
async function deliver(id: number) {
  await db.query(`UPDATE orders SET follow_status = 'delivered', sub_status = NULL, delivered_at = now() WHERE id = $1`, [id]);
  await db.query(`INSERT INTO order_events (order_id, user_id, kind, from_value, to_value, note, at) VALUES ($1, NULL, 'follow_status', 'out_for_delivery', 'delivered', 'ZR : Livré', now() + interval '1 second')`, [id]);
}
/** the suivi agent, with ZR answering as told (the real server's courier calls) */
const withZr = (answer: (action: string, args: any) => unknown) =>
  as(EMAILS.suivi, { courier: async (action: string, args: any) => answer(action, args), meta: async () => null, hashPassword: async (v: string) => v } as any);

test('« Relivrer »: the réclamation first — ZR not taking it keeps the alert; the same réclamation goes again, then « En livraison »', async () => {
  const id = await zrAlert();
  // ZR refuses the réclamation: an error that says so, nothing moves
  const refuses = await withZr((action) => {
    if (action === 'claim') throw new Error('Colis déjà en retour');
    return null;
  });
  await assert.rejects(call('suivi.resolve', refuses, { id, outcome: 'resolved', motif: 'driver_no_call' }), /n’a pas pris la réclamation : Colis déjà en retour\. Le colis reste en alerte/);
  assert.deepEqual(await st(id), { follow_status: 'alert', sub_status: null }, 'still an alert, in its list');
  const c1 = await claimsOf(id);
  assert.equal(c1.length, 1, 'the réclamation is kept, with ZR’s answer');
  assert.equal(c1[0].ext_id, null);
  assert.match(String(c1[0].ext_error), /Colis déjà en retour/);
  assert.equal((await db.query(`SELECT count(*)::int AS n FROM order_events WHERE order_id = $1 AND kind = 'suivi_motif'`, [id]))[0].n, 0, 'not « Relivré »');
  // pressed again, ZR takes it: the same réclamation (never « déjà une réclamation ouverte »), then back on the road
  const takes = await withZr((action) => (action === 'claim' ? { extId: 'zr-claim-1', extRef: '16-ACT-R', status: 'En attente de traitement', category: null } : null));
  const r: any = await call('suivi.resolve', takes, { id, outcome: 'resolved', motif: 'driver_rude' });
  assert.equal(r.claim.extId, 'zr-claim-1');
  const c2 = await claimsOf(id);
  assert.equal(c2.length, 1, 'one réclamation, sent again');
  assert.equal(Number(c2[0].id), Number(c1[0].id));
  assert.equal(c2[0].ext_id, 'zr-claim-1');
  assert.match(String(c2[0].details), /Livreur impoli/, 'with today’s reason');
  assert.deepEqual(await st(id), { follow_status: 'out_for_delivery', sub_status: 'alert_traitee' });
});

test('« Relivrer » always sends it: an old page asking « no réclamation » still sends one first', async () => {
  const id = await zrAlert();
  // (the preview: ZR takes it at once)
  await call('suivi.resolve', suivi, { id, outcome: 'resolved', motif: 'reached', relance: false });
  const c = await claimsOf(id);
  assert.equal(c.length, 1);
  assert.ok(c[0].ext_id, 'sent to ZR');
  assert.equal((await st(id)).follow_status, 'out_for_delivery');
});

test('« Modifier » on an alert: back « En livraison » at once, no réclamation; ZR’s same status read again never undoes it; delivered: « Sauvé », paid', async () => {
  const id = await zrAlert();
  const total = Number((await db.query('SELECT total FROM orders WHERE id = $1', [id]))[0].total);
  const ch: any = await call('parcel.change', suivi, { orderId: id, kind: 'amount', amount: total - 300, note: 'remise' });
  assert.equal(ch.status, 'pending', 'ZR has not answered yet');
  assert.deepEqual(await st(id), { follow_status: 'out_for_delivery', sub_status: 'alert_modifiee' }, 'back on the road at once');
  assert.equal((await claimsOf(id)).length, 0, 'no réclamation');
  const line = (await db.query(`SELECT user_id, note FROM order_events WHERE order_id = $1 AND kind = 'follow_status' ORDER BY at DESC, id DESC LIMIT 1`, [id]))[0];
  assert.equal(Number(line.user_id), suivi.session.profile.id, 'by the person who asked');
  assert.match(String(line.note), /^Modifié · /);
  // ZR's sync reads the same « Ne répond pas 2 » again: it stays on the road (it was raised again and again before)
  const sync = await withZr((action, args) => (action === 'track' ? (args.items as any[]).filter((x) => x.id === id).map((x) => ({ id: x.id, key: 'sortie_en_livraison', status: ZR_SAYS, at: null })) : []));
  await call('delivery.sync', sync, { companyId: zr });
  assert.equal((await st(id)).follow_status, 'out_for_delivery', 'the same status read again is not a new alert');
  // delivered: a « Commande sauvée » (with « Relivrer »'s, in « Réclamation »), paid to who asked the change
  await deliver(id);
  const w = (await db.query(`SELECT ${relivreSql('o')} AS back, ${relivreurSql('o')} AS paid FROM orders o WHERE o.id = $1`, [id]))[0];
  assert.equal(w.back, true);
  assert.equal(Number(w.paid), suivi.session.profile.id);
  const saved: any = await call('suivi.list', suivi, { tab: 'traites', pageSize: 500 });
  assert.ok(saved.rows.some((o: any) => o.id === id), 'in Commandes sauvées');
  assert.equal(saved.extra[id].savedHow, 'relivrer');
  assert.equal(saved.extra[id].savedBy, suivi.session.profile.name);
});

test('« Modifier »: ZR refusing the change makes it an alert again (ZR’s words, nobody’s « Relivrer »)', async () => {
  const id = await zrAlert();
  const zrAsks = await withZr((action, args) => {
    if (action === 'change') return { extId: `chg-${id}`, approved: null };
    if (action === 'changeStates') return (args.extIds as string[]).map((extId) => ({ extId, approved: false, answer: 'Commune non desservie', at: null }));
    return null;
  });
  const ch: any = await call('parcel.change', zrAsks, { orderId: id, kind: 'phone', phone: '0661 98 76 54' });
  assert.equal(ch.status, 'pending');
  assert.equal((await st(id)).follow_status, 'out_for_delivery');
  await call('parcel.changeSync', zrAsks, { orderId: id });
  assert.deepEqual(await st(id), { follow_status: 'alert', sub_status: null }, 'an alert again, to treat');
  const line = (await db.query(`SELECT note, data FROM order_events WHERE order_id = $1 AND kind = 'follow_status' ORDER BY at DESC, id DESC LIMIT 1`, [id]))[0];
  assert.match(String(line.note), /Modification refusée — Commune non desservie/);
  const data = typeof line.data === 'string' ? JSON.parse(line.data) : line.data;
  assert.equal(data?.courier, true, 'the company’s news, not a person’s');
  // delivered later with nobody's « Relivrer » on this alert: not saved
  await deliver(id);
  assert.equal((await db.query(`SELECT ${relivreSql('o')} AS back FROM orders o WHERE o.id = $1`, [id]))[0].back, false);
});

test('« Relivrer »’s reasons: the driver’s three, and no address, phone or desk (« Modifier »’s) — a shop’s saved list too', async () => {
  const keys = async () => ((await call('suivi.motifs', suivi, {})) as any).resolved.map((m: any) => m.key);
  assert.deepEqual(await keys(), ['new_date', 'reached', 'driver_rude', 'driver_cancelled', 'driver_no_call', 'other']);
  // a shop that saved its own list before 1 Dec 2026 (with the three that moved, without the driver's)
  const admin = await as(EMAILS.admin);
  const cur: any = await call('suivi.motifs', admin, {});
  const old = [
    { key: 'new_date', fr: 'Nouvelle date de livraison', ar: '', on: true, date: true },
    { key: 'address', fr: 'Adresse corrigée', ar: '', on: true },
    { key: 'phone', fr: 'Téléphone corrigé', ar: '', on: true },
    { key: 'desk', fr: 'Livraison au bureau', ar: '', on: true },
    { key: 'promise', fr: 'Le client promet d’être là', ar: '', on: true },
    { key: 'other', fr: 'Autre', ar: '', on: true },
  ];
  await call('suivi.motifsSet', admin, { resolved: old, lost: cur.lost });
  assert.deepEqual(await keys(), ['new_date', 'promise', 'driver_rude', 'driver_cancelled', 'driver_no_call', 'other'], 'its own kept, the driver’s added before « Autre »');
  const id = await zrAlert();
  await assert.rejects(call('suivi.resolve', suivi, { id, outcome: 'resolved', motif: 'address' }), /Choisissez un motif/, 'an address is « Modifier »’s');
  // one the shop turned off stays off
  await call('suivi.motifsSet', admin, { resolved: [...old.slice(0, 5), { key: 'driver_rude', fr: 'Livreur impoli', ar: '', on: false }, old[5]], lost: cur.lost });
  const m: any = await call('suivi.motifs', suivi, {});
  assert.equal(m.resolved.find((x: any) => x.key === 'driver_rude').on, false);
  await call('suivi.motifsSet', admin, { resolved: cur.resolved, lost: cur.lost });
});
