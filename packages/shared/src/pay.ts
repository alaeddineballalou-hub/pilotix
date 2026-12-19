// Agent pay (Caisse › Paie for the seller, Ma caisse for each agent): the jobs a person is paid for, and the shop's pay
// days. A shop pays on cut days: every week (one weekday), every 15 days (the 1st and the 16th), every month (one day),
// or the days it picks. A period runs from one cut day (00:00 in Algiers) to the next; on that next cut day its money is
// « prête à payer ». Algiers is UTC+1 all year.
import { featureOn } from './features';

/**
 * The jobs a person is paid for. The four after dépôt exist in an agency only (its jobs, agency-jobs.ts; the owner,
 * 9 Dec 2026: « include the pay plans for agent and our users, it should be created for each role »): the Directeur (all
 * the agency's delivered orders), a Client manager (his client's), an SAV and a réclamation agent (the « Commandes
 * sauvées » they saved, alerttouch.ts › saverSql). The last one is a marketing agency's (the owner, 17 Dec 2026, « create
 * an agency account same as agency confirmation »): the Agent sponsor, paid on his own ad sets (MARKETING_PAY_TASKS).
 */
export const PAY_TASKS = ['confirmation', 'suivi', 'superviseur', 'depot', 'directeur', 'client_manager', 'sav', 'reclamation', 'sponsor'] as const;
export type PayTask = (typeof PAY_TASKS)[number];

/**
 * Agent pay runs in a store whose plan has Caisse › Paie, in a confirmation agency (Facturation › Paie for its chief,
 * « Mes gains » for each agent: their orders in every seller's store), and in a marketing agency (a marketer's space:
 * « Paie et tarifs », « Mes gains »: their ad sets in every seller's store; the owner's choice « 1 and two », 17 Dec 2026).
 */
export function payIsOn(shop: { kind?: string | null; features?: readonly string[] | null } | null | undefined): boolean {
  if (shop?.kind === 'agency' || shop?.kind === 'marketer') return true;
  return (!shop?.kind || shop.kind === 'store') && featureOn(shop?.features, 'caisse/paie');
}

/**
 * A marketing agency's pay jobs (the owner, 17 Dec 2026: choice 5 « you choose per person »), each plan any mix of a
 * monthly salary, an amount per ad set judged « réussi », a % of the net profit and a bonus after N réussis in a month:
 * - the Agent sponsor (media buyer): his own ad sets;
 * - the Superviseur: his team's ad sets (never his own: they are his Agent sponsor plan — « 2 plans »);
 * - the Client manager: all the agency's ad sets at his seller;
 * - the Directeur: all the agency's ad sets; his % is of the agency's net profit after all charges, like The Closer's.
 */
export const MARKETING_PAY_TASKS: readonly PayTask[] = ['directeur', 'client_manager', 'superviseur', 'sponsor'];
const MARKETING_JOB_PAY: Record<string, readonly PayTask[] | undefined> = {
  directeur: ['directeur'],
  client_manager: ['client_manager'],
  superviseur: ['superviseur', 'sponsor'],
  sponsor: ['sponsor'],
};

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
/**
 * An agency person's pay jobs, from their job (cold calls, CM seller: none yet), each one required:
 * - the agent manager (Superviseur) has three plans: his team's work, and his own confirmation and suivi when he does
 *   the job himself (the owner, 10 Dec 2026: « agent manager he has thre plan superviseur of his team and confirmation
 *   and suivi for him when he do the job him »);
 * - an agent of confirmation who also does the suivi (« Fait aussi », his roles), or the other way round, has both
 *   (« any one with two roles agent de confirmation and agent de suivi will need to enter both plan »).
 */
export function payTasksOfJob(job: string, roles: readonly string[] = []): PayTask[] {
  const t = JOB_PAY_TASK[job];
  if (!t) return [];
  if (t === 'superviseur') return [...MANAGER_PAY_TASKS];
  if (t === 'confirmation' && roles.includes('suivi')) return ['confirmation', 'suivi'];
  if (t === 'suivi' && roles.includes('confirmation')) return ['suivi', 'confirmation'];
  return [t];
}

/** An agent manager's plans: his team (Superviseur), then his own confirmation and suivi (the owner, 10 Dec 2026). */
export const MANAGER_PAY_TASKS: readonly PayTask[] = ['superviseur', 'confirmation', 'suivi'];

/**
 * The jobs a person is paid for here. In an agency, their job decides (`job`); a person saved before jobs existed is
 * paid by their roles as before (confirmation and suivi), an agent manager among them as the Superviseur job (his three
 * plans); its administrator, by nothing (unless he holds the Directeur job: `job`).
 */
export function payTasksIn(kind: string | null | undefined, roles: readonly string[], allowed = false, job?: string | null): PayTask[] {
  // a marketing agency: its job (a person saved before jobs: a chef as the Superviseur, a media buyer as the Agent
  // sponsor); its administrator, nothing (unless he holds the Directeur job); the « CM contenu » job: not paid yet
  if (kind === 'marketer') {
    const j = job || (roles.includes('admin') ? null : roles.includes('agent_manager') ? 'superviseur' : roles.includes('marketer') ? 'sponsor' : null);
    return j ? [...(MARKETING_JOB_PAY[j] ?? [])] : [];
  }
  if (kind === 'agency') {
    const j = job || (roles.includes('agent_manager') && !roles.includes('admin') ? 'superviseur' : null);
    if (j) return payTasksOfJob(j, roles);
  }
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

/**
 * The jobs a person MUST have a pay plan for, from the roles given to them (owners and vendeurs are not paid here). An
 * agent manager has three: his team (Superviseur), and his own confirmation and suivi (MANAGER_PAY_TASKS).
 */
export function payTasksOf(roles: readonly string[]): PayTask[] {
  if (roles.includes('admin') || roles.includes('vendeur')) return [];
  const out: PayTask[] = roles.includes('agent_manager') ? [...MANAGER_PAY_TASKS] : [];
  if (roles.includes('confirmation') && !out.includes('confirmation')) out.push('confirmation');
  if (roles.includes('suivi') && !out.includes('suivi')) out.push('suivi');
  if (roles.includes('depot')) out.push('depot');
  return out;
}

/** The jobs a person MAY have a plan for: his own (payTasksOf); an administrator, any job (or none: never required). */
export function payTasksAllowed(roles: readonly string[]): PayTask[] {
  if (roles.includes('admin')) return ['confirmation', 'suivi', 'superviseur', 'depot'];
  return payTasksOf(roles);
}

/**
 * The plan a person's form shows for one of their jobs before anyone picks one: the one they have; else, for a job that
 * needs a plan (payTasksOf), the only one made for it. An administrator's jobs need none: « Pas de plan » stays until a
 * plan is picked (19 Dec 2026: an administrator saved for anything else was given the boutique's only plan, unasked).
 */
export function planShown(task: PayTask, o: { need: boolean; current: readonly { task: PayTask; planId: number | null }[]; plans: readonly { id: number; task: PayTask }[] }): number | null {
  const has = o.current.find((c) => c.task === task)?.planId;
  if (has) return has;
  const made = o.plans.filter((p) => p.task === task);
  return o.need && made.length === 1 ? made[0].id : null;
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
  sponsor: 'marketer',
};
/** The pay jobs paid on orders delivered and never on an upsell (all but confirmation, superviseur and dépôt; an Agent
 *  sponsor's plan pays no order at all: its money is its ad sets'). */
export const PAY_TASKS_DELIVERED_ONLY: readonly PayTask[] = ['suivi', 'directeur', 'client_manager', 'sav', 'reclamation', 'sponsor'];

const H = 3_600_000;
const DAY = 24 * H;
const OFF = H;
const midnight = (y: number, m: number, d: number) => Date.UTC(y, m, d) - OFF;

/**
 * The days of the month a month-based calendar cuts on (sorted, 1–28); null for a weekly one. A monthly pay is always
 * the month itself, from the 1st to its last day: its `day` is the day that pay is ready, the month after (payReadyAt).
 */
export function payCutDays(cal: PayCalendar): number[] | null {
  if (cal.every === 'week') return null;
  if (cal.every === 'half') return [1, 16];
  if (cal.every === 'month') return [1];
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

/** The day of the month after a monthly pay is ready (1–28); 1 for every other calendar. */
export const payReadyDay = (cal: PayCalendar) => (cal.every === 'month' ? Math.min(28, Math.max(1, Math.round(cal.day))) : 1);

/**
 * When a period's pay is ready (00:00 in Algiers). A monthly pay, on its day of the month after — the owner, 12 Dec 2026:
 * « we count november and it ready on the 8th and december its ready on the 8 of next month but on the 8th whats ready
 * is last month the 1 - 7 does not count its not ready ». Every other calendar: when the period ends.
 */
export function payReadyAt(cal: PayCalendar, p: { from: number; to: number }): number {
  if (cal.every !== 'month') return p.to;
  const local = new Date(p.to + OFF);
  return midnight(local.getUTCFullYear(), local.getUTCMonth(), payReadyDay(cal));
}

/** The next moment a pay is ready, after `t`: the month before's on its day, else the running period's. */
export function payNextReady(cal: PayCalendar, t: number): number {
  const cur = payPeriodAt(cal, t);
  const before = payReadyAt(cal, payPeriodAt(cal, cur.from - 1));
  return before > t ? before : payReadyAt(cal, cur);
}

/** Day of the month in Algiers (1–31). */
export const payLocalDay = (t: number) => new Date(t + OFF).getUTCDate();
/** Start of the calendar month (Algiers) holding t. */
export function payMonthStart(t: number): number {
  const local = new Date(t + OFF);
  return midnight(local.getUTCFullYear(), local.getUTCMonth(), 1);
}
