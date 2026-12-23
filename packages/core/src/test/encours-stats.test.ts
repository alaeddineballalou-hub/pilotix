// En cours › Statistiques, the owner's mix (19 Dec 2026, out of 5 pictures: « Mix between 3 and 2 », then « Add join rate
// and mid join tentative »): how long the orders wait, called today or not, which to call first — then, over the days he
// picks, the clients reached, at which call, and what was saved. Every number opens the very orders it counts.
import assert from 'node:assert/strict';
import { before, beforeEach, test } from 'node:test';
import { bestHours, type CallSettings, callsToReach, DEFAULT_CALL_SETTINGS, hourState } from '@pilotix/shared';
import { call, Ctx, Db } from '../index';
import { EC_SETS } from '../modules/confirmation';
import { ageHours, ageOf, byCallFirst, callWhy, leftToday } from '../modules/encours';
import { EC_FAN, ECO_FAN, ED_FAN } from '../modules/fanout';
import { EMAILS, setup } from './harness';

const H = 3_600_000;
/** Saturday 19 Dec 2026, 14:30 in Algiers */
const NOW = Date.parse('2026-12-19T13:30:00Z');
const iso = (t: number) => new Date(t).toISOString();
const ago = (h: number) => iso(NOW - h * H);

// ---------------------------------------------------------------- the rules
test('the 4 ages: a third of the shop’s hours, its hours, twice them', () => {
  assert.deepEqual(ageHours(36 * H), [12, 36, 72], '12 h, 36 h, 3 days');
  assert.deepEqual(ageHours(24 * H), [8, 24, 48]);
  assert.deepEqual(ageHours(1 * H), [1, 1, 2], 'never under an hour');
  assert.deepEqual(ageHours(0), [12, 36, 72], 'the rule turned off: the same scale');
  const L = ageHours(36 * H);
  assert.deepEqual([0, 12, 12.1, 36, 36.1, 72, 72.1, 900].map((h) => ageOf(h * H, L)), [0, 0, 1, 1, 2, 2, 3, 3], 'exactly 36 h: not over yet');
});

test('« À appeler » today: no call saved today, or the customer’s time has come; one that waits for its time is in no count', () => {
  const o = (last: string | null, next: string | null = null) => leftToday({ lastCallAt: last, nextCallAt: next }, NOW);
  assert.equal(o(null), true, 'never called');
  assert.equal(o('2026-12-18T22:59:00Z'), true, '23:59 in Algiers: yesterday');
  assert.equal(o('2026-12-18T23:01:00Z'), false, '00:01 in Algiers: today');
  assert.equal(o(ago(30), iso(NOW + H)), false, 'the customer said in an hour');
  assert.equal(o(ago(30), ago(1)), true, 'the customer’s time has passed');
  assert.equal(o(ago(3), ago(1)), true, '… and the call of this morning was before it');
  assert.equal(o(ago(0.5), ago(1)), false, '… but he was called since');
});

test('« À appeler en premier »: the customers who were promised a call, then the ones left the longest', () => {
  const o = (total: number, last: string | null, next: string | null, created: string) => ({ total, ...callWhy({ lastCallAt: last, nextCallAt: next, createdAt: created }) });
  const promised = o(1, ago(20), ago(2), ago(90));
  const silent = o(2, ago(60), null, ago(200));
  const never = o(3, null, null, ago(80));
  const recent = o(4, ago(15), null, ago(300));
  assert.deepEqual([promised.why, silent.why, never.why], ['callback', 'silent', 'never']);
  assert.equal(o(1, ago(1), ago(2), ago(90)).why, 'silent', 'called since the time he asked for');
  assert.deepEqual([recent, silent, never, promised].sort(byCallFirst).map((x) => x.total), [1, 3, 2, 4]);
  const same = o(9, ago(60), null, ago(200));
  assert.deepEqual([silent, same].sort(byCallFirst).map((x) => x.total), [9, 2], 'left as long: the biggest order');
});

test('« Appels pour joindre »: the middle call and the average', () => {
  assert.equal(callsToReach([]), null);
  assert.equal(callsToReach([0, 0]), null, 'nobody answered');
  assert.deepEqual(callsToReach([0, 4, 1]), { n: 5, mid: 2, avg: 2.2 });
  assert.equal(callsToReach([0, 5, 5])?.mid, 3, 'two middle ones: the upper, as every middle value here');
  assert.equal(callsToReach([0, 9, 0, 0, 0, 0, 0, 0, 0, 1])?.mid, 2, 'one customer called 10 times does not move it');
});

test('« Meilleures heures »: one hour per part of the day, never one with too few calls', () => {
  const h = (x: Record<number, [number, number]>) => ({ calls: Array.from({ length: 24 }, (_, k) => x[k]?.[0] ?? 0), ok: Array.from({ length: 24 }, (_, k) => x[k]?.[1] ?? 0) });
  const r = bestHours(h({ 2: [30, 30], 22: [30, 30], 9: [40, 12], 10: [9, 9], 11: [71, 24], 12: [20, 10], 13: [30, 15], 17: [50, 28], 19: [49, 33] }));
  assert.deepEqual(r, [
    { key: 'morning', best: { hour: 11, calls: 71, ok: 24 } }, // 10 h: 9 answers out of 9 is luck
    { key: 'afternoon', best: { hour: 13, calls: 30, ok: 15 } }, // as good as 12 h, with more calls
    { key: 'evening', best: { hour: 19, calls: 49, ok: 33 } },
  ]);
  assert.deepEqual(bestHours(h({ 16: [10, 0] })).map((x) => x.best), [null, { hour: 16, calls: 10, ok: 0 }, null]);
  const part = (id: number, hours: object) => ({ seller: { id, name: `B${id}` }, out: { sum: {}, lines: [], hours } });
  assert.deepEqual((ED_FAN.merge([part(1, h({ 9: [3, 1] })), part(2, h({ 9: [4, 2], 18: [1, 1] }))] as any, {}) as any).hours, h({ 9: [7, 3], 18: [1, 1] }), 'the sellers add up');
});

test('« Meilleures heures » over the agent’s list: now, over, or in how long (Algiers)', () => {
  const at = (hm: string) => Date.parse(`2026-12-22T${hm}:00+01:00`);
  assert.deepEqual(hourState(15, at('15:20')), { state: 'now' });
  assert.deepEqual([hourState(15, at('15:00')).state, hourState(15, at('15:59')).state, hourState(15, at('16:00')).state], ['now', 'now', 'past']);
  assert.deepEqual(hourState(11, at('15:20')), { state: 'past' });
  const n = hourState(18, at('15:20'));
  assert.ok(n.state === 'next' && Math.round(n.inMs / 60_000) === 160);
});

test('« Tous les vendeurs »: each seller keeps its own hours, a person is one line, the lists keep their order', () => {
  const part = (id: number, out: any) => ({ seller: { id, name: `Boutique ${id}` }, out });
  const s = (ages: number[], old: number, left: number) => ({ inProgress: ages.reduce((a, b) => a + b, 0) + 1, wait: 1, ages, ageValue: ages.map((x) => x * 100), old, oldValue: old * 100, called: 0, left });
  const nora = (x: any) => ({ key: 'u7', kind: 'agent', id: 7, name: 'Nora', team: null, ...x });
  const first = (id: number, why: string, at: string) => ({ id, ref: `PX${id}`, total: 1, why, at, agentName: 'Nora', confAgencyId: 5 });
  // Boutique 1 turned its hours off: its old orders are nobody's « stuck »
  const a = { live: s([1, 0, 0, 4], 0, 2), ages: [12, 36, 72], oldHours: 0, first: [first(1, 'silent', ago(90))], lines: [nora(s([1, 0, 0, 4], 0, 2))], agency: true };
  const b = { live: s([0, 2, 1, 1], 2, 3), ages: [8, 24, 48], oldHours: 24, first: [first(2, 'silent', ago(100)), first(3, 'callback', ago(1)), first(4, 'silent', ago(80))], lines: [nora(s([0, 2, 1, 1], 2, 3))], agency: true };
  const r: any = EC_FAN.merge([part(1, a), part(2, b)] as any, {});
  assert.deepEqual([r.live.ages, r.live.old, r.live.oldValue, r.live.left, r.live.wait, r.ages, r.oldHours], [[1, 2, 1, 5], 2, 200, 5, 2, [8, 24, 48], 24]);
  assert.deepEqual(r.lines.map((l: any) => [l.key, l.ages, l.old]), [['u7', [1, 2, 1, 5], 2]]);
  assert.deepEqual(r.first.map((o: any) => [o.id, o.seller.id]), [[3, 2], [2, 2], [1, 1]], 'the customer who was promised a call, then the ones left the longest');
  assert.deepEqual(r.sellers.map((x: any) => [x.key, x.kind, x.id, x.old]), [['s1', 'seller', 1, 0], ['s2', 'seller', 2, 2]]);
  // the filters' choices: a team and an agent once, each product with its seller (two stores' numbers are not the same)
  const pick = (id: number, name: string) => ({ ...part(id, { by: 'people', teams: [{ key: 't1', name: 'RAY', kind: 'team' }], team: { key: 't1', name: 'RAY' }, agents: [{ id: 7, name: 'Nora' }, { id: id + 10, name }], products: [{ id: 40, name: 'Tapis' }], lines: [], live: s([0, 0, 0, 0], 0, 0) }) });
  const f: any = EC_FAN.merge([pick(1, 'Zoé'), pick(2, 'Ali')] as any, {});
  assert.deepEqual([f.teams.length, f.team.name, f.agents.map((x: any) => x.name)], [1, 'RAY', ['Ali', 'Nora', 'Zoé']]);
  assert.deepEqual(f.products.map((x: any) => [x.id, x.seller.name]), [[40, 'Boutique 1'], [40, 'Boutique 2']]);
  // per product: the same number in two stores is two products; per team: one line
  const prod = (n: number) => ({ key: 'p40', kind: 'product', id: 40, name: 'Tapis', team: null, ...s([n, 0, 0, 0], 0, n) });
  const g: any = EC_FAN.merge([part(1, { by: 'product', live: s([1, 0, 0, 0], 0, 1), lines: [prod(1)] }), part(2, { by: 'product', live: s([2, 0, 0, 0], 0, 2), lines: [prod(2)] })] as any, {});
  assert.deepEqual([g.by, g.lines.map((l: any) => [l.key, l.name, l.of, l.left])], ['product', [['s1p40', 'Tapis', 'Boutique 1', 1], ['s2p40', 'Tapis', 'Boutique 2', 2]]]);
  const d = (entered: number, at: number[]) => ({ entered, saved: 1, lost: 1, pending: entered - 2, never: 1, at });
  const e: any = ED_FAN.merge([part(1, { sum: d(5, [0, 3]), lines: [nora(d(5, [0, 3]))] }), part(2, { sum: d(4, [0, 1, 0, 2]), lines: [nora(d(4, [0, 1, 0, 2]))] })] as any, {});
  assert.deepEqual([e.sum, e.lines.length, e.lines[0].at], [{ entered: 9, saved: 2, lost: 2, pending: 5, never: 2, at: [0, 4, 0, 2] }, 1, [0, 4, 0, 2]]);
  const row = (id: number, at: string, x: object = {}) => ({ id, total: 1, at, since: null, why: null, ...x });
  const merge = (set: string, rows: any[][], page = {}) => (ECO_FAN.merge(rows.map((rs, k) => part(k + 1, { total: rs.length, rows: rs })) as any, { set, ...page }) as any).rows.map((x: any) => x.id);
  assert.deepEqual(merge('lost', [[row(1, ago(3)), row(2, ago(9))], [row(3, ago(5))]]), [1, 3, 2], 'over the days: the latest first');
  const w = (id: number, h: number) => row(id, ago(h), { since: ago(h) });
  assert.deepEqual(merge('old', [[w(1, 90), w(2, 40)], [w(3, 60)]]), [1, 3, 2], 'what waits: the oldest first');
  const c = (id: number, why: string, h: number) => row(id, ago(99), { since: ago(99), why: { why, at: ago(h) } });
  assert.deepEqual(merge('left', [[c(1, 'silent', 90), c(2, 'silent', 40)], [c(3, 'callback', 1), c(4, 'never', 60)]], { limit: 3 }), [3, 1, 4], '« à appeler »: the ones to call first, a page at a time');
});

// ---------------------------------------------------------------- a store
let db: Db;
let as: (email: string) => Promise<Ctx>;
let ids: number[] = [];
let people: Record<'samira' | 'rania' | 'yacine' | 'admin', number>;
/** (a person logs in once: each password check is slow on purpose) */
const loggedIn = new Map<string, Promise<Ctx>>();
const at = async (email: string, now = NOW): Promise<Ctx> => {
  if (!loggedIn.has(email)) loggedIn.set(email, as(email));
  return { ...(await loggedIn.get(email)!), now: () => now };
};
const saveCalls = (extra: Partial<CallSettings> = {}) =>
  db.query(`INSERT INTO settings (key, value) VALUES ('calls', $1::jsonb) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`, [JSON.stringify({ ...DEFAULT_CALL_SETTINGS, tries: 6, ...extra })]);

/** An order of En cours: its first call `enteredH` hours ago (null: « À vérifier », never called), the others at `calls`. */
async function put(id: number, o: { agent: number | null; enteredH: number; calls?: number[]; next?: number; status?: string; came?: string; total?: number; never?: boolean }) {
  const all = o.never ? [] : [o.enteredH, ...(o.calls ?? [])];
  const status = o.status ?? (o.never ? 'to_check' : 'no_answer');
  await db.query(
    `UPDATE orders SET conf_status = $2, agent_id = $3, attempts = $4, last_call_at = $5, next_call_at = $6, created_at = $7, assigned_at = $7, confirmed_at = NULL,
       follow_status = NULL, conf_manager_id = NULL, conf_agency_id = NULL, came = $8, total = $9 WHERE id = $1`,
    [id, status, o.agent, all.length, all.length ? ago(all[all.length - 1]) : null, o.next === undefined ? null : iso(NOW + o.next * H), ago(o.enteredH + (o.never ? 0 : 1)), o.came ?? 'form', o.total ?? 1000],
  );
  await db.query('DELETE FROM order_events WHERE order_id = $1', [id]);
  for (const [k, h] of all.entries())
    await db.query(`INSERT INTO order_events (order_id, at, user_id, kind, from_value, to_value) VALUES ($1, $2, $3, 'conf_status', $4, $5)`, [id, ago(h), o.agent ?? people.admin, k ? 'no_answer' : 'new', k === all.length - 1 ? status : 'no_answer']);
}
/** It leaves En cours: `who` null = Pilotix itself (« Annulée automatiquement après N appels »). */
async function close(id: number, hoursAgo: number, to: string, who: number | null, note: string | null = null) {
  await db.query(`INSERT INTO order_events (order_id, at, user_id, kind, from_value, to_value, note) VALUES ($1, $2, $3, 'conf_status', 'no_answer', $4, $5)`, [id, ago(hoursAgo), who, to, note]);
  await db.query('UPDATE orders SET conf_status = $2 WHERE id = $1', [id, to]);
}

before(async () => {
  ({ db, as } = await setup(120));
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
const now = async (email: string, i: object = {}) => (await call('confirmation.enCours', await at(email), i)) as any;
const days = async (email: string, i: object = {}) => (await call('confirmation.enCoursDays', await at(email), i)) as any;
const orders = async (email: string, i: object) => (await call('confirmation.enCoursOrders', await at(email), { limit: 100, ...i })) as any;
const idsOf = (r: any) => r.rows.map((x: any) => x.id);
const line = (r: any, key: string) => r.lines.find((l: any) => l.key === key);

/** One order of each kind: 5 of Samira, 2 of Rania, 1 of nobody. */
async function live() {
  const [a1, a2, a3, a4, a5, r1, r2, n1] = ids;
  const S = people.samira;
  await put(a1, { agent: S, enteredH: 200, calls: [60], total: 5000 }); // over 3 days, no call for 60 h
  await put(a2, { agent: S, enteredH: 50, calls: [1], total: 3000 }); // over 36 h, called at 13:30
  await put(a3, { agent: S, enteredH: 20, total: 2000 }); // yesterday 18:30
  await put(a4, { agent: S, enteredH: 5, total: 1000 }); // this morning 9:30
  await put(a5, { agent: S, enteredH: 90, calls: [30], next: 20, status: 'postponed', total: 700 }); // the customer said tomorrow
  await put(r1, { agent: people.rania, enteredH: 30, calls: [5], next: -2, total: 400 }); // « Rappel » at 12:30, not called
  await put(r2, { agent: people.rania, enteredH: 80, never: true, total: 300 }); // « À vérifier », never called
  await put(n1, { agent: null, enteredH: 3, total: 100 });
  return { a1, a2, a3, a4, a5, r1, r2, n1 };
}

test('what waits: the 4 ages, called today or not — each order in one of them, and in one line', async () => {
  const O = await live();
  const r = await now(EMAILS.admin);
  assert.deepEqual(r.live, { inProgress: 8, wait: 1, ages: [2, 2, 1, 2], ageValue: [1100, 2400, 3000, 5300], old: 3, oldValue: 8300, called: 3, left: 4 });
  assert.deepEqual([r.ages, r.oldHours], [[12, 36, 72], 36]);
  // the red number is the red box's and the list's
  const box: any = await call('confirmation.old', await at(EMAILS.admin), {});
  assert.deepEqual([box.n, box.value], [r.live.old, r.live.oldValue]);
  assert.deepEqual([r.live.old, r.live.oldValue], [r.live.ages[2] + r.live.ages[3], r.live.ageValue[2] + r.live.ageValue[3]], 'the two red ages');
  const list: any = await call('confirmation.list', await at(EMAILS.admin), { sub: 'attente', pageSize: 5 });
  assert.deepEqual([list.total, list.buckets.old], [8, 3]);
  // each agent, his team, and what nobody has
  assert.deepEqual(
    r.lines.map((l: any) => [l.kind, l.name, l.team?.name ?? null, l.inProgress, l.ages, l.called, l.left]).sort((a: any, b: any) => b[3] - a[3]),
    [['agent', 'Samira', 'Équipe Yacine', 5, [1, 1, 1, 1], 2, 2], ['agent', 'Rania', null, 2, [0, 1, 0, 1], 0, 2], ['none', '', null, 1, [1, 0, 0, 0], 1, 0]],
  );
  // which to call first: the promised one, then the ones left the longest
  assert.deepEqual(r.first.map((o: any) => [o.id, o.why, o.at, o.agentName, o.total]), [
    [O.r1, 'callback', iso(NOW - 2 * H), 'Rania', 400],
    [O.r2, 'never', ago(80), 'Rania', 300],
    [O.a1, 'silent', ago(60), 'Samira', 5000],
  ]);
  assert.equal(r.director, true);
});

test('what waits, for a manager and for a team opened: that team only; a plain agent never sees it', async () => {
  await live();
  const m = await now(EMAILS.manager);
  assert.deepEqual([m.live.inProgress, m.live.ages, m.live.left, m.director, m.team], [5, [1, 1, 1, 1], 2, false, null]);
  assert.deepEqual(m.lines.map((l: any) => [l.id, l.team]), [[people.samira, null]]);
  // (his rule of 8 Dec 2026: a chef never has the orders nobody was given — a team opened is what its chef sees, and what
  // its line says)
  const t = await now(EMAILS.admin, { team: 'ty' });
  assert.deepEqual([t.live, t.director, t.team], [m.live, false, { key: 'ty', name: 'Équipe Yacine' }], 'the very numbers of its chef');
  await assert.rejects(now(EMAILS.conf), /Accès refusé/);
  await assert.rejects(days(EMAILS.conf), /Accès refusé/);
  await assert.rejects(orders(EMAILS.conf, { set: 'left' }), /Accès refusé/);
});

test('the shop turned « plus de N heures » off: the same ages, nothing red', async () => {
  await live();
  await saveCalls({ oldHours: 0 });
  const r = await now(EMAILS.admin);
  assert.deepEqual([r.live.ages, r.ages, r.oldHours, r.live.old, r.live.oldValue], [[2, 2, 1, 2], [12, 36, 72], 0, 0, 0]);
  assert.equal((await orders(EMAILS.admin, { set: 'old' })).total, 0);
  await saveCalls({ oldHours: 24 });
  const d = await now(EMAILS.admin);
  assert.deepEqual([d.ages, d.live.ages, d.oldHours, d.live.old], [[8, 24, 48], [2, 1, 1, 3], 24, 4]);
});

/** The 7 days: 3 saved, 3 lost, 1 waiting; 5 answered (at their 2nd call but one), 2 never did. */
async function week() {
  const [s1, s2, no1, nev, wn, wait, dup, cartLost, cartSaved, older, outside, direct, lateDup] = ids.slice(10);
  const S = people.samira;
  const R = people.rania;
  await put(s1, { agent: S, enteredH: 50, calls: [45], total: 4000 });
  await close(s1, 40, 'confirmed', S);
  await put(s2, { agent: S, enteredH: 50, total: 2000 });
  await close(s2, 30, 'no_stock', S);
  await put(no1, { agent: S, enteredH: 50 });
  await close(no1, 20, 'cancelled', S, 'Prix trop élevé');
  await put(nev, { agent: S, enteredH: 100, calls: [90, 80] });
  await close(nev, 80, 'cancelled', null, 'Annulée automatiquement après 3 appels sans réponse');
  await put(wn, { agent: R, enteredH: 50 });
  await close(wn, 20, 'wrong_number', R);
  await put(wait, { agent: R, enteredH: 50 });
  await put(dup, { agent: S, enteredH: 50 });
  await close(dup, 20, 'duplicate', S);
  // finished, then seen to be a duplicate: nobody's, finished or not
  await put(lateDup, { agent: S, enteredH: 50 });
  await close(lateDup, 20, 'cancelled', S, 'Changé d’avis');
  await db.query(`UPDATE orders SET conf_status = 'duplicate' WHERE id = $1`, [lateDup]);
  // an abandoned cart counts only once confirmed (the owner's rule, 24 Nov 2026)
  await put(cartLost, { agent: S, enteredH: 50, came: 'abandoned' });
  await close(cartLost, 20, 'cancelled', S);
  await put(cartSaved, { agent: R, enteredH: 50, came: 'abandoned', total: 500 });
  await close(cartSaved, 20, 'confirmed', R);
  // entered 10 days ago, finished in these days: in « joints », not in « sauvées »
  await put(older, { agent: S, enteredH: 240 });
  await close(older, 48, 'confirmed', S);
  await put(outside, { agent: S, enteredH: 900 });
  // confirmed at its first call: Nouvelles', never En cours'
  await put(direct, { agent: S, enteredH: 50, status: 'confirmed' });
  return { s1, s2, no1, nev, wn, wait, cartSaved, older };
}

test('over the days picked: reached and never, at which call, and what became of the ones that entered', async () => {
  const O = await week();
  const r = await days(EMAILS.admin);
  assert.deepEqual(r.sum, { entered: 7, saved: 3, lost: 3, pending: 1, never: 2, at: [0, 4, 1] }, '7 days by default');
  assert.deepEqual(callsToReach(r.sum.at), { n: 5, mid: 2, avg: 2.2 });
  const samira = line(r, `u${people.samira}`);
  const rania = line(r, `u${people.rania}`);
  assert.deepEqual([samira.entered, samira.saved, samira.lost, samira.pending, samira.never, samira.at, samira.team?.key], [4, 2, 2, 0, 1, [0, 3, 1], 'ty']);
  assert.deepEqual([rania.entered, rania.saved, rania.lost, rania.pending, rania.never, rania.at, rania.team], [3, 1, 1, 1, 1, [0, 1], null]);
  assert.equal(r.lines.length, 2);
  // the days asked, by the day each thing happened
  assert.equal((await days(EMAILS.admin, { per: 'today' })).sum.entered, 0);
  const d17 = await days(EMAILS.admin, { per: 'custom', from: '2026-12-17', to: '2026-12-17' });
  assert.deepEqual([d17.sum.entered, d17.sum.saved, d17.sum.at, d17.sum.never], [6, 3, [0, 1, 1], 0], 'entered on the 17th, whatever the day they ended; finished on the 17th: « older » (2nd call) and s1 (3rd)');
  // a manager, a team opened
  assert.deepEqual([(await days(EMAILS.manager)).sum.entered, (await days(EMAILS.admin, { team: 'ty' })).sum.entered], [4, 4]);
  // an order put back and finished again counts once, as it ended, with every call
  await db.query(`INSERT INTO order_events (order_id, at, user_id, kind, from_value, to_value) VALUES ($1, $2, $3, 'conf_status', 'cancelled', 'no_answer')`, [O.no1, ago(10), people.samira]);
  await close(O.no1, 5, 'confirmed', people.samira);
  const again = await days(EMAILS.admin);
  assert.deepEqual([again.sum.entered, again.sum.saved, again.sum.lost, again.sum.never, again.sum.at], [7, 4, 2, 2, [0, 3, 1, 1]]);
});

test('« Meilleures heures »: every call of the last 7 days at its hour in Algiers, the page’s filters apply, the dates do not', async () => {
  const S = people.samira;
  const [a, b2, c] = ids;
  await put(a, { agent: S, enteredH: 50 });
  await put(b2, { agent: people.rania, enteredH: 50 });
  await put(c, { agent: S, enteredH: 50 });
  await db.query('DELETE FROM order_events WHERE order_id = ANY($1)', [[a, b2, c]]);
  const ev = (id: number, t: string, who: number | null, kind: string, from: string | null, to: string, note: string | null = null, data: object = {}) =>
    db.query('INSERT INTO order_events (order_id, at, user_id, kind, from_value, to_value, note, data) VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb)', [id, t, who, kind, from, to, note, JSON.stringify(data)]);
  await ev(a, '2026-12-17T08:30:00Z', S, 'conf_status', 'new', 'no_answer'); // 9:30 in Algiers
  await ev(a, '2026-12-17T12:10:00Z', S, 'call', null, 'busy'); // 13:10
  await ev(a, '2026-12-17T17:00:00Z', S, 'conf_status', 'no_answer', 'no_answer', null, { callback: '2026-12-18T10:00:00Z' }); // 18:00: « Rappel »
  await ev(a, '2026-12-18T10:00:00Z', S, 'conf_status', 'no_answer', 'no_answer'); // 11:00, put right 2 min later: one call
  await ev(a, '2026-12-18T10:02:00Z', S, 'conf_status', 'no_answer', 'confirmed');
  await ev(a, '2026-12-18T15:00:00Z', S, 'conf_status', 'confirmed', 'cancelled', 'Changé d’avis'); // no call of the confirmation
  await ev(a, '2026-12-18T16:00:00Z', S, 'call', null, 'busy', 'Occupé', { result: 'busy' }); // Suivi's
  await ev(b2, '2026-12-17T08:45:00Z', people.rania, 'conf_status', 'new', 'cancelled', 'Prix trop élevé'); // 9:45: he said no, he answered
  await ev(b2, '2026-12-01T08:45:00Z', people.rania, 'conf_status', 'new', 'no_answer'); // over 7 days ago
  await ev(c, '2026-12-17T08:50:00Z', S, 'conf_status', 'new', 'wrong_number'); // 9:50
  await ev(c, '2026-12-17T19:00:00Z', null, 'conf_status', 'no_answer', 'cancelled', 'Annulée automatiquement après 3 appels sans réponse'); // Pilotix itself
  const hours = async (who: string, i: object = {}) => {
    const h = (await days(who, i)).hours;
    return h.calls.flatMap((n: number, k: number) => (n ? [[k, n, h.ok[k]]] : []));
  };
  const all = [[9, 3, 1], [11, 1, 1], [13, 1, 0], [18, 1, 1]];
  assert.deepEqual(await hours(EMAILS.admin), all);
  assert.deepEqual(await hours(EMAILS.admin, { dated: true, per: 'today' }), all, 'always the last 7 days');
  const samira = [[9, 2, 0], [11, 1, 1], [13, 1, 0], [18, 1, 1]];
  assert.deepEqual(await hours(EMAILS.admin, { agent: S }), samira);
  assert.deepEqual(await hours(EMAILS.manager), samira, 'a manager: his team’s calls only');
  // over an agent's En cours: everybody's calls, not only his — who has no right to the list has none
  const h = ((await call('confirmation.callHours', await at(EMAILS.conf), {})) as any).hours;
  assert.deepEqual(h.calls.flatMap((n: number, k: number) => (n ? [[k, n, h.ok[k]]] : [])), all);
  await assert.rejects(call('confirmation.callHours', await at(EMAILS.depot), {}), /Accès refusé/);
});

// ---------------------------------------------------------------- the filters (19 Dec 2026)
/** the numbers of a line (or of the cards), by the orders each one opens */
const count = (l: any, d: any): Record<(typeof EC_SETS)[number], number> => {
  const z = l ?? { inProgress: 0, ages: [0, 0, 0, 0], old: 0, left: 0, called: 0, wait: 0 };
  const x = d ?? { never: 0, entered: 0, saved: 0, lost: 0, pending: 0, at: [] };
  return { all: z.inProgress, age0: z.ages[0], age1: z.ages[1], age2: z.ages[2], age3: z.ages[3], old: z.old, left: z.left, called: z.called, wait: z.wait, reached: x.at.reduce((s: number, v: number) => s + v, 0), never: x.never, entered: x.entered, saved: x.saved, lost: x.lost, pending: x.pending };
};
/** With these filters, every number of the three tables opens the very orders it counts; per agent and per team, the lines
 *  add up to the cards. */
async function check(who: string, f: object, sets: readonly (typeof EC_SETS)[number][] = EC_SETS) {
  for (const by of ['people', 'team', 'product'] as const) {
    const n0 = await now(who, { ...f, by });
    const d0 = await days(who, { ...f, by });
    assert.deepEqual([n0.by, d0.by], [by, by]);
    const keys = [...new Set<string>([...n0.lines, ...d0.lines].map((l: any) => l.key))];
    const say = `${who} ${JSON.stringify(f)} ${by}`;
    for (const set of sets) {
      const all = count(n0.live, d0.sum)[set];
      const total = (await orders(who, { ...f, by, set })).total;
      assert.equal(total, all, `${say} all ${set}`);
      let sum = 0;
      for (const key of keys) {
        const want = count(line(n0, key), line(d0, key))[set];
        sum += want;
        const o = await orders(who, { ...f, by, line: key, set });
        assert.deepEqual([o.total, o.rows.length, new Set(idsOf(o)).size], [want, want, want], `${say} ${key} ${set}`);
      }
      if (by === 'product') assert.ok(sum >= all, `${say}: an order is on each of its products' lines (${set})`);
      else assert.equal(sum, all, `${say}: the lines add up (${set})`);
    }
  }
}
/** These orders hold these products only. */
async function hold(of: Record<number, number[]>) {
  for (const [order, products] of Object.entries(of)) {
    await db.query('DELETE FROM order_items WHERE order_id = $1', [Number(order)]);
    for (const p of products) await db.query(`INSERT INTO order_items (order_id, product_id, name, qty, unit_price) SELECT $1, id, name, 1, 100 FROM products WHERE id = $2`, [Number(order), p]);
  }
}
const teams = (list: object[]) => db.query(`UPDATE settings SET value = $1::jsonb WHERE key = 'teams'`, [JSON.stringify(list)]);
const some: readonly (typeof EC_SETS)[number][] = ['all', 'old', 'left', 'called', 'reached', 'never', 'entered', 'saved', 'lost'];

test('the filters: an agent, a product, a team, and two at once — the cards, the first to call and the table follow', async () => {
  const L = await live();
  const [p1, p2, p3] = (await db.query('SELECT id, name FROM products ORDER BY name, id LIMIT 3')).map((r: any) => ({ id: Number(r.id), name: String(r.name) }));
  await hold({ [L.a1]: [p1.id], [L.a2]: [p1.id, p2.id], [L.a3]: [p2.id], [L.a4]: [p1.id], [L.a5]: [p3.id], [L.r1]: [p1.id], [L.r2]: [p2.id], [L.n1]: [p3.id] });
  const all = await now(EMAILS.admin);
  // what they offer: every team, the agents and the products with orders there
  assert.deepEqual(all.teams, [{ key: 'ty', name: 'Équipe Yacine', kind: 'team' }]);
  assert.deepEqual(all.agents, [{ id: people.rania, name: 'Rania' }, { id: people.samira, name: 'Samira' }]);
  assert.deepEqual(all.products.map((p: any) => p.id), [p1, p2, p3].sort((a, b) => a.name.localeCompare(b.name)).map((p) => p.id));
  // an agent
  const r = await now(EMAILS.admin, { agent: people.rania });
  assert.deepEqual([r.live.inProgress, r.live.left, r.first.map((o: any) => o.id)], [2, 2, [L.r1, L.r2]]);
  assert.deepEqual(r.lines.map((l: any) => l.key), [`u${people.rania}`]);
  assert.deepEqual([r.agents, r.products], [all.agents, all.products], 'the others are still offered');
  // a product: an order with two is on both lines, and counted once in the cards
  const p = await now(EMAILS.admin, { product: p1.id });
  assert.deepEqual(idsOf(await orders(EMAILS.admin, { product: p1.id, set: 'all' })).sort(), [L.a1, L.a2, L.a4, L.r1].sort());
  assert.deepEqual([p.live.inProgress, p.live.ageValue.reduce((s: number, v: number) => s + v, 0)], [4, 9400]);
  const per = await now(EMAILS.admin, { by: 'product' });
  assert.deepEqual(per.lines.map((l: any) => [l.kind, l.id, l.name, l.inProgress]).sort((a: any, b: any) => a[1] - b[1]), [[p1, 4], [p2, 3], [p3, 2]].map(([x, n]: any) => ['product', x.id, x.name, n]).sort((a, b) => a[1] - b[1]));
  assert.equal(per.live.inProgress, 8);
  assert.deepEqual((await now(EMAILS.admin, { by: 'product', product: p2.id })).lines.map((l: any) => [l.id, l.inProgress]), [[p2.id, 3]], 'one product picked: its line only');
  // per team: the store's, and the agents of none
  const t = await now(EMAILS.admin, { by: 'team' });
  assert.deepEqual(t.lines.map((l: any) => [l.key, l.kind, l.name, l.inProgress]).sort(), [['none', 'none', '', 1], ['noteam', 'noteam', '', 2], ['ty', 'team', 'Équipe Yacine', 5]]);
  // two filters at once; a team without the agent: nothing
  assert.deepEqual(idsOf(await orders(EMAILS.admin, { agent: people.samira, product: p2.id, set: 'all' })).sort(), [L.a2, L.a3].sort());
  assert.equal((await now(EMAILS.admin, { team: 'ty', agent: people.rania })).live.inProgress, 0);
  // a product of another seller's store: none of this one's orders, whatever its number
  assert.equal((await now(EMAILS.admin, { product: p1.id, shop: 999 })).live.inProgress, 0);
  await week();
  for (const f of [{}, { team: 'ty' }, { agent: people.samira }, { product: p1.id }, { agent: people.rania, product: p2.id }]) await check(EMAILS.admin, f, some);
  await check(EMAILS.manager, { product: p1.id }, some);
});

test('the dates: what waits by the day it entered En cours, as « Sauvées »; every day until some are picked', async () => {
  const L = await live();
  const of = async (i: object) => idsOf(await orders(EMAILS.admin, { set: 'all', ...i })).sort();
  assert.deepEqual(await of({ dated: true, per: 'today' }), [L.a4, L.n1].sort());
  assert.deepEqual(await of({ dated: true, per: 'yesterday' }), [L.a3, L.r1].sort(), 'yesterday 18:30, and yesterday 8:30 (its « Rappel » is today)');
  assert.deepEqual(await of({ dated: true, per: 'custom', from: '2026-12-11', to: '2026-12-11' }), [L.a1], 'entered on the 11th, called again since');
  assert.equal((await now(EMAILS.admin, { dated: true, per: '7' })).live.inProgress, 7);
  const y = await now(EMAILS.admin, { dated: true, per: 'yesterday' });
  assert.deepEqual([y.live.inProgress, y.live.old, y.live.left, y.first.map((o: any) => o.id)], [2, 0, 2, [L.r1, L.a3]]);
  assert.deepEqual(y.agents.map((a: any) => a.name), ['Rania', 'Samira'], 'the filters offer everyone, whatever the days');
  // (the page before the filters, still open somewhere, sends its 7 days with what waits: they were never for it)
  assert.equal((await of({ per: 'today' })).length, 8);
  assert.equal((await now(EMAILS.admin, { per: 'today' })).live.inProgress, 8);
  // an order of these days is in « Sauvées »' count of the same days
  for (const per of ['today', 'yesterday', '7']) {
    const live0 = await of({ dated: true, per });
    const entered = idsOf(await orders(EMAILS.admin, { dated: true, per, set: 'entered' }));
    assert.ok(live0.filter((x: number) => x !== L.r2).every((x: number) => entered.includes(x)), `${per} (« À vérifier » has not entered yet)`);
  }
  await week();
  for (const f of [{ dated: true, per: 'yesterday' }, { dated: true, per: '7', agent: people.samira }]) await check(EMAILS.admin, f, some);
});

test('an order with no agent yet is its chef’s: in his team, not in nobody’s', async () => {
  const L = await live();
  await db.query('UPDATE orders SET conf_manager_id = $2 WHERE id = $1', [L.n1, people.yacine]);
  const r = await now(EMAILS.admin);
  assert.deepEqual(r.lines.filter((l: any) => l.kind === 'none').map((l: any) => [l.key, l.team?.name, l.inProgress]), [['nty', 'Équipe Yacine', 1]]);
  assert.equal((await now(EMAILS.admin, { by: 'team' })).lines.find((l: any) => l.key === 'ty').inProgress, 6);
  assert.deepEqual((await now(EMAILS.admin, { team: 'ty' })).live, (await now(EMAILS.manager)).live, 'the team opened is its chef’s own page');
  assert.equal((await orders(EMAILS.admin, { line: 'ty', set: 'all' })).total, 6);
  await check(EMAILS.admin, {}, some);
});

test('team levels: each person in one team, a Manager’s team picked is everyone under him, and he sees his teams apart', async () => {
  const amel = Number((await db.query('SELECT id FROM profiles WHERE email = $1', [EMAILS.manager2]))[0].id);
  await live();
  await put(ids[30], { agent: people.yacine, enteredH: 4, total: 50 });
  // Amel leads Yacine (a chef) and Rania; Yacine leads Samira. The Manager's team comes first: Yacine is still in his own
  await teams([{ id: 'm', name: 'Équipe Amel', managerId: amel, agentIds: [people.yacine, people.rania] }, { id: 'y', name: 'Équipe Yacine', managerId: people.yacine, agentIds: [people.samira] }]);
  try {
    const t = await now(EMAILS.admin, { by: 'team' });
    assert.deepEqual(t.lines.map((l: any) => [l.key, l.inProgress]).sort(), [['none', 1], ['tm', 2], ['ty', 6]]);
    const r = await now(EMAILS.admin);
    assert.deepEqual(Object.fromEntries(r.lines.filter((l: any) => l.kind === 'agent').map((l: any) => [l.name, l.team.key])), { Samira: 'ty', Yacine: 'ty', Rania: 'tm' });
    // picked: all his tree, as his own page
    const his = await now(EMAILS.manager2);
    assert.deepEqual((await now(EMAILS.admin, { team: 'tm' })).live, his.live);
    assert.deepEqual([his.live.inProgress, his.teams.map((x: any) => x.key), his.team], [8, ['tm', 'ty'], null]);
    assert.deepEqual((await now(EMAILS.manager2, { team: 'ty' })).live.inProgress, 6, 'he opens one of them');
    // a chef with agents only: his team is all he has, none to pick — and never another's
    const y = await now(EMAILS.manager, { team: 'tm' });
    assert.deepEqual([y.teams, y.team, y.live.inProgress, y.lines.every((l: any) => l.team === null)], [[], null, 6, true]);
    for (const f of [{}, { team: 'tm' }, { team: 'ty' }]) await check(EMAILS.admin, f, some);
    await check(EMAILS.manager2, { team: 'ty' }, some);
    // Samira goes to Amel: Yacine leads nobody any more, he is one of Amel's people like the others
    await teams([{ id: 'y', name: 'Équipe Yacine', managerId: people.yacine, agentIds: [] }, { id: 'm', name: 'Équipe Amel', managerId: amel, agentIds: [people.yacine, people.rania, people.samira] }]);
    assert.deepEqual((await now(EMAILS.admin, { by: 'team' })).lines.map((l: any) => [l.key, l.inProgress]).sort(), [['none', 1], ['tm', 8]]);
  } finally {
    await teams([{ id: 'y', name: 'Équipe Yacine', managerId: people.yacine, agentIds: [people.samira] }]);
  }
});

test('every number opens the very orders it counts: each set, each line, each team, for the owner and for a manager', async () => {
  const L = await live();
  const W = await week();
  // (what waits in the week's orders is in En cours now too)
  for (const who of [EMAILS.admin, EMAILS.manager]) {
    const n0 = await now(who);
    const d0 = await days(who);
    const keys = ['all', ...new Set<string>([...n0.lines, ...d0.lines].map((l: any) => l.key))];
    for (const key of keys) {
      const want = key === 'all' ? count(n0.live, d0.sum) : count(line(n0, key), line(d0, key));
      for (const set of EC_SETS) {
        const o = await orders(who, { line: key, set });
        assert.equal(o.total, want[set], `${who} ${key} ${set}`);
        assert.equal(o.rows.length, o.total);
        assert.equal(new Set(idsOf(o)).size, o.total, 'each order once');
      }
    }
    // the lines add up to the cards
    for (const set of EC_SETS) {
      const parts = keys.slice(1).map((k) => count(line(n0, k), line(d0, k))[set]);
      assert.equal(parts.reduce((s, v) => s + v, 0), count(n0.live, d0.sum)[set], `${who}: the lines add up (${set})`);
    }
  }
  // a whole team: its agents' orders
  const team = await orders(EMAILS.admin, { line: 'ty', set: 'all' });
  assert.equal(team.total, line(await now(EMAILS.admin), `u${people.samira}`).inProgress);
  assert.ok(team.rows.every((r: any) => r.agentName === 'Samira'));
  // what waits: the oldest first, with since when and the last call; « à appeler »: the ones to call first
  const old = await orders(EMAILS.admin, { set: 'old' });
  assert.deepEqual(idsOf(old).slice(0, 2), [ids[20], L.a1], 'entered 900 h ago, then 200 h');
  const a1 = old.rows.find((r: any) => r.id === L.a1);
  assert.deepEqual([a1.since, a1.lastCallAt, a1.why, a1.at, a1.kind, a1.attempts, a1.call], [ago(200), ago(60), { why: 'silent', at: ago(60) }, ago(200), 'pending', 2, null]);
  assert.equal(old.rows.find((r: any) => r.id === L.a2).why, null, 'called today: nothing to call it for');
  const left = await orders(EMAILS.admin, { set: 'left' });
  assert.deepEqual([left.rows[0].id, left.rows[0].why.why], [L.r1, 'callback']);
  assert.ok(left.rows.every((r: any) => r.why && r.since));
  assert.deepEqual(idsOf(left).slice(0, 3), (await now(EMAILS.admin)).first.map((o: any) => o.id), 'the same first ones as the card');
  // over the days: the latest first; at which call he answered; why each lost one was lost
  const reached = await orders(EMAILS.admin, { set: 'reached' });
  assert.deepEqual(reached.rows.map((r: any) => [r.id, r.call]).sort((a: any, b: any) => a[0] - b[0]), [[W.s1, 3], [W.s2, 2], [W.no1, 2], [W.cartSaved, 2], [W.older, 2]].sort((a, b) => a[0] - b[0]));
  const at0 = reached.rows.map((r: any) => Date.parse(r.at));
  assert.deepEqual(at0, [...at0].sort((a, b) => b - a));
  const lost = await orders(EMAILS.admin, { set: 'lost' });
  assert.deepEqual(Object.fromEntries(lost.rows.map((r: any) => [r.id, [r.lost?.type, r.lost?.reason]])), { [W.no1]: ['client', 'price'], [W.nev]: ['noAnswer', 'no_answer'], [W.wn]: ['fake', 'wrong_number'] });
  assert.ok(lost.rows.every((r: any) => r.kind === 'lost' && r.lost.fix === false));
  // the day it was lost or saved, not the day it entered; one still waiting: the day it entered
  assert.deepEqual(lost.rows.map((r: any) => [r.id, r.at]), [[W.wn, ago(20)], [W.no1, ago(20)], [W.nev, ago(80)]]);
  const whole = await orders(EMAILS.admin, { set: 'entered' });
  assert.equal(whole.rows.find((r: any) => r.id === W.wait).at, ago(50));
  assert.equal(whole.rows.find((r: any) => r.id === W.s1).at, ago(40));
  assert.deepEqual((await orders(EMAILS.admin, { set: 'saved' })).rows.map((r: any) => [r.kind, r.lost]), [['saved', null], ['saved', null], ['saved', null]]);
  // a page at a time
  const p1 = await orders(EMAILS.admin, { set: 'all', limit: 4 });
  const p2 = await orders(EMAILS.admin, { set: 'all', limit: 4, offset: 4 });
  const all = await orders(EMAILS.admin, { set: 'all' });
  assert.deepEqual([...idsOf(p1), ...idsOf(p2)], idsOf(all).slice(0, 8));
  assert.equal(p1.total, all.total);
});
