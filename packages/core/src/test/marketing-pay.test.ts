// A marketing agency's pay (the owner's choices of 17 Dec 2026: « 1 and two » — the team and the pay —, 5 « you choose
// per person », 2 « month total, the loss is carried »): each person's plan is any mix of a salary, an amount per ad set
// judged « réussi », a bonus after N réussis in a month and a % of the month's net profit of his ad sets (a loss carried
// to the next months). An Agent sponsor is paid on his own ad sets, a Superviseur on his team's (plus his own Agent
// sponsor plan), a Client manager on all the agency's at his seller; only the products the seller gives; a réussi is
// paid once, in the pay of the moment Pilotix first saw it so; an ad set that stopped before the plans is never paid.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { MARKETING_PAY_TASKS, marketingPlanMonth, payIsOn, payTasksIn } from '@pilotix/shared';
import { call, Ctx, login, migrate, migrateAll, PCtx, pgliteTenancy, platformCall, seedBase, shopCtx, shopStatus, staffLogin, Tenancy } from '../index';
import { confirmSignup, loadShop, passwordFromLink, startSignup } from '../platform';
import { mkCompute } from '../modules/marketers';

let phoneN = 0;
const tph = () => `075${String(++phoneN).padStart(7, '0')}`;
const OWNER = { email: 'owner@boutique.dz', password: 'Owner-Password-1' };
const PW = 'Marketer-Password-1';
const PRICES = { perConfirmed: 0, perDelivered: 200, perUpsell: 0, monthly: 0, bonusRate: { min: 0, amount: 0 }, bonusVolume: { above: 0, amount: 0 }, perSuccess: 15000, profitRate: 10 };
const HOUR = 3_600_000;
const NOW = Date.now();
/** The month (AAAA-MM, Algiers) `k` months before this one, and a day in it (its 15th, before now). */
const monthBack = (k: number) => {
  const d = new Date(NOW + HOUR);
  const x = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - k, 1));
  return x.toISOString().slice(0, 7);
};
const dayIn = (ym: string, day = 15) => `${ym}-${String(day).padStart(2, '0')}`;
const monthStart = (ym: string) => new Date(Date.parse(`${ym}-01T00:00:00Z`) - HOUR).toISOString();

async function as(t: Tenancy, shopId: number, email: string, password: string): Promise<Ctx> {
  const s = (await loadShop(t, { id: shopId }))!;
  const db = t.shop(s.schema);
  return { db, session: await login(db, email, password), now: () => NOW, emit: () => {}, shop: shopCtx(s, shopStatus(s, NOW, 3)), t };
}

/** A store, a marketing agency (checked by Pilotix) working for it on its Vélo and Casque (not its Gant). */
async function setup() {
  const { PGlite } = await import('@electric-sql/pglite');
  const t = pgliteTenancy(new PGlite() as any);
  await migrate(t.shop('public'), (sql) => t.exec('public', sql));
  await seedBase(t.shop('public'), { ...OWNER, name: 'Amine' });
  await migrateAll(t);
  const { staff } = await staffLogin(t, OWNER.email, OWNER.password);
  const pctx: PCtx = { t, staff, now: () => NOW };
  const p = <T = any>(name: string, input: unknown = {}) => platformCall(name, pctx, input) as Promise<T>;
  const biz = (await p('p.plans.list')).find((x: any) => x.code === 'business');
  const made = await p('p.shops.create', { name: 'Boutique Oran', ownerName: 'Karim', ownerEmail: 'karim@oran.dz', planId: biz.id, trialDays: 14 });
  await passwordFromLink(t, made.mail.token, PW);
  const s = (await loadShop(t, { id: made.id }))!;
  const sdb = t.shop(s.schema);
  await sdb.query(`INSERT INTO products (name, sku, price) VALUES ('Vélo', 'VELO', 9000), ('Casque', 'CASQUE', 3000), ('Gant', 'GANT', 1500)`);
  const pid = async (sku: string) => Number((await sdb.query('SELECT id FROM products WHERE sku = $1', [sku]))[0].id);
  const [velo, casque, gant] = [await pid('VELO'), await pid('CASQUE'), await pid('GANT')];
  const mail = await startSignup(t, { name: 'Yacine', email: 'chef@paie-ads.dz', phone: tph(), password: PW, storeName: 'Paie Ads', language: 'fr', terms: true, kind: 'marketer' }, null);
  const mk: any = await confirmSignup(t, (mail as any).token);
  const M = Number(mk.shop.id);
  await p('p.agencies.verify', { id: M, verified: true });
  const chief = await as(t, M, 'chef@paie-ads.dz', PW);
  await call('agency.prices', chief, { prices: PRICES });
  const admin = await as(t, s.id, 'karim@oran.dz', PW);
  const { id: linkId } = (await call('partners.request', admin, { agencyId: M, tasks: ['marketing'], products: [velo, casque] })) as any;
  await call('agency.answer', chief, { id: linkId, accept: true });
  return { t, M, chief, admin, store: { id: s.id, db: sdb, velo, casque, gant }, linkId: Number(linkId), mdb: t.shop(mk.shop.schema) };
}

const base = { method: 'none', trigger: 'delivered', rate: 0, tiers: [0, 0, 0], thresholds: [10000, 20000], monthly: 0, bonus: { enabled: false, threshold: 100, amount: 0 }, upsell: { enabled: false, method: 'qty', rate: 0, trigger: 'delivered', ruleVersion: 2 } };

test('a marketing agency’s pay jobs and plan pieces (shared rules)', () => {
  assert.equal(payIsOn({ kind: 'marketer', features: null }), true, 'a marketing agency pays its people');
  assert.deepEqual([...MARKETING_PAY_TASKS].sort(), ['client_manager', 'directeur', 'sponsor', 'superviseur']);
  // each job's plans: a Superviseur has two (his team, his own ad sets); people saved before jobs by their roles
  assert.deepEqual(payTasksIn('marketer', ['marketer'], false, 'sponsor'), ['sponsor']);
  assert.deepEqual(payTasksIn('marketer', ['marketer', 'agent_manager'], false, 'superviseur'), ['superviseur', 'sponsor']);
  assert.deepEqual(payTasksIn('marketer', ['marketer', 'agent_manager'], false, 'client_manager'), ['client_manager']);
  assert.deepEqual(payTasksIn('marketer', ['marketer'], false, null), ['sponsor']);
  assert.deepEqual(payTasksIn('marketer', ['marketer', 'agent_manager'], false, null), ['superviseur', 'sponsor']);
  assert.deepEqual(payTasksIn('marketer', ['admin'], false, null), [], 'its administrator: nothing unless he is the Directeur');
  assert.deepEqual(payTasksIn('marketer', ['marketer'], false, 'cm_contenu'), [], 'CM contenu: not paid yet');
  // a confirmation agency is unchanged
  assert.deepEqual(payTasksIn('agency', ['agent_manager'], false, 'superviseur'), ['superviseur', 'confirmation', 'suivi']);
  // a month of a plan: salary + per réussi + the bonus once N are reached + the % of the profit
  const p = { ...(base as any), agentTask: 'sponsor', monthly: 30000, perSuccess: 10000, profitRate: 10, successBonus: { after: 2, amount: 5000 } };
  assert.deepEqual(marketingPlanMonth(p, { wins: 2, profit: 100000 }), { salary: 30000, wins: 20000, bonus: 5000, share: 10000, total: 65000 });
  assert.deepEqual(marketingPlanMonth(p, { wins: 1, profit: -5000 }), { salary: 30000, wins: 10000, bonus: 0, share: 0, total: 40000 });
});

test('a marketing agency pays its people on their ad sets: per réussi, the bonus, the % of the profit with the loss carried', async () => {
  const { M, chief, admin, store, linkId, mdb } = await setup();
  const person = (name: string, job: string, extra: object = {}) =>
    call('users.create', chief, { phone: tph(), name, email: `${name.toLowerCase()}@paie-ads.dz`, password: PW, roles: ['admin'], job, ...extra }) as Promise<any>;
  const cm = await person('Kamel', 'client_manager', { sellers: [{ store: store.id, products: null }] });
  const sup = await person('Nadir', 'superviseur');
  const selma = await person('Selma', 'sponsor');
  const rami = await person('Rami', 'sponsor');
  await call('teams.place', chief, { id: sup.id, boss: cm.id, people: [selma.id] });
  await call('agency.setAgents', chief, { id: linkId, people: [cm.id, sup.id, selma.id, rami.id] });

  // a boutique's own marketer (one added before marketers had their own accounts) has no pay there: nothing to ask,
  // nothing earned (his pay is a marketing agency's)
  await call('users.create', admin, { phone: tph(), name: 'Mourad', email: 'mourad@oran.dz', password: PW, roles: ['confirmation'] });
  await store.db.query(`UPDATE profiles SET roles = '{marketer}' WHERE email = 'mourad@oran.dz'`);
  const storeMk = await as(admin.t!, store.id, 'mourad@oran.dz', PW);
  await assert.rejects(call('pay.ask', storeMk, { amount: 1000 }), /pas encore de plan de paie/);
  const mine: any = await call('pay.mine', storeMk, {});
  assert.deepEqual([mine.plans, mine.owed, mine.person.required], [[], 0, []]);

  // no plan made yet: no red alert, no morning push (the marketers already working are not told about a page they
  // never used); the board still shows who has none
  assert.deepEqual(((await call('pay.noPlan', chief, {})) as any).people, []);
  assert.deepEqual(((await call('pay.noPlanPush', chief, {})) as any).sent, 0);

  // its plans: a marketing plan's pieces only, in a marketing agency only
  const save = (name: string, configuration: object, ctx = chief, kind = 'agent') => call('management.planSave', ctx, { kind, name, configuration }) as Promise<any>;
  await assert.rejects(save('x', { ...base, agentTask: 'sponsor', method: 'fixed', rate: 100 }), /ne paie pas de commande/);
  await assert.rejects(save('x', { ...base, agentTask: 'confirmation' }), /n’existe pas dans une agence marketing/);
  await assert.rejects(save('x', { ...base, agentTask: 'sponsor', upsell: { ...base.upsell, enabled: true } }), /upsell/);
  await assert.rejects(save('x', { ...base, method: 'fixed', rate: 100 }, chief, 'billing'), /Vendeurs/);
  await assert.rejects(save('x', { ...base, agentTask: 'sponsor', perSuccess: 1000 }, admin), /agence marketing/, 'never in a store');
  const sponsorPlan = await save('Agent sponsor', { ...base, agentTask: 'sponsor', monthly: 30000, perSuccess: 10000, profitRate: 10, successBonus: { after: 2, amount: 5000 } });
  const supPlan = await save('Superviseur', { ...base, agentTask: 'superviseur', perSuccess: 3000 });
  const cmPlan = await save('Client manager', { ...base, agentTask: 'client_manager', perSuccess: 1000 });

  // who needs which plan: the Superviseur two (his team, his own ad sets)
  const b0: any = await call('pay.board', chief, {});
  const need = (id: number) => b0.alerts.noPlan.find((x: any) => x.id === id)?.missing ?? [];
  assert.deepEqual(need(sup.id).sort(), ['sponsor', 'superviseur']);
  assert.deepEqual(need(selma.id), ['sponsor']);
  assert.deepEqual(need(cm.id), ['client_manager']);
  for (const [id, task, plan] of [
    [selma.id, 'sponsor', sponsorPlan.id],
    [rami.id, 'sponsor', sponsorPlan.id],
    [sup.id, 'sponsor', sponsorPlan.id],
    [sup.id, 'superviseur', supPlan.id],
    [cm.id, 'client_manager', cmPlan.id],
  ] as const)
    await call('pay.assign', chief, { personId: id, task, planId: plan });
  await assert.rejects(call('pay.assign', chief, { personId: selma.id, task: 'superviseur', planId: supPlan.id }), /ne fait pas ce travail/);
  // their plans began two months ago (the month before last is the first one they cover whole)
  const [m0, m1, m2, m3] = [monthBack(3), monthBack(2), monthBack(1), monthBack(0)];
  await mdb.query('UPDATE pay_plan_terms SET effective_at = $1', [monthStart(m1)]);

  // the store's ad sets: Selma's Vélo one (a loss the month before last, a profit last month), her Casque one, Nadir's,
  // Rami's (raté), Selma's on the Gant (not given to the agency), and an old winner of hers that stopped before the plans
  const inStore = async (email: string) => Number((await store.db.query('SELECT id FROM profiles WHERE email = $1', [email]))[0].id);
  const [sSelma, sNadir, sRami] = [await inStore('selma@paie-ads.dz'), await inStore('nadir@paie-ads.dz'), await inStore('rami@paie-ads.dz')];
  const sets: [string, number, number, [string, number][]][] = [
    ['AS-S1', sSelma, store.velo, [[dayIn(m1), 4000], [dayIn(m2), 2000]]],
    ['AS-S2', sSelma, store.casque, [[dayIn(m3, 1), 1000]]],
    ['AS-N', sNadir, store.casque, [[dayIn(m3, 1), 1000]]],
    ['AS-R', sRami, store.casque, [[dayIn(m3, 1), 1000]]],
    ['AS-X', sSelma, store.gant, [[dayIn(m3, 1), 1000]]],
    ['AS-OLD', sSelma, store.casque, [[dayIn(m0), 1000]]],
  ];
  for (const [id, who, product, days] of sets) {
    await store.db.query(`INSERT INTO adsets (id, name, campaign, product_ids, marketer_id, status) VALUES ($1, $1, 'Test', $2, $3, 'PAUSED')`, [id, [product], who]);
    for (const [day, cents] of days) await store.db.query(`INSERT INTO ad_insights (day, adset_id, spend_cents, impressions, clicks, purchases) VALUES ($1, $2, $3, 1000, 10, 1)`, [day, id, cents]);
  }
  for (const ym of [m0, m1, m2, m3]) await store.db.query('INSERT INTO fx_rates (ym, rate) VALUES ($1, 250) ON CONFLICT (ym) DO NOTHING', [ym]);
  // last month's Vélo orders, delivered: AS-S1's profit
  await store.db.query(`INSERT INTO customers (phone, name, wilaya_id) VALUES ('0550000001', 'Client', 16)`);
  const cust = Number((await store.db.query(`SELECT id FROM customers WHERE phone = '0550000001'`))[0].id);
  for (let k = 0; k < 5; k++) {
    const at = new Date(Date.parse(`${dayIn(m2, 10 + k)}T10:00:00Z`)).toISOString();
    const o = (
      await store.db.query(
        `INSERT INTO orders (ref, customer_id, customer_name, phone, wilaya_id, conf_status, follow_status, subtotal, total, delivery_cost, created_at, confirmed_at, delivered_at)
         VALUES ($1, $2, 'Client', '0550000001', 16, 'confirmed', 'delivered', 9000, 9000, 500, $3, $3, $3) RETURNING id`,
        [`MKP-${k}`, cust, at],
      )
    )[0];
    await store.db.query(`INSERT INTO order_items (order_id, product_id, name, qty, unit_price, purchase_price) VALUES ($1, $2, 'Vélo', 1, 9000, 4000)`, [o.id, store.velo]);
  }
  // the seller judges them: all réussis but Rami's
  await call('mk.force', admin, { ids: ['AS-S1', 'AS-S2', 'AS-N', 'AS-X', 'AS-OLD'], st: 'ok' });
  await call('mk.force', admin, { ids: ['AS-R'], st: 'ko' });

  const nadir = await as(chief.t!, M, 'nadir@paie-ads.dz', PW);
  const me = async (email: string) => (await call('pay.mine', await as(chief.t!, M, email, PW), {})) as any;
  const open = (v: any) => v.rows.filter((r: any) => r.kind === 'adset' || r.kind === 'bonus');

  // Selma: her two réussis on given products (never the Gant's, never the old winner), and her bonus with the second
  const s1 = await me('selma@paie-ads.dz');
  const sRows = open(s1);
  assert.deepEqual(sRows.filter((r: any) => r.kind === 'adset').map((r: any) => [r.adsetId, r.amount, r.task]).sort(), [['AS-S1', 10000, 'sponsor'], ['AS-S2', 10000, 'sponsor']]);
  assert.deepEqual(sRows.filter((r: any) => r.kind === 'bonus').map((r: any) => [r.amount, r.qty]), [[5000, 2]]);
  // Nadir: his own réussi on his Agent sponsor plan; Selma's two on his Superviseur plan, never Rami's
  const n1 = await call('pay.mine', nadir, {}) as any;
  assert.deepEqual(open(n1).map((r: any) => [r.task, r.adsetId, r.amount, r.agent]).sort(), [['sponsor', 'AS-N', 10000, null], ['superviseur', 'AS-S1', 3000, 'Selma'], ['superviseur', 'AS-S2', 3000, 'Selma']]);
  // his « Son équipe »: what Selma brought him
  assert.deepEqual(n1.team.map((x: any) => [x.name, x.orders, x.amount]), [['Selma', 2, 6000]]);
  // Kamel: every réussi of the agency at his seller (on the products given; not the old one)
  const k1 = await me('kamel@paie-ads.dz');
  assert.deepEqual(open(k1).map((r: any) => r.adsetId).sort(), ['AS-N', 'AS-S1', 'AS-S2']);
  assert.ok(open(k1).every((r: any) => r.amount === 1000 && r.task === 'client_manager'));
  // Rami: nothing but his salary
  assert.deepEqual(open(await me('rami@paie-ads.dz')), []);

  // a réussi is paid once, as first seen: the seller's later change does not take it back, a new look adds nothing
  await call('mk.force', admin, { ids: ['AS-S2'], st: null });
  const s2 = await me('selma@paie-ads.dz');
  assert.equal(open(s2).length, 3);
  assert.equal((await mdb.query('SELECT count(*)::int AS n FROM mk_pay_wins'))[0].n, 4, 'AS-S1, AS-S2, AS-N, AS-X (seen, never paid: not a given product)');

  // the % of the profit: month by month, a loss carried (the month before last's loss is made up before her 10 %)
  const r = await mkCompute(store.db, NOW);
  const net = (ym: string) => Math.round(r.months.get('AS-S1')?.get(ym) ? r.months.get('AS-S1')!.get(ym)!.avant - r.months.get('AS-S1')!.get(ym)!.spDa : 0);
  const [n1m, n2m] = [net(m1), net(m2)];
  assert.ok(n1m < 0 && n2m > -n1m, `a loss, then a bigger profit (${n1m}, ${n2m})`);
  const shares = s2.rows.filter((x: any) => x.kind === 'profit');
  assert.deepEqual(shares, [], 'the open period holds no month over');
  const led: any = await call('pay.board', chief, {});
  const sel = led.people.find((x: any) => x.id === selma.id);
  // ready: the two months over — 2 salaries, and 10 % of last month's profit above the loss carried
  const expectShare = Math.round(((n1m + n2m) * 10) / 100);
  assert.equal(sel.ready.total, 30000 + 30000 + expectShare);
  const slip: any = await call('pay.slip', chief, { month: m2, personId: selma.id });
  assert.deepEqual(slip.rows.filter((x: any) => x.kind === 'profit').map((x: any) => [x.task, x.amount, x.product]), [['sponsor', expectShare, m2]]);
  const slip1: any = await call('pay.slip', chief, { month: m1, personId: selma.id });
  assert.deepEqual(slip1.rows.filter((x: any) => x.kind === 'profit'), [], 'a month in loss pays no share');

  // the agency's net profit (Paie et tarifs › Charges) counts its people's pay by job, the Agent sponsors on their line
  const np: any = await call('management.netProfit', chief, { month: m2 });
  const line = (k: string) => np.groups.find((g: any) => g.key === k)?.amount ?? 0;
  assert.equal(line('sponsor'), 30000 * 2 + expectShare, 'the two Agent sponsors’ salaries and Selma’s share');
  // (a person's pay goes on his job's line: Nadir's own Agent sponsor salary is on the Superviseurs' line)
  assert.equal(line('superviseur'), 30000);
  assert.equal(np.received, 0);

  // paying Selma keeps the months' nets as they were: a late change never moves a paid share; Rami paid at the same
  // moment keeps his, never one over the other's (an agency pays from « Paiement agence »: its money is outside Pilotix)
  const ramiReady = led.people.find((x: any) => x.id === rami.id).ready.total;
  await Promise.all([
    call('pay.pay', chief, { kind: 'pay', personId: selma.id, caisse: 'main', amount: sel.ready.total }),
    call('pay.pay', chief, { kind: 'pay', personId: rami.id, caisse: 'main', amount: ramiReady }),
  ]);
  const kept = (await mdb.query(`SELECT value FROM settings WHERE key = 'mkProfitNets'`))[0]?.value;
  const k = typeof kept === 'string' ? JSON.parse(kept) : kept;
  assert.equal(k[`${selma.id}:sponsor`][m2].net, n2m);
  assert.deepEqual(Object.keys(k[`${rami.id}:sponsor`] ?? {}).sort(), [m1, m2]);

  // a réussi first seen by a look that began before a period closed and ended after its pay: written at the start of
  // the next period (paid there), never inside the paid one (lost)
  await store.db.query(`INSERT INTO adsets (id, name, campaign, product_ids, marketer_id, status) VALUES ('AS-S3', 'AS-S3', 'Test', $1, $2, 'PAUSED')`, [[store.casque], sSelma]);
  await store.db.query(`INSERT INTO ad_insights (day, adset_id, spend_cents, impressions, clicks, purchases) VALUES ($1, 'AS-S3', 1000, 1000, 10, 1)`, [dayIn(m2, 20)]);
  await call('mk.force', admin, { ids: ['AS-S3'], st: 'ok' });
  const paidEnd = Date.parse(monthStart(m3));
  const selmaCtx = await as(chief.t!, M, 'selma@paie-ads.dz', PW);
  await call('pay.mine', { ...selmaCtx, now: () => paidEnd - HOUR }, {});
  const seen = (await mdb.query(`SELECT seen_at FROM mk_pay_wins WHERE adset_id = 'AS-S3'`))[0];
  assert.ok(seen, 'seen by the early look');
  assert.equal(new Date(seen.seen_at).getTime(), paidEnd);
  assert.deepEqual(open(await me('selma@paie-ads.dz')).filter((r: any) => r.kind === 'adset').map((r: any) => r.adsetId).sort(), ['AS-S1', 'AS-S2', 'AS-S3'], 'to pay in the open period');
});
