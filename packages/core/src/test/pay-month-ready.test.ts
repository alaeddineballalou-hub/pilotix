// A monthly pay is the month itself, ready on its day of the month after (the owner, 12 Dec 2026: « we count november
// and it ready on the 8th and december its ready on the 8 of next month but on the 8th whats ready is last month the
// 1 - 7 does not count its not ready », his choice 1: for every monthly pay, never paid before its day). Before, a pay
// ran from the 8th to the 7th: the first days of a month and its salary were paid with the month before.
// Names and amounts here are made up.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DEFAULT_MANAGEMENT_PLAN } from '@pilotix/shared';
import { call, Ctx, login, migrate, migrateAll, pgliteTenancy, provisionShop, seedBase, shopCtx, shopStatus } from '../index';
import { recordPayment } from '../modules/pay';

const PW = 'Boutique-Owner-Password-123';
const plan = (rate: number, task: 'confirmation' | 'superviseur' = 'confirmation') => ({ ...structuredClone(DEFAULT_MANAGEMENT_PLAN), agentTask: task, method: 'fixed' as const, trigger: 'delivered' as const, rate });
const salary = (monthly: number) => ({ ...plan(0, 'superviseur'), method: 'none' as const, monthly });
// Algiers is UTC+1: a day's midnight there
const alg = (day: string) => new Date(Date.parse(`${day}T00:00:00.000Z`) - 3_600_000).toISOString();

async function shop(day: number) {
  const { PGlite } = await import('@electric-sql/pglite');
  const pg = new PGlite();
  const t = pgliteTenancy(pg as any);
  await migrate(t.shop('public'), (s) => t.exec('public', s));
  await seedBase(t.shop('public'), { name: 'Pilotix', email: 'platform@example.dz', password: PW });
  await migrateAll(t);
  const bplan = (await t.platform.query("SELECT id FROM platform.plans WHERE code='business'"))[0];
  const store = await provisionShop(t, { name: 'Shop', owner: { name: 'Owner', email: 'owner@example.dz' }, password: PW, verified: true, kind: 'store', planId: Number(bplan.id), trialDays: 30 });
  // 11 Dec 2026, 10:00 in Algiers
  const clock = { now: Date.parse('2026-12-11T09:00:00.000Z') };
  const admin: Ctx = { db: t.shop(store.schema), session: await login(t.shop(store.schema), 'owner@example.dz', PW), shop: shopCtx(store, shopStatus(store, clock.now, 3)), t, now: () => clock.now, emit: () => {} };
  const db = admin.db;
  const rpc = (name: string, input: any = {}) => call(name, admin, input) as Promise<any>;
  await db.query("UPDATE profiles SET phone='0710000001' WHERE id=$1", [admin.session.profile.id]);
  await rpc('pay.settings', { calendar: { every: 'month', day }, acompte: { max: 0, fromDay: 1 } });
  const product = Number((await db.query("INSERT INTO products(name,sku,price) VALUES('Vélo','VELO',9000) RETURNING id"))[0].id);
  let n = 0;
  /** An order confirmed by `agent`, delivered on `day` at 10:00 UTC. */
  const delivered = async (day: string, agent: number) => {
    n++;
    const o = await rpc('orders.create', { customerName: 'Client', phone: `0661${String(n).padStart(6, '0')}`, wilayaId: 31, commune: 'Oran', items: [{ productId: product, variantId: null, qty: 1 }] });
    const at = Date.parse(`${day}T10:00:00.000Z`);
    await db.query("UPDATE orders SET conf_status='confirmed', confirmed_at=$2, agent_id=$3, follow_status='delivered', delivered_at=$4 WHERE id=$1", [o.id, new Date(at - 86_400_000).toISOString(), agent, new Date(at).toISOString()]);
  };
  const person = async (name: string, roles: string[], plans: { task: string; planId: number }[]) => {
    n++;
    return (await rpc('users.create', { name, email: `${name.toLowerCase()}@example.dz`, phone: `0720${String(n).padStart(6, '0')}`, password: PW, roles, plans })).id as number;
  };
  const since = (id: number, task: string, day: string) => db.query('UPDATE pay_plan_terms SET effective_at = $3 WHERE profile_id = $1 AND task = $2', [id, task, alg(day)]);
  const line = async (id: number) => ((await rpc('pay.board')).people as any[]).find((p) => p.id === id);
  return { pg, db, admin, rpc, clock, delivered, person, since, line };
}

test('every month on the 8th: November is ready on 8 December, December on 8 January, never paid before its day', async () => {
  const s = await shop(8);
  const { db, rpc } = s;
  try {
    const conf = await rpc('management.planSave', { name: 'Conf 100', kind: 'agent', configuration: plan(100) });
    const sup = await rpc('management.planSave', { name: 'Chef 9000', kind: 'agent', configuration: salary(9000) });
    // a team lead: confirmation since 1 Nov, a monthly salary as superviseur since 1 Dec
    const lead = await s.person('Alpha', ['agent_manager'], [
      { task: 'confirmation', planId: conf.id },
      { task: 'superviseur', planId: sup.id },
    ]);
    await s.since(lead, 'confirmation', '2026-11-01');
    await s.since(lead, 'superviseur', '2026-12-01');
    await s.delivered('2026-11-20', lead);
    await s.delivered('2026-12-03', lead);
    await s.delivered('2026-12-09', lead);

    // 11 Dec: November is ready (since the 8th, without 1–7 Dec); December runs, its salary in it
    let l = await s.line(lead);
    assert.deepEqual(l.ready.periods.map((p: any) => [p.from, p.to, p.readyAt, p.net]), [[alg('2026-11-01'), alg('2026-12-01'), alg('2026-12-08'), 100]]);
    assert.equal(l.due, null);
    assert.deepEqual([l.open.from, l.open.to, l.open.readyAt, l.open.earned], [alg('2026-12-01'), alg('2027-01-01'), alg('2027-01-08'), 9200]);
    assert.equal(l.owed, 9300, 'one salary, never two');
    const mine: any = await call('pay.mine', { ...s.admin, session: await login(db, 'alpha@example.dz', PW) }, {});
    assert.deepEqual([mine.owed, mine.ready.total, mine.due, mine.open.readyAt], [9300, 100, null, alg('2027-01-08')]);

    // November paid on 9 Dec (as « Payer » records it): paid until 1 Dec
    await recordPayment(db, { personId: lead, kind: 'pay', from: alg('2026-11-01'), to: alg('2026-12-01'), amount: 100, caisse: 'main', by: s.admin.session.profile.id, at: alg('2026-12-09'), status: 'received' });

    // 3 Jan: December is closed but not ready before the 8th; January runs with its own salary
    s.clock.now = Date.parse('2027-01-03T09:00:00.000Z');
    l = await s.line(lead);
    assert.deepEqual([l.ready.total, l.ready.periods.length], [0, 0]);
    assert.deepEqual([l.due.from, l.due.to, l.due.readyAt, l.due.net], [alg('2026-12-01'), alg('2027-01-01'), alg('2027-01-08'), 9200]);
    assert.deepEqual([l.open.from, l.open.earned], [alg('2027-01-01'), 9000]);
    assert.equal(l.owed, 18200);
    await assert.rejects(rpc('pay.pay', { kind: 'pay', personId: lead, caisse: 'main', amount: 9200 }), /Pas encore prête : la paie du 1 déc\. – 31 déc\. est prête le 08\/01\/2027/);
    assert.equal((await db.query("SELECT count(*)::int AS n FROM pay_payments WHERE profile_id = $1 AND kind = 'pay'", [lead]))[0].n, 1, 'nothing paid');

    // 8 Jan, 00:00 in Algiers: December is ready
    s.clock.now = Date.parse(alg('2027-01-08')) + 60_000;
    l = await s.line(lead);
    assert.deepEqual([l.ready.total, l.ready.periods[0].from, l.ready.periods[0].to, l.due], [9200, alg('2026-12-01'), alg('2027-01-01'), null]);
  } finally {
    await s.pg.close();
  }
});

test('paid before the change, until the 8th: nothing is paid twice, the salary of the month after comes with its own month', async () => {
  const s = await shop(8);
  const { db, rpc } = s;
  try {
    const conf = await rpc('management.planSave', { name: 'Conf 100', kind: 'agent', configuration: plan(100) });
    const sup = await rpc('management.planSave', { name: 'Chef 9000', kind: 'agent', configuration: salary(9000) });
    const beta = await s.person('Beta', ['agent_manager'], [
      { task: 'confirmation', planId: conf.id },
      { task: 'superviseur', planId: sup.id },
    ]);
    await s.since(beta, 'confirmation', '2026-11-01');
    await s.since(beta, 'superviseur', '2026-11-01');
    await s.delivered('2026-11-20', beta);
    await s.delivered('2026-12-03', beta);
    await s.delivered('2026-12-09', beta);
    // paid on 8 Dec by the old days: 1 Nov – 7 Dec (20 Nov, 3 Dec, the salaries of November and December)
    await recordPayment(db, { personId: beta, kind: 'pay', from: alg('2026-11-01'), to: alg('2026-12-08'), amount: 18200, caisse: 'main', by: s.admin.session.profile.id, at: alg('2026-12-08'), status: 'received' });
    const l = await s.line(beta);
    assert.deepEqual([l.ready.total, l.due, l.open.from, l.open.earned], [0, null, alg('2026-12-08'), 100], 'only the 9 Dec order is left: no salary twice');
    // January's salary comes with January, ready on 8 February
    s.clock.now = Date.parse('2027-01-20T09:00:00.000Z');
    const j = await s.line(beta);
    assert.deepEqual([j.ready.total, j.open.from, j.open.earned, j.open.readyAt], [100, alg('2027-01-01'), 9000, alg('2027-02-08')]);
  } finally {
    await s.pg.close();
  }
});

test('more acomptes than a month earned: the rest comes off the month waiting for its day; a pay on the 1st is unchanged', async () => {
  const s = await shop(8);
  const { db, rpc } = s;
  try {
    const conf = await rpc('management.planSave', { name: 'Conf 100', kind: 'agent', configuration: plan(100) });
    const gamma = await s.person('Gamma', ['confirmation'], [{ task: 'confirmation', planId: conf.id }]);
    await s.since(gamma, 'confirmation', '2026-11-01');
    await s.delivered('2026-11-20', gamma);
    await s.delivered('2026-12-03', gamma);
    await s.delivered('2026-12-09', gamma);
    await recordPayment(db, { personId: gamma, kind: 'acompte', amount: 300, caisse: 'main', by: s.admin.session.profile.id, at: alg('2026-11-25'), status: 'received' });
    // 3 Jan: November (100 − 300) is ready at −200; December (200) waits for the 8th and carries it
    s.clock.now = Date.parse('2027-01-03T09:00:00.000Z');
    const l = await s.line(gamma);
    assert.deepEqual([l.ready.total, l.due.net, l.open.net, l.owed], [-200, 0, 0, 0]);
    await assert.rejects(rpc('pay.pay', { kind: 'pay', personId: gamma, caisse: 'main', amount: 100 }), /Rien n’est prêt à payer/, 'the month ready nets to less than nothing');
  } finally {
    await s.pg.close();
  }
  // every month on the 1st: the month just over is ready at once, as before
  const t = await shop(1);
  try {
    const conf = await t.rpc('management.planSave', { name: 'Conf 100', kind: 'agent', configuration: plan(100) });
    const delta = await t.person('Delta', ['confirmation'], [{ task: 'confirmation', planId: conf.id }]);
    await t.since(delta, 'confirmation', '2026-11-01');
    await t.delivered('2026-11-20', delta);
    t.clock.now = Date.parse(alg('2026-12-01')) + 60_000;
    const l = await t.line(delta);
    assert.deepEqual([l.ready.total, l.ready.periods[0].readyAt, l.due, l.open.readyAt], [100, alg('2026-12-01'), null, alg('2027-01-01')]);
  } finally {
    await t.pg.close();
  }
});
