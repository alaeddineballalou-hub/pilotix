// The night's comparison of the stock and the money (ledger P2-08, modules/reconcile.ts): the real actions of a shop
// leave no difference, each kind of fault is found with its order, and nothing is ever written.
import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { call, Ctx, Db, migrate, migrateAll, pgliteTenancy, seedBase } from '../index';
import { num } from '../db';
import { RECONCILE_LABEL, RECONCILE_STALE_MS, reconcileFrom, reconcileItem, reconcileShop, type ReconcileCheck } from '../modules/reconcile';
import { reconcileMarkdown, reconcileTotals } from '../modules/reconcilereport';
import { provisionShop } from '../platform/shops';
import { EMAILS, setup } from './harness';

let db: Db;
let as: (email: string) => Promise<Ctx>;
let company: number;
let prod: { pid: number; vid: number; wh: number };
let phone = 10;
/** the report's title of a kind */
const title = (k: ReconcileCheck) => `## ${RECONCILE_LABEL[k][0].toUpperCase()}${RECONCILE_LABEL[k].slice(1)} — `;

const find = async (check: ReconcileCheck) => (await reconcileShop(db)).findings.filter((f) => f.check === check);
const all = async () => (await reconcileShop(db)).findings;
const order = async (id: number) => (await db.query('SELECT * FROM orders WHERE id = $1', [id]))[0] as any;
const month = () => new Date(Date.now() + 3_600_000).toISOString().slice(0, 7);

before(async () => {
  ({ db, as } = await setup(0));
  // the demo shop's own rows are written straight into the tables: their stock gets the movement it lacks, their orders go
  await db.query('UPDATE cash_handovers SET cancelled_at = now() WHERE cancelled_at IS NULL');
  await db.query(`UPDATE orders SET cashed = false, handover_id = NULL, shipped_at = NULL, returned_at = NULL, follow_status = NULL`);
  await db.query(`INSERT INTO stock_movements (variant_id, warehouse_id, delta, broken_delta, reason)
    SELECT s.variant_id, s.warehouse_id, s.qty - COALESCE(m.q, 0), s.broken - COALESCE(m.b, 0), 'count' FROM stock s
      LEFT JOIN (SELECT variant_id, warehouse_id, sum(delta) AS q, sum(broken_delta) AS b FROM stock_movements GROUP BY 1, 2) m USING (variant_id, warehouse_id)
     WHERE s.qty <> COALESCE(m.q, 0) OR s.broken <> COALESCE(m.b, 0)`);
  company = num((await db.query(`INSERT INTO delivery_companies (name, kind, active) VALUES ('Rapprochement', 'manual', true) RETURNING id`))[0].id);
  await db.query(`INSERT INTO delivery_fees (company_id, wilaya_id, home, desk) VALUES ($1, 16, 550, 350) ON CONFLICT DO NOTHING`, [company]);
  const p = (await db.query(`SELECT p.id, v.id AS vid FROM products p JOIN product_variants v ON v.product_id = p.id AND v.active WHERE p.active AND NOT p.is_service ORDER BY p.id, v.id LIMIT 1`))[0];
  const wh = num((await db.query('SELECT id FROM warehouses WHERE active ORDER BY is_default DESC, id LIMIT 1'))[0].id);
  prod = { pid: num(p.id), vid: num(p.vid), wh };
  await call('catalog.move', await as(EMAILS.admin), { kind: 'entry', variantId: prod.vid, warehouseId: wh, qty: 200, unitCost: 500 });
});

/** an order taken as far as asked, by the usual actions */
async function parcel(to: 'shipped' | 'delivered' | 'returned', qty = 2) {
  const [conf, depot, suivi] = [await as(EMAILS.admin), await as(EMAILS.depot), await as(EMAILS.suivi)];
  const n = ++phone;
  const o: any = await call('orders.create', conf, { customerName: 'Rapprochement', phone: `05507720${n}`, wilayaId: 16, commune: 'Hydra', companyId: company, items: [{ productId: prod.pid, variantId: prod.vid, qty }] });
  const id = num(o.id);
  await call('orders.setConf', conf, { ids: [id], status: 'confirmed' });
  await call('orders.setFollow', depot, { ids: [id], status: 'prepared' });
  await call('orders.setFollow', depot, { ids: [id], status: 'shipped', tracking: `RP-${n}` });
  if (to === 'delivered') await call('orders.setFollow', suivi, { ids: [id], status: 'delivered' });
  if (to === 'returned') {
    await call('orders.setFollow', suivi, { ids: [id], status: 'returning', note: 'absent' });
    await call('orders.setFollow', depot, { ids: [id], status: 'returned' });
  }
  return id;
}
const receive = async (ids: number[]) => num(((await call('cash.receive', await as(EMAILS.admin), { ids, into: 'main' })) as any).handovers[0]);

test('the usual actions leave no difference, and the month adds up', async () => {
  assert.deepEqual(await all(), []);
  const paid = await parcel('delivered');
  const waiting = await parcel('delivered', 1);
  await parcel('shipped');
  const back = await parcel('returned', 3);
  await receive([paid]);
  // « Cassé » after the return, then thrown away; a transfer between depots; a count; a versement cancelled
  await (await import('../modules/catalog')).markBroken(await as(EMAILS.depot), back);
  assert.ok(num((await db.query('SELECT sum(broken) AS b FROM stock WHERE variant_id = $1', [prod.vid]))[0].b) >= 3, 'in the broken stock');
  await call('catalog.move', await as(EMAILS.admin), { kind: 'count', variantId: prod.vid, warehouseId: prod.wh, qty: 150 });
  const again = await parcel('delivered');
  await call('cash.cancel', await as(EMAILS.admin), { handoverId: await receive([again]) });
  const r = await reconcileShop(db);
  assert.deepEqual(r.findings, []);
  const [a, b, c] = [await order(paid), await order(waiting), await order(again)];
  const m = r.months.find((x) => x.month === month())!;
  assert.deepEqual(m, { month: month(), delivered: num(a.total) + num(b.total) + num(c.total), received: num(a.total), outside: num(b.total) + num(c.total), diff: 0 });
});

test('a swapped parcel is no stock fault: it left with the first order’s pieces', async () => {
  const id = await parcel('shipped');
  await db.query(`DELETE FROM stock_movements WHERE order_id = $1`, [id]);
  await db.query('UPDATE stock SET qty = qty + 2 WHERE variant_id = $1 AND warehouse_id = $2', [prod.vid, prod.wh]);
  assert.deepEqual((await find('shipped')).map((f) => f.refs), [[(await order(id)).ref]], 'without its swap: a parcel that left with no stock move');
  await db.query(`INSERT INTO order_events (order_id, kind, to_value, data) VALUES ($1, 'follow_status', 'out_for_delivery', '{"swap_from": 1}')`, [id]);
  assert.deepEqual(await all(), []);
});

test('« Mauvaise quantité »: the order lowered after it left is no fault', async () => {
  const id = await parcel('shipped');
  const it = (await db.query('SELECT id FROM order_items WHERE order_id = $1', [id]))[0];
  await db.query('UPDATE order_items SET qty = 1 WHERE id = $1', [it.id]);
  assert.equal((await find('shipped'))[0]?.gap, 1);
  await db.query('INSERT INTO stock_recounts (order_id, item_id, variant_id, warehouse_id, ordered, missing) VALUES ($1,$2,$3,$4,2,1)', [id, it.id, prod.vid, prod.wh]);
  assert.deepEqual(await all(), []);
});

test('stock: a quantity changed without a movement is found with both numbers, and lots above the stock', async () => {
  const q = num((await db.query('SELECT qty FROM stock WHERE variant_id = $1 AND warehouse_id = $2', [prod.vid, prod.wh]))[0].qty);
  await db.query('UPDATE stock SET qty = qty + 4, broken = broken + 1 WHERE variant_id = $1 AND warehouse_id = $2', [prod.vid, prod.wh]);
  const [f] = await find('stock');
  assert.deepEqual([f.n, f.gap, f.month], [1, 5, null]);
  assert.match(f.refs[0], new RegExp(`stock ${q + 4}, mouvements ${q} ; cassé`));
  await db.query('UPDATE stock SET qty = qty - 4, broken = broken - 1 WHERE variant_id = $1 AND warehouse_id = $2', [prod.vid, prod.wh]);

  await db.query(`INSERT INTO stock_batches (variant_id, warehouse_id, lot, qty, received) VALUES ($1,$2,'L1',$3,$3)`, [prod.vid, prod.wh, q]);
  assert.deepEqual(await all(), [], 'lots = the stock: right');
  await db.query(`UPDATE stock_batches SET qty = qty + 7 WHERE lot = 'L1'`);
  assert.deepEqual((await all()).map((x) => [x.check, x.gap]), [['lots', 7]]);
  await db.query(`DELETE FROM stock_batches WHERE lot = 'L1'`);
});

test('stock: a movement with no stock row behind it is found too', async () => {
  const wh = num((await db.query(`INSERT INTO warehouses (name, wilaya_id, active) VALUES ('Vide', 16, true) RETURNING id`))[0].id);
  await db.query(`INSERT INTO stock_movements (variant_id, warehouse_id, delta, reason) VALUES ($1,$2,6,'entry')`, [prod.vid, wh]);
  assert.deepEqual((await all()).map((x) => [x.check, x.gap]), [['stock', 6]]);
  await db.query('DELETE FROM stock_movements WHERE warehouse_id = $1', [wh]);
});

test('a parcel out twice, and a return whose pieces did not come back', async () => {
  const out = await parcel('shipped');
  await db.query(`INSERT INTO stock_movements (variant_id, warehouse_id, delta, reason, order_id) VALUES ($1,$2,-2,'shipped',$3)`, [prod.vid, prod.wh, out]);
  let r = await all();
  assert.deepEqual(r.map((f) => [f.check, f.month, f.n, f.gap]), [['stock', null, 1, 2], ['shipped', month(), 1, 2]]);
  assert.deepEqual(r[1].refs, [(await order(out)).ref]);
  await db.query(`DELETE FROM stock_movements WHERE id = (SELECT max(id) FROM stock_movements WHERE order_id = $1)`, [out]);

  const back = await parcel('returned');
  await db.query(`DELETE FROM stock_movements WHERE order_id = $1 AND reason = 'returned'`, [back]);
  await db.query('UPDATE stock SET qty = qty - 2 WHERE variant_id = $1 AND warehouse_id = $2', [prod.vid, prod.wh]);
  r = await all();
  assert.deepEqual(r.map((f) => [f.check, f.gap, f.refs]), [['returned', 2, [(await order(back)).ref]]]);
  // (put back as it was)
  await db.query(`INSERT INTO stock_movements (variant_id, warehouse_id, delta, reason, order_id) VALUES ($1,$2,2,'returned',$3)`, [prod.vid, prod.wh, back]);
  await db.query('UPDATE stock SET qty = qty + 2 WHERE variant_id = $1 AND warehouse_id = $2', [prod.vid, prod.wh]);
  assert.deepEqual(await all(), []);
});

test('a returned parcel sent out again by hand: its pieces left a second time, and nothing took them out', async () => {
  const back = await parcel('returned');
  const admin = await as(EMAILS.admin);
  await call('orders.setFollow', admin, { ids: [back], status: 'shipped', reason: 'repart chez le client' });
  const o = await order(back);
  assert.deepEqual((await all()).map((f) => [f.check, f.gap, f.refs]), [['resent', 2, [o.ref]]]);
  await call('orders.setFollow', admin, { ids: [back], status: 'delivered' });
  assert.deepEqual((await all()).map((f) => f.check), ['resent']);
  await db.query(`UPDATE orders SET follow_status = 'returned' WHERE id = $1`, [back]);
  assert.deepEqual(await all(), []);
});

test('a product made a service later: its past parcels are no fault', async () => {
  await parcel('returned');
  await db.query('UPDATE products SET is_service = true WHERE id = $1', [prod.pid]);
  assert.deepEqual(await all(), []);
  await db.query('UPDATE products SET is_service = false WHERE id = $1', [prod.pid]);
});

test('money: in no versement, counted twice, not delivered any more, a versement changed, a lame transfer', async () => {
  const id = await parcel('delivered');
  const o = await order(id);
  const total = num(o.total);
  const h = await receive([id]);
  assert.deepEqual(await all(), []);

  // its versement cancelled in the table alone: « encaissée », but its money is nowhere
  await db.query('UPDATE cash_handovers SET cancelled_at = now() WHERE id = $1', [h]);
  let r = await reconcileShop(db);
  assert.deepEqual(r.findings, [{ check: 'nowhere', month: month(), n: 1, gap: total, refs: [o.ref] }]);
  assert.equal(r.months[0].diff, total, 'the month is short of it');
  await db.query('UPDATE cash_handovers SET cancelled_at = NULL WHERE id = $1', [h]);

  // in its versement and still « à recevoir »
  await db.query('UPDATE orders SET cashed = false WHERE id = $1', [id]);
  r = await reconcileShop(db);
  assert.deepEqual(r.findings, [{ check: 'twice', month: month(), n: 1, gap: total, refs: [o.ref] }]);
  assert.equal(r.months[0].diff, -total);
  await db.query('UPDATE orders SET cashed = true WHERE id = $1', [id]);

  // in two versements
  const h2 = num((await db.query(`INSERT INTO cash_handovers (orders, collected, fees, net) VALUES ($1, $2, 0, $2) RETURNING id`, [[id], total]))[0].id);
  assert.deepEqual((await all()).map((f) => [f.check, f.gap]), [['twice', total]]);
  await db.query('DELETE FROM cash_handovers WHERE id = $1', [h2]);

  // received, then no longer delivered
  await db.query(`UPDATE orders SET follow_status = 'returning' WHERE id = $1`, [id]);
  assert.deepEqual((await all()).map((f) => [f.check, f.gap, f.refs]), [['notDelivered', total, [o.ref]]]);
  await db.query(`UPDATE orders SET follow_status = 'delivered' WHERE id = $1`, [id]);

  // the order's total changed after its versement; a net that is not amount − fees
  await db.query('UPDATE orders SET total = total + 300 WHERE id = $1', [id]);
  assert.deepEqual((await all()).map((f) => [f.check, f.gap, f.refs]), [['versement', 300, [`n° ${h} [${o.ref}]`]]]);
  await db.query('UPDATE orders SET total = total - 300 WHERE id = $1', [id]);
  await db.query('UPDATE cash_handovers SET net = net - 50 WHERE id = $1', [h]);
  assert.deepEqual((await all()).map((f) => [f.check, f.gap]), [['versement', 50]]);
  await db.query('UPDATE cash_handovers SET net = net + 50 WHERE id = $1', [h]);

  // a transfer between caisses, one side cancelled
  await call('caisse.transfer', await as(EMAILS.admin), { from: 'main', to: 'bank', amount: 1000 });
  assert.deepEqual(await all(), []);
  await db.query(`UPDATE cash_moves SET cancelled_at = now() WHERE kind = 'transfer' AND amount > 0 AND cancelled_at IS NULL`);
  assert.deepEqual((await all()).map((f) => [f.check, f.gap]), [['transfer', 1000]]);
  await db.query(`UPDATE cash_moves SET cancelled_at = now() WHERE kind = 'transfer'`);
});

test('the full report (P2-09): every difference named with its own gap, the night keeps its first five', async () => {
  const ids: number[] = [];
  for (let k = 0; k < 7; k++) ids.push(await parcel('delivered', 1));
  const h = await receive(ids);
  await db.query('UPDATE cash_handovers SET cancelled_at = now() WHERE id = $1', [h]);
  await db.query('UPDATE stock SET qty = qty + 4 WHERE variant_id = $1 AND warehouse_id = $2', [prod.vid, prod.wh]);
  const orders = await Promise.all(ids.map(order));

  const night = await reconcileShop(db);
  assert.ok(night.findings.every((f) => f.items === undefined && f.refs.length <= 5), 'the night’s result is not longer than before');
  const r = await reconcileShop(db, { full: true });
  assert.deepEqual(r.findings.map(({ items, ...f }) => f), night.findings, 'the same differences');
  const nowhere = r.findings.find((f) => f.check === 'nowhere')!;
  assert.deepEqual(new Map(nowhere.items!.map((i) => [i.label, i.gap])), new Map(orders.map((o) => [o.ref, num(o.total)])));
  assert.equal(nowhere.items!.reduce((n, i) => n + i.gap, 0), nowhere.gap);
  assert.deepEqual(reconcileTotals(r.findings), { n: 8, pieces: 4, da: nowhere.gap });

  const md = reconcileMarkdown('Maison | Sara', r, { at: '2026-12-23 05:00', source: 'Copie' });
  assert.match(md, /^# Maison \\\| Sara : /, 'a name cannot break the table');
  assert.match(md, /rien n’a été corrigé/);
  for (const o of orders) assert.equal(md.split('\n').filter((l) => l.includes(`| ${o.ref} |`)).length, 1, o.ref);
  assert.ok(md.includes(title('nowhere')) && md.includes(title('stock')) && !md.includes(title('twice')), 'a list for what was found, only');
  // private, but still: no customer in it
  for (const o of orders) assert.ok(!md.includes(o.phone) && !md.includes(o.customer_name));
  assert.throws(() => reconcileMarkdown('x', night, { at: '', source: '' }), /not complete/, 'a shortened result never passes for the full one');

  await db.query('UPDATE cash_handovers SET cancelled_at = NULL WHERE id = $1', [h]);
  await db.query('UPDATE stock SET qty = qty - 4 WHERE variant_id = $1 AND warehouse_id = $2', [prod.vid, prod.wh]);
  const none = await reconcileShop(db, { full: true });
  assert.deepEqual(none.findings, []);
  assert.match(reconcileMarkdown('Sara', none, { at: '', source: '' }), /Aucun écart/);
});

test('the full report: each kind is written, row by row, with its amount and which way it is wrong (P2-09 review)', async () => {
  const at = [prod.vid, prod.wh];
  const h: Record<string, number> = {};
  const o: Record<string, any> = {};
  const many: number[] = [];
  for (let k = 0; k < 5; k++) many.push(await parcel('delivered'));
  const big = await receive(many);
  await db.query('UPDATE cash_handovers SET fees = 70, net = collected - 50 WHERE id = $1', [big]);
  const bigOrders = await Promise.all(many.map(order));
  for (const k of ['once', 'two', 'gone', 'mark', 'plus', 'minus', 'nowhere']) {
    const id = await parcel('delivered');
    o[k] = await order(id);
    if (k !== 'mark') h[k] = await receive([id]);
  }
  for (const k of ['less', 'more']) o[k] = await order(await parcel('shipped'));
  o.back = await order(await parcel('returned'));
  o.again = await order(await parcel('returned'));
  await call('orders.setFollow', await as(EMAILS.admin), { ids: [num(o.again.id)], status: 'shipped', reason: 'repart' });
  const total = (k: string) => num(o[k].total);
  await db.query('UPDATE orders SET cashed = false WHERE id = $1', [o.once.id]);
  h.second = num((await db.query('INSERT INTO cash_handovers (orders, collected, fees, net) VALUES ($1, $2, 0, $2) RETURNING id', [[num(o.two.id)], total('two')]))[0].id);
  await db.query(`UPDATE orders SET follow_status = 'returning' WHERE id = ANY($1)`, [[num(o.gone.id), num(o.mark.id)]]);
  await db.query('UPDATE orders SET cashed = true WHERE id = $1', [o.mark.id]);
  await db.query('UPDATE cash_handovers SET collected = collected + 100, net = net + 100 WHERE id = $1', [h.plus]);
  await db.query('UPDATE cash_handovers SET collected = collected - 100, net = net - 100 WHERE id = $1', [h.minus]);
  // an old versement: no caisse written means the main one
  await db.query('UPDATE cash_handovers SET received_into = NULL WHERE id = $1', [h.minus]);
  await db.query('UPDATE cash_handovers SET cancelled_at = now() WHERE id = $1', [h.nowhere]);
  await db.query('DELETE FROM stock_movements WHERE order_id = $1', [o.less.id]);
  await db.query(`INSERT INTO stock_movements (variant_id, warehouse_id, delta, reason, order_id) VALUES ($1,$2,-3,'shipped',$3)`, [...at, o.more.id]);
  await db.query(`DELETE FROM stock_movements WHERE order_id = $1 AND reason = 'returned'`, [o.back.id]);
  await db.query(`INSERT INTO stock_batches (variant_id, warehouse_id, lot, qty, received) VALUES ($1,$2,'TROP',99999,99999)`, at);
  await db.query('UPDATE stock SET broken = broken + 9 WHERE variant_id = $1 AND warehouse_id = $2', at);
  await call('caisse.transfer', await as(EMAILS.admin), { from: 'main', to: 'bank', amount: 1234 });
  await db.query(`UPDATE cash_moves SET cancelled_at = now() WHERE kind = 'transfer' AND amount = 1234`);

  const r = await reconcileShop(db, { full: true });
  assert.deepEqual([...new Set(r.findings.map((f) => f.check))].sort(), Object.keys(RECONCILE_LABEL).sort(), 'every kind is planted');
  const md = reconcileMarkdown('Sara', r, { at: '', source: '' });
  const digits = (s: string) => Number(s.replace(/ /g, ''));
  const [lists, months] = md.split('## Argent livré');
  const rows = lists.split('\n').filter((l) => /^\| (\d\d\/|depuis)/.test(l)).map((l) => l.split(' | '));
  assert.equal(rows.length, r.findings.reduce((n, f) => n + f.n, 0), 'one row per difference');
  assert.equal(rows.reduce((n, c) => n + digits(c[3].replace(' |', '')), 0), r.findings.reduce((n, f) => n + f.gap, 0), 'with its amount');
  assert.equal(months.split('\n').filter((l) => /^\| \d\d\//.test(l)).length, r.months.length);
  for (const m of r.months) assert.ok(months.replace(/(\d) (?=\d)/g, '$1').includes(`| ${m.delivered} | ${m.received} | ${m.outside} |`));
  for (const k of Object.keys(RECONCILE_LABEL) as ReconcileCheck[]) assert.ok(md.includes(title(k)), k);
  // the list only, never how to correct (the owner, D50 A): between the title and the end, titles, table lines, nothing else
  assert.deepEqual(md.split('\n').slice(5).filter((l) => l && !/^(## |\|)/.test(l)), ['Compté avec le total des commandes : un versement dont le montant est faux est dans sa liste, pas ici.']);
  assert.doesNotMatch(md.replace('rien n’a été corrigé', ''), /corrig|correction|ajust|ajouter|enlever|compter le|compenser|inventaire|remettre/i);

  const detail = (check: ReconcileCheck, label: string) => r.findings.filter((f) => f.check === check).flatMap((f) => f.items!).find((i) => i.label.startsWith(label))?.detail ?? 'none';
  assert.equal(detail('twice', o.once.ref), `encore « à recevoir », versement n° ${h.once}`);
  assert.equal(detail('twice', o.two.ref), `encaissée, versement n° ${h.two}, n° ${h.second}`);
  assert.equal(detail('notDelivered', o.gone.ref), `encaissée, versement n° ${h.gone}`);
  assert.equal(detail('notDelivered', o.mark.ref), 'encaissée, aucun versement');
  assert.equal(detail('nowhere', o.nowhere.ref), 'encaissée, aucun versement');
  // a versement names every one of its orders, and each number is the right one
  const bigTotal = bigOrders.reduce((n, x) => n + num(x.total), 0);
  const v = r.findings.filter((f) => f.check === 'versement').flatMap((f) => f.items!).find((i) => i.label.startsWith(`n° ${big} `))!;
  assert.deepEqual(v, { label: `n° ${big} [${bigOrders.map((x) => x.ref).join(', ')}]`, gap: 20, detail: `montant ${bigTotal}, total de ses 5 commandes ${bigTotal}, frais 70, net ${bigTotal - 50} (montant − frais = ${bigTotal - 70}), reçu dans : Caisse principale` });
  // the stock: its two numbers and their difference, exactly, with no order beside it (o.less left without a movement)
  const [st] = await db.query('SELECT s.qty, s.broken, (SELECT sum(delta) FROM stock_movements m WHERE m.variant_id = s.variant_id AND m.warehouse_id = s.warehouse_id) AS mq, (SELECT sum(broken_delta) FROM stock_movements m WHERE m.variant_id = s.variant_id AND m.warehouse_id = s.warehouse_id) AS mb FROM stock s WHERE variant_id = $1 AND warehouse_id = $2', at) as any[];
  const sg = (n: number) => (n > 0 ? `+${n}` : `−${-n}`);
  const row = r.findings.find((f) => f.check === 'stock')!.items![0];
  assert.ok(row.label.endsWith(`) : stock ${num(st.qty)}, mouvements ${num(st.mq)} ; cassé ${num(st.broken)}, mouvements ${num(st.mb)}`), row.label);
  assert.equal(row.detail, `stock moins mouvements : ${sg(num(st.qty) - num(st.mq))} à vendre ; stock moins mouvements : ${sg(num(st.broken) - num(st.mb))} cassé`);
  const [lt] = await db.query('SELECT sum(qty) AS q FROM stock_batches WHERE variant_id = $1 AND warehouse_id = $2', at) as any[];
  const lot = r.findings.find((f) => f.check === 'lots')!.items![0];
  assert.ok(lot.label.endsWith(`) : lots ${num(lt.q)}, stock ${num(st.qty)}`), lot.label);
  assert.equal(lot.detail, '');

  assert.ok(detail('versement', `n° ${h.plus} `).startsWith(`montant ${total('plus') + 100}, total de ses 1 commandes ${total('plus')}, `));
  assert.ok(detail('versement', `n° ${h.minus} `).startsWith(`montant ${total('minus') - 100}, total de ses 1 commandes ${total('minus')}, `));
  assert.match(detail('transfer', 'n° '), /^Caisse principale −1234 ; Banque \+1234 \(annulé\)$/);
  assert.match(detail('shipped', o.less.ref), / : commandé 2, sorti 0, revenu 0$/);
  assert.match(detail('shipped', o.more.ref), / : commandé 2, sorti 5, revenu 0$/);
  assert.match(detail('returned', o.back.ref), / : commandé 2, sorti 2, revenu 0$/);
  assert.match(detail('resent', o.again.ref), / : commandé 2, sorti 2, revenu 2$/);

  assert.match(detail('versement', `n° ${h.plus} `), /, reçu dans : Caisse principale$/);
  assert.match(detail('versement', `n° ${h.minus} `), /, reçu dans : Caisse principale$/);
  // a parcel gone and come back with no movement at all is in both lists, with the same numbers
  await db.query('DELETE FROM stock_movements WHERE order_id = $1', [o.back.id]);
  const both = await reconcileShop(db, { full: true });
  for (const k of ['shipped', 'returned'] as const) {
    assert.match(both.findings.filter((f) => f.check === k).flatMap((f) => f.items!).find((i) => i.label === o.back.ref)!.detail, /sorti 0, revenu 0$/);
  }
  await db.query(`INSERT INTO stock_movements (variant_id, warehouse_id, delta, reason, order_id) VALUES ($1,$2,-2,'shipped',$3)`, [...at, o.back.id]);

  // the stock's « Détail » is the whole difference, with its sign: added to the movements, nothing is left
  const s = r.findings.find((f) => f.check === 'stock')!.items![0].detail;
  const add = (w: string) => Number((s.match(new RegExp(`([+−]\\d+) ${w}`))?.[1] ?? '0').replace('−', '-'));
  await db.query(`INSERT INTO stock_movements (variant_id, warehouse_id, delta, broken_delta, reason) VALUES ($1,$2,$3,$4,'count')`, [...at, add('à vendre'), add('cassé')]);
  assert.deepEqual(await find('stock'), []);

  // (put back: nothing left for the next tests)
  await db.query(`DELETE FROM stock_batches WHERE lot = 'TROP'`);
  await db.query(`UPDATE cash_moves SET cancelled_at = now() WHERE kind = 'transfer'`);
  await db.query('UPDATE cash_handovers SET cancelled_at = now() WHERE id = ANY($1)', [[...Object.values(h), big]]);
  await db.query('UPDATE orders SET cashed = false, handover_id = NULL, shipped_at = NULL, returned_at = NULL, follow_status = NULL WHERE id = ANY($1)', [[...Object.values(o), ...bigOrders].map((x) => num(x.id))]);
  assert.deepEqual(await all(), []);
});

test('months are Algiers months, and only the last ones are looked at', async () => {
  const id = await parcel('delivered');
  const h = await receive([id]);
  await db.query('UPDATE cash_handovers SET cancelled_at = now() WHERE id = $1', [h]);
  // 23:30 UTC on 30 November = 00:30 on 1 December in Algiers
  await db.query(`UPDATE orders SET delivered_at = '2026-11-30T23:30:00Z' WHERE id = $1`, [id]);
  const at = async (now: string, months: number) => (await reconcileShop(db, { now: Date.parse(now), months })).findings.filter((f) => f.check === 'nowhere').map((f) => f.month);
  assert.deepEqual(await at('2026-12-15T12:00:00Z', 1), ['2026-12']);
  assert.deepEqual(await at('2027-01-15T12:00:00Z', 1), []);
  assert.deepEqual(await at('2027-01-15T12:00:00Z', 2), ['2026-12']);
  await db.query('UPDATE cash_handovers SET cancelled_at = NULL WHERE id = $1', [h]);
});

test('read only: the database refuses a write in the check’s own transaction', async () => {
  const seen: string[] = [];
  const spy: Db = {
    query: (s, p) => db.query(s, p),
    tx: (fn) => db.tx((tx) => fn({ query: async (s: string, p?: unknown[]) => {
      seen.push(s);
      if (seen.length === 2) await assert.rejects(tx.query('SAVEPOINT x').then(() => tx.query('UPDATE stock SET qty = 0')), /read-only/).then(() => tx.query('ROLLBACK TO x'));
      return tx.query(s, p);
    }, tx: tx.tx } as Db)),
  };
  await reconcileShop(spy);
  assert.equal(seen[0], 'SET TRANSACTION READ ONLY');
  assert.ok(seen.length > 5);
});

test('the Doctor’s line: never red, the newest first, old or missing nights said', () => {
  const now = Date.parse('2026-12-23T08:00:00Z');
  const f = { shop: 'Maison Sara', n: 7, refs: ['PX1', 'PX2', 'PX3', 'PX4', 'PX5'] };
  const rep = { at: now - 3_600_000, shops: 2, failed: [], findings: [{ ...f, check: 'nowhere' as const, month: '2026-10', gap: 900 }, { ...f, check: 'shipped' as const, month: '2026-11', gap: 3 }] };
  assert.equal(reconcileItem(null, now).id, 'reconcileWaiting');
  assert.deepEqual(reconcileItem({ ...rep, findings: [] }, now), { id: 'reconcile', level: 'ok', area: 'data', params: { shops: 2 } });
  const i = reconcileItem(rep, now);
  assert.deepEqual([i.level, i.params], ['warn', { count: 14, shops: 1 }]);
  assert.deepEqual(i.list, [
    { label: 'Maison Sara · 11/2026 · colis partis sans la bonne sortie de stock (7) : PX1, PX2, PX3, PX4, PX5…', n: 3, unit: 'n' },
    { label: 'Maison Sara · 10/2026 · encaissées mais dans aucun versement (7) : PX1, PX2, PX3, PX4, PX5…', n: 900, unit: 'da' },
  ]);
  assert.equal(reconcileItem({ ...rep, findings: [], failed: ['Autre'] }, now).level, 'warn', 'a shop not read is never « all right »');
  assert.deepEqual([reconcileItem(rep, now + RECONCILE_STALE_MS).id, reconcileItem(rep, now + RECONCILE_STALE_MS).level], ['reconcileOld', 'warn']);
  assert.deepEqual(reconcileFrom(JSON.parse(JSON.stringify(rep))), rep);
  for (const x of [null, 3, {}, { at: 'x' }]) assert.equal(reconcileFrom(x), null);
});

test('shared tables (the live server): each shop is compared with its own rows only', async () => {
  const { PGlite } = await import('@electric-sql/pglite');
  const pg = new PGlite();
  try {
    const t = pgliteTenancy(pg as any);
    await migrate(t.shop('public'), (sql) => t.exec('public', sql));
    await seedBase(t.shop('public'), { email: 'a@reconcile.test', password: 'motdepasse-a-1', name: 'A' });
    await migrateAll(t);
    const b = await provisionShop(t, { name: 'Boutique B', kind: 'store', planId: null, trialDays: 30, owner: { name: 'B', email: 'b@reconcile.test' }, password: 'motdepasse-b-1', verified: true });
    const [A, B] = [t.shop('public'), t.shop(b.schema)];
    for (const [shop, extra] of [[A, 0], [B, 3]] as const) {
      const wh = num((await shop.query(`INSERT INTO warehouses (name, wilaya_id, active) VALUES ('Rapprochement', 16, true) RETURNING id`))[0].id);
      const pid = num((await shop.query(`INSERT INTO products (name, sku, price) VALUES ('Robe', 'RAPPROCHE', 2000) RETURNING id`))[0].id);
      const vid = num((await shop.query(`INSERT INTO product_variants (product_id, title, sku) VALUES ($1, 'Rouge', 'RAPPROCHE-1') RETURNING id`, [pid]))[0].id);
      await shop.query('INSERT INTO stock (variant_id, warehouse_id, qty) VALUES ($1,$2,$3)', [vid, wh, 5 + extra]);
      await shop.query(`INSERT INTO stock_movements (variant_id, warehouse_id, delta, reason) VALUES ($1,$2,5,'entry')`, [vid, wh]);
    }
    assert.deepEqual((await reconcileShop(A)).findings, []);
    assert.deepEqual((await reconcileShop(B)).findings, [{ check: 'stock', month: null, n: 1, gap: 3, refs: ['Robe Rouge (Rapprochement) : stock 8, mouvements 5'] }]);
  } finally {
    await pg.close();
  }
});
