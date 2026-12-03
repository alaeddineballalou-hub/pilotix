// Suivi › En livraison (moved from the Dépôt) and the alerts of « Livraison privée »: what the livreur says on a parcel
// he could not deliver sends it to Suivi › Alertes when the Préférences say so (a suivi agent calls the customer first).
import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { call, Ctx, Db } from '../index';
import { EMAILS, setup } from './harness';

let db: Db;
let as: (email: string) => Promise<Ctx>;
let admin: Ctx, liv: Ctx;

before(async () => {
  ({ db, as } = await setup(40));
  admin = await as(EMAILS.admin);
  liv = await as(EMAILS.livreur);
});

/** a parcel of our own livreurs, in his hands (« En livraison ») */
async function onRoad(): Promise<number> {
  const own = Number((await db.query(`SELECT id FROM delivery_companies WHERE kind = 'own' LIMIT 1`))[0].id);
  const o = (await db.query(`SELECT id FROM orders WHERE conf_status = 'confirmed' AND NOT is_exchange ORDER BY id DESC LIMIT 1 OFFSET $1`, [n++]))[0];
  await db.query(
    `UPDATE orders SET company_id = $2, livreur_id = $3, follow_status = 'out_for_delivery', sub_status = NULL, shipped_at = now(), cashed = false WHERE id = $1`,
    [o.id, own, liv.session.profile.id],
  );
  return Number(o.id);
}
let n = 0;
const statusOf = async (id: number) => (await db.query('SELECT follow_status FROM orders WHERE id = $1', [id]))[0].follow_status;

test('the recommended choices: « ne répond pas », « absent », « refusé », « injoignable » go to Alertes', async () => {
  const p = ((await call('prefs.get', admin, {})) as any).prefs;
  assert.deepEqual(p.livreurAlerts, ['failed:no_answer', 'failed:absent', 'returning:refused', 'returning:unreachable']);
});

test('what the livreur says sends the parcel to Alertes, or not, as the Préférences say', async () => {
  const a = await onRoad();
  await call('orders.setFollow', liv, { ids: [a], status: 'failed', reason: 'Ne répond pas', reasonKey: 'no_answer' });
  assert.equal(await statusOf(a), 'alert', 'a suivi agent calls first');
  const b = await onRoad();
  await call('orders.setFollow', liv, { ids: [b], status: 'failed', reason: 'Reporté', reasonKey: 'postponed_by_client' });
  assert.equal(await statusOf(b), 'failed', 'not chosen: stays a failed attempt');
  const c = await onRoad();
  await call('orders.setFollow', liv, { ids: [c], status: 'returning', reason: 'Refusé', reasonKey: 'refused' });
  assert.equal(await statusOf(c), 'alert', 'a refusal is called before coming back');
  // the seller changes his mind
  const base = ((await call('prefs.get', admin, {})) as any).prefs;
  await call('prefs.set', admin, { ...base, livreurAlerts: ['failed:postponed_by_client'] });
  const d = await onRoad();
  await call('orders.setFollow', liv, { ids: [d], status: 'returning', reason: 'Refusé', reasonKey: 'refused' });
  assert.equal(await statusOf(d), 'returning');
  const e = await onRoad();
  await call('orders.setFollow', liv, { ids: [e], status: 'failed', reason: 'Reporté', reasonKey: 'postponed_by_client' });
  assert.equal(await statusOf(e), 'alert');
  await assert.rejects(call('prefs.set', admin, { ...base, livreurAlerts: ['alert:anything'] }));
  await call('prefs.set', admin, base);
});

test('Suivi › En livraison includes treated alerts; Alertes contains alerts only; counts agree', async () => {
  const a = await onRoad();
  const b = await onRoad();
  await db.query(`UPDATE orders SET sub_status = 'alert_traitee' WHERE id = $1`, [b]);
  const suivi = await as(EMAILS.suivi);
  const r = (await call('suivi.list', suivi, { tab: 'enlivraison', pageSize: 500 })) as any;
  const ids = r.rows.map((o: any) => o.id);
  assert.ok(ids.includes(a) && ids.includes(b));
  assert.ok(r.rows.every((o: any) => ['shipped', 'out_for_delivery', 'failed', 'alert', 'in_exchange'].includes(o.followStatus)));
  const c = (await call('suivi.counts', suivi, {})) as any;
  assert.equal(c.enlivraison, r.total);
  const alerts = await call('suivi.list', suivi, { tab: 'alertes', pageSize: 500 }) as any;
  assert.ok(alerts.rows.every((o: any) => o.followStatus === 'alert'));
  assert.equal(alerts.total, c.alertes);
});

test('each delivery company: its statuses that send a parcel to Alertes are ticked; changed, the others stay', async () => {
  const list = (await call('delivery.alertStatuses', admin, {})) as any[];
  const yal = list.find((c) => /yalidine/i.test(c.name));
  assert.ok(yal, 'Yalidine in the demo');
  assert.ok(yal.statuses.find((s: any) => s.status === 'En alerte')?.alert, 'its own « En alerte » is an alert');
  assert.ok(!yal.statuses.some((s: any) => s.status === 'Livré'), 'a status that ends the parcel is not offered');
  await call('delivery.saveAlertStatuses', admin, { companyId: yal.companyId, alert: ['Tentative échouée'] });
  const after = ((await call('delivery.alertStatuses', admin, {})) as any[]).find((c) => c.companyId === yal.companyId);
  assert.deepEqual(after.statuses.filter((s: any) => s.alert).map((s: any) => s.status), ['Tentative échouée']);
  const map = ((await call('delivery.statuses', admin, { companyId: yal.companyId })) as any[]).filter((r) => r.own !== undefined);
  assert.equal(map.find((r) => r.status === 'En alerte')?.own, 'out_for_delivery', 'unticked: stays on the road');
  assert.equal(map.find((r) => r.status === 'Tentative échouée')?.own, 'alert');
  await assert.rejects(call('delivery.alertStatuses', liv, {}));
});

test('« Alerte suivante »: the oldest alert, locked 15 minutes to the agent; his own parcels first; nobody else acts on it meanwhile', async () => {
  const suivi = await as(EMAILS.suivi);
  const me = suivi.session.profile.id;
  // two alerts nobody has: the older one comes first
  const a = await onRoad();
  const b = await onRoad();
  await db.query(`UPDATE orders SET follow_status = 'alert', follow_agent_id = NULL, locked_by = NULL, locked_until = NULL WHERE follow_status = 'alert'`);
  await db.query(`UPDATE orders SET follow_status = 'alert', follow_agent_id = NULL WHERE id = ANY($1)`, [[a, b]]);
  await db.query(`INSERT INTO order_events (order_id, user_id, kind, from_value, to_value, at) VALUES ($1, NULL, 'follow_status', 'out_for_delivery', 'alert', now() - interval '5 hours'), ($2, NULL, 'follow_status', 'out_for_delivery', 'alert', now() - interval '1 hour')`, [b, a]);
  await db.query(`UPDATE orders SET follow_status = 'out_for_delivery' WHERE follow_status = 'alert' AND NOT (id = ANY($1))`, [[a, b]]);
  const r1 = (await call('suivi.next', suivi, {})) as any;
  assert.equal(r1.id, b, 'the oldest alert first');
  assert.equal(r1.order.followStatus, 'alert');
  const lock = (await db.query('SELECT locked_by FROM orders WHERE id = $1', [b]))[0];
  assert.equal(lock.locked_by, me);
  // a second suivi agent: he gets the other alert, and cannot act on b while it is taken
  const confEmail = EMAILS.conf;
  await db.query(`UPDATE profiles SET roles = array_append(roles, 'suivi') WHERE email = $1 AND NOT ('suivi' = ANY(roles))`, [confEmail]);
  const two = await as(confEmail);
  const r2 = (await call('suivi.next', two, {})) as any;
  assert.equal(r2.id, a, 'never the same parcel');
  await assert.rejects(call('suivi.act', two, { id: b, action: 'cancel' }), /s’en occupe|donnée à un autre agent/);
  await call('suivi.release', two, { id: a });
  // « Alerte suivante » again with nothing done on b: b is released and skipped, a comes
  const r3 = (await call('suivi.next', suivi, { skip: [b], release: b })) as any;
  assert.equal(r3.id, a);
  assert.equal((await db.query('SELECT locked_by FROM orders WHERE id = $1', [b]))[0].locked_by, null, 'released');
  // once he acted on a parcel it stays his while he works: the other agent does not get it
  await call('suivi.release', suivi, { id: a });
  await db.query('UPDATE orders SET follow_agent_id = $2 WHERE id = $1', [b, me]);
  await db.query('UPDATE profiles SET last_seen_at = now() WHERE id = $1', [me]);
  const r4 = (await call('suivi.next', two, {})) as any;
  assert.equal(r4.id, a, 'his parcel stays his');
  await call('suivi.release', two, { id: a });
  // An assigned parcel stays with its agent until it is returned to the queue.
  await db.query(`UPDATE profiles SET last_seen_at = now() - interval '9 hours' WHERE id = $1`, [me]);
  const r5 = (await call('suivi.next', two, { skip: [a] })) as any;
  assert.notEqual(r5.id, b);
  if (r5.id) await call('suivi.release', two, { id: r5.id });
  // his own first
  const r6 = (await call('suivi.next', suivi, {})) as any;
  assert.equal(r6.id, b, 'his own parcel first');
  // nothing left
  const r7 = (await call('suivi.next', suivi, { skip: [a, b] })) as any;
  assert.notEqual(r7.kind, 'alert', 'no alert left (then the Bloqués come)');
  if (r7.id) await call('suivi.release', suivi, { id: r7.id });
});

test('the clock of an alert: the first call within 15 working minutes, then solved within 24; late alerts counted for the manager', async () => {
  const suivi = await as(EMAILS.suivi);
  const fresh = await onRoad();
  const old = await onRoad();
  await db.query(`UPDATE orders SET follow_status = 'alert', locked_by = NULL, locked_until = NULL WHERE id = ANY($1)`, [[fresh, old]]);
  await db.query(
    `INSERT INTO order_events (order_id, user_id, kind, from_value, to_value, at) VALUES ($1, NULL, 'follow_status', 'out_for_delivery', 'alert', now()), ($2, NULL, 'follow_status', 'out_for_delivery', 'alert', now() - interval '3 days')`,
    [fresh, old],
  );
  const before = (await call('suivi.counts', suivi, {})) as any;
  const list = (await call('suivi.list', suivi, { tab: 'alertes', pageSize: 500 })) as any;
  const cf = list.extra[fresh].clock;
  const co = list.extra[old].clock;
  assert.equal(cf.kind, 'call');
  assert.equal(cf.state, 'ok');
  assert.ok(cf.left > 10 && cf.left <= 15, 'fifteen working minutes (the owner, 1 Dec 2026)');
  assert.equal(co.kind, 'call');
  assert.equal(co.state, 'late');
  assert.ok(before.lateCall >= 1);
  // a call is logged: the first call is done, the clock is now for solving it (24 working hours from the alert)
  await call('orders.logCall', suivi, { id: old });
  const after = (await call('suivi.list', suivi, { tab: 'alertes', pageSize: 500 })) as any;
  assert.equal(after.extra[old].clock.kind, 'solve');
  const c2 = (await call('suivi.counts', suivi, {})) as any;
  assert.equal(c2.lateCall, before.lateCall - 1);
  // the seller sets the times (Préférences)
  const base = ((await call('prefs.get', admin, {})) as any).prefs;
  assert.deepEqual(base.suiviClock, { firstHours: 0.25, solveHours: 24 });
  await call('prefs.set', admin, { ...base, suiviClock: { firstHours: 1, solveHours: 8 } });
  const l3 = (await call('suivi.list', suivi, { tab: 'alertes', pageSize: 500 })) as any;
  assert.ok(l3.extra[fresh].clock.left <= 60);
  await call('prefs.set', admin, base);
});

test('« Client annule » on an alert: after the seller\'s « Pas de réponse » tries, or the customer himself, or « annulé trop tôt » with a reason', async () => {
  const suivi = await as(EMAILS.suivi);
  const mk = async () => {
    const id = await onRoad();
    await db.query(`UPDATE orders SET follow_status = 'alert', locked_by = NULL, locked_until = NULL, follow_agent_id = $2 WHERE id = $1`, [id, suivi.session.profile.id]);
    await db.query(`INSERT INTO order_events (order_id, user_id, kind, from_value, to_value, at) VALUES ($1, NULL, 'follow_status', 'out_for_delivery', 'alert', now() - interval '1 day')`, [id]);
    return id;
  };
  // a call: « Pas de réponse » written, or none (the phone button alone)
  const callAt = (id: number, ago: string, result: 'no_answer' | null = 'no_answer') =>
    db.query(`INSERT INTO order_events (order_id, user_id, kind, to_value, at) VALUES ($1, $2, 'call', $4, now() - $3::interval)`, [id, suivi.session.profile.id, ago, result]);
  // no call yet: refused — the customer is called first (the owner, 3 Dec 2026)
  const a = await mk();
  await assert.rejects(call('suivi.act', suivi, { id: a, action: 'cancel' }), /appelez d’abord le client/);
  // the phone button alone is no try: still refused, with how many are needed
  await callAt(a, '5 hours', null);
  await assert.rejects(call('suivi.act', suivi, { id: a, action: 'cancel' }), /3 appels \(0 faits\)/);
  // each « Pas de réponse » is one, even 10 minutes apart (the owner, 1 Dec 2026: two close together counted for one
  // before — « it does not go to tentative 2 »)
  await callAt(a, '4 hours 50 minutes');
  await callAt(a, '4 hours 40 minutes');
  const tr = ((await call('suivi.list', suivi, { tab: 'alertes', pageSize: 500 })) as any).extra[a].tries;
  assert.deepEqual([tr.done, tr.need], [2, 3]);
  await assert.rejects(call('suivi.act', suivi, { id: a, action: 'cancel' }), /2 faits/);
  await callAt(a, '30 minutes');
  await call('suivi.act', suivi, { id: a, action: 'cancel' });
  assert.equal(await statusOf(a), 'returning');
  // the customer himself cancels on a call: allowed once a call is saved (the owner, 3 Dec 2026), whatever the tries
  const b = await mk();
  await assert.rejects(call('suivi.act', suivi, { id: b, action: 'cancel', by: 'client' }), /appelez d’abord le client/);
  await call('orders.logCall', suivi, { id: b });
  await call('suivi.act', suivi, { id: b, action: 'cancel', by: 'client' });
  assert.equal(await statusOf(b), 'returning');
  // before the tries (a call made): a reason is needed, and it shows as « annulé trop tôt »
  const c = await mk();
  await call('orders.logCall', suivi, { id: c });
  await assert.rejects(call('suivi.act', suivi, { id: c, action: 'cancel', by: 'early' }));
  await call('suivi.act', suivi, { id: c, action: 'cancel', by: 'early', note: 'Le client a bloqué le numéro' });
  const rc = (await db.query('SELECT follow_status, sub_status FROM orders WHERE id = $1', [c]))[0];
  assert.deepEqual([rc.follow_status, rc.sub_status], ['returning', 'annule_trop_tot']);
  // the seller changes the number
  const base = ((await call('prefs.get', admin, {})) as any).prefs;
  assert.deepEqual(base.suiviTries, { calls: 3, gapMinutes: 60 });
  await call('prefs.set', admin, { ...base, suiviTries: { calls: 1, gapMinutes: 0 } });
  const d = await mk();
  await callAt(d, '1 minute');
  await call('suivi.act', suivi, { id: d, action: 'cancel' });
  assert.equal(await statusOf(d), 'returning');
  await call('prefs.set', admin, base);
});

test('« Traiter »: Résolu (back on the road, the livreur asked to deliver again) or Perdu, always with a motif from Management', async () => {
  const suivi = await as(EMAILS.suivi);
  const mk = async () => {
    const id = await onRoad();
    await db.query(`UPDATE orders SET follow_status = 'alert', tracking = COALESCE(tracking, 'TRK' || id), locked_by = NULL, locked_until = NULL WHERE id = $1`, [id]);
    await db.query(`INSERT INTO order_events (order_id, user_id, kind, from_value, to_value, at) VALUES ($1, NULL, 'follow_status', 'out_for_delivery', 'alert', now() - interval '1 hour')`, [id]);
    await db.query(`DELETE FROM claims WHERE order_id = $1`, [id]);
    return id;
  };
  const m = (await call('suivi.motifs', suivi, {})) as any;
  assert.ok(m.resolved.some((x: any) => x.key === 'new_date') && m.lost.some((x: any) => x.key === 'refused' && x.client));
  // Résolu: back on the road with the motif, and a claim « relivrer » to our livreur
  const a = await mk();
  await assert.rejects(call('suivi.resolve', suivi, { id: a, outcome: 'resolved', motif: 'new_date' }), /nouvelle date/, 'the date is required for this motif');
  const r = (await call('suivi.resolve', suivi, { id: a, outcome: 'resolved', motif: 'new_date', date: '2026-11-02', note: 'après 14 h', relance: true })) as any;
  assert.equal(r.order.followStatus, 'out_for_delivery');
  assert.equal(r.order.subStatus, 'alert_traitee');
  assert.ok(r.claim, r.claimError ?? 'a claim');
  assert.equal(r.claim.reason, 'relivrer');
  assert.ok(r.claim.livreurId, 'to our livreur');
  // on the road again (En livraison — « Commandes sauvées » once delivered), with its motif
  const refA = (await db.query('SELECT ref FROM orders WHERE id = $1', [a]))[0].ref;
  const tl = (await call('suivi.list', suivi, { tab: 'enlivraison', q: refA })) as any;
  assert.deepEqual(tl.extra[a].motif, { outcome: 'resolved', label: 'Nouvelle date de livraison' });
  // Perdu: the customer said it himself on a call (one call saved first, the owner, 3 Dec 2026; not all the tries)
  const b = await mk();
  await call('orders.logCall', suivi, { id: b });
  await call('suivi.resolve', suivi, { id: b, outcome: 'lost', motif: 'refused' });
  assert.equal(await statusOf(b), 'returning');
  // Perdu « injoignable » before the calls (one made): refused, then « annulé trop tôt » with a reason
  const c = await mk();
  await call('orders.logCall', suivi, { id: c });
  await assert.rejects(call('suivi.resolve', suivi, { id: c, outcome: 'lost', motif: 'unreachable' }), /appels/);
  await call('suivi.resolve', suivi, { id: c, outcome: 'lost', motif: 'unreachable', early: true, note: 'numéro coupé' });
  const rc = (await db.query('SELECT follow_status, sub_status FROM orders WHERE id = $1', [c]))[0];
  assert.deepEqual([rc.follow_status, rc.sub_status], ['returning', 'annule_trop_tot']);
  // the seller's motifs (Management): a motif switched off cannot be chosen
  const admin2 = await as(EMAILS.admin);
  await assert.rejects(call('suivi.motifsSet', suivi, m));
  await call('suivi.motifsSet', admin2, { ...m, lost: [...m.lost.map((x: any) => (x.key === 'price' ? { ...x, on: false } : x)), { key: 'damaged', fr: 'Colis abîmé', ar: '', on: true, client: true }] });
  const d = await mk();
  await call('orders.logCall', suivi, { id: d });
  await assert.rejects(call('suivi.resolve', suivi, { id: d, outcome: 'lost', motif: 'price' }), /motif/);
  await call('suivi.resolve', suivi, { id: d, outcome: 'lost', motif: 'damaged' });
  assert.equal(await statusOf(d), 'returning');
  // Dashboard: each motif's count, and the « Résolu » ones then delivered
  await db.query(`UPDATE orders SET follow_status = 'delivered' WHERE id = $1`, [a]);
  const st = (await call('suivi.motifStats', admin2, { from: new Date(Date.now() - 86_400_000).toISOString(), to: new Date(Date.now() + 86_400_000).toISOString() })) as any;
  const nd = st.resolved.find((x: any) => x.key === 'new_date');
  assert.ok(nd && nd.count >= 1 && nd.delivered >= 1);
  assert.ok(st.lost.some((x: any) => x.key === 'refused' && x.count >= 1));
  assert.ok(st.totalLost >= 3);
  const me = st.agents.find((x: any) => x.id === suivi.session.profile.id);
  assert.ok(me && me.resolved >= 1 && me.lost >= 3 && me.early >= 1 && me.delivered >= 1, 'each agent: treated, delivered after, too early');
  await call('suivi.motifsSet', admin2, m);
});

test('« Perdu » with a swap: before the return, the parcel goes to a waiting order of the same product (same wilaya first, the price shown)', async () => {
  const suivi = await as(EMAILS.suivi);
  const a = await onRoad();
  await db.query(`UPDATE orders SET follow_status = 'alert', tracking = COALESCE(tracking, 'TRK' || id), locked_by = NULL, locked_until = NULL WHERE id = $1`, [a]);
  // a confirmed order still at the depot, and the parcel made of the same product
  const b = (await db.query(`SELECT o.id FROM orders o WHERE o.conf_status = 'confirmed' AND NOT o.is_exchange AND o.id <> $1 ORDER BY o.id LIMIT 1`, [a]))[0];
  await db.query(`UPDATE orders SET follow_status = 'to_prepare', sub_status = NULL, shipped_at = NULL, tracking = NULL, cashed = false WHERE id = $1`, [b.id]);
  const it = (await db.query('SELECT product_id, variant_id FROM order_items WHERE order_id = $1 LIMIT 1', [b.id]))[0];
  await db.query('UPDATE order_items SET product_id = $2, variant_id = $3 WHERE order_id = $1', [a, it.product_id, it.variant_id]);
  const c = (await call('suivi.swapCandidates', suivi, { fromId: a })) as any;
  assert.ok(c.rows.some((x: any) => x.id === Number(b.id)));
  assert.ok('fee' in c.rows[0] && 'sameCommune' in c.rows[0] && 'swapFee' in c.rows[0]);
  // the customer said no on a call (one saved first, the owner, 3 Dec 2026)
  await call('orders.logCall', suivi, { id: a });
  const r = (await call('suivi.resolve', suivi, { id: a, outcome: 'lost', motif: 'refused', swapTo: Number(b.id) })) as any;
  assert.ok(r.swap);
  const ra = (await db.query('SELECT follow_status, sub_status FROM orders WHERE id = $1', [a]))[0];
  const rb = (await db.query('SELECT follow_status, sub_status FROM orders WHERE id = $1', [b.id]))[0];
  assert.deepEqual([ra.follow_status, ra.sub_status], ['cancelled', 'annule_swappe'], 'the old customer: lost');
  assert.deepEqual([rb.follow_status, rb.sub_status], ['out_for_delivery', 'livraison_swappe'], 'the new customer gets the parcel');
  const ev = (await db.query(`SELECT from_value, to_value FROM order_events WHERE order_id = $1 AND kind = 'suivi_motif'`, [a]))[0];
  assert.deepEqual([ev.from_value, ev.to_value], ['lost', 'refused']);
});

test('Bloqués: no new status for 3 days; the agent says what he did; 2 days later a claim by itself (company with an API)', async () => {
  const suivi = await as(EMAILS.suivi);
  // nothing left in alert, so « Alerte suivante » gives the Bloqués
  await db.query(`UPDATE orders SET follow_status = 'out_for_delivery' WHERE follow_status = 'alert'`);
  const zr = Number((await db.query(`SELECT id FROM delivery_companies WHERE kind = 'zr' LIMIT 1`))[0].id);
  const mk = async (daysAgo: number, company?: number) => {
    const id = await onRoad();
    await db.query(`DELETE FROM order_events WHERE order_id = $1 AND kind IN ('follow_status', 'suivi_stuck')`, [id]);
    await db.query(`DELETE FROM claims WHERE order_id = $1`, [id]);
    await db.query(
      `UPDATE orders SET shipped_at = now() - make_interval(days => $2), ext_status_at = now() - make_interval(days => $2), tracking = COALESCE(tracking, 'TRK' || id), company_id = COALESCE($3, company_id), locked_by = NULL, locked_until = NULL, follow_agent_id = $4 WHERE id = $1`,
      [id, daysAgo, company ?? null, suivi.session.profile.id],
    );
    return id;
  };
  const fresh = await mk(1);
  const four = await mk(4);
  const six = await mk(6, zr);
  const l = (await call('suivi.list', suivi, { tab: 'bloques', pageSize: 500 })) as any;
  const ids = l.rows.map((o: any) => o.id);
  assert.ok(ids.includes(four) && ids.includes(six) && !ids.includes(fresh), 'only after 3 days without news');
  assert.equal(l.extra[six].stuck.days, 6);
  assert.equal(l.extra[six].stuck.autoClaimIn, 0, 'ZR: due now');
  const c = (await call('suivi.counts', suivi, {})) as any;
  assert.ok(c.bloques >= 2 && c.bloquesTodo >= 2);
  // « Alerte suivante » with no alert: the longest without news
  const n = (await call('suivi.next', suivi, { skip: [] })) as any;
  assert.equal(n.kind, 'stuck');
  assert.ok(n.extra.stuck.days >= 4);
  await call('suivi.release', suivi, { id: n.id });
  // the agent called the company: handled (not offered again), still listed
  await call('suivi.stuckDone', suivi, { id: four, action: 'relance', note: 'ZR dit demain' });
  const l2 = (await call('suivi.list', suivi, { tab: 'bloques', pageSize: 500 })) as any;
  assert.equal(l2.extra[four].stuck.handled, 'relance');
  const n2 = (await call('suivi.next', suivi, { skip: [six] })) as any;
  assert.notEqual(n2.id, four);
  if (n2.id) await call('suivi.release', suivi, { id: n2.id });
  // the sync's step: a claim « en retard » by itself for the ZR parcel 6 days without news (once)
  const admin3 = await as(EMAILS.admin);
  const { stuckAutoClaims } = await import('../modules/suivi');
  const r1 = await stuckAutoClaims(admin3);
  assert.ok(r1.made >= 1, r1.errors.join(' | '));
  const cl = (await db.query(`SELECT reason FROM claims WHERE order_id = $1`, [six]));
  assert.deepEqual(cl.map((x: any) => x.reason), ['late']);
  const r2 = await stuckAutoClaims(admin3);
  assert.equal((await db.query(`SELECT count(*)::int AS n FROM claims WHERE order_id = $1`, [six]))[0].n, 1, 'once');
  assert.ok(r2.made >= 0);
  // a new status from the company: no longer stuck
  await db.query(`UPDATE orders SET ext_status_at = now() WHERE id = $1`, [four]);
  const l3 = (await call('suivi.list', suivi, { tab: 'bloques', pageSize: 500 })) as any;
  assert.ok(!l3.rows.some((o: any) => o.id === four));
});

test('Réclamations: 48 h for an answer, then « À relancer » for the agent who opened it, after 2 relances « Manager »; Résolue or Perdue ends it', async () => {
  const suivi = await as(EMAILS.suivi);
  const id = await onRoad();
  await db.query(`DELETE FROM claims WHERE order_id = $1`, [id]);
  const c = (await call('suivi.claimCreate', suivi, { orderId: id, reason: 'late', details: 'test', message: 'Bonjour', toLivreur: true, viaApi: false })) as any;
  assert.equal(c.stage, 'wait');
  // sent 50 hours ago, no answer: a task for him
  await db.query(`UPDATE claims SET sent_at = now() - interval '50 hours', created_at = now() - interval '50 hours' WHERE id = $1`, [c.id]);
  let l = (await call('suivi.claims', suivi, { target: 'livreur', status: 'todo' })) as any;
  assert.ok(l.rows.some((x: any) => x.id === c.id && x.stage === 'relancer'));
  assert.ok(l.counts.todo >= 1 && l.counts.late >= 1);
  // he sends a relance: 48 h again
  await call('suivi.claimUpdate', suivi, { id: c.id, sentVia: 'whatsapp' });
  l = (await call('suivi.claims', suivi, { target: 'livreur', status: 'open' })) as any;
  assert.equal(l.rows.find((x: any) => x.id === c.id).stage, 'wait');
  assert.equal(l.rows.find((x: any) => x.id === c.id).pushes, 1);
  // two relances long ago and still nothing: the manager
  const old = new Date(Date.now() - 60 * 3_600_000).toISOString();
  await db.query(`UPDATE claims SET sent_at = $3::timestamptz, notes = $2 WHERE id = $1`, [c.id, JSON.stringify([{ at: old, userId: null, text: 'Relance (WhatsApp)' }, { at: old, userId: null, text: 'Relance (téléphone)' }]), old]);
  l = (await call('suivi.claims', suivi, { target: 'livreur', status: 'manager' })) as any;
  assert.ok(l.rows.some((x: any) => x.id === c.id && x.stage === 'manager'));
  const late = (await call('suivi.claimsLate', suivi, {})) as any[];
  assert.ok(late.some((g) => g.manager >= 1 && g.late >= 1));
  // the company never answered: « Perdue »
  await call('suivi.claimUpdate', suivi, { id: c.id, status: 'lost', note: 'Aucune réponse' });
  l = (await call('suivi.claims', suivi, { target: 'livreur', status: 'lost' })) as any;
  assert.ok(l.rows.some((x: any) => x.id === c.id && x.stage === 'done'));
  assert.ok(l.counts.lost >= 1);
});

test('Alertes: « Nouvelles alertes » (nobody worked on it since it came) and « Alertes en cours » (a call, a status, « Relivrer », a réclamation, a request)', async () => {
  const suivi = await as(EMAILS.suivi);
  const fresh = async () => {
    const o = (await db.query(`SELECT id FROM orders WHERE follow_status IN ('shipped','out_for_delivery') ORDER BY id LIMIT 1`))[0];
    const id = Number(o.id);
    await db.query(`UPDATE orders SET follow_status = 'alert' WHERE id = $1`, [id]);
    await db.query(`INSERT INTO order_events (order_id, user_id, kind, from_value, to_value, at) SELECT $1, NULL, 'follow_status', 'shipped', 'alert', coalesce(max(at), now()) + interval '1 minute' FROM order_events WHERE order_id = $1`, [id]);
    return id;
  };
  /** a line on the order one minute after its last one */
  const line = (id: number, kind: string, note: string | null, data: unknown = null) =>
    db.query(`INSERT INTO order_events (order_id, user_id, kind, note, data, at) SELECT $1, $2::bigint, $3, $4, $5::jsonb, max(at) + interval '1 minute' FROM order_events WHERE order_id = $1`, [
      id,
      suivi.session.profile.id,
      kind,
      note,
      data === null ? null : JSON.stringify(data),
    ]);
  const ids = async (tab: string) => ((await call('suivi.list', suivi, { tab, pageSize: 500 })) as any).rows.map((r: any) => r.id);
  const id = await fresh();
  assert.ok((await ids('alertes_new')).includes(id));
  assert.ok(!(await ids('alertes_encours')).includes(id));
  // lines Pilotix writes in a person's name are not work (the owner, 28 Nov 2026; PX1342 went « En cours » with 0 call)
  await line(id, 'note', 'Équipe responsable : suivi');
  await line(id, 'note', 'Rendue à la file : son agent ne travaille plus ici');
  await line(id, 'note', 'Modification refusée par ZR : colis déjà enlevé');
  await line(id, 'assign', null);
  assert.ok((await ids('alertes_new')).includes(id), 'still a new alert: nobody worked on it');
  assert.ok(!(await ids('alertes_encours')).includes(id));
  // a call is work: it is in progress
  await line(id, 'call', null);
  assert.ok(!(await ids('alertes_new')).includes(id));
  assert.ok((await ids('alertes_encours')).includes(id));
  // a request sent to the company (a new try) is work too
  const asked = await fresh();
  await line(asked, 'note', 'Nouvelle tentative demandée à ZR', { acted: true });
  assert.ok((await ids('alertes_encours')).includes(asked));
  // and a réclamation a person opened
  const claimed = await fresh();
  await db.query(`INSERT INTO claims (order_id, reason, message, created_by, created_at) VALUES ($1, 'late', 'x', $2, now() + interval '1 hour')`, [claimed, suivi.session.profile.id]);
  assert.ok((await ids('alertes_encours')).includes(claimed));
  const c: any = await call('suivi.counts', suivi, {});
  // the two lists hold every alert, nothing else (a relivrée parcel is back on the road: the owner, 25 Nov 2026)
  assert.equal(c.alertes_new + c.alertes_encours + c.erreurs, c.alertes);
});

test('« Alerte suivante » for every seller (an agency, 27 Nov 2026): « alerts » asks for an alert only, never taking a Bloqué', async () => {
  const suivi = await as(EMAILS.suivi);
  await db.query(`UPDATE orders SET follow_status = 'out_for_delivery', locked_by = NULL, locked_until = NULL WHERE follow_status = 'alert'`);
  const locks = async () => (await db.query(`SELECT count(*)::int AS n FROM orders WHERE locked_by = $1 AND locked_until > now()`, [suivi.session.profile.id]))[0].n;
  const before = await locks();
  const none = (await call('suivi.next', suivi, { only: 'alerts' })) as any;
  assert.equal(none.id, null, 'no alert: nothing, even if a Bloqué waits');
  assert.equal(await locks(), before, 'nothing taken');
  const a = await onRoad();
  await db.query(`UPDATE orders SET follow_status = 'alert', follow_agent_id = NULL, follow_agency_id = NULL WHERE id = $1`, [a]);
  const r = (await call('suivi.next', suivi, { only: 'alerts' })) as any;
  assert.equal(r.id, a);
  assert.equal(r.kind, 'alert');
  await call('suivi.release', suivi, { id: a });
});
