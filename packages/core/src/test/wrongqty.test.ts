// « Mauvaise quantité » (the owner, 30 Nov 2026: « mark if something was sent with a wrong quantity: we minus the qty
// and the price so we do not mismatch the calculation in Pilotix »): the new price goes to ZR; the fault names the Dépôt
// (written while the order still says what was sent); the depot is asked to recount the product (« it goes to errors
// and asks to recalculate the qty »); when ZR accepts, the order's pieces and price change together, the discount is
// kept, and only the pieces delivered count as upsell (his choice for the pay).
import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { call, Ctx, Db } from '../index';
import { EMAILS, setup } from './harness';

let db: Db;
let as: (email: string, server?: Ctx['server']) => Promise<Ctx>;

before(async () => {
  ({ db, as } = await setup(300));
});

const used = new Set<number>();
/** A ZR parcel on the road (an alert), one line of 2 pieces at 2 350 DA, delivery 350, discount 200, from a known depot. */
async function twoPieces(opts: { origQty?: number } = {}) {
  const zr = Number((await db.query(`SELECT id FROM delivery_companies WHERE kind = 'zr' ORDER BY id LIMIT 1`))[0].id);
  const wh = Number((await db.query(`SELECT id FROM warehouses ORDER BY id LIMIT 1`))[0].id);
  const r = (
    await db.query(
      `SELECT o.id FROM orders o WHERE o.shipped_at IS NOT NULL AND NOT o.is_exchange AND NOT (o.id = ANY($1))
         AND (SELECT count(*) FROM order_items i JOIN products p ON p.id = i.product_id WHERE i.order_id = o.id AND i.variant_id IS NOT NULL AND NOT p.is_service) >= 1
       ORDER BY o.id DESC LIMIT 1`,
      [[...used]],
    )
  )[0];
  const id = Number(r.id);
  used.add(id);
  const keep = (await db.query(`SELECT i.id FROM order_items i JOIN products p ON p.id = i.product_id WHERE i.order_id = $1 AND i.variant_id IS NOT NULL AND NOT p.is_service ORDER BY i.id LIMIT 1`, [id]))[0];
  await db.query(`DELETE FROM order_items WHERE order_id = $1 AND id <> $2`, [id, keep.id]);
  await db.query(`UPDATE order_items SET qty = 2, unit_price = 2350, is_upsell = false WHERE id = $1`, [keep.id]);
  const item = (await db.query(`SELECT id, product_id, variant_id FROM order_items WHERE id = $1`, [keep.id]))[0];
  // what the customer first ordered: 2 pieces, or fewer when the agent sold him more (an upsell)
  const orig = JSON.stringify([{ productId: Number(item.product_id), variantId: Number(item.variant_id), qty: opts.origQty ?? 2, unitPrice: 2350 }]);
  await db.query(
    `UPDATE orders SET company_id = $2, follow_status = 'alert', tracking = $3, ext_id = $4, warehouse_id = $5, subtotal = 4700, delivery_fee = 350, discount = 200,
       promo_discount = 0, total = 4850, orig_items = $6::jsonb, orig_discount = 200, has_upsell = $7, upsell_value = $8 WHERE id = $1`,
    [id, zr, `16-WQ${id}-ZR`, `zr-wq-${id}`, wh, orig, (opts.origQty ?? 2) < 2, (opts.origQty ?? 2) < 2 ? 2350 : 0],
  );
  // the suivi agent's own parcel (a store agent works only on his own: agencyscope.ts › OWN_AGENT_GATES)
  await db.query(`UPDATE orders SET follow_agent_id = (SELECT id FROM profiles WHERE email = $2) WHERE id = $1`, [id, EMAILS.suivi]);
  await db.query(`DELETE FROM parcel_changes WHERE order_id = $1`, [id]);
  await db.query(`DELETE FROM order_faults WHERE order_id = $1`, [id]);
  return { id, itemId: Number(keep.id), variantId: Number(item.variant_id), wh };
}
const orderOf = async (id: number) => (await db.query(`SELECT subtotal, delivery_fee, discount, total, has_upsell, upsell_value FROM orders WHERE id = $1`, [id]))[0];
const linesOf = async (id: number) => (await db.query(`SELECT id, qty FROM order_items WHERE order_id = $1 ORDER BY id`, [id])).map((r: any) => ({ id: Number(r.id), qty: Number(r.qty) }));
const stockOf = async (variantId: number, wh: number) => Number((await db.query(`SELECT qty FROM stock WHERE variant_id = $1 AND warehouse_id = $2`, [variantId, wh]))[0]?.qty ?? 0);

test('what the agent sends is checked: never more than ordered, something must be missing, a piece must stay, the price never goes up', async () => {
  const p = await twoPieces();
  const suivi = await as(EMAILS.suivi);
  const send = (items: { id: number; qty: number }[], amount: number) => call('parcel.wrongQty', suivi, { orderId: p.id, items, amount });
  await assert.rejects(send([{ id: p.itemId, qty: 3 }], 4850), /plus que la commande/);
  await assert.rejects(send([{ id: p.itemId, qty: 2 }], 4850), /Rien ne manque/);
  await assert.rejects(send([{ id: p.itemId, qty: 0 }], 4850), /au moins une pièce/);
  await assert.rejects(send([{ id: p.itemId, qty: 1 }], 5000), /ne peut pas monter/);
  await assert.rejects(send([{ id: 999_999_999, qty: 1 }], 2500), /pas dans la commande/);
  // nothing was written
  assert.equal((await db.query(`SELECT count(*)::int n FROM parcel_changes WHERE order_id = $1`, [p.id]))[0].n, 0);
  assert.equal((await db.query(`SELECT count(*)::int n FROM stock_recounts WHERE order_id = $1`, [p.id]))[0].n, 0);
});

test('fewer pieces: the price goes to ZR, the fault names the Dépôt, the depot recounts; when ZR accepts, pieces and price change together', async () => {
  const p = await twoPieces();
  const suivi = await as(EMAILS.suivi);
  const stock0 = await stockOf(p.variantId, p.wh);
  // Pilotix proposes the total less the missing piece: 4 850 − 2 350
  const ch: any = await call('parcel.wrongQty', suivi, { orderId: p.id, items: [{ id: p.itemId, qty: 1 }], amount: 2500, note: 'le client a reçu une seule pièce' });
  assert.equal(ch.status, 'pending', 'ZR answers later');
  assert.deepEqual(ch.new.items, [{ id: p.itemId, name: ch.new.items[0].name, qty: 1 }]);
  assert.equal(ch.old.items[0].qty, 2);
  // nothing changes on the order before ZR accepts
  assert.deepEqual(await linesOf(p.id), [{ id: p.itemId, qty: 2 }]);
  assert.equal(Number((await orderOf(p.id)).total), 4850);
  // the fault: « Mauvaise quantité », the Dépôt's (2 sent on the order, 1 received), from the Suivi
  const f = (await db.query(`SELECT reason, team, moment, answers FROM order_faults WHERE order_id = $1`, [p.id]))[0];
  assert.deepEqual({ reason: f.reason, team: f.team, moment: f.moment }, { reason: 'wrong_qty', team: 'depot', moment: 'sav' });
  const answers = typeof f.answers === 'string' ? JSON.parse(f.answers) : f.answers;
  assert.deepEqual(answers, { qty: 1, via: 'suivi' });
  // the depot is asked to count that product again
  const rc = (await db.query(`SELECT id, variant_id, warehouse_id, missing, counted_at FROM stock_recounts WHERE order_id = $1`, [p.id]))[0];
  assert.deepEqual({ v: Number(rc.variant_id), w: Number(rc.warehouse_id), missing: Number(rc.missing), done: rc.counted_at }, { v: p.variantId, w: p.wh, missing: 1, done: null });
  // the history says it
  assert.ok((await db.query(`SELECT 1 FROM order_events WHERE order_id = $1 AND note LIKE 'Mauvaise quantité :%'`, [p.id])).length);
  // one request at a time
  await assert.rejects(call('parcel.wrongQty', suivi, { orderId: p.id, items: [{ id: p.itemId, qty: 1 }], amount: 2500 }), /attend déjà/);

  // ZR accepts (the preview accepts after half a minute)
  await db.query(`UPDATE parcel_changes SET created_at = now() - interval '1 minute' WHERE id = $1`, [ch.id]);
  await call('parcel.changeSync', suivi, { orderId: p.id });
  assert.deepEqual(await linesOf(p.id), [{ id: p.itemId, qty: 1 }], 'one piece');
  const o = await orderOf(p.id);
  assert.deepEqual({ sub: Number(o.subtotal), fee: Number(o.delivery_fee), disc: Number(o.discount), total: Number(o.total) }, { sub: 2350, fee: 350, disc: 200, total: 2500 }, 'the discount is kept');
  assert.ok((await db.query(`SELECT 1 FROM order_events WHERE order_id = $1 AND note LIKE 'Modification acceptée par % : mauvaise quantité :%'`, [p.id])).length);
  // the stock does not move when ZR accepts: the depot's count sets it
  assert.equal(await stockOf(p.variantId, p.wh), stock0);

  // the depot counts the product on its shelf: one more than Pilotix showed (the piece that never left)
  const depot = await as(EMAILS.depot);
  // the last 7 days, not « today »: an error written at 23:59 is still listed when the next line runs at 00:00 (P3-02)
  const list: any = await call('faults.depot', await as(EMAILS.admin), { per: '7' });
  const card = list.list.find((x: any) => x.orderId === p.id);
  assert.ok(card, 'the error is in Dépôt › Erreurs de livraison');
  assert.equal(card.viaSuivi, true);
  assert.deepEqual(card.recounts.map((r: any) => ({ missing: r.missing, counted: r.counted })), [{ missing: 1, counted: null }]);
  assert.ok(list.toCount >= 1);
  const r: any = await call('depot.recount', depot, { id: Number(rc.id), counted: stock0 + 1 });
  assert.deepEqual(r, { before: stock0, counted: stock0 + 1, delta: 1 });
  assert.equal(await stockOf(p.variantId, p.wh), stock0 + 1);
  const mv = (await db.query(`SELECT delta, reason, order_id FROM stock_movements WHERE variant_id = $1 AND warehouse_id = $2 ORDER BY id DESC LIMIT 1`, [p.variantId, p.wh]))[0];
  assert.deepEqual({ d: Number(mv.delta), why: mv.reason, o: Number(mv.order_id) }, { d: 1, why: 'count', o: p.id });
  await assert.rejects(call('depot.recount', depot, { id: Number(rc.id), counted: 99 }), /Déjà recompté/);
  assert.equal(await stockOf(p.variantId, p.wh), stock0 + 1, 'counted once');
});

test('an upsell piece not delivered is not paid: the order’s upsell follows the pieces delivered', async () => {
  // the customer first ordered 1, the agent sold him 2; the depot sent 1
  const p = await twoPieces({ origQty: 1 });
  const suivi = await as(EMAILS.suivi);
  const ch: any = await call('parcel.wrongQty', suivi, { orderId: p.id, items: [{ id: p.itemId, qty: 1 }], amount: 2500 });
  await db.query(`UPDATE parcel_changes SET created_at = now() - interval '1 minute' WHERE id = $1`, [ch.id]);
  await call('parcel.changeSync', suivi, { orderId: p.id });
  const o = await orderOf(p.id);
  assert.equal(o.has_upsell, false);
  assert.equal(Number(o.upsell_value), 0);
});

test('a suivi agent sends it only on his own parcels', async () => {
  const p = await twoPieces();
  await db.query(`UPDATE orders SET follow_agent_id = (SELECT id FROM profiles WHERE email = $2) WHERE id = $1`, [p.id, 'meriem@demo.pilotix.dz']);
  await assert.rejects(call('parcel.wrongQty', await as(EMAILS.suivi), { orderId: p.id, items: [{ id: p.itemId, qty: 1 }], amount: 2500 }), /autre agent/);
});

test('pieces that cost something are missing: the price must go down', async () => {
  const p = await twoPieces();
  const suivi = await as(EMAILS.suivi);
  await assert.rejects(call('parcel.wrongQty', suivi, { orderId: p.id, items: [{ id: p.itemId, qty: 1 }], amount: 4850 }), /doit baisser/);
  assert.deepEqual(await linesOf(p.id), [{ id: p.itemId, qty: 2 }]);
});

// ---------------------------------------------------------------- the review's cases (30 Nov 2026)
/** A parcel that never came back before: the return puts its pieces back in the depot. */
const notBack = (id: number) => db.query(`UPDATE orders SET returned_at = NULL, delivered_at = NULL, returning_at = NULL WHERE id = $1`, [id]);
const returnedDelta = async (id: number) => Number((await db.query(`SELECT COALESCE(sum(delta), 0)::int AS d FROM stock_movements WHERE order_id = $1 AND reason = 'returned'`, [id]))[0].d);
const accept = async (chId: number, orderId: number) => {
  await db.query(`UPDATE parcel_changes SET created_at = now() - interval '1 minute' WHERE id = $1`, [chId]);
  await call('parcel.changeSync', await as(EMAILS.suivi), { orderId });
};

test('the parcel comes back before ZR answers: only the piece that left comes back, then the depot counts again', async () => {
  const p = await twoPieces();
  await notBack(p.id);
  const suivi = await as(EMAILS.suivi);
  const shown = await stockOf(p.variantId, p.wh); // Pilotix: both pieces left
  await call('parcel.wrongQty', suivi, { orderId: p.id, items: [{ id: p.itemId, qty: 1 }], amount: 2500 });
  // the depot counts first: the piece that never left is on the shelf
  const rc = (await db.query(`SELECT id FROM stock_recounts WHERE order_id = $1`, [p.id]))[0];
  await call('depot.recount', await as(EMAILS.depot), { id: Number(rc.id), counted: shown + 1 });
  // the customer refuses: the parcel comes back with its one piece, ZR never answered
  await call('orders.setFollow', await as(EMAILS.admin), { ids: [p.id], status: 'returned', reason: 'test' });
  assert.equal(await returnedDelta(p.id), 1, 'one piece came back, not the 2 the order still says');
  assert.equal(await stockOf(p.variantId, p.wh), shown + 2, 'the shelf: the piece that never left + the one back');
  // the depot is asked to count that product again (the shelf decides)
  const again = (await db.query(`SELECT why, counted_at FROM stock_recounts WHERE id = $1`, [rc.id]))[0];
  assert.deepEqual({ why: again.why, done: again.counted_at }, { why: 'returned', done: null });
});

test('ZR accepted, then the parcel comes back: the order’s one piece comes back', async () => {
  const p = await twoPieces();
  await notBack(p.id);
  const ch: any = await call('parcel.wrongQty', await as(EMAILS.suivi), { orderId: p.id, items: [{ id: p.itemId, qty: 1 }], amount: 2500 });
  await accept(Number(ch.id), p.id);
  assert.deepEqual(await linesOf(p.id), [{ id: p.itemId, qty: 1 }]);
  await call('orders.setFollow', await as(EMAILS.admin), { ids: [p.id], status: 'returned', reason: 'test' });
  assert.equal(await returnedDelta(p.id), 1);
  assert.equal((await db.query(`SELECT why FROM stock_recounts WHERE order_id = $1`, [p.id]))[0].why, 'wrong_qty', 'nothing more to count');
});

test('the price stays between the delivery and the pieces received + the delivery (the delivery fee never moves)', async () => {
  const p = await twoPieces(); // 2 × 2 350, delivery 350, discount 200: 4 850
  const suivi = await as(EMAILS.suivi);
  const send = (amount: number) => call('parcel.wrongQty', suivi, { orderId: p.id, items: [{ id: p.itemId, qty: 1 }], amount });
  await assert.rejects(send(4849), /pièces reçues \+ la livraison/);
  await assert.rejects(send(2701), /pièces reçues \+ la livraison/);
  await assert.rejects(send(0), /plus bas que la livraison/);
  await assert.rejects(send(349), /plus bas que la livraison/);
  assert.equal((await db.query(`SELECT count(*)::int n FROM parcel_changes WHERE order_id = $1`, [p.id]))[0].n, 0);
  // 2 700: no discount left, the delivery as it was
  const ch: any = await send(2700);
  await accept(Number(ch.id), p.id);
  const o = await orderOf(p.id);
  assert.deepEqual({ sub: Number(o.subtotal), fee: Number(o.delivery_fee), disc: Number(o.discount), total: Number(o.total) }, { sub: 2350, fee: 350, disc: 0, total: 2700 });
});

test('withdrawn and sent again: the report stays, still one line to count', async () => {
  const p = await twoPieces();
  const suivi = await as(EMAILS.suivi);
  const ch: any = await call('parcel.wrongQty', suivi, { orderId: p.id, items: [{ id: p.itemId, qty: 1 }], amount: 2500 });
  await call('parcel.changeCancel', suivi, { id: Number(ch.id) });
  // the piece still never left: the Dépôt's fault and its count stay
  assert.equal((await db.query(`SELECT reason FROM order_faults WHERE order_id = $1`, [p.id]))[0]?.reason, 'wrong_qty');
  await call('parcel.wrongQty', suivi, { orderId: p.id, items: [{ id: p.itemId, qty: 1 }], amount: 2400 });
  const rows = await db.query(`SELECT missing, ordered FROM stock_recounts WHERE order_id = $1`, [p.id]);
  assert.deepEqual(rows.map((r: any) => ({ missing: Number(r.missing), ordered: Number(r.ordered) })), [{ missing: 1, ordered: 2 }]);
});

test('one count of a product closes every line still open for it in that depot', async () => {
  const a = await twoPieces();
  const b = await twoPieces();
  // the same product in both parcels
  await db.query(`UPDATE order_items SET variant_id = $2, product_id = (SELECT product_id FROM order_items WHERE id = $3) WHERE id = $1`, [b.itemId, a.variantId, a.itemId]);
  const suivi = await as(EMAILS.suivi);
  await call('parcel.wrongQty', suivi, { orderId: a.id, items: [{ id: a.itemId, qty: 1 }], amount: 2500 });
  await call('parcel.wrongQty', suivi, { orderId: b.id, items: [{ id: b.itemId, qty: 1 }], amount: 2500 });
  const ra = Number((await db.query(`SELECT id FROM stock_recounts WHERE order_id = $1`, [a.id]))[0].id);
  const rb = Number((await db.query(`SELECT id FROM stock_recounts WHERE order_id = $1`, [b.id]))[0].id);
  const shown = await stockOf(a.variantId, a.wh);
  const depot = await as(EMAILS.depot);
  await call('depot.recount', depot, { id: ra, counted: shown + 2 });
  assert.equal(await stockOf(a.variantId, a.wh), shown + 2);
  assert.ok((await db.query(`SELECT counted_at FROM stock_recounts WHERE id = $1`, [rb]))[0].counted_at, 'the other parcel’s line is counted too');
  await assert.rejects(call('depot.recount', depot, { id: rb, counted: shown + 5 }), /Déjà recompté/);
  assert.equal(await stockOf(a.variantId, a.wh), shown + 2, 'counted once');
});

test('an order that already asked less than its delivery can still go lower', async () => {
  const p = await twoPieces();
  // 2 × 2 350, delivery 600, discount 4 800: 500 to collect
  await db.query(`UPDATE orders SET delivery_fee = 600, discount = 4800, total = 500 WHERE id = $1`, [p.id]);
  const suivi = await as(EMAILS.suivi);
  await assert.rejects(call('parcel.wrongQty', suivi, { orderId: p.id, items: [{ id: p.itemId, qty: 1 }], amount: 500 }), /doit baisser/);
  const ch: any = await call('parcel.wrongQty', suivi, { orderId: p.id, items: [{ id: p.itemId, qty: 1 }], amount: 250 });
  assert.equal(ch.status, 'pending');
});
