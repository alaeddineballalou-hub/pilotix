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
// - His share starts with the first month his plan covers whole (a plan given on the 20th: from the next month; the
//   salaries follow the same rule), and of month M is a pay line (pay.ts › payRows, kind 'profit') at the very end of
//   month M, so it is paid with M's own pay (the owner, 12 Dec 2026, his choice 1: the Directeur's share in its own
//   month's pay, ready on the 8th of the month after) — only once month M is over (a weekly pay never shows a share of
//   a month still running). The months before December 2026 keep their line on the 1st of M+1, where it was counted
//   (and maybe paid) before: never moved, so never paid twice or lost (`shareLineAt`).
// - Once a pay holding that line is paid, month M's charges are locked and its net is kept as it was then (pay.pay
//   keeps it at once; settings › agencyProfitNets): the months after it carry on from it, and are the only ones
//   counted again.
import { PLAN_LIMITS } from '@pilotix/shared';
import { z } from 'zod';
import { Db, iso, num } from '../db';
import { AppError, bad, Ctx, forbidden, notFound, proc, takeActionLocks } from '../rpc';
import { jobSetup } from './agencyjobs';
import { agencySpaceOf, payRows, PayRow, PayTerm, paySpace, termAt, termsOf } from './pay';
import { agencyBonusTotals, period } from './planledger';

const MonthStr = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Mois invalide (AAAA-MM)');
/** The first month whose share is a line of its own month (the owner, 12 Dec 2026); before it, on the 1st of the next. */
const OWN_MONTH = '2026-12';
const Id = z.number().int().positive();
const HOUR = 3_600_000;

/** The month (AAAA-MM, Algiers time) of a moment. */
export const monthOf = (t: number) => new Date(t + HOUR).toISOString().slice(0, 7);
/**
 * Where month M's share line is, `end` being the 1st of M+1 at 00:00 in Algiers: the last moment of M (its own pay),
 * from December 2026; before, on `end` (the pay after it), as it was counted then.
 */
export const shareLineAt = (end: number) => (monthOf(end - 1) >= OWN_MONTH ? end - 1 : end);
const nextMonth = (m: string) => monthOf(Date.parse(period(m).to) + HOUR);

/** The lines of the net profit, in the order shown (Paie et tarifs › Charges; a marketing agency's Agent sponsors first). */
export const NET_GROUPS = ['sponsor', 'confirmation', 'suivi', 'sav', 'bonus', 'superviseur', 'client_manager', 'directeur', 'other'] as const;
export type NetGroup = (typeof NET_GROUPS)[number];
/** A person's job (as saved), else the job of the pay line: which line of the net profit his pay goes to. */
function groupOf(job: string | null, task: string): NetGroup {
  const k = job ?? task;
  if (k === 'confirmation' || k === 'suivi' || k === 'superviseur' || k === 'client_manager' || k === 'directeur' || k === 'sponsor') return k;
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
  const setup = await jobSetup(db, sp.kind);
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
      // (the same `now` for everyone: a marketing agency counts each seller's ad sets once for the whole look, mkpay.ts)
      for (const r of await payRows(db, p.id, list, F, T, { profit: false, now })) add(groupOf(job, r.task), p.id, r.amount);
    }
    // the agents' bonuses (Facturation › Agents' rule; a marketing agency's bonus is in each plan: pay rows above)
    if (sp.kind === 'agency') for (const [id, amount] of await agencyBonusTotals(sp.t, db, sp.agencyId, month, T)) add('bonus', id, amount);
  }
  // (the Agent sponsors' line only in a marketing agency)
  const groups = NET_GROUPS.filter((key) => key !== 'sponsor' || sp.kind === 'marketer').map((key) => {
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

/** The first month a plan starting at `start` covers whole (a start at 00:00 on the 1st: that month). */
const firstWholeMonth = (start: number) => {
  const m = monthOf(start);
  return Date.parse(period(m).from) < start ? nextMonth(m) : m;
};

/**
 * Who has (or had) a share of the profit: their pays (not cancelled) say which months' shares are paid. Returns, for a
 * month, the id of the pay holding its share's line (`shareLineAt`), or null: not paid yet.
 */
async function paidMonths(db: Db): Promise<(month: string) => number | null> {
  const pays = (
    await db.query(
      `SELECT pp.id, pp.period_from, pp.period_to FROM pay_payments pp
        WHERE pp.kind = 'pay' AND pp.status <> 'cancelled'
          AND pp.profile_id IN (SELECT t.profile_id FROM pay_plan_terms t WHERE t.task = 'directeur' AND t.voided_at IS NULL AND COALESCE((t.configuration->>'profitRate')::numeric, 0) > 0)
        ORDER BY pp.id`,
    )
  ).map((r: any) => ({ id: num(r.id), from: Date.parse(iso(r.period_from)), to: Date.parse(iso(r.period_to)) }));
  return (month) => {
    const at = shareLineAt(Date.parse(period(month).to));
    return pays.find((p) => p.from <= at && at < p.to)?.id ?? null;
  };
}

/** The nets kept when their month's share was paid: month → { net, pay: the id of that pay }. */
const KEPT = 'agencyProfitNets';
async function keptNets(db: Db): Promise<Record<string, { net: number; pay: number }>> {
  const v = (await db.query('SELECT value FROM settings WHERE key = $1', [KEPT]))[0]?.value;
  const o = typeof v === 'string' ? JSON.parse(v) : v;
  return o && typeof o === 'object' ? o : {};
}
async function keepNet(db: Db, month: string, net: number, pay: number) {
  await db.query(`INSERT INTO settings (key, value) VALUES ($1, $2::jsonb) ON CONFLICT (key) DO UPDATE SET value = settings.value || EXCLUDED.value, updated_at = now()`, [
    KEPT,
    JSON.stringify({ [month]: { net, pay } }),
  ]);
}

/**
 * One person's share, month by month, from the first month his plan covered whole with a share of the profit to `last`:
 * the month's net, the loss carried into it, the part his % applies to, his % and his share (rounded to the dinar).
 * A month whose share was paid counts with the net kept then (no recount); `memo` keeps each month's net for the call.
 */
export async function profitShares(db: Db, terms: PayTerm[], last: string, now: number, memo = new Map<string, Promise<NetMonth>>()): Promise<ShareMonth[]> {
  const starts = terms.filter((t) => t.task === 'directeur' && (t.config?.profitRate ?? 0) > 0).map((t) => t.at);
  if (!starts.length) return [];
  const paidBy = await paidMonths(db);
  const kept = await keptNets(db);
  const out: ShareMonth[] = [];
  let cum = 0;
  let best = 0;
  for (let m = firstWholeMonth(Math.min(...starts)); m <= last; m = nextMonth(m)) {
    const pay = paidBy(m);
    const k = kept[m];
    let net: number;
    if (pay !== null && k && k.pay === pay && Number.isFinite(k.net)) net = k.net;
    else {
      if (!memo.has(m)) memo.set(m, agencyNet(db, m, now));
      net = (await memo.get(m)!).net;
      // its share is paid now: its net stays as it is, for the months after it
      if (pay !== null && Date.parse(period(m).to) <= now) await keepNet(db, m, net, pay);
    }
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
 * pay.ts › payRows: a Directeur's share lines in [from, to) — each month's share at the end of that month (`shareLineAt`),
 * once that month is over (`now`: a pay period reaching past the coming 1st never shows a share of a month still running).
 */
export async function profitRows(db: Db, personId: number, terms: PayTerm[], from: number, to: number, now: number): Promise<PayRow[]> {
  if (!terms.some((t) => t.task === 'directeur' && (t.config?.profitRate ?? 0) > 0)) return [];
  // the end of each month (the 1st after it) whose share line falls in [from, to); only months already over
  const firsts: number[] = [];
  for (let m = Date.parse(period(monthOf(from)).from); m <= now; m = Date.parse(period(nextMonth(monthOf(m))).from)) {
    const at = shareLineAt(m);
    if (at >= to) break;
    if (at >= from) firsts.push(m);
  }
  if (!firsts.length) return [];
  const last = monthOf(firsts[firsts.length - 1] - 1);
  const shares = new Map((await profitShares(db, terms, last, firsts[firsts.length - 1])).map((s) => [s.month, s]));
  const rows: PayRow[] = [];
  for (const m of firsts) {
    const s = shares.get(monthOf(m - 1));
    if (!s || s.amount <= 0) continue;
    rows.push({ kind: 'profit', task: 'directeur', orderId: null, ref: null, product: s.month, price: 0, qty: 0, ordered: 0, extra: 0, at: new Date(shareLineAt(m)).toISOString(), event: 'month', step: null, base: s.amount, upsell: 0, amount: s.amount, agent: null, plan: s.plan ?? '' });
  }
  return rows;
}

/** The people whose plan has (or had) a share of the profit. */
async function sharers(db: Db): Promise<{ id: number; name: string }[]> {
  return (
    await db.query(
      `SELECT DISTINCT p.id, p.name FROM profiles p JOIN pay_plan_terms t ON t.profile_id = p.id
        WHERE t.task = 'directeur' AND t.voided_at IS NULL AND COALESCE((t.configuration->>'profitRate')::numeric, 0) > 0 ORDER BY p.name, p.id`,
    )
  ).map((r: any) => ({ id: num(r.id), name: String(r.name) }));
}

/**
 * pay.pay, right after a Directeur's pay is recorded (under its « pay:<id> » mark): the months whose share it holds keep
 * their net as it is now, the one the share was just paid on (not as it may be at the next look).
 */
export async function keepPaidNets(db: Db, terms: PayTerm[], now: number): Promise<void> {
  await profitShares(db, terms, monthOf(now), now);
}

/** Month M's charges are locked once a pay holding a sharer's line of M (`shareLineAt`) is paid. */
async function monthLocked(db: Db, month: string): Promise<boolean> {
  return (await paidMonths(db))(month) !== null;
}

/**
 * A charge changes a Directeur's share: never while one of his pays is being made (pay.pay holds « pay:<his id> »), so a
 * charge never lands on a month whose share is being paid.
 */
async function whileNoSharerPaid<T>(ctx: Ctx, fn: () => Promise<T>): Promise<T> {
  const keys = (await sharers(ctx.db)).map((p) => `pay:${p.id}`);
  const lock = await takeActionLocks(ctx.db, keys, ctx.session.profile.id || null);
  try {
    if (lock.taken.size < keys.length) throw new AppError('conflict', 'Un paiement du Directeur est en cours, réessayez dans un instant');
    return await fn();
  } finally {
    await lock.release();
  }
}

/**
 * The agency's administrators only (the owner, 10 Dec 2026: « Only me, the admin »): the agency's profit, everyone's pay
 * and what makes the Directeur's share — never the people he gave the pay to (« Accès »), never the Directeur himself.
 */
async function here(ctx: Ctx) {
  // (a marketing agency too: its Directeur's share is counted the same way, the owner's choices of 17 Dec 2026)
  if ((ctx.shop?.kind !== 'agency' && ctx.shop?.kind !== 'marketer') || !ctx.t) throw forbidden('Réservé à une agence');
  if (!ctx.session.isAdmin) throw forbidden('Réservé à l’administrateur de l’agence');
  paySpace(ctx);
}

export const agencyProfitProcs = {
  /** Paie et tarifs › Charges: a month's net profit, each cost on its own line, its charges, and the Directeur's share. */
  'management.netProfit': proc([], z.object({ month: MonthStr }), async (ctx, i) => {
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
    // a month whose share is paid: the net kept then, when the month's numbers moved since (a late change)
    const pay = (await paidMonths(ctx.db))(i.month);
    const kept = pay === null ? undefined : (await keptNets(ctx.db))[i.month];
    const paidNet = kept && kept.pay === pay && kept.net !== net.net ? kept.net : null;
    // `planned`: someone has a plan with a share (a month before it began shows none)
    return { ...net, current: monthOf(now), running: i.month === monthOf(now), locked: pay !== null, paidNet, planned: people.length > 0, shares };
  }),
  /** Add a charge of a month (rent, internet, phone credit…). */
  'management.chargeAdd': proc(
    [],
    z.object({ month: MonthStr, label: z.string().trim().min(1).max(80), amount: z.number().int().min(1).max(PLAN_LIMITS.amountMax), note: z.string().trim().max(200).nullable().optional() }),
    async (ctx, i) => {
      await here(ctx);
      if (i.month > monthOf(ctx.now())) throw bad('Ce mois n’a pas encore commencé');
      return whileNoSharerPaid(ctx, () =>
        ctx.db.tx(async (db) => {
          if (await monthLocked(db, i.month)) throw bad('La paie du Directeur pour ce mois est déjà payée : ses charges ne changent plus');
          const r = (await db.query('INSERT INTO agency_charges (month, label, amount, note, created_by) VALUES ($1, $2, $3, $4, $5) RETURNING id', [i.month, i.label, i.amount, i.note || null, ctx.session.profile.id]))[0];
          return { id: num(r.id) };
        }),
      );
    },
  ),
  /** Remove a charge (its month not locked). */
  'management.chargeDelete': proc([], z.object({ id: Id }), async (ctx, i) => {
    await here(ctx);
    return whileNoSharerPaid(ctx, () =>
      ctx.db.tx(async (db) => {
        const c = (await db.query('SELECT month FROM agency_charges WHERE id = $1 FOR UPDATE', [i.id]))[0];
        if (!c) throw notFound('Charge introuvable');
        if (await monthLocked(db, String(c.month))) throw bad('La paie du Directeur pour ce mois est déjà payée : ses charges ne changent plus');
        await db.query('DELETE FROM agency_charges WHERE id = $1', [i.id]);
        return { ok: true };
      }),
    );
  }),
};
