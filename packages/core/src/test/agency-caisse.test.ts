// Caisse agence (owner, 7 Dec 2026): « prices is the seller what to pay, fees is the agent pay, what's left is profit »,
// live, per seller / product / agent / team; the admin sees everything, a chef d'équipe his gains and his team's fees only
// (owner's choice 1), a plain agent has « Mes gains ». The totals are the same money as the Dashboard's (agency.money).
import test from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_MANAGEMENT_PLAN, NO_AGENCY_PRICES } from '@pilotix/shared';
import { call, Ctx, login, migrate, migrateAll, pgliteTenancy, seedBase, shopCtx, shopStatus, provisionShop } from '../index';
import { setSetting } from '../settings';

const PW = 'Agency-Owner-Password-123';
const plan = (task: 'confirmation' | 'suivi', rate: number) => ({ ...structuredClone(DEFAULT_MANAGEMENT_PLAN), agentTask: task, method: 'fixed' as const, trigger: 'delivered' as const, rate });

test('caisse agence: prices − fees = profit, per seller, product, agent and team; each role sees its own part', async () => {
  const { PGlite } = await import('@electric-sql/pglite');
  const pg = new PGlite();
  const t = pgliteTenancy(pg as any);
  try {
    await migrate(t.shop('public'), (s) => t.exec('public', s));
    await seedBase(t.shop('public'), { name: 'Pilotix', email: 'platform@example.dz', password: PW });
    await migrateAll(t);
    const bplan = (await t.platform.query("SELECT id FROM platform.plans WHERE code='business'"))[0];
    const owner = { name: 'Ala Owner', email: 'ala@example.dz' };
    const store = await provisionShop(t, { name: 'Baby Joy', owner, password: PW, verified: true, kind: 'store', planId: Number(bplan.id), trialDays: 30 });
    const agency = await provisionShop(t, { name: 'The Closer', owner, password: PW, verified: true, kind: 'agency', planId: null, trialDays: 0 });
    let clock = Date.now() + 60_000;
    const as = async (s: any, email = owner.email): Promise<Ctx> => ({ db: t.shop(s.schema), session: await login(t.shop(s.schema), email, PW), shop: shopCtx(s, shopStatus(s, clock, 3)), t, now: () => clock, emit: () => {} });
    const rpc = (ctx: Ctx, name: string, input: any = {}) => call(name, ctx, input) as Promise<any>;
    const chief = await as(agency);
    const seller = await as(store);
    await chief.db.query("UPDATE profiles SET phone='0710000001' WHERE id=$1", [chief.session.profile.id]);
    const conf = await rpc(chief, 'management.planSave', { name: 'Conf 100', kind: 'agent', configuration: plan('confirmation', 100) });
    const suivi = await rpc(chief, 'management.planSave', { name: 'Suivi 50', kind: 'agent', configuration: plan('suivi', 50) });
    const nora = await rpc(chief, 'users.create', { name: 'Nora', email: 'nora@example.dz', phone: '0710000002', password: PW, roles: ['confirmation', 'suivi'], plans: [{ task: 'confirmation', planId: conf.id }, { task: 'suivi', planId: suivi.id }] });
    const sami = await rpc(chief, 'users.create', { name: 'Sami', email: 'sami@example.dz', phone: '0710000003', password: PW, roles: ['confirmation'], plans: [{ task: 'confirmation', planId: conf.id }] });
    // an agent manager has his own confirmation and suivi plans too (the owner, 10 Dec 2026: « agent manager he has thre
    // plan superviseur of his team and confirmation and suivi for him »); this agency has no Superviseur plan yet
    const lina = await rpc(chief, 'users.create', { name: 'Lina', email: 'lina@example.dz', phone: '0710000004', password: PW, roles: ['agent_manager'], plans: [{ task: 'confirmation', planId: conf.id }, { task: 'suivi', planId: suivi.id }] });
    await setSetting(chief.db, 'teams', [{ id: 't1', name: 'Équipe Lina', managerId: lina.id, agentIds: [nora.id] }]);

    // the seller pays 300 per delivered order and 1 000 a month
    await t.platform.query('UPDATE platform.shops SET agency_verified_at=now() WHERE id=$1', [agency.id]);
    await rpc(chief, 'agency.prices', { prices: { ...NO_AGENCY_PRICES, perDelivered: 300, monthly: 1000 } });
    const link = await rpc(chief, 'agency.request', { storeId: store.id, tasks: ['confirmation', 'suivi'] });
    await rpc(seller, 'partners.answer', { id: link.id, accept: true, products: null });
    const mapped = async (email: string) => Number((await seller.db.query('SELECT id FROM profiles WHERE email=$1 AND agency_id=$2', [email, agency.id]))[0].id);
    const vNora = await mapped('nora@example.dz');
    const vSami = await mapped('sami@example.dz');
    const velo = Number((await seller.db.query("INSERT INTO products(name,sku,price) VALUES('Vélo','VELO',9000) RETURNING id"))[0].id);
    const robe = Number((await seller.db.query("INSERT INTO products(name,sku,price) VALUES('Robe','ROBE',3000) RETURNING id"))[0].id);
    const deliver = async (product: number, agent: number, phone: string, follow: number | null) => {
      const o = await rpc(seller, 'orders.create', { customerName: 'Client', phone, wilayaId: 31, commune: 'Oran', items: [{ productId: product, variantId: null, qty: 1 }] });
      clock += 5000;
      await seller.db.query(
        "UPDATE orders SET conf_status='confirmed', confirmed_at=$2, agent_id=$3, conf_agency_id=$4, follow_agent_id=$5, follow_agency_id=$4, follow_status='delivered', delivered_at=$6 WHERE id=$1",
        [o.id, new Date(clock - 2000).toISOString(), agent, agency.id, follow, new Date(clock - 1000).toISOString()],
      );
    };
    await deliver(velo, vNora, '0661000001', vNora); // Nora: 100 + 50
    await deliver(robe, vSami, '0661000002', null); // Sami: 100

    const d = new Date(clock + 3_600_000);
    const month = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
    const c = await rpc(chief, 'agency.caisse', { month });
    // 2 × 300 + 1 000 fixed; fees 150 + 100
    assert.equal(c.totals.price, 1600);
    assert.equal(c.totals.sellerFixed, 1000);
    assert.equal(c.totals.fees, 250);
    assert.equal(c.totals.profit, 1350);
    // the same money as the Dashboard (agency.money)
    const money = await rpc(chief, 'agency.money', { month });
    assert.equal(c.totals.price, money.earned);
    assert.equal(c.totals.fees, money.cost);
    const row = (list: any[], name: string) => list.find((x) => x.name === name);
    assert.deepEqual([row(c.by.agent, 'Nora').price, row(c.by.agent, 'Nora').fees, row(c.by.agent, 'Nora').profit], [300, 150, 150]);
    assert.deepEqual([row(c.by.agent, 'Sami').price, row(c.by.agent, 'Sami').fees], [300, 100]);
    assert.deepEqual([row(c.by.product, 'Vélo').price, row(c.by.product, 'Vélo').fees, row(c.by.product, 'Vélo').sub], [300, 150, 'Baby Joy']);
    assert.equal(row(c.by.team, 'Équipe Lina').fees, 150);
    assert.equal(row(c.by.team, 'Sans équipe').fees, 100);
    assert.equal(row(c.by.seller, 'Baby Joy').orders, 2);

    // filters: one agent / one team: their orders only, no fixed amount
    const f = await rpc(chief, 'agency.caisse', { month, agentId: nora.id });
    assert.deepEqual([f.totals.price, f.totals.fees, f.totals.sellerFixed], [300, 150, 0]);
    const tf = await rpc(chief, 'agency.caisse', { month, teamId: 't1' });
    assert.deepEqual([tf.totals.price, tf.totals.fees], [300, 150]);
    const pf = await rpc(chief, 'agency.caisse', { month, product: row(c.by.product, 'Robe').key });
    assert.deepEqual([pf.totals.price, pf.totals.fees], [300, 100]);

    // a chef d'équipe: his team's fees, never a price or the profit, never another team
    const chef = await as(agency, 'lina@example.dz');
    const lc = await rpc(chef, 'agency.caisse', { month });
    assert.deepEqual([lc.admin, lc.totals.price, lc.totals.profit, lc.totals.fees], [false, 0, 0, 150]);
    assert.ok(lc.by.agent.every((x: any) => x.price === 0 && x.profit === 0));
    assert.deepEqual(lc.by.agent.map((x: any) => x.name), ['Nora']);
    // the choices: herself (she has her own plans) and her team, never Sami of another team
    assert.deepEqual(lc.choices.agents.map((x: any) => x.name), ['Lina', 'Nora']);
    // a plain agent: « Mes gains », not this page
    const me = await as(agency, 'nora@example.dz');
    await assert.rejects(rpc(me, 'agency.caisse', { month }), /refus|Mes gains/i);
    assert.equal((await rpc(me, 'pay.mine', {})).open.earned, 150);
    // a store has no agency caisse
    await assert.rejects(rpc(seller, 'agency.caisse', { month }), /agences/);
  } finally {
    await pg.close();
  }
});
