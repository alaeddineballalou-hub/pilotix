// Caisse agence (owner, 7 Dec 2026): « prices is the seller what to pay, fees is the agent pay, what's left is profit »,
// live. The admin's only (owner, 12 Dec 2026: « caisse only for admin and the mes gain for the others »; design 1
// « Comme la Paie »): each person's pay cut like Paie, the sellers' price of the orders he brought, the profit, per
// person / team / product / seller. Everyone else has « Mes gains »: his own pay, a chef what he earned from each person
// of his team — the same numbers as his line here. The totals are the same money as the Dashboard's (agency.money) and
// the pay the same as Paie › Mois (pay.month).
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
    // (`box`: its agent manager — an order of Nora's goes to Lina first, then to her: the box is the pay, 11 Dec 2026)
    const deliver = async (product: number, agent: number, phone: string, follow: number | null, box: number | null = null) => {
      const o = await rpc(seller, 'orders.create', { customerName: 'Client', phone, wilayaId: 31, commune: 'Oran', items: [{ productId: product, variantId: null, qty: 1 }] });
      clock += 5000;
      await seller.db.query(
        "UPDATE orders SET conf_status='confirmed', confirmed_at=$2, agent_id=$3, conf_agency_id=$4, follow_agent_id=$5, follow_agency_id=$4, follow_status='delivered', delivered_at=$6, conf_manager_id=$7, follow_manager_id=$7 WHERE id=$1",
        [o.id, new Date(clock - 2000).toISOString(), agent, agency.id, follow, new Date(clock - 1000).toISOString(), box],
      );
    };
    const vLina = await mapped('lina@example.dz');
    await deliver(velo, vNora, '0661000001', vNora, vLina); // Nora: 100 + 50
    await deliver(robe, vSami, '0661000002', null); // Sami: 100

    const d = new Date(clock + 3_600_000);
    const month = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
    const c = await rpc(chief, 'agency.caisse', { month });
    assert.equal(c.view, 'profit');
    // 2 × 300 + 1 000 fixed; pay 150 + 100 (« Coût »: its field is never named « cost », which a Directeur would not get)
    assert.deepEqual([c.totals.price, c.totals.pay, c.totals.profit, c.totals.orders], [1600, 250, 1350, 2]);
    assert.deepEqual([c.totals.confirmation, c.totals.suivi, c.totals.salaire], [200, 50, 0]);
    // the same money as the Dashboard (agency.money), the same pay as Paie › Mois
    const money = await rpc(chief, 'agency.money', { month });
    assert.equal(c.totals.price, money.earned);
    assert.equal(c.totals.pay, money.cost);
    const paie = await rpc(chief, 'pay.month', { month });
    assert.equal(c.totals.pay, paie.totals.total);
    const row = (list: any[], name: string) => list.find((x) => x.name === name);
    const kind = (list: any[], k: string) => list.find((x) => x.kind === k);
    const nums = (x: any) => [x.orders, x.confirmation, x.suivi, x.pay, x.price, x.profit];
    // per person: the price of the orders each one confirmed, his pay as Paie cuts it
    assert.deepEqual(nums(row(c.people, 'Nora')), [1, 100, 50, 150, 300, 150]);
    assert.deepEqual([row(c.people, 'Nora').sub, row(c.people, 'Nora').lead], ['Équipe Lina', false]);
    assert.deepEqual(nums(row(c.people, 'Sami')), [1, 100, 0, 100, 300, 200]);
    assert.equal(row(c.people, 'Sami').sub, null);
    // Lina earned nothing this month: not listed; the sellers' fixed amount is its own line
    assert.equal(row(c.people, 'Lina'), undefined);
    assert.deepEqual([kind(c.people, 'fixed').price, kind(c.people, 'fixed').pay], [1000, 0]);
    // per team, product and seller; every tab adds up to the totals
    assert.deepEqual(nums(row(c.teams, 'Équipe Lina')), [1, 100, 50, 150, 300, 150]);
    assert.deepEqual(nums(kind(c.teams, 'noTeam')), [1, 100, 0, 100, 300, 200]);
    assert.deepEqual([row(c.products, 'Vélo').price, row(c.products, 'Vélo').pay, row(c.products, 'Vélo').sub], [300, 150, 'Baby Joy']);
    assert.deepEqual([row(c.products, 'Robe').price, row(c.products, 'Robe').pay], [300, 100]);
    assert.deepEqual([row(c.sellers, 'Baby Joy').price, row(c.sellers, 'Baby Joy').pay, row(c.sellers, 'Baby Joy').orders], [1600, 250, 2]);
    for (const tab of ['people', 'teams', 'products', 'sellers'])
      for (const k of ['price', 'pay', 'confirmation', 'suivi', 'salaire'])
        assert.equal(c[tab].reduce((n: number, x: any) => n + x[k], 0), c.totals[k], `${tab} › ${k}`);

    // filters: one team: its people's orders and pay, never the sellers' fixed amount; one seller: everything of his
    const tf = await rpc(chief, 'agency.caisse', { month, teamId: 't1' });
    assert.deepEqual([tf.totals.price, tf.totals.pay, tf.people.length], [300, 150, 1]);
    const nf = await rpc(chief, 'agency.caisse', { month, teamId: 'none' });
    assert.deepEqual([nf.totals.price, nf.totals.pay], [300, 100]);
    const sf = await rpc(chief, 'agency.caisse', { month, sellerId: store.id });
    assert.deepEqual([sf.totals.price, sf.totals.pay], [1600, 250]);

    // the Caisse is the admin's only (owner, 12 Dec 2026, 14:20: « each user see only his team or himself he can not see
    // the benefits »): not the agency's Directeur, not a chef d'équipe — their money is in « Mes gains »
    await rpc(chief, 'users.create', { name: 'Dina', email: 'dina@example.dz', phone: '0710000005', password: PW, roles: ['agent_manager'], job: 'directeur' });
    const dina = await as(agency, 'dina@example.dz');
    await assert.rejects(rpc(dina, 'agency.caisse', { month }), /refus|Mes gains/i);
    const chef = await as(agency, 'lina@example.dz');
    await assert.rejects(rpc(chef, 'agency.caisse', { month }), /refus|Mes gains/i);
    // nothing earned from her team yet (no Superviseur plan yet)
    assert.deepEqual((await rpc(chef, 'pay.mine', {})).team, []);

    // a plain agent: « Mes gains », not this page
    const me = await as(agency, 'nora@example.dz');
    await assert.rejects(rpc(me, 'agency.caisse', { month }), /refus|Mes gains/i);
    assert.equal((await rpc(me, 'pay.mine', {})).open.earned, 150);
    // a store has no agency caisse
    await assert.rejects(rpc(seller, 'agency.caisse', { month }), /agences/);
    // who brought an order: its confirmation agent, even one whose plan stopped (he costs nothing for it); an order the
    // agency only followed: its suivi agent
    await rpc(chief, 'pay.assign', { personId: sami.id, task: 'confirmation', planId: null });
    clock += 5000;
    await deliver(robe, vSami, '0661000003', null); // Sami: no plan any more, 300 for the agency
    const own = Number((await seller.db.query('SELECT id FROM profiles WHERE email=$1 AND agency_id IS NULL', [owner.email]))[0].id);
    const o = await rpc(seller, 'orders.create', { customerName: 'Client', phone: '0661000004', wilayaId: 31, commune: 'Oran', items: [{ productId: velo, variantId: null, qty: 1 }] });
    clock += 5000;
    await seller.db.query(
      "UPDATE orders SET conf_status='confirmed', confirmed_at=$2, agent_id=$3, conf_agency_id=NULL, follow_agent_id=$4, follow_agency_id=$5, follow_status='delivered', delivered_at=$6 WHERE id=$1",
      [o.id, new Date(clock - 2000).toISOString(), own, vNora, agency.id, new Date(clock - 1000).toISOString()],
    );
    const c2 = await rpc(chief, 'agency.caisse', { month });
    assert.deepEqual(nums(row(c2.people, 'Sami')), [2, 100, 0, 100, 600, 500]);
    assert.deepEqual([row(c2.people, 'Nora').orders, row(c2.people, 'Nora').price], [2, 600]);
    assert.deepEqual([c2.totals.price, c2.totals.orders, kind(c2.people, 'noAgent')], [2200, 4, undefined]);
    assert.equal(c2.totals.price, (await rpc(chief, 'agency.money', { month })).earned);
    // each one's pay is his Paie › Mois total
    const paie2 = await rpc(chief, 'pay.month', { month });
    for (const p of paie2.people) assert.equal(row(c2.people, p.name)?.pay ?? 0, p.total, p.name);
    // an order the agency followed with no agent of its own on it: « no agent », in no team
    const o3 = await rpc(seller, 'orders.create', { customerName: 'Client', phone: '0661000005', wilayaId: 31, commune: 'Oran', items: [{ productId: robe, variantId: null, qty: 1 }] });
    clock += 5000;
    await seller.db.query(
      "UPDATE orders SET conf_status='confirmed', confirmed_at=$2, agent_id=$3, conf_agency_id=NULL, follow_agent_id=NULL, follow_agency_id=$4, follow_status='delivered', delivered_at=$5 WHERE id=$1",
      [o3.id, new Date(clock - 2000).toISOString(), own, agency.id, new Date(clock - 1000).toISOString()],
    );
    const c3 = await rpc(chief, 'agency.caisse', { month });
    assert.deepEqual([kind(c3.people, 'noAgent').price, kind(c3.people, 'noAgent').orders, kind(c3.teams, 'noAgent').price, c3.totals.price], [300, 1, 300, 2500]);
    assert.equal((await rpc(chief, 'agency.caisse', { month, teamId: 't1' })).totals.price, 600, 'not in a team');

    // a chef's « Son équipe » (his Superviseur plan) is his team's orders' pay: it stays with its seller when one seller is
    // picked, as in the totals (a Superviseur row names the agent; its seller is the row's store)
    const sup = await rpc(chief, 'management.planSave', { name: 'Sup 20', kind: 'agent', configuration: { ...plan('confirmation', 20), agentTask: 'superviseur' } });
    await rpc(chief, 'pay.assign', { personId: lina.id, task: 'superviseur', planId: sup.id });
    const c4 = await rpc(chief, 'agency.caisse', { month });
    const l4 = row(c4.people, 'Lina');
    assert.ok(l4.equipe > 0, 'Lina is paid on her team’s orders');
    assert.deepEqual([l4.lead, l4.price, l4.pay, l4.profit], [true, 0, l4.equipe, -l4.equipe], 'her team’s orders count on Nora’s line');
    assert.equal(c4.totals.pay, (await rpc(chief, 'pay.month', { month })).totals.total);
    const s4 = await rpc(chief, 'agency.caisse', { month, sellerId: store.id });
    assert.deepEqual([s4.totals.equipe, s4.totals.pay, row(s4.sellers, 'Baby Joy').pay], [c4.totals.equipe, c4.totals.pay, c4.totals.pay]);
    // her team's result: its orders' price − everyone's pay in it
    const t4 = row(c4.teams, 'Équipe Lina');
    assert.deepEqual([t4.price, t4.pay], [row(c4.people, 'Nora').price, row(c4.people, 'Nora').pay + l4.pay]);
    // what Lina sees in « Mes gains »: what she earned from Nora (her team), from nobody else, never Nora's own pay
    const lm = await rpc(chef, 'pay.mine', {});
    assert.deepEqual(lm.team, [{ agentId: nora.id, name: 'Nora', orders: 1, amount: l4.equipe, upsell: 0 }]);
    assert.ok(!/"(price|profit)"/.test(JSON.stringify(lm.team)));
    // one number for each person (owner, 12 Dec 2026: « what i have in caisse for someone it should be identical for his
    // number in mes gain »): his month in « Mes gains » is his line in the Caisse and in Paie › Mois
    const month4 = await rpc(chief, 'pay.month', { month });
    for (const [email, id, name] of [['lina@example.dz', lina.id, 'Lina'], ['nora@example.dz', nora.id, 'Nora'], ['sami@example.dz', sami.id, 'Sami']] as const) {
      const mine = await rpc(await as(agency, email), 'pay.mine', {});
      assert.equal(mine.open.earned, row(c4.people, name)?.pay ?? 0, `${name}: Mes gains = Caisse`);
      assert.equal(mine.open.earned, month4.people.find((x: any) => x.id === id)?.total ?? 0, `${name}: Mes gains = Paie › Mois`);
    }
    // her team rows name Nora, as the agency knows her (the seller's store knows her by another id)
    const team = (await rpc(chief, 'pay.rows', { personId: lina.id, from: new Date(clock - 40 * 86_400_000).toISOString(), to: new Date(clock + 60_000).toISOString() })).filter((r: any) => r.task === 'superviseur');
    assert.ok(team.length > 0 && team.every((r: any) => r.agent === 'Nora' && r.agentId === nora.id), JSON.stringify(team.map((r: any) => [r.agent, r.agentId])));
    // the Dashboard counts her team pay with its seller too
    const m4 = await rpc(chief, 'agency.money', { month });
    assert.equal(m4.sellers.find((x: any) => x.name === 'Baby Joy').cost, m4.cost);
  } finally {
    await pg.close();
  }
});
