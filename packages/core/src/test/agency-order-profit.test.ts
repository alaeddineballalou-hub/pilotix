// Paie et tarifs › Prix vendeurs (owner, 18 Dec 2026: « in agency account in pai and tarif we should see the profit »):
// what one delivered order leaves the agency, price step by price step — the seller's price − what each job is paid on
// it, his « Plan de paie » sheet's LEFT column. The same formula as the bill and the pay (planFee), so an order really
// delivered leaves in the Caisse what its step says. The agency's admin only, as the Caisse.
import test from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_MANAGEMENT_PLAN, type ManagementPlanConfig, NO_AGENCY_PRICES, orderProfitSteps } from '@pilotix/shared';
import { call, Ctx, login, migrate, migrateAll, pgliteTenancy, provisionShop, seedBase, shopCtx, shopStatus } from '../index';

const PW = 'Agency-Owner-Password-123';
const base: ManagementPlanConfig = { ...structuredClone(DEFAULT_MANAGEMENT_PLAN), trigger: 'delivered' };
const fixed = (rate: number): ManagementPlanConfig => ({ ...base, method: 'fixed', rate });
/** steps(2000, 10, 5000, 20, 30): 10 up to 2 000, 20 up to 5 000, 30 above */
const steps = (...x: number[]): ManagementPlanConfig => {
  const ranges: NonNullable<ManagementPlanConfig['ranges']> = [];
  for (let i = 0, from = 0; i < x.length; i += 2) {
    const last = i === x.length - 1;
    ranges.push({ from, to: last ? null : x[i], amount: last ? x[i] : x[i + 1] });
    from = x[i] + 1;
  }
  return { ...base, method: 'tier', ranges };
};
const one = (n: number) => ({ min: n, max: n });

test('price − fees = profit, step by step, whatever each plan’s own steps', () => {
  // the seller pays by 3 steps, confirmation by the same 3, suivi by 2, the superviseur the same for all
  const s = orderProfitSteps(steps(2000, 110, 5000, 170, 260), [[steps(2000, 50, 5000, 70, 90)], [steps(2000, 5, 15)], [fixed(12)]]);
  assert.deepEqual(s, [
    { from: 0, to: 2000, price: one(110), fees: [one(50), one(5), one(12)], profit: one(43) },
    { from: 2001, to: 5000, price: one(170), fees: [one(70), one(15), one(12)], profit: one(73) },
    { from: 5001, to: null, price: one(260), fees: [one(90), one(15), one(12)], profit: one(143) },
  ]);
});

test('steps that do not start together are cut where any of them changes; equal neighbours are one', () => {
  const s = orderProfitSteps(steps(3000, 100, 200), [[steps(1000, 40, 6000, 60, 60)]]);
  assert.deepEqual(
    s.map((x) => [x.from, x.to, x.price.min, x.fees[0].min, x.profit.min]),
    [
      [0, 1000, 100, 40, 60],
      [1001, 3000, 100, 60, 40],
      [3001, null, 200, 60, 140],
    ],
  );
  // flat everywhere: one line; a price under the fees is a loss, never hidden
  assert.deepEqual(orderProfitSteps(fixed(180), [[fixed(120)], [fixed(60)], [fixed(30)]]), [{ from: 0, to: null, price: one(180), fees: [one(120), one(60), one(30)], profit: one(-30) }]);
  // nobody paid per order: all of it stays
  assert.deepEqual(orderProfitSteps(fixed(180), []), [{ from: 0, to: null, price: one(180), fees: [], profit: one(180) }]);
});

test('two agents on two plans: the least and the most; a % moves inside its step', () => {
  const [s] = orderProfitSteps(fixed(200), [[fixed(80), fixed(110)], [fixed(20)]]);
  assert.deepEqual([s.fees[0], s.profit], [{ min: 80, max: 110 }, { min: 70, max: 100 }]);
  const p = orderProfitSteps({ ...base, method: 'percent', rate: 5 }, [[fixed(50)]]);
  // 5 % of 5 001 → 10 000 DA = 250 → 500, minus 50
  assert.deepEqual([p[1].from, p[1].to, p[1].price, p[1].profit], [5001, 10000, { min: 250, max: 500 }, { min: 200, max: 450 }]);
  // above the last mark it goes on moving: the amounts are the ones at 20 001 DA, and marked so; nothing else is
  const end = p[p.length - 1];
  assert.deepEqual([end.from, end.to, end.atFrom, end.price, end.profit], [20001, null, true, one(1000), one(950)]);
  assert.ok(p.slice(0, -1).every((x) => !x.atFrom));
  // the team paid a % while the seller pays one price: good at 20 001 DA, a loss higher up — never « plus de 20 000 »
  const q = orderProfitSteps(fixed(400), [[{ ...base, method: 'percent', rate: 1 }]]);
  assert.deepEqual([q[q.length - 1].profit, q[q.length - 1].atFrom], [one(200), true]);
  assert.ok(orderProfitSteps(steps(2000, 110, 170), [[fixed(50)]]).every((x) => x.atFrom === undefined), 'no %: exact at every price');
});

test('agency.orderProfit: each seller’s price, his products’ own, who works for him; the Caisse agrees; the admin only', async () => {
  const { PGlite } = await import('@electric-sql/pglite');
  const pg = new PGlite();
  const t = pgliteTenancy(pg as any);
  try {
    await migrate(t.shop('public'), (s) => t.exec('public', s));
    await seedBase(t.shop('public'), { name: 'Pilotix', email: 'platform@example.dz', password: PW });
    await migrateAll(t);
    const bplan = (await t.platform.query("SELECT id FROM platform.plans WHERE code='business'"))[0];
    const owner = { name: 'Ala Owner', email: 'ala@example.dz' };
    const storeA = await provisionShop(t, { name: 'Boutique A', owner, password: PW, verified: true, kind: 'store', planId: Number(bplan.id), trialDays: 30 });
    const ownerB = { name: 'Bahia Owner', email: 'bahia@example.dz' };
    const storeB = await provisionShop(t, { name: 'Boutique B', owner: ownerB, password: PW, verified: true, kind: 'store', planId: Number(bplan.id), trialDays: 30 });
    const agency = await provisionShop(t, { name: 'Agence', owner, password: PW, verified: true, kind: 'agency', planId: null, trialDays: 0 });
    let clock = Date.now() + 60_000;
    const as = async (s: any, email = owner.email): Promise<Ctx> => ({ db: t.shop(s.schema), session: await login(t.shop(s.schema), email, PW), shop: shopCtx(s, shopStatus(s, clock, 3)), t, now: () => clock, emit: () => {} });
    const rpc = (ctx: Ctx, name: string, input: any = {}) => call(name, ctx, input) as Promise<any>;
    const chief = await as(agency);
    const sellerA = await as(storeA);
    const sellerB = await as(storeB, ownerB.email);
    await chief.db.query("UPDATE profiles SET phone='0710000001' WHERE id=$1", [chief.session.profile.id]);
    const agentPlan = async (name: string, task: string, c: ManagementPlanConfig) => (await rpc(chief, 'management.planSave', { name, kind: 'agent', configuration: { ...c, agentTask: task } })).id;
    const conf = await agentPlan('Conf par prix', 'confirmation', steps(2000, 50, 5000, 70, 90));
    const suivi = await agentPlan('Suivi', 'suivi', fixed(10));
    const sup = await agentPlan('Superviseur', 'superviseur', fixed(15));
    const nora = await rpc(chief, 'users.create', { name: 'Nora', email: 'nora@example.dz', phone: '0710000002', password: PW, roles: ['confirmation', 'suivi'], plans: [{ task: 'confirmation', planId: conf }, { task: 'suivi', planId: suivi }] });
    const lina = await rpc(chief, 'users.create', { name: 'Lina', email: 'lina@example.dz', phone: '0710000004', password: PW, roles: ['agent_manager'], plans: [{ task: 'superviseur', planId: sup }, { task: 'confirmation', planId: conf }, { task: 'suivi', planId: suivi }] });

    await t.platform.query('UPDATE platform.shops SET agency_verified_at=now() WHERE id=$1', [agency.id]);
    await rpc(chief, 'agency.prices', { prices: { ...NO_AGENCY_PRICES, perDelivered: 120, perConfirmed: 20, monthly: 5000 } });
    // A: confirmation and suivi; B: the suivi only (its confirmations are its own team's)
    const linkA = await rpc(chief, 'agency.request', { storeId: storeA.id, tasks: ['confirmation', 'suivi'] });
    await rpc(sellerA, 'partners.answer', { id: linkA.id, accept: true, products: null });
    const linkB = await rpc(chief, 'agency.request', { storeId: storeB.id, tasks: ['suivi'] });
    await rpc(sellerB, 'partners.answer', { id: linkB.id, accept: true, products: null });

    // no plan yet: the contract's price list (per confirmed + per delivered), the same for every price
    const o0 = await rpc(chief, 'agency.orderProfit');
    assert.deepEqual(o0.sellers.map((x: any) => [x.name, x.jobs]), [['Boutique A', ['confirmation', 'suivi', 'superviseur']], ['Boutique B', ['suivi']]]);
    const [a0] = o0.sellers[0].plans;
    assert.deepEqual([a0.name, a0.products, a0.monthly], [null, null, 5000]);
    assert.deepEqual(a0.steps.map((x: any) => [x.from, x.to, x.price.min, ...x.fees.map((f: any) => f.min), x.profit.min]), [
      [0, 2000, 140, 50, 10, 15, 65],
      [2001, 5000, 140, 70, 10, 15, 45],
      [5001, null, 140, 90, 10, 15, 25],
    ]);
    // B's own team confirms: the agency bills him no confirmation (20), and pays the suivi only
    assert.deepEqual(o0.sellers[1].plans[0].steps.map((x: any) => [x.from, x.to, x.price.min, x.profit.min]), [[0, null, 120, 110]], 'no confirmation billed nor paid there');
    assert.deepEqual(o0.fees.map((f: any) => f.task), ['confirmation', 'suivi', 'superviseur']);

    // a plan by price steps: it counts once the seller accepts it
    const price = (await rpc(chief, 'management.planSave', { name: 'Prix par palier', kind: 'billing', configuration: steps(2000, 110, 5000, 170, 260) })).id;
    const accept = async (productId: number, planId: number | null) => {
      await rpc(chief, 'management.billingPropose', { linkId: linkA.id, productId, planId });
      const term = (await chief.db.query("SELECT id FROM management_billing_terms WHERE link_id=$1 AND product_id=$2 AND status='pending'", [linkA.id, productId]))[0];
      clock += 1000;
      return () => rpc(sellerA, 'partners.decidePlan', { id: linkA.id, termId: Number(term.id), accept: true });
    };
    const yes = await accept(0, price);
    assert.equal((await rpc(chief, 'agency.orderProfit')).sellers[0].plans[0].name, null, 'not accepted yet');
    await yes();
    clock += 1000;
    const a1 = (await rpc(chief, 'agency.orderProfit')).sellers[0].plans;
    assert.equal(a1.length, 1);
    assert.equal(a1[0].name, 'Prix par palier');
    assert.deepEqual(a1[0].steps.map((x: any) => [x.from, x.to, x.price.min, x.profit.min]), [[0, 2000, 110, 35], [2001, 5000, 170, 75], [5001, null, 260, 145]]);

    // an order delivered for real: the Caisse keeps what its step says (price, each job's pay, profit)
    const product = async (name: string, p: number) => Number((await sellerA.db.query('INSERT INTO products(name,sku,price) VALUES($1,$1,$2) RETURNING id', [name, p]))[0].id);
    const mapped = async (email: string) => Number((await sellerA.db.query('SELECT id FROM profiles WHERE email=$1 AND agency_id=$2', [email, agency.id]))[0].id);
    const [vNora, vLina] = [await mapped('nora@example.dz'), await mapped('lina@example.dz')];
    const deliver = async (p: number, phone: string) => {
      const o = await rpc(sellerA, 'orders.create', { customerName: 'Client', phone, wilayaId: 31, commune: 'Oran', items: [{ productId: p, variantId: null, qty: 1 }] });
      clock += 5000;
      await sellerA.db.query(
        "UPDATE orders SET conf_status='confirmed', confirmed_at=$2, agent_id=$3, conf_agency_id=$4, follow_agent_id=$3, follow_agency_id=$4, follow_status='delivered', delivered_at=$5, conf_manager_id=$6, follow_manager_id=$6 WHERE id=$1",
        [o.id, new Date(clock - 2000).toISOString(), vNora, agency.id, new Date(clock - 1000).toISOString(), vLina],
      );
    };
    const d = new Date(clock + 3_600_000);
    const month = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
    let before = 0;
    for (const [p, phone, want] of [[1500, '0661000001', 35], [5000, '0661000002', 75], [5001, '0661000003', 145]] as const) {
      await deliver(await product(`P${p}`, p), phone);
      const c = await rpc(chief, 'agency.caisse', { month });
      const line = c.sellers.find((x: any) => x.name === 'Boutique A');
      assert.equal(line.profit - before, want, `an order at ${p} DA`);
      before = line.profit;
    }

    // B, confirmed by his own team and followed by the agency: the Caisse says the same (the review of 19 Dec 2026)
    const inB = async (name: string) => (await rpc(chief, 'agency.caisse', { month })).sellers.find((x: any) => x.name === name);
    const b0 = await inB('Boutique B');
    const pB = Number((await sellerB.db.query("INSERT INTO products(name,sku,price) VALUES('PB','PB',3000) RETURNING id"))[0].id);
    const oB = await rpc(sellerB, 'orders.create', { customerName: 'Client', phone: '0661000009', wilayaId: 31, commune: 'Oran', items: [{ productId: pB, variantId: null, qty: 1 }] });
    const noraB = Number((await sellerB.db.query('SELECT id FROM profiles WHERE email=$1 AND agency_id=$2', ['nora@example.dz', agency.id]))[0].id);
    clock += 5000;
    await sellerB.db.query("UPDATE orders SET conf_status='confirmed', confirmed_at=$2, follow_agent_id=$3, follow_agency_id=$4, follow_status='delivered', delivered_at=$5 WHERE id=$1", [oB.id, new Date(clock - 2000).toISOString(), noraB, agency.id, new Date(clock - 1000).toISOString()]);
    const b1 = await inB('Boutique B');
    assert.deepEqual([b1.price - b0.price, b1.pay - b0.pay, b1.profit - b0.profit], [120, 10, 110]);
    // a plan paid at the confirmation: he never pays it — said, not shown as a profit; paid at the delivery: he does
    const onB = async (trigger: 'confirmed' | 'delivered') => {
      const plan = (await rpc(chief, 'management.planSave', { name: `B ${trigger}`, kind: 'billing', configuration: { ...fixed(200), trigger } })).id;
      await rpc(chief, 'management.billingPropose', { linkId: linkB.id, productId: 0, planId: plan });
      const term = (await chief.db.query("SELECT id FROM management_billing_terms WHERE link_id=$1 AND status='pending'", [linkB.id]))[0];
      clock += 1000;
      await rpc(sellerB, 'partners.decidePlan', { id: linkB.id, termId: Number(term.id), accept: true });
      clock += 1000;
      return (await rpc(chief, 'agency.orderProfit')).sellers[1].plans[0];
    };
    const never = await onB('confirmed');
    assert.deepEqual([never.name, never.steps, never.confirmOnly], ['B confirmed', [], true]);
    const paid = await onB('delivered');
    assert.deepEqual([paid.steps.map((x: any) => [x.price.min, x.profit.min]), paid.confirmOnly], [[[200, 190]], undefined]);

    // a product with a price of its own: its own table, named; removed: back to the general plan
    const velo = await product('Vélo', 9000);
    await (await accept(velo, (await rpc(chief, 'management.planSave', { name: 'Prix vélo', kind: 'billing', configuration: fixed(400) })).id))();
    clock += 1000;
    const a2 = (await rpc(chief, 'agency.orderProfit')).sellers[0].plans;
    assert.deepEqual(a2.map((x: any) => [x.name, x.products]), [['Prix par palier', null], ['Prix vélo', ['Vélo']]]);
    assert.deepEqual(a2[1].steps.map((x: any) => x.profit.min), [325, 305, 285]);
    // one order on it, one on another product: each leaves in the Caisse what its own table says
    for (const [id, phone, want] of [[velo, '0661000004', 285], [await product('Autre', 1500), '0661000005', 35]] as const) {
      await deliver(id, phone);
      const line = (await rpc(chief, 'agency.caisse', { month })).sellers.find((x: any) => x.name === 'Boutique A');
      assert.equal(line.profit - before, want, `product ${id}`);
      before = line.profit;
    }
    await (await accept(velo, null))();
    clock += 1000;
    assert.equal((await rpc(chief, 'agency.orderProfit')).sellers[0].plans.length, 1);

    // a second agent on another plan: from the least to the most; a salary alone is on no order
    const conf2 = await agentPlan('Conf 60', 'confirmation', fixed(60));
    const pay = await agentPlan('Salaire', 'confirmation', { ...base, method: 'none', monthly: 30000 });
    const sami = await rpc(chief, 'users.create', { name: 'Sami', email: 'sami@example.dz', phone: '0710000003', password: PW, roles: ['confirmation'], plans: [{ task: 'confirmation', planId: conf2 }] });
    await rpc(chief, 'users.create', { name: 'Dahbia', email: 'dahbia@example.dz', phone: '0710000005', password: PW, roles: ['confirmation'], plans: [{ task: 'confirmation', planId: pay }] });
    clock += 1000;
    const a3 = (await rpc(chief, 'agency.orderProfit')).sellers[0].plans[0].steps;
    assert.deepEqual([a3[0].fees[0], a3[0].profit], [{ min: 50, max: 60 }, { min: 25, max: 35 }]);
    // an agent who works on some products only counts on their price alone: Sami on « Vélo », which has its own again
    await chief.db.query('UPDATE profiles SET agency_sellers=$2 WHERE id=$1', [sami.id, JSON.stringify([{ store: storeA.id, products: [velo] }])]);
    await (await accept(velo, (await rpc(chief, 'management.planSave', { name: 'Prix vélo 2', kind: 'billing', configuration: fixed(400) })).id))();
    clock += 1000;
    const a4 = (await rpc(chief, 'agency.orderProfit')).sellers[0].plans;
    assert.deepEqual([a4[0].steps[0].fees[0], a4[1].name, a4[1].steps[0].fees[0]], [{ min: 50, max: 50 }, 'Prix vélo 2', { min: 50, max: 60 }]);
    await (await accept(velo, null))();
    await chief.db.query('UPDATE profiles SET agency_sellers=NULL WHERE id=$1', [sami.id]);
    clock += 1000;
    assert.deepEqual((await rpc(chief, 'agency.orderProfit')).sellers[0].plans[0].steps[0].fees[0], { min: 50, max: 60 });
    // his plan stopped: he is out of it
    await rpc(chief, 'pay.assign', { personId: sami.id, task: 'confirmation', planId: null });
    clock += 1000;
    assert.deepEqual((await rpc(chief, 'agency.orderProfit')).sellers[0].plans[0].steps[0].profit, { min: 35, max: 35 });

    // the admin only, as the Caisse: not the people he gave the pay to (« Accès »), not a chef, the Directeur, an agent
    await rpc(chief, 'pay.accessSet', { personId: lina.id, on: true });
    await rpc(chief, 'users.create', { name: 'Dina', email: 'dina@example.dz', phone: '0710000006', password: PW, roles: ['agent_manager'], job: 'directeur' });
    for (const email of ['lina@example.dz', 'dina@example.dz', 'nora@example.dz']) await assert.rejects(rpc(await as(agency, email), 'agency.orderProfit'), /refus|Mes gains/i, email);
    await assert.rejects(rpc(sellerA, 'agency.orderProfit'), /agences/);
    assert.ok(nora.id > 0);
  } finally {
    await pg.close();
  }
});
