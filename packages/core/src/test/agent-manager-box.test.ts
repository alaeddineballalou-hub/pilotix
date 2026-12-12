// The agent manager's box is his pay (the owner, 11 Dec 2026: « lets fix this for once so the logic when we put somone
// as agent manager the order must go to him fisrt and then go to his agent we can deasagn it any time once is confimed
// or after that we cant he get paid on all orders that he is agent manager on it on supervieur plan or any polan linked
// to the post when he assign order to himself to confim he get paid as the post confimation same for suivi »; his
// choices: « Both plans », « Admin only », « Alert treated », « From 1 Dec »):
//  - from 1 Dec 2026 the Superviseur plan pays every delivered order in his box (Confirmation, or a saved alert in his
//    Suivi box), once per order, his own work too (his Confirmation / Suivi plans pay it as well); before: his team's;
//  - once confirmed (an alert: once treated), only the administrator changes the agent manager or the agent;
//  - the December orders with an empty box get, once, the chef they show.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DEFAULT_MANAGEMENT_PLAN } from '@pilotix/shared';
import { call, Ctx, login, migrate, migrateAll, pgliteTenancy, seedBase, shopCtx, shopStatus, Tenancy } from '../index';
import { confirmSignup, loadShop, startSignup } from '../platform';
import { getSetting } from '../settings';
import { fillOldBoxes } from '../modules/ordermanagers';
import { takeBackDelivery } from '../modules/pay';
import { writeSwap } from '../modules/swapwrite';

const PW = 'Agent-Password-1';
let phoneN = 900;
const tph = () => `078${String(++phoneN).padStart(7, '0')}`;
const H = 3_600_000;
/** a moment in Algeria (UTC+1) */
const alg = (d: string) => Date.parse(`${d}+01:00`);
const iso = (t: number) => new Date(t).toISOString();

async function as(t: Tenancy, shopId: number, email: string): Promise<Ctx> {
  const s = (await loadShop(t, { id: shopId }))!;
  const db = t.shop(s.schema);
  return { db, session: await login(db, email, PW), now: () => Date.now(), emit: () => {}, shop: shopCtx(s, shopStatus(s, Date.now(), 3)), t };
}

/** a store: its admin, Moh (chef of Samira and Nadia), Kamel (another chef), Xavier (in no team) */
async function store(tag: string) {
  const { PGlite } = await import('@electric-sql/pglite');
  const t = pgliteTenancy(new PGlite() as any);
  await migrate(t.shop('public'), (sql) => t.exec('public', sql));
  await seedBase(t.shop('public'), { email: 'owner@boutique.dz', password: 'Owner-Password-1', name: 'Amine' });
  await migrateAll(t);
  const mail: any = await startSignup(t, { name: 'Boss', email: `boss@${tag}.dz`, phone: tph(), password: PW, storeName: `Store ${tag}`, language: 'fr', terms: true }, null);
  const shopId = ((await confirmSignup(t, mail.token)) as any).shop.id as number;
  const boss = await as(t, shopId, `boss@${tag}.dz`);
  const db = boss.db;
  const pid = Number((await db.query(`INSERT INTO products (name, sku, price) VALUES ('Lampe', 'LAMPE', 5000) RETURNING id`))[0].id);
  const person = async (name: string, email: string, roles: string[]) => Number(((await call('users.create', boss, { name, email, phone: tph(), password: PW, roles })) as any).id);
  const M = await person('Moh', `m@${tag}.dz`, ['agent_manager']);
  const K = await person('Kamel', `k@${tag}.dz`, ['agent_manager']);
  const S = await person('Samira', `s@${tag}.dz`, ['confirmation', 'suivi']);
  const N = await person('Nadia', `n@${tag}.dz`, ['confirmation', 'suivi']);
  const X = await person('Xavier', `x@${tag}.dz`, ['confirmation', 'suivi']);
  await call('teams.place', boss, { id: M, boss: null, people: [S, N] });
  await call('teams.place', boss, { id: K, boss: null, people: [] });
  let n = 0;
  /** an order made at `made`, then set as given (the columns written straight: the history is the test's own) */
  const order = async (made: number, set: Record<string, unknown> = {}) => {
    const id = Number(((await call('orders.create', boss, { customerName: `C${++n}`, phone: `0665${String(n).padStart(6, '0')}`, wilayaId: 16, commune: 'Kouba', address: 'Rue', items: [{ productId: pid, variantId: null, qty: 1 }] })) as any).id);
    const cols = { agent_id: null, conf_manager_id: null, follow_agent_id: null, follow_manager_id: null, ...set, created_at: iso(made) };
    const keys = Object.keys(cols);
    await db.query(`UPDATE orders SET ${keys.map((k, i) => `${k} = $${i + 2}`).join(', ')} WHERE id = $1`, [id, ...keys.map((k) => (cols as any)[k])]);
    return id;
  };
  /** its alert at `at`, then « Relivrer » by `by` an hour later */
  const savedBy = async (id: number, at: number, by: number) => {
    await db.query("INSERT INTO order_events (order_id, at, kind, to_value) VALUES ($1, $2, 'follow_status', 'alert')", [id, iso(at)]);
    await db.query("INSERT INTO order_events (order_id, at, user_id, kind, from_value, to_value) VALUES ($1, $2, $3, 'follow_status', 'alert', 'shipped')", [id, iso(at + H), by]);
  };
  const delivered = async (id: number, at: number) => {
    await db.query("UPDATE orders SET conf_status = 'confirmed', confirmed_at = COALESCE(confirmed_at, $2), shipped_at = COALESCE(shipped_at, $2), follow_status = 'delivered', delivered_at = $3 WHERE id = $1", [id, iso(at - 48 * H), iso(at)]);
    await db.query("INSERT INTO order_events (order_id, at, kind, to_value) VALUES ($1, $2, 'follow_status', 'delivered')", [id, iso(at)]);
  };
  const box = async (id: number) => {
    const r = (await db.query('SELECT agent_id, conf_manager_id, follow_agent_id, follow_manager_id FROM orders WHERE id = $1', [id]))[0];
    const v = (x: unknown) => (x == null ? null : Number(x));
    return { agent: v(r.agent_id), manager: v(r.conf_manager_id), fagent: v(r.follow_agent_id), fmanager: v(r.follow_manager_id) };
  };
  return { t, shopId, boss, db, M, K, S, N, X, order, savedBy, delivered, box };
}

test('once confirmed, only the administrator changes the agent manager or the agent; an alert once treated, the same', async () => {
  const { t, shopId, boss, db, M, S, N, order, box } = await store('lock');
  const moh = await as(t, shopId, 'm@lock.dz');
  const now = Date.now();
  // still to call: Moh gives it to Nadia, takes it back into his box, gives it again
  const open = await order(now - H, { agent_id: S, conf_manager_id: M });
  await call('orders.assignAgent', moh, { ids: [open], agentId: N });
  assert.deepEqual((await box(open)).agent, N);
  // confirmed: Moh can no longer move it, nor empty its box
  const done = await order(now - H, { agent_id: S, conf_manager_id: M, conf_status: 'confirmed', confirmed_at: iso(now - H / 2) });
  await assert.rejects(call('orders.assignAgent', moh, { ids: [done], agentId: N }), /déjà confirmée : seul l’administrateur change son agent/);
  await assert.rejects(call('orders.assignAgent', moh, { ids: [done], agentId: null }), /déjà confirmée/);
  await assert.rejects(call('orders.assignManager', moh, { ids: [done], managerId: null }), /déjà confirmée : seul l’administrateur change son agent manager/);
  assert.deepEqual(await box(done), { agent: S, manager: M, fagent: null, fmanager: null });
  // waiting for stock is confirmed too
  await db.query("UPDATE orders SET conf_status = 'no_stock' WHERE id = $1", [done]);
  await assert.rejects(call('orders.assignAgent', moh, { ids: [done], agentId: N }), /déjà confirmée/);
  // the administrator may fix it
  await call('orders.assignAgent', boss, { ids: [done], agentId: N });
  assert.equal((await box(done)).agent, N);

  // Suivi: an open alert moves; once « Relivrer » took it back on the road, only the administrator moves it
  const alert = await order(now - 5 * H, { conf_status: 'confirmed', follow_status: 'alert', follow_agent_id: S, follow_manager_id: M, shipped_at: iso(now - 4 * H) });
  await db.query("INSERT INTO order_events (order_id, at, kind, to_value) VALUES ($1, $2, 'follow_status', 'alert')", [alert, iso(now - 3 * H)]);
  await call('suivi.assign', moh, { ids: [alert], agentId: N });
  assert.equal((await box(alert)).fagent, N);
  await db.query("INSERT INTO order_events (order_id, at, user_id, kind, from_value, to_value) VALUES ($1, $2, $3, 'follow_status', 'alert', 'out_for_delivery')", [alert, iso(now - 2 * H), N]);
  await db.query("UPDATE orders SET follow_status = 'out_for_delivery' WHERE id = $1", [alert]);
  await assert.rejects(call('suivi.assign', moh, { ids: [alert], agentId: S }), /alerte est déjà traitée, seul l’administrateur change son agent suivi/);
  await assert.rejects(call('suivi.assignManager', moh, { ids: [alert], managerId: null }), /alerte est déjà traitée, seul l’administrateur change son agent manager/);
  assert.deepEqual(await box(alert), { agent: null, manager: null, fagent: N, fmanager: M });
  // a new alert on it: open again
  await db.query("INSERT INTO order_events (order_id, at, kind, to_value) VALUES ($1, $2, 'follow_status', 'alert')", [alert, iso(now - H)]);
  await db.query("UPDATE orders SET follow_status = 'alert' WHERE id = $1", [alert]);
  await call('suivi.assign', moh, { ids: [alert], agentId: S });
  assert.equal((await box(alert)).fagent, S);
  // the company's own move out of « alert » is no treatment by the team
  await db.query("INSERT INTO order_events (order_id, at, kind, from_value, to_value) VALUES ($1, $2, 'follow_status', 'alert', 'out_for_delivery')", [alert, iso(now - H / 2)]);
  await db.query("UPDATE orders SET follow_status = 'out_for_delivery' WHERE id = $1", [alert]);
  await call('suivi.assign', moh, { ids: [alert], agentId: N });
  assert.equal((await box(alert)).fagent, N);
});

test('the box is fixed at the lock: the December orders already confirmed (saved) once, the others when confirmed (treated)', async () => {
  const { t, shopId, boss, db, M, K, S, X, order, savedBy, delivered, box } = await store('fill');
  const dec = (d: number) => alg(`2026-12-0${d}T10:00:00`);
  const nov = (d: number) => alg(`2026-11-${d}T10:00:00`);
  // Confirmation: only the orders past their confirmation, that can still pay by the box — confirmed from 1 Dec (the
  // plan and the rule of the day it was confirmed, choice 2 of 11 Dec 2026)
  const f1 = await order(dec(3), { agent_id: S, conf_status: 'confirmed', confirmed_at: iso(dec(3) + H) });
  const f2 = await order(nov(20), { agent_id: S });
  await delivered(f2, nov(25));
  const f3 = await order(nov(28), { agent_id: S });
  await delivered(f3, dec(2));
  const f4 = await order(dec(4), { agent_id: M, conf_status: 'new' });
  const f5 = await order(dec(4), { agent_id: M, conf_status: 'confirmed', confirmed_at: iso(dec(4) + H) });
  const f6 = await order(dec(4), { agent_id: X, conf_status: 'confirmed', confirmed_at: iso(dec(4) + H) });
  const f7 = await order(nov(25), { agent_id: S, conf_status: 'confirmed', confirmed_at: iso(nov(26)), shipped_at: iso(nov(27)), follow_status: 'shipped' });
  const f8 = await order(dec(5), { agent_id: S, conf_manager_id: K, conf_status: 'confirmed', confirmed_at: iso(dec(5) + H) });
  const f9 = await order(nov(20), { agent_id: S, conf_status: 'postponed' });
  const f10 = await order(nov(30) + 12 * H, { agent_id: S, conf_status: 'confirmed', confirmed_at: iso(dec(1)), shipped_at: iso(dec(2)), follow_status: 'shipped' });
  assert.equal(await fillOldBoxes(boss, 'conf'), 3);
  assert.equal((await box(f1)).manager, M, 'December: its agent’s chef');
  assert.equal((await box(f2)).manager, null, 'November, paid in November: never touched');
  assert.equal((await box(f3)).manager, null, 'confirmed in November (30 Nov), delivered in December: November’s rule, never touched');
  assert.deepEqual(await box(f4), { agent: M, manager: null, fagent: null, fmanager: null }, 'still to call: nothing written (it waits « à donner »)');
  assert.deepEqual(await box(f5), { agent: M, manager: M, fagent: null, fmanager: null }, 'the chef confirmed it himself: his');
  assert.equal((await box(f6)).manager, null, 'an agent in no team: nobody');
  assert.equal((await box(f7)).manager, null, 'confirmed in November, still on its way: November’s rule, never touched');
  assert.equal((await box(f8)).manager, K, 'a box already given stays');
  assert.equal((await box(f9)).manager, null, 'still to call: the Affectation works as before');
  assert.equal((await box(f10)).manager, M, 'made on 30 Nov at night, confirmed on 1 Dec: December’s rule, its chef');
  // traced, one line each, by Pilotix
  const lines = await db.query(`SELECT order_id, user_id, note FROM order_events WHERE data->>'boxFill' = 'conf' ORDER BY order_id`);
  assert.deepEqual(lines.map((l: any) => Number(l.order_id)), [f1, f5, f10]);
  assert.ok(lines.every((l: any) => l.user_id === null && /Agent manager : Moh — mis par Pilotix/.test(l.note)));
  // once
  assert.equal(await fillOldBoxes(boss, 'conf'), 0);
  const s = (await getSetting(db, 'managerBoxFilled')).conf;
  assert.equal(s?.n, 3);
  assert.ok(s?.at);
  // f9 confirmed now by Samira: Moh goes into its box at that moment
  const samira = await as(t, shopId, 's@fill.dz');
  await call('orders.setConf', samira, { ids: [f9], status: 'confirmed' });
  assert.deepEqual(await box(f9), { agent: S, manager: M, fagent: null, fmanager: null });

  // Suivi: the saved alerts (« Relivrer »), by the alert's agent, else the one who saved it
  const g1 = await order(dec(3), { agent_id: X, conf_status: 'confirmed', follow_agent_id: S });
  await delivered(g1, dec(6));
  const g2 = await order(dec(3), { agent_id: X, conf_status: 'confirmed' });
  await savedBy(g2, dec(5), S);
  await delivered(g2, dec(6));
  const g3 = await order(dec(3), { agent_id: X, conf_status: 'confirmed', confirmed_at: iso(dec(3)), shipped_at: iso(dec(4)), follow_status: 'alert', follow_agent_id: S });
  await db.query("INSERT INTO order_events (order_id, at, kind, to_value) VALUES ($1, $2, 'follow_status', 'alert')", [g3, iso(dec(5))]);
  assert.equal(await fillOldBoxes(boss, 'follow'), 1);
  assert.equal((await box(g1)).fmanager, null, 'never an alert: nothing to pay a manager on');
  assert.equal((await box(g2)).fmanager, M, 'saved by Samira: her chef');
  assert.equal((await box(g3)).fmanager, null, 'an alert still open: nothing written');
  // g3 treated now: Samira's chef goes into its Suivi box
  await call('orders.setFollow', boss, { ids: [g3], status: 'out_for_delivery' });
  assert.equal((await box(g3)).fmanager, M);
  // a swap saves B: it takes A's parcel, its suivi agent and its Suivi agent manager when it has none
  const a2 = await order(dec(3), { agent_id: S, conf_manager_id: M, conf_status: 'confirmed', confirmed_at: iso(dec(3)), shipped_at: iso(dec(4)), follow_status: 'returning', follow_agent_id: S, follow_manager_id: M });
  const b2 = await order(dec(4), { agent_id: X, conf_status: 'confirmed', confirmed_at: iso(dec(4)), follow_status: 'to_prepare' });
  await db.tx(async (tx) => {
    const A = (await tx.query('SELECT * FROM orders WHERE id = $1 FOR UPDATE', [a2]))[0];
    const B = (await tx.query('SELECT * FROM orders WHERE id = $1 FOR UPDATE', [b2]))[0];
    await writeSwap(tx, A, B, { me: S, sent: null, how: '', swapFee: 0, sameWilaya: true, nowIso: iso(Date.now()) });
  });
  assert.deepEqual(await box(b2), { agent: X, manager: null, fagent: S, fmanager: M });
});

test('from 1 Dec the Superviseur is paid on the orders in his box (his own too); before, his team\'s', async () => {
  const { boss, db, M, K, S, X, order, savedBy, delivered } = await store('pay');
  const plan = async (task: string, rate: number) => {
    const config = { ...DEFAULT_MANAGEMENT_PLAN, agentTask: task, method: 'fixed', rate, trigger: 'delivered', monthly: 0, upsell: { enabled: false, method: 'qty', rate: 0, trigger: 'delivered', ruleVersion: 2 } };
    const id = Number((await db.query(`INSERT INTO management_payment_plans (kind, name, configuration) VALUES ('agent', $1, $2) RETURNING id`, [`${task} ${rate}`, JSON.stringify(config)]))[0].id);
    await db.query('INSERT INTO pay_plan_terms (profile_id, task, plan_id, name, configuration, effective_at) VALUES ($1,$2,$3,$4,$5,$6)', [M, task, id, `${task} ${rate}`, JSON.stringify(config), iso(alg('2026-11-01T00:00:00'))]);
  };
  await plan('superviseur', 30);
  await plan('confirmation', 100);
  await plan('suivi', 60);
  const dec = (d: number) => alg(`2026-12-0${d}T12:00:00`);
  const name = new Map<string, string>();
  const make = async (label: string, made: number, set: Record<string, unknown>) => {
    const id = await order(made, set);
    name.set(String((await db.query('SELECT ref FROM orders WHERE id = $1', [id]))[0].ref), label);
    return id;
  };
  const p1 = await make('p1', dec(1), { agent_id: S, conf_manager_id: M });
  const p2 = await make('p2', dec(1), { agent_id: S, conf_manager_id: K });
  const p3 = await make('p3', dec(1), { agent_id: M, conf_manager_id: M });
  const p4 = await make('p4', dec(1), { agent_id: M });
  const p5 = await make('p5', dec(1), { agent_id: S });
  const p6 = await make('p6', alg('2026-11-15T12:00:00'), { agent_id: S });
  const p7 = await make('p7', alg('2026-11-15T12:00:00'), { agent_id: M });
  const p8 = await make('p8', dec(1), { agent_id: X, follow_manager_id: M });
  const p9 = await make('p9', dec(1), { agent_id: S, conf_manager_id: M, follow_manager_id: M });
  const p10 = await make('p10', dec(1), { agent_id: X });
  for (const id of [p1, p2, p3]) await delivered(id, dec(5));
  for (const id of [p4, p5]) await delivered(id, dec(6));
  for (const id of [p6, p7]) await delivered(id, alg('2026-11-20T12:00:00'));
  await savedBy(p8, dec(6), S);
  await savedBy(p9, dec(6), S);
  await savedBy(p10, dec(7), M);
  for (const id of [p8, p9]) await delivered(id, dec(7));
  await delivered(p10, dec(8));
  const r: any = await call('pay.rows', boss, { personId: M, from: iso(alg('2026-11-01T00:00:00')), to: iso(alg('2026-12-31T00:00:00')) });
  const got = (r.rows ?? r).filter((x: any) => x.kind === 'order').map((x: any) => `${x.task} ${name.get(x.ref)} ${x.amount}`).sort();
  assert.deepEqual(got, [
    // his own confirmations (his Confirmation plan, before and after 1 Dec)
    'confirmation p3 100',
    'confirmation p4 100',
    'confirmation p7 100',
    // his Suivi plan, for the alert he saved
    'suivi p10 60',
    // the Superviseur: p1, p9 (once, though confirmed and saved) and p8 in his boxes; p3 and p4 his own (an empty box
    // that he did himself); p10 an alert he saved himself; before 1 Dec, p6 of his team — never p2 (Kamel's box), p5 (his
    // team's, but nobody in its box), p7 (his own, before 1 Dec)
    'superviseur p1 30',
    'superviseur p10 30',
    'superviseur p3 30',
    'superviseur p4 30',
    'superviseur p6 30',
    'superviseur p8 30',
    'superviseur p9 30',
  ]);
});

test('a delivered order is paid by the plan of the day it was confirmed, in the month it was delivered (choice 2)', async () => {
  // the owner, 11 Dec 2026: « when we do plan of confirmation we always count using date de creation but when payslip
  // count per month the order that has dleivred on that month », then, out of creation · confirmation · delivery day: « 2 »;
  // 12 Dec 2026, confirmed before the person's first plan and delivered after it: « Pay with first plan »
  const { t, shopId, boss, db, M, S, N, order, savedBy, delivered } = await store('day');
  const at = (d: string) => alg(`2026-${d}`);
  /** a plan of `who` for `task` from `from` (rate null: his plan stops then) */
  const term = async (who: number, task: string, from: number, rate: number | null, upsell = false) => {
    if (rate === null) {
      await db.query('INSERT INTO pay_plan_terms (profile_id, task, plan_id, name, configuration, effective_at) VALUES ($1, $2, NULL, $3, NULL, $4)', [who, task, 'stop', iso(from)]);
      return;
    }
    const config = { ...DEFAULT_MANAGEMENT_PLAN, agentTask: task, method: 'fixed', rate, trigger: 'delivered', monthly: 0, upsell: { enabled: upsell, method: 'qty', rate: 0, trigger: 'delivered', ruleVersion: 2 } };
    const id = Number((await db.query(`INSERT INTO management_payment_plans (kind, name, configuration) VALUES ('agent', $1, $2) RETURNING id`, [`${task} ${rate}`, JSON.stringify(config)]))[0].id);
    await db.query('INSERT INTO pay_plan_terms (profile_id, task, plan_id, name, configuration, effective_at) VALUES ($1, $2, $3, $4, $5, $6)', [who, task, id, `${task} ${rate}`, JSON.stringify(config), iso(from)]);
  };
  // Samira: 100 DA from November, 200 DA from 5 Dec, and she leaves on 8 Dec; Nadia: her first plan, 150 DA from 1 Dec;
  // Moh: Superviseur 30 DA from 1 Dec only (his first)
  await term(S, 'confirmation', at('11-01T00:00:00'), 100, true);
  await term(S, 'confirmation', at('12-05T00:00:00'), 200, true);
  await term(S, 'confirmation', at('12-08T00:00:00'), null);
  await term(N, 'confirmation', at('12-01T00:00:00'), 150);
  await term(M, 'superviseur', at('12-01T00:00:00'), 30);
  const name = new Map<string, string>();
  const make = async (label: string, made: string, confirmed: string, set: Record<string, unknown> = {}) => {
    const id = await order(at(made), { agent_id: S, conf_manager_id: M, conf_status: 'confirmed', confirmed_at: iso(at(confirmed)), ...set });
    name.set(String((await db.query('SELECT ref FROM orders WHERE id = $1', [id]))[0].ref), label);
    return id;
  };
  const q1 = await make('q1', '12-02T12:00:00', '12-03T12:00:00');
  await make('q2', '11-28T12:00:00', '11-29T12:00:00').then((id) => delivered(id, at('12-02T12:00:00')));
  await make('q3', '11-30T22:00:00', '12-01T10:00:00').then((id) => delivered(id, at('12-04T12:00:00')));
  const q4 = await make('q4', '12-06T12:00:00', '12-07T12:00:00');
  const q5 = await make('q5', '12-05T12:00:00', '12-06T12:00:00');
  const q6 = await make('q6', '11-28T12:00:00', '11-29T12:00:00', { follow_manager_id: M });
  await make('q7', '11-28T12:00:00', '11-29T12:00:00', { agent_id: N }).then((id) => delivered(id, at('12-03T12:00:00')));
  await make('q9', '12-08T10:00:00', '12-08T12:00:00').then((id) => delivered(id, at('12-09T18:00:00')));
  // q5: the customer first asked 1 piece, 2 are delivered (one upsold)
  await db.query(
    `UPDATE orders SET orig_items = (SELECT jsonb_agg(jsonb_build_object('productId', i.product_id, 'variantId', i.variant_id, 'qty', i.qty, 'unitPrice', i.unit_price)) FROM order_items i WHERE i.order_id = orders.id), upsell_value = 5000 WHERE id = $1`,
    [q5],
  );
  await db.query('UPDATE order_items SET qty = 2 WHERE order_id = $1', [q5]);
  await savedBy(q6, at('12-03T12:00:00'), S);
  await delivered(q6, at('12-05T12:00:00'));
  await delivered(q1, at('12-06T12:00:00'));
  await delivered(q5, at('12-07T12:00:00'));
  await delivered(q4, at('12-09T12:00:00'));
  const rows = async (who: number, from: number, to: number) => {
    const r: any = await call('pay.rows', boss, { personId: who, from: iso(from), to: iso(to) });
    return (r.rows ?? r).filter((x: any) => x.kind !== 'salary').map((x: any) => `${x.kind === 'correction' ? 'back ' : ''}${x.task} ${name.get(x.ref)} ${x.base}+${x.upsell}`).sort();
  };
  const DEC = [at('12-01T00:00:00'), alg('2027-01-01T00:00:00')] as const;
  assert.deepEqual(await rows(S, ...DEC), [
    'confirmation q1 100+0', // confirmed on 3 Dec under 100 — not the 200 of its delivery day
    'confirmation q2 100+0',
    'confirmation q3 100+0',
    'confirmation q4 200+0', // confirmed on 7 Dec, delivered after she left: still hers, in December
    'confirmation q5 200+200', // its extra piece, at the plan of 6 Dec
    'confirmation q6 100+0',
  ]); // never q9: confirmed on 8 Dec, after she left
  assert.deepEqual(await rows(N, ...DEC), ['confirmation q7 150+0'], 'confirmed on 29 Nov, before her first plan, delivered under it: her first plan');
  assert.deepEqual(await rows(M, ...DEC), [
    'superviseur q1 30+0',
    'superviseur q2 30+0', // confirmed by his team on 29 Nov, before his first plan, delivered under it: his first plan
    'superviseur q3 30+0', // made on 30 Nov at night, confirmed on 1 Dec: his plan
    'superviseur q4 30+0',
    'superviseur q5 30+0',
    'superviseur q6 30+0', // the same, saved by his team too: once
    'superviseur q7 30+0',
    'superviseur q9 30+0', // in his box, confirmed under his plan (Samira was gone, he was not)
  ]);

  // the month table: the upsell's money and its pieces, each order once in the total
  const month: any = await call('pay.month', boss, { month: '2026-12' });
  const row = (id: number) => month.people.find((p: any) => p.id === id);
  assert.deepEqual([row(S).confirmation, row(S).upsell, row(S).upsells], [1000, 200, 1]);
  assert.deepEqual([row(M).equipe, row(M).upsell, row(M).upsells], [240, 0, 0], 'his plan pays no upsell: neither money nor pieces');
  assert.deepEqual([month.totals.upsell, month.totals.upsells], [200, 1]);
  // its three tables (the owner, 12 Dec 2026, choice 3): the upsell apart from what it was earned on, the orders of each
  // job, the jobs, the team he leads
  assert.deepEqual([row(S).confirmationUp, row(S).ordersConf, row(S).jobs], [200, 6, ['confirmation']]);
  assert.deepEqual([row(M).equipeUp, row(M).ordersEquipe, row(M).jobs, row(M).lead, row(M).agents], [0, 8, ['superviseur'], true, 2]);
  // a name pressed: his payslip says the same total, each line with its price step
  const slipM: any = await call('pay.slip', boss, { month: '2026-12', personId: M });
  assert.equal(slipM.rows.reduce((n: number, r: any) => n + r.amount, 0), row(M).total);
  assert.deepEqual([slipM.person.name, slipM.person.lead, slipM.person.agents], ['Moh', true, 2]);
  assert.ok(slipM.rows.filter((r: any) => r.kind === 'order').every((r: any) => 'stepFrom' in r && 'stepTo' in r));
  const slipS: any = await call('pay.slip', boss, { month: '2026-12', personId: S });
  assert.equal(slipS.rows.reduce((n: number, r: any) => n + r.amount, 0), row(S).total);
  // an agent reads no payslip, his own neither (it is the pay managers'; his own pay is in Ma caisse)
  await assert.rejects(call('pay.slip', await as(t, shopId, 's@day.dz'), { month: '2026-12', personId: S }));
  // …but her own payslip is in « Mes gains » (the owner, 12 Dec 2026: « build this as well for gain so each one see its
  // gain with details »): the very slip the admin opens on her name — the same rows, the same total — and only hers
  const mineS: any = await call('pay.mySlip', await as(t, shopId, 's@day.dz'), { month: '2026-12' });
  assert.deepEqual([mineS.person.id, mineS.rows, mineS.rows.reduce((n: number, r: any) => n + r.amount, 0)], [S, slipS.rows, row(S).total]);
  const monthsS = mineS.months.map((m: any) => m.month);
  assert.ok(monthsS.includes('2026-12') && monthsS.includes('2026-11') && !monthsS.includes('2026-10'), 'from the month of her first plan');
  const mineM: any = await call('pay.mySlip', await as(t, shopId, 'm@day.dz'), { month: '2026-12' });
  assert.deepEqual([mineM.rows, mineM.person.lead], [slipM.rows, true]);
  // (no month: this one)
  assert.equal((await call('pay.mySlip', await as(t, shopId, 'm@day.dz'), {}) as any).month, new Date(Date.now() + 3_600_000).toISOString().slice(0, 7));
  // each month says whether it is paid (the owner, 12 Dec 2026: « filter for all to see per month and if its paid or
  // not »): November, nothing earned and nothing paid; December, not paid yet (or still running)
  assert.equal(mineS.months.find((m: any) => m.month === '2026-11')?.status, 'nothing');
  assert.ok(['unpaid', 'running'].includes(mineS.pay.status), mineS.pay.status);
  assert.equal(slipS.pay.status, mineS.pay.status, 'the admin reads the same');

  // q1 comes back in January, after December was paid: taken back as it was paid (the plan of its confirmation day)
  await db.query(
    "INSERT INTO pay_payments (profile_id, kind, period_from, period_to, amount, caisse, paid_at, status) VALUES ($1, 'pay', $2, $3, 1000, 'main', $4, 'received')",
    [S, iso(DEC[0]), iso(DEC[1]), iso(alg('2027-01-01T10:00:00'))],
  );
  // …now December is paid: on which day, and she said she received it
  const paidS: any = await call('pay.mySlip', await as(t, shopId, 's@day.dz'), { month: '2026-12' });
  assert.deepEqual([paidS.pay.status, paidS.pay.periods[0].paidAt, paidS.pay.periods[0].answer, paidS.pay.periods[0].caisse], ['paid', iso(alg('2027-01-01T10:00:00')), 'received', 'Caisse principale']);
  assert.equal(paidS.months.find((m: any) => m.month === '2026-12')?.status, 'paid');
  await takeBackDelivery(db, q1, iso(alg('2027-01-02T10:00:00')));
  await db.query("UPDATE orders SET follow_status = 'returned' WHERE id = $1", [q1]);
  assert.deepEqual(await rows(S, alg('2027-01-01T00:00:00'), alg('2027-02-01T00:00:00')), ['back confirmation q1 -100+0']);
});
