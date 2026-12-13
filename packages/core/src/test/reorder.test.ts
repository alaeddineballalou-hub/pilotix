// Suivi › « Recommander » (the owner, 8 Dec 2026: « when client refuse the order for wrong qty or wrong item or item
// damaged or anything we can relaunch the order directly and modify it and send it back, it counts for the one who
// confirm with him at the first place and mark the error to which team »; then: « if he refuse it… it cancel that order
// directly; if it's damaged it can not be swapped; if qty mauvaise or color mauvaise we pick the order that we sent and
// we can swap it based on the product real not the one in bordereau »; « faute confirmation we do not pay »; « yes
// correction automatique »; damaged → « Stock cassé »; one relaunch only). Every case of his diagram.
import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { call, Ctx, Db } from '../index';
import { swapNotNow } from '../modules/suivi';
import { EMAILS, setup } from './harness';

let db: Db;
let as: (email: string) => Promise<Ctx>;
let suivi: Ctx;
let admin: Ctx;
let confId: number;
/** a product with two colours (V1 ordered, V2 the other one) */
let P: number;
let V1: number;
let V2: number;
let WH: number;
const used = new Set<number>();

before(async () => {
  ({ db, as } = await setup(400));
  suivi = await as(EMAILS.suivi);
  admin = await as(EMAILS.admin);
  confId = (await as(EMAILS.conf)).session.profile.id;
  const pv = (
    await db.query(
      `SELECT p.id, array_agg(v.id ORDER BY v.id) AS vs FROM products p JOIN product_variants v ON v.product_id = p.id
        WHERE NOT p.is_service AND p.active AND v.active GROUP BY p.id HAVING count(*) >= 2 ORDER BY p.id LIMIT 1`,
    )
  )[0];
  P = Number(pv.id);
  [V1, V2] = pv.vs.map(Number);
  WH = Number((await db.query('SELECT id FROM warehouses ORDER BY is_default DESC, id LIMIT 1'))[0].id);
});

const stockOf = async (v: number) => {
  const r = (await db.query('SELECT qty, broken FROM stock WHERE variant_id = $1 AND warehouse_id = $2', [v, WH]))[0];
  return { qty: Number(r?.qty ?? 0), broken: Number(r?.broken ?? 0) };
};
const orderRow = async (id: number) =>
  (await db.query('SELECT ref, conf_status, follow_status, agent_id, reorder_of, no_conf_pay, discount, total, address FROM orders WHERE id = $1', [id]))[0];
const faultOf = async (id: number) => (await db.query('SELECT reason, team, moment FROM order_faults WHERE order_id = $1', [id]))[0];
const contentOf = async (id: number) => (await db.query('SELECT reason, items, damaged FROM parcel_contents WHERE order_id = $1', [id]))[0];

/** A ZR parcel on the road, now an alert: 2 × P (colour V1) at 2 000 DA, confirmed by Samira, followed by Nadia. */
async function alertParcel(qty = 2): Promise<number> {
  const r = (
    await db.query(
      `SELECT o.id FROM orders o WHERE o.shipped_at IS NOT NULL AND NOT o.is_exchange AND o.follow_status IN ('shipped','out_for_delivery','failed','alert')
         AND NOT (o.id = ANY($1)) AND NOT EXISTS (SELECT 1 FROM claims c WHERE c.order_id = o.id) ORDER BY o.id DESC LIMIT 1`,
      [[...used]],
    )
  )[0];
  const id = Number(r.id);
  used.add(id);
  const zr = Number((await db.query(`SELECT id FROM delivery_companies WHERE kind = 'zr' ORDER BY id LIMIT 1`))[0].id);
  await db.query('DELETE FROM order_items WHERE order_id = $1', [id]);
  await db.query(
    `INSERT INTO order_items (order_id, product_id, variant_id, name, variant_title, qty, unit_price, purchase_price, is_upsell)
     SELECT $1, p.id, v.id, p.name, v.title, $3, 2000, 0, false FROM products p JOIN product_variants v ON v.id = $2 WHERE p.id = v.product_id`,
    [id, V1, qty],
  );
  await db.query(
    `UPDATE orders SET company_id = $2, follow_status = 'alert', sub_status = NULL, tracking = $3, ext_id = $4, warehouse_id = $5, subtotal = $6, delivery_fee = 400,
       discount = 0, promo_discount = 0, total = $6 + 400, orig_items = NULL, has_upsell = false, upsell_value = 0, agent_id = $7, conf_agency_id = NULL, follow_agency_id = NULL,
       follow_agent_id = $8, locked_by = NULL, locked_until = NULL, cashed = false, returned_at = NULL, delivered_at = NULL, reorder_of = NULL, no_conf_pay = false WHERE id = $1`,
    [id, zr, `16-RE${id}-ZR`, `zr-re-${id}`, WH, 2000 * qty, confId, suivi.session.profile.id],
  );
  await db.query(`DELETE FROM order_events WHERE order_id = $1 AND (kind IN ('call', 'suivi_motif') OR (kind = 'follow_status' AND to_value = 'alert'))`, [id]);
  await db.query(`INSERT INTO order_events (order_id, user_id, kind, from_value, to_value, note, at) VALUES ($1, NULL, 'follow_status', 'out_for_delivery', 'alert', 'ZR : Commande annulée', now() - interval '2 hours')`, [id]);
  for (const t of ['order_faults', 'parcel_contents']) await db.query(`DELETE FROM ${t} WHERE order_id = $1`, [id]);
  return id;
}
/** the agent called the customer (the phone button): « Annuler » and « Recommander » open */
const called = (id: number) => call('orders.logCall', suivi, { id });
const reorder = (i: Record<string, unknown>) => call('suivi.reorder', suivi, i) as Promise<any>;
/** the depot receives the parcel back */
const backAtDepot = async (id: number) => call('orders.setFollow', admin, { ids: [id], status: 'returned' });

test('the locked rule of « Annuler » holds: no call or team note since the alert → refused; only on an alert', async () => {
  const id = await alertParcel();
  await assert.rejects(reorder({ id, want: true, reason: 'other', items: [{ productId: P, variantId: V1, qty: 2 }], team: 'livreur', note: 'Le client a refusé le colis à la porte' }), /appelez d’abord le client/);
  assert.equal((await orderRow(id)).follow_status, 'alert', 'nothing changed');
  await db.query(`UPDATE orders SET follow_status = 'out_for_delivery' WHERE id = $1`, [id]);
  await called(id);
  await assert.rejects(reorder({ id, want: false, reason: 'other', team: 'livreur', note: 'Le client a refusé le colis à la porte' }), /n’est pas en alerte/);
});

test('the team at fault and a note are required (the owner, 9 Dec 2026: « la faute est obligatoire avec note »)', async () => {
  const id = await alertParcel(2);
  await called(id);
  await assert.rejects(call('suivi.reorder', suivi, { id, want: false, reason: 'other', note: 'Le client a refusé le colis' }), /team|Required|requis|obligatoire|Invalid/i);
  await assert.rejects(call('suivi.reorder', suivi, { id, want: false, reason: 'other', team: 'livreur' }), /note|Required|Invalid/i);
  await assert.rejects(call('suivi.reorder', suivi, { id, want: false, reason: 'other', team: 'livreur', note: ' ok ' }), /Écrivez une note/);
  assert.equal((await orderRow(id)).follow_status, 'alert', 'nothing changed');
});

test('wrong quantity, the customer still wants it: old cancelled, Dépôt at fault, real content kept, stock set right, new order at the depot for the confirmer', async () => {
  const id = await alertParcel(2);
  await called(id);
  const s0 = await stockOf(V1);
  // the same content as the order: refused (« Autre raison », or correct it)
  await assert.rejects(reorder({ id, want: true, reason: 'wrong_qty', real: [{ productId: P, variantId: V1, qty: 2 }], items: [{ productId: P, variantId: V1, qty: 2 }], team: 'depot', note: 'Le client a refusé le colis à la porte' }), /même que la commande/);
  // no real content written: refused
  await assert.rejects(reorder({ id, want: true, reason: 'wrong_qty', items: [{ productId: P, variantId: V1, qty: 2 }], team: 'depot', note: 'Le client a refusé le colis à la porte' }), /vraiment dans le colis/);
  const r = await reorder({ id, want: true, reason: 'wrong_qty', real: [{ productId: P, variantId: V1, qty: 1 }], items: [{ productId: P, variantId: V1, qty: 2 }], address: 'Cité 200 logements, bloc B', team: 'depot', note: 'Le client a refusé le colis à la porte' });
  // the old order: cancelled at once, as « Annuler » after a call
  const old = await orderRow(id);
  assert.equal(old.follow_status, 'returning');
  // the fault: 1 piece received, 2 ordered → the depot sent the wrong quantity
  assert.deepEqual(await faultOf(id), { reason: 'wrong_qty', team: 'depot', moment: 'swap' });
  assert.equal(r.team, 'depot');
  // what is really in the parcel, and the stock set right at once: 2 left on paper, 1 really did → +1 back on the shelf
  const c = await contentOf(id);
  assert.deepEqual([c.reason, c.damaged, c.items], ['wrong_qty', false, [{ productId: P, variantId: V1, qty: 1 }]]);
  assert.equal((await stockOf(V1)).qty, s0.qty + 1);
  const mv = (await db.query(`SELECT delta, reason FROM stock_movements WHERE order_id = $1 AND reason = 'real_content'`, [id]))[0];
  assert.deepEqual([Number(mv.delta), mv.reason], [1, 'real_content']);
  // the new order: confirmed without a call, at the depot, Samira's (she confirmed the first one), paid normally
  assert.ok(r.made, 'a new order');
  const n = await orderRow(r.made.id);
  assert.deepEqual([n.conf_status, n.follow_status, Number(n.agent_id), Number(n.reorder_of), n.no_conf_pay], ['confirmed', 'to_prepare', confId, id, false]);
  assert.equal(n.address, 'Cité 200 logements, bloc B', 'the agent’s change');
  // confirmed: Samira's chef goes into its agent manager box at once, as at any confirmation (his Superviseur pay;
  // second-model review of 13 Dec 2026)
  const yacine = (await as(EMAILS.manager)).session.profile.id;
  assert.equal(Number((await db.query('SELECT conf_manager_id FROM orders WHERE id = $1', [r.made.id]))[0].conf_manager_id), yacine, 'Samira’s chef in its box');
  // the old order's history says where the new one is
  assert.ok((await db.query(`SELECT 1 FROM order_events WHERE order_id = $1 AND data->>'reorderedTo' = $2`, [id, String(r.made.id)])).length);
  // the parcel comes back: only the piece really in it goes back on the shelf (never the 2 of the order)
  const s1 = await stockOf(V1);
  await backAtDepot(id);
  assert.equal((await stockOf(V1)).qty, s1.qty + 1);
});

test('one relaunch only: a relaunched order refused again can only be cancelled', async () => {
  const id = await alertParcel(2);
  await called(id);
  const r = await reorder({ id, want: true, reason: 'other', items: [{ productId: P, variantId: V1, qty: 2 }], team: 'livreur', note: 'Le client a refusé le colis à la porte' });
  const again = r.made.id as number;
  used.add(again);
  // its parcel leaves and comes back refused: an alert again
  const zr = Number((await db.query(`SELECT id FROM delivery_companies WHERE kind = 'zr' ORDER BY id LIMIT 1`))[0].id);
  await db.query(`UPDATE orders SET follow_status = 'alert', shipped_at = now(), company_id = $2, tracking = $3, follow_agent_id = $4, warehouse_id = $5 WHERE id = $1`, [again, zr, `16-RA${again}-ZR`, suivi.session.profile.id, WH]);
  await db.query(`INSERT INTO order_events (order_id, user_id, kind, from_value, to_value, note, at) VALUES ($1, NULL, 'follow_status', 'out_for_delivery', 'alert', 'ZR : Commande annulée', now() - interval '1 hour')`, [again]);
  await called(again);
  const info: any = await call('suivi.reorderInfo', suivi, { id: again });
  assert.equal(info.canReorder, false);
  await assert.rejects(reorder({ id: again, want: true, reason: 'other', items: [{ productId: P, variantId: V1, qty: 2 }], team: 'livreur', note: 'Le client a refusé le colis à la porte' }), /qu’une fois/);
  const c = await reorder({ id: again, want: false, reason: 'other', team: 'livreur', note: 'Le client a refusé le colis à la porte' });
  assert.equal(c.made, null);
  assert.equal((await orderRow(again)).follow_status, 'returning');
});

test('the Confirmation at fault: the new order is never paid to the confirmation (the other one is)', async () => {
  const a = await alertParcel(2);
  const b = await alertParcel(2);
  await called(a);
  await called(b);
  const ra = await reorder({ id: a, want: true, reason: 'wrong_qty', real: [{ productId: P, variantId: V1, qty: 1 }], items: [{ productId: P, variantId: V1, qty: 1 }], team: 'confirmation', note: 'Le client a refusé le colis à la porte' });
  const rb = await reorder({ id: b, want: true, reason: 'wrong_qty', real: [{ productId: P, variantId: V1, qty: 1 }], items: [{ productId: P, variantId: V1, qty: 1 }], team: 'depot', note: 'Le client a refusé le colis à la porte' });
  assert.equal((await faultOf(a)).team, 'confirmation', 'the agent’s pick stands');
  assert.equal((await orderRow(ra.made.id)).no_conf_pay, true);
  assert.equal((await orderRow(rb.made.id)).no_conf_pay, false);
  // both delivered now: Samira's pay counts the second one only
  for (const x of [ra.made.id, rb.made.id]) {
    used.add(x);
    await db.query(`UPDATE orders SET follow_status = 'delivered', shipped_at = now() - interval '1 day', delivered_at = now() WHERE id = $1`, [x]);
  }
  const now = Date.now();
  const rows: any[] = await call('pay.rows', admin, { personId: confId, from: new Date(now - 3_600_000).toISOString(), to: new Date(now + 3_600_000).toISOString() }) as any;
  const refs = new Set((Array.isArray(rows) ? rows : (rows as any).rows ?? []).map((x: any) => x.ref));
  assert.ok(!refs.has(ra.made.ref), 'the Confirmation’s fault: not paid');
  assert.ok(refs.has(rb.made.ref), `the depot’s fault: paid as usual (${[...refs].join(', ')})`);
});

test('wrong colour, the customer does not want it any more: only cancelled; stock swapped colour for colour; the swap looks for the real colour', async () => {
  const id = await alertParcel(2);
  await called(id);
  const [v1, v2] = [await stockOf(V1), await stockOf(V2)];
  const r = await reorder({ id, want: false, reason: 'wrong_variant', real: [{ productId: P, variantId: V2, qty: 2 }], team: 'depot', note: 'Le client a refusé le colis à la porte' });
  assert.equal(r.made, null, 'no new order');
  assert.equal((await orderRow(id)).follow_status, 'returning');
  // the customer saw another colour than the order's: the depot sent the wrong one
  assert.equal((await faultOf(id)).team, 'depot');
  // V1 never left (+2 back), V2 did (−2)
  assert.equal((await stockOf(V1)).qty, v1.qty + 2);
  assert.equal((await stockOf(V2)).qty, v2.qty - 2);
  // a confirmed order at the depot asking for 2 × V2 can take the parcel; one asking for 2 × V1 (the bordereau) cannot
  const want = async (variantId: number) => {
    const w = (await db.query(`SELECT id FROM orders WHERE conf_status = 'confirmed' AND NOT is_exchange AND shipped_at IS NULL AND NOT (id = ANY($1)) ORDER BY id LIMIT 1`, [[...used]]))[0];
    const to = Number(w.id);
    used.add(to);
    const wil = (await db.query('SELECT wilaya_id FROM orders WHERE id = $1', [id]))[0].wilaya_id;
    await db.query(`UPDATE orders SET wilaya_id = $2, is_stopdesk = false, stopdesk_id = NULL, follow_status = 'to_prepare', tracking = NULL WHERE id = $1`, [to, wil]);
    await db.query('DELETE FROM order_items WHERE order_id = $1', [to]);
    await db.query(
      `INSERT INTO order_items (order_id, product_id, variant_id, name, variant_title, qty, unit_price, purchase_price, is_upsell)
       SELECT $1, p.id, v.id, p.name, v.title, 2, 2000, 0, false FROM products p JOIN product_variants v ON v.id = $2 WHERE p.id = v.product_id`,
      [to, variantId],
    );
    return to;
  };
  const real = await want(V2);
  const label = await want(V1);
  const c: any = await call('suivi.swapCandidates', suivi, { fromId: id });
  const ids = c.rows.map((x: any) => x.id);
  assert.ok(ids.includes(real), 'the real colour');
  assert.ok(!ids.includes(label), 'never the bordereau’s colour');
  assert.equal(c.from.items[0].variantId, V2, 'the window shows what is really in the parcel');
  // back at the depot: the 2 × V2 really in it go back on the shelf
  const s2 = await stockOf(V2);
  const s1 = await stockOf(V1);
  await backAtDepot(id);
  assert.equal((await stockOf(V2)).qty, s2.qty + 2);
  assert.equal((await stockOf(V1)).qty, s1.qty, 'nothing of V1 comes back');
});

test('damaged: never swapped; the new order goes; the parcel comes back into the broken stock, never sold', async () => {
  const id = await alertParcel(2);
  await called(id);
  const s0 = await stockOf(V1);
  const r = await reorder({ id, want: true, reason: 'broken', badlyPacked: false, items: [{ productId: P, variantId: V1, qty: 2 }], team: 'societe', note: 'Le client a refusé le colis à la porte' });
  // not badly packed: the delivery company broke it
  assert.equal((await faultOf(id)).team, 'societe');
  assert.equal(r.swap, false);
  assert.ok(r.made);
  const c = await contentOf(id);
  assert.equal(c.damaged, true);
  assert.equal((await stockOf(V1)).qty, s0.qty, 'no correction: what left is what the order says');
  // never in Suivi › Swap
  const why = (await swapNotNow(suivi, [id])).get(id);
  assert.match(String(why), /Endommagé/);
  // back at the depot: into the broken stock, the stock that is sold unchanged
  await backAtDepot(id);
  const s1 = await stockOf(V1);
  assert.deepEqual([s1.qty, s1.broken], [s0.qty, s0.broken + 2]);
});

test('another reason, the same pieces: the old discount kept, no real content, the team Pilotix proposes is shown before', async () => {
  const id = await alertParcel(2);
  await db.query(`UPDATE orders SET discount = 300, total = total - 300 WHERE id = $1`, [id]);
  await called(id);
  const f: any = await call('suivi.reorderFault', suivi, { id, reason: 'wrong_qty', real: [{ productId: P, variantId: V1, qty: 1 }] });
  assert.equal(f.team, 'depot');
  const g: any = await call('suivi.reorderFault', suivi, { id, reason: 'wrong_qty' });
  assert.equal(g.team, 'unknown', 'not written yet: to say');
  const same: any = await call('suivi.reorderFault', suivi, { id, reason: 'wrong_qty', real: [{ productId: P, variantId: V1, qty: 2 }] });
  assert.equal(same.team, 'unknown', 'the order’s own pieces (the window’s first state): no team proposed yet');
  const r = await reorder({ id, want: true, reason: 'other', items: [{ productId: P, variantId: V1, qty: 2 }], team: 'livreur', note: 'Le client a refusé le colis à la porte' });
  assert.equal(await contentOf(id), undefined);
  assert.equal(Number((await orderRow(r.made.id)).discount), 300);
  // a second « Recommander » on the same parcel: it is no longer an alert
  await assert.rejects(reorder({ id, want: true, reason: 'other', items: [{ productId: P, variantId: V1, qty: 2 }], team: 'livreur', note: 'Le client a refusé le colis à la porte' }), /n’est pas en alerte/);
});

test('someone without the Suivi role is refused', async () => {
  const id = await alertParcel(2);
  const conf = await as(EMAILS.conf);
  await assert.rejects(call('suivi.reorder', conf, { id, want: false, reason: 'other', team: 'livreur', note: 'Le client a refusé le colis' }), /Accès refusé|refus/);
});
