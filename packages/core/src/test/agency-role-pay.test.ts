// An agency's pay per job (the owner, 9 Dec 2026: « include the pay plans for agent and our users, it should be created
// for each role »; then « we always choose the pay plan maybe its salaire fix maybe this maybe another »): Pilotix makes
// one plan for each open job; the admin picks how it pays. A Directeur is paid on every delivered order of the agency, a
// Client manager on his client's, a Superviseur on his team's, an SAV / réclamation agent on the « Commandes sauvées »
// he saved. A person saved before jobs existed keeps the pay of their roles.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DEFAULT_MANAGEMENT_PLAN, payTasksIn } from '@pilotix/shared';
import { call, Ctx, login, migrate, migrateAll, PCtx, pgliteTenancy, platformCall, seedBase, shopCtx, shopStatus, staffLogin, Tenancy } from '../index';
import { confirmSignup, loadShop, passwordFromLink, startSignup } from '../platform';
import { syncAgency } from '../modules/agencies';

let phoneN = 0;
const tph = () => `074${String(++phoneN).padStart(7, '0')}`;
const OWNER = { email: 'owner@pay-jobs.dz', password: 'Owner-Password-1' };
const PW = 'Agence-Password-1';
const PRICES = { perConfirmed: 0, perDelivered: 150, perUpsell: 50, monthly: 0, bonusRate: { min: 70, amount: 20 }, bonusVolume: { above: 0, amount: 0 } };
const DAY = 86_400_000;
const H = 3_600_000;
const M = 60_000;

async function as(t: Tenancy, shopId: number, email: string, password: string, now: () => number): Promise<Ctx> {
  const s = (await loadShop(t, { id: shopId }))!;
  const db = t.shop(s.schema);
  return { db, session: await login(db, email, password), now, emit: () => {}, shop: shopCtx(s, shopStatus(s, now(), 3)), t };
}

test('pay jobs: an agency person is paid for their job; a store never gets the agency-only jobs', () => {
  assert.deepEqual(payTasksIn('agency', ['agent_manager'], false, 'directeur'), ['directeur']);
  assert.deepEqual(payTasksIn('agency', ['agent_manager'], false, 'client_manager'), ['client_manager']);
  // the agent manager's three plans (the owner, 10 Dec 2026: « agent manager he has thre plan »)
  assert.deepEqual(payTasksIn('agency', ['agent_manager'], false, 'superviseur'), ['superviseur', 'confirmation', 'suivi']);
  assert.deepEqual(payTasksIn('agency', ['agent_manager'], true, 'superviseur'), ['superviseur', 'confirmation', 'suivi'], 'all three asked for');
  assert.deepEqual(payTasksIn('agency', ['sav'], false, 'reclamation'), ['reclamation']);
  assert.deepEqual(payTasksIn('agency', ['confirmation'], false, 'cold_calls'), [], 'Bientôt: no pay yet');
  // no job saved: as before (confirmation and suivi)
  assert.deepEqual(payTasksIn('agency', ['confirmation', 'suivi']), ['confirmation', 'suivi']);
  assert.deepEqual(payTasksIn('store', ['admin'], true), ['confirmation', 'suivi', 'superviseur', 'depot']);
});

test('pay jobs: one plan made for each open job, the Directeur, Client manager, Superviseur and SAV paid on their own orders', async () => {
  const { PGlite } = await import('@electric-sql/pglite');
  const pg = new PGlite();
  const t = pgliteTenancy(pg as any);
  // late enough in the day that the orders' hours stay in today's pay period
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
    const stores: number[] = [];
    for (const [i, name] of ['Boutique A', 'Boutique B'].entries()) {
      const made = await p('p.shops.create', { name, ownerName: 'Karim', ownerEmail: `seller-payjobs-${i}@example.dz`, planId: biz.id, trialDays: 14 });
      if (made.mail?.token) await passwordFromLink(t, made.mail.token, PW);
      stores.push(Number(made.id));
    }
    const mail = await startSignup(t, { name: 'Hamza', email: 'chief-payjobs@closer.dz', phone: tph(), password: PW, storeName: 'The Closer', language: 'fr', terms: true, kind: 'agency' }, null);
    const ag: any = await confirmSignup(t, (mail as any).token);
    const A = Number(ag.shop.id);
    await p('p.agencies.verify', { id: A, verified: true });
    const chief = await as(t, A, 'chief-payjobs@closer.dz', PW, now);
    await chief.db.query("UPDATE profiles SET phone = $2 WHERE id = $1", [chief.session.profile.id, tph()]);
    await call('agency.prices', chief, { prices: PRICES });
    const sellers: Ctx[] = [];
    for (const [i, id] of stores.entries()) {
      const seller = await as(t, id, `seller-payjobs-${i}@example.dz`, PW, now);
      const link = (await call('partners.request', seller, { agencyId: A, tasks: ['confirmation', 'suivi', 'sav'], products: null })) as { id: number };
      await call('agency.answer', chief, { id: link.id, accept: true });
      sellers.push(seller);
    }
    const rpc = (ctx: Ctx, name: string, input: any = {}) => call(name, ctx, input) as Promise<any>;

    // a plan for a job of the agency cannot be made in a store
    const plan = (task: string, extra: object = {}) => ({ ...structuredClone(DEFAULT_MANAGEMENT_PLAN), agentTask: task, method: 'fixed' as const, trigger: 'delivered' as const, rate: 0, ...extra });
    await sellers[0].db.query("UPDATE profiles SET phone = $1 WHERE phone IS NULL", [tph()]);
    await assert.rejects(rpc(sellers[0], 'management.planSave', { name: 'X', kind: 'agent', configuration: plan('directeur', { rate: 10 }) }), /seulement dans une agence/);
    await assert.rejects(rpc(chief, 'management.planSave', { name: 'X', kind: 'agent', configuration: plan('sav', { trigger: 'confirmed', rate: 10 }) }), /à la livraison/);

    // Pilotix makes one plan for each open job (cold calls and CM seller: « Bientôt »), once
    await rpc(chief, 'agency.jobs.turn', { job: 'reclamation', on: false });
    assert.equal((await rpc(chief, 'management.rolePlans')).made, 6);
    assert.equal((await rpc(chief, 'management.rolePlans')).made, 0, 'twice: nothing more');
    const plans = (await rpc(chief, 'management.plans')).plans.filter((x: any) => x.kind === 'agent');
    const byTask = new Map<string, any>(plans.map((x: any) => [x.configuration.agentTask, x]));
    assert.deepEqual([...byTask.keys()].sort(), ['client_manager', 'confirmation', 'directeur', 'sav', 'suivi', 'superviseur']);
    assert.equal(byTask.get('directeur').name, 'Plan Directeur');
    assert.equal(byTask.get('directeur').configuration.method, 'none', 'made as a salary of 0: the admin picks how it pays');
    await rpc(chief, 'agency.jobs.turn', { job: 'reclamation', on: true });
    assert.equal((await rpc(chief, 'management.rolePlans')).made, 1, 'turned on: its plan is made');

    // the admin picks how each pays: Directeur 10 DA per order, Client manager 20, Superviseur 30, SAV 40 + a salary
    const set = async (task: string, configuration: object) => rpc(chief, 'management.planSave', { id: byTask.get(task).id, kind: 'agent', name: byTask.get(task).name, configuration: plan(task, configuration) });
    await set('directeur', { rate: 10 });
    await set('client_manager', { rate: 20 });
    await set('superviseur', { rate: 30 });
    await set('sav', { rate: 40, monthly: 5000 });
    await set('confirmation', { rate: 100 });

    // people, each given their job's plan (the only one: the form picks it)
    const made = async (name: string, job: string, task: string, extra: object = {}) =>
      (await rpc(chief, 'users.create', { phone: tph(), name, email: `${name.toLowerCase()}@closer.dz`, password: PW, roles: ['confirmation'], job, plans: [{ task, planId: byTask.get(task).id }], ...extra })) as { id: number };
    await assert.rejects(rpc(chief, 'users.create', { phone: tph(), name: 'Sans', email: 'sans@closer.dz', password: PW, roles: ['confirmation'], job: 'directeur' }), /plan de paie : Directeur/);
    const dir = await made('Yacine', 'directeur', 'directeur');
    const cm = await made('Sofiane', 'client_manager', 'client_manager', { sellers: [{ store: stores[0], products: null }] });
    // (an agent manager: his three plans, 10 Dec 2026)
    const sup = (await rpc(chief, 'users.create', { phone: tph(), name: 'Riad', email: 'riad@closer.dz', password: PW, roles: ['agent_manager'], job: 'superviseur', plans: ['superviseur', 'confirmation', 'suivi'].map((task) => ({ task, planId: byTask.get(task).id })) })) as { id: number };
    const nora = await made('Nora', 'confirmation', 'confirmation');
    const sav = await made('Leila', 'sav', 'sav');
    await rpc(chief, 'teams.place', { id: nora.id, boss: sup.id, people: null });

    // their profiles in the sellers' stores (made when the agency's team changes)
    await syncAgency(t, A);
    const there = async (s: Ctx, id: number) => Number((await s.db.query('SELECT id FROM profiles WHERE agency_id = $1 AND agency_profile_id = $2', [A, id]))[0]?.id ?? 0);
    const noraA = await there(sellers[0], nora.id);
    const savA = await there(sellers[0], sav.id);
    const supA = await there(sellers[0], sup.id);
    assert.ok(noraA && savA && supA, 'the agency people have a profile in the seller’s store');

    // orders: in store A, Nora confirms two, both delivered; one of them was an alert Leila (SAV) saved with « Relivrer »;
    // in store B, one order the agency confirmed, delivered
    const productIn = async (s: Ctx) => Number((await s.db.query("INSERT INTO products(name,sku,price) VALUES('Vélo','VELO',9000) RETURNING id"))[0].id);
    // (Nora's went to Riad first, her agent manager: his box is his pay — the owner, 11 Dec 2026)
    const order = async (s: Ctx, product: number, agent: number | null, box: number | null = null) => {
      const o = await rpc(s, 'orders.create', { customerName: 'Client', phone: `0661${String(++phoneN).padStart(6, '0')}`, wilayaId: 31, commune: 'Oran', items: [{ productId: product, variantId: null, qty: 1 }] });
      await s.db.query("UPDATE orders SET conf_status='confirmed', confirmed_at=$2, agent_id=$3, conf_agency_id=$4, follow_agency_id=$4, conf_manager_id=$5 WHERE id=$1", [o.id, new Date(clock - 4 * H).toISOString(), agent, A, box]);
      return Number(o.id);
    };
    const deliver = async (s: Ctx, id: number, at: number) => {
      await s.db.query("UPDATE orders SET follow_status='delivered', delivered_at=$2 WHERE id=$1", [id, new Date(at).toISOString()]);
      await s.db.query("INSERT INTO order_events (order_id, at, kind, to_value) VALUES ($1, $2, 'follow_status', 'delivered')", [id, new Date(at).toISOString()]);
    };
    const pA = await productIn(sellers[0]);
    const pB = await productIn(sellers[1]);
    const o1 = await order(sellers[0], pA, noraA, supA);
    const o2 = await order(sellers[0], pA, noraA, supA);
    const o3 = await order(sellers[1], pB, null);
    await sellers[0].db.query("INSERT INTO order_events (order_id, at, kind, to_value) VALUES ($1, $2, 'follow_status', 'alert')", [o2, new Date(clock - 3 * H).toISOString()]);
    await sellers[0].db.query("INSERT INTO order_events (order_id, at, user_id, kind, from_value, to_value) VALUES ($1, $2, $3, 'follow_status', 'alert', 'shipped')", [o2, new Date(clock - 2 * H).toISOString(), savA]);
    await deliver(sellers[0], o1, clock - 60 * M);
    await deliver(sellers[0], o2, clock - 50 * M);
    await deliver(sellers[1], o3, clock - 40 * M);

    const earned = async (id: number) => {
      const r = await rpc(chief, 'pay.rows', { personId: id, from: new Date(clock - 30 * DAY).toISOString(), to: new Date(clock + DAY).toISOString() });
      return (r.rows ?? r).filter((x: any) => x.kind === 'order').map((x: any) => [x.task, x.ref ? 'o' : '', x.amount]).sort();
    };
    // Directeur: every delivered order of the agency, both stores (3 × 10)
    assert.deepEqual(await earned(dir.id), [['directeur', 'o', 10], ['directeur', 'o', 10], ['directeur', 'o', 10]]);
    // Client manager: his client's only (store A: 2 × 20)
    assert.deepEqual(await earned(cm.id), [['client_manager', 'o', 20], ['client_manager', 'o', 20]]);
    // Superviseur: the orders in his agent manager box (Nora's 2 × 30)
    assert.deepEqual(await earned(sup.id), [['superviseur', 'o', 30], ['superviseur', 'o', 30]]);
    // each names Nora as the agency knows her (the seller's store has its own id for her: 12 Dec 2026)
    const teamRows = async () => ((await rpc(chief, 'pay.rows', { personId: sup.id, from: new Date(clock - 30 * DAY).toISOString(), to: new Date(clock + DAY).toISOString() })) as any[]).filter((x) => x.task === 'superviseur');
    assert.deepEqual((await teamRows()).map((x) => [x.agent, x.agentId]), [['Nora', nora.id], ['Nora', nora.id]]);
    // SAV: the one he saved (40), never the other
    assert.deepEqual(await earned(sav.id), [['sav', 'o', 40]]);
    // Nora: her own confirmations (2 × 100)
    assert.deepEqual(await earned(nora.id), [['confirmation', 'o', 100], ['confirmation', 'o', 100]]);

    // review fixes (9 Dec 2026):
    // an order whose fault was the Confirmation's (no_conf_pay) pays no Directeur either
    await sellers[1].db.query('UPDATE orders SET no_conf_pay = true WHERE id = $1', [o3]);
    assert.equal((await earned(dir.id)).length, 2);
    // another agency's parcel never pays this agency's SAV agent, even saved by him
    await sellers[0].db.query('UPDATE orders SET conf_agency_id = NULL, follow_agency_id = NULL WHERE id = $1', [o2]);
    assert.deepEqual(await earned(sav.id), []);
    await sellers[0].db.query('UPDATE orders SET conf_agency_id = $2, follow_agency_id = $2 WHERE id = $1', [o2, A]);
    // a job change ends the old job's plan: the Directeur moved to SAV is no longer paid as Directeur
    clock += M;
    await rpc(chief, 'users.update', { id: dir.id, job: 'sav', plans: [{ task: 'sav', planId: byTask.get('sav').id }] });
    const last = async (task: string) => (await chief.db.query('SELECT configuration FROM pay_plan_terms WHERE profile_id = $1 AND task = $2 ORDER BY effective_at DESC, id DESC LIMIT 1', [dir.id, task]))[0];
    assert.equal((await last('directeur')).configuration, null, 'his Directeur plan stopped');
    assert.ok((await last('sav')).configuration, 'his SAV plan started');
    // a plan the admin archived is not made again
    await rpc(chief, 'management.planArchive', { id: byTask.get('reclamation')?.id ?? (await rpc(chief, 'management.plans')).plans.find((x: any) => x.configuration.agentTask === 'reclamation').id });
    assert.equal((await rpc(chief, 'management.rolePlans')).made, 0);
    // a parcel in his Suivi box that Nora saved (she sends an alert back on the road with « Relivrer »), not confirmed by
    // his team: his Superviseur row names her too
    const o4 = await order(sellers[0], pA, null);
    await sellers[0].db.query("UPDATE orders SET follow_agency_id = $2, follow_manager_id = $3 WHERE id = $1", [o4, A, supA]);
    await sellers[0].db.query("INSERT INTO order_events (order_id, at, kind, to_value) VALUES ($1, $2, 'follow_status', 'alert')", [o4, new Date(clock - 3 * H).toISOString()]);
    await sellers[0].db.query("INSERT INTO order_events (order_id, at, user_id, kind, from_value, to_value) VALUES ($1, $2, $3, 'follow_status', 'alert', 'shipped')", [o4, new Date(clock - 2 * H).toISOString(), noraA]);
    await deliver(sellers[0], o4, clock - 20 * M);
    const saved = (await teamRows()).filter((x) => x.orderId === o4);
    assert.deepEqual(saved.map((x) => [x.amount, x.agent, x.agentId]), [[30, 'Nora', nora.id]]);
  } finally {
    await pg.close();
  }
});
