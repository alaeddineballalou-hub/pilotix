// Paie › « Corriger », « Archiver » and the people at 0 DA (the owner, 11 Dec 2026: « remove any payment for rayan make it
// 0 the payment should be editable and can be archived for the one we do not need and always people with 0 pay we do not
// show them »):
// - a pay not paid yet (ready, or the period running) is set to the amount the owner types, with a reason: the difference
//   is written as its own line (who, when, why), undone while that pay is not paid, never touching what was counted;
// - rayan, turned off before 11 Dec 2026 (the day he left unknown), still had 5 000 DA ready: set to 0, he leaves Paie;
// - a plan only people who left still have (rayan's « Agent de confirmation ») can be archived; their copies keep counting.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DEFAULT_MANAGEMENT_PLAN } from '@pilotix/shared';
import { call, Ctx, login, migrate, migrateAll, pgliteTenancy, provisionShop, seedBase, shopCtx, shopStatus } from '../index';
import { recordPayment } from '../modules/pay';

const PW = 'Boutique-Owner-Password-123';
const plan = (rate: number, task: 'confirmation' | 'suivi' = 'confirmation') => ({ ...structuredClone(DEFAULT_MANAGEMENT_PLAN), agentTask: task, method: 'fixed' as const, trigger: 'delivered' as const, rate });
const salary = (monthly: number) => ({ ...plan(0, 'suivi'), method: 'none' as const, monthly });
// Algiers is UTC+1: a day's midnight there
const alg = (day: string) => new Date(Date.parse(`${day}T00:00:00.000Z`) - 3_600_000).toISOString();

async function shop() {
  const { PGlite } = await import('@electric-sql/pglite');
  const pg = new PGlite();
  const t = pgliteTenancy(pg as any);
  await migrate(t.shop('public'), (s) => t.exec('public', s));
  await seedBase(t.shop('public'), { name: 'Pilotix', email: 'platform@example.dz', password: PW });
  await migrateAll(t);
  const bplan = (await t.platform.query("SELECT id FROM platform.plans WHERE code='business'"))[0];
  const store = await provisionShop(t, { name: 'The Closer', owner: { name: 'Ala Owner', email: 'ala@example.dz' }, password: PW, verified: true, kind: 'store', planId: Number(bplan.id), trialDays: 30 });
  // 11 Dec 2026, 10:00 in Algiers; pay every month on the 8th (as THE CLOSER)
  const clock = { now: Date.parse('2026-12-11T09:00:00.000Z') };
  const admin: Ctx = { db: t.shop(store.schema), session: await login(t.shop(store.schema), 'ala@example.dz', PW), shop: shopCtx(store, shopStatus(store, clock.now, 3)), t, now: () => clock.now, emit: () => {} };
  const db = admin.db;
  const rpc = (name: string, input: any = {}) => call(name, admin, input) as Promise<any>;
  await db.query("UPDATE profiles SET phone='0710000001' WHERE id=$1", [admin.session.profile.id]);
  await rpc('pay.settings', { calendar: { every: 'month', day: 8 }, acompte: { max: 0, fromDay: 1 } });
  const product = Number((await db.query("INSERT INTO products(name,sku,price) VALUES('Vélo','VELO',9000) RETURNING id"))[0].id);
  let n = 0;
  /** An order confirmed by `agent`, delivered on `day` at 10:00 UTC. */
  const delivered = async (day: string, agent: number) => {
    n++;
    const o = await rpc('orders.create', { customerName: 'Client', phone: `0661${String(n).padStart(6, '0')}`, wilayaId: 31, commune: 'Oran', items: [{ productId: product, variantId: null, qty: 1 }] });
    const at = Date.parse(`${day}T10:00:00.000Z`);
    await db.query("UPDATE orders SET conf_status='confirmed', confirmed_at=$2, agent_id=$3, follow_status='delivered', delivered_at=$4 WHERE id=$1", [o.id, new Date(at - 86_400_000).toISOString(), agent, new Date(at).toISOString()]);
    return Number(o.id);
  };
  const person = async (name: string, roles: string[], plans: { task: string; planId: number }[]) => {
    n++;
    return (await rpc('users.create', { name, email: `${name.toLowerCase()}@example.dz`, phone: `0720${String(n).padStart(6, '0')}`, password: PW, roles, plans })).id as number;
  };
  const since = (id: number, task: string, day: string) => db.query('UPDATE pay_plan_terms SET effective_at = $3 WHERE profile_id = $1 AND task = $2', [id, task, alg(day)]);
  const line = async (id: number) => ((await rpc('pay.board')).people as any[]).find((p) => p.id === id);
  const money = async (id: number) => {
    const l = await line(id);
    return l ? [l.ready.total, l.open.earned] : null;
  };
  return { pg, t, db, admin, rpc, clock, delivered, person, since, line, money };
}

test('« Corriger »: rayan, gone with 5 000 DA ready, set to 0 leaves Paie; the line says who, when and why, and can be undone', async () => {
  const s = await shop();
  const { db, rpc } = s;
  try {
    const five = await rpc('management.planSave', { name: 'Agent de suivi', kind: 'agent', configuration: salary(5000) });
    const rayan = await s.person('Rayan', ['suivi'], [{ task: 'suivi', planId: five.id }]);
    await s.since(rayan, 'suivi', '2026-11-08');
    // turned off before 11 Dec 2026 (the day he left is unknown), his plans stopped today: December's salary stays ready
    await db.query('UPDATE profiles SET active = false WHERE id = $1', [rayan]);
    await rpc('pay.assign', { personId: rayan, task: 'suivi', planId: null });
    let r = await s.line(rayan);
    assert.deepEqual([r.off, r.ready.total, r.open.earned], [{ leftAt: null, archived: false }, 5000, 0]);

    // refused: no reason, the same amount, a period with nothing ready
    await assert.rejects(rpc('pay.correct', { personId: rayan, part: 'ready', amount: 0, reason: ' ' }), /raison/);
    await assert.rejects(rpc('pay.correct', { personId: rayan, part: 'ready', amount: 5000, reason: 'Parti' }), /déjà 5000 DA/);
    assert.equal((await db.query('SELECT count(*)::int AS n FROM pay_corrections'))[0].n, 0, 'nothing written');

    // set to 0: nothing owed any more, off the list
    const done = await rpc('pay.correct', { personId: rayan, part: 'ready', amount: 0, reason: 'Parti avant le 1er décembre' });
    assert.deepEqual([done.was, done.amount], [5000, 0]);
    assert.equal(await s.line(rayan), undefined, 'nothing owed: no longer in « Partis »');
    // the month shows it: salary 5 000, correction −5 000, total 0 (the screen leaves out who is at 0)
    const dec = (await rpc('pay.month', { month: '2026-12' })).people.find((p: any) => p.id === rayan);
    assert.deepEqual([dec.salaire, dec.correction, dec.total], [5000, -5000, 0]);
    // his page: the correction, what was to pay and what was set, why, who, and that it can still be undone
    const page = await rpc('pay.person', { personId: rayan });
    assert.equal(page.ready.total, 0);
    assert.equal(page.ready.periods[0].corrected, -5000);
    const c = page.corrections[0];
    assert.deepEqual([c.amount, c.was, c.made, c.reason, c.by, c.part, c.from, c.to, c.voidedAt, c.paid], [-5000, 5000, 0, 'Parti avant le 1er décembre', 'Ala Owner', 'ready', alg('2026-11-08'), alg('2026-12-08'), null, false]);
    assert.equal(c.at, new Date(Date.parse(alg('2026-12-08')) - 1).toISOString(), 'inside the pay it corrects (its last moment)');

    // undone: the 5 000 DA are back, the line stays written (who undid it, when), never counted again
    await rpc('pay.correctUndo', { correctionId: c.id });
    r = await s.line(rayan);
    assert.equal(r.ready.total, 5000);
    const again = (await rpc('pay.person', { personId: rayan })).corrections[0];
    assert.deepEqual([again.id, again.voidedBy, !!again.voidedAt], [c.id, 'Ala Owner', true]);
    await assert.rejects(rpc('pay.correctUndo', { correctionId: c.id }), /déjà annulée/);
  } finally {
    await s.pg.close();
  }
});

test('« Corriger »: the pay is paid with the corrected amount, the period running too; a paid correction stays; only the pay managers, never their own pay', async () => {
  const s = await shop();
  const { db, rpc } = s;
  try {
    const conf = await rpc('management.planSave', { name: 'Plan de confirmation', kind: 'agent', configuration: plan(100) });
    const sofia = await s.person('Sofia', ['confirmation'], [{ task: 'confirmation', planId: conf.id }]);
    await s.since(sofia, 'confirmation', '2026-11-08');
    await s.delivered('2026-11-20', sofia);
    await s.delivered('2026-11-25', sofia);
    await s.delivered('2026-12-09', sofia);
    assert.deepEqual(await s.money(sofia), [200, 100]);

    // the pay ready: 200 → 150
    const first = await rpc('pay.correct', { personId: sofia, part: 'ready', amount: 150, reason: 'Une commande comptée deux fois' });
    assert.deepEqual(await s.money(sofia), [150, 100]);
    // the period running: 100 → 250 (a line of +150, now, never an order)
    await rpc('pay.correct', { personId: sofia, part: 'open', amount: 250, reason: 'Prime de fin d’année' });
    assert.deepEqual(await s.money(sofia), [150, 250]);
    // only the newest one can be undone (independent review: undoing an older one left a total nobody typed)
    await assert.rejects(rpc('pay.correctUndo', { correctionId: first.id }), /la plus récente/);
    assert.deepEqual(await s.money(sofia), [150, 250], 'nothing undone');
    const rows = (await rpc('pay.rows', { personId: sofia, from: alg('2026-11-01'), to: alg('2027-01-08') })) as any[];
    assert.deepEqual(
      rows.filter((x) => x.kind === 'adjust').map((x) => [x.amount, x.reason, x.by, x.orderId, x.agent]),
      [
        [150, 'Prime de fin d’année', 'Ala Owner', null, null],
        [-50, 'Une commande comptée deux fois', 'Ala Owner', null, null],
      ],
    );
    assert.equal(rows.filter((x) => x.kind === 'order').length, 3, 'the orders stay as they were counted');
    const dec = (await rpc('pay.month', { month: '2026-12' })).people.find((p: any) => p.id === sofia);
    assert.deepEqual([dec.confirmation, dec.correction, dec.total, dec.orders], [100, 100, 200, 1], 'December: its order, then −50 and +150');

    // « Payer » pays what is ready after the correction, not before it
    await assert.rejects(rpc('pay.pay', { kind: 'pay', personId: sofia, caisse: 'main', amount: 200 }), /Le montant a changé : 150 DA/);
    // paid (8 Nov – 8 Dec, 150 DA): its correction stays as it is, the one of the period running can still be undone
    await recordPayment(db, { personId: sofia, kind: 'pay', from: alg('2026-11-08'), to: alg('2026-12-08'), amount: 150, caisse: 'main', by: s.admin.session.profile.id, at: alg('2026-12-10'), status: 'received' });
    const fixes = (await rpc('pay.person', { personId: sofia })).corrections as any[];
    const paidFix = fixes.find((x) => x.part === 'ready');
    assert.equal(paidFix.paid, true);
    await assert.rejects(rpc('pay.correctUndo', { correctionId: paidFix.id }), /déjà payée/);
    assert.deepEqual(await s.money(sofia), [0, 250]);
    const openFix = fixes.find((x) => x.part === 'open');
    assert.equal(openFix.paid, false);
    await rpc('pay.correctUndo', { correctionId: openFix.id });
    assert.deepEqual(await s.money(sofia), [0, 100]);
    await rpc('pay.correct', { personId: sofia, part: 'open', amount: 250, reason: 'Prime de fin d’année' });

    // a pay manager who is not an administrator: never his own pay, never an administrator's; an agent: never
    const sami = await s.person('Sami', ['confirmation'], [{ task: 'confirmation', planId: conf.id }]);
    await rpc('pay.accessSet', { personId: sami, on: true });
    const mgr: Ctx = { ...s.admin, session: await login(db, 'sami@example.dz', PW) };
    await assert.rejects(call('pay.correct', mgr, { personId: sami, part: 'open', amount: 5000, reason: 'Moi' }), /propre paie/);
    await call('pay.correct', mgr, { personId: sofia, part: 'open', amount: 300, reason: 'Oubli' });
    assert.deepEqual((await s.money(sofia))?.[1], 300);
    const agent: Ctx = { ...s.admin, session: await login(db, 'sofia@example.dz', PW) };
    await assert.rejects(call('pay.correct', agent, { personId: sofia, part: 'open', amount: 9000, reason: 'Moi' }));
    assert.deepEqual((await s.money(sofia))?.[1], 300, 'unchanged');
  } finally {
    await s.pg.close();
  }
});

test('a plan only people who left still have can be archived; a plan someone at work has cannot; their copies keep counting', async () => {
  const s = await shop();
  const { db, rpc } = s;
  try {
    const conf = await rpc('management.planSave', { name: 'Plan de confirmation', kind: 'agent', configuration: plan(100) });
    const old = await rpc('management.planSave', { name: 'Agent de confirmation', kind: 'agent', configuration: plan(80) });
    const adel = await s.person('Adel', ['confirmation'], [{ task: 'confirmation', planId: conf.id }]);
    // rayan had the old plan, in Paie and in the old list of the agents' plans (as before 11 Dec 2026)
    const rayan = await s.person('Rayan', ['confirmation'], [{ task: 'confirmation', planId: old.id }]);
    await s.since(rayan, 'confirmation', '2026-11-08');
    await rpc('management.planAssign', { targetKind: 'agent', targetId: rayan, planId: old.id });
    await s.delivered('2026-11-20', rayan);
    let listed = await rpc('management.plans');
    assert.ok(listed.blockedPlanIds.includes(old.id) && listed.lockedPlanIds.includes(old.id), 'while he works: in use');
    await assert.rejects(rpc('management.planDelete', { id: old.id }), /toujours affecté/);

    // gone (turned off), his plan not even stopped: the plan is no longer in use, and can be archived
    await db.query('UPDATE profiles SET active = false WHERE id = $1', [rayan]);
    listed = await rpc('management.plans');
    assert.ok(!listed.blockedPlanIds.includes(old.id) && !listed.lockedPlanIds.includes(old.id) && !listed.heldPlanIds.includes(old.id));
    assert.ok(listed.blockedPlanIds.includes(conf.id), 'Adel still has « Plan de confirmation »: in use');
    const before = (await s.line(rayan)).ready.total;
    assert.equal(before, 80);
    const del = await rpc('management.planDelete', { id: old.id });
    assert.equal(del.archived, true, 'archived, not deleted: his history keeps it');
    listed = await rpc('management.plans');
    assert.equal(listed.plans.find((p: any) => p.id === old.id).active, false);
    assert.equal((await s.line(rayan)).ready.total, before, 'his copy keeps counting');
    // the plan someone at work has: still refused
    await assert.rejects(rpc('management.planDelete', { id: conf.id }), /toujours affecté/);
    assert.ok(adel > 0);
    // its prices change for the next people only, with no question about Lina, gone with her plan kept (her copy stays)
    const free = await rpc('management.planSave', { name: 'Libre', kind: 'agent', configuration: plan(60) });
    const gone = await s.person('Lina', ['confirmation'], [{ task: 'confirmation', planId: free.id }]);
    await db.query('UPDATE profiles SET active = false WHERE id = $1', [gone]);
    await rpc('management.planSave', { id: free.id, name: 'Libre', kind: 'agent', configuration: plan(70) });
    // archived while she is away; back at work, the form sends her plan as it is: kept, not refused (independent review)
    assert.equal((await rpc('management.planDelete', { id: free.id })).archived, true);
    await rpc('users.update', { id: gone, active: true, plans: [{ task: 'confirmation', planId: free.id }] });
    const back = await rpc('pay.planChoices', { personId: gone });
    assert.deepEqual(back.current.map((c: any) => [c.task, c.planId]), [['confirmation', free.id]]);
    // another archived plan is still refused
    await assert.rejects(rpc('users.update', { id: adel, plans: [{ task: 'confirmation', planId: free.id }] }), /introuvable, archivé/);
  } finally {
    await s.pg.close();
  }
});
