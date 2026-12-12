// Swap with ZR (owner, 24 Nov 2026: « swap done through the API directly, with one click; the same wilaya and the same
// variant first, then the same variant; another variant never shown »): ZR makes it itself through its own swap API, only
// an order asking for exactly the parcel's products receives it, the same wilaya first; ZR's « Commande annulée » under
// any status is an alert (PX1254 and PX1276 stayed « En livraison »); a swap Pilotix made alone can be undone.
import assert from 'node:assert/strict';
import { afterEach, before, test } from 'node:test';
import { itemsKey, swapWayOf, zrSwapStatus } from '@pilotix/shared';
import { call, Ctx, Db } from '../index';
import { helpers, resolveStatus } from '../couriers/load';
import type { CourierCompany, Parcel } from '../couriers/types';
import { zr } from '../couriers/zr';
import { stillFits } from '../modules/notify';
import { EMAILS, setup } from './harness';

let db: Db;
let as: (email: string, server?: Ctx['server']) => Promise<Ctx>;

before(async () => {
  ({ db, as } = await setup(300));
});

const real = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = real;
});

const companyId = async (kind: string) => Number((await db.query('SELECT id FROM delivery_companies WHERE kind = $1 ORDER BY id LIMIT 1', [kind]))[0].id);
const used = new Set<number>();
/** `to` asks for exactly the products of `from`'s parcel (or `variantOf`: the same product, another variant). */
async function copyItems(from: number, to: number) {
  await db.query('DELETE FROM order_items WHERE order_id = $1', [to]);
  await db.query(
    `INSERT INTO order_items (order_id, product_id, variant_id, name, variant_title, qty, unit_price, purchase_price, is_upsell, for_product_id)
     SELECT $2, product_id, variant_id, name, variant_title, qty, unit_price, purchase_price, is_upsell, for_product_id FROM order_items WHERE order_id = $1`,
    [from, to],
  );
}
/** A ZR parcel its customer cancelled, still at its destination (ZR lets swap it), in wilaya `w`. */
async function cancelledAtZr(w: number, status = 'Sortie en livraison · Commande annulée') {
  // (one whose product has another variant too: the list test needs it)
  const r = (
    await db.query(
      `SELECT o.id FROM orders o WHERE o.shipped_at IS NOT NULL AND o.tracking IS NOT NULL AND NOT o.is_exchange AND NOT (o.id = ANY($1))
         AND EXISTS (SELECT 1 FROM order_items i JOIN product_variants v ON v.product_id = i.product_id AND v.id <> i.variant_id WHERE i.order_id = o.id)
       ORDER BY o.id LIMIT 1`,
      [[...used]],
    )
  )[0];
  const id = Number(r.id);
  used.add(id);
  await db.query(`UPDATE orders SET company_id = $2, wilaya_id = $3, follow_status = 'alert', sub_status = NULL, ext_status = $4, ext_id = $5, tracking = $6, cashed = false WHERE id = $1`, [
    id,
    await companyId('zr'),
    w,
    status,
    `zr-uuid-${id}`,
    `16-TEST${id}-ZR`,
  ]);
  // the team closed its alert as the customer said on a call — only then a swap (the owner, 3 Dec 2026: « client cancel
  // after calling him it should go out from suivi to be able to be swapable »)
  await db.query(`DELETE FROM order_events WHERE order_id = $1 AND (kind IN ('call', 'suivi_motif') OR (kind = 'follow_status' AND to_value = 'alert'))`, [id]);
  await db.query(`UPDATE orders SET follow_status = 'returning' WHERE id = $1`, [id]);
  await db.query(
    `INSERT INTO order_events (order_id, user_id, kind, from_value, to_value, note, at) VALUES
       ($1, NULL, 'follow_status', 'out_for_delivery', 'alert', $2, now() - interval '2 hours'),
       ($1, (SELECT min(id) FROM profiles WHERE 'suivi' = ANY(roles)), 'call', NULL, NULL, NULL, now() - interval '1 hour'),
       ($1, (SELECT min(id) FROM profiles WHERE 'suivi' = ANY(roles)), 'follow_status', 'alert', 'returning', 'Le client annule lui-même (suivi)', now() - interval '30 minutes')`,
    [id, `ZR : ${status}`],
  );
  return id;
}
/** A confirmed order waiting at the depot (home delivery, no parcel made yet), in wilaya `w`, asking for what `like` asks. */
async function waiting(w: number, like: number) {
  const r = (await db.query(`SELECT id FROM orders WHERE shipped_at IS NULL AND NOT is_exchange AND NOT (id = ANY($1)) ORDER BY id DESC LIMIT 1`, [[...used]]))[0];
  const id = Number(r.id);
  used.add(id);
  await db.query(
    `UPDATE orders SET conf_status = 'confirmed', confirmed_at = COALESCE(confirmed_at, now()), follow_status = 'to_prepare', sub_status = NULL, tracking = NULL, ext_id = NULL,
       wilaya_id = $2, is_stopdesk = false, stopdesk_id = NULL, cashed = false WHERE id = $1`,
    [id, w],
  );
  await copyItems(like, id);
  return id;
}
/** The same product as one of `like`'s lines, another of its variants. */
async function otherVariant(id: number, like: number) {
  for (const l of await db.query('SELECT product_id, variant_id FROM order_items WHERE order_id = $1 AND variant_id IS NOT NULL ORDER BY id', [like])) {
    const v = (await db.query('SELECT id FROM product_variants WHERE product_id = $1 AND id <> $2 ORDER BY id LIMIT 1', [l.product_id, l.variant_id]))[0];
    if (!v) continue;
    await db.query('UPDATE order_items SET variant_id = $2 WHERE order_id = $1 AND variant_id = $3', [id, v.id, l.variant_id]);
    return;
  }
  assert.fail('a product with two variants in the parcel');
}

test('ZR takes a swap only while the customer cancelled or never answered, before the parcel leaves for its return', () => {
  assert.equal(zrSwapStatus('Sortie en livraison · Commande annulée'), true);
  assert.equal(zrSwapStatus('Confirmé au bureau · Commande annulée'), true);
  assert.equal(zrSwapStatus('En livraison · Ne répond pas 3'), true);
  assert.equal(zrSwapStatus('Sortie en livraison · Ne répond pas 2'), false, 'not yet: the third call');
  assert.equal(zrSwapStatus('Dispatch dans une autre wilaya · Commande annulée'), false, 'PX1250: already on its way back');
  assert.equal(zrSwapStatus('Sortie en livraison'), false);
  const o = (followStatus: string, extStatus: string | null) => ({ followStatus, extStatus, shippedAt: '2026-11-23T10:00:00.000Z' });
  assert.equal(swapWayOf(o('alert', 'Sortie en livraison · Commande annulée'), 'zr'), 'api');
  assert.equal(swapWayOf(o('out_for_delivery', 'Sortie en livraison · Commande annulée'), 'zr'), 'api', 'PX1254, PX1276');
  assert.equal(swapWayOf(o('returning', 'Dispatch dans une autre wilaya · Commande annulée'), 'zr'), null, 'ZR no longer takes it');
  assert.equal(swapWayOf(o('returning', 'Retour en cours'), 'yalidine'), 'manual');
  assert.equal(swapWayOf(o('returning', null), 'own'), 'manual');
  assert.equal(swapWayOf({ followStatus: 'returning', extStatus: null, shippedAt: null }, 'own'), null, 'never left the depot');
  // the same products, variants and quantities, whatever their order
  assert.equal(itemsKey([{ productId: 1, variantId: 2, qty: 1 }, { productId: 1, variantId: 3, qty: 1 }]), itemsKey([{ productId: 1, variantId: 3, qty: 1 }, { productId: 1, variantId: 2, qty: 1 }]));
  assert.notEqual(itemsKey([{ productId: 1, variantId: 2, qty: 1 }, { productId: 1, variantId: 3, qty: 1 }]), itemsKey([{ productId: 1, variantId: 3, qty: 1 }]), 'PX1250 (Bleu + Beige) is not PX1347 (Beige)');
});

test('ZR « Commande annulée » under any status is an alert, never during the return; the seller’s own choice comes first', () => {
  const st = zr.statuses;
  const sit = zr.situations;
  const r = (status: string, key: string | null, mapped?: 'returning') => ({ status, key: key ?? undefined, ...(mapped ? { mapped } : {}) });
  // PX1254 / PX1276: ZR's status had been taken for « Sortie en livraison » and stayed « En livraison »
  assert.equal(resolveStatus(st, {}, r('Sortie en livraison · Commande annulée', 'sortie_en_livraison'), sit), 'alert');
  assert.equal(resolveStatus(st, { 'Sortie en livraison': 'out_for_delivery' }, r('Sortie en livraison · Commande annulée', 'sortie_en_livraison'), sit), 'alert');
  assert.equal(resolveStatus(st, {}, r('Confirmé au bureau · Ne répond pas 3', 'confirme_au_bureau'), sit), 'alert');
  // the return: ZR's own word (isReturn) wins
  assert.equal(resolveStatus(st, {}, r('Dispatch dans une autre wilaya · Commande annulée', 'dispatch', 'returning'), sit), 'returning');
  assert.equal(resolveStatus(st, {}, r('Retourné · Commande annulée', 'retourne'), sit), 'returning');
  // the seller unticked this exact status in « Alertes du Suivi »: kept
  assert.equal(resolveStatus(st, { 'Sortie en livraison · Commande annulée': 'out_for_delivery' }, r('Sortie en livraison · Commande annulée', 'sortie_en_livraison'), sit), 'out_for_delivery');
  // other situations are untouched
  assert.equal(resolveStatus(st, {}, r('Sortie en livraison · Ne répond pas 1', 'sortie_en_livraison'), sit), 'out_for_delivery');
});

test('the swap list: exactly the parcel’s products only (another variant never, not even in search), the same wilaya first', async () => {
  const admin = await as(EMAILS.admin);
  const a = await cancelledAtZr(19);
  const far = await waiting(16, a);
  const near = await waiting(19, a);
  const variant = await waiting(19, a);
  await otherVariant(variant, a);
  const got: any = await call('suivi.swapCandidates', admin, { fromId: a });
  const ids = got.rows.map((x: any) => x.id);
  assert.ok(ids.indexOf(near) >= 0 && ids.indexOf(far) > ids.indexOf(near), 'the same wilaya first, then another wilaya');
  assert.ok(!ids.includes(variant), 'another variant is never offered');
  assert.equal(got.viaApi, true);
  const phone = (await db.query('SELECT phone FROM orders WHERE id = $1', [variant]))[0].phone;
  const found: any = await call('suivi.swapCandidates', admin, { fromId: a, q: phone });
  assert.ok(!found.rows.some((x: any) => x.id === variant), 'nor found by its phone');
  await assert.rejects(call('suivi.swap', admin, { fromId: a, toId: variant }), /pas exactement les mêmes produits/);
});

test('ZR’s southern wilayas: a parcel at Adrar only goes to a customer of Adrar', async () => {
  const admin = await as(EMAILS.admin);
  const a = await cancelledAtZr(1);
  const other = await waiting(16, a);
  const same = await waiting(1, a);
  const got: any = await call('suivi.swapCandidates', admin, { fromId: a });
  assert.equal(got.sameWilayaOnly, true);
  assert.ok(got.rows.some((x: any) => x.id === same));
  assert.ok(!got.rows.some((x: any) => x.id === other));
  await assert.rejects(call('suivi.swap', admin, { fromId: a, toId: other }), /que dans la même wilaya/);
});

test('swap at ZR (server): one click through ZR’s swap API, its new number kept; its refusal changes nothing; never undone', async () => {
  const calls: [string, any][] = [];
  let refuse = false;
  const server = {
    courier: async (action: string, args: any) => {
      calls.push([action, args]);
      if (action === 'services') return [{ key: 'swapSameCity', price: 50 }, { key: 'swapOtherCity', price: 100 }];
      if (action === 'parcel') return { state: 'Sortie en livraison', situation: 'Commande annulée', swap: { eligible: true, count: 0, sameCityPrice: 50, differentCityPrice: 100 } };
      if (action === 'swap') {
        if (refuse) throw new Error('ZR refuse le swap de ce colis maintenant (Vers wilaya · Commande annulée)');
        return { extId: 'swap-1', parcelExtId: args.item.extId, tracking: '19-NEWSWAP-ZR' };
      }
      return null;
    },
    meta: async () => null,
    hashPassword: async (s: string) => s,
    publicUrl: 'https://pilotix.example',
  } as unknown as Ctx['server'];
  const admin = await as(EMAILS.admin, server);
  const a = await cancelledAtZr(19);
  const b = await waiting(19, a);
  const cands: any = await call('suivi.swapCandidates', admin, { fromId: a });
  assert.deepEqual(cands.courier, { eligible: true, count: 0, same: 50, other: 100 });
  const r: any = await call('suivi.swap', admin, { fromId: a, toId: b });
  const sent = calls.find(([x]) => x === 'swap');
  assert.ok(sent, 'asked to ZR');
  assert.equal(sent![1].orderId, b);
  assert.equal(sent![1].item.extId, `zr-uuid-${a}`);
  assert.equal(r.viaApi, true);
  assert.equal(r.swapFee, 50);
  assert.equal(r.to.tracking, '19-NEWSWAP-ZR', 'ZR’s new number');
  assert.equal(r.to.followStatus, 'out_for_delivery');
  assert.equal(r.from.subStatus, 'annule_swappe');
  const ev = (await db.query(`SELECT note, data FROM order_events WHERE order_id = $1 AND kind = 'follow_status' ORDER BY id DESC LIMIT 1`, [b]))[0];
  assert.match(ev.note, /fait chez ZR[^·]* par API · nouveau n° 19-NEWSWAP-ZR/);
  assert.equal(ev.data.via_api, true);
  // made at ZR: never undone from Pilotix (ZR cannot)
  const last: any = await call('orders.lastChange', admin, { id: b });
  assert.equal(last.swapUndo, false);
  await assert.rejects(call('suivi.unswap', admin, { id: b }), /par API/);
  // ZR refuses: nothing moves in Pilotix, its words are shown
  refuse = true;
  const a2 = await cancelledAtZr(19);
  const b2 = await waiting(19, a2);
  const before = (await db.query('SELECT id, follow_status, tracking FROM orders WHERE id = ANY($1) ORDER BY id', [[a2, b2]])).map((x: any) => [Number(x.id), x.follow_status, x.tracking]);
  await assert.rejects(call('suivi.swap', admin, { fromId: a2, toId: b2 }), /ZR refuse le swap/);
  const after = (await db.query('SELECT id, follow_status, tracking FROM orders WHERE id = ANY($1) ORDER BY id', [[a2, b2]])).map((x: any) => [Number(x.id), x.follow_status, x.tracking]);
  assert.deepEqual(after, before);
});

test('a suivi agent: every waiting order of the shop in his swap list (not only his own), then the parcel in his « En livraison » with « Swap »', async () => {
  const nadia = await as(EMAILS.suivi);
  const me = Number(nadia.session.profile.id);
  const a = await cancelledAtZr(19);
  await db.query('UPDATE orders SET follow_agent_id = $2 WHERE id = $1', [a, me]);
  const b = await waiting(19, a);
  // b: nobody's yet — never given to him, typed by someone else
  await db.query('UPDATE orders SET agent_id = NULL, follow_agent_id = NULL, created_by = NULL, locked_by = NULL, locked_until = NULL WHERE id = $1', [b]);
  await assert.rejects(call('orders.get', nadia, { id: b }), /autre agent/);
  const got: any = await call('suivi.swapCandidates', nadia, { fromId: a });
  assert.ok(got.rows.some((x: any) => x.id === b), 'in his swap list');
  const phone = (await db.query('SELECT phone FROM orders WHERE id = $1', [b]))[0].phone;
  const found: any = await call('suivi.swapCandidates', nadia, { fromId: a, q: phone });
  assert.ok(found.rows.some((x: any) => x.id === b), 'and found by its phone');
  const r: any = await call('suivi.swap', nadia, { fromId: a, toId: b });
  assert.deepEqual([r.to.followStatus, r.to.subStatus, r.to.followAgentId], ['out_for_delivery', 'livraison_swappe', me], 'followed by him, with its « Swap » tag');
  assert.equal(r.from.subStatus, 'annule_swappe');
  const road: any = await call('suivi.list', nadia, { tab: 'enlivraison', pageSize: 500 });
  assert.ok(road.rows.some((x: any) => x.id === b), 'in his « En livraison »');
});

test('a swap Pilotix made alone (no swap API) can be undone: the parcel back to its order, the other one back to prepare', async () => {
  const admin = await as(EMAILS.admin);
  const ya = await companyId('yalidine');
  const r = (await db.query(`SELECT id FROM orders WHERE shipped_at IS NOT NULL AND tracking IS NOT NULL AND NOT is_exchange AND NOT (id = ANY($1)) ORDER BY id DESC LIMIT 1`, [[...used]]))[0];
  const a = Number(r.id);
  used.add(a);
  await db.query(`UPDATE orders SET company_id = $2, follow_status = 'returning', sub_status = NULL, tracking = 'YAL-UNDO-1', ext_id = NULL, cashed = false WHERE id = $1`, [a, ya]);
  const b = await waiting(16, a);
  const fa = Number((await db.query(`SELECT id FROM profiles WHERE email = $1`, [EMAILS.suivi]))[0].id);
  await db.query('UPDATE orders SET follow_agent_id = $2 WHERE id = $1', [a, fa]);
  await db.query('UPDATE orders SET follow_agent_id = NULL WHERE id = $1', [b]);
  const swapped: any = await call('suivi.swap', admin, { fromId: a, toId: b });
  assert.equal(swapped.viaApi, false);
  assert.equal(swapped.to.tracking, 'YAL-UNDO-1');
  assert.equal(swapped.to.followAgentId, fa, 'the parcel stays with the suivi agent who followed it');
  const last: any = await call('orders.lastChange', admin, { id: b });
  assert.equal(last.why, 'swap');
  assert.equal(last.swapUndo, true);
  const back: any = await call('suivi.unswap', admin, { id: b });
  assert.equal(back.from.tracking, 'YAL-UNDO-1');
  assert.equal(back.from.followStatus, 'returning');
  assert.equal(back.from.subStatus, null);
  assert.equal(back.to.tracking, null);
  assert.equal(back.to.followStatus, 'to_prepare');
  assert.equal(back.to.shippedAt, null, 'its own stock never left: it leaves with its own parcel');
  assert.equal(back.to.followAgentId, null, 'its own suivi agent again (nobody yet)');
  await assert.rejects(call('suivi.unswap', admin, { id: a }), /rien à annuler/);
});

test('« Annuler le swap » across two warehouses: B goes back to its own warehouse, and its stock leaves from there (C-03c-fix2)', async () => {
  const admin = await as(EMAILS.admin);
  const ya = await companyId('yalidine');
  const r = (await db.query(`SELECT id FROM orders WHERE shipped_at IS NOT NULL AND tracking IS NOT NULL AND NOT is_exchange AND NOT (id = ANY($1)) ORDER BY id DESC LIMIT 1`, [[...used]]))[0];
  const a = Number(r.id);
  used.add(a);
  const wa = Number((await db.query(`INSERT INTO warehouses (name, active, wilaya_id) VALUES ('Swap A depot', true, 16) RETURNING id`))[0].id);
  const wb = Number((await db.query(`INSERT INTO warehouses (name, active, wilaya_id) VALUES ('Swap B depot', true, 31) RETURNING id`))[0].id);
  await db.query(`UPDATE orders SET company_id = $2, follow_status = 'returning', sub_status = NULL, tracking = 'YAL-UNDO-WH', ext_id = NULL, cashed = false, warehouse_id = $3 WHERE id = $1`, [a, ya, wa]);
  const b = await waiting(16, a);
  await db.query('UPDATE orders SET warehouse_id = $2, shipped_at = NULL WHERE id = $1', [b, wb]);
  const swapped: any = await call('suivi.swap', admin, { fromId: a, toId: b });
  assert.equal(swapped.viaApi, false);
  assert.equal(swapped.to.warehouseId, wa, 'during the swap B leaves with A’s parcel, from A’s warehouse');
  const back: any = await call('suivi.unswap', admin, { id: b });
  assert.equal(back.to.warehouseId, wb, 'B is back in its own warehouse');
  assert.equal(back.from.warehouseId, wa, 'A keeps its own');
  // B ships with its own parcel: its pieces leave B's warehouse, never A's
  await call('orders.setFollow', admin, { ids: [b], status: 'shipped', tracking: `TRK-UNSWAP-${b}` });
  const moves = await db.query(`SELECT warehouse_id, delta FROM stock_movements WHERE order_id = $1 AND reason = 'shipped'`, [b]);
  assert.ok(moves.length > 0, 'its stock left the depot');
  assert.ok(moves.every((m: any) => Number(m.warehouse_id) === wb), 'from B’s own warehouse');
});

test('a swap: B’s customer gets the « En livraison » message like any parcel going out; « Annuler le swap » drops it if not sent yet (D9)', async () => {
  const admin = await as(EMAILS.admin);
  const g: any = await call('notify.settings.get', admin, {});
  await call('notify.settings.save', admin, { ...g.settings, enabled: true, quietFrom: 0, quietTo: 0, cases: { ...g.settings.cases, out_for_delivery: true, stopdesk: true } });
  const ya = await companyId('yalidine');
  const r = (await db.query(`SELECT id FROM orders WHERE shipped_at IS NOT NULL AND tracking IS NOT NULL AND NOT is_exchange AND NOT (id = ANY($1)) ORDER BY id DESC LIMIT 1`, [[...used]]))[0];
  const a = Number(r.id);
  used.add(a);
  await db.query(`UPDATE orders SET company_id = $2, follow_status = 'returning', sub_status = NULL, tracking = 'YAL-MSG-1', ext_id = NULL, cashed = false WHERE id = $1`, [a, ya]);
  const b = await waiting(16, a);
  const notes = async () => db.query(`SELECT kind, status FROM notifications WHERE order_id = $1 AND kind IN ('out_for_delivery','stopdesk') ORDER BY id`, [b]);
  assert.equal((await notes()).length, 0);
  await call('suivi.swap', admin, { fromId: a, toId: b });
  const stop = (await db.query('SELECT is_stopdesk FROM orders WHERE id = $1', [b]))[0].is_stopdesk;
  const after = await notes();
  assert.deepEqual(after.map((n: any) => n.kind), [stop ? 'stopdesk' : 'out_for_delivery'], 'one message, like setFollow « En livraison »');
  // undone before it is sent: never sent (B waits « À préparer » again)
  await call('suivi.unswap', admin, { id: b });
  const row = (await db.query('SELECT conf_status, follow_status, is_stopdesk FROM orders WHERE id = $1', [b]))[0];
  assert.equal(stillFits(after[0].kind, row), false, 'dropped at send time');
  await call('notify.settings.save', admin, g.settings);
});

test('ZR’s swap API: the new customer, phones, address and amount in one call; refused at once when ZR no longer takes it', async () => {
  const c: CourierCompany = { id: 1, name: 'ZR', kind: 'zr', secret: { api_key: 'k', tenant: 't' }, settings: {}, statusMap: {}, shop: { name: 'Test', fromWilayaId: 16, fromWilaya: 'Alger' }, cacheKey: 'swap-test' } as CourierCompany;
  const to = { id: 9, ref: 'PX9', customer_name: 'Islam', phone: '0558361171', phone2: null, wilaya_id: 40, wilaya: 'Khenchela', wilaya_ar: 'خنشلة', commune: 'Bouhmama', address: 'Bouhmama', is_stopdesk: false, stopdesk_ext_id: null, stopdesk_name: null, stopdesk_commune: null, stopdesk_wilaya_id: null, total: 3050, subtotal: 2300, delivery_fee: 950, products: '1 × Pouf (Beige)', items: [], pieces: 1, weight: 1, delivery_note: '', is_exchange: false, tracking: null, ext_id: null, retry: false } as Parcel;
  const seen: { method: string; path: string; body: any }[] = [];
  let eligible = true;
  globalThis.fetch = (async (u: string, o: any = {}) => {
    const path = String(u).replace(/^.*\/api\/v1/, '');
    const body = o.body ? JSON.parse(o.body) : null;
    seen.push({ method: o.method ?? 'GET', path, body });
    const json = (x: unknown, status = 200) => new Response(JSON.stringify(x), { status, headers: { 'Content-Type': 'application/json' } });
    if (path.startsWith('/parcels/')) return json({ id: 'uuid-1', trackingNumber: seen.some((x) => x.path.endsWith('/swap')) ? '40-NEW-ZR' : '12-OLD-ZR', state: { name: 'sortie_en_livraison', description: 'Sortie en livraison' }, situation: { name: 'Commande annulée' }, swap: { count: 0, isEligibleForSwap: eligible } });
    if (path === '/territories/search') return json({ items: [{ id: 'w40', code: 40, level: 'wilaya', name: 'Khenchela' }, { id: 'c1', parentId: 'w40', level: 'commune', name: 'Bouhmama', nameArabic: 'بوحمامة' }], hasNext: false });
    if (path.endsWith('/swap')) return json({ id: 'swap-9' });
    return json({}, 404);
  }) as typeof fetch;
  const sent = await zr.swap!(c, { item: { id: 1, tracking: '12-OLD-ZR', extId: 'uuid-1' }, to }, helpers);
  const post = seen.find((x) => x.path === '/parcel-modification-requests/swap');
  assert.ok(post, 'ZR’s swap address');
  assert.deepEqual(
    { parcelId: post!.body.parcelId, name: post!.body.newCustomerName, phone: post!.body.phone.number1, type: post!.body.deliveryType, city: post!.body.deliveryAddress.cityTerritoryId, district: post!.body.deliveryAddress.districtTerritoryId, amount: post!.body.amount },
    { parcelId: 'uuid-1', name: 'Islam', phone: '+213558361171', type: 'home', city: 'w40', district: 'c1', amount: 3050 },
  );
  assert.deepEqual(sent, { extId: 'swap-9', parcelExtId: 'uuid-1', tracking: '40-NEW-ZR' });
  // ZR says no more: refused before anything is sent
  eligible = false;
  seen.length = 0;
  await assert.rejects(zr.swap!(c, { item: { id: 1, tracking: '12-OLD-ZR', extId: 'uuid-1' }, to }, helpers), /ZR refuse le swap/);
  assert.ok(!seen.some((x) => x.path.endsWith('/swap')));
});

test('ZR refuses its swap to « X-Api-Key »: asked again with « Bearer »; both refused, ZR’s own words are said, and the « Tester » says it', async () => {
  const c: CourierCompany = { id: 1, name: 'ZR', kind: 'zr', secret: { api_key: 'k-123', tenant: 't' }, settings: {}, statusMap: {}, shop: { name: 'Test', fromWilayaId: 16, fromWilaya: 'Alger' }, cacheKey: 'swap-test-2' } as CourierCompany;
  const to = { id: 9, ref: 'PX9', customer_name: 'Islam', phone: '0558361171', phone2: null, wilaya_id: 40, wilaya: 'Khenchela', wilaya_ar: 'خنشلة', commune: 'Bouhmama', address: 'Bouhmama', is_stopdesk: false, stopdesk_ext_id: null, stopdesk_name: null, stopdesk_commune: null, stopdesk_wilaya_id: null, total: 3050, subtotal: 2300, delivery_fee: 950, products: '1 × Pouf (Beige)', items: [], pieces: 1, weight: 1, delivery_note: '', is_exchange: false, tracking: null, ext_id: null, retry: false } as Parcel;
  const seen: { path: string; headers: Record<string, string> }[] = [];
  let bearerOk = false;
  globalThis.fetch = (async (u: string, o: any = {}) => {
    const path = String(u).replace(/^.*\/api\/v1/, '');
    const headers = (o.headers ?? {}) as Record<string, string>;
    seen.push({ path, headers });
    const json = (x: unknown, status = 200) => new Response(JSON.stringify(x), { status, headers: { 'Content-Type': 'application/json' } });
    if (path.startsWith('/parcels/')) return json({ id: 'uuid-1', trackingNumber: '12-OLD-ZR', state: { name: 'sortie_en_livraison', description: 'Sortie en livraison' }, situation: { name: 'Commande annulée' }, swap: { count: 0, isEligibleForSwap: true } });
    if (path === '/territories/search') return json({ items: [{ id: 'w40', code: 40, level: 'wilaya', name: 'Khenchela' }, { id: 'c1', parentId: 'w40', level: 'commune', name: 'Bouhmama', nameArabic: 'بوحمامة' }], hasNext: false });
    if (path.endsWith('/swap')) {
      // ZR's swap: its own site's logins only — the key in « X-Api-Key » is refused
      if (headers['X-Api-Key']) return json({ title: 'Forbidden', status: 403, detail: 'Accès refusé' }, 403);
      if (bearerOk) return json({ id: 'swap-b' });
      return new Response('', { status: 401, headers: { 'WWW-Authenticate': 'Bearer error="invalid_token"' } });
    }
    return json({}, 404);
  }) as typeof fetch;
  const item = { id: 1, tracking: '12-OLD-ZR', extId: 'uuid-1' };
  await assert.rejects(zr.swap!(c, { item, to }, helpers), (e: any) => {
    assert.match(e.message, /Faites ce swap dans l’espace ZR \(menu « Swaps »\)/);
    assert.match(e.message, /réponse de ZR : 403 · /, 'ZR’s own answer, word for word');
    assert.match(e.message, /en « Bearer » : 401 · Bearer error="invalid_token"/);
    return true;
  });
  const tries = seen.filter((x) => x.path.endsWith('/swap'));
  assert.equal(tries.length, 2, 'the two ways, once each');
  assert.equal(tries[1].headers.Authorization, 'Bearer k-123');
  assert.ok(!('X-Api-Key' in tries[1].headers));
  assert.match((await zr.test!(c)).message, /Swap par API : ZR refuse la clé Pilotix \(réponse de ZR : 403/);
  // ZR reads the key in « Bearer »: the swap is made
  bearerOk = true;
  seen.length = 0;
  const sent = await zr.swap!(c, { item, to }, helpers);
  assert.deepEqual(sent, { extId: 'swap-b', parcelExtId: 'uuid-1', tracking: '12-OLD-ZR' });
  assert.match((await zr.test!(c)).message, /Swap par API : prêt \(clé lue en « Bearer »\)/);
});

test('ZR’s parcel read by the sync says when it was swapped, who it goes to now and its number', () => {
  const { swapSeen } = require('../couriers/zr') as typeof import('../couriers/zr');
  assert.deepEqual(swapSeen({ id: 'u1', swap: { count: 0 } }), {});
  assert.deepEqual(swapSeen({ id: 'u1', trackingNumber: '19-NEW-ZR', amount: 3050, swap: { count: 1, swappedAt: '2026-11-26T00:10:00' }, customer: { name: 'Ishak', phone: { number1: '+213795901063', number2: '' } } }), {
    swapped: { count: 1, at: '2026-11-26T00:10:00.000Z', name: 'Ishak', phones: ['+213795901063'], amount: 3050, tracking: '19-NEW-ZR', extId: 'u1', place: null },
  });
});

test('a swap made in ZR › « Swaps »: the sync puts the parcel on its new customer’s order by itself (its own parcel cancelled first); nobody waiting: said once', async () => {
  const zrId = await companyId('zr');
  const asked: [string, any][] = [];
  let phones: string[] = [];
  let amount = 0;
  let tracking = '19-SWAPPED-ZR';
  const server = {
    courier: async (action: string, args: any) => {
      asked.push([action, args]);
      if (action === 'services') return [{ key: 'swapSameCity', price: 50 }, { key: 'swapOtherCity', price: 100 }];
      if (action === 'track')
        return args.items.map((it: any) => ({ id: it.id, key: 'sortie_en_livraison', status: 'Sortie en livraison · Commande annulée', at: null, swapped: { count: 1, at: null, name: 'Nouveau client', phones, amount, tracking, extId: it.extId } }));
      return null;
    },
    meta: async () => null,
    hashPassword: async (s: string) => s,
    publicUrl: 'https://pilotix.example',
  } as unknown as Ctx['server'];
  const admin = await as(EMAILS.admin, server);
  const a = await cancelledAtZr(19);
  const b = await waiting(19, a);
  const other = await waiting(19, a);
  // b: packed already, its own parcel made at ZR (cancelled there first); its number is the one typed in ZR
  await db.query(`UPDATE orders SET phone = '0661000777', phone2 = NULL, follow_status = 'prepared', company_id = $2, tracking = 'OWN-PARCEL-1', ext_id = NULL WHERE id = $1`, [b, zrId]);
  await db.query(`UPDATE orders SET phone = '0661000888', phone2 = NULL WHERE id = $1`, [other]);
  const refs = Object.fromEntries((await db.query('SELECT id, ref, total FROM orders WHERE id = ANY($1)', [[a, b]])).map((x: any) => [Number(x.id), x]));
  phones = ['+213661000777'];
  amount = Math.round(Number(refs[b].total)) + 100;
  const r: any = await call('delivery.syncOne', admin, { orderId: a });
  assert.deepEqual(r.swaps, [`${refs[a].ref} → ${refs[b].ref}`]);
  assert.ok(asked.some(([x, args]) => x === 'cancel' && args.item.tracking === 'OWN-PARCEL-1'), 'b’s own parcel cancelled at ZR first');
  const row = async (id: number) => (await db.query('SELECT follow_status, sub_status, tracking, ext_id FROM orders WHERE id = $1', [id]))[0];
  assert.deepEqual(await row(a), { follow_status: 'cancelled', sub_status: 'annule_swappe', tracking: null, ext_id: null });
  assert.deepEqual(await row(b), { follow_status: 'out_for_delivery', sub_status: 'livraison_swappe', tracking: '19-SWAPPED-ZR', ext_id: `zr-uuid-${a}` });
  assert.equal((await row(other)).follow_status, 'to_prepare', 'another number: never chosen');
  const ev = (await db.query(`SELECT note, data FROM order_events WHERE order_id = $1 AND kind = 'follow_status' ORDER BY id DESC LIMIT 1`, [b]))[0];
  assert.match(ev.note, /fait dans l’espace ZR[^,·]*, vu par Pilotix · nouveau n° 19-SWAPPED-ZR · était En dispatch/);
  assert.match(ev.note, new RegExp(`ZR[^·]* encaissera ${amount} DA, la commande dit ${amount - 100} DA`));
  assert.equal(ev.data.via_api, true);
  assert.equal(ev.data.seen_at_company, true);
  await assert.rejects(call('suivi.unswap', admin, { id: b }), /espace de la société/);
  // nobody waiting at the number typed in ZR: said once on the order, nothing moves
  const a2 = await cancelledAtZr(19);
  phones = ['+213661000999'];
  await call('delivery.syncOne', admin, { orderId: a2 });
  await call('delivery.syncOne', admin, { orderId: a2 });
  assert.equal((await row(a2)).follow_status, 'returning', 'nothing moves: as the team left it');
  const notes = await db.query(`SELECT note FROM order_events WHERE order_id = $1 AND kind = 'note' AND data->>'swap_seen' IS NOT NULL`, [a2]);
  assert.equal(notes.length, 1, 'said once');
  assert.match(notes[0].note, /aucune commande confirmée en attente à ce numéro/);
  // still its own customer with its own number (the parcel Pilotix gave it): nothing happens. (Its own customer with a
  // NEW number is a swap to the same customer, the owner's choice A of 12 Dec 2026: suivi-swap-direct.test.ts.)
  const mine = (await db.query('SELECT phone, tracking FROM orders WHERE id = $1', [a2]))[0];
  phones = [`+213${String(mine.phone).slice(1)}`];
  tracking = String(mine.tracking);
  const again: any = await call('delivery.syncOne', admin, { orderId: a2 });
  assert.deepEqual(again.swaps, []);
});

test('the extension’s bubble on ZR’s « Swaps »: the parcel by its tracking number, the orders that can take it as ZR’s window asks', async () => {
  const admin = await as(EMAILS.admin);
  const a = await cancelledAtZr(19);
  const near = await waiting(19, a);
  const far = await waiting(16, a);
  await db.query(`UPDATE orders SET phone = '0550123456', phone2 = NULL, commune = 'Ain Arnat', address = 'Cité 5 Juillet' WHERE id = $1`, [near]);
  const tracking = String((await db.query('SELECT tracking FROM orders WHERE id = $1', [a]))[0].tracking);
  // typed the way ZR's window shows it, any case
  const card: any = await call('suivi.zrSwapCard', admin, { tracking: ` ${tracking.toLowerCase()} ` });
  assert.deepEqual([card.found, card.allowed, card.parcel.id], [true, true, a]);
  const ids = card.cands.map((x: any) => x.id);
  assert.ok(ids.indexOf(near) >= 0 && ids.indexOf(far) > ids.indexOf(near), 'the Swap window’s own list: the same wilaya first');
  const c = card.cands.find((x: any) => x.id === near);
  const total = Math.round(Number((await db.query('SELECT total FROM orders WHERE id = $1', [near]))[0].total));
  assert.deepEqual(
    { phone: c.phone, phone2: c.phone2, type: c.type, wilaya: c.wilaya, commune: c.commune, zrCommune: c.zrCommune, street: c.street, total: c.total, sameWilaya: c.sameWilaya },
    { phone: '+213550123456', phone2: null, type: 'home', wilaya: 19, commune: 'Ain Arnat', zrCommune: 'Ain Arnat', street: 'Cité 5 Juillet', total, sameWilaya: true },
  );
  // only what ZR's window asks for: no note, no history, nothing else of the customer
  assert.deepEqual(Object.keys(c).sort(), ['commune', 'desk', 'id', 'name', 'packed', 'phone', 'phone2', 'ref', 'sameWilaya', 'street', 'total', 'type', 'wilaya', 'wilayaName', 'zrCommune']);
  // not one of this shop's parcels
  assert.deepEqual(await call('suivi.zrSwapCard', admin, { tracking: '99-NOPE000000-ZR' }), { found: false });
  // ZR does not let it swap now (as Pilotix last read it): said with ZR's words, and the bubble reads it again first
  await db.query(`UPDATE orders SET ext_status = 'Sortie en livraison' WHERE id = $1`, [a]);
  const no: any = await call('suivi.zrSwapCard', admin, { tracking });
  assert.deepEqual([no.found, no.allowed, no.readAgain, no.cands], [true, false, true, undefined]);
  assert.match(no.why, /Sortie en livraison/);
  // a suivi agent: only the parcels given to him (his Suivi, like his Swap list)
  const nadia = await as(EMAILS.suivi);
  const b = await cancelledAtZr(19);
  const tb = String((await db.query('SELECT tracking FROM orders WHERE id = $1', [b]))[0].tracking);
  await db.query('UPDATE orders SET follow_agent_id = NULL WHERE id = $1', [b]);
  assert.equal(((await call('suivi.zrSwapCard', nadia, { tracking: tb })) as any).found, false);
  await db.query('UPDATE orders SET follow_agent_id = $2 WHERE id = $1', [b, Number(nadia.session.profile.id)]);
  assert.equal(((await call('suivi.zrSwapCard', nadia, { tracking: tb })) as any).found, true);
  // nobody else: a marketer never reads it
  await assert.rejects(call('suivi.zrSwapCard', await as(EMAILS.marketer), { tracking: tb }));
});
