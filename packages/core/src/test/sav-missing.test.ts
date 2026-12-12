// « Pièce ou article manquant » (the owner, 12 Dec 2026). SAV-0001 (PX2416, 2 × velo standard 16P / Gris): the client
// was missing a handlebar, a brake and a mirror. Three things went wrong, each pinned here:
//  - the ticket was « Réglé au téléphone » the minute it was made: reopening it by hand must start it again (no old
//    ending, no satisfaction nobody asked for);
//  - « we never guess so the one who entered the ticket should enter the qty and choose the original variant product for
//    that part »: the ticket names the order's article (its variant) and every quantity, typed by its maker;
//  - a parts parcel went to ZR as an exchange of the original parcel, so ZR would have taken the 2 bikes back: the parts
//    or a missing article are an ordinary parcel for every delivery company, with no return label.
import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { call, Ctx, Db } from '../index';
import { loadParcels } from '../couriers/load';
import { EMAILS, setup } from './harness';

let db: Db;
let as: (email: string, server?: Ctx['server']) => Promise<Ctx>;

before(async () => {
  ({ db, as } = await setup(300));
});

const used = new Set<number>();
/** a delivered order (not a ticket parcel) whose first line has a named variant (« 16P / Gris »), not used by another test here */
async function deliveredOrder(minQty = 1) {
  const r = (
    await db.query(
      `SELECT o.id FROM orders o
         JOIN LATERAL (SELECT i.variant_id, i.variant_title, i.qty FROM order_items i WHERE i.order_id = o.id ORDER BY i.id LIMIT 1) f ON true
        WHERE NOT o.is_exchange AND o.follow_status = 'delivered' AND f.variant_id IS NOT NULL AND f.variant_title <> '' AND f.qty >= $2 AND NOT (o.id = ANY($1))
          AND NOT EXISTS (SELECT 1 FROM complaints k WHERE k.order_id = o.id)
        ORDER BY o.id LIMIT 1`,
      [[...used], minQty],
    )
  )[0];
  assert.ok(r, 'the demo has a delivered order with a variant');
  used.add(Number(r.id));
  return Number(r.id);
}
const firstItem = async (admin: Ctx, orderId: number) => ((await call('orders.get', admin, { id: orderId })) as any).items[0];

test('a « Pièce ou article manquant » ticket names the article and every quantity, typed by the person who makes it', async () => {
  const admin = await as(EMAILS.admin);
  const orderId = await deliveredOrder();
  const it = await firstItem(admin, orderId);
  const base = { orderId, type: 'missing', details: 'guidon + frein + miroir' };
  await assert.rejects(call('sav.create', admin, base), /Ce qui manque/, 'nothing named: refused');
  // a quantity is never filled in for the person
  await assert.rejects(call('sav.create', admin, { ...base, missing: [{ itemId: it.id, parts: [{ name: 'Guidon' }] }] }));
  await assert.rejects(call('sav.create', admin, { ...base, missing: [{ itemId: it.id, parts: [{ name: 'Guidon', qty: 0 }] }] }));
  await assert.rejects(call('sav.create', admin, { ...base, missing: [{ itemId: it.id }] }), /Article entier/);
  await assert.rejects(call('sav.create', admin, { ...base, missing: [{ itemId: it.id, whole: 1, parts: [{ name: 'Guidon', qty: 1 }] }] }), /pas les deux/);
  await assert.rejects(call('sav.create', admin, { ...base, missing: [{ itemId: it.id, whole: it.qty + 1 }] }), /commandé/);
  await assert.rejects(call('sav.create', admin, { ...base, missing: [{ itemId: it.id, parts: [{ name: 'Guidon', qty: 1 }, { name: 'guidon', qty: 1 }] }] }), /deux fois/);
  const other = await firstItem(admin, await deliveredOrder());
  await assert.rejects(call('sav.create', admin, { ...base, missing: [{ itemId: other.id, parts: [{ name: 'Guidon', qty: 1 }] }] }), /cette commande/);

  const t: any = await call('sav.create', admin, { ...base, missing: [{ itemId: it.id, parts: [{ name: 'Guidon', qty: 1 }, { name: 'Frein', qty: 2 }] }] });
  assert.equal(t.status, 'open');
  assert.deepEqual(t.missing, [{ itemId: it.id, productId: it.productId, variantId: it.variantId, name: it.name, variantTitle: it.variantTitle, whole: null, parts: [{ name: 'Guidon', qty: 1 }, { name: 'Frein', qty: 2 }] }]);
  assert.ok(t.notes.some((n: any) => n.text === `Ce qui manque : ${it.name} ${it.variantTitle} : 1 × Guidon, 2 × Frein`));
  // another kind of ticket does not need it
  const d: any = await call('sav.create', admin, { orderId, type: 'defect', details: 'Roue voilée' });
  assert.equal(d.missing, null);
});

test('the parts leave with the name of their article’s variant, and nothing comes back', async () => {
  const admin = await as(EMAILS.admin);
  const orderId = await deliveredOrder();
  const it = await firstItem(admin, orderId);
  const t: any = await call('sav.create', admin, { orderId, type: 'missing', details: 'pièces', missing: [{ itemId: it.id, parts: [{ name: 'Guidon', qty: 1 }] }] });
  // made from the ticket's list, maybe changed on the exchange: what leaves is what the exchange says
  const ex: any = await call('sav.exchange', admin, { id: t.id, kind: 'parts', lines: [{ itemId: it.id, qty: 1, parts: [{ name: 'Guidon', qty: 1 }, { name: 'Miroir', qty: 2 }] }], deliveryFee: 450 });
  const rows = await db.query('SELECT product_id, variant_id, variant_title, qty, unit_price FROM order_items WHERE order_id = $1 ORDER BY id', [ex.order.id]);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].variant_id, null, 'no piece of the article leaves: its stock does not move');
  assert.equal(Number(rows[0].product_id), it.productId);
  assert.equal(rows[0].variant_title, `${it.variantTitle} — Pièces : 1 × Guidon, 2 × Miroir`);
  assert.equal(Number(rows[0].unit_price), 0);
  assert.equal(ex.order.total, 450, 'the customer pays the delivery only');
  assert.equal(ex.order.savBack, false, 'no return label at the depot');
  assert.match(ex.order.deliveryNote, /rien à reprendre/);
  assert.equal(ex.order.followStatus, 'to_prepare');
  assert.equal(ex.ticket.status, 'progress');
  assert.deepEqual(ex.ticket.missing[0].parts, [{ name: 'Guidon', qty: 1 }, { name: 'Miroir', qty: 2 }]);
  const [p] = await loadParcels(db, [ex.order.id]);
  assert.equal(p.is_exchange, false, 'every delivery company gets an ordinary parcel');
  assert.match(p.products, new RegExp(`Pièces : 1 × Guidon, 2 × Miroir`));
  // the depot's « À préparer »: the line says the variant and its parts, and never « à acheter » (not from the stock)
  const picks: any[] = (await call('depot.pickList', await as(EMAILS.depot), {})) as any[];
  const row = picks.find((r) => r.productId === it.productId && r.variantId === null && r.variant === `${it.variantTitle} — Pièces : 1 × Guidon, 2 × Miroir`);
  assert.ok(row, 'the parts line is on the depot’s list');
  assert.equal(row.parts, true);
  assert.ok(picks.filter((r) => r.variantId !== null).every((r) => r.parts === false));
});

test('a whole missing article leaves with its own variant (its stock moves), and nothing comes back', async () => {
  const admin = await as(EMAILS.admin);
  const orderId = await deliveredOrder();
  const it = await firstItem(admin, orderId);
  const t: any = await call('sav.create', admin, { orderId, type: 'missing', details: 'un article manque', missing: [{ itemId: it.id, whole: 1 }] });
  await assert.rejects(call('sav.exchange', admin, { id: t.id, kind: 'parts', lines: [{ itemId: it.id, qty: it.qty + 1, whole: true }] }));
  const ex: any = await call('sav.exchange', admin, { id: t.id, kind: 'parts', lines: [{ itemId: it.id, qty: 1, whole: true }] });
  const rows = await db.query('SELECT variant_id, variant_title, qty, unit_price FROM order_items WHERE order_id = $1', [ex.order.id]);
  assert.equal(Number(rows[0].variant_id), it.variantId);
  assert.equal(rows[0].variant_title, it.variantTitle);
  assert.equal(Number(rows[0].qty), 1);
  assert.equal(Number(rows[0].unit_price), 0);
  assert.equal(ex.order.savBack, false);
  assert.equal((await loadParcels(db, [ex.order.id]))[0].is_exchange, false);
});

test('an older screen’s parts list still sends parts only', async () => {
  const admin = await as(EMAILS.admin);
  const orderId = await deliveredOrder();
  const it = await firstItem(admin, orderId);
  const t: any = await call('sav.create', admin, { orderId, type: 'defect', details: 'roue' });
  const ex: any = await call('sav.exchange', admin, { id: t.id, kind: 'parts', lines: [{ itemId: it.id, qty: it.qty }], parts: [{ name: 'Roue', qty: 1 }] });
  const rows = await db.query('SELECT variant_id, variant_title, qty FROM order_items WHERE order_id = $1', [ex.order.id]);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].variant_id, null);
  assert.equal(rows[0].variant_title, 'Pièces : 1 × Roue');
  assert.equal(Number(rows[0].qty), 1, 'never the whole article');
});

test('ZR gets an ordinary parcel for parts — never its exchange of the original parcel (SAV-0001, 12 Dec 2026)', async () => {
  const admin = await as(EMAILS.admin);
  const zr = Number((await db.query(`SELECT id FROM delivery_companies WHERE kind = 'zr' ORDER BY id LIMIT 1`))[0].id);
  const calls: [string, any][] = [];
  const server = {
    courier: async (action: string, args: any) => {
      calls.push([action, args]);
      if (action === 'exchange') return { tracking: `ZR-EX-${args.orderId}`, extId: 'x', labelUrl: null, returnTracking: `ZR-RET-${args.orderId}`, returnExtId: 'r' };
      return args.ids.map((oid: number) => ({ id: oid, ok: true, tracking: `ZR-${oid}`, extId: 'x', labelUrl: null }));
    },
    meta: async () => null,
    hashPassword: async (x: string) => x,
  };
  const depot = await as(EMAILS.depot, server as any);
  /** an exchange parcel of a ZR-delivered order */
  const parcel = async (kind: 'parts' | 'same') => {
    const orderId = await deliveredOrder();
    await db.query(`UPDATE orders SET company_id = $2, tracking = COALESCE(tracking, $3) WHERE id = $1`, [orderId, zr, `ZR-ORIG-${orderId}`]);
    const it = await firstItem(admin, orderId);
    const t: any = await call('sav.create', admin, kind === 'parts' ? { orderId, type: 'missing', details: 'pièces', missing: [{ itemId: it.id, parts: [{ name: 'Guidon', qty: 1 }] }] } : { orderId, type: 'defect', details: 'cassé' });
    const ex: any = await call('sav.exchange', admin, kind === 'parts' ? { id: t.id, kind, lines: [{ itemId: it.id, qty: 1, parts: [{ name: 'Guidon', qty: 1 }] }] } : { id: t.id, kind, lines: [{ itemId: it.id, qty: 1 }] });
    return Number(ex.order.id);
  };
  const parts = await parcel('parts');
  const r: any = await call('delivery.send', depot, { ids: [parts], companyId: zr });
  assert.equal(r.sent, 1, JSON.stringify(r));
  assert.deepEqual(calls.map(([a]) => a), ['send'], 'ZR’s exchange would make a return parcel of the original order');
  assert.equal((await db.query('SELECT count(*)::int AS n FROM parcel_returns WHERE order_id = $1', [parts]))[0].n, 0);
  // the same article, new: still ZR's own exchange (it brings the old one back)
  calls.length = 0;
  const same = await parcel('same');
  await call('delivery.send', depot, { ids: [same], companyId: zr });
  assert.deepEqual(calls.map(([a]) => a), ['exchange']);
  assert.equal((await db.query('SELECT count(*)::int AS n FROM parcel_returns WHERE order_id = $1', [same]))[0].n, 1);
  assert.equal(((await call('orders.get', admin, { id: same })) as any).savBack, true, 'its return label is printed');
});

test('reopening a « Réglé au téléphone » ticket by hand starts it again: no old ending, no satisfaction nobody asked for', async () => {
  const admin = await as(EMAILS.admin);
  const orderId = await deliveredOrder();
  const it = await firstItem(admin, orderId);
  // like SAV-0001: made before « Ce qui manque », settled by phone the same minute
  const t: any = await call('sav.create', admin, { orderId, type: 'help', details: 'guidon + frein + miroir', settle: { reason: 'explain', note: '', satisfaction: 3 } });
  await db.query(`UPDATE complaints SET type = 'missing' WHERE id = $1`, [t.id]);
  assert.equal(t.resolution, 'phone');
  const re: any = await call('sav.update', admin, { id: t.id, status: 'open' });
  assert.equal(re.status, 'open');
  assert.equal(re.resolution, null);
  assert.equal(re.settleReason, null);
  assert.equal(re.satisfaction, null);
  assert.equal(re.resolvedAt, null);
  assert.equal(re.satTries, 0);
  assert.ok(re.notes.some((n: any) => /Ticket rouvert/.test(n.text)));
  assert.ok(re.notes.some((n: any) => /Réglé au téléphone/.test(n.text)), 'the history keeps what happened');
  // then its maker names the parts on the exchange, and they go to the depot
  const ex: any = await call('sav.exchange', admin, { id: t.id, kind: 'parts', lines: [{ itemId: it.id, qty: 1, parts: [{ name: 'Guidon', qty: 1 }, { name: 'Frein', qty: 1 }, { name: 'Miroir', qty: 1 }] }] });
  assert.equal(ex.order.followStatus, 'to_prepare');
  // a ticket only changed (not reopened) keeps its ending
  const s: any = await call('sav.create', admin, { orderId, type: 'help', details: 'montage', settle: { reason: 'explain', note: '', satisfaction: 4 } });
  const kept: any = await call('sav.update', admin, { id: s.id, note: 'Client rappelé' });
  assert.equal(kept.resolution, 'phone');
  assert.equal(kept.satisfaction, 4);
});

test('sav.orderParts: the parts list of each product of the order, to pick the missing parts from', async () => {
  const admin = await as(EMAILS.admin);
  const orderId = await deliveredOrder();
  const it = await firstItem(admin, orderId);
  await db.query(`UPDATE products SET parts = $2::jsonb WHERE id = $1`, [it.productId, JSON.stringify([{ name: 'Guidon' }, { name: 'Frein' }])]);
  const suivi = await as(EMAILS.suivi);
  // the same orders as a new ticket: an agent of the store, the orders he follows
  await assert.rejects(call('sav.orderParts', suivi, { orderId }));
  await db.query('UPDATE orders SET follow_agent_id = $2 WHERE id = $1', [orderId, suivi.session.profile.id]);
  const parts: any = await call('sav.orderParts', suivi, { orderId });
  assert.deepEqual(parts[it.productId].map((p: any) => p.name), ['Guidon', 'Frein']);
});
