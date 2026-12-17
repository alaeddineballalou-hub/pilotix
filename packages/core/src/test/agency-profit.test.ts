// An agency's net profit and its Directeur's share (the owner, 9–10 Dec 2026): « salaire + 30 % from net profit after all
// charge ». Money in = the sellers' bills marked « reçu » in the month; money out = the team's pay (Paie et tarifs), the
// agents' bonuses and the charges typed in Paie et tarifs › Charges; a loss is carried; the share of month M is a line of
// M's own pay from December 2026 (the owner, 12 Dec 2026, choice 1), of his pay on the 1st of M+1 before; once that pay
// is paid, month M's charges are locked.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DEFAULT_MANAGEMENT_PLAN } from '@pilotix/shared';
import { call, Ctx, login, migrate, migrateAll, PCtx, pgliteTenancy, platformCall, seedBase, shopCtx, shopStatus, staffLogin, Tenancy } from '../index';
import { profitShares } from '../modules/agencyprofit';
import { termsOf } from '../modules/pay';
import { confirmSignup, loadShop, passwordFromLink, startSignup } from '../platform';

let phoneN = 0;
const tph = () => `075${String(++phoneN).padStart(7, '0')}`;
const OWNER = { email: 'owner@profit.dz', password: 'Owner-Password-1' };
const PW = 'Agence-Password-1';
const PRICES = { perConfirmed: 0, perDelivered: 150, perUpsell: 50, monthly: 0, bonusRate: { min: 70, amount: 20 }, bonusVolume: { above: 0, amount: 0 } };
/** a moment, Algiers time (UTC+1) */
const at = (s: string) => Date.parse(`${s}+01:00`);

async function as(t: Tenancy, shopId: number, email: string, password: string, now: () => number): Promise<Ctx> {
  const s = (await loadShop(t, { id: shopId }))!;
  const db = t.shop(s.schema);
  return { db, session: await login(db, email, password), now, emit: () => {}, shop: shopCtx(s, shopStatus(s, now(), 3)), t };
}

test('agency profit: the Directeur gets 30 % of the net profit (sellers paid − pay − charges), a loss carried; charges locked once paid', async () => {
  const { PGlite } = await import('@electric-sql/pglite');
  const pg = new PGlite();
  const t = pgliteTenancy(pg as any);
  // the setup at today's time (sign-up links check the real clock); the plans are then dated back to 1 Oct below
  let clock = Date.now();
  const now = () => clock;
  try {
    await migrate(t.shop('public'), (sql) => t.exec('public', sql));
    await seedBase(t.shop('public'), { ...OWNER, name: 'Amine' });
    await migrateAll(t);
    const { staff } = await staffLogin(t, OWNER.email, OWNER.password);
    const pctx: PCtx = { t, staff, now };
    const p = <T = any>(name: string, input: unknown = {}) => platformCall(name, pctx, input) as Promise<T>;
    const biz = (await p('p.plans.list')).find((x: any) => x.code === 'business');
    const made = await p('p.shops.create', { name: 'Boutique A', ownerName: 'Karim', ownerEmail: 'seller-profit@example.dz', planId: biz.id, trialDays: 90 });
    if (made.mail?.token) await passwordFromLink(t, made.mail.token, PW);
    const store = Number(made.id);
    const mail = await startSignup(t, { name: 'Hamza', email: 'chief-profit@closer.dz', phone: tph(), password: PW, storeName: 'The Closer', language: 'fr', terms: true, kind: 'agency' }, null);
    const ag: any = await confirmSignup(t, (mail as any).token);
    const A = Number(ag.shop.id);
    await p('p.agencies.verify', { id: A, verified: true });
    // the months below run past a trial: both spaces never expire here
    await t.platform.query('UPDATE platform.shops SET never_expires = true WHERE id = ANY($1)', [[A, store]]);
    const chief = await as(t, A, 'chief-profit@closer.dz', PW, now);
    await chief.db.query('UPDATE profiles SET phone = $2 WHERE id = $1', [chief.session.profile.id, tph()]);
    await call('agency.prices', chief, { prices: PRICES });
    const seller = await as(t, store, 'seller-profit@example.dz', PW, now);
    const link = (await call('partners.request', seller, { agencyId: A, tasks: ['confirmation', 'suivi'], products: null })) as { id: number };
    await call('agency.answer', chief, { id: link.id, accept: true });
    const rpc = (ctx: Ctx, name: string, input: any = {}) => call(name, ctx, input) as Promise<any>;
    const plan = (task: string, extra: object) => ({ ...structuredClone(DEFAULT_MANAGEMENT_PLAN), agentTask: task, method: 'none' as const, rate: 0, ...extra });

    // a share of the profit: the Directeur's plan only, with a salary, never per order
    await assert.rejects(rpc(chief, 'management.planSave', { name: 'X', kind: 'agent', configuration: plan('confirmation', { trigger: 'confirmed', profitRate: 30 }) }), /réservée au plan du Directeur/);
    await assert.rejects(rpc(chief, 'management.planSave', { name: 'X', kind: 'agent', configuration: plan('directeur', { trigger: 'delivered', method: 'fixed', rate: 10, profitRate: 30 }) }), /salaire fixe/);

    // the Directeur: 50 000 DA a month + 30 % of the net profit; an agent: 100 000 DA a month
    await rpc(chief, 'management.rolePlans');
    const plans = (await rpc(chief, 'management.plans')).plans.filter((x: any) => x.kind === 'agent');
    const of = (task: string) => plans.find((x: any) => x.configuration.agentTask === task);
    await rpc(chief, 'management.planSave', { id: of('directeur').id, kind: 'agent', name: 'Plan Directeur', configuration: plan('directeur', { trigger: 'delivered', monthly: 50_000, profitRate: 30 }) });
    await rpc(chief, 'management.planSave', { id: of('confirmation').id, kind: 'agent', name: 'Plan Agent confirmation', configuration: plan('confirmation', { trigger: 'confirmed', monthly: 100_000 }) });
    const person = async (name: string, job: string) =>
      (await rpc(chief, 'users.create', { phone: tph(), name, email: `${name.toLowerCase()}@closer.dz`, password: PW, roles: ['confirmation'], job, plans: [{ task: job, planId: of(job).id }] })) as { id: number };
    const dir = await person('Yacine', 'directeur');
    const nora = await person('Nora', 'confirmation');
    // their plans started on 1 October
    await chief.db.query("UPDATE pay_plan_terms SET effective_at = $2 WHERE profile_id = ANY($1)", [[dir.id, nora.id], new Date(at('2026-10-01T00:00:00')).toISOString()]);

    // the sellers' bills marked « reçu »: 300 000 DA on 5 Oct, 400 000 DA on 3 Dec (a bill counts in the month it was received)
    const bill = (month: string, amount: number, received: string) =>
      t.platform.query(`INSERT INTO platform.agency_bills (link_id, month, amount, details, status, requested_at, paid_at, received_at) VALUES ($1, $2, $3, '{}'::jsonb, 'received', $4, $4, $4)`, [link.id, month, amount, new Date(at(received)).toISOString()]);
    await bill('2026-09', 300_000, '2026-10-05T12:00:00');
    await bill('2026-11', 400_000, '2026-12-03T12:00:00');
    // a bill asked for but not paid counts nothing
    await t.platform.query(`INSERT INTO platform.agency_bills (link_id, month, amount, details, status) VALUES ($1, '2026-10', 999999, '{}'::jsonb, 'requested')`, [link.id]);

    clock = at('2027-01-10T10:00:00');
    // the charges: rent 20 000 in October, internet 10 000 in November
    await rpc(chief, 'management.chargeAdd', { month: '2026-10', label: 'Loyer', amount: 20_000 });
    await rpc(chief, 'management.chargeAdd', { month: '2026-11', label: 'Internet', amount: 10_000, note: 'Djezzy' });
    await assert.rejects(rpc(chief, 'management.chargeAdd', { month: '2027-02', label: 'Loyer', amount: 1 }), /pas encore commencé/);

    const view = (month: string) => rpc(chief, 'management.netProfit', { month });
    const group = (v: any, key: string) => v.groups.find((g: any) => g.key === key).amount;
    // October: 300 000 − (50 000 + 100 000) − 20 000 = 130 000 → 30 % = 39 000
    const oct = await view('2026-10');
    assert.equal(oct.received, 300_000);
    assert.equal(group(oct, 'confirmation'), 100_000);
    assert.equal(group(oct, 'directeur'), 50_000, 'his salary is a cost; never his share');
    assert.deepEqual(oct.groups.map((g: any) => g.key), ['confirmation', 'suivi', 'sav', 'bonus', 'superviseur', 'client_manager', 'directeur', 'other'], 'no Agent sponsors’ line: a marketing agency’s only');
    assert.equal(oct.chargesTotal, 20_000);
    assert.equal(oct.net, 130_000);
    assert.deepEqual(oct.shares.map((s: any) => [s.name, s.rate, s.carried, s.base, s.amount]), [['Yacine', 30, 0, 130_000, 39_000]]);
    // November: 0 − 150 000 − 10 000 = −160 000 → no share; his share of October (a line of 1 Nov) is not a cost of November
    const nov = await view('2026-11');
    assert.equal(group(nov, 'directeur'), 50_000);
    assert.equal(nov.net, -160_000);
    assert.equal(nov.shares[0].amount, 0);
    // December: 400 000 − 150 000 = 250 000, but the 160 000 lost is made up first → 30 % of 90 000 = 27 000
    const dec = await view('2026-12');
    assert.equal(dec.net, 250_000);
    assert.deepEqual([dec.shares[0].carried, dec.shares[0].base, dec.shares[0].amount], [160_000, 90_000, 27_000]);

    // his pay: October's share is a line on the 1st of November, next to his salary; from December 2026 a month's share
    // is a line of that month's own pay, at its very end (the owner, 12 Dec 2026, choice 1)
    const lines = async (from: string, to: string) =>
      ((await rpc(chief, 'pay.rows', { personId: dir.id, from: new Date(at(from)).toISOString(), to: new Date(at(to)).toISOString() })) as any[])
        .map((r: any) => [r.kind, r.product, r.amount])
        .sort();
    assert.deepEqual(await lines('2026-11-01T00:00:00', '2026-12-01T00:00:00'), [['profit', '2026-10', 39_000], ['salary', '', 50_000]]);
    assert.deepEqual(await lines('2026-12-01T00:00:00', '2027-01-01T00:00:00'), [['profit', '2026-12', 27_000], ['salary', '', 50_000]], 'December’s share in December; November, a month in loss: none');
    assert.deepEqual(await lines('2027-01-01T00:00:00', '2027-02-01T00:00:00'), [['salary', '', 50_000]]);
    // Paie by month (the owner, 10 Dec 2026): November is his salary and October's share (its line of 1 Nov), apart
    const month = await rpc(chief, 'pay.month', { month: '2026-11' });
    assert.equal(month.running, false);
    const ym = month.people.find((x: any) => x.id === dir.id);
    assert.deepEqual([ym.salaire, ym.part, ym.autres, ym.total], [50_000, 39_000, 0, 89_000]);
    assert.equal(month.people.find((x: any) => x.id === nora.id).salaire, 100_000);
    assert.equal(month.totals.total, 189_000);
    // an agent has no share line
    assert.ok(!((await rpc(chief, 'pay.rows', { personId: nora.id, from: new Date(at('2026-11-01T00:00:00')).toISOString(), to: new Date(at('2026-12-01T00:00:00')).toISOString() })) as any[]).some((r: any) => r.kind === 'profit'));
    // the agency's other money pages count his share as a monthly line, with his salary — never as an order's fee (no
    // order, no product named « 2026-10 »)
    const money = await rpc(chief, 'agency.money', { month: '2026-11' });
    const yacine = money.agents.find((a: any) => a.name === 'Yacine');
    assert.deepEqual([yacine.salary, yacine.commissions, yacine.orders], [89_000, 0, 0]);
    const caisse = await rpc(chief, 'agency.caisse', { month: '2026-11' });
    assert.deepEqual([caisse.totals.salaire, caisse.totals.part, caisse.totals.pay], [150_000, 39_000, 189_000], 'the two salaries and his share');
    assert.ok(!JSON.stringify(caisse).includes('2026-10'), 'no line named after a month');

    // once his pay holding October's share (1 Nov) is paid, October's charges are locked; November's are not
    await chief.db.query(`INSERT INTO pay_payments (profile_id, kind, period_from, period_to, amount, caisse, status) VALUES ($1, 'pay', $2, $3, 89000, 'main', 'paid')`, [
      dir.id,
      new Date(at('2026-11-01T00:00:00')).toISOString(),
      new Date(at('2026-12-01T00:00:00')).toISOString(),
    ]);
    assert.equal((await view('2026-10')).locked, true);
    await assert.rejects(rpc(chief, 'management.chargeAdd', { month: '2026-10', label: 'Électricité', amount: 5_000 }), /déjà payée/);
    await assert.rejects(rpc(chief, 'management.chargeDelete', { id: oct.charges[0].id }), /déjà payée/);
    const extra = await rpc(chief, 'management.chargeAdd', { month: '2026-11', label: 'Électricité', amount: 5_000 });
    await rpc(chief, 'management.chargeDelete', { id: extra.id });

    // a weekly pay (its period of 28 Dec – 4 Jan runs past the 1st): no share of December before December is over
    const { acompte } = await rpc(chief, 'pay.board');
    await rpc(chief, 'pay.settings', { calendar: { every: 'week', weekday: 1 }, acompte });
    clock = at('2026-12-30T10:00:00');
    let open = await rpc(chief, 'pay.person', { personId: dir.id });
    assert.ok(!open.rows.some((r: any) => r.kind === 'profit'), 'December still runs: no share yet');
    assert.equal(open.open.earned, 50_000, 'only January’s salary (on the 1st, in this period)');
    clock = at('2026-12-31T23:59:00');
    open = await rpc(chief, 'pay.person', { personId: dir.id });
    assert.ok(!open.rows.some((r: any) => r.kind === 'profit'), 'a minute before the end of December: no share yet');
    clock = at('2027-01-01T00:00:00');
    open = await rpc(chief, 'pay.person', { personId: dir.id });
    assert.deepEqual(open.rows.filter((r: any) => r.kind === 'profit').map((r: any) => [r.product, r.at]), [['2026-12', new Date(at('2027-01-01T00:00:00') - 1).toISOString()]], 'December over: its share, on its last moment');
    clock = at('2027-01-02T10:00:00');
    open = await rpc(chief, 'pay.person', { personId: dir.id });
    assert.deepEqual(open.rows.filter((r: any) => r.kind === 'profit').map((r: any) => [r.product, r.amount]), [['2026-12', 27_000]]);
    assert.equal(open.open.earned, 77_000);
    await rpc(chief, 'pay.settings', { calendar: { every: 'month', day: 1 }, acompte });
    clock = at('2027-01-10T10:00:00');

    // his pay of December paid from Paie on 10 Jan: it holds November's share line (1 Dec: none, a loss) and December's
    // own share (31 Dec), and keeps both months' nets at once (pay.pay) — a late change to either shows on its page,
    // never in a share
    const dready = (await rpc(chief, 'pay.person', { personId: dir.id })).ready;
    assert.equal(dready.total, 77_000, 'his December salary and December’s share');
    await rpc(chief, 'pay.pay', { kind: 'pay', personId: dir.id, caisse: 'main', amount: 77_000 });
    await chief.db.query(`INSERT INTO agency_charges (month, label, amount) VALUES ('2026-11', 'Oubli', 40000)`);
    await chief.db.query(`INSERT INTO agency_charges (month, label, amount) VALUES ('2026-12', 'Oubli', 100000)`);
    const nov2 = await view('2026-11');
    assert.deepEqual([nov2.locked, nov2.net, nov2.paidNet], [true, -200_000, -160_000]);
    const dec2 = await view('2026-12');
    assert.deepEqual(
      [dec2.locked, dec2.net, dec2.paidNet, dec2.shares[0].carried, dec2.shares[0].base, dec2.shares[0].amount],
      [true, 150_000, 250_000, 160_000, 90_000, 27_000],
    );

    // his pay of January paid on 2 Feb: his salary only (December's share was in December's pay)
    clock = at('2027-02-02T10:00:00');
    const ready = (await rpc(chief, 'pay.person', { personId: dir.id })).ready;
    assert.equal(ready.total, 50_000, 'his January salary only');
    await rpc(chief, 'pay.pay', { kind: 'pay', personId: dir.id, caisse: 'main', amount: 50_000 });
    clock = at('2027-01-10T10:00:00');

    // no charge while a Directeur's pay is being made (pay.pay holds « pay:<his id> »)
    await chief.db.query(`INSERT INTO action_locks (key, user_id) VALUES ($1, NULL)`, [`pay:${dir.id}`]);
    await assert.rejects(rpc(chief, 'management.chargeAdd', { month: '2027-01', label: 'Loyer', amount: 1_000 }), /paiement du Directeur est en cours/);
    await chief.db.query(`DELETE FROM action_locks WHERE key = $1`, [`pay:${dir.id}`]);

    // a share plan given on the 20th starts with the month after (as the salaries): its first month is November
    const given20th = ((await termsOf(chief.db, [dir.id])).get(dir.id) ?? []).map((x) => ({ ...x, at: at('2026-10-20T09:00:00') }));
    assert.equal((await profitShares(chief.db, given20th, '2026-12', clock))[0].month, '2026-11');

    // the agency's admin only (the owner, 10 Dec 2026): never a person he gave the pay to (« Accès »), the Directeur
    // included, never an agent, never a store
    await rpc(chief, 'pay.accessSet', { personId: dir.id, on: true });
    const boss = await as(t, A, 'yacine@closer.dz', PW, now);
    await rpc(boss, 'pay.board');
    await assert.rejects(rpc(boss, 'management.netProfit', { month: '2026-10' }), /Accès refusé/);
    await assert.rejects(rpc(boss, 'management.chargeAdd', { month: '2026-12', label: 'Loyer', amount: 1 }), /Accès refusé/);
    await assert.rejects(rpc(boss, 'management.chargeDelete', { id: oct.charges[0].id }), /Accès refusé/);
    const agent = await as(t, A, 'nora@closer.dz', PW, now);
    await assert.rejects(rpc(agent, 'management.netProfit', { month: '2026-10' }), /Accès refusé/);
    await assert.rejects(rpc(seller, 'management.netProfit', { month: '2026-10' }), /Réservé à une agence/);
  } finally {
    await pg.close();
  }
});
