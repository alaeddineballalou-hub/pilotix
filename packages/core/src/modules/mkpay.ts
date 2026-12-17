// A marketing agency's pay (a marketer's own space; the owner, 17 Dec 2026: « for marketer I wanna create an agency
// account same as agency confirmation », his choices « 1 and two » — the team and the pay —, then 5 « you choose per
// person » and 2 « month total, the loss is carried »). Each person has a plan per job (shared/pay.ts ›
// MARKETING_PAY_TASKS), any mix of:
//  - a monthly salary (pay.ts › payRows, as every plan);
//  - an amount per ad set judged « réussi » (Marketing › Marketer's rule, marketers.ts › mkCompute: stopped and its
//    parcels back, notre part ≥ the threshold or a net ≥ N × the price, or the seller's own call). It is paid in the pay
//    of the moment Pilotix first saw it réussi (mk_pay_wins: written once — never moved into a pay already handed over,
//    never paid twice —, migrations/168), under the plan in force then. An ad set that stopped spending before the month
//    his plan began is not that plan's (an old winner is never paid by a new plan);
//  - a bonus, once in a calendar month, when he reaches N of those réussis (paid with the N-th one, at its moment);
//  - a % of the net profit of those ad sets: each month's total (their share of the profit of the orders they brought,
//    less their ad spend, each month at its dollar rate — the numbers of Marketing › Marketer), a loss carried to the
//    next months (as the Directeur's, agencyprofit.ts: the % applies only above the best total reached), on the last
//    moment of the month once it is over. When that line is paid, the month's net is kept as it was (keepMkNets): the
//    months after carry on from it.
// Whose ad sets: an Agent sponsor's own; a Superviseur's team's, down his tree (never his own: they are his Agent
// sponsor plan, « 2 plans »); a Client manager's, all the agency's at the sellers where he works; the Directeur's, all
// the agency's (his % is of the agency's net profit after all charges: agencyprofit.ts, as The Closer's). Only the ad
// sets on the products their seller gives the agency (the seller's bill counts the same: marketers.ts › marketerMonth).
import type { PayTask } from '@pilotix/shared';
import { Db, iso, num } from '../db';
import { getSetting } from '../settings';
import { mkCompute } from './marketers';
import { monthOf } from './agencyprofit';
import { period } from './planledger';
import { agencySpaceOf, type PayRow, type PayTerm, termAt } from './pay';
import { underOf } from './teamtree';

const HOUR = 3_600_000;
const MK_TASKS: readonly PayTask[] = ['sponsor', 'superviseur', 'client_manager', 'directeur'];
const nextMonth = (m: string) => monthOf(Date.parse(period(m).to) + HOUR);
/** Where month M's share line is, `end` being the 1st of M+1 at 00:00 in Algiers: its last moment, so it is paid with
 *  M's own pay (as the Directeur's from December 2026, agencyprofit.ts › shareLineAt). */
const lineAt = (end: number) => end - 1;
/** The first month a plan starting at `start` covers whole (a start at 00:00 on the 1st: that month). */
const firstWholeMonth = (start: number) => {
  const m = monthOf(start);
  return Date.parse(period(m).from) < start ? nextMonth(m) : m;
};
const json = (x: unknown) => (typeof x === 'string' ? JSON.parse(x) : x);

/** One seller's store the agency works (or worked) for, as this person's pay reads it. */
interface MkStore {
  id: number;
  name: string;
  db: Db;
  /** the products the seller gives the agency (null: all of them) */
  products: Set<number> | null;
  /** this person's own profiles there */
  mine: Set<number>;
  /** each of the agency's profiles there → the agency's own profile id (agency_profile_id, else his e-mail) */
  ours: Map<number, number>;
}

/** The stores this agency works (or worked) for, with its people there. */
async function storesOf(db: Db, personId: number): Promise<MkStore[]> {
  const sp = agencySpaceOf(db);
  if (!sp) return [];
  const mails = new Map<string, number>();
  for (const r of await db.query('SELECT id, lower(email) AS email FROM profiles WHERE agency_id IS NULL ORDER BY id')) if (r.email && !mails.has(String(r.email))) mails.set(String(r.email), num(r.id));
  const links = await sp.t.platform.query(
    `SELECT DISTINCT ON (s.id) s.id, s.schema_name, s.name, l.products FROM platform.agency_links l JOIN platform.shops s ON s.id = l.store_id
      WHERE l.agency_id = $1 AND l.started_at IS NOT NULL AND s.status <> 'deleted' ORDER BY s.id, l.id DESC`,
    [sp.agencyId],
  );
  const out: MkStore[] = [];
  for (const l of links) {
    const sdb = sp.t.shop(String(l.schema_name));
    const ours = new Map<number, number>();
    const mine = new Set<number>();
    for (const r of await sdb.query('SELECT id, agency_profile_id, lower(email) AS email FROM profiles WHERE agency_id = $1', [sp.agencyId])) {
      const own = r.agency_profile_id !== null && r.agency_profile_id !== undefined ? num(r.agency_profile_id) : r.email ? (mails.get(String(r.email)) ?? null) : null;
      if (own === null) continue;
      ours.set(num(r.id), own);
      if (own === personId) mine.add(num(r.id));
    }
    const p = json(l.products);
    out.push({ id: num(l.id), name: String(l.name ?? ''), db: sdb, products: Array.isArray(p) ? new Set(p.map(Number)) : null, mine, ours });
  }
  return out;
}

/** An ad set of the agency, as its pay reads it. */
interface MkSet {
  id: string;
  name: string;
  prod: string;
  /** the agency profile id of the person running it now (null: not one of the agency's people) */
  who: number | null;
  /** its last month with ad spend (AAAA-MM) */
  last: string | null;
  /** each month's net profit: its share of the profit of its orders, less its ad spend (DA) */
  months: Map<string, number>;
}
/** An ad set seen « réussi »: who ran it then (the agency's profile id), and when Pilotix first saw it so. */
interface MkWin {
  adset: string;
  who: number | null;
  at: number;
}
interface MkData {
  sets: Map<string, MkSet>;
  wins: MkWin[];
}

/**
 * A store's ad sets of the agency's people (on the products it gives), counted once per request (paySpace's `mk`), and
 * the ad sets seen « réussi » there: one seen so for the first time is written now.
 */
function storeData(db: Db, st: MkStore, now: number): Promise<MkData> {
  const sp = agencySpaceOf(db)!;
  const key = `${st.id}|${now}`;
  let p = sp.mk.get(key) as Promise<MkData> | undefined;
  if (!p) {
    p = (async () => {
      const r = await mkCompute(st.db, now);
      const sets = new Map<string, MkSet>();
      const given = (ids: number[]) => !st.products || (ids.length > 0 && ids.every((x) => st.products!.has(x)));
      const seen = new Set((await db.query('SELECT adset_id FROM mk_pay_wins WHERE store_id = $1', [st.id])).map((w: any) => String(w.adset_id)));
      for (const row of r.rows) {
        if (row.marketerId === null || !st.ours.has(row.marketerId) || !given(row.productIds)) continue;
        const months = new Map<string, number>();
        for (const [ym, m] of r.months.get(row.id) ?? []) months.set(ym, m.avant - m.spDa);
        sets.set(row.id, { id: row.id, name: row.name, prod: row.prod, who: st.ours.get(row.marketerId) ?? null, last: row.months.length ? row.months[row.months.length - 1] : null, months });
        // réussi (and judged): written the first time it is seen so, with who ran it then (never again: its first moment stays).
        // Never inside a period already paid (a look that began before it closed and ended after its pay): then the
        // start of the next one, so it is paid there, never lost.
        if (row.final && row.ok && !seen.has(row.id))
          await db.query(
            `INSERT INTO mk_pay_wins (store_id, adset_id, marketer_id, seen_at)
             VALUES ($1, $2, $3, GREATEST($4::timestamptz, (SELECT max(period_to) FROM pay_payments WHERE kind = 'pay' AND status <> 'cancelled')))
             ON CONFLICT (store_id, adset_id) DO NOTHING`,
            [st.id, row.id, row.marketerId, new Date(now).toISOString()],
          );
      }
      const wins = (await db.query('SELECT adset_id, marketer_id, seen_at FROM mk_pay_wins WHERE store_id = $1 ORDER BY seen_at, adset_id', [st.id])).map((w: any) => ({
        adset: String(w.adset_id),
        who: st.ours.get(num(w.marketer_id)) ?? null,
        at: Date.parse(iso(w.seen_at)),
      }));
      return { sets, wins };
    })();
    sp.mk.set(key, p);
    // (a failure is not kept: the next look tries again)
    p.catch(() => sp.mk.delete(key));
  }
  return p;
}

/** Whose ad sets this job counts, in one store (the agency's profile id of the person who ran it). */
function counts(task: PayTask, personId: number, team: ReadonlySet<number>, st: MkStore): (who: number | null) => boolean {
  if (task === 'sponsor') return (who) => who === personId;
  if (task === 'superviseur') return (who) => who !== null && who !== personId && team.has(who);
  // a Client manager: the sellers where he works (he has a profile there); the Directeur: every seller
  if (task === 'client_manager') return st.mine.size ? (who) => who !== null : () => false;
  if (task === 'directeur') return (who) => who !== null;
  return () => false;
}

/** The plans of this job that pay something from the ad sets (per réussi, a bonus, a % of their profit). */
const paysSets = (terms: PayTerm[], task: PayTask) =>
  terms.filter((t) => t.task === task && t.config && ((t.config.perSuccess ?? 0) > 0 || !!t.config.successBonus || (task !== 'directeur' && (t.config.profitRate ?? 0) > 0)));

/** The people under this person in the agency's pyramid (never himself). */
async function teamOf(db: Db, personId: number): Promise<Set<number>> {
  return new Set(underOf(await getSetting(db, 'teams'), personId).map(Number).filter((id) => id !== personId));
}

// ---------------------------------------------------------------- the % of the net profit, month by month
const KEPT = 'mkProfitNets';
type Kept = Record<string, Record<string, { net: number; pay: number }>>;
async function keptNets(db: Db): Promise<Kept> {
  const v = (await db.query('SELECT value FROM settings WHERE key = $1', [KEPT]))[0]?.value;
  const o = typeof v === 'string' ? JSON.parse(v) : v;
  return o && typeof o === 'object' ? (o as Kept) : {};
}
/** (in one statement: two people paid at the same moment each keep their own month, never one over the other's) */
async function keepNet(db: Db, who: string, month: string, net: number, pay: number) {
  await db.query(
    `INSERT INTO settings (key, value) VALUES ($1, jsonb_build_object($2::text, jsonb_build_object($3::text, $4::jsonb)))
     ON CONFLICT (key) DO UPDATE SET value = settings.value || jsonb_build_object($2::text, COALESCE(settings.value -> $2::text, '{}'::jsonb) || jsonb_build_object($3::text, $4::jsonb)), updated_at = now()`,
    [KEPT, who, month, JSON.stringify({ net, pay })],
  );
}

export interface MkShareMonth {
  month: string;
  task: PayTask;
  /** the month's net profit of his ad sets (DA) */
  net: number;
  /** the loss still to make up before this month (≥ 0) */
  carried: number;
  /** what his % applies to: this month's profit above the best total so far (≥ 0) */
  base: number;
  rate: number;
  amount: number;
  plan: string | null;
}

/**
 * One person's % of the profit of one job's ad sets, month by month, from the first month a plan with a % covers whole
 * to `last`: the month's net, the loss carried into it, the part his % applies to, his % and his share. A month whose
 * share is paid counts with the net kept then; `keep`: a month just paid keeps its net now (keepMkNets).
 */
async function sharesOf(db: Db, personId: number, task: PayTask, terms: PayTerm[], last: string, now: number, keep = false): Promise<MkShareMonth[]> {
  const starts = terms.filter((t) => t.task === task && (t.config?.profitRate ?? 0) > 0).map((t) => t.at);
  if (!starts.length || task === 'directeur') return [];
  const first = firstWholeMonth(Math.min(...starts));
  if (first > last) return [];
  const stores = await storesOf(db, personId);
  const team = task === 'superviseur' ? await teamOf(db, personId) : new Set<number>();
  const data = await Promise.all(stores.map((st) => storeData(db, st, now)));
  const netOf = (m: string) => {
    let n = 0;
    stores.forEach((st, i) => {
      const his = counts(task, personId, team, st);
      for (const s of data[i].sets.values()) if (his(s.who)) n += s.months.get(m) ?? 0;
    });
    return Math.round(n);
  };
  // his pays (not cancelled): the one holding a month's share line says it is paid
  const pays = (await db.query(`SELECT id, period_from, period_to FROM pay_payments WHERE profile_id = $1 AND kind = 'pay' AND status <> 'cancelled' ORDER BY id`, [personId])).map((r: any) => ({
    id: num(r.id),
    from: Date.parse(iso(r.period_from)),
    to: Date.parse(iso(r.period_to)),
  }));
  const kept = (await keptNets(db))[`${personId}:${task}`] ?? {};
  const out: MkShareMonth[] = [];
  let cum = 0;
  let best = 0;
  for (let m = first; m <= last; m = nextMonth(m)) {
    const end = Date.parse(period(m).to);
    const line = lineAt(end);
    const pay = pays.find((p) => p.from <= line && line < p.to)?.id ?? null;
    const k = kept[m];
    let net: number;
    if (pay !== null && k && k.pay === pay && Number.isFinite(k.net)) net = k.net;
    else {
      net = netOf(m);
      if (keep && pay !== null && end <= now) await keepNet(db, `${personId}:${task}`, m, net, pay);
    }
    const carried = best - cum;
    cum += net;
    const base = Math.max(0, cum - best);
    best = Math.max(best, cum);
    const tm = termAt(terms, task, end - 1);
    const rate = tm?.config?.profitRate ?? 0;
    out.push({ month: m, task, net, carried, base, rate, amount: Math.round((base * rate) / 100), plan: tm?.name ?? null });
  }
  return out;
}

/** pay.pay, right after a pay is recorded: the months whose share it holds keep their net as it is now. */
export async function keepMkNets(db: Db, personId: number, terms: PayTerm[], now: number): Promise<void> {
  for (const task of MK_TASKS) if (task !== 'directeur' && terms.some((t) => t.task === task && (t.config?.profitRate ?? 0) > 0)) await sharesOf(db, personId, task, terms, monthOf(now), now, true);
}

/** This person's % of his ad sets' profit for each job, month by month to this one (Mes gains: where he stands). */
export async function mkShares(db: Db, personId: number, terms: PayTerm[], now: number): Promise<MkShareMonth[]> {
  const out: MkShareMonth[] = [];
  for (const task of MK_TASKS) out.push(...(await sharesOf(db, personId, task, terms, monthOf(now), now)));
  return out;
}

// ---------------------------------------------------------------- the pay rows
/**
 * pay.ts › payRows in a marketing agency: what this person's ad sets earned him in [from, to) — each réussi, the bonus
 * of a month, the % of a month's profit — under the plans in force at each moment. (The salary and the Directeur's % of
 * the agency's profit are payRows' own.)
 */
export async function mkPayRows(db: Db, personId: number, terms: PayTerm[], from: number, to: number, now: number): Promise<PayRow[]> {
  const tasks = MK_TASKS.filter((task) => paysSets(terms, task).length > 0);
  if (!tasks.length || !agencySpaceOf(db)) return [];
  const names = new Map<number, string>((await db.query('SELECT id, name FROM profiles WHERE agency_id IS NULL')).map((r: any) => [num(r.id), String(r.name)]));
  const stores = await storesOf(db, personId);
  const data = await Promise.all(stores.map((st) => storeData(db, st, now)));
  const team = tasks.includes('superviseur') ? await teamOf(db, personId) : new Set<number>();
  const rows: PayRow[] = [];
  const row = (task: PayTask, kind: 'adset' | 'bonus', at: number, amount: number, plan: string, more: Partial<PayRow> = {}): PayRow => ({
    kind,
    task,
    orderId: null,
    adsetId: null,
    ref: null,
    product: '',
    price: 0,
    qty: 0,
    ordered: 0,
    extra: 0,
    at: new Date(at).toISOString(),
    event: kind === 'adset' ? 'judged' : 'month',
    step: null,
    base: amount,
    upsell: 0,
    amount,
    agent: null,
    plan,
    store: null,
    ...more,
  });
  for (const task of tasks) {
    const plans = terms.filter((t) => t.task === task && t.config);
    // (an ad set that stopped spending before the month his first plan of this job began is not this job's)
    const since = monthOf(Math.min(...plans.map((t) => t.at)));
    // every réussi of his scope, in time order (the bonus counts them month by month)
    const wins: { at: number; set: MkSet; st: MkStore; who: number | null }[] = [];
    stores.forEach((st, i) => {
      const his = counts(task, personId, team, st);
      for (const w of data[i].wins) {
        const set = data[i].sets.get(w.adset);
        if (!set || !his(w.who) || !set.last || set.last < since) continue;
        wins.push({ at: w.at, set, st, who: w.who });
      }
    });
    wins.sort((a, b) => a.at - b.at || a.set.id.localeCompare(b.set.id));
    for (const w of wins) {
      if (w.at < from || w.at >= to) continue;
      const tm = termAt(terms, task, w.at);
      const amount = Math.round(tm?.config?.perSuccess ?? 0);
      if (!tm || amount <= 0) continue;
      rows.push(row(task, 'adset', w.at, amount, tm.name, { adsetId: w.set.id, ref: w.set.name, product: w.set.prod, store: w.st.name, agent: task === 'sponsor' ? null : (names.get(w.who ?? -1) ?? null), agentId: task === 'sponsor' ? null : w.who }));
    }
    // the bonus: once in a calendar month, with the réussi that reaches the plan's number (the plan in force then)
    const byMonth = new Map<string, typeof wins>();
    for (const w of wins) {
      const m = monthOf(w.at);
      byMonth.set(m, [...(byMonth.get(m) ?? []), w]);
    }
    for (const [, list] of byMonth) {
      for (let k = 0; k < list.length; k++) {
        const tm = termAt(terms, task, list[k].at);
        const b = tm?.config?.successBonus;
        if (!tm || !b || b.after <= 0 || b.amount <= 0 || k + 1 < b.after) continue;
        if (list[k].at >= from && list[k].at < to) rows.push(row(task, 'bonus', list[k].at, Math.round(b.amount), tm.name, { qty: k + 1 }));
        break;
      }
    }
  }
  // the % of each month's net profit, on its last moment, once the month is over
  for (const task of tasks) {
    if (task === 'directeur' || !terms.some((t) => t.task === task && (t.config?.profitRate ?? 0) > 0)) continue;
    const lastEnd = Math.min(now, to);
    if (lastEnd <= from) continue;
    const shares = await sharesOf(db, personId, task, terms, monthOf(lastEnd), now);
    for (const s of shares) {
      const end = Date.parse(period(s.month).to);
      const line = lineAt(end);
      if (end > now || line < from || line >= to || s.amount <= 0) continue;
      rows.push({ ...row(task, 'bonus', line, s.amount, s.plan ?? ''), kind: 'profit', product: s.month, event: 'month' });
    }
  }
  return rows;
}
