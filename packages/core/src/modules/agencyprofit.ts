// An agency's net profit of a month, and its Directeur's share of it (the owner, 9 Dec 2026: « the director take
// salaire + 30 % from net profit after all charge »; 10 Dec: every cost on its own line, « frais agent, agent manager,
// his salary director and everything »). Paie et tarifs › Charges shows it; the share is a line of his pay.
// - Money in: what the sellers PAID, in the month the agency marked their bill « reçu » (platform.agency_bills.received_at):
//   a bill paid later counts in the month it was received (his choice, 9 Dec: « only what sellers paid »).
// - Money out, each on its own line: the team's pay of the month as Paie et tarifs counts it (pay.ts › payRows:
//   commissions, corrections and monthly salaries — the Directeur's salary too, never his share), by job; the agents'
//   bonuses (Facturation › Agents' rule: planledger.ts › agencyBonusTotals); the month's charges typed in
//   Paie et tarifs › Charges (rent, internet, phone credit…: agency_charges, migrations/151).
//   He said the agency's people are paid from Paie et tarifs (10 Dec), so that page's pay is the one counted.
// - A loss is carried (his choice, 9 Dec): the Directeur's % applies only to the profit above the best total reached
//   since his share started (a high-water mark), so a month in loss is made up before he gets his % again.
// - His share of month M is a pay line on the 1st of M+1 (pay.ts › payRows, kind 'profit'), next to his salary.
// - Once a pay holding that line is paid, month M's charges are locked (the share would change after it was paid).
import { PLAN_LIMITS } from '@pilotix/shared';
import { z } from 'zod';
import { Db, iso, num } from '../db';
import { bad, Ctx, forbidden, notFound, proc } from '../rpc';
import { jobSetup } from './agencyjobs';
import { needSellerAdmin } from './managementplans';
import { agencySpaceOf, payRows, PayRow, PayTerm, paySpace, termAt, termsOf } from './pay';
import { agencyBonusTotals, period } from './planledger';

const MonthStr = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Mois invalide (AAAA-MM)');
const Id = z.number().int().positive();
const HOUR = 3_600_000;

/** The month (AAAA-MM, Algiers time) of a moment. */
export const monthOf = (t: number) => new Date(t + HOUR).toISOString().slice(0, 7);
const nextMonth = (m: string) => monthOf(Date.parse(period(m).to) + HOUR);

/** The lines of the net profit, in the order shown (Paie et tarifs › Charges). */
export const NET_GROUPS = ['confirmation', 'suivi', 'sav', 'bonus', 'superviseur', 'client_manager', 'directeur', 'other'] as const;
export type NetGroup = (typeof NET_GROUPS)[number];
/** A person's job (as saved), else the job of the pay line: which line of the net profit his pay goes to. */
function groupOf(job: string | null, task: string): NetGroup {
  const k = job ?? task;
  if (k === 'confirmation' || k === 'suivi' || k === 'superviseur' || k === 'client_manager' || k === 'directeur') return k;
  if (k === 'sav' || k === 'reclamation') return 'sav';
  return 'other';
}

export interface NetMonth {
  month: string;
  /** money the sellers paid this month (bills marked « reçu »), per seller */
  received: number;
  bills: { store: string; amount: number }[];
  /** the team's pay by line, each with its people */
  groups: { key: NetGroup; amount: number; people: { id: number; name: string; amount: number }[] }[];
  payTotal: number;
  charges: { id: number; label: string; amount: number; note: string | null; by: string | null; at: string }[];
  chargesTotal: number;
  /** received − pay (bonuses in it) − charges */
  net: number;
}

/**
 * One month's net profit of the agency whose db this is (paySpace). `now` cuts the month still running; a past month
 * is whole.
 */
export async function agencyNet(db: Db, month: string, now: number): Promise<NetMonth> {
  const sp = agencySpaceOf(db);
  if (!sp) throw forbidden('Réservé à une agence');
  const { from, to } = period(month);
  const F = Date.parse(from);
  const T = Math.min(Date.parse(to), now);
  // money in: the bills the agency marked « reçu » in the month
  const bills = (
    await sp.t.platform.query(
      `SELECT s.name AS store, b.amount FROM platform.agency_bills b
         JOIN platform.agency_links l ON l.id = b.link_id JOIN platform.shops s ON s.id = l.store_id
        WHERE l.agency_id = $1 AND b.status = 'received' AND b.received_at >= $2 AND b.received_at < $3
        ORDER BY s.name, b.id`,
      [sp.agencyId, from, to],
    )
  ).map((r: any) => ({ store: String(r.store), amount: num(r.amount) }));
  // money out: everyone's pay of the month (Paie et tarifs), never a Directeur's share
  const people = (await db.query(`SELECT p.id, p.name, p.roles FROM profiles p WHERE p.agency_id IS NULL ORDER BY p.name, p.id`)).map((r: any) => ({
    id: num(r.id),
    name: String(r.name),
  }));
  const names = new Map(people.map((p) => [p.id, p.name]));
  const terms = await termsOf(db, people.map((p) => p.id));
  const setup = await jobSetup(db);
  const sums = new Map<NetGroup, Map<number, number>>();
  const add = (g: NetGroup, id: number, amount: number) => {
    if (!amount) return;
    const m = sums.get(g) ?? new Map<number, number>();
    m.set(id, (m.get(id) ?? 0) + amount);
    sums.set(g, m);
  };
  if (T > F) {
    for (const p of people) {
      const list = terms.get(p.id) ?? [];
      if (!list.length) continue;
      const job = setup.people[String(p.id)] ?? null;
      for (const r of await payRows(db, p.id, list, F, T, { profit: false })) add(groupOf(job, r.task), p.id, r.amount);
    }
    // the agents' bonuses (Facturation › Agents' rule)
    for (const [id, amount] of await agencyBonusTotals(sp.t, db, sp.agencyId, month, T)) add('bonus', id, amount);
  }
  const groups = NET_GROUPS.map((key) => {
    const m = sums.get(key) ?? new Map<number, number>();
    const list = [...m].map(([id, amount]) => ({ id, name: names.get(id) ?? `#${id}`, amount })).sort((a, b) => b.amount - a.amount || a.name.localeCompare(b.name));
    return { key, amount: list.reduce((n, x) => n + x.amount, 0), people: list };
  });
  const charges = (
    await db.query(
      `SELECT c.id, c.label, c.amount, c.note, c.created_at, p.name AS by FROM agency_charges c LEFT JOIN profiles p ON p.id = c.created_by
        WHERE c.month = $1 ORDER BY c.id`,
      [month],
    )
  ).map((r: any) => ({ id: num(r.id), label: String(r.label), amount: num(r.amount), note: r.note ? String(r.note) : null, by: r.by ? String(r.by) : null, at: iso(r.created_at) }));
  const received = bills.reduce((n, b) => n + b.amount, 0);
  const payTotal = groups.reduce((n, g) => n + g.amount, 0);
  const chargesTotal = charges.reduce((n, c) => n + c.amount, 0);
  return { month, received, bills, groups, payTotal, charges, chargesTotal, net: received - payTotal - chargesTotal };
}

export interface ShareMonth {
  month: string;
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
 * One person's share, month by month, from the first month his plan had a share of the profit to `last`: the
 * month's net, the loss carried into it, the part his % applies to, his % and his share (rounded to the dinar).
 * `memo` keeps each month's net for the rest of the call.
 */
export async function profitShares(db: Db, terms: PayTerm[], last: string, now: number, memo = new Map<string, Promise<NetMonth>>()): Promise<ShareMonth[]> {
  const starts = terms.filter((t) => t.task === 'directeur' && (t.config?.profitRate ?? 0) > 0).map((t) => t.at);
  if (!starts.length) return [];
  const out: ShareMonth[] = [];
  let cum = 0;
  let best = 0;
  for (let m = monthOf(Math.min(...starts)); m <= last; m = nextMonth(m)) {
    if (!memo.has(m)) memo.set(m, agencyNet(db, m, now));
    const net = (await memo.get(m)!).net;
    const carried = best - cum;
    cum += net;
    const base = Math.max(0, cum - best);
    best = Math.max(best, cum);
    const tm = termAt(terms, 'directeur', Date.parse(period(m).to) - 1);
    const rate = tm?.config?.profitRate ?? 0;
    out.push({ month: m, net, carried, base, rate, amount: Math.round((base * rate) / 100), plan: tm?.name ?? null });
  }
  return out;
}

/**
 * pay.ts › payRows: a Directeur's share lines in [from, to) — on the 1st of each month, the share of the month before.
 * The month before has ended by then, so it is counted whole.
 */
export async function profitRows(db: Db, personId: number, terms: PayTerm[], from: number, to: number): Promise<PayRow[]> {
  if (!terms.some((t) => t.task === 'directeur' && (t.config?.profitRate ?? 0) > 0)) return [];
  const firsts: number[] = [];
  for (let m = Date.parse(period(monthOf(from)).from); m < to; m = Date.parse(period(nextMonth(monthOf(m))).from)) if (m >= from) firsts.push(m);
  if (!firsts.length) return [];
  const last = monthOf(firsts[firsts.length - 1] - 1);
  const shares = new Map((await profitShares(db, terms, last, firsts[firsts.length - 1])).map((s) => [s.month, s]));
  const rows: PayRow[] = [];
  for (const m of firsts) {
    const s = shares.get(monthOf(m - 1));
    if (!s || s.amount <= 0) continue;
    rows.push({ kind: 'profit', task: 'directeur', orderId: null, ref: null, product: s.month, price: 0, qty: 0, ordered: 0, extra: 0, at: new Date(m).toISOString(), event: 'month', step: null, base: s.amount, upsell: 0, amount: s.amount, agent: null, plan: s.plan ?? '' });
  }
  return rows;
}

/** The people whose plan has (or had) a share of the profit. */
async function sharers(db: Db): Promise<{ id: number; name: string }[]> {
  return (
    await db.query(
      `SELECT DISTINCT p.id, p.name FROM profiles p JOIN pay_plan_terms t ON t.profile_id = p.id
        WHERE t.task = 'directeur' AND COALESCE((t.configuration->>'profitRate')::numeric, 0) > 0 ORDER BY p.name, p.id`,
    )
  ).map((r: any) => ({ id: num(r.id), name: String(r.name) }));
}

/** Month M's charges are locked once a pay holding a sharer's line of M (the 1st of M+1) is paid. */
async function monthLocked(db: Db, month: string): Promise<boolean> {
  const at = period(month).to;
  return (
    await db.query(
      `SELECT 1 FROM pay_payments pp
        WHERE pp.kind = 'pay' AND pp.status <> 'cancelled' AND pp.period_from <= $1 AND $1 < pp.period_to
          AND pp.profile_id IN (SELECT t.profile_id FROM pay_plan_terms t WHERE t.task = 'directeur' AND COALESCE((t.configuration->>'profitRate')::numeric, 0) > 0)
        LIMIT 1`,
      [at],
    )
  ).length > 0;
}

/** An agency's admin, or a person he chose for the pay (Paie et tarifs). */
async function here(ctx: Ctx) {
  if (ctx.shop?.kind !== 'agency' || !ctx.t) throw forbidden('Réservé à une agence');
  await needSellerAdmin(ctx);
  paySpace(ctx);
}

export const agencyProfitProcs = {
  /** Paie et tarifs › Charges: a month's net profit, each cost on its own line, its charges, and the Directeur's share. */
  'management.netProfit': proc(null, z.object({ month: MonthStr }), async (ctx, i) => {
    await here(ctx);
    const now = ctx.now();
    if (i.month > monthOf(now)) throw bad('Ce mois n’a pas encore commencé');
    const memo = new Map<string, Promise<NetMonth>>();
    memo.set(i.month, agencyNet(ctx.db, i.month, now));
    const net = await memo.get(i.month)!;
    const people = await sharers(ctx.db);
    const terms = await termsOf(ctx.db, people.map((p) => p.id));
    const shares = [];
    for (const p of people) {
      const s = (await profitShares(ctx.db, terms.get(p.id) ?? [], i.month, now, memo)).find((x) => x.month === i.month);
      if (s && s.rate > 0) shares.push({ id: p.id, name: p.name, rate: s.rate, carried: s.carried, base: s.base, amount: s.amount });
    }
    return { ...net, current: monthOf(now), running: i.month === monthOf(now), locked: await monthLocked(ctx.db, i.month), shares };
  }),
  /** Add a charge of a month (rent, internet, phone credit…). */
  'management.chargeAdd': proc(
    null,
    z.object({ month: MonthStr, label: z.string().trim().min(1).max(80), amount: z.number().int().min(1).max(PLAN_LIMITS.amountMax), note: z.string().trim().max(200).nullable().optional() }),
    async (ctx, i) => {
      await here(ctx);
      if (i.month > monthOf(ctx.now())) throw bad('Ce mois n’a pas encore commencé');
      return ctx.db.tx(async (db) => {
        if (await monthLocked(db, i.month)) throw bad('La paie du Directeur pour ce mois est déjà payée : ses charges ne changent plus');
        const r = (await db.query('INSERT INTO agency_charges (month, label, amount, note, created_by) VALUES ($1, $2, $3, $4, $5) RETURNING id', [i.month, i.label, i.amount, i.note || null, ctx.session.profile.id]))[0];
        return { id: num(r.id) };
      });
    },
  ),
  /** Remove a charge (its month not locked). */
  'management.chargeDelete': proc(null, z.object({ id: Id }), async (ctx, i) => {
    await here(ctx);
    return ctx.db.tx(async (db) => {
      const c = (await db.query('SELECT month FROM agency_charges WHERE id = $1 FOR UPDATE', [i.id]))[0];
      if (!c) throw notFound('Charge introuvable');
      if (await monthLocked(db, String(c.month))) throw bad('La paie du Directeur pour ce mois est déjà payée : ses charges ne changent plus');
      await db.query('DELETE FROM agency_charges WHERE id = $1', [i.id]);
      return { ok: true };
    });
  }),
};
