// Changing a plan from a day not paid yet (the owner, 10 Dec 2026: « i can always change the plan when we chasnge it app
// ask if it counts last month with that or we use the old plan for past month did not pay »; his design 5 « Date au
// choix »). « Aujourd'hui » counts the new plan from now, as before; a day of the time not paid yet counts it from
// there. Days already paid never change, and the plans it replaces stay written (voided), never counted again.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DEFAULT_MANAGEMENT_PLAN } from '@pilotix/shared';
import { call, Ctx, login, migrate, migrateAll, pgliteTenancy, provisionShop, seedBase, shopCtx, shopStatus } from '../index';
import { withActionLock } from '../rpc';
import { recordPayment } from '../modules/pay';

const PW = 'Boutique-Owner-Password-123';
const plan = (rate: number) => ({ ...structuredClone(DEFAULT_MANAGEMENT_PLAN), agentTask: 'confirmation' as const, method: 'fixed' as const, trigger: 'delivered' as const, rate });
// Algiers is UTC+1: a day's midnight there
const alg = (day: string) => new Date(Date.parse(`${day}T00:00:00.000Z`) - 3_600_000).toISOString();

test('a changed plan counts from today, or from a day not paid yet; paid days never change', async () => {
  const { PGlite } = await import('@electric-sql/pglite');
  const pg = new PGlite();
  const t = pgliteTenancy(pg as any);
  try {
    await migrate(t.shop('public'), (s) => t.exec('public', s));
    await seedBase(t.shop('public'), { name: 'Pilotix', email: 'platform@example.dz', password: PW });
    await migrateAll(t);
    const bplan = (await t.platform.query("SELECT id FROM platform.plans WHERE code='business'"))[0];
    const store = await provisionShop(t, { name: 'Baby Joy', owner: { name: 'Ala Owner', email: 'ala@example.dz' }, password: PW, verified: true, kind: 'store', planId: Number(bplan.id), trialDays: 30 });
    // 10 Dec 2026, 13:00 in Algiers; pay every month on the 1st
    let clock = Date.parse('2026-12-10T12:00:00.000Z');
    const admin: Ctx = { db: t.shop(store.schema), session: await login(t.shop(store.schema), 'ala@example.dz', PW), shop: shopCtx(store, shopStatus(store, clock, 3)), t, now: () => clock, emit: () => {} };
    const db = admin.db;
    const rpc = (name: string, input: any = {}) => call(name, admin, input) as Promise<any>;
    await db.query("UPDATE profiles SET phone='0710000001' WHERE id=$1", [admin.session.profile.id]);
    const a = await rpc('management.planSave', { name: 'Conf 100', kind: 'agent', configuration: plan(100) });
    const b = await rpc('management.planSave', { name: 'Conf 300', kind: 'agent', configuration: plan(300) });

    // Adel: « Conf 100 » since 1 Nov; two orders delivered in November (paid), two in December (not paid yet)
    const adel = await rpc('users.create', { name: 'Adel', email: 'adel@example.dz', phone: '0710000002', password: PW, roles: ['confirmation'], plans: [{ task: 'confirmation', planId: a.id }] });
    await db.query('UPDATE pay_plan_terms SET effective_at = $2 WHERE profile_id = $1', [adel.id, alg('2026-11-01')]);
    const product = Number((await db.query("INSERT INTO products(name,sku,price) VALUES('Vélo','VELO',9000) RETURNING id"))[0].id);
    for (const [i, day] of ['2026-11-10', '2026-11-20', '2026-12-03', '2026-12-08'].entries()) {
      const o = await rpc('orders.create', { customerName: 'Client', phone: `066100000${i + 1}`, wilayaId: 31, commune: 'Oran', items: [{ productId: product, variantId: null, qty: 1 }] });
      const at = Date.parse(`${day}T10:00:00.000Z`);
      await db.query("UPDATE orders SET conf_status='confirmed', confirmed_at=$2, agent_id=$3, follow_status='delivered', delivered_at=$4 WHERE id=$1", [o.id, new Date(at - 86_400_000).toISOString(), adel.id, new Date(at).toISOString()]);
    }
    await recordPayment(db, { personId: adel.id, kind: 'pay', from: alg('2026-11-01'), to: alg('2026-12-01'), amount: 200, caisse: 'main', by: admin.session.profile.id, at: alg('2026-12-02'), status: 'received' });
    const line = async () => ((await rpc('pay.board')).people as any[]).find((p) => p.id === adel.id);
    const rows = async () => ((await rpc('pay.person', { personId: adel.id })).rows as any[]).filter((r) => r.kind === 'order').map((r) => r.amount).sort();
    let l = await line();
    assert.equal(l.paidUntil, alg('2026-12-01'), 'the time not paid yet starts on 1 Dec');
    assert.deepEqual([l.open.earned, l.ready.total], [200, 0]);

    // the days already paid, a day to come, a first plan: refused
    await assert.rejects(rpc('pay.assign', { personId: adel.id, task: 'confirmation', planId: b.id, from: alg('2026-11-15') }), /déjà payés : choisissez une date à partir du 01\/12\/2026/);
    await assert.rejects(rpc('pay.assign', { personId: adel.id, task: 'confirmation', planId: b.id, from: alg('2026-12-11') }), /aujourd’hui ou un jour passé/);
    const nora = await rpc('users.create', { name: 'Nora', email: 'nora@example.dz', phone: '0710000003', password: PW, roles: ['confirmation', 'suivi'], plans: [{ task: 'confirmation', planId: a.id }] });
    const s = await rpc('management.planSave', { name: 'Suivi 50', kind: 'agent', configuration: { ...plan(50), agentTask: 'suivi' } });
    await assert.rejects(rpc('pay.assign', { personId: nora.id, task: 'suivi', planId: s.id, from: alg('2026-12-05') }), /premier plan/);

    // Adel being paid at that moment: a change from a past day waits (second review, 10 Dec 2026: the days it reads as not
    // paid yet must stay so until it is written)
    await withActionLock(db, `pay:${adel.id}`, admin.session.profile.id, 'busy', async () => {
      await assert.rejects(rpc('pay.assign', { personId: adel.id, task: 'confirmation', planId: b.id, from: alg('2026-12-01') }), /paiement de cette personne est en cours/);
    });

    // « Aujourd'hui »: the December orders stay on the old plan
    await rpc('pay.assign', { personId: adel.id, task: 'confirmation', planId: b.id });
    assert.deepEqual(await rows(), [100, 100]);
    // since 1 Dec (not paid yet): both December orders on « Conf 300 »; the plan of today is replaced, kept written
    clock += 60_000;
    await rpc('pay.assign', { personId: adel.id, task: 'confirmation', planId: b.id, from: alg('2026-12-01') });
    assert.deepEqual(await rows(), [300, 300]);
    l = await line();
    assert.deepEqual([l.open.earned, l.ready.total], [600, 0]);
    assert.deepEqual(l.plans.map((x: any) => [x.task, x.name]), [['confirmation', 'Conf 300']]);
    const terms = await db.query('SELECT name, effective_at, voided_at FROM pay_plan_terms WHERE profile_id = $1 ORDER BY id', [adel.id]);
    assert.deepEqual(terms.map((x: any) => [x.name, x.voided_at !== null]), [['Conf 100', false], ['Conf 300', true], ['Conf 300', false]]);
    // another day (5 Dec): before it « Conf 300 », from it « Conf 100 »
    clock += 60_000;
    await rpc('pay.assign', { personId: adel.id, task: 'confirmation', planId: a.id, from: alg('2026-12-05') });
    assert.deepEqual(await rows(), [100, 300]);
    // November, paid, never changes
    const paid = (await rpc('pay.person', { personId: adel.id })).payments.filter((x: any) => x.kind === 'pay');
    assert.deepEqual(paid.map((x: any) => [x.amount, x.from, x.to]), [[200, alg('2026-11-01'), alg('2026-12-01')]]);
    assert.equal((await line()).ready.total, 0);
  } finally {
    await pg.close();
  }
});
