// The owner, 10 Dec 2026, on Équipe › Paie:
// - « agent manager he has thre plan superviseur of his team and confirmation and suivi for him when he do the job him
//   so he cann assign order to himself if there is no one or somthing wrong » — his three plans; and « Only his own
//   alerts »: no Suivi role, he works only the alerts given to him (manager-own-alert.test.ts);
// - « any one with two roles agent de confirmation and agent de suivi will need to enter both plan » (« Fait aussi »);
// - the Superviseur pays « once per delivered order his team confirmed or saved » (choice 1), and « No, only his own
//   plan »: what he does himself is paid by his own Confirmation or Suivi plan, never by the Superviseur one;
// - « why i can not put myself as directeur »: the agency's administrator names himself the Directeur.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DEFAULT_MANAGEMENT_PLAN, expandRoles, payTasksIn, payTasksOf, rolesOfJob } from '@pilotix/shared';
import { call, Ctx, login, migrate, migrateAll, PCtx, pgliteTenancy, platformCall, seedBase, shopCtx, shopStatus, staffLogin, Tenancy } from '../index';
import { confirmSignup, loadShop, passwordFromLink, startSignup } from '../platform';
import { syncAgency } from '../modules/agencies';

let phoneN = 0;
const tph = () => `075${String(++phoneN).padStart(7, '0')}`;
const OWNER = { email: 'owner@manager-plans.dz', password: 'Owner-Password-1' };
const PW = 'Agence-Password-1';
const PRICES = { perConfirmed: 0, perDelivered: 150, perUpsell: 50, monthly: 0, bonusRate: { min: 70, amount: 20 }, bonusVolume: { above: 0, amount: 0 } };
const H = 3_600_000;
const M = 60_000;
const DAY = 86_400_000;

async function as(t: Tenancy, shopId: number, email: string, password: string, now: () => number): Promise<Ctx> {
  const s = (await loadShop(t, { id: shopId }))!;
  const db = t.shop(s.schema);
  return { db, session: await login(db, email, password), now, emit: () => {}, shop: shopCtx(s, shopStatus(s, now(), 3)), t };
}

test('the rules: an agent manager has three plans but no Suivi role; « Fait aussi » asks for both plans', () => {
  assert.deepEqual(payTasksOf(['agent_manager']), ['superviseur', 'confirmation', 'suivi'], 'a store’s agent manager');
  assert.deepEqual(payTasksOf(['agent_manager', 'suivi']), ['superviseur', 'confirmation', 'suivi'], 'never twice');
  assert.deepEqual(payTasksOf(['confirmation', 'suivi']), ['confirmation', 'suivi']);
  assert.deepEqual(payTasksIn('agency', ['agent_manager'], false, 'superviseur'), ['superviseur', 'confirmation', 'suivi'], 'an agency’s Superviseur');
  assert.deepEqual(payTasksIn('agency', ['agent_manager'], false, null), ['superviseur', 'confirmation', 'suivi'], 'saved before jobs: read as the Superviseur');
  assert.deepEqual(payTasksIn('agency', ['confirmation', 'suivi'], false, 'confirmation'), ['confirmation', 'suivi'], '« Fait aussi le suivi »');
  assert.deepEqual(payTasksIn('agency', ['suivi', 'confirmation'], false, 'suivi'), ['suivi', 'confirmation'], '« Fait aussi la confirmation »');
  assert.deepEqual(payTasksIn('agency', ['confirmation'], false, 'confirmation'), ['confirmation']);
  assert.deepEqual(payTasksIn('agency', ['agent_manager'], false, 'directeur'), ['directeur'], 'the Directeur and the Client manager keep one plan');
  assert.deepEqual(payTasksIn('agency', ['admin'], false, null), [], 'the administrator: nothing, until he is the Directeur');
  assert.deepEqual(payTasksIn('agency', ['admin'], false, 'directeur'), ['directeur']);
  assert.deepEqual(expandRoles(['agent_manager']), ['agent_manager', 'confirmation'], '« Only his own alerts »: no Suivi role');
  assert.deepEqual(rolesOfJob('confirmation', ['confirmation', 'suivi']), ['confirmation', 'suivi']);
  assert.deepEqual(rolesOfJob('suivi', ['confirmation']), ['suivi', 'confirmation']);
  assert.deepEqual(rolesOfJob('sav', ['suivi']), ['sav'], 'only confirmation ↔ suivi');
  assert.deepEqual(rolesOfJob('superviseur', ['suivi']), ['agent_manager']);
});

test('an agency: the manager’s three plans, « Fait aussi », his team paid once per order, and the admin as Directeur', async () => {
  const { PGlite } = await import('@electric-sql/pglite');
  const pg = new PGlite();
  const t = pgliteTenancy(pg as any);
  let clock = Date.now() + 5 * H;
  const now = () => clock;
  try {
    await migrate(t.shop('public'), (sql) => t.exec('public', sql));
    await seedBase(t.shop('public'), { ...OWNER, name: 'Amine' });
    await migrateAll(t);
    const { staff } = await staffLogin(t, OWNER.email, OWNER.password);
    const pctx: PCtx = { t, staff, now };
    const p = <T = any>(name: string, input: unknown = {}) => platformCall(name, pctx, input) as Promise<T>;
    const biz = (await p('p.plans.list')).find((x: any) => x.code === 'business');
    const made = await p('p.shops.create', { name: 'Boutique A', ownerName: 'Karim', ownerEmail: 'seller-mgr@example.dz', planId: biz.id, trialDays: 14 });
    if (made.mail?.token) await passwordFromLink(t, made.mail.token, PW);
    const store = Number(made.id);
    const mail = await startSignup(t, { name: 'Ala', email: 'chief-mgr@closer.dz', phone: tph(), password: PW, storeName: 'The Closer', language: 'fr', terms: true, kind: 'agency' }, null);
    const ag: any = await confirmSignup(t, (mail as any).token);
    const A = Number(ag.shop.id);
    await p('p.agencies.verify', { id: A, verified: true });
    const chief = await as(t, A, 'chief-mgr@closer.dz', PW, now);
    await chief.db.query('UPDATE profiles SET phone = $2 WHERE id = $1', [chief.session.profile.id, tph()]);
    await call('agency.prices', chief, { prices: PRICES });
    const seller = await as(t, store, 'seller-mgr@example.dz', PW, now);
    const link = (await call('partners.request', seller, { agencyId: A, tasks: ['confirmation', 'suivi', 'sav'], products: null })) as { id: number };
    await call('agency.answer', chief, { id: link.id, accept: true });
    const rpc = (ctx: Ctx, name: string, input: any = {}) => call(name, ctx, input) as Promise<any>;

    // one plan per job, then the admin's prices: Superviseur 30 DA per order, confirmation 100, suivi 60, Directeur 10
    await rpc(chief, 'management.rolePlans');
    const plans = (await rpc(chief, 'management.plans')).plans.filter((x: any) => x.kind === 'agent');
    const byTask = new Map<string, any>(plans.map((x: any) => [x.configuration.agentTask, x]));
    const plan = (task: string, rate: number) => ({ ...structuredClone(DEFAULT_MANAGEMENT_PLAN), agentTask: task, method: 'fixed' as const, trigger: 'delivered' as const, rate });
    for (const [task, rate] of [['superviseur', 30], ['confirmation', 100], ['suivi', 60], ['directeur', 10]] as const)
      await rpc(chief, 'management.planSave', { id: byTask.get(task).id, kind: 'agent', name: byTask.get(task).name, configuration: plan(task, rate) });
    const pid = (task: string) => byTask.get(task).id as number;

    // the agent manager: his three plans are asked for (here the suivi one is missing)
    const person = (name: string, job: string, roles: string[], plans: [string, number][]) =>
      rpc(chief, 'users.create', { phone: tph(), name, email: `${name.toLowerCase()}@closer.dz`, password: PW, roles, job, plans: plans.map(([task, planId]) => ({ task, planId })) });
    await assert.rejects(person('Sans', 'superviseur', ['agent_manager'], [['superviseur', pid('superviseur')], ['confirmation', pid('confirmation')]]), /plan de paie : Suivi/);
    const moh = await person('Moh', 'superviseur', ['agent_manager'], [['superviseur', pid('superviseur')], ['confirmation', pid('confirmation')], ['suivi', pid('suivi')]]);
    assert.deepEqual([...moh.roles].sort(), ['agent_manager']);
    // « Fait aussi le suivi »: her role is kept, and both plans are asked for
    await assert.rejects(person('Lina', 'confirmation', ['confirmation', 'suivi'], [['confirmation', pid('confirmation')]]), /plan de paie : Suivi/);
    const lina = await person('Lina', 'confirmation', ['confirmation', 'suivi'], [['confirmation', pid('confirmation')], ['suivi', pid('suivi')]]);
    assert.deepEqual([...lina.roles].sort(), ['confirmation', 'suivi']);
    // never another job's role by the back door
    const sara = await person('Sara', 'sav', ['sav', 'suivi', 'agent_manager'], [['sav', pid('sav')]]);
    assert.deepEqual(sara.roles, ['sav']);
    const nora = await person('Nora', 'confirmation', ['confirmation'], [['confirmation', pid('confirmation')]]);
    const sami = await person('Sami', 'suivi', ['suivi'], [['suivi', pid('suivi')]]);
    await rpc(chief, 'teams.place', { id: nora.id, boss: moh.id, people: null });
    await rpc(chief, 'teams.place', { id: sami.id, boss: moh.id, people: null });

    // Paie shows the manager's three plans
    const board = await rpc(chief, 'pay.board');
    const line = (id: number) => board.people.find((x: any) => x.id === id);
    assert.deepEqual(line(moh.id).required, ['superviseur', 'confirmation', 'suivi']);
    assert.deepEqual(line(moh.id).plans.map((x: any) => x.task).sort(), ['confirmation', 'suivi', 'superviseur']);
    assert.deepEqual(line(lina.id).required, ['confirmation', 'suivi']);

    // their profiles in the seller's store
    await syncAgency(t, A);
    const there = async (id: number) => Number((await seller.db.query('SELECT id FROM profiles WHERE agency_id = $1 AND agency_profile_id = $2', [A, id]))[0]?.id ?? 0);
    const [noraS, samiS, mohS] = [await there(nora.id), await there(sami.id), await there(moh.id)];
    assert.ok(noraS && samiS && mohS);

    // orders: A Nora confirmed; B Nora confirmed, alert, Sami « Relivrer »; C the store's own work, alert, Sami
    // « Relivrer »; D Moh confirmed himself; E Moh confirmed, alert, Sami « Relivrer »
    const product = Number((await seller.db.query("INSERT INTO products(name,sku,price) VALUES('Vélo','VELO',9000) RETURNING id"))[0].id);
    const order = async (agent: number | null) => {
      const o = await rpc(seller, 'orders.create', { customerName: 'Client', phone: `0662${String(++phoneN).padStart(6, '0')}`, wilayaId: 31, commune: 'Oran', items: [{ productId: product, variantId: null, qty: 1 }] });
      await seller.db.query("UPDATE orders SET conf_status='confirmed', confirmed_at=$2, agent_id=$3, conf_agency_id=$4, follow_agency_id=$5 WHERE id=$1", [o.id, new Date(clock - 4 * H).toISOString(), agent, agent ? A : null, A]);
      return Number(o.id);
    };
    const saved = async (id: number, by: number) => {
      await seller.db.query("INSERT INTO order_events (order_id, at, kind, to_value) VALUES ($1, $2, 'follow_status', 'alert')", [id, new Date(clock - 3 * H).toISOString()]);
      await seller.db.query("INSERT INTO order_events (order_id, at, user_id, kind, from_value, to_value) VALUES ($1, $2, $3, 'follow_status', 'alert', 'shipped')", [id, new Date(clock - 2 * H).toISOString(), by]);
    };
    const deliver = async (id: number, at: number) => {
      await seller.db.query("UPDATE orders SET follow_status='delivered', delivered_at=$2 WHERE id=$1", [id, new Date(at).toISOString()]);
      await seller.db.query("INSERT INTO order_events (order_id, at, kind, to_value) VALUES ($1, $2, 'follow_status', 'delivered')", [id, new Date(at).toISOString()]);
    };
    const oA = await order(noraS);
    const oB = await order(noraS);
    const oC = await order(null);
    const oD = await order(mohS);
    const oE = await order(mohS);
    await saved(oB, samiS);
    await saved(oC, samiS);
    await saved(oE, samiS);
    for (const [i, id] of [oA, oB, oC, oD, oE].entries()) await deliver(id, clock - (60 - i) * M);

    const letter = new Map<string, string>();
    for (const [l, id] of [['A', oA], ['B', oB], ['C', oC], ['D', oD], ['E', oE]] as const) letter.set(String((await seller.db.query('SELECT ref FROM orders WHERE id = $1', [id]))[0].ref), l);
    const earned = async (id: number) => {
      const r = await rpc(chief, 'pay.rows', { personId: id, from: new Date(clock - 30 * DAY).toISOString(), to: new Date(clock + DAY).toISOString() });
      return (r.rows ?? r).filter((x: any) => x.kind === 'order').map((x: any) => `${x.task} ${letter.get(x.ref)} ${x.amount}`).sort();
    };
    // Moh: his team's A, B (once, though confirmed and saved), C (saved), E (saved by Sami; Moh's own confirmation pays
    // his Confirmation plan); his own D and E are his Confirmation plan, never the Superviseur one
    assert.deepEqual(await earned(moh.id), ['confirmation D 100', 'confirmation E 100', 'superviseur A 30', 'superviseur B 30', 'superviseur C 30', 'superviseur E 30']);
    assert.deepEqual(await earned(nora.id), ['confirmation A 100', 'confirmation B 100']);
    assert.deepEqual(await earned(sami.id), ['suivi B 60', 'suivi C 60', 'suivi E 60']);

    // the agency's administrator names himself the Directeur: one per agency; Paie asks for his Directeur plan
    const admin = chief.session.profile.id;
    await rpc(chief, 'agency.jobs.meDirecteur', { on: true });
    assert.equal((await rpc(chief, 'agency.jobs.get')).people[String(admin)], 'directeur');
    assert.deepEqual((await rpc(chief, 'pay.board')).people.find((x: any) => x.id === admin)?.required, ['directeur']);
    await assert.rejects(person('Yacine', 'directeur', ['agent_manager'], [['directeur', pid('directeur')]]), /déjà un Directeur/);
    await rpc(chief, 'pay.assign', { personId: admin, task: 'directeur', planId: pid('directeur') });
    const mine = await rpc(chief, 'pay.rows', { personId: admin, from: new Date(clock - 30 * DAY).toISOString(), to: new Date(clock + DAY).toISOString() });
    // (his first Directeur plan counts from the start of the pay period, as every first plan: the agency's 5 deliveries)
    assert.deepEqual((mine.rows ?? mine).filter((x: any) => x.kind === 'order' && x.task === 'directeur').map((x: any) => x.amount), [10, 10, 10, 10, 10]);
    assert.ok((await chief.db.query('SELECT 1 FROM profiles WHERE id = $1 AND $2 = ANY(roles)', [admin, 'admin'])).length, 'he keeps every right');
    // leaving the job stops his Directeur plan — first: when saving the job then fails, he stays Directeur without its
    // plan (a red alert), never paid as Directeur without the job (second review, 10 Dec 2026)
    clock += M;
    const lastDir = async () => (await chief.db.query("SELECT configuration FROM pay_plan_terms WHERE profile_id = $1 AND task = 'directeur' ORDER BY effective_at DESC, id DESC LIMIT 1", [admin]))[0];
    await t.exec('public', `CREATE FUNCTION test_jobs_fail() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'saving the jobs fails (test)'; END $$;
      CREATE TRIGGER test_jobs_fail BEFORE UPDATE ON settings FOR EACH ROW WHEN (NEW.key = 'agencyJobs') EXECUTE FUNCTION test_jobs_fail();`);
    await assert.rejects(rpc(chief, 'agency.jobs.meDirecteur', { on: false }), /saving the jobs fails/);
    assert.equal((await rpc(chief, 'agency.jobs.get')).people[String(admin)], 'directeur', 'still the Directeur');
    assert.equal((await lastDir()).configuration, null, 'but his Directeur plan stopped');
    await t.exec('public', 'DROP TRIGGER test_jobs_fail ON settings; DROP FUNCTION test_jobs_fail();');
    await rpc(chief, 'agency.jobs.meDirecteur', { on: false });
    assert.equal((await rpc(chief, 'agency.jobs.get')).people[String(admin)], undefined);
    const last = (await chief.db.query("SELECT configuration FROM pay_plan_terms WHERE profile_id = $1 AND task = 'directeur' ORDER BY effective_at DESC, id DESC LIMIT 1", [admin]))[0];
    assert.equal(last.configuration, null, 'his Directeur plan stopped');
    // another person is the Directeur now: the admin cannot name himself
    await person('Yacine', 'directeur', ['agent_manager'], [['directeur', pid('directeur')]]);
    await assert.rejects(rpc(chief, 'agency.jobs.meDirecteur', { on: true }), /déjà un Directeur \(Yacine\)/);
    // only the administrator names himself
    const mohCtx = await as(t, A, 'moh@closer.dz', PW, now);
    await assert.rejects(rpc(mohCtx, 'agency.jobs.meDirecteur', { on: true }));
  } finally {
    await pg.close();
  }
});
