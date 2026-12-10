// Paie by month, team and agent (owner, 10 Dec 2026: « make sure in pai we have filter per team per agent per month »;
// « if he is manager we have two plans the confirmation he confirm and what he takes from his team and if he is doing
// suivi he has suivi as well »): each person's calendar month cut into Confirmation · Équipe · Suivi · Salaire, the same
// lines as his pay (pay.rows), filtered by team or by person; never his own row or an admin's for a non-admin manager.
import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { DEFAULT_MANAGEMENT_PLAN } from '@pilotix/shared';
import { call, Ctx, Db, setSetting } from '../index';
import { EMAILS, setup } from './harness';

let db: Db;
let as: (email: string) => Promise<Ctx>;
before(async () => {
  ({ db, as } = await setup(300));
});

const H = 3_600_000;
/** A month (AAAA-MM) in Algiers time, `back` months before this one. */
const monthAgo = (back: number) => {
  const d = new Date(Date.now() + H);
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - back, 1)).toISOString().slice(0, 7);
};
const bounds = (month: string) => {
  const [y, m] = month.split('-').map(Number);
  return { from: Date.UTC(y, m - 1, 1) - H, to: Math.min(Date.UTC(y, m, 1) - H, Date.now()) };
};

/** The month of one person as his own pay lines say it (the owner's look at his pay). */
async function fromRows(admin: Ctx, personId: number, month: string) {
  const { from, to } = bounds(month);
  const rows: any[] = await call('pay.rows', admin, { personId, from: new Date(from).toISOString(), to: new Date(to).toISOString() });
  const s = { confirmation: 0, equipe: 0, suivi: 0, autres: 0, salaire: 0, part: 0, upsell: 0, orders: new Set<number>() };
  for (const r of rows) {
    if (r.kind === 'salary') s.salaire += r.amount;
    else if (r.kind === 'profit') s.part += r.amount;
    else {
      if (r.task === 'confirmation') s.confirmation += r.amount;
      else if (r.task === 'superviseur') s.equipe += r.amount;
      else if (r.task === 'suivi') s.suivi += r.amount;
      else s.autres += r.amount;
      s.upsell += r.upsell;
      if (r.kind === 'order') s.orders.add(r.orderId);
    }
  }
  return s;
}

test('each person’s month: the same money as his pay lines, cut by job; the salary once in its month', async () => {
  const admin = await as(EMAILS.admin);
  const rania = (await as(EMAILS.conf2)).session.profile.id;
  // Rania: one plan since long ago, 100 DA a delivered order and 20 000 DA a month
  const plan = { ...structuredClone(DEFAULT_MANAGEMENT_PLAN), agentTask: 'confirmation', method: 'fixed', trigger: 'delivered', rate: 100, monthly: 20000 };
  const planId = (await db.query(`INSERT INTO management_payment_plans (kind, name, configuration, active) VALUES ('agent', 'Conf 100', $1, true) RETURNING id`, [JSON.stringify(plan)]))[0].id;
  await db.query('DELETE FROM pay_plan_terms WHERE profile_id = $1', [rania]);
  await db.query(`INSERT INTO pay_plan_terms (profile_id, task, plan_id, name, configuration, effective_at) VALUES ($1, 'confirmation', $2, 'Conf 100', $3, '2020-01-01T00:00:00Z')`, [rania, planId, JSON.stringify(plan)]);

  for (const month of [monthAgo(0), monthAgo(1)]) {
    const m: any = await call('pay.month', admin, { month });
    assert.equal(m.month, month);
    assert.equal(m.running, month === monthAgo(0));
    assert.ok(m.people.length > 0, 'people are paid this month');
    for (const p of m.people) {
      const s = await fromRows(admin, p.id, month);
      assert.deepEqual(
        { confirmation: p.confirmation, equipe: p.equipe, suivi: p.suivi, autres: p.autres, salaire: p.salaire, part: p.part, upsell: p.upsell, orders: p.orders },
        { confirmation: s.confirmation, equipe: s.equipe, suivi: s.suivi, autres: s.autres, salaire: s.salaire, part: s.part, upsell: s.upsell, orders: s.orders.size },
        `${p.name} in ${month}`,
      );
      assert.equal(p.total, p.confirmation + p.equipe + p.suivi + p.autres + p.salaire + p.part);
    }
    const r = m.people.find((p: any) => p.id === rania);
    assert.ok(r, 'Rania is in the month');
    assert.equal(r.salaire, 20000, 'the salary once, in its month');
    assert.equal(r.confirmation % 100, 0);
    // biggest total first; the totals add up
    assert.deepEqual(m.people.map((p: any) => p.total), [...m.people.map((p: any) => p.total)].sort((a: number, b: number) => b - a));
    assert.equal(m.totals.total, m.people.reduce((n: number, p: any) => n + p.total, 0));
    assert.equal(m.totals.salaire, m.people.reduce((n: number, p: any) => n + p.salaire, 0));
    // an order pays its agent, his chef and its suivi: counted once in the month's orders
    assert.ok(m.totals.orders > 0 && m.totals.orders < m.people.reduce((n: number, p: any) => n + p.orders, 0));
  }
  // someone given a plan this month only: in this month, never in the months before it
  const imane = (await as('imane@demo.pilotix.dz')).session.profile.id;
  await db.query(`INSERT INTO pay_plan_terms (profile_id, task, plan_id, name, configuration, effective_at) VALUES ($1, 'confirmation', $2, 'Conf 100', $3, $4)`, [
    imane,
    planId,
    JSON.stringify(plan),
    new Date(bounds(monthAgo(0)).from).toISOString(),
  ]);
  assert.ok((await call('pay.month', admin, { month: monthAgo(0) })).people.some((p: any) => p.id === imane), 'paid here this month');
  assert.ok(!(await call('pay.month', admin, { month: monthAgo(1) })).people.some((p: any) => p.id === imane), 'not before his plan');
  // a month not begun yet: refused; a wrong month: refused
  await assert.rejects(call('pay.month', admin, { month: monthAgo(-1) }), /pas encore commencé/);
  await assert.rejects(call('pay.month', admin, { month: '2026-13' }), /Mois invalide/);
});

test('filters: a team (its manager and its agents), the people with no team, one person', async () => {
  const admin = await as(EMAILS.admin);
  const yacine = (await as(EMAILS.manager)).session.profile.id;
  const samira = (await as(EMAILS.conf)).session.profile.id;
  const rania = (await as(EMAILS.conf2)).session.profile.id;
  await setSetting(db, 'teams', [{ id: 'tA', name: 'Équipe A', managerId: yacine, agentIds: [samira] }]);
  const month = monthAgo(0);
  const all: any = await call('pay.month', admin, { month });
  assert.deepEqual(all.teams, [{ id: 'tA', name: 'Équipe A', managerId: yacine, agentIds: [samira] }]);
  assert.ok(all.everyone.every((p: any) => p.active === true), 'everyone here still works');
  const a: any = await call('pay.month', admin, { month, teamId: 'tA' });
  assert.ok(a.people.length > 0);
  assert.ok(a.people.every((p: any) => p.id === yacine || p.id === samira), 'only the team');
  assert.ok(a.people.every((p: any) => p.teamId === 'tA' && p.team === 'Équipe A'));
  assert.deepEqual(
    a.people.map((p: any) => [p.id, p.lead]).sort(),
    [[yacine, true], [samira, false]].filter(([id]) => a.people.some((p: any) => p.id === id)).sort(),
    'the chef of the team',
  );
  const none: any = await call('pay.month', admin, { month, teamId: 'none' });
  assert.ok(none.people.every((p: any) => p.id !== yacine && p.id !== samira && p.teamId === null));
  assert.ok(none.people.some((p: any) => p.id === rania), 'Rania has no team');
  // a team and a person: the totals are his
  const one: any = await call('pay.month', admin, { month, personId: rania });
  assert.deepEqual(one.people.map((p: any) => p.id), [rania]);
  assert.equal(one.totals.total, one.people[0].total);
  // the filters' lists stay whole: every team, everyone paid here with his team
  assert.equal(one.everyone.length, all.everyone.length);
  assert.equal(one.everyone.find((p: any) => p.id === samira).teamId, 'tA');
  // the team's numbers are the same as in the whole list
  for (const p of a.people) assert.equal(p.total, all.people.find((x: any) => x.id === p.id).total);
  // one team per person (the one he leads, else the one he is in), the same as the board's list below
  await setSetting(db, 'teams', [
    { id: 'tA', name: 'Équipe A', managerId: yacine, agentIds: [samira] },
    { id: 'tB', name: 'Équipe B', managerId: null, agentIds: [yacine, rania] },
  ]);
  const b: any = await call('pay.month', admin, { month, teamId: 'tB' });
  assert.deepEqual(b.people.map((p: any) => p.id), [rania], 'Yacine leads Équipe A: he is there, not in B');
  assert.equal(b.everyone.find((p: any) => p.id === yacine).teamId, 'tA');
});

test('a pay manager who is not an admin: never his own month, never an admin’s; anyone else is refused', async () => {
  const admin = await as(EMAILS.admin);
  const vendeur = await as(EMAILS.vendeur);
  const conf = await as(EMAILS.conf);
  const vid = vendeur.session.profile.id;
  const aid = admin.session.profile.id;
  const month = monthAgo(0);
  await assert.rejects(call('pay.month', vendeur, { month }), /administrateur/);
  await assert.rejects(call('pay.month', conf, { month }), /administrateur/);
  const samira = conf.session.profile.id;
  // both paid here: the vendeur and the admin get a plan
  const plan = { ...structuredClone(DEFAULT_MANAGEMENT_PLAN), agentTask: 'confirmation', method: 'fixed', trigger: 'delivered', rate: 10, monthly: 1000 };
  const planId = (await db.query(`INSERT INTO management_payment_plans (kind, name, configuration, active) VALUES ('agent', 'Conf 10', $1, true) RETURNING id`, [JSON.stringify(plan)]))[0].id;
  for (const id of [vid, aid])
    await db.query(`INSERT INTO pay_plan_terms (profile_id, task, plan_id, name, configuration, effective_at) VALUES ($1, 'confirmation', $2, 'Conf 10', $3, '2020-01-01T00:00:00Z')`, [id, planId, JSON.stringify(plan)]);
  assert.ok((await call('pay.month', admin, { month })).everyone.some((p: any) => p.id === vid), 'the admin sees him');
  await call('pay.accessSet', admin, { personId: vid, on: true });
  const m: any = await call('pay.month', vendeur, { month });
  assert.ok(m.people.length > 0);
  for (const list of [m.people, m.everyone]) {
    assert.ok(!list.some((p: any) => p.id === vid), 'never his own');
    assert.ok(!list.some((p: any) => p.id === aid), 'never an admin’s');
  }
  // asking for his own month by name gives nothing either
  assert.deepEqual((await call('pay.month', vendeur, { month, personId: vid })).people, []);
  // the teams he gets for the filters: without his own id nor an admin's
  await setSetting(db, 'teams', [{ id: 'tV', name: 'Équipe V', managerId: aid, agentIds: [vid, samira] }]);
  assert.deepEqual((await call('pay.month', vendeur, { month })).teams, [{ id: 'tV', name: 'Équipe V', managerId: null, agentIds: [samira] }]);
  assert.deepEqual((await call('pay.month', admin, { month })).teams[0].agentIds, [vid, samira], 'the admin sees the whole team');
  await call('pay.accessSet', admin, { personId: vid, on: false });
  await assert.rejects(call('pay.month', vendeur, { month }), /administrateur/);
});

test('real orders (the owner, 10 Dec 2026): another product added pays its own step; a product changed pays no upsell, and the new product’s step', async () => {
  const admin = await as(EMAILS.admin);
  const rania = await as(EMAILS.conf2);
  const rid = rania.session.profile.id;
  const d: any = await call('orders.formData', rania, {});
  const price = (pr: any, v: any) => Number(v.price ?? pr.price);
  const ps = d.products.filter((p: any) => p.active && !p.isService && p.variants.length);
  const P = ps[0];
  // (2 of the second one cost more than the first: changed for 2, the customer pays more)
  const Q = ps.find((x: any) => x.id !== P.id && price(x, x.variants[0]) !== price(P, P.variants[0]) && 2 * price(x, x.variants[0]) > price(P, P.variants[0]));
  assert.ok(Q, 'two products at two prices');
  const pP = price(P, P.variants[0]);
  const pQ = price(Q, Q.variants[0]);
  const lo = Math.min(pP, pQ);
  // two steps: up to the cheaper price 11 DA, above it 22 DA; an upsell piece pays its own product's step
  const plan = {
    ...structuredClone(DEFAULT_MANAGEMENT_PLAN),
    agentTask: 'confirmation',
    method: 'tier',
    trigger: 'delivered',
    ranges: [
      { from: 0, to: lo, amount: 11 },
      { from: lo + 1, to: null, amount: 22 },
    ],
    upsell: { enabled: true, method: 'qty', rate: 0, trigger: 'delivered', ruleVersion: 2 },
  };
  const step = (p: number) => (p <= lo ? 11 : 22);
  const planId = (await db.query(`INSERT INTO management_payment_plans (kind, name, configuration, active) VALUES ('agent', 'Conf 2 paliers', $1, true) RETURNING id`, [JSON.stringify(plan)]))[0].id;
  await db.query('DELETE FROM pay_plan_terms WHERE profile_id = $1', [rid]);
  await db.query(`INSERT INTO pay_plan_terms (profile_id, task, plan_id, name, configuration, effective_at) VALUES ($1, 'confirmation', $2, 'Conf 2 paliers', $3, '2020-01-01T00:00:00Z')`, [rid, planId, JSON.stringify(plan)]);

  const item = (pr: any, qty = 1) => ({ productId: pr.id, variantId: pr.variants[0].id, qty });
  const order = async (phone: string, first: any[], then: any[]) => {
    const o: any = await call('orders.create', rania, { customerName: 'Paie upsell', phone, wilayaId: 16, commune: 'Kouba', items: first });
    await call('orders.update', rania, { id: o.id, items: then });
    // confirmed by Rania, delivered just now
    await db.query(`UPDATE orders SET agent_id = $2, conf_status = 'confirmed', confirmed_at = now(), follow_status = 'delivered', delivered_at = now() WHERE id = $1`, [o.id, rid]);
    return Number(o.id);
  };
  const added = await order('0555000611', [item(P)], [item(P), item(Q)]);
  const changed = await order('0555000612', [item(P)], [item(Q)]);
  const changedTwo = await order('0555000613', [item(P)], [item(Q, 2)]);
  const now = Date.now();
  const rows: any[] = await call('pay.rows', admin, { personId: rid, from: new Date(now - 3_600_000).toISOString(), to: new Date(now + 60_000).toISOString() });
  const row = (id: number) => rows.find((r) => r.orderId === id && r.kind === 'order');
  // another product added: the first product's step for the order, the added one's step for its upsell
  assert.deepEqual([row(added).price, row(added).base, row(added).extra, row(added).upsell], [pP, step(pP), 1, step(pQ)]);
  // the product changed: no upsell (even when the new one is dearer), the new product's step
  assert.deepEqual([row(changed).price, row(changed).base, row(changed).extra, row(changed).upsell], [pQ, step(pQ), 0, 0]);
  // changed for 2 of the new one: the second piece is the upsell
  assert.deepEqual([row(changedTwo).price, row(changedTwo).extra, row(changedTwo).upsell], [pQ, 1, step(pQ)]);
});
