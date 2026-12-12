// « Pièce ou article manquant » (the owner, 12 Dec 2026). SAV-0001 (PX2416, 2 × velo standard 16P / Gris): the client
// was missing a handlebar, a brake and a mirror. What went wrong, and his rules since, each pinned here:
//  - the ticket was « Réglé au téléphone » the minute it was made: reopening it by hand must start it again (no old
//    ending, no satisfaction nobody asked for);
//  - « we never guess so the one who entered the ticket should enter the qty and choose the original variant product for
//    that part »: the ticket names the order's article (its variant) and every quantity, typed by its maker;
//  - « if ticket created it goes to depo automatically with name of the missing part and photo of the original product
//    variant and description of it should appear in ticket of the bordereaux of societe de livraison »;
//  - a parts parcel went to ZR as an exchange of the original parcel, so ZR would have taken the 2 bikes back: the parts
//    or a missing article are an ordinary parcel for every delivery company, with no return label.
import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { call, Ctx, Db } from '../index';
import { loadParcels } from '../couriers/load';
import { getSetting, setSetting } from '../settings';
import { EMAILS, setup } from './harness';

let db: Db;
let as: (email: string, server?: Ctx['server']) => Promise<Ctx>;

before(async () => {
  ({ db, as } = await setup(300));
});

const used = new Set<number>();
/** an order (not a ticket parcel) whose first line has a named variant (« 16P / Gris »), not used by another test here */
async function anOrder(follow = 'delivered', minQty = 1) {
  const r = (
    await db.query(
      `SELECT o.id FROM orders o
         JOIN LATERAL (SELECT i.variant_id, i.variant_title, i.qty FROM order_items i WHERE i.order_id = o.id ORDER BY i.id LIMIT 1) f ON true
        WHERE NOT o.is_exchange AND o.follow_status = $3 AND f.variant_id IS NOT NULL AND f.variant_title <> '' AND f.qty >= $2 AND NOT (o.id = ANY($1))
          AND NOT EXISTS (SELECT 1 FROM complaints k WHERE k.order_id = o.id)
        ORDER BY o.id LIMIT 1`,
      [[...used], minQty, follow],
    )
  )[0];
  assert.ok(r, `the demo has a ${follow} order with a variant`);
  used.add(Number(r.id));
  return Number(r.id);
}
const firstItem = async (admin: Ctx, orderId: number) => ((await call('orders.get', admin, { id: orderId })) as any).items[0];
const lineRows = (orderId: number) => db.query('SELECT product_id, variant_id, part_variant_id, variant_title, qty, unit_price FROM order_items WHERE order_id = $1 ORDER BY id', [orderId]);

test('a « Pièce ou article manquant » ticket names the article and every quantity, typed by the person who makes it', async () => {
  const admin = await as(EMAILS.admin);
  const orderId = await anOrder();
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
  const other = await firstItem(admin, await anOrder());
  await assert.rejects(call('sav.create', admin, { ...base, missing: [{ itemId: other.id, parts: [{ name: 'Guidon', qty: 1 }] }] }), /cette commande/);
  assert.equal((await db.query('SELECT count(*)::int AS n FROM complaints WHERE order_id = $1', [orderId]))[0].n, 0, 'nothing made by a refused call');

  const t: any = await call('sav.create', admin, { ...base, missing: [{ itemId: it.id, parts: [{ name: 'Guidon', qty: 1 }, { name: 'Frein', qty: 2 }] }] });
  assert.deepEqual(t.missing, [{ itemId: it.id, productId: it.productId, variantId: it.variantId, name: it.name, variantTitle: it.variantTitle, whole: null, parts: [{ name: 'Guidon', qty: 1 }, { name: 'Frein', qty: 2 }] }]);
  assert.ok(t.notes.some((n: any) => n.text === `Ce qui manque : ${it.name} ${it.variantTitle} : 1 × Guidon, 2 × Frein`));
  // another kind of ticket does not need it, and waits « En attente » as before
  const d: any = await call('sav.create', admin, { orderId, type: 'defect', details: 'Roue voilée' });
  assert.equal(d.missing, null);
  assert.equal(d.status, 'open');
  assert.equal(d.exchangeOrderId, null);
});

test('made, it goes to the depot at once: the parts with their article’s variant and photo, the SAV price, nothing comes back', async () => {
  const admin = await as(EMAILS.admin);
  const orderId = await anOrder();
  const it = await firstItem(admin, orderId);
  const photo = 'data:image/jpeg;base64,/9j/VARIANT-PHOTO';
  await db.query(`UPDATE product_variants SET photo = $2 WHERE id = $1`, [it.variantId, photo]);
  const info: any = await call('sav.orderInfo', admin, { orderId });
  const t: any = await call('sav.create', admin, { orderId, type: 'missing', details: 'pièces', missing: [{ itemId: it.id, parts: [{ name: 'Guidon', qty: 1 }, { name: 'Miroir', qty: 2 }] }] });
  assert.equal(t.exchangeError, null);
  assert.equal(t.status, 'progress', 'no « Échange → dépôt » to press');
  assert.ok(t.exchangeOrderId);
  assert.equal(t.exchangeKind, 'parts');
  const ex: any = await call('orders.get', admin, { id: t.exchangeOrderId });
  assert.equal(ex.followStatus, 'to_prepare');
  assert.equal(ex.confStatus, 'confirmed');
  assert.equal(ex.deliveryFee, info.suggestedFee, 'the customer pays the SAV price of his wilaya');
  assert.equal(ex.total, info.suggestedFee, 'and nothing for the parts');
  assert.equal(ex.savBack, false, 'no return label at the depot');
  assert.match(ex.deliveryNote, /rien à reprendre/);
  const rows = await lineRows(t.exchangeOrderId);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].variant_id, null, 'no piece of the article leaves: its stock does not move');
  assert.equal(Number(rows[0].part_variant_id), it.variantId, 'the article the parts belong to');
  assert.equal(Number(rows[0].product_id), it.productId);
  assert.equal(rows[0].variant_title, `${it.variantTitle} — Pièces : 1 × Guidon, 2 × Miroir`);
  assert.equal(Number(rows[0].unit_price), 0);
  // the delivery company's bordereau: the parts, then their article, never « 1 × <article> », never the article's SKU
  const [p] = await loadParcels(db, [t.exchangeOrderId]);
  assert.equal(p.is_exchange, false, 'every delivery company gets an ordinary parcel');
  assert.equal(p.products, `Pièces : 1 × Guidon, 2 × Miroir — ${it.name} ${it.variantTitle}`);
  assert.equal(p.items[0].name, p.products, 'the product line ZR lists says the same');
  assert.equal(p.items[0].qty, 1);
  assert.equal(p.items[0].sku, null);
  // the depot's « À préparer »: the parts, the article's variant and its photo, never « à acheter »
  const picks: any[] = (await call('depot.pickList', await as(EMAILS.depot), {})) as any[];
  const row = picks.find((r) => r.productId === it.productId && r.variantId === null && r.variant === `${it.variantTitle} — Pièces : 1 × Guidon, 2 × Miroir`);
  assert.ok(row, 'the parts line is on the depot’s list');
  assert.equal(row.parts, true);
  assert.equal(row.photo, photo, 'the photo of the original product variant');
  assert.ok(picks.filter((r) => r.variantId !== null).every((r) => r.parts === false));
});

test('a whole missing article leaves with its own variant (its stock moves), at the price typed, nothing comes back', async () => {
  const admin = await as(EMAILS.admin);
  const orderId = await anOrder();
  const it = await firstItem(admin, orderId);
  const t: any = await call('sav.create', admin, { orderId, type: 'missing', details: 'un article manque', missing: [{ itemId: it.id, whole: 1 }], deliveryFee: 300 });
  assert.equal(t.status, 'progress');
  const rows = await lineRows(t.exchangeOrderId);
  assert.equal(Number(rows[0].variant_id), it.variantId);
  assert.equal(rows[0].part_variant_id, null);
  assert.equal(rows[0].variant_title, it.variantTitle);
  assert.equal(Number(rows[0].qty), 1);
  assert.equal(Number(rows[0].unit_price), 0);
  const ex: any = await call('orders.get', admin, { id: t.exchangeOrderId });
  assert.equal(ex.total, 300);
  assert.equal(ex.savBack, false);
  assert.equal((await loadParcels(db, [t.exchangeOrderId]))[0].is_exchange, false);
});

test('never « Réglé au téléphone », never before the customer has the order; refused at the depot: the ticket waits, with why', async () => {
  const admin = await as(EMAILS.admin);
  const orderId = await anOrder();
  const it = await firstItem(admin, orderId);
  const missing = [{ itemId: it.id, parts: [{ name: 'Guidon', qty: 1 }] }];
  await assert.rejects(call('sav.create', admin, { orderId, type: 'missing', details: 'x', missing, settle: { reason: 'explain', note: '', satisfaction: 3 } }), /Réglé au téléphone/);
  const onRoad = await anOrder('shipped');
  const it2 = await firstItem(admin, onRoad);
  await assert.rejects(call('sav.create', admin, { orderId: onRoad, type: 'missing', details: 'x', missing: [{ itemId: it2.id, parts: [{ name: 'Guidon', qty: 1 }] }] }), /n’est pas livrée/);
  // the depot cannot take it (its article switched off): the ticket is made and waits « En attente », the reason in its history
  await db.query('UPDATE product_variants SET active = false WHERE id = $1', [it.variantId]);
  try {
    const t: any = await call('sav.create', admin, { orderId, type: 'missing', details: 'article', missing: [{ itemId: it.id, whole: 1 }] });
    assert.equal(t.status, 'open');
    assert.equal(t.exchangeOrderId, null);
    assert.ok(t.exchangeError, 'the reason is given back');
    assert.ok(t.notes.some((n: any) => /Pas parti au dépôt/.test(n.text)));
  } finally {
    await db.query('UPDATE product_variants SET active = true WHERE id = $1', [it.variantId]);
  }
});

test('an older screen’s parts list still sends parts only', async () => {
  const admin = await as(EMAILS.admin);
  const orderId = await anOrder();
  const it = await firstItem(admin, orderId);
  const t: any = await call('sav.create', admin, { orderId, type: 'defect', details: 'roue' });
  const ex: any = await call('sav.exchange', admin, { id: t.id, kind: 'parts', lines: [{ itemId: it.id, qty: it.qty }], parts: [{ name: 'Roue', qty: 1 }] });
  const rows = await lineRows(ex.order.id);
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
  /** an SAV parcel of a ZR-delivered order */
  const parcel = async (kind: 'parts' | 'same') => {
    const orderId = await anOrder();
    await db.query(`UPDATE orders SET company_id = $2, tracking = COALESCE(tracking, $3) WHERE id = $1`, [orderId, zr, `ZR-ORIG-${orderId}`]);
    const it = await firstItem(admin, orderId);
    if (kind === 'parts') {
      const t: any = await call('sav.create', admin, { orderId, type: 'missing', details: 'pièces', missing: [{ itemId: it.id, parts: [{ name: 'Guidon', qty: 1 }] }] });
      return Number(t.exchangeOrderId);
    }
    const t: any = await call('sav.create', admin, { orderId, type: 'defect', details: 'cassé' });
    const ex: any = await call('sav.exchange', admin, { id: t.id, kind, lines: [{ itemId: it.id, qty: 1 }] });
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
  const orderId = await anOrder();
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
  // then its maker names the parts on the exchange, and they go to the depot with the article's variant
  const ex: any = await call('sav.exchange', admin, { id: t.id, kind: 'parts', lines: [{ itemId: it.id, qty: 1, parts: [{ name: 'Guidon', qty: 1 }, { name: 'Frein', qty: 1 }, { name: 'Miroir', qty: 1 }] }] });
  assert.equal(ex.order.followStatus, 'to_prepare');
  assert.equal(Number((await lineRows(ex.order.id))[0].part_variant_id), it.variantId);
  // a ticket only changed (not reopened) keeps its ending
  const s: any = await call('sav.create', admin, { orderId, type: 'help', details: 'montage', settle: { reason: 'explain', note: '', satisfaction: 4 } });
  const kept: any = await call('sav.update', admin, { id: s.id, note: 'Client rappelé' });
  assert.equal(kept.resolution, 'phone');
  assert.equal(kept.satisfaction, 4);
});

test('sav.orderInfo: the parts lists of the order’s products and the SAV price of its wilaya', async () => {
  const admin = await as(EMAILS.admin);
  const orderId = await anOrder();
  const it = await firstItem(admin, orderId);
  await db.query(`UPDATE products SET parts = $2::jsonb WHERE id = $1`, [it.productId, JSON.stringify([{ name: 'Guidon' }, { name: 'Frein' }])]);
  const suivi = await as(EMAILS.suivi);
  // the same orders as a new ticket: an agent of the store, the orders he follows
  const me = suivi.session.profile.id;
  await db.query('UPDATE orders SET follow_agent_id = NULL WHERE id = $1', [orderId]);
  const o0 = (await db.query('SELECT agent_id, created_by FROM orders WHERE id = $1', [orderId]))[0];
  assert.ok(Number(o0.agent_id) !== me && Number(o0.created_by) !== me, 'an order of somebody else');
  await assert.rejects(call('sav.orderInfo', suivi, { orderId }), /autre agent/);
  await db.query('UPDATE orders SET follow_agent_id = $2 WHERE id = $1', [orderId, me]);
  const info: any = await call('sav.orderInfo', suivi, { orderId });
  assert.deepEqual(info.parts[it.productId].map((p: any) => p.name), ['Guidon', 'Frein']);
  assert.equal(typeof info.suggestedFee, 'number');
  assert.ok(['sav', 'product', 'basic', 'none'].includes(info.feeFrom), 'it says where the price comes from');
});

test('without the « Échange → dépôt » right (Utilisateurs › Rôles), the ticket is made and waits for someone who has it', async () => {
  const admin = await as(EMAILS.admin);
  const orderId = await anOrder();
  const it = await firstItem(admin, orderId);
  const me = (await as(EMAILS.suivi)).session.profile.id;
  await db.query('UPDATE orders SET follow_agent_id = $2 WHERE id = $1', [orderId, me]);
  await call('rights.save', admin, { roles: { suivi: { off: ['act:sav.exchange'] } }, people: {} });
  try {
    const suivi = await as(EMAILS.suivi);
    const t: any = await call('sav.create', suivi, { orderId, type: 'missing', details: 'pièces', missing: [{ itemId: it.id, parts: [{ name: 'Guidon', qty: 1 }] }] });
    assert.equal(t.status, 'open');
    assert.equal(t.exchangeOrderId, null, 'no parcel without the right');
    assert.match(t.exchangeError, /Échange → dépôt/);
    assert.ok(t.notes.some((n: any) => /Pas parti au dépôt/.test(n.text)));
    // someone who has it sends it from the ticket, as it was typed
    const ex: any = await call('sav.exchange', admin, { id: t.id, kind: 'parts', lines: [{ itemId: it.id, qty: 1, parts: [{ name: 'Guidon', qty: 1 }] }] });
    assert.equal(ex.order.followStatus, 'to_prepare');
  } finally {
    await call('rights.save', admin, { roles: {}, people: {} });
  }
  // the right back: it leaves at once again
  const other = await anOrder();
  const it2 = await firstItem(admin, other);
  await db.query('UPDATE orders SET follow_agent_id = $2 WHERE id = $1', [other, me]);
  const t2: any = await call('sav.create', await as(EMAILS.suivi), { orderId: other, type: 'missing', details: 'pièces', missing: [{ itemId: it2.id, parts: [{ name: 'Frein', qty: 1 }] }] });
  assert.equal(t2.exchangeError, null);
  assert.ok(t2.exchangeOrderId);
});

test('the bordereau: the missing parts come first, so a delivery company that cuts the text (ZR: 100) never cuts a part off', async () => {
  const admin = await as(EMAILS.admin);
  const orderId = await anOrder();
  const it = await firstItem(admin, orderId);
  // a long article name, like « VELO CUIRE 20P من 7 إلى 12 سنة / blanc-rose »
  await db.query(`UPDATE order_items SET variant_title = $2 WHERE id = $1`, [it.id, '20P من 7 إلى 12 سنة / blanc-rose']);
  const parts = [['Guidon', 1], ['Frein', 2], ['Miroir', 1], ['Roue avant', 1], ['Pédale', 2]] as const;
  const t: any = await call('sav.create', admin, { orderId, type: 'missing', details: 'pièces', missing: [{ itemId: it.id, parts: parts.map(([name, qty]) => ({ name, qty })) }] });
  const [p] = await loadParcels(db, [t.exchangeOrderId]);
  assert.ok(p.products.length > 100, 'longer than ZR keeps');
  const kept = p.products.slice(0, 100);
  for (const [name, qty] of parts) assert.ok(kept.includes(`${qty} × ${name}`), `${name} on the bordereau`);
  assert.ok(p.products.endsWith(`— ${it.name} 20P من 7 إلى 12 سنة / blanc-rose`));
});

test('sent twice (double click, a retry, two agents on the same call): one ticket, one parcel', async () => {
  const admin = await as(EMAILS.admin);
  const orderId = await anOrder();
  const it = await firstItem(admin, orderId);
  const input = { orderId, type: 'missing', details: 'guidon', missing: [{ itemId: it.id, parts: [{ name: 'Guidon', qty: 1 }] }] };
  const parcels = async () => (await db.query(`SELECT count(*)::int AS n FROM complaints WHERE order_id = $1 AND exchange_order_id IS NOT NULL`, [orderId]))[0].n;
  // at the same moment
  const both = await Promise.allSettled([call('sav.create', admin, input), call('sav.create', admin, input)]);
  assert.equal(both.filter((r) => r.status === 'fulfilled').length, 1, JSON.stringify(both.map((r) => (r.status === 'rejected' ? String(r.reason?.message) : 'ok'))));
  assert.match(String((both.find((r) => r.status === 'rejected') as PromiseRejectedResult).reason?.message), /déjà en cours de création|Déjà fait/);
  assert.equal(await parcels(), 1);
  // once more after (the answer was lost): already done, it says which ticket
  const first = (both.find((r) => r.status === 'fulfilled') as PromiseFulfilledResult<any>).value;
  await assert.rejects(call('sav.create', admin, input), new RegExp(`Déjà fait : ${first.ref}`));
  assert.equal(await parcels(), 1);
  // something else missing on the same order is a new ticket and its own parcel
  const other: any = await call('sav.create', admin, { ...input, details: 'frein', missing: [{ itemId: it.id, parts: [{ name: 'Frein', qty: 1 }] }] });
  assert.ok(other.exchangeOrderId);
  assert.equal(await parcels(), 2);
  // the first one finished: the same parts can be asked again (a second time missing)
  await db.query(`UPDATE complaints SET status = 'closed' WHERE id = $1`, [first.id]);
  await db.query(`UPDATE orders SET follow_status = 'cancelled' WHERE id = $1`, [first.exchangeOrderId]);
  const again: any = await call('sav.create', admin, input);
  assert.ok(again.id !== first.id);
});

test('the delivery an SAV parcel asks: the SAV tariff when given, else the product’s price in Prix de livraison, else the basic one (the owner, 12 Dec 2026)', async () => {
  // « SAV depend on the product in prix de livraison but if no price use basic »
  const admin = await as(EMAILS.admin);
  const orderId = await anOrder();
  const it = await firstItem(admin, orderId);
  const o = (await db.query('SELECT wilaya_id, is_stopdesk FROM orders WHERE id = $1', [orderId]))[0];
  const w = String(o.wilaya_id);
  const at = (home: number, desk: number) => (o.is_stopdesk ? desk : home);
  const before = { client: await getSetting(db, 'clientFees'), basic: await getSetting(db, 'defaultFeeGrid'), sav: await getSetting(db, 'savFees') };
  const grids = (await db.query('SELECT p.fee_grid AS p, v.fee_grid AS v FROM products p, product_variants v WHERE p.id = $1 AND v.id = $2', [it.productId, it.variantId]))[0];
  const info = async () => {
    const r: any = await call('sav.orderInfo', admin, { orderId });
    return [r.suggestedFee, r.feeFrom];
  };
  try {
    await setSetting(db, 'savFees', {} as any);
    await setSetting(db, 'defaultFeeGrid', 'Base');
    await setSetting(db, 'clientFees', { Base: { [w]: { home: 600, desk: 450 } }, Gros: { [w]: { home: 900, desk: 700 } }, Vide: {} } as any);
    await db.query('UPDATE products SET fee_grid = NULL WHERE id = $1', [it.productId]);
    await db.query('UPDATE product_variants SET fee_grid = NULL WHERE id = $1', [it.variantId]);
    assert.deepEqual(await info(), [at(600, 450), 'basic'], 'a product without its own grid: the basic price');
    await db.query('UPDATE products SET fee_grid = $2 WHERE id = $1', [it.productId, 'Gros']);
    assert.deepEqual(await info(), [at(900, 700), 'product'], 'the product’s own price');
    await db.query('UPDATE products SET fee_grid = $2 WHERE id = $1', [it.productId, 'Vide']);
    assert.deepEqual(await info(), [at(600, 450), 'basic'], 'its grid has no price for this wilaya: the basic one');
    await db.query('UPDATE product_variants SET fee_grid = $2 WHERE id = $1', [it.variantId, 'Gros']);
    assert.deepEqual(await info(), [at(900, 700), 'product'], 'a size’s own grid before its product’s');
    // a wilaya at 0 and 0 in the SAV tariff has none (SAV › Réglages counts it so)
    await setSetting(db, 'savFees', { [w]: { home: 0, desk: 0 } } as any);
    assert.deepEqual(await info(), [at(900, 700), 'product']);
    await setSetting(db, 'savFees', { [w]: { home: 300, desk: 200 } } as any);
    assert.deepEqual(await info(), [at(300, 200), 'sav'], 'an SAV tariff for the wilaya wins');
    // the parcel made at once costs it (no price typed), and the ticket's exchange window says the same
    const t: any = await call('sav.create', admin, { orderId, type: 'missing', details: 'guidon', missing: [{ itemId: it.id, parts: [{ name: 'Guidon', qty: 1 }] }] });
    assert.equal(((await call('orders.get', admin, { id: t.exchangeOrderId })) as any).deliveryFee, at(300, 200));
    const g: any = await call('sav.get', admin, { id: t.id });
    assert.deepEqual([g.suggestedFee, g.feeFrom], [at(300, 200), 'sav']);
  } finally {
    await setSetting(db, 'clientFees', before.client);
    await setSetting(db, 'defaultFeeGrid', before.basic);
    await setSetting(db, 'savFees', before.sav);
    await db.query('UPDATE products SET fee_grid = $2 WHERE id = $1', [it.productId, grids.p]);
    await db.query('UPDATE product_variants SET fee_grid = $2 WHERE id = $1', [it.variantId, grids.v]);
  }
});
