// The Pilotix mark on each line of ZR's own « Swaps » list (the owner, 2 Dec 2026: « add in line swappable or not »;
// design 2 « Signé Pilotix », the logos in one straight line): every line says what the bubble says for its parcel —
// swappable or not, why (the bubble's sentence, and a few words for the line), how many orders wait for exactly its
// products (Suivi › Swap's own number) — for many lines at once, only the person's own parcels, only for those who swap.
import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { call, Ctx, Db } from '../index';
import { ZR_ROWS_FAN } from '../modules/fanout';
import { EMAILS, setup } from './harness';

let db: Db;
let as: (email: string, server?: Ctx['server']) => Promise<Ctx>;
let suivi: Ctx;
const used = new Set<number>();

before(async () => {
  ({ db, as } = await setup(500));
  suivi = await as(EMAILS.suivi);
});

const companyOf = async (kind: string) => Number((await db.query('SELECT id FROM delivery_companies WHERE kind = $1 ORDER BY id LIMIT 1', [kind]))[0].id);
const trackingOf = async (id: number) => String((await db.query('SELECT tracking FROM orders WHERE id = $1', [id]))[0].tracking);

/** A parcel on the road that became an alert 4 hours ago, ZR saying `status`, followed by the suivi agent. */
async function alertAt(status: string): Promise<number> {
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
    [id, await companyOf('zr'), status, `zr-uuid-${id}`, `16-ROW${id}-ZR`, suivi.session.profile.id],
  );
  await db.query(`DELETE FROM order_events WHERE order_id = $1 AND (kind IN ('call', 'suivi_motif') OR (kind = 'follow_status' AND to_value = 'alert'))`, [id]);
  await db.query(`INSERT INTO order_events (order_id, user_id, kind, from_value, to_value, note, at) VALUES ($1, NULL, 'follow_status', 'out_for_delivery', 'alert', $2, now() - interval '4 hours')`, [id, `ZR : ${status}`]);
  return id;
}
/** A confirmed order waiting at the depot asking exactly for `from`'s products, at home, in `wilaya` (default: `from`'s). */
async function waitingLike(from: number, wilaya?: number): Promise<number> {
  const r = (await db.query(`SELECT id FROM orders WHERE conf_status = 'confirmed' AND NOT is_exchange AND NOT (id = ANY($1)) ORDER BY id DESC LIMIT 1`, [[...used]]))[0];
  const to = Number(r.id);
  used.add(to);
  const w = wilaya ?? (await db.query('SELECT wilaya_id FROM orders WHERE id = $1', [from]))[0].wilaya_id;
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
/** a call of the suivi agent, no answer, `hoursAgo` */
const callAgo = (id: number, hoursAgo: number) =>
  db.query(`INSERT INTO order_events (order_id, user_id, kind, from_value, to_value, note, at) VALUES ($1, $2, 'call', NULL, 'no_answer', 'Pas de réponse', now() - make_interval(hours => $3))`, [id, suivi.session.profile.id, hoursAgo]);
/** `to` got the parcel of `from` (a swap made at ZR, a day ago) */
const swappedFrom = (to: number, from: number) =>
  db.query(`INSERT INTO order_events (order_id, user_id, kind, from_value, to_value, note, data, at) VALUES ($1, NULL, 'follow_status', 'to_prepare', 'out_for_delivery', 'Swap', jsonb_build_object('swap_from', $2::bigint), now() - interval '1 day')`, [to, from]);
/** the customer cancels on the phone: a call saved (the phone button), then « Annuler » — the alert closed by the team,
 *  the only way to a swap with ZR's « Commande annulée » (the owner, 3 Dec 2026) */
const customerCancels = async (id: number) => {
  await call('orders.logCall', suivi, { id });
  await call('suivi.act', suivi, { id, action: 'cancel', by: 'client' });
};
const rows = async (trackings: string[], who: Ctx = suivi) => ((await call('suivi.zrSwapRows', who, { trackings })) as any).rows as any[];
const card = async (id: number, who: Ctx = suivi) => (await call('suivi.zrSwapCard', who, { tracking: await trackingOf(id) })) as any;

test('each line says what the bubble says: swappable with the orders waiting, or why not (its sentence and a few words)', async () => {
  const a = await alertAt('Sortie en livraison · Commande annulée');
  await waitingLike(a);
  await customerCancels(a);
  const b = await alertAt('Sortie en livraison · Ne répond pas 3');
  await callAgo(b, 2);
  const c = await alertAt('Sortie en livraison · Commande annulée');
  await db.query(`UPDATE orders SET follow_status = 'out_for_delivery', sub_status = 'alert_traitee' WHERE id = $1`, [c]);
  // the ZR status Pilotix holds does not let it — maybe only not read yet
  const d = await alertAt('Sortie en livraison');
  const [ta, tb, tc, td] = await Promise.all([a, b, c, d].map(trackingOf));
  // as ZR's lines show them (any case, spaces), a line twice, and words that are no tracking number
  const r = await rows([` ${ta.toLowerCase()} `, tb, tc, td, '99-NOPE000000-ZR', 'pas un numéro', ta]);
  assert.equal(r.length, 5, 'each tracking number once; the rest left out');
  const by = new Map(r.map((x) => [x.t, x]));

  const ra = by.get(ta);
  assert.deepEqual([ra.found, ra.id, ra.allowed, ra.why, ra.short, ra.readAgain, ra.sameWilayaOnly], [true, a, true, null, null, false, false]);
  assert.ok(ra.waiting >= 1, 'the order waiting for exactly its products is counted');
  assert.equal((await card(a)).allowed, true, 'the bubble says the same');

  const rb = by.get(tb);
  assert.deepEqual([rb.allowed, rb.short, rb.waiting], [false, '1/3 appels', null]);
  assert.equal(rb.why, (await card(b)).why, 'the bubble’s own sentence');

  const rc = by.get(tc);
  assert.deepEqual([rc.allowed, rc.short], [false, 'Relivré']);
  assert.equal(rc.why, (await card(c)).why);
  assert.match(rc.why, /Relivré par l’équipe/);

  const rd = by.get(td);
  assert.deepEqual([rd.allowed, rd.readAgain, rd.short], [false, true, 'ZR : Sortie en livraison'], 'the extension reads it again at ZR, then asks once more');
  assert.equal((await card(d)).readAgain, true, 'as the bubble does');

  assert.deepEqual(by.get('99-NOPE000000-ZR'), { t: '99-NOPE000000-ZR', found: false });
});

test('the team’s 3 calls made: swappable; a parcel swapped twice: « 2/2 swaps »; « Modifier »: « Modifié »', async () => {
  const a = await alertAt('Sortie en livraison · Ne répond pas 3');
  for (const h of [3, 2]) await callAgo(a, h);
  // the 3rd « Pas de réponse » closes the alert by itself
  await call('suivi.callResult', suivi, { id: a, result: 'no_answer' });
  const [ra] = await rows([await trackingOf(a)]);
  assert.equal(ra.allowed, true, 'all the calls made');
  // ZR: 2 swaps at most
  const x = await alertAt('Sortie en livraison · Commande annulée');
  const y = await alertAt('Sortie en livraison · Commande annulée');
  const z = await alertAt('Sortie en livraison · Commande annulée');
  await customerCancels(y);
  await customerCancels(z);
  await swappedFrom(y, x);
  await swappedFrom(z, y);
  const [ry, rz] = await rows([await trackingOf(y), await trackingOf(z)]);
  assert.equal(ry.allowed, true, 'swapped once: still');
  assert.deepEqual([rz.allowed, rz.short], [false, '2/2 swaps']);
  assert.match(rz.why, /Déjà swappé 2 fois : ZR n’en permet que 2/);
  // « Modifier »: back on the road
  const m = await alertAt('Sortie en livraison · Commande annulée');
  await db.query(`UPDATE orders SET follow_status = 'out_for_delivery', sub_status = 'alert_modifiee' WHERE id = $1`, [m]);
  const [rm] = await rows([await trackingOf(m)]);
  assert.deepEqual([rm.allowed, rm.short], [false, 'Modifié']);
});

test('ZR’s southern wilayas: « même wilaya » only, and only the orders of its own wilaya are counted', async () => {
  const a = await alertAt('Sortie en livraison · Commande annulée');
  await db.query('UPDATE orders SET wilaya_id = 11 WHERE id = $1', [a]);
  await customerCancels(a);
  const t = await trackingOf(a);
  const before = (await rows([t]))[0];
  assert.deepEqual([before.allowed, before.sameWilayaOnly], [true, true]);
  await waitingLike(a, 16);
  assert.equal((await rows([t]))[0].waiting, before.waiting, 'an order in Alger does not count for Tamanrasset');
  await waitingLike(a, 11);
  assert.equal((await rows([t]))[0].waiting, before.waiting + 1, 'one in Tamanrasset does');
});

test('only the person’s own parcels, only the people who swap, at most 100 lines at once', async () => {
  const b = await alertAt('Sortie en livraison · Commande annulée');
  const t = await trackingOf(b);
  await db.query('UPDATE orders SET follow_agent_id = NULL WHERE id = $1', [b]);
  assert.equal((await rows([t]))[0].found, false, 'a suivi agent: only the parcels given to him (his Suivi, as the bubble)');
  await db.query('UPDATE orders SET follow_agent_id = $2 WHERE id = $1', [b, Number(suivi.session.profile.id)]);
  assert.equal((await rows([t]))[0].found, true);
  assert.equal((await rows([t], await as(EMAILS.admin)))[0].found, true, 'the admin: every parcel');
  await assert.rejects(call('suivi.zrSwapRows', await as(EMAILS.marketer), { trackings: [t] }), 'a marketer never reads it');
  await assert.rejects(call('suivi.zrSwapRows', suivi, { trackings: Array.from({ length: 101 }, (_, i) => `16-X${i}0000-ZR`) }), 'more than one ZR page');
  assert.deepEqual(await call('suivi.zrSwapRows', suivi, { trackings: ['??'] }), { rows: [] });
});

test('« Tous les vendeurs » / « Toutes les boutiques »: each line where its parcel is, swappable there first, with its seller', () => {
  const s1 = { id: 1, name: 'Boutique 1' };
  const s2 = { id: 2, name: 'Boutique 2' };
  const out = ZR_ROWS_FAN.merge(
    [
      { seller: s1 as any, out: { rows: [{ t: 'A', found: false }, { t: 'B', found: true, id: 7, allowed: false }, { t: 'C', found: false }] } },
      { seller: s2 as any, out: { rows: [{ t: 'A', found: true, id: 3, allowed: true }, { t: 'B', found: true, id: 9, allowed: true }, { t: 'C', found: false }] } },
    ],
    {},
  );
  const by = new Map((out.rows as any[]).map((r) => [r.t, r]));
  assert.deepEqual([by.get('A').id, by.get('A').seller], [3, s2]);
  assert.deepEqual([by.get('B').id, by.get('B').seller], [9, s2], 'where Pilotix lets it swap first');
  assert.deepEqual(by.get('C'), { t: 'C', found: false });
});
