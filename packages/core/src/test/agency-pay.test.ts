// A confirmation agency's agent pay (the new Paie): a plan per job (confirmation, suivi) asked when the person is added,
// who added him kept, his orders counted in each seller's store (« Mes gains »), and the red alert / the daily push for
// anyone left without a plan (the admins, and the person who added him).
import test from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_MANAGEMENT_PLAN, NO_AGENCY_PRICES, payIsOn, payTasksIn } from '@pilotix/shared';
import { call, Ctx, login, migrate, migrateAll, pgliteTenancy, seedBase, shopCtx, shopStatus, provisionShop } from '../index';

const PW = 'Agency-Owner-Password-123';
const plan = (task: 'confirmation' | 'suivi', rate: number) => ({ ...structuredClone(DEFAULT_MANAGEMENT_PLAN), agentTask: task, method: 'fixed' as const, trigger: 'delivered' as const, rate });

test('agency pay: the jobs paid there', () => {
  assert.equal(payIsOn({ kind: 'agency', features: [] }), true);
  // (a marketing agency pays its people too: marketing-pay.test.ts)
  assert.equal(payIsOn({ kind: 'marketer', features: null }), true);
  assert.deepEqual(payTasksIn('agency', ['confirmation', 'suivi']), ['confirmation', 'suivi']);
  // an agent manager: his team, and his own confirmation and suivi (the owner, 10 Dec 2026: « agent manager he has thre
  // plan »); an agency's one saved before jobs existed reads as its Superviseur
  assert.deepEqual(payTasksIn('agency', ['agent_manager']), ['superviseur', 'confirmation', 'suivi']);
  assert.deepEqual(payTasksIn('agency', ['agent_manager'], true), ['superviseur', 'confirmation', 'suivi']);
  assert.deepEqual(payTasksIn('store', ['agent_manager']), ['superviseur', 'confirmation', 'suivi']);
  // an administrator: never required, may have a plan for any job
  assert.deepEqual(payTasksIn('store', ['admin']), []);
  assert.deepEqual(payTasksIn('store', ['admin'], true), ['confirmation', 'suivi', 'superviseur', 'depot']);
  assert.deepEqual(payTasksIn('agency', ['admin'], true), ['confirmation', 'suivi']);
});

test('agency pay: a plan per job when added, orders counted in the sellers\' stores, alerts to the admins and the one who added him', async () => {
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

    // the form offers the plans by job
    const ch = await rpc(chief, 'pay.planChoices', {});
    assert.equal(ch.kind, 'agency');
    assert.deepEqual(ch.plans.map((p: any) => [p.name, p.task]).sort(), [['Conf 100', 'confirmation'], ['Suivi 50', 'suivi']]);

    // both jobs ticked: a plan for each is required
    const base = { name: 'Nora', email: 'nora@example.dz', phone: '0710000002', password: PW, roles: ['confirmation', 'suivi'] };
    await assert.rejects(rpc(chief, 'users.create', base), /plan de paie : Confirmation, Suivi/);
    await assert.rejects(rpc(chief, 'users.create', { ...base, plans: [{ task: 'confirmation', planId: conf.id }] }), /plan de paie : Suivi/);
    await assert.rejects(rpc(chief, 'users.create', { ...base, plans: [{ task: 'confirmation', planId: suivi.id }, { task: 'suivi', planId: suivi.id }] }), /autre travail/);
    const nora = await rpc(chief, 'users.create', { ...base, plans: [{ task: 'confirmation', planId: conf.id }, { task: 'suivi', planId: suivi.id }] });
    const terms = await chief.db.query('SELECT task, plan_id FROM pay_plan_terms WHERE profile_id = $1 ORDER BY task', [nora.id]);
    assert.deepEqual(terms.map((r: any) => [r.task, Number(r.plan_id)]), [['confirmation', conf.id], ['suivi', suivi.id]]);
    assert.equal(Number((await chief.db.query('SELECT created_by FROM profiles WHERE id = $1', [nora.id]))[0].created_by), chief.session.profile.id);

    // the agency works for the store: Nora confirms and follows an order there, it is delivered
    await t.platform.query('UPDATE platform.shops SET agency_verified_at=now() WHERE id=$1', [agency.id]);
    await rpc(chief, 'agency.prices', { prices: { ...NO_AGENCY_PRICES, perConfirmed: 5 } });
    const product = Number((await seller.db.query("INSERT INTO products(name,sku,price) VALUES('Vélo','VELO',9000) RETURNING id"))[0].id);
    const link = await rpc(chief, 'agency.request', { storeId: store.id, tasks: ['confirmation', 'suivi'] });
    await rpc(seller, 'partners.answer', { id: link.id, accept: true, products: null });
    const mapped = Number((await seller.db.query('SELECT id FROM profiles WHERE email=$1 AND agency_id=$2', ['nora@example.dz', agency.id]))[0].id);
    const order = await rpc(seller, 'orders.create', { customerName: 'Client', phone: '0661000001', wilayaId: 31, commune: 'Oran', items: [{ productId: product, variantId: null, qty: 1 }] });
    clock += 5000;
    await seller.db.query(
      "UPDATE orders SET conf_status='confirmed', confirmed_at=$2, agent_id=$3, conf_agency_id=$4, follow_agent_id=$3, follow_agency_id=$4, follow_status='delivered', delivered_at=$5 WHERE id=$1",
      [order.id, new Date(clock - 2000).toISOString(), mapped, agency.id, new Date(clock - 1000).toISOString()],
    );
    // « Mes gains »: 100 (confirmation) + 50 (suivi), in the store she worked for
    const me = await as(agency, 'nora@example.dz');
    const mine = await rpc(me, 'pay.mine', {});
    assert.equal(mine.open.earned, 150);
    assert.deepEqual(mine.rows.map((r: any) => [r.task, r.amount, r.agent]).sort(), [['confirmation', 100, 'Baby Joy'], ['suivi', 50, 'Baby Joy']]);
    // the chief's board: Nora, nothing missing; paying needs no caisse balance in an agency
    const board = await rpc(chief, 'pay.board', {});
    assert.equal(board.cashless, true);
    assert.deepEqual(board.people.find((p: any) => p.id === nora.id).missing, []);

    // someone added (by a user manager) without a plan: red alert to the admins and to him, a push once a day
    // an agent manager: his team (Superviseur) and his own confirmation and suivi (the owner, 10 Dec 2026: « agent manager
    // he has thre plan superviseur of his team and confirmation and suivi for him »); this agency has no Superviseur plan yet
    const leadBase = { name: 'Lina', email: 'lina@example.dz', phone: '0710000003', password: PW, roles: ['agent_manager'] };
    await assert.rejects(rpc(chief, 'users.create', leadBase), /plan de paie : Confirmation, Suivi/);
    const lead = await rpc(chief, 'users.create', { ...leadBase, plans: [{ task: 'confirmation', planId: conf.id }, { task: 'suivi', planId: suivi.id }] });
    await chief.db.query('UPDATE profiles SET can_manage_users = true WHERE id = $1', [lead.id]);
    const leadCtx = await as(agency, 'lina@example.dz');
    const sami = Number((await chief.db.query("INSERT INTO profiles (name, email, phone, password_hash, roles, created_by) VALUES ('Sami','sami@example.dz','0710000004','x',ARRAY['suivi'],$1) RETURNING id", [lead.id]))[0].id);
    assert.deepEqual((await rpc(leadCtx, 'pay.noPlan', {})).people.map((p: any) => [p.id, p.missing]), [[sami, ['suivi']]]);
    // the admins: Sami, and Lina without her Superviseur plan (none made yet: the red alert says to make one)
    assert.deepEqual((await rpc(chief, 'pay.noPlan', {})).people.map((p: any) => [p.id, p.missing]), [[lead.id, ['superviseur']], [sami, ['suivi']]]);
    assert.deepEqual((await rpc(me, 'pay.noPlan', {})).people, []);
    assert.ok((await rpc(chief, 'pay.noPlanPush', {})).sent >= 2);
    assert.equal((await rpc(chief, 'pay.noPlanPush', {})).skipped, 'today');
    // Utilisateurs: each person's plan per job, and the job without one
    const team = await rpc(chief, 'pay.teamPlans', {});
    assert.deepEqual(team.find((p: any) => p.id === nora.id).plans.map((x: any) => [x.task, x.name]), [['confirmation', 'Conf 100'], ['suivi', 'Suivi 50']]);
    assert.deepEqual(team.find((p: any) => p.id === sami).missing, ['suivi']);
    assert.deepEqual(await rpc(me, 'pay.teamPlans', {}), []);
    // nobody but an administrator sees another person's money
    await assert.rejects(rpc(me, 'pay.board', {}));
    await assert.rejects(rpc(me, 'pay.person', { personId: lead.id }));
    await assert.rejects(rpc(me, 'pay.rows', { personId: lead.id, from: new Date(0).toISOString(), to: new Date(clock).toISOString() }), /propre paie/);
    await assert.rejects(rpc(leadCtx, 'pay.board', {}));
    await assert.rejects(rpc(leadCtx, 'pay.person', { personId: nora.id }));
    assert.ok((await rpc(leadCtx, 'pay.teamPlans', {})).every((p: any) => p.plans.length === 0), 'a user manager sees who has no plan, not the plans');
    assert.equal((await rpc(me, 'pay.mine', {})).open.earned, 150, 'his own: yes');
    // adding the job later asks its plan too: a confirmation agent who starts the suivi
    const karim = await rpc(chief, 'users.create', { name: 'Karim', email: 'karim@example.dz', phone: '0710000005', password: PW, roles: ['confirmation'], plans: [{ task: 'confirmation', planId: conf.id }] });
    await assert.rejects(rpc(chief, 'users.update', { id: karim.id, roles: ['confirmation', 'suivi'] }), /plan de paie : Suivi/);
    await rpc(chief, 'users.update', { id: karim.id, roles: ['confirmation', 'suivi'], plans: [{ task: 'suivi', planId: suivi.id }] });
    // an agent manager's suivi is already one of his three plans: nothing more to ask
    await rpc(chief, 'users.update', { id: lead.id, roles: ['agent_manager', 'suivi'] });

    // Paie step 1 in an agency (the owner's picture, 11 Dec 2026: « Pas dans l’espace d’une agence »): the money a plan
    // change makes is read in the sellers' stores, and the change reaches its people from the day chosen
    const since = new Date((await chief.db.query("SELECT effective_at FROM pay_plan_terms WHERE profile_id = $1 AND task = 'confirmation' AND voided_at IS NULL ORDER BY effective_at LIMIT 1", [nora.id]))[0].effective_at).toISOString();
    const seen = await rpc(chief, 'management.planPreview', { id: conf.id, configuration: plan('confirmation', 130), from: since });
    assert.equal(seen.error, null);
    const hers = seen.people.find((p: any) => p.id === nora.id);
    assert.deepEqual([hers.before.open, hers.after.open], [150, 180]);
    await rpc(chief, 'management.planSave', { id: conf.id, name: 'Conf 100', kind: 'agent', configuration: plan('confirmation', 130), apply: { people: true, from: since } });
    assert.equal((await rpc(me, 'pay.mine', {})).open.earned, 180);
    // a job only an agency has (SAV): read the agency's way inside the change's transaction too (second review)
    const savCfg = { ...structuredClone(DEFAULT_MANAGEMENT_PLAN), agentTask: 'sav' as const, method: 'fixed' as const, trigger: 'delivered' as const, rate: 40, upsell: { ...DEFAULT_MANAGEMENT_PLAN.upsell, enabled: false } };
    const savPlan = await rpc(chief, 'management.planSave', { name: 'SAV 40', kind: 'agent', configuration: savCfg });
    const hichem = await rpc(chief, 'users.create', { name: 'Hichem', email: 'hichem@example.dz', phone: '0710000006', password: PW, roles: ['sav'], job: 'sav', plans: [{ task: 'sav', planId: savPlan.id }] });
    const savSince = new Date((await chief.db.query("SELECT effective_at FROM pay_plan_terms WHERE profile_id = $1 AND task = 'sav'", [hichem.id]))[0].effective_at).toISOString();
    await rpc(chief, 'management.planSave', { id: savPlan.id, name: 'SAV 40', kind: 'agent', configuration: { ...savCfg, rate: 60 }, apply: { people: true, from: savSince } });
    const his = (await chief.db.query("SELECT configuration FROM pay_plan_terms WHERE profile_id = $1 AND task = 'sav' AND voided_at IS NULL ORDER BY id DESC LIMIT 1", [hichem.id]))[0].configuration;
    assert.equal((typeof his === 'string' ? JSON.parse(his) : his).rate, 60);
  } finally {
    await pg.close();
  }
});
