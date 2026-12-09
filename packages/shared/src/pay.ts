// Agent pay (Caisse › Paie for the seller, Ma caisse for each agent): the jobs a person is paid for, and the shop's pay
// days. A shop pays on cut days: every week (one weekday), every 15 days (the 1st and the 16th), every month (one day),
// or the days it picks. A period runs from one cut day (00:00 in Algiers) to the next; on that next cut day its money is
// « prête à payer ». Algiers is UTC+1 all year.
import { featureOn } from './features';

/**
 * The jobs a person is paid for. The last four exist in a confirmation agency only (its jobs, agency-jobs.ts; the owner,
 * 9 Dec 2026: « include the pay plans for agent and our users, it should be created for each role »): the Directeur (all
 * the agency's delivered orders), a Client manager (his client's), an SAV and a réclamation agent (the « Commandes
 * sauvées » they saved, alerttouch.ts › saverSql).
 */
export const PAY_TASKS = ['confirmation', 'suivi', 'superviseur', 'depot', 'directeur', 'client_manager', 'sav', 'reclamation'] as const;
export type PayTask = (typeof PAY_TASKS)[number];

/**
 * Agent pay runs in a store whose plan has Caisse › Paie, and in a confirmation agency (Facturation › Paie for its
 * chief, « Mes gains » for each agent: their orders in every seller's store). A marketer's space pays its own way.
 */
export function payIsOn(shop: { kind?: string | null; features?: readonly string[] | null } | null | undefined): boolean {
  if (shop?.kind === 'agency') return true;
  return (!shop?.kind || shop.kind === 'store') && featureOn(shop?.features, 'caisse/paie');
}

/** The jobs of a confirmation agency that have their own pay (an agency's job → its pay job). */
export const AGENCY_PAY_TASKS: readonly PayTask[] = ['directeur', 'client_manager', 'superviseur', 'confirmation', 'suivi', 'sav', 'reclamation'];
const JOB_PAY_TASK: Record<string, PayTask | undefined> = {
  directeur: 'directeur',
  client_manager: 'client_manager',
  superviseur: 'superviseur',
  confirmation: 'confirmation',
  suivi: 'suivi',
  sav: 'sav',
  reclamation: 'reclamation',
};
/** An agency person's pay job, from their job (cold calls, CM seller: none yet). A Superviseur may confirm too. */
export function payTasksOfJob(job: string, allowed = false): PayTask[] {
  const t = JOB_PAY_TASK[job];
  if (!t) return [];
  return allowed && t === 'superviseur' ? ['confirmation', 'superviseur'] : [t];
}

/**
 * The jobs a person is paid for here. In an agency, their job decides (`job`); with none (its administrator, or a call
 * that does not know the job), confirmation and suivi only, as before jobs existed.
 */
export function payTasksIn(kind: string | null | undefined, roles: readonly string[], allowed = false, job?: string | null): PayTask[] {
  if (kind === 'agency' && job) return payTasksOfJob(job, allowed);
  const l = allowed ? payTasksAllowed(roles) : payTasksOf(roles);
  return kind === 'agency' ? l.filter((t) => t === 'confirmation' || t === 'suivi') : l;
}

export type PayCalendar = { every: 'week'; weekday: number } | { every: 'half' } | { every: 'month'; day: number } | { every: 'days'; days: number[] };
export const DEFAULT_PAY_CALENDAR: PayCalendar = { every: 'month', day: 1 };

/** Acomptes: at most `max` DA a month (0 = no acompte), asked from day `fromDay` of the month. */
export interface PayAcompte {
  max: number;
  fromDay: number;
}
export const DEFAULT_PAY_ACOMPTE: PayAcompte = { max: 0, fromDay: 1 };

/** The jobs a person MUST have a pay plan for, from the roles given to them (owners and vendeurs are not paid here). */
export function payTasksOf(roles: readonly string[]): PayTask[] {
  if (roles.includes('admin') || roles.includes('vendeur')) return [];
  const out: PayTask[] = [];
  if (roles.includes('confirmation')) out.push('confirmation');
  if (roles.includes('agent_manager')) out.push('superviseur');
  if (roles.includes('suivi')) out.push('suivi');
  if (roles.includes('depot')) out.push('depot');
  return out;
}

/**
 * The jobs a person MAY have a plan for: a supervisor may also confirm orders himself; an administrator may be paid for
 * any job (or for none: never required).
 */
export function payTasksAllowed(roles: readonly string[]): PayTask[] {
  if (roles.includes('admin')) return ['confirmation', 'suivi', 'superviseur', 'depot'];
  const out = payTasksOf(roles);
  if (out.includes('superviseur') && !out.includes('confirmation')) out.unshift('confirmation');
  return out;
}

/** The role a plan's job needs. */
export const PAY_TASK_ROLE: Record<PayTask, string> = {
  confirmation: 'confirmation',
  suivi: 'suivi',
  superviseur: 'agent_manager',
  depot: 'depot',
  directeur: 'agent_manager',
  client_manager: 'agent_manager',
  sav: 'sav',
  reclamation: 'sav',
};
/** The pay jobs paid on orders delivered and never on an upsell (all but confirmation, superviseur and dépôt). */
export const PAY_TASKS_DELIVERED_ONLY: readonly PayTask[] = ['suivi', 'directeur', 'client_manager', 'sav', 'reclamation'];

const H = 3_600_000;
const DAY = 24 * H;
const OFF = H;
const midnight = (y: number, m: number, d: number) => Date.UTC(y, m, d) - OFF;

/** The days of the month a month-based calendar cuts on (sorted, 1–28); null for a weekly one. */
export function payCutDays(cal: PayCalendar): number[] | null {
  if (cal.every === 'week') return null;
  if (cal.every === 'half') return [1, 16];
  if (cal.every === 'month') return [Math.min(28, Math.max(1, Math.round(cal.day)))];
  const days = [...new Set(cal.days.map((d) => Math.min(28, Math.max(1, Math.round(d)))))].sort((a, b) => a - b);
  return days.length ? days : [1];
}

/** The pay period holding the moment t (ms): [from, to), both at 00:00 in Algiers. */
export function payPeriodAt(cal: PayCalendar, t: number): { from: number; to: number } {
  const local = new Date(t + OFF);
  const y = local.getUTCFullYear();
  const m = local.getUTCMonth();
  if (cal.every === 'week') {
    const w = ((Math.round(cal.weekday) % 7) + 7) % 7;
    const back = (local.getUTCDay() - w + 7) % 7;
    const from = midnight(y, m, local.getUTCDate() - back);
    return { from, to: from + 7 * DAY };
  }
  const days = payCutDays(cal)!;
  const cuts: number[] = [];
  for (const k of [-1, 0, 1]) for (const d of days) cuts.push(midnight(y, m + k, d));
  cuts.sort((a, b) => a - b);
  let from = cuts[0];
  let to = cuts[cuts.length - 1];
  for (const c of cuts) if (c <= t) from = c;
  for (const c of [...cuts].reverse()) if (c > t) to = c;
  return { from, to };
}

/** Every period from the one holding `start` to the one holding `end` (both included), oldest first. */
export function payPeriods(cal: PayCalendar, start: number, end: number): { from: number; to: number }[] {
  const out: { from: number; to: number }[] = [];
  let p = payPeriodAt(cal, start);
  while (p.from <= end && out.length < 600) {
    out.push(p);
    p = payPeriodAt(cal, p.to);
  }
  return out;
}

/** Day of the month in Algiers (1–31). */
export const payLocalDay = (t: number) => new Date(t + OFF).getUTCDate();
/** Start of the calendar month (Algiers) holding t. */
export function payMonthStart(t: number): number {
  const local = new Date(t + OFF);
  return midnight(local.getUTCFullYear(), local.getUTCMonth(), 1);
}
