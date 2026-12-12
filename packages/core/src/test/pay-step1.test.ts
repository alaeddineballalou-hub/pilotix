// Paie, step 1 (the owner, 11 Dec 2026: « Fix all of them and see all use cases that can happen, any problem we may cause
// and find solution to it »). What went wrong that day, each now fixed from the screen and checked here:
// - Mohamed's suivi counted from the 11th only, and its start could move only by switching plans twice → « redate »;
// - a plan in use was locked (« Dupliquez-le ») → its new prices reach its holders from a day the owner picks, or nobody,
//   with the money before and after shown first;
// - a plan on a job someone no longer does paid in silence (5 000 DA) → listed with his plans, and stopped from there;
// - rayan, turned off, still earned a salary → no salary for a month that starts after the day he left; someone turned off
//   who is still owed money is listed apart, and his plans can only be stopped;
// - nobody could tell who changed a plan → every change says who, when and why (pay.history).
// Days already paid never change, in every one of these.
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
  // 11 Dec 2026, 10:00 in Algiers; pay every month on the 8th (THE CLOSER)
  const clock = { now: Date.parse('2026-12-11T09:00:00.000Z') };
  const admin: Ctx = { db: t.shop(store.schema), session: await login(t.shop(store.schema), 'ala@example.dz', PW), shop: shopCtx(store, shopStatus(store, clock.now, 3)), t, now: () => clock.now, emit: () => {} };
  const db = admin.db;
  const rpc = (name: string, input: any = {}) => call(name, admin, input) as Promise<any>;
  await db.query("UPDATE profiles SET phone='0710000001' WHERE id=$1", [admin.session.profile.id]);
  await rpc('pay.settings', { calendar: { every: 'month', day: 8 }, acompte: { max: 0, fromDay: 1 } });
  const product = Number((await db.query("INSERT INTO products(name,sku,price) VALUES('Vélo','VELO',9000) RETURNING id"))[0].id);
  let n = 0;
  /** An order confirmed by `agent`, followed by `follow` (or nobody), delivered on `day` at 10:00 UTC. */
  const delivered = async (day: string, agent: number, follow: number | null = null) => {
    n++;
    const o = await rpc('orders.create', { customerName: 'Client', phone: `0661${String(n).padStart(6, '0')}`, wilayaId: 31, commune: 'Oran', items: [{ productId: product, variantId: null, qty: 1 }] });
    const at = Date.parse(`${day}T10:00:00.000Z`);
    await db.query("UPDATE orders SET conf_status='confirmed', confirmed_at=$2, agent_id=$3, follow_status='delivered', delivered_at=$4, follow_agent_id=$5 WHERE id=$1", [o.id, new Date(at - 86_400_000).toISOString(), agent, new Date(at).toISOString(), follow]);
    return Number(o.id);
  };
  const person = async (name: string, roles: string[], plans: { task: string; planId: number }[]) => {
    n++;
    return (await rpc('users.create', { name, email: `${name.toLowerCase()}@example.dz`, phone: `0720${String(n).padStart(6, '0')}`, password: PW, roles, plans })).id as number;
  };
  /** Moves the start of a person's plans for a job to `day` (the start Pilotix gave them, written by hand here). */
  const since = (id: number, task: string, day: string) => db.query('UPDATE pay_plan_terms SET effective_at = $3 WHERE profile_id = $1 AND task = $2', [id, task, alg(day)]);
  const line = async (id: number) => ((await rpc('pay.board')).people as any[]).find((p) => p.id === id);
  const money = async (id: number) => {
    const l = await line(id);
    return l ? [l.ready.total, l.open.earned] : null;
  };
  // every order line from 1 Nov to the next pay day (8 Jan), smallest first
  const rows = async (id: number, task: string) => ((await rpc('pay.rows', { personId: id, from: alg('2026-11-01'), to: alg('2027-01-08') })) as any[]).filter((r) => r.task === task && r.kind === 'order').map((r) => r.amount).sort((a, b) => a - b);
  return { pg, db, admin, rpc, clock, delivered, person, since, line, money, rows };
}

test('a plan’s start day moves without changing the plan, a plan in use changes from a chosen day, and every change says who and when', async () => {
  const s = await shop();
  const { db, rpc } = s;
  try {
    const conf = await rpc('management.planSave', { name: 'Conf 100', kind: 'agent', configuration: plan(100) });
    const suivi = await rpc('management.planSave', { name: 'Suivi 50', kind: 'agent', configuration: plan(50, 'suivi') });
    // Mohamed: confirmation since 1 Nov, suivi given on the 11th only (as on 11 Dec 2026)
    const moh = await s.person('Mohamed', ['confirmation', 'suivi'], [
      { task: 'confirmation', planId: conf.id },
      { task: 'suivi', planId: suivi.id },
    ]);
    await s.since(moh, 'confirmation', '2026-11-01');
    await s.since(moh, 'suivi', '2026-12-11');
    await s.delivered('2026-11-20', moh, moh);
    await s.delivered('2026-12-03', moh, moh);
    await s.delivered('2026-12-09', moh, moh);
    // ready: November (20 Nov), since the 8th; running: December (3 and 9 Dec) — the owner, 12 Dec 2026: « on the 8th
    // whats ready is last month the 1 - 7 does not count its not ready »
    assert.deepEqual(await s.money(moh), [100, 200]);
    assert.deepEqual(await s.rows(moh, 'suivi'), [], 'no suivi before the 11th');

    // « Changer le jour de début »: since 1 Dec, the same plan and prices — the parcels of 3 and 9 Dec now count
    await rpc('pay.assign', { personId: moh, task: 'suivi', planId: suivi.id, from: alg('2026-12-01'), redate: true });
    assert.deepEqual(await s.rows(moh, 'suivi'), [50, 50]);
    assert.deepEqual(await s.money(moh), [100, 300]);
    // later (5 Dec): before it no suivi plan again, so only the 9 Dec parcel counts
    s.clock.now += 60_000;
    await rpc('pay.assign', { personId: moh, task: 'suivi', planId: suivi.id, from: alg('2026-12-05'), redate: true });
    assert.deepEqual(await s.rows(moh, 'suivi'), [50]);
    // the plan's own prices change later for the next people only: Mohamed keeps the copy he was given, even when its day moves
    s.clock.now += 60_000;
    await rpc('management.planSave', { id: suivi.id, name: 'Suivi 50', kind: 'agent', configuration: plan(70, 'suivi'), apply: { people: false } });
    assert.deepEqual(await s.rows(moh, 'suivi'), [50], 'for nobody: Mohamed keeps 50');
    await rpc('pay.assign', { personId: moh, task: 'suivi', planId: suivi.id, from: alg('2026-12-01'), redate: true });
    assert.deepEqual(await s.rows(moh, 'suivi'), [50, 50], 'a moved plan keeps its prices');
    // a day to come, before his first plan, a job without a plan: refused, nothing changes
    await assert.rejects(rpc('pay.assign', { personId: moh, task: 'suivi', planId: suivi.id, from: alg('2026-12-12'), redate: true }), /aujourd’hui ou un jour passé/);
    await assert.rejects(rpc('pay.assign', { personId: moh, task: 'suivi', planId: suivi.id, from: alg('2026-10-25'), redate: true }), /premier plan/);
    await assert.rejects(rpc('pay.assign', { personId: moh, task: 'superviseur', planId: suivi.id, from: alg('2026-12-01'), redate: true }), /pas de plan/);
    assert.deepEqual(await s.rows(moh, 'suivi'), [50, 50]);

    // a plan in use: never saved without saying from when, and for whom
    const listed = await rpc('management.plans');
    assert.ok(listed.heldPlanIds.includes(conf.id) && listed.blockedPlanIds.includes(conf.id) && !listed.lockedPlanIds.includes(conf.id), 'a plan given in Paie is « Affecté » and can still change');
    await assert.rejects(rpc('management.planSave', { id: conf.id, name: 'Conf 100', kind: 'agent', configuration: plan(120) }), /à partir de quel jour/);
    // the money before and after, shown first: from 1 Dec the December orders go 100 → 120
    const seen = await rpc('management.planPreview', { id: conf.id, configuration: plan(120), from: alg('2026-12-01') });
    assert.equal(seen.error, null);
    assert.deepEqual(
      seen.people.map((p: any) => [p.name, p.before.ready, p.after.ready, p.before.open, p.after.open]),
      [['Mohamed', 100, 100, 300, 340]],
    );
    await rpc('management.planSave', { id: conf.id, name: 'Conf 100', kind: 'agent', configuration: plan(120), apply: { people: true, from: alg('2026-12-01') } });
    assert.deepEqual(await s.rows(moh, 'confirmation'), [100, 120, 120], 'November keeps 100, December takes 120');
    assert.deepEqual(await s.money(moh), [100, 340]);

    // who changed what, when and why: the newest first, the replaced ones marked
    const h = (await rpc('pay.history', { personId: moh })).items as any[];
    assert.deepEqual(
      h.map((x) => [x.task, x.reason, x.voidedAt === null]),
      [
        ['confirmation', 'edit', true],
        ['suivi', 'redate', true],
        ['suivi', 'redate', false],
        ['suivi', 'redate', false],
        ['suivi', 'first', false],
        ['confirmation', 'first', true],
      ],
    );
    assert.equal(h[0].by, 'Ala Owner');
    assert.ok(h[0].createdAt, 'written with its day');
    const suiviNow = h.filter((x) => x.task === 'suivi' && x.voidedAt === null);
    assert.deepEqual(suiviNow.map((x) => [x.reason, x.since]), [['redate', alg('2026-12-01')]], 'one suivi plan counts, since 1 Dec');

    // paid until 8 Dec (a pay made before 12 Dec 2026, when a pay ran from the 8th to the 7th): those days never change
    await recordPayment(db, { personId: moh, kind: 'pay', from: alg('2026-11-01'), to: alg('2026-12-08'), amount: 270, caisse: 'main', by: s.admin.session.profile.id, at: alg('2026-12-10'), status: 'received' });
    await assert.rejects(rpc('pay.assign', { personId: moh, task: 'suivi', planId: suivi.id, from: alg('2026-12-03'), redate: true }), /déjà payés : choisissez une date à partir du 08\/12\/2026/);
    await assert.rejects(rpc('pay.assign', { personId: moh, task: 'suivi', planId: suivi.id, from: alg('2026-12-10'), redate: true }), /a commencé dans une paie déjà payée/);
    await assert.rejects(
      rpc('management.planSave', { id: conf.id, name: 'Conf 100', kind: 'agent', configuration: plan(150), apply: { people: true, from: alg('2026-12-01') } }),
      /Déjà payé pour Mohamed : choisissez une date à partir du 08\/12\/2026/,
    );
    const kept = (await db.query('SELECT configuration FROM management_payment_plans WHERE id = $1', [conf.id]))[0].configuration;
    assert.equal((typeof kept === 'string' ? JSON.parse(kept) : kept).rate, 120, 'a refused change writes nothing');
    // for nobody: the plan's prices change, Mohamed keeps his
    await rpc('management.planSave', { id: conf.id, name: 'Conf 100', kind: 'agent', configuration: plan(150), apply: { people: false } });
    assert.deepEqual(await s.rows(moh, 'confirmation'), [100, 120, 120], 'unchanged: he keeps his copy');

    // only the people who pay see someone's plan history or the money a plan change makes
    const agent: Ctx = { ...s.admin, session: await login(db, 'mohamed@example.dz', PW) };
    await assert.rejects(call('pay.history', agent, { personId: moh }));
    await assert.rejects(call('management.planPreview', agent, { id: conf.id, configuration: plan(150) }));
    await assert.rejects(call('pay.assign', agent, { personId: moh, task: 'suivi', planId: suivi.id, from: alg('2026-12-09'), redate: true }));
  } finally {
    await s.pg.close();
  }
});

test('a plan change never touches the pay of the one making it, waits for a pay in progress, and never replaces an older plan', async () => {
  const s = await shop();
  const { db, rpc } = s;
  try {
    const conf = await rpc('management.planSave', { name: 'Conf 100', kind: 'agent', configuration: plan(100) });
    const low = await rpc('management.planSave', { name: 'Conf 80', kind: 'agent', configuration: plan(80) });
    const sami = await s.person('Sami', ['confirmation'], [{ task: 'confirmation', planId: conf.id }]);
    const lina = await s.person('Lina', ['confirmation'], [{ task: 'confirmation', planId: low.id }]);
    await s.since(sami, 'confirmation', '2026-11-01');
    await s.since(lina, 'confirmation', '2026-11-01');
    // Lina had « Conf 80 », and « Conf 100 » from 5 Dec
    await rpc('pay.assign', { personId: lina, task: 'confirmation', planId: conf.id, from: alg('2026-12-05') });
    await s.delivered('2026-12-03', sami);
    await s.delivered('2026-12-03', lina);
    await s.delivered('2026-12-09', lina);
    assert.deepEqual(await s.rows(lina, 'confirmation'), [80, 100]);

    // Sami manages the pay (not an administrator): new prices never reach his own copy, from his own hands
    await rpc('pay.accessSet', { personId: sami, on: true });
    const mgr: Ctx = { ...s.admin, session: await login(db, 'sami@example.dz', PW) };
    const seen = (await call('management.planPreview', mgr, { id: conf.id, configuration: plan(200), from: alg('2026-12-01') })) as any;
    assert.equal(seen.error, null);
    assert.deepEqual(seen.people.map((p: any) => [p.name, p.from]), [['Lina', alg('2026-12-05')]], 'from the day she got this plan');
    assert.deepEqual(seen.kept, ['Sami']);

    // someone being paid: the change waits (pay.pay holds the same mark)
    await db.query('INSERT INTO action_locks (key, user_id) VALUES ($1, NULL)', [`pay:${lina}`]);
    await assert.rejects(call('management.planSave', mgr, { id: conf.id, name: 'Conf 100', kind: 'agent', configuration: plan(200), apply: { people: true, from: alg('2026-12-01') } }), /en cours/);
    const still = (await db.query('SELECT configuration FROM management_payment_plans WHERE id = $1', [conf.id]))[0].configuration;
    assert.equal((typeof still === 'string' ? JSON.parse(still) : still).rate, 100, 'nothing written');
    await db.query('DELETE FROM action_locks WHERE key = $1', [`pay:${lina}`]);

    await call('management.planSave', mgr, { id: conf.id, name: 'Conf 100', kind: 'agent', configuration: plan(200), apply: { people: true, from: alg('2026-12-01') } });
    assert.deepEqual(await s.rows(lina, 'confirmation'), [80, 200], 'her 3 Dec order stays with « Conf 80 »');
    assert.deepEqual(await s.rows(sami, 'confirmation'), [100], 'his own copy is unchanged');
  } finally {
    await s.pg.close();
  }
});

test('a plan on a job he no longer does shows and stops; someone turned off earns no salary after he left and is listed apart', async () => {
  const s = await shop();
  const { db, rpc } = s;
  try {
    const conf = await rpc('management.planSave', { name: 'Conf 100', kind: 'agent', configuration: plan(100) });
    const five = await rpc('management.planSave', { name: 'Suivi 5000', kind: 'agent', configuration: salary(5000) });
    // Belkis does the confirmation only, but a suivi plan with a 5 000 DA salary was left on her (as on 11 Dec 2026)
    const belkis = await s.person('Belkis', ['confirmation'], [{ task: 'confirmation', planId: conf.id }]);
    await s.since(belkis, 'confirmation', '2026-11-01');
    await db.query("INSERT INTO pay_plan_terms (profile_id, task, plan_id, name, configuration, effective_at) VALUES ($1, 'suivi', $2, 'Suivi 5000', $3, $4)", [belkis, five.id, JSON.stringify(salary(5000)), alg('2026-11-01')]);
    let b = await s.line(belkis);
    assert.ok(!b.allowed.includes('suivi') && b.plans.some((x: any) => x.task === 'suivi'), 'the hidden plan is in her plans, for the screen to show it');
    assert.deepEqual(await s.money(belkis), [5000, 5000], 'November’s (ready since 8 Dec), December’s (the 8 Jan pay)');
    // « Aucun plan » since 1 Nov: no salary at all
    await rpc('pay.assign', { personId: belkis, task: 'suivi', planId: null, from: alg('2026-11-01') });
    b = await s.line(belkis);
    assert.ok(!b.plans.some((x: any) => x.task === 'suivi'));
    assert.deepEqual(await s.money(belkis), [0, 0]);

    // rayan: suivi with a 5 000 DA salary since 8 Nov
    const rayan = await s.person('Rayan', ['suivi'], [{ task: 'suivi', planId: five.id }]);
    await s.since(rayan, 'suivi', '2026-11-08');
    assert.deepEqual(await s.money(rayan), [0, 5000], 'none for November (his plan started on the 8th), December’s in its pay');
    // turned off today: December's salary stays (he worked on the 1st), January's never comes
    const away = async (id: number) => (await db.query('SELECT from_at, to_at FROM pay_away WHERE profile_id = $1 ORDER BY id', [id])).map((r: any) => [new Date(r.from_at).toISOString(), r.to_at && new Date(r.to_at).toISOString()]);
    await rpc('users.update', { id: rayan, active: false });
    assert.deepEqual(await away(rayan), [[new Date(s.clock.now).toISOString(), null]]);
    let r = await s.line(rayan);
    assert.deepEqual(r.off, { leftAt: new Date(s.clock.now).toISOString(), archived: false }, 'listed apart, with the day he left');
    assert.deepEqual([r.ready.total, r.open.earned, r.required, r.allowed, r.missing], [0, 5000, [], [], []]);
    assert.ok(!(await rpc('pay.board')).alerts.noPlan.some((x: any) => x.id === rayan), 'never « sans plan »');
    // his plans can be stopped, never given
    await assert.rejects(rpc('pay.assign', { personId: rayan, task: 'suivi', planId: five.id }), /personne active/);
    await assert.rejects(rpc('pay.assign', { personId: rayan, task: 'suivi', planId: five.id, from: alg('2026-12-01'), redate: true }), /personne active/);
    await rpc('pay.assign', { personId: rayan, task: 'suivi', planId: null, from: alg('2026-12-01') });
    assert.equal(await s.line(rayan), undefined, 'nothing owed any more: off the list');
    // back at work: no longer gone
    await rpc('users.update', { id: rayan, active: true });
    assert.deepEqual(await away(rayan), [[new Date(s.clock.now).toISOString(), new Date(s.clock.now).toISOString()]]);

    // away from 11 Dec to 2 Mar (second review: clearing the day he left brought those months back): the salaries of
    // January, February and March never count, December's and April's do
    const nadia = await s.person('Nadia', ['suivi'], [{ task: 'suivi', planId: five.id }]);
    await s.since(nadia, 'suivi', '2026-11-08');
    await rpc('users.update', { id: nadia, active: false });
    const salaries = async () => ((await rpc('pay.rows', { personId: nadia, from: alg('2026-11-08'), to: alg('2027-04-08') })) as any[]).filter((r) => r.kind === 'salary').map((r) => r.at).sort();
    s.clock.now = Date.parse('2027-03-02T09:00:00.000Z');
    await rpc('users.update', { id: nadia, active: true });
    s.clock.now = Date.parse('2027-04-20T09:00:00.000Z');
    assert.deepEqual(await salaries(), [alg('2026-12-01'), alg('2027-04-01')]);
    s.clock.now = Date.parse('2026-12-11T09:00:00.000Z');

    // turned off before 11 Dec 2026 (the day he left is unknown): his salary still counts until the owner stops it here
    const yanis = await s.person('Yanis', ['suivi'], [{ task: 'suivi', planId: five.id }]);
    await s.since(yanis, 'suivi', '2026-11-08');
    await db.query('UPDATE profiles SET active = false WHERE id = $1', [yanis]);
    const y = await s.line(yanis);
    assert.deepEqual([y.off, y.ready.total, y.open.earned], [{ leftAt: null, archived: false }, 0, 5000]);
    await rpc('pay.assign', { personId: yanis, task: 'suivi', planId: null, from: alg('2026-12-01') });
    assert.equal(await s.line(yanis), undefined);
    const h = (await rpc('pay.history', { personId: yanis })).items as any[];
    assert.deepEqual([h[0].reason, h[0].name, h[0].since, h[0].by], ['stop', 'Plan retiré', alg('2026-12-01'), 'Ala Owner']);

    // archived (Utilisateurs › Archiver) also writes the day he left; an already turned-off person keeps his
    const karim = await s.person('Karim', ['suivi'], [{ task: 'suivi', planId: five.id }]);
    await rpc('archive.set', { kind: 'users', ids: [karim], archived: true });
    assert.deepEqual(await away(karim), [[new Date(s.clock.now).toISOString(), null]]);
    s.clock.now += 86_400_000;
    await rpc('archive.set', { kind: 'users', ids: [yanis], archived: true });
    assert.deepEqual(await away(yanis), [], 'turned off earlier: still unknown');
  } finally {
    await s.pg.close();
  }
});

test('turning someone off or archiving him stops his pay plans from the day chosen; a paid day or a pay in progress refuses it all', async () => {
  // the owner, 11 Dec 2026, about rayan: « I should be able to delete him », his choice 1
  const s = await shop();
  const { db, rpc } = s;
  try {
    const conf = await rpc('management.planSave', { name: 'Conf 100', kind: 'agent', configuration: plan(100) });
    const five = await rpc('management.planSave', { name: 'Suivi 5000', kind: 'agent', configuration: salary(5000) });
    // Sofia: confirmation, and a 5 000 DA suivi salary, since 8 Nov
    const sofia = await s.person('Sofia', ['confirmation', 'suivi'], [
      { task: 'confirmation', planId: conf.id },
      { task: 'suivi', planId: five.id },
    ]);
    await s.since(sofia, 'confirmation', '2026-11-08');
    await s.since(sofia, 'suivi', '2026-11-08');
    await s.delivered('2026-11-20', sofia);
    await s.delivered('2026-12-03', sofia);
    assert.deepEqual(await s.money(sofia), [100, 5100], 'November: 20 Nov; December: 3 Dec and its salary');
    // the form knows her plans and where her time not paid yet starts
    const ch = await rpc('pay.planChoices', { personId: sofia });
    assert.equal(ch.paidUntil, alg('2026-11-08'));
    assert.deepEqual(ch.current.map((c: any) => [c.task, c.name]), [['confirmation', 'Conf 100'], ['suivi', 'Suivi 5000']]);

    // while she is being paid: refused, nothing written
    await db.query('INSERT INTO action_locks (key, user_id) VALUES ($1, NULL)', [`pay:${sofia}`]);
    await assert.rejects(rpc('users.update', { id: sofia, active: false, plansFrom: alg('2026-12-01') }), /en cours/);
    await db.query('DELETE FROM action_locks WHERE key = $1', [`pay:${sofia}`]);
    assert.equal((await db.query('SELECT active FROM profiles WHERE id = $1', [sofia]))[0].active, true);
    // « Désactiver » from 1 Dec: from that day nothing counts (the 3 Dec order, the salaries of December and January)
    await rpc('users.update', { id: sofia, active: false, plansFrom: alg('2026-12-01') });
    const off = await s.line(sofia);
    assert.deepEqual([off.off.archived, off.ready.total, off.open.earned, off.plans], [false, 100, 0, []]);
    const h = (await rpc('pay.history', { personId: sofia })).items as any[];
    assert.deepEqual(
      h.filter((x) => x.voidedAt === null && x.reason === 'stop').map((x) => [x.task, x.since]),
      [
        ['suivi', alg('2026-12-01')],
        ['confirmation', alg('2026-12-01')],
      ],
    );

    // a day already paid refuses it all: Tom is paid until 8 Dec
    const tom = await s.person('Tom', ['confirmation'], [{ task: 'confirmation', planId: conf.id }]);
    await s.since(tom, 'confirmation', '2026-11-08');
    await recordPayment(db, { personId: tom, kind: 'pay', from: alg('2026-11-08'), to: alg('2026-12-08'), amount: 100, caisse: 'main', by: s.admin.session.profile.id, at: alg('2026-12-09'), status: 'received' });
    await assert.rejects(rpc('users.update', { id: tom, active: false, plansFrom: alg('2026-12-01') }), /Déjà payé pour Tom : choisissez une date à partir du 08\/12\/2026/);
    assert.equal((await db.query('SELECT active FROM profiles WHERE id = $1', [tom]))[0].active, true, 'nothing written');

    // « Les garder »: no day sent, her plan stays (no salary while she is away)
    const lea = await s.person('Lea', ['suivi'], [{ task: 'suivi', planId: five.id }]);
    await rpc('users.update', { id: lea, active: false });
    assert.equal((await rpc('pay.planChoices', { personId: lea })).current.length, 1);

    // only those who manage the pay stop someone's plans
    const uma = await s.person('Uma', ['confirmation'], [{ task: 'confirmation', planId: conf.id }]);
    await db.query('UPDATE profiles SET can_manage_users = true WHERE id = $1', [uma]);
    const umaCtx: Ctx = { ...s.admin, session: await login(db, 'uma@example.dz', PW) };
    const ines = await s.person('Ines', ['confirmation'], [{ task: 'confirmation', planId: conf.id }]);
    await assert.rejects(call('users.update', umaCtx, { id: ines, active: false, plansFrom: alg('2026-12-01') }), /gère la paie/);
    assert.equal((await db.query('SELECT active FROM profiles WHERE id = $1', [ines]))[0].active, true);

    // « Archiver » from 1 Dec: archived, nothing more counts, what is still owed stays in « Partis »
    const zoe = await s.person('Zoe', ['confirmation'], [{ task: 'confirmation', planId: conf.id }]);
    await s.since(zoe, 'confirmation', '2026-11-08');
    await s.delivered('2026-11-25', zoe);
    await s.delivered('2026-12-05', zoe);
    await rpc('archive.set', { kind: 'users', ids: [zoe], archived: true, plansFrom: alg('2026-12-01') });
    const z = await s.line(zoe);
    assert.deepEqual([z.off.archived, z.ready.total, z.plans.length], [true, 100, 0]);
    // without a day (Management › Archives): from now
    const max = await s.person('Max', ['suivi'], [{ task: 'suivi', planId: five.id }]);
    await rpc('archive.set', { kind: 'users', ids: [max], archived: true });
    assert.deepEqual((await rpc('pay.planChoices', { personId: max })).current, []);
  } finally {
    await s.pg.close();
  }
});

test('a plan already stopped later still counts until then: turned off from an earlier day, it stops from there too; an archived person paid past his plans leaves « Partis »', async () => {
  // second review of « Désactiver » / « Archiver » (11 Dec 2026): only the plans in force today were stopped
  const s = await shop();
  const { db, rpc } = s;
  try {
    const conf = await rpc('management.planSave', { name: 'Conf 100', kind: 'agent', configuration: plan(100) });
    const five = await rpc('management.planSave', { name: 'Suivi 5000', kind: 'agent', configuration: salary(5000) });
    // Aya: confirmation, and a 5 000 DA suivi salary since 8 Nov, stopped from 5 Dec
    const aya = await s.person('Aya', ['confirmation', 'suivi'], [
      { task: 'confirmation', planId: conf.id },
      { task: 'suivi', planId: five.id },
    ]);
    await s.since(aya, 'confirmation', '2026-11-08');
    await s.since(aya, 'suivi', '2026-11-08');
    await s.delivered('2026-11-20', aya);
    await rpc('pay.assign', { personId: aya, task: 'suivi', planId: null, from: alg('2026-12-05') });
    // the salary of December still counts (its 1st is before the 5th), in December's pay
    assert.deepEqual(await s.money(aya), [100, 5000]);
    // « Désactiver » from 1 Dec: the suivi salary stops from the 1st too, the order of 20 Nov stays owed
    await rpc('users.update', { id: aya, active: false, plansFrom: alg('2026-12-01') });
    const off = await s.line(aya);
    assert.deepEqual([off.ready.total, off.open.earned, off.plans], [100, 0, []]);
    const h = (await rpc('pay.history', { personId: aya })).items as any[];
    assert.deepEqual(
      h.filter((x) => x.voidedAt === null && x.reason === 'stop').map((x) => [x.task, x.since]).sort(),
      [
        ['confirmation', alg('2026-12-01')],
        ['suivi', alg('2026-12-01')],
      ],
    );
    assert.equal(h.filter((x) => x.voidedAt !== null && x.task === 'suivi' && x.since === alg('2026-12-05')).length, 1, 'the later stop is replaced');

    // the day refused: nothing written, she stays at work (one step with the stop)
    const ben = await s.person('Ben', ['confirmation'], [{ task: 'confirmation', planId: conf.id }]);
    await s.since(ben, 'confirmation', '2026-11-08');
    await recordPayment(db, { personId: ben, kind: 'pay', from: alg('2026-11-08'), to: alg('2026-12-08'), amount: 100, caisse: 'main', by: s.admin.session.profile.id, at: alg('2026-12-09'), status: 'received' });
    await assert.rejects(rpc('archive.set', { kind: 'users', ids: [ben], archived: true, plansFrom: alg('2026-12-01') }), /Déjà payé pour Ben/);
    assert.deepEqual(
      { ...(await db.query('SELECT active, archived_at FROM profiles WHERE id = $1', [ben]))[0] },
      { active: true, archived_at: null },
    );
    // archived from the day after his last pay: nothing owed, so not in « Partis »
    await rpc('archive.set', { kind: 'users', ids: [ben], archived: true, plansFrom: alg('2026-12-08') });
    assert.equal(await s.line(ben), undefined);

    // archived before 11 Dec 2026 (his plan never stopped), paid past its start: still listed, his salary still counts
    const cyr = await s.person('Cyr', ['suivi'], [{ task: 'suivi', planId: five.id }]);
    await s.since(cyr, 'suivi', '2026-11-08');
    await recordPayment(db, { personId: cyr, kind: 'pay', from: alg('2026-11-08'), to: alg('2026-11-20'), amount: 100, caisse: 'main', by: s.admin.session.profile.id, at: alg('2026-11-21'), status: 'received' });
    await db.query('UPDATE profiles SET active = false, archived_at = now() WHERE id = $1', [cyr]);
    const c = await s.line(cyr);
    assert.deepEqual([c.off.archived, c.ready.total, c.open.earned], [true, 0, 5000], 'December’s salary, in December’s pay');
  } finally {
    await s.pg.close();
  }
});

test('« Partis » › « Changer le jour d’arrêt »: plans stopped too late stop from an earlier day, only for someone who left, never on a paid day', async () => {
  // the owner, 12 Dec 2026: rayan's plans stopped from the 11th still counted his December salary (5 000 DA)
  const s = await shop();
  const { db, rpc } = s;
  try {
    const conf = await rpc('management.planSave', { name: 'Conf 100', kind: 'agent', configuration: plan(100) });
    const five = await rpc('management.planSave', { name: 'Suivi 5000', kind: 'agent', configuration: salary(5000) });
    const ray = await s.person('Ray', ['confirmation', 'suivi'], [
      { task: 'confirmation', planId: conf.id },
      { task: 'suivi', planId: five.id },
    ]);
    await s.since(ray, 'confirmation', '2026-11-08');
    await s.since(ray, 'suivi', '2026-11-08');
    await s.delivered('2026-11-20', ray);
    // still at work: « Changer » is the way, not this
    await assert.rejects(rpc('pay.stopFrom', { personId: ray, from: alg('2026-12-01') }), /travaille encore/);
    // turned off with his plans kept, then stopped from today: December's salary still counts
    await rpc('users.update', { id: ray, active: false });
    await rpc('pay.assign', { personId: ray, task: 'suivi', planId: null });
    await rpc('pay.assign', { personId: ray, task: 'confirmation', planId: null });
    const before = await s.line(ray);
    assert.deepEqual([before.ready.total, before.open.earned, before.plans.length], [100, 5000, 0]);
    assert.deepEqual(before.stopped.map((x: any) => [x.task, x.name]).sort(), [
      ['confirmation', 'Conf 100'],
      ['suivi', 'Suivi 5000'],
    ]);
    // a day to come is refused; the day it already stops changes nothing
    await assert.rejects(rpc('pay.stopFrom', { personId: ray, from: new Date(s.clock.now + 3 * 3_600_000).toISOString() }), /aujourd’hui ou un jour passé/);
    await assert.rejects(rpc('pay.stopFrom', { personId: ray, from: new Date(s.clock.now).toISOString() }), /Rien à changer/);
    // from 1 Dec: the salary goes, the order of 20 Nov stays owed
    assert.deepEqual(await rpc('pay.stopFrom', { personId: ray, from: alg('2026-12-01') }), { ok: true, stopped: 2 });
    const after = await s.line(ray);
    assert.deepEqual([after.ready.total, after.open.earned], [100, 0]);
    assert.deepEqual(
      ((await rpc('pay.history', { personId: ray })).items as any[]).filter((x) => x.voidedAt === null && x.reason === 'stop').map((x) => [x.task, x.since]).sort(),
      [
        ['confirmation', alg('2026-12-01')],
        ['suivi', alg('2026-12-01')],
      ],
    );
    // the same day again: nothing left to change
    await assert.rejects(rpc('pay.stopFrom', { personId: ray, from: alg('2026-12-01') }), /Rien à changer/);
    // paid until 1 Dec: an earlier day is refused, and says from which day
    await recordPayment(db, { personId: ray, kind: 'pay', from: alg('2026-11-08'), to: alg('2026-12-01'), amount: 100, caisse: 'main', by: s.admin.session.profile.id, at: alg('2026-12-02'), status: 'received' });
    await assert.rejects(rpc('pay.stopFrom', { personId: ray, from: alg('2026-11-20') }), /Déjà payé pour Ray : choisissez une date à partir du 01\/12\/2026/);
    // a user manager who does not manage the pay: refused
    const mgr = await s.person('Mgr', ['confirmation'], [{ task: 'confirmation', planId: conf.id }]);
    await db.query('UPDATE profiles SET can_manage_users = true WHERE id = $1', [mgr]);
    const mctx: Ctx = { ...s.admin, session: await login(db, 'mgr@example.dz', PW) };
    await assert.rejects(call('pay.stopFrom', mctx, { personId: ray, from: alg('2026-12-01') }) as Promise<unknown>, /gère la paie|paie|autoris|droit/i);
  } finally {
    await s.pg.close();
  }
});
