// En cours: « plus de 36 h » and the missed calls (the owner, 18 Dec 2026: « when order is beyond 36h it goes red and goes
// to the top; when we miss the appel it goes to the top, cuz our team stuck with the encours; something that makes them
// never forget and superviseur will know and get involved »). Its statistics (« Taux de conversion » too): encours-stats.
import assert from 'node:assert/strict';
import { before, beforeEach, test } from 'node:test';
import { type CallSettings, DEFAULT_CALL_SETTINGS } from '@pilotix/shared';
import { call, Ctx, Db, login, migrate, migrateAll, PCtx, pgliteTenancy, platformCall, seedBase, shopCtx, shopStatus, staffLogin, Tenancy } from '../index';
import { computeDue } from '../modules/confirmation';
import { isOld } from '../modules/encours';
import { inboxRun } from '../modules/inbox';
import { createOrder } from '../modules/orders';
import { confirmSignup, loadShop, passwordFromLink, startSignup } from '../platform';
import { EMAILS, setup } from './harness';

const H = 3_600_000;
const S: CallSettings = { ...DEFAULT_CALL_SETTINGS, tries: 6 };
/** Friday 18 Dec 2026, 17:30 in Algiers: the evening slot (16–21) is open */
const NOW = Date.parse('2026-12-18T16:30:00Z');
const iso = (t: number) => new Date(t).toISOString();

// ---------------------------------------------------------------- the clock
test('the clock of an unanswered order: the time left in the slot its try is due in, red once that slot is gone', () => {
  const at = (last: string, attempts = 1, tries = 6) =>
    computeDue([{ id: 1, ref: 'PX1', name: 'x', agentId: 1, createdAt: Date.parse('2026-12-09T21:00:00Z'), start: 0, attempts, nextCallAt: null, lastCallAt: last, status: 'no_answer' }], { ...S, tries }, NOW).get(1)!;
  // called at 13:00 (the midday slot): its next try is this evening, until 21:00
  const due = at('2026-12-18T12:00:00Z');
  assert.deepEqual([due.kind, iso(due.deadline!.t)], ['now', '2026-12-18T20:00:00.000Z']);
  // called this morning: the midday try was missed, red since 16:00
  assert.equal(iso(at('2026-12-18T09:00:00Z').deadline!.t), '2026-12-18T15:00:00.000Z');
  // nobody called it for 3 days and its clock was green (it started again at every slot): red since the end of the
  // morning after its last call
  const left = at('2026-12-15T17:53:00Z', 3);
  assert.equal(iso(left.deadline!.t), '2026-12-16T11:00:00.000Z');
  assert.ok(left.deadline!.t < NOW, 'a call missed is red');
  // called in this slot: it waits for tomorrow's first slot
  assert.equal(at('2026-12-18T16:00:00Z').deadline!.m, 'start');
});

test('« plus de 36 h »: since it entered En cours, never while it waits for the time the customer asked for, 0 = off', () => {
  const none = { nextCallAt: null };
  assert.equal(isOld(none, NOW - 36 * H, NOW, 36 * H), false, '36 h exactly: not yet');
  assert.equal(isOld(none, NOW - 36 * H - 1, NOW, 36 * H), true);
  assert.equal(isOld({ nextCallAt: iso(NOW + H) }, NOW - 90 * H, NOW, 36 * H), false, 'a « Rappel » to come');
  assert.equal(isOld({ nextCallAt: iso(NOW - 60_000) }, NOW - 90 * H, NOW, 36 * H), true, 'its time has passed');
  assert.equal(isOld(none, NOW - 900 * H, NOW, 0), false, 'the shop turned it off');
});

// ---------------------------------------------------------------- a store
let db: Db;
let as: (email: string) => Promise<Ctx>;
let ids: number[] = [];
let people: Record<'samira' | 'rania' | 'yacine' | 'admin', number>;
const at = async (email: string, now = NOW): Promise<Ctx> => ({ ...(await as(email)), now: () => now });
const saveCalls = (extra: Partial<CallSettings> = {}) =>
  db.query(`INSERT INTO settings (key, value) VALUES ('calls', $1::jsonb) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`, [JSON.stringify({ ...S, ...extra })]);

/** Puts an order in En cours: in since `enteredH` hours, last called `lastH` hours ago, with `agent`. */
async function put(id: number, o: { agent: number | null; enteredH: number; lastH: number; tries?: number; next?: number | null; status?: string; came?: string; total?: number }) {
  const tries = o.tries ?? 1;
  await db.query(
    `UPDATE orders SET conf_status = $2, agent_id = $3, attempts = $4, last_call_at = $5, next_call_at = $6, created_at = $7, assigned_at = $7, confirmed_at = NULL,
       follow_status = NULL, conf_manager_id = NULL, conf_agency_id = NULL, came = $8, total = $9 WHERE id = $1`,
    [id, o.status ?? 'no_answer', o.agent, tries, iso(NOW - o.lastH * H), o.next ? iso(o.next) : null, iso(NOW - (o.enteredH + 1) * H), o.came ?? 'form', o.total ?? 1000],
  );
  await db.query('DELETE FROM order_events WHERE order_id = $1', [id]);
  await db.query(`INSERT INTO order_events (order_id, at, user_id, kind, from_value, to_value) VALUES ($1, $2, $3, 'conf_status', 'new', $4)`, [id, iso(NOW - o.enteredH * H), o.agent, o.status ?? 'no_answer']);
  if (tries > 1) await db.query(`INSERT INTO order_events (order_id, at, user_id, kind, from_value, to_value) VALUES ($1, $2, $3, 'conf_status', 'no_answer', 'no_answer')`, [id, iso(NOW - o.lastH * H), o.agent]);
}
const move = (id: number, hoursAgo: number, from: string, to: string, who: number) =>
  db.query(`INSERT INTO order_events (order_id, at, user_id, kind, from_value, to_value) VALUES ($1, $2, $3, 'conf_status', $4, $5)`, [id, iso(NOW - hoursAgo * H), who, from, to]).then(() => db.query('UPDATE orders SET conf_status = $2 WHERE id = $1', [id, to]));

before(async () => {
  ({ db, as } = await setup(120));
  // only this test's orders: the demo's leave En cours
  await db.query(`UPDATE orders SET conf_status = 'duplicate' WHERE conf_status = ANY($1)`, [['new', 'to_check', 'no_answer', 'busy', 'callback', 'postponed']]);
  await db.query(`DELETE FROM order_events WHERE kind = 'conf_status'`);
  ids = (await db.query(`SELECT id FROM orders WHERE NOT is_exchange ORDER BY id LIMIT 40`)).map((r: any) => Number(r.id));
  const who = Object.fromEntries((await db.query('SELECT id, email FROM profiles')).map((r: any) => [r.email, Number(r.id)]));
  people = { samira: who[EMAILS.conf], rania: who[EMAILS.conf2], yacine: who[EMAILS.manager], admin: who[EMAILS.admin] };
  // Samira is in Yacine's team, Rania in nobody's
  await db.query(`INSERT INTO settings (key, value) VALUES ('teams', $1::jsonb) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`, [JSON.stringify([{ id: 'y', name: 'Équipe Yacine', managerId: people.yacine, agentIds: [people.samira] }])]);
});
beforeEach(async () => {
  await saveCalls();
  await db.query(`UPDATE orders SET conf_status = 'duplicate' WHERE id = ANY($1)`, [ids]);
  await db.query(`DELETE FROM order_events WHERE order_id = ANY($1)`, [ids]);
});
const refs = async (list: number[]) => {
  const r = new Map((await db.query('SELECT id, ref FROM orders WHERE id = ANY($1)', [list])).map((x: any) => [Number(x.id), String(x.ref)]));
  return list.map((i) => r.get(i)!);
};

test('the list: « plus de 36 h » first (the oldest), then the calls missed, then the ones due now, then the others', async () => {
  const [fresh, missed, older, old, calledNow, promised, broken] = ids;
  const A = people.samira;
  await put(fresh, { agent: A, enteredH: 4, lastH: 4 }); // called at 13:30, due this evening
  await put(missed, { agent: A, enteredH: 30, lastH: 30 }); // yesterday 11:30: its midday try was missed
  await put(old, { agent: A, enteredH: 40, lastH: 4 }); // called this midday, but there for 40 h
  await put(older, { agent: A, enteredH: 200, lastH: 70, tries: 3 });
  await put(calledNow, { agent: A, enteredH: 50, lastH: 0.5, tries: 4 }); // called in this slot: nothing to do before tomorrow
  await put(promised, { agent: A, enteredH: 90, lastH: 5, next: NOW + 20 * H, status: 'postponed' }); // the customer said tomorrow
  await put(broken, { agent: A, enteredH: 10, lastH: 9, next: NOW - 2 * H }); // « Rappel » 2 h ago, not called
  const l: any = await call('confirmation.list', await at(EMAILS.conf), { sub: 'attente', pageSize: 50 });
  assert.deepEqual(l.rows.map((r: any) => r.ref), await refs([older, old, missed, broken, fresh, calledNow, promised]), 'the order of the list');
  assert.deepEqual(l.rows.filter((r: any) => r.old).map((r: any) => r.ref).sort(), (await refs([older, old, calledNow])).sort(), 'red: older than 36 h, called in this slot or not');
  assert.deepEqual(l.buckets, { old: 3, now: 3, later: 0, postponed: 1 });
  assert.equal(l.missed, 2, 'of « À rappeler »: the missed slot and the missed « Rappel »');
  assert.equal(l.oldHours, 36);
  // the counter is a filter, the ones to call now first
  const f: any = await call('confirmation.list', await at(EMAILS.conf), { sub: 'attente', bucket: 'old', pageSize: 50 });
  assert.deepEqual(f.rows.map((r: any) => r.ref), await refs([older, old, calledNow]));
  // a column clicked keeps its own order
  const byTotal: any = await call('confirmation.list', await at(EMAILS.conf), { sub: 'attente', sort: 'created_at', dir: 'desc', pageSize: 50 });
  assert.equal(byTotal.rows[0].ref, (await refs([fresh]))[0]);
  // called now: it leaves the top at once (until its next slot), and stays red
  await call('orders.setConf', await at(EMAILS.conf), { ids: [old], status: 'no_answer' });
  const after: any = await call('confirmation.list', await at(EMAILS.conf), { sub: 'attente', pageSize: 50 });
  assert.equal(after.rows[0].ref, (await refs([older]))[0]);
  assert.equal(after.rows[1].ref, (await refs([missed]))[0], 'the next one to do comes up');
  assert.equal(after.rows.find((r: any) => r.id === old).old, true);
});

test('« Envoyer comme nouvelle » starts the 36 h again; « À vérifier » counts from the day it came in; 0 h turns it off', async () => {
  const [again, check] = ids;
  await put(again, { agent: people.samira, enteredH: 100, lastH: 60 });
  await move(again, 20, 'no_answer', 'new', people.admin);
  await move(again, 5, 'new', 'no_answer', people.samira);
  await put(check, { agent: people.samira, enteredH: 1, lastH: 1, status: 'to_check', tries: 0 });
  await db.query('DELETE FROM order_events WHERE order_id = $1', [check]);
  await db.query('UPDATE orders SET created_at = $2, last_call_at = NULL WHERE id = $1', [check, iso(NOW - 72 * H)]);
  const l: any = await call('confirmation.list', await at(EMAILS.conf), { sub: 'attente', pageSize: 50 });
  assert.deepEqual(Object.fromEntries(l.rows.map((r: any) => [r.id, r.old])), { [again]: false, [check]: true });
  await saveCalls({ oldHours: 0 });
  const off: any = await call('confirmation.list', await at(EMAILS.conf), { sub: 'attente', pageSize: 50 });
  assert.equal(off.buckets.old, 0);
  assert.equal(off.oldHours, 0);
});

test('the red box: each agent with his number for who leads, a manager his team only, never a plain agent', async () => {
  const [a1, a2, b1, ok] = ids;
  await put(a1, { agent: people.samira, enteredH: 200, lastH: 60, total: 5000 });
  await put(a2, { agent: people.samira, enteredH: 50, lastH: 50, total: 3000 });
  await put(b1, { agent: people.rania, enteredH: 60, lastH: 30, total: 2000 });
  await put(ok, { agent: people.rania, enteredH: 3, lastH: 3 });
  const box: any = await call('confirmation.old', await at(EMAILS.admin), {});
  assert.deepEqual([box.hours, box.n, box.value], [36, 3, 10000]);
  assert.deepEqual(box.people.map((p: any) => [p.kind, p.id, p.n, p.value, p.ids]), [['agent', people.samira, 2, 8000, [a1, a2]], ['agent', people.rania, 1, 2000, [b1]]]);
  assert.equal(box.people[0].since, NOW - 200 * H, 'since when his oldest one waits');
  const mgr: any = await call('confirmation.old', await at(EMAILS.manager), {});
  assert.deepEqual(mgr.people.map((p: any) => p.id), [people.samira], 'Yacine: his team only');
  await assert.rejects(call('confirmation.old', await at(EMAILS.conf), {}), /Accès refusé/);
  // the same number as the counter over the list, and as the red of the statistics, agent by agent
  const list: any = await call('confirmation.list', await at(EMAILS.admin), { sub: 'attente', pageSize: 5 });
  assert.equal(list.buckets.old, box.n);
  const st: any = await call('confirmation.enCours', await at(EMAILS.admin), {});
  assert.deepEqual([st.live.old, st.live.oldValue, st.oldHours], [3, 10000, 36]);
  assert.deepEqual(st.lines.map((l: any) => [l.id, l.old]).sort((a: any, b: any) => b[1] - a[1]), [[people.samira, 2], [people.rania, 1]]);
  const mine: any = await call('confirmation.enCours', await at(EMAILS.manager), {});
  assert.deepEqual(mine.lines.map((l: any) => [l.id, l.old]), [[people.samira, 2]]);
});

test('the red box asks for the right of its tab: a role without « En cours » does not get it', async () => {
  const [a] = ids;
  await put(a, { agent: people.samira, enteredH: 60, lastH: 60 });
  await call('rights.save', await at(EMAILS.admin), { roles: { agent_manager: { off: ['tab:confirmation/attente'] } }, people: {} });
  await assert.rejects(call('confirmation.list', await at(EMAILS.manager), { sub: 'attente', pageSize: 5 }), /Utilisateurs › Rôles/);
  await assert.rejects(call('confirmation.old', await at(EMAILS.manager), {}), /Utilisateurs › Rôles/);
  await call('rights.save', await at(EMAILS.admin), { roles: {}, people: {} });
  const back: any = await call('confirmation.old', await at(EMAILS.manager), {});
  assert.equal(back.n, 1);
});

test('the agent’s banner: a call missed is late (before, only past the last try), and his « plus de 36 h »', async () => {
  const [missed, due, old] = ids;
  await put(missed, { agent: people.samira, enteredH: 30, lastH: 30 });
  await put(due, { agent: people.samira, enteredH: 4, lastH: 4 });
  await put(old, { agent: people.samira, enteredH: 40, lastH: 4 });
  const b: any = await call('confirmation.banner', await at(EMAILS.conf), {});
  assert.deepEqual([b.late, b.now, b.old, b.oldHours], [1, 2, 1, 36]);
  // « Prochaine »: the missed one, not the one that still has the evening
  assert.equal(b.next.ref, (await refs([missed]))[0]);
  await put(old, { agent: people.samira, enteredH: 60, lastH: 50 });
  const red: any = await call('confirmation.banner', await at(EMAILS.conf), {});
  assert.equal(red.next.ref, (await refs([old]))[0], 'red and missed: before every other, like the top of his list');
});

// ---------------------------------------------------------------- who hears of it
test('at the start of a call slot, once: the agent his number, his superviseur and the owners each agent’s — nobody when there are none', async () => {
  const from = Date.parse('2026-12-18T15:00:00Z'); // 16:00 in Algiers
  const run = async (t: number) => inboxRun(await at(EMAILS.admin, t));
  const lines = async () => (await db.query(`SELECT i.profile_id AS who, i.title, i.body, i.important, i.url FROM inbox i WHERE i.tag LIKE 'old-%' ORDER BY i.id`)).map((r: any) => ({ ...r, who: Number(r.who) }));
  await db.query('DELETE FROM inbox');
  await db.query(`DELETE FROM settings WHERE key IN ('dueRings', 'notify')`);
  const [a, b, c] = ids;
  await put(a, { agent: people.samira, enteredH: 4, lastH: 4 });
  await run(from - 4 * H + 60_000);
  assert.deepEqual(await lines(), [], 'none over 36 h: silence');
  await put(a, { agent: people.samira, enteredH: 200, lastH: 60 });
  await put(b, { agent: people.samira, enteredH: 50, lastH: 50 });
  await put(c, { agent: people.rania, enteredH: 60, lastH: 30 });
  await run(from + 60_000);
  await run(from + 120_000);
  const got = await lines();
  const [ra, rb] = await refs([a, b]);
  const samira = got.filter((l) => l.who === people.samira);
  assert.deepEqual([samira.length, samira[0].title, samira[0].body, samira[0].url], [1, '🔴 2 commandes attendent depuis plus de 36 h : appelez-les d’abord', `${ra}, ${rb}`, '#/confirmation/attente']);
  const yacine = got.filter((l) => l.who === people.yacine);
  assert.deepEqual([yacine.length, yacine[0].title, yacine[0].body, yacine[0].important], [1, '🔴 2 commandes attendent depuis plus de 36 h dans votre équipe', 'Samira 2', true], 'his superviseur, loud');
  const owner = got.filter((l) => l.who === people.admin);
  assert.deepEqual([owner.length, owner[0].title, owner[0].body], [1, '🔴 3 commandes attendent depuis plus de 36 h dans votre équipe', 'Samira 2 · Rania 1']);
  // the easiest to forget: waiting « à donner » with Yacine, taken back from everybody, its agent gone
  await db.query('DELETE FROM inbox');
  const [x, y, z] = ids.slice(5);
  for (const id of [x, y, z]) await put(id, { agent: null, enteredH: 80, lastH: 60 });
  await db.query('UPDATE orders SET conf_manager_id = $2 WHERE id = $1', [x, people.yacine]);
  const gone = Number((await db.query(`INSERT INTO profiles (email, name, roles, active, password_hash) VALUES ('partie@demo.pilotix.dz', 'Partie', '{confirmation}', false, 'x') RETURNING id`))[0].id);
  await db.query('UPDATE orders SET agent_id = $2 WHERE id = $1', [z, gone]);
  await run(Date.parse('2026-12-19T08:05:00Z'));
  const later = await lines();
  assert.equal(later.find((l) => l.who === people.yacine)?.body, 'Samira 2 · Sans agent 1', 'the one he has to give');
  assert.equal(later.find((l) => l.who === people.admin)?.title, '🔴 6 commandes attendent depuis plus de 36 h dans votre équipe');
  assert.deepEqual(later.find((l) => l.who === people.admin)!.body.split(' · ').sort(), ['Partie 1', 'Rania 1', 'Samira 2', 'Sans agent 2']);
  assert.deepEqual(later.filter((l) => l.who === gone), [], 'never someone who left');
  // Management › Notifications decides
  await db.query('DELETE FROM inbox');
  const cfg: any = await call('notify.get', await at(EMAILS.admin), {});
  assert.deepEqual(cfg.rules.old, { on: true, who: ['agent', 'manager', 'owner'], people: [], phone: 'work' });
  await call('notify.set', await at(EMAILS.admin), { rules: { old: { ...cfg.rules.old, who: ['manager'] } } });
  await run(Date.parse('2026-12-19T11:05:00Z'));
  assert.deepEqual((await lines()).map((l) => l.who), [people.yacine]);
});

test('the hours are set with the call rules, and an older screen never resets them', async () => {
  const admin = await at(EMAILS.admin);
  const base = { slots: S.slots, tries: 6, firstMinutes: 15, paceMinutes: 5, cancelAfterNoAnswer: 0 };
  await call('admin.calls.save', admin, { ...base, oldHours: 24 });
  assert.equal(((await call('admin.pay.get', admin, {})) as any).calls.oldHours, 24);
  await call('admin.calls.save', admin, base);
  assert.equal(((await call('admin.pay.get', admin, {})) as any).calls.oldHours, 24);
  await assert.rejects(call('admin.calls.save', admin, { ...base, oldHours: 1000 }));
  // a shop that saved its call rules before this one: 36 h
  const { oldHours: _o, ...before36 } = S;
  await db.query(`UPDATE settings SET value = $1::jsonb WHERE key = 'calls'`, [JSON.stringify(before36)]);
  assert.equal(((await call('confirmation.list', admin, { sub: 'attente' })) as any).oldHours, 36);
});

// ---------------------------------------------------------------- a confirmation agency (The Closer)
const OWNER = { email: 'owner@boutique.dz', password: 'Owner-Password-1' };
const PW = 'Agence-Password-1';
let phoneN = 0;
const tph = () => `074${String(++phoneN).padStart(7, '0')}`;
async function inShop(t: Tenancy, shopId: number, email: string, password: string, now: () => number): Promise<Ctx> {
  const s = (await loadShop(t, { id: shopId }))!;
  const d = t.shop(s.schema);
  return { db: d, session: await login(d, email, password), now, emit: () => {}, shop: shopCtx(s, shopStatus(s, Date.now(), 3)), t };
}

test('an agency: every seller together in the box and the statistics, its own chef d’équipe told, the seller sees one line', async () => {
  const { PGlite } = await import('@electric-sql/pglite');
  const t = pgliteTenancy(new PGlite() as any);
  await migrate(t.shop('public'), (sql) => t.exec('public', sql));
  await seedBase(t.shop('public'), { ...OWNER, name: 'Amine' });
  await migrateAll(t);
  const { staff } = await staffLogin(t, OWNER.email, OWNER.password);
  const pctx: PCtx = { t, staff, now: () => Date.now() };
  const p = (name: string, input: unknown = {}) => platformCall(name, pctx, input) as Promise<any>;
  const plan = (await p('p.plans.list')).find((x: any) => x.code === 'business');
  const store = async (name: string, email: string) => {
    const made = await p('p.shops.create', { name, ownerName: 'Karim', ownerEmail: email, planId: plan.id, trialDays: 14 });
    await passwordFromLink(t, made.mail.token, PW);
    const d = t.shop((await loadShop(t, { id: made.id }))!.schema);
    const pid = Number((await d.query(`INSERT INTO products (name, sku, price) VALUES ('Vélo', 'VELO', 9000) RETURNING id`))[0].id);
    return { id: made.id as number, db: d, email, pid };
  };
  const real = () => Date.now();
  const oran = await store('Boutique Oran', 'karim@oran.dz');
  const alger = await store('Boutique Alger', 'lyes@alger.dz');
  const mail: any = await startSignup(t, { name: 'Samir', email: 'samir@closer.dz', phone: tph(), password: PW, storeName: 'The Closer', language: 'fr', terms: true, kind: 'agency' }, null);
  const ag = ((await confirmSignup(t, mail.token)) as any).shop.id as number;
  await p('p.agencies.verify', { id: ag, verified: true });
  const chief = await inShop(t, ag, 'samir@closer.dz', PW, real);
  await call('agency.prices', chief, { prices: { perConfirmed: 0, perDelivered: 150, perUpsell: 50, monthly: 0, bonusRate: { min: 70, amount: 20 }, bonusVolume: { above: 0, amount: 0 } } });
  for (const s of [oran, alger]) {
    const { id } = (await call('partners.request', await inShop(t, s.id, s.email, PW, real), { agencyId: ag, tasks: ['confirmation'], products: null })) as any;
    await call('agency.answer', chief, { id, accept: true });
  }
  const mk = async (name: string, email: string, roles: string[]) => Number(((await call('users.create', chief, { phone: tph(), name, email, password: PW, roles })) as any).id);
  const hakim = await mk('Hakim', 'hakim@closer.dz', ['agent_manager']);
  const omar = await mk('Omar', 'omar@closer.dz', ['agent_manager']);
  const nora = await mk('Nora', 'nora@closer.dz', ['confirmation']);
  await call('teams.place', chief, { id: hakim, boss: null, people: [nora] });
  // the evening slot of the day (a time the orders of the test can be older than)
  const now = NOW;
  const c = async (shop: number, email: string) => inShop(t, shop, email, PW, () => now);
  // 2 orders of Oran and 1 of Alger with Nora, in En cours for 3 days
  let k = 0;
  const made: { s: typeof oran; id: number }[] = [];
  for (const s of [oran, oran, alger]) {
    const owner = await inShop(t, s.id, s.email, PW, real);
    const o: any = await createOrder(owner, { customerName: 'Client', phone: `06610002${String(++k).padStart(2, '0')}`, wilayaId: 31, commune: 'Oran', address: '', isStopdesk: false, channel: 'landing', items: [{ productId: s.pid, variantId: null, qty: 1 }], discount: 0, confirm: false, isExchange: false } as any, s.db, { came: 'form' });
    const here = Number((await s.db.query('SELECT id FROM profiles WHERE email = $1', ['nora@closer.dz']))[0].id);
    await s.db.query(`UPDATE orders SET conf_status = 'no_answer', attempts = 1, agent_id = $2, last_call_at = $3, created_at = $4 WHERE id = $1`, [o.id, here, iso(now - 70 * H), iso(now - 73 * H)]);
    await s.db.query(`INSERT INTO order_events (order_id, at, user_id, kind, from_value, to_value) VALUES ($1, $2, $3, 'conf_status', 'new', 'no_answer')`, [o.id, iso(now - 72 * H), here]);
    made.push({ s, id: Number(o.id) });
  }
  // the chief, « Tous les vendeurs »: Nora once, her orders seller by seller
  const every = { ...(await c(ag, 'samir@closer.dz')), seller: 'all' as const };
  const box: any = await call('confirmation.old', every, {});
  assert.deepEqual([box.n, box.people.length, box.people[0].name, box.people[0].id, box.people[0].n], [3, 1, 'Nora', nora, 3]);
  assert.deepEqual(box.people[0].at.map((x: any) => [x.seller.name, x.ids.length]).sort(), [['Boutique Alger', 1], ['Boutique Oran', 2]]);
  // the statistics over the two sellers: Nora is one line, each seller next to the other, its orders say their seller
  const st: any = await call('confirmation.enCours', every, {});
  assert.deepEqual([st.live.inProgress, st.live.ages, st.live.left, st.live.ageValue], [3, [0, 0, 3, 0], 3, [0, 0, 27000, 0]], 'there for 72 h: over 36 h, not yet over 3 days');
  assert.deepEqual([st.ages, st.oldHours, st.agency, st.director], [[12, 36, 72], 36, true, false]);
  assert.deepEqual(st.lines.map((l: any) => [l.key, l.kind, l.id, l.name, l.inProgress, l.ages, l.left]), [[`u${nora}`, 'agent', nora, 'Nora', 3, [0, 0, 3, 0], 3]]);
  assert.deepEqual(st.sellers.map((s: any) => [s.name, s.key, s.inProgress, s.ages[2]]).sort(), [['Boutique Alger', `s${alger.id}`, 1, 1], ['Boutique Oran', `s${oran.id}`, 2, 2]]);
  assert.deepEqual(st.first.map((o: any) => [o.seller.name, o.agentName, o.why]).sort(), [['Boutique Alger', 'Nora', 'silent'], ['Boutique Oran', 'Nora', 'silent'], ['Boutique Oran', 'Nora', 'silent']]);
  const dy: any = await call('confirmation.enCoursDays', every, {});
  assert.deepEqual([dy.sum.entered, dy.sum.pending, dy.lines.map((l: any) => [l.id, l.entered]), dy.sellers.map((s: any) => [s.name, s.entered]).sort()], [3, 3, [[nora, 3]], [['Boutique Alger', 1], ['Boutique Oran', 2]]]);
  for (const set of ['old', 'left', 'entered'] as const) {
    const o: any = await call('confirmation.enCoursOrders', every, { set, line: `u${nora}` });
    assert.deepEqual([o.total, o.rows.length, o.rows.map((r: any) => r.seller.name).sort(), o.rows.every((r: any) => r.agentName === 'Nora')], [3, 3, ['Boutique Alger', 'Boutique Oran', 'Boutique Oran'], true], set);
  }
  const p2: any = await call('confirmation.enCoursOrders', every, { set: 'left', limit: 2, offset: 2 });
  assert.deepEqual([p2.total, p2.rows.length], [3, 1], 'the second page over the two sellers');
  const li: any = await call('confirmation.list', every, { sub: 'attente', pageSize: 50 });
  assert.deepEqual([li.buckets.old, li.oldHours, li.rows.every((r: any) => r.old)], [3, 36, true]);
  // her own banner, over her two sellers: her three red ones, the next one is red too
  const nb: any = await call('confirmation.banner', { ...(await c(ag, 'nora@closer.dz')), seller: 'all' as const }, {});
  assert.deepEqual([nb.old, nb.oldHours, nb.next.turn, li.rows.some((r: any) => r.ref === nb.next.ref)], [3, 36, 1, true]);
  // the best hours to call, over her list: the calls on her agency's orders, her two sellers added up — a call the shop's
  // own people made on their own order is never in it; the shop's side counts them all
  const own: any = await createOrder(await inShop(t, oran.id, oran.email, PW, real), { customerName: 'Client', phone: '0661000299', wilayaId: 31, commune: 'Oran', address: '', isStopdesk: false, channel: 'landing', items: [{ productId: oran.pid, variantId: null, qty: 1 }], discount: 0, confirm: false, isExchange: false } as any, oran.db, { came: 'form' });
  await oran.db.query('UPDATE orders SET conf_agency_id = NULL, agent_id = NULL WHERE id = $1', [own.id]);
  await oran.db.query(`INSERT INTO order_events (order_id, at, user_id, kind, from_value, to_value) VALUES ($1, $2, (SELECT min(id) FROM profiles WHERE agency_id IS NULL), 'conf_status', 'new', 'confirmed')`, [own.id, iso(now - 71 * H)]);
  const made1 = async (ctx: any) => ((await call('confirmation.callHours', ctx, {})) as any).hours.calls.reduce((a: number, b: number) => a + b, 0);
  assert.equal(await made1({ ...(await c(ag, 'nora@closer.dz')), seller: 'all' as const }), 3);
  assert.equal(await made1({ ...(await c(ag, 'nora@closer.dz')), seller: oran.id }), 2);
  assert.equal(await made1(await c(oran.id, oran.email)), 3);
  // her chef d'équipe sees her, another one nothing
  const h: any = await call('confirmation.old', { ...(await c(ag, 'hakim@closer.dz')), seller: 'all' as const }, {});
  assert.equal(h.n, 3);
  const other: any = await call('confirmation.old', { ...(await c(ag, 'omar@closer.dz')), seller: 'all' as const }, {});
  assert.equal(other.n, 0);
  await assert.rejects(call('confirmation.old', { ...(await c(ag, 'nora@closer.dz')), seller: 'all' as const }, {}));
  // the seller: his agency is one line, never its agents
  const mine: any = await call('confirmation.old', await c(oran.id, oran.email), {});
  assert.deepEqual(mine.people.map((x: any) => [x.kind, x.name, x.n]), [['agency', 'The Closer', 2]]);
  const his: any = await call('confirmation.enCours', await c(oran.id, oran.email), {});
  assert.deepEqual(his.lines.map((l: any) => [l.key, l.kind, l.id ?? null, l.name, l.left]), [[`a${ag}`, 'agency', null, 'The Closer', 2]]);
  assert.deepEqual(his.first.map((o: any) => [o.agentName, o.confAgencyId]), [[null, ag], [null, ag]], 'never the agent’s name');
  const theirs: any = await call('confirmation.enCoursOrders', await c(oran.id, oran.email), { set: 'left', line: `a${ag}` });
  assert.ok(theirs.total === 2 && theirs.rows.every((r: any) => r.agentName === null && r.confAgencyId === ag));
  assert.equal(((await call('confirmation.enCoursOrders', await c(oran.id, oran.email), { set: 'left', line: `u${nora}` })) as any).total, 0, 'asked by the agent’s key: nothing');
  for (const name of ['confirmation.enCours', 'confirmation.enCoursDays'] as const) await assert.rejects(call(name, { ...(await c(ag, 'nora@closer.dz')), seller: 'all' as const }, {}), /chef de l’agence et à ses chefs d’équipe/);
  await assert.rejects(call('confirmation.enCoursOrders', { ...(await c(ag, 'nora@closer.dz')), seller: 'all' as const }, { set: 'left' }), /chef de l’agence et à ses chefs d’équipe/);
  // the bell, at 16:05 in Algiers: Nora, Hakim (not Omar) and the chief, in the agency's own bell
  const slot = Date.parse('2026-12-18T15:05:00Z');
  await inboxRun({ ...(await c(oran.id, oran.email)), now: () => slot });
  const bell = (await chief.db.query(`SELECT i.profile_id AS who, i.title, i.body FROM inbox i WHERE i.tag LIKE 'old-%' ORDER BY i.profile_id, i.id`)).map((r: any) => [Number(r.who), r.title, r.body]);
  const samir = Number(chief.session.profile.id);
  const team = ['🔴 2 commandes attendent depuis plus de 36 h dans votre équipe', 'Boutique Oran · Nora 2'];
  assert.deepEqual(bell.filter((x) => x[0] === hakim), [[hakim, ...team]]);
  assert.deepEqual(bell.filter((x) => x[0] === samir), [[samir, ...team]]);
  assert.deepEqual(bell.filter((x) => x[0] === omar), [], 'another chef d’équipe is not told');
  assert.equal(bell.filter((x) => x[0] === nora)[0]?.[1], '🔴 2 commandes attendent depuis plus de 36 h : appelez-les d’abord');
  assert.deepEqual(await oran.db.query(`SELECT 1 FROM inbox WHERE tag LIKE 'old-%'`), [], 'nothing in the seller’s bell: the agency follows its own people');
  // the next morning: one of the two waits « à donner » with Hakim, the other is nobody's
  await chief.db.query('DELETE FROM inbox');
  const hakimThere = Number((await oran.db.query('SELECT id FROM profiles WHERE email = $1', ['hakim@closer.dz']))[0].id);
  const [o1, o2] = made.filter((x) => x.s === oran).map((x) => x.id);
  await oran.db.query('UPDATE orders SET agent_id = NULL, conf_manager_id = $2 WHERE id = $1', [o1, hakimThere]);
  await oran.db.query('UPDATE orders SET agent_id = NULL WHERE id = $1', [o2]);
  await inboxRun({ ...(await c(oran.id, oran.email)), now: () => Date.parse('2026-12-19T08:05:00Z') });
  const next = (await chief.db.query(`SELECT profile_id AS who, title, body FROM inbox WHERE tag LIKE 'old-%' ORDER BY profile_id`)).map((r: any) => [Number(r.who), r.title, r.body]);
  assert.deepEqual(
    next.sort((p1: any, p2: any) => p1[0] - p2[0]),
    [
      [samir, '🔴 2 commandes attendent depuis plus de 36 h dans votre équipe', 'Boutique Oran · Sans agent 2'],
      [hakim, '🔴 1 commande attend depuis plus de 36 h dans votre équipe', 'Boutique Oran · Sans agent 1'],
    ].sort((p1: any, p2: any) => p1[0] - p2[0]),
  );
});
