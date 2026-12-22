// Agent pay (a seller's boutique): Caisse › Paie for the owner, Ma caisse for each agent.
//   - Each person has one plan per job they do (confirmation, suivi, superviseur = the orders in his agent manager box,
//     his own work included — from 1 Dec 2026; before, his team's —, dépôt = each order he prepares first). A plan is
//     copied when it is given (pay_plan_terms): editing the plan later never changes past pay. The first plan of a job counts from the start of the current pay period (the periods
//     before were paid the old way). Nobody may stay without a plan: the owner sees a red alert (Co-Pilot, Caisse › Paie).
//   - An order earns under the plan in force at its event (delivered; confirmed for a plan paid at confirmation; prepared
//     for the dépôt) — except the Confirmation and Superviseur plans of a delivery from MANAGER_BOX_FROM: the plan of the
//     day it was confirmed (planDay; the owner, 11 Dec 2026, choice 2) — confirmed before his first plan: that first
//     plan (termFor, 12 Dec 2026) —; it is still paid in the month it is delivered.
//     The upsell is real only when more articles are delivered than the customer first ordered (services
//     like « Montage » never count): each extra article pays the order's amount once more (QTY), as the plan says.
//   - Pay days come from the shop's calendar (shared payPeriodAt). A closed period not paid yet is « prête à payer » on its
//     pay day (payReadyAt): a monthly pay is the month itself (1st → last day), ready on its day of the month after, and
//     until then waits as « due » (« prête le 8 ») — never paid before (the owner, 12 Dec 2026).
//     The owner pays everything ready at once, from a caisse he picks (a « Salaire » expense); only the last pay can be
//     cancelled (its money goes back into the caisse).
//   - Acomptes: the agent asks, never more than what he earned in the open period (minus his acomptes) and the shop's
//     monthly maximum, from the shop's day of the month. An acompte is taken off the pay of the period it was paid in.
//   - Every payment waits for the agent's answer: « Reçu », or « Pas encore reçu » — the owners are told at once.
import { agentPlanTask, CAISSE_LIMITS, orderPieces, planFee, planPriceBrackets, DEFAULT_PAY_ACOMPTE, DEFAULT_PAY_CALENDAR, ManagementPlanConfig, PAY_TASKS, PayAcompte, PayCalendar, PayTask, payIsOn, payLocalDay, payMonthStart, payPeriodAt, payPeriods, payReadyAt, payTasksIn, FOLLOW_DELIVERED, PAID_STAFF } from '@pilotix/shared';
import { z } from 'zod';
import { isoDateTime } from '../zodkit';
import { Db, iso, num } from '../db';
import type { Tenancy } from '../platform/tenancy';
import { AppError, bad, Ctx, forbidden, notFound, proc, takeActionLocks, withActionLock } from '../rpc';
import { can } from './rights';
import { PAY_MANAGERS_KEY, payBoss, payManagers } from './paymanagers';
import { getSetting } from '../settings';
import { getRaw, setRaw } from './admin';
import { caisseChoices } from './caisses';
import { caisseLabelOf, CaisseKey, checkCaisse } from './cash';
import { sendPush } from './push';
import { hadAlertSql, savedSql, saverSql, swappedInSql } from './alerttouch';
import { jobSetup } from './agencyjobs';
import { keepPaidNets, profitRows } from './agencyprofit';
import { keepMkNets, mkPayRows, mkShares } from './mkpay';
import { underOf } from './teamtree';
import { MANAGER_BOX_FROM } from './ordermanagers';

// (a marketing agency's media buyers have the marketer role only: their own pay is « Mes gains » too; a store's
// marketer has no pay job here — shared payTasksOf — so these answer him an empty pay)
const STAFF = [...PAID_STAFF, 'marketer'] as const;
export const PAY_CALENDAR_KEY = 'payCalendar';
export const PAY_ACOMPTE_KEY = 'payAcompte';
const Id = z.number().int().positive();
const Money = z.number().int().min(1).max(10_000_000);
const PAID: string[] = [...FOLLOW_DELIVERED];
/** Suivi pay on alerts (the owner, 26 Nov 2026): only an alert sent back on the road with « Relivrer », then delivered,
 *  is paid, to the person who pressed it — from the next pay month, so a month already worked is never counted again
 *  another way */
export const ALERT_PAY_FROM = '2026-12-01T00:00:00+01:00';

// ---------------------------------------------------------------- a confirmation agency's pay
// An agency's people work on its sellers' orders, in each seller's own store (where they have a profile of their own,
// agency_id = the agency). Their pay counts the orders the agency confirmed (conf_agency_id) or followed
// (follow_agency_id) there. The agency's db is marked by paySpace (each request, the job, Co-Pilot).
// A marketing agency (a marketer's own space, the owner's choice « 1 and two » of 17 Dec 2026) pays its people the same
// way, on their ad sets in its sellers' stores instead of orders (mkpay.ts › mkPayRows).
interface AgencySpace {
  t: Tenancy;
  agencyId: number;
  /** a confirmation agency, or a marketing agency (a marketer's space) */
  kind: 'agency' | 'marketer';
  /** this request's ad sets of each seller's store, counted once for everyone it pays (mkpay.ts) */
  mk: Map<string, Promise<unknown>>;
}
const SPACE = new WeakMap<object, AgencySpace>();
/** Marks this request's db as an agency's (its pay reads its sellers' stores). */
export function paySpace(ctx: Ctx): void {
  const kind = ctx.shop?.kind;
  if ((kind === 'agency' || kind === 'marketer') && ctx.t && ctx.shop!.id) SPACE.set(ctx.db, { t: ctx.t, agencyId: ctx.shop!.id, kind, mk: new Map() });
}
const kindOf = (db: Db) => SPACE.get(db)?.kind ?? 'store';
/** This db's agency (paySpace), or null: a store. */
export const agencySpaceOf = (db: Db): AgencySpace | null => SPACE.get(db) ?? null;
/** A marketing agency's db (paySpace): its pay counts ad sets. */
const mkSpace = (db: Db) => SPACE.get(db)?.kind === 'marketer';
/** The jobs a person must have a plan for here (allowed: may have). */
/** The jobs a person is paid for here: in an agency, from their job (`job`; agencyjobs.ts). */
const tasksOf = (db: Db, roles: string[], allowed = false, job?: string | null) => payTasksIn(kindOf(db), roles, allowed, job);
/**
 * In an agency: each person's job as saved (profile id, roles → job); none for a person saved before jobs existed, who
 * stays paid by their roles as before (confirmation and suivi; an agent manager also his team's Superviseur:
 * shared/pay.ts › payTasksIn), never losing a job's pay; elsewhere none.
 */
async function jobsHere(db: Db): Promise<(id: number, roles: readonly string[]) => string | null> {
  const sp = SPACE.get(db);
  if (!sp) return () => null;
  const setup = await jobSetup(db, sp.kind);
  // its administrator: no job, unless he named himself the Directeur (agencyjobs.ts › agency.jobs.meDirecteur)
  return (id, roles) => (roles.includes('admin') ? (setup.people[String(id)] === 'directeur' ? 'directeur' : null) : (setup.people[String(id)] ?? null));
}
/** Where to open the pay pages (an agency: Facturation › Paie and « Mes gains »; a marketing agency: Paie et tarifs). */
const boardUrl = (db: Db) => (mkSpace(db) ? '#/paie/personnes' : SPACE.has(db) ? '#/equipe/paie' : '#/caisse/paie');
const mineUrl = (db: Db) => (SPACE.has(db) ? '#/gains' : '#/macaisse');
const mineName = (db: Db) => (SPACE.has(db) ? 'Mes gains' : 'Ma caisse');

/** The databases holding this person's orders, with his profile ids there (an agency: each seller's store). */
interface Source {
  db: Db;
  ids: number[];
  /** an agency's id: only the orders it confirmed / followed */
  agency: number | null;
  /** the seller's name (an agency) */
  store: string | null;
}
/** `all`: every seller's store linked to the agency, even one where this person has no profile (the Directeur). */
async function sourcesOf(db: Db, personId: number, all = false): Promise<Source[]> {
  const a = SPACE.get(db);
  if (!a) return [{ db, ids: [personId], agency: null, store: null }];
  const me = (await db.query('SELECT email FROM profiles WHERE id = $1', [personId]))[0];
  const email = String(me?.email ?? '').toLowerCase();
  const links = await a.t.platform.query(
    `SELECT DISTINCT s.schema_name, s.name FROM platform.agency_links l JOIN platform.shops s ON s.id = l.store_id
      WHERE l.agency_id = $1 AND l.started_at IS NOT NULL AND s.status <> 'deleted'`,
    [a.agencyId],
  );
  const out: Source[] = [];
  for (const l of links) {
    const sdb = a.t.shop(String(l.schema_name));
    const ids = (await sdb.query('SELECT id FROM profiles WHERE agency_id = $1 AND (agency_profile_id = $2 OR (agency_profile_id IS NULL AND lower(email) = $3))', [a.agencyId, personId, email])).map((r: any) => num(r.id));
    if (ids.length || all) out.push({ db: sdb, ids, agency: a.agencyId, store: String(l.name ?? '') });
  }
  return out;
}

// ---------------------------------------------------------------- settings
const Calendar = z.union([
  z.object({ every: z.literal('week'), weekday: z.number().int().min(0).max(6) }),
  z.object({ every: z.literal('half') }),
  z.object({ every: z.literal('month'), day: z.number().int().min(1).max(28) }),
  z.object({ every: z.literal('days'), days: z.array(z.number().int().min(1).max(28)).min(1).max(28) }),
]);
const Acompte = z.object({ max: z.number().int().min(0).max(10_000_000), fromDay: z.number().int().min(1).max(28) });

export async function payCalendarOf(db: Db): Promise<PayCalendar> {
  const v = Calendar.safeParse(await getRaw<unknown>(db, PAY_CALENDAR_KEY, null));
  return v.success ? v.data : DEFAULT_PAY_CALENDAR;
}
export async function payAcompteOf(db: Db): Promise<PayAcompte> {
  const v = Acompte.safeParse(await getRaw<unknown>(db, PAY_ACOMPTE_KEY, null));
  return v.success ? v.data : DEFAULT_PAY_ACOMPTE;
}

// ---------------------------------------------------------------- plans in force
export interface PayTerm {
  id: number;
  task: PayTask;
  planId: number | null;
  name: string;
  config: ManagementPlanConfig | null;
  at: number;
}
const json = (x: unknown) => (typeof x === 'string' ? JSON.parse(x) : x);

export async function termsOf(db: Db, ids: number[]): Promise<Map<number, PayTerm[]>> {
  const out = new Map<number, PayTerm[]>();
  if (!ids.length) return out;
  // (a term replaced by a change counted from an earlier day is kept written, never counted: assignPayPlan › from)
  for (const r of await db.query('SELECT * FROM pay_plan_terms WHERE profile_id = ANY($1) AND voided_at IS NULL ORDER BY effective_at, id', [ids])) {
    const l = out.get(num(r.profile_id)) ?? [];
    l.push({ id: num(r.id), task: r.task as PayTask, planId: r.plan_id === null ? null : num(r.plan_id), name: String(r.name), config: r.configuration ? (json(r.configuration) as ManagementPlanConfig) : null, at: Date.parse(iso(r.effective_at)) });
    out.set(num(r.profile_id), l);
  }
  return out;
}

/**
 * The day whose plan pays a delivered order its Confirmation and Superviseur pay (the owner, 11 Dec 2026, choice 2 out
 * of « creation day · confirmation day · delivery day »: « 2 »): the day it was confirmed — the day the agent did the
 * work —, and the same day decides the agent manager rule (his box from MANAGER_BOX_FROM, his team's before). The pay
 * month stays its delivery day. A delivery before MANAGER_BOX_FROM keeps the rule it was paid by (its delivery day); an
 * order never confirmed here (an old import): its delivery day.
 */
export function planDay(confirmedAt: number | null, deliveredAt: number): number {
  return deliveredAt < Date.parse(MANAGER_BOX_FROM) || confirmedAt === null ? deliveredAt : confirmedAt;
}

/** The plan of this job in force at t (null: none, or it was taken away). */
export function termAt(list: PayTerm[], task: PayTask, t: number): PayTerm | null {
  let best: PayTerm | null = null;
  for (const x of list) if (x.task === task && x.at <= t && (!best || x.at > best.at || (x.at === best.at && x.id > best.id))) best = x;
  return best?.config ? best : null;
}

/**
 * The plan that pays a delivery whose plan day is `day` (planDay) and delivered at `delivered`: the plan in force that
 * day. Nobody had given him this job's plan yet that day (confirmed before his first plan, delivered after it began):
 * his first plan (the owner, 12 Dec 2026: « Pay with first plan » — his old sheet paid by the month of delivery, so the
 * order is paid by nobody else). `first`: that case — a plan paid at confirmation never paid it then, its delivery
 * pays it whole. A plan taken away before that day (he had left): nothing.
 */
export function termFor(list: PayTerm[], task: PayTask, day: number, delivered: number): { term: PayTerm; first: boolean } | null {
  const now = termAt(list, task, day);
  if (now) return { term: now, first: false };
  if (list.some((x) => x.task === task && x.at <= day)) return null;
  let start = Infinity;
  for (const x of list) if (x.task === task && x.at > day && x.at <= delivered && x.at < start) start = x.at;
  const term = start === Infinity ? null : termAt(list, task, start);
  return term ? { term, first: true } : null;
}

/**
 * The people this manager leads, never himself: everyone under him, down the tree (team levels, 8 Dec 2026: a manager is
 * paid on the whole tree). What he does himself is paid by his own Confirmation or Suivi plan, never by the Superviseur
 * one (the owner, 10 Dec 2026: « No, only his own plan »).
 */
async function teamUnder(db: Db, managerId: number): Promise<number[]> {
  const teams = await getSetting(db, 'teams');
  return [...new Set<number>(underOf(teams, managerId).map(Number))].filter((id) => id !== managerId);
}

/** A team's profiles in one seller's store (an agency's: `team` holds the agency's profile ids); a store's: the same ids. */
async function teamIn(src: Source, team: number[]): Promise<number[]> {
  if (!src.agency || !team.length) return src.agency ? [] : team;
  return (await src.db.query('SELECT id FROM profiles WHERE agency_id = $1 AND agency_profile_id = ANY($2)', [src.agency, team])).map((r: any) => num(r.id));
}
/** The orders an agency Directeur or Client manager is paid on: the agency confirmed or followed them. */
const AGENCY_ORDER = `(o.conf_agency_id = $5 OR o.follow_agency_id = $5) AND NOT o.no_conf_pay`;

// ---------------------------------------------------------------- what one order pays
type Item = { p: number; v: number | null; q: number; u: number; n: string };
type Orig = { productId: number; variantId: number | null; qty: number; unitPrice: number };

/**
 * What one delivered order pays the Confirmation and the Superviseur (the owner's rules, 10 and 22 Dec 2026):
 * - `base`: one confirmation per different product the customer ordered (2 pieces of it: still one), at that product's
 *   price as delivered — a product, a colour or a size changed: the new one only, never the first;
 * - `extras`: each piece sold in addition, at its own price (« if qty 2 we pay 2 × confirmation price ») — none when the
 *   agent gave a remise since the first order (« never with a discount »), or when the customer pays no more than he
 *   first ordered (the same price for more pieces);
 * - a gift (0 DA) and a service (« Montage ») never count.
 * The shared orderPieces cuts the order: the « upsell » mark and the stats read it too. The other jobs (suivi, dépôt…)
 * are paid once per order, at `price`: the dearest of `base`.
 */
export function payOrderShape(itemsRaw: unknown, origRaw: unknown, services: Set<number>, discounted = false) {
  const lines = ((json(itemsRaw) as Item[] | null) ?? []).filter((i) => !services.has(num(i.p)));
  const live = lines.map((i) => ({ productId: num(i.p), variantId: i.v, qty: num(i.q), unitPrice: num(i.u) }));
  const orig = ((json(origRaw) as Orig[] | null) ?? live).filter((o) => !services.has(num(o.productId))).map((o) => ({ productId: num(o.productId), variantId: o.variantId, qty: num(o.qty), unitPrice: num(o.unitPrice) }));
  const cut = orderPieces(orig, live);
  const total = (x: { qty: number; unitPrice: number }[]) => x.reduce((n, l) => n + l.qty * l.unitPrice, 0);
  const extras = discounted || (!cut.swapped && total(live) <= total(orig)) ? [] : cut.extras;
  const nameOf = (id: number | null) => String(lines.find((i) => num(i.p) === id && num(i.u) > 0)?.n ?? lines.find((i) => num(i.p) === id)?.n ?? lines[0]?.n ?? '');
  const base = cut.base.map((b) => ({ ...b, name: nameOf(b.productId) }));
  // nothing paid for is left (gifts only): one confirmation, at the price first ordered
  if (!base.length) {
    const o = [...orig].sort((x, y) => y.unitPrice - x.unitPrice)[0];
    base.push({ productId: o?.productId ?? 0, price: o?.unitPrice ?? 0, qty: 0, name: nameOf(o?.productId ?? null) });
  }
  const main = base[0];
  const firstQty = orig.filter((o) => o.productId === main.productId && o.unitPrice > 0).reduce((n, o) => n + o.qty, 0);
  const qtyNow = live.filter((l) => l.productId === main.productId && l.unitPrice > 0).reduce((n, l) => n + l.qty, 0);
  return {
    price: main.price,
    name: main.name,
    productId: main.productId as number | null,
    qty: qtyNow,
    // (for a product changed: the pieces of the one it took the place of)
    ordered: firstQty || main.qty,
    base,
    extra: extras.reduce((n, x) => n + x.qty, 0),
    extras,
  };
}

/** The agent gave a remise since the customer's first order (a welcome code, the customer's own, is not one). */
export const agentDiscount = (o: { discount?: unknown; promo_discount?: unknown; orig_discount?: unknown }) => num(o.discount) - num(o.promo_discount) > num(o.orig_discount);

/** The plan's amount for one order (C-08: one formula, `@pilotix/shared` management-plans.ts, also read by the plan
 *  simulator). Re-exported for the tests that import it from here. */
export { planFee };

/**
 * Paie's upsell for one order, from its upsold products (payOrderShape › extras), each at its own price (the owner,
 * 10 Dec 2026): « QTY » the plan's amount for that price, per extra piece; « Pourcentage » the % of that price, per
 * extra piece; « Double » the plan's amount once per upsold product, at its dearest extra piece's price; « Montant fixe » once per order. Management plans count it their own way
 * (D23 A).
 */
export function upsellPay(p: ManagementPlanConfig, extras: readonly { productId: number; price: number; qty: number }[]): number {
  const lines = extras.filter((x) => x.qty > 0);
  if (!p.upsell.enabled || !lines.length) return 0;
  if (p.upsell.method === 'fixed') return Math.round(p.upsell.rate);
  let total = 0;
  if (p.upsell.method === 'double') {
    const top = new Map<number, number>();
    for (const x of lines) top.set(x.productId, Math.max(top.get(x.productId) ?? 0, x.price));
    return [...top.values()].reduce((n, price) => n + planFee(p, price).fee, 0);
  }
  for (const x of lines) {
    if (p.upsell.method === 'qty') total += planFee(p, x.price).fee * x.qty;
    else total += Math.round((x.price * p.upsell.rate) / 100) * x.qty;
  }
  return total;
}
/** The same, for extra pieces of one product at one price (`fee`: the plan's amount for that price). */
export function upsellFee(p: ManagementPlanConfig, fee: number, price: number, extra: number) {
  if (!p.upsell.enabled || extra <= 0) return 0;
  if (p.upsell.method === 'qty') return fee * extra;
  if (p.upsell.method === 'double') return fee;
  if (p.upsell.method === 'fixed') return Math.round(p.upsell.rate);
  return Math.round((price * p.upsell.rate) / 100) * extra;
}

export interface PayRow {
  /** correction: a delivery already paid that stopped being « Livrée » (a minus line, `at` = when it stopped) */
  /** profit: an agency Directeur's share of a month's net profit (agencyprofit.ts), on the 1st of the next month; a
   *  marketing agency's person's % of his ad sets' net profit of a month (mkpay.ts), at the end of that month */
  /** adset: a marketing agency's ad set judged « réussi » (`at`: when Pilotix first saw it so, mkpay.ts); bonus: its
   *  bonus once a month after N réussis (`at`: the N-th one) */
  kind: 'order' | 'salary' | 'correction' | 'profit' | 'adset' | 'bonus';
  task: PayTask;
  orderId: number | null;
  /** an ad set's row (kind 'adset'): its Meta id, in its seller's store (`store`) */
  adsetId?: string | null;
  ref: string | null;
  product: string;
  /** the main product's unit price (without delivery) */
  price: number;
  /** delivered articles of the main product, and how many the customer first ordered */
  qty: number;
  ordered: number;
  /** extra articles delivered (the real upsell) */
  extra: number;
  at: string;
  /** judged: an ad set seen « réussi » (a marketing agency) */
  event: 'delivered' | 'confirmed' | 'prepared' | 'month' | 'judged';
  step: number | null;
  /** that price step's limits (a plan by price steps), for the payslip: « 2 001 – 5 000 DA » */
  stepFrom?: number | null;
  stepTo?: number | null;
  base: number;
  upsell: number;
  amount: number;
  /** a team leader's row: the agent who confirmed (or saved) it; another row of an agency's person: its seller's store */
  agent: string | null;
  /** a team leader's row: that agent, as this space knows him (its own profile id); else null */
  agentId?: number | null;
  plan: string;
  /** a correction: when it had been delivered (the delivery paid then, taken back) */
  was?: string;
  /** an order given to someone else after its pay (`at`: that day): the minus of who had it, the plus of who has it */
  moved?: boolean;
  /** an agency's row: the seller's store the order is in (its ids are that store's own) */
  store?: string | null;
}

/**
 * Paie › Mois's columns (the owner, 10 Dec 2026): a pay row goes in its job's column — his own confirmations, his team's
 * part (a chef: « Son équipe »), the suivi, the other jobs — or, a monthly line, the salary or a Directeur's share of
 * the profit. The agency's Caisse cuts its costs the same way (agencycaisse.ts).
 */
export type PayPart = 'confirmation' | 'equipe' | 'suivi' | 'autres' | 'salaire' | 'part';
export const PAY_PARTS: readonly PayPart[] = ['confirmation', 'equipe', 'suivi', 'autres', 'salaire', 'part'];
/** (a marketing agency: an Agent sponsor's own ad sets go in the first column, « Ses ad sets », as an agent's own
 *  confirmations do; a Superviseur's team in « Son équipe ») */
export const payPartOf = (r: Pick<PayRow, 'kind' | 'task'>): PayPart =>
  r.kind === 'salary' ? 'salaire' : r.kind === 'profit' ? 'part' : r.task === 'confirmation' || r.task === 'sponsor' ? 'confirmation' : r.task === 'superviseur' ? 'equipe' : r.task === 'suivi' ? 'suivi' : 'autres';

const ITEMS = `(SELECT jsonb_agg(jsonb_build_object('p', i.product_id, 'v', i.variant_id, 'q', i.qty, 'u', i.unit_price, 'n', p.name) ORDER BY i.id)
   FROM order_items i JOIN products p ON p.id = i.product_id WHERE i.order_id = o.id) AS items, o.discount, o.promo_discount, o.orig_discount`;

/** Who held an order until `at` (pay_moves). */
interface Holder {
  at: number;
  agent_id: unknown;
  conf_manager_id: unknown;
}

/** Everything a person earned in [from, to), job by job, under the plans in force at each event. */
export async function payRows(db: Db, personId: number, terms: PayTerm[], from: number, to: number, opts: { profit?: boolean; now?: number } = {}): Promise<PayRow[]> {
  const F = new Date(from).toISOString();
  const T = new Date(to).toISOString();
  const tasks = new Set(terms.map((t) => t.task));
  const agencySpace = SPACE.has(db);
  const servicesOf = async (d: Db) => new Set<number>((await d.query('SELECT id FROM products WHERE is_service')).map((r: any) => num(r.id)));
  let services = await servicesOf(db);
  const names = new Map<number, string>((await db.query('SELECT id, name FROM profiles')).map((r: any) => [num(r.id), String(r.name)]));
  const rows: PayRow[] = [];
  let store: string | null = null;
  /** `perProduct`: the confirmation work (Confirmation, Superviseur) — one line per confirmation, the upsell on the first;
   *  any other job, a saved alert too: one line per order, at its dearest product's price */
  const make = (task: PayTask, term: PayTerm, o: any, event: PayRow['event'], at: string, withBase: boolean, withUpsell: boolean, agentRaw: string | null, agentId: number | null = null, perProduct = withUpsell): PayRow[] => {
    const agent = agentRaw ?? store;
    const s = payOrderShape(o.items, o.orig_items, services, agentDiscount(o));
    const up = withUpsell && (task === 'confirmation' || task === 'superviseur') ? upsellPay(term.config!, s.extras) : 0;
    const out: PayRow[] = [];
    for (const [k, b] of (perProduct && withBase ? s.base : s.base.slice(0, 1)).entries()) {
      const { fee, step } = planFee(term.config!, b.price);
      const br = step !== null && term.config!.method === 'tier' ? (planPriceBrackets(term.config!)[step] ?? null) : null;
      const base = withBase ? fee : 0;
      const u = k === 0 ? up : 0;
      if (!base && !u && !(withBase && term.config!.method !== 'none')) continue;
      out.push({ kind: 'order', task, orderId: num(o.id), ref: String(o.ref), product: b.name, price: b.price, qty: k === 0 ? s.qty : b.qty, ordered: k === 0 ? s.ordered : b.qty, extra: k === 0 && withUpsell ? s.extra : 0, at, event, step, stepFrom: br ? br.from : null, stepTo: br ? br.to : null, base, upsell: u, amount: base + u, agent, agentId, plan: term.name, store });
    }
    return out;
  };
  // a team leader's row names the agent whose work it is. In an agency, the seller's store knows him by its own id: his
  // profile there points to the agency's (agency_profile_id, else his e-mail), as sourcesOf finds him (before 12 Dec 2026
  // the store's id was read as the agency's: a wrong name, or the store's)
  let mails: Map<string, number> | null = null;
  const agentsOf = async (src: Source): Promise<(id: unknown) => number | null> => {
    const known = (id: unknown) => (id === null || id === undefined ? null : num(id));
    if (!src.agency) return known;
    if (!mails) {
      mails = new Map();
      for (const r of await db.query('SELECT id, lower(email) AS email FROM profiles WHERE agency_id IS NULL ORDER BY id')) if (r.email && !mails.has(String(r.email))) mails.set(String(r.email), num(r.id));
    }
    const ours = new Map<number, number>();
    for (const r of await src.db.query('SELECT id, agency_profile_id, lower(email) AS email FROM profiles WHERE agency_id = $1', [src.agency])) {
      const own = r.agency_profile_id !== null && r.agency_profile_id !== undefined ? num(r.agency_profile_id) : r.email ? (mails.get(String(r.email)) ?? null) : null;
      if (own !== null) ours.set(num(r.id), own);
    }
    return (id) => {
      const x = known(id);
      return x === null ? null : (ours.get(x) ?? null);
    };
  };
  const push = (...a: Parameters<typeof make>) => {
    rows.push(...make(...a));
  };
  // Deliveries taken back (pay_takebacks, written when an order stops being « Livrée »: migrations/141): a delivery
  // this person was already paid for, by a pay made before it stopped, comes back as a minus line when it stopped (the
  // owner, 27 Nov 2026: « Take it from next pay »). Not paid yet: nothing (the order just left the pay). Its pay
  // cancelled since: nothing either (that period is paid again without it).
  let pays: { from: number; to: number; at: number }[] | null = null;
  /** when the pay of the period holding `t` was made (null: not made yet) */
  const paidAt = async (t: number) => {
    pays ??= (await db.query(`SELECT period_from, period_to, paid_at FROM pay_payments WHERE profile_id = $1 AND kind = 'pay' AND status <> 'cancelled'`, [personId])).map((r: any) => ({
      from: Date.parse(iso(r.period_from)),
      to: Date.parse(iso(r.period_to)),
      at: Date.parse(iso(r.paid_at)),
    }));
    const at = pays.filter((p) => p.from <= t && t < p.to).map((p) => p.at);
    return at.length ? Math.min(...at) : null;
  };
  const paidBefore = async (delivered: number, stopped: number) => {
    const at = await paidAt(delivered);
    return at !== null && at <= stopped;
  };
  const minus = (r: PayRow, at: string, was: string): PayRow => ({ ...r, kind: 'correction', at, was, base: -r.base, upsell: -r.upsell, amount: -r.amount, extra: 0 });
  /** `planAt`: the day whose plan had paid it (planDay, then termFor — as its delivery was paid), when not its delivery day */
  const takeBack = async (task: PayTask, o: any, withUpsell: boolean, agent: string | null, agentId: number | null = null, planAt?: number) => {
    const was = iso(o.was);
    const at = termAt(terms, task, Date.parse(was));
    const p = planAt === undefined ? (at ? { term: at, first: false } : null) : termFor(terms, task, planAt, Date.parse(was));
    if (!p) return;
    const tm = p.term;
    const base = tm.config!.trigger === 'delivered' || p.first;
    if (!base && !withUpsell) return;
    const r = make(task, tm, o, 'delivered', was, base, withUpsell, agent, agentId);
    if (!r.length || !(await paidBefore(Date.parse(was), Date.parse(iso(o.stopped_at))))) return;
    for (const x of r) if (x.amount > 0) rows.push(minus(x, iso(o.stopped_at), was));
  };

  // confirmation (his own orders) and the agent manager (the Superviseur plan): at delivery, or at confirmation for such
  // a plan. The Superviseur (the owner, 11 Dec 2026: « he get paid on all orders that he is agent manager on it on
  // superviseur plan », « Both plans »): from MANAGER_BOX_FROM the orders in his agent manager box — or in the box of a
  // chef under him (a Manager is paid on the whole tree, 8 Dec 2026) — his own work included; an order with an empty box
  // that he did himself is his (he holds it as its chef). Before that moment: his team's orders, as they were paid then.
  // A delivery: the plan, and that rule, of the day it was confirmed (planDay, choice 2 of 11 Dec 2026).
  const BOX = Date.parse(MANAGER_BOX_FROM);
  // (a marketing agency pays no order: its people's ad sets, below — mkpay.ts)
  const sources = mkSpace(db) ? [] : agencySpace ? await sourcesOf(db, personId, tasks.has('directeur') || tasks.has('superviseur')) : [{ db, ids: [personId], agency: null, store: null } as Source];
  for (const src of sources) {
  services = src.db === db ? services : await servicesOf(src.db);
  store = src.store;
  const agentOf = tasks.has('superviseur') ? await agentsOf(src) : () => null;
  const nameOf = (id: number | null) => (id === null ? null : (names.get(id) ?? null));
  for (const task of ['confirmation', 'superviseur'] as const) {
    if (!tasks.has(task) || (task === 'confirmation' && !src.ids.length)) continue;
    // an agency's Superviseur: in this seller's store (9 Dec 2026; before, only his salary). `who`: his team, never
    // himself (teamUnder, the rule before MANAGER_BOX_FROM); `boxes`: his accounts here and the chefs under him
    const sup = task === 'superviseur';
    const who = sup ? await teamIn(src, await teamUnder(db, personId)) : src.ids;
    const self = sup ? src.ids : [];
    const boxes = sup ? [...new Set([...src.ids, ...who])] : [];
    if (!who.length && !boxes.length) continue;
    /** the order pays him for an event at `at` (his Confirmation plan: every order he confirmed) */
    const his = (o: any, at: number) =>
      !sup ? o.agent_id != null && src.ids.includes(num(o.agent_id)) : (at >= BOX ? (o.conf_manager_id == null ? self.includes(num(o.agent_id)) : boxes.includes(num(o.conf_manager_id))) : who.includes(num(o.agent_id)));
    // Orders given to someone else once confirmed (pay_moves; the owner, 22 Dec 2026: « Take it back from A, pay B »).
    // A period's pay goes to whoever held the order when it was made; each move after it is a line on its own day: a
    // minus for the one who had it, a plus for the one who has it. A period not paid yet: just the one who holds it now.
    const moves = new Map<number, Holder[]>();
    for (const m of await src.db.query(`SELECT order_id, at, from_id AS agent_id, from_manager AS conf_manager_id FROM pay_moves WHERE at >= $1 ORDER BY at, id`, [F])) {
      const list = moves.get(num(m.order_id)) ?? [];
      list.push({ at: Date.parse(iso(m.at)), agent_id: m.agent_id, conf_manager_id: m.conf_manager_id });
      moves.set(num(m.order_id), list);
    }
    /** who held the order at `t` (null: now) */
    const holder = (o: any, t: number | null): any => {
      const next = t === null ? undefined : moves.get(num(o.id))?.find((m) => m.at > t);
      return next ? { ...o, agent_id: next.agent_id, conf_manager_id: next.conf_manager_id } : o;
    };
    /** one event's lines: its own at `at`, then its moves until `until`. `own`: the event still stands (a delivery taken
     *  back is not one: only its moves count) */
    const pay = async (o: any, at: number, day: number, until: number, own: boolean, lines: (agent: string | null, agentId: number | null) => PayRow[]) => {
      const of = (h: any) => {
        const id = sup ? agentOf(h.agent_id) : null;
        return lines(nameOf(id), id);
      };
      const paid = await paidAt(at);
      const first = holder(o, paid);
      if (own && at >= from && at < to && his(first, day)) rows.push(...of(first));
      if (paid === null) return;
      for (const m of moves.get(num(o.id)) ?? []) {
        if (m.at <= Math.max(paid, at) || m.at >= until || m.at < from || m.at >= to) continue;
        const was = { ...o, agent_id: m.agent_id, conf_manager_id: m.conf_manager_id };
        const now = holder(o, m.at);
        const had = his(was, day);
        if (had === his(now, day)) continue;
        const when = new Date(m.at).toISOString();
        for (const r of of(had ? was : now)) if (r.amount > 0) rows.push(had ? { ...minus(r, when, r.at), moved: true } : { ...r, at: when, was: r.at, moved: true });
      }
    };
    const moved = [...moves.keys()];
    const os = await src.db.query(
      `SELECT o.id, o.ref, o.agent_id, o.conf_manager_id, o.confirmed_at, o.delivered_at, o.follow_status, o.orig_items, o.upsell_value, ${ITEMS}
         FROM sales o
        WHERE (o.agent_id = ANY($1::bigint[]) OR o.conf_manager_id = ANY($6::bigint[]) OR o.id = ANY($7::bigint[])) AND ($5::bigint IS NULL OR o.conf_agency_id = $5) AND NOT o.no_conf_pay
          AND ((o.follow_status = ANY($4) AND o.delivered_at >= $2 AND o.delivered_at < $3) OR (o.confirmed_at >= $2 AND o.confirmed_at < $3) OR o.id = ANY($7::bigint[]))`,
      [[...who, ...self], F, T, PAID, src.agency, boxes, moved],
    );
    for (const o of os) {
      const del = o.delivered_at && PAID.includes(o.follow_status) ? Date.parse(iso(o.delivered_at)) : null;
      const conf = o.confirmed_at ? Date.parse(iso(o.confirmed_at)) : null;
      if (del !== null) {
        const day = planDay(conf, del);
        // (no plan of his that day, confirmed before his first plan: his first plan, the whole of it — termFor)
        const p = termFor(terms, task, day, del);
        if (p) await pay(o, del, day, Infinity, true, (agent, agentId) => make(task, p.term, o, 'delivered', iso(o.delivered_at), p.term.config!.trigger === 'delivered' || p.first, true, agent, agentId));
      }
      if (conf !== null) {
        const tm = termAt(terms, task, conf);
        if (tm && tm.config!.trigger === 'confirmed') await pay(o, conf, conf, Infinity, true, (agent, agentId) => make(task, tm, o, 'confirmed', iso(o.confirmed_at), true, false, agent, agentId, true));
      }
    }
    // (its delivery paid the confirmation, or only the upsell for a plan paid at confirmation; the Superviseur: by the
    // rule of the day whose plan paid it, planDay)
    const back = await src.db.query(
      `SELECT m.delivered_at AS was, m.at AS stopped_at, o.id, o.ref, o.agent_id, o.conf_manager_id, o.confirmed_at, o.orig_items, o.upsell_value, ${ITEMS}
         FROM pay_takebacks m JOIN sales o ON o.id = m.order_id
        WHERE (o.agent_id = ANY($1::bigint[]) OR o.conf_manager_id = ANY($5::bigint[]) OR o.id = ANY($6::bigint[])) AND ($4::bigint IS NULL OR o.conf_agency_id = $4) AND NOT o.no_conf_pay AND m.at >= $2 AND m.at < $3`,
      [[...who, ...self], F, T, src.agency, boxes, moved],
    );
    for (const o of back) {
      const was = Date.parse(iso(o.was));
      const stopped = Date.parse(iso(o.stopped_at));
      const day = planDay(o.confirmed_at ? Date.parse(iso(o.confirmed_at)) : null, was);
      const p = termFor(terms, task, day, was);
      if (p) await pay(o, was, day, stopped, false, (agent, agentId) => make(task, p.term, o, 'delivered', iso(o.was), p.term.config!.trigger === 'delivered' || p.first, true, agent, agentId));
      // whoever held it when it stopped gives it back
      const h = holder(o, stopped);
      if (!his(h, day)) continue;
      const agentId = sup ? agentOf(h.agent_id) : null;
      await takeBack(task, h, true, nameOf(agentId), agentId, day);
    }
    if (!sup) continue;
    // and the saved alerts (« Relivrer » on its last alert, or a swap), once per order — one counted above, never twice
    // (the owner, 10 Dec 2026, choice 1: « once per delivered order his team confirmed or saved »): from
    // MANAGER_BOX_FROM those in his Suivi box (or saved by himself with nobody in it), before it those one of his team
    // saved. Paid at delivery (the plan of its delivery day: Suivi work), without upsell (an upsell is the confirmation's).
    // « Counted above »: the confirmation part pays him for it — its rule on its planDay, and a Superviseur plan for it
    // (termFor); when it does not (his plan was taken away that day), a save under his plan pays it.
    const confPays = (o: any, delivered: number) => {
      if ((src.agency !== null && num(o.conf_agency_id) !== src.agency) || o.no_conf_pay === true) return false;
      const day = planDay(o.confirmed_at ? Date.parse(iso(o.confirmed_at)) : null, delivered);
      return his(o, day) && !!termFor(terms, 'superviseur', day, delivered);
    };
    const saved = await src.db.query(
      `SELECT o.id, o.ref, o.delivered_at, o.orig_items, o.agent_id, o.conf_manager_id, o.confirmed_at, o.conf_agency_id, o.no_conf_pay, ${saverSql('o')} AS saver, ${ITEMS}
         FROM sales o
        WHERE o.follow_status = ANY($4) AND o.delivered_at >= $2 AND o.delivered_at < $3 AND o.delivered_at >= $5::timestamptz
          AND ($6::bigint IS NULL OR o.follow_agency_id = $6) AND ${savedSql('o')}
          AND (CASE WHEN o.delivered_at >= $9::timestamptz
                 THEN (CASE WHEN o.follow_manager_id IS NULL THEN ${saverSql('o')} = ANY($7::bigint[]) ELSE o.follow_manager_id = ANY($8::bigint[]) END)
                 ELSE ${saverSql('o')} = ANY($1::bigint[]) END)`,
      [who, F, T, PAID, ALERT_PAY_FROM, src.agency, self, boxes, MANAGER_BOX_FROM],
    );
    for (const o of saved) {
      const at = Date.parse(iso(o.delivered_at));
      if (confPays(o, at)) continue;
      const tm = termAt(terms, 'superviseur', at);
      const saverId = agentOf(o.saver);
      if (tm && tm.config!.trigger === 'delivered') push('superviseur', tm, o, 'delivered', iso(o.delivered_at), true, false, nameOf(saverId), saverId);
    }
    const savedBack = await src.db.query(
      `SELECT m.delivered_at AS was, m.at AS stopped_at, m.suivi_by AS saver, o.id, o.ref, o.orig_items, o.agent_id, o.conf_manager_id, o.confirmed_at, o.conf_agency_id, o.no_conf_pay, ${ITEMS}
         FROM pay_takebacks m JOIN sales o ON o.id = m.order_id
        WHERE m.at >= $2 AND m.at < $3 AND m.delivered_at >= $4::timestamptz AND ${savedSql('o')}
          AND ($5::bigint IS NULL OR o.follow_agency_id = $5)
          AND (CASE WHEN m.delivered_at >= $8::timestamptz
                 THEN (CASE WHEN o.follow_manager_id IS NULL THEN m.suivi_by = ANY($6::bigint[]) ELSE o.follow_manager_id = ANY($7::bigint[]) END)
                 ELSE m.suivi_by = ANY($1::bigint[]) END)`,
      [who, F, T, ALERT_PAY_FROM, src.agency, self, boxes, MANAGER_BOX_FROM],
    );
    for (const o of savedBack) {
      if (confPays(o, Date.parse(iso(o.was)))) continue;
      const saverId = agentOf(o.saver);
      await takeBack('superviseur', o, false, nameOf(saverId), saverId);
    }
  }
  // an agency's Directeur (every seller's store) and Client manager (his client's store): each delivered order the
  // agency confirmed or followed there (the owner, 9 Dec 2026: the plan's kind and amounts are the admin's choice)
  for (const task of ['directeur', 'client_manager'] as const) {
    if (!tasks.has(task) || !src.agency || (task === 'client_manager' && !src.ids.length)) continue;
    const os = await src.db.query(
      `SELECT o.id, o.ref, o.delivered_at, o.orig_items, ${ITEMS} FROM sales o
        WHERE o.follow_status = ANY($4) AND o.delivered_at >= $2 AND o.delivered_at < $3 AND ${AGENCY_ORDER} AND $1::bigint[] IS NOT NULL`,
      [src.ids, F, T, PAID, src.agency],
    );
    for (const o of os) {
      const tm = termAt(terms, task, Date.parse(iso(o.delivered_at)));
      if (tm && tm.config!.trigger === 'delivered') push(task, tm, o, 'delivered', iso(o.delivered_at), true, false, null);
    }
    const back = await src.db.query(
      `SELECT m.delivered_at AS was, m.at AS stopped_at, o.id, o.ref, o.orig_items, ${ITEMS}
         FROM pay_takebacks m JOIN sales o ON o.id = m.order_id
        WHERE m.at >= $2 AND m.at < $3 AND ${AGENCY_ORDER.replace(/\$5/g, '$4')} AND $1::bigint[] IS NOT NULL`,
      [src.ids, F, T, src.agency],
    );
    for (const o of back) await takeBack(task, o, false, null);
  }
  // an agency's SAV and réclamation agents: each « Commande sauvée » they saved (alerttouch.ts: « Relivrer » on its last
  // alert, or a swap), paid when delivered — the same rule as the suivi's saved alerts; one saver per parcel
  for (const task of ['sav', 'reclamation'] as const) {
    if (!tasks.has(task) || !src.ids.length) continue;
    const os = await src.db.query(
      `SELECT o.id, o.ref, o.delivered_at, o.orig_items, ${ITEMS} FROM sales o
        WHERE o.follow_status = ANY($4) AND o.delivered_at >= $2 AND o.delivered_at < $3 AND o.delivered_at >= $5::timestamptz
          AND ($6::bigint IS NULL OR o.conf_agency_id = $6 OR o.follow_agency_id = $6)
          AND ${savedSql('o')} AND ${saverSql('o')} = ANY($1)`,
      [src.ids, F, T, PAID, ALERT_PAY_FROM, src.agency],
    );
    for (const o of os) {
      const tm = termAt(terms, task, Date.parse(iso(o.delivered_at)));
      if (tm && tm.config!.trigger === 'delivered') push(task, tm, o, 'delivered', iso(o.delivered_at), true, false, null);
    }
    const back = await src.db.query(
      `SELECT m.delivered_at AS was, m.at AS stopped_at, o.id, o.ref, o.orig_items, ${ITEMS}
         FROM pay_takebacks m JOIN sales o ON o.id = m.order_id
        WHERE m.suivi_by = ANY($1) AND m.at >= $2 AND m.at < $3 AND m.delivered_at >= $4::timestamptz AND ${savedSql('o')}
          AND ($5::bigint IS NULL OR o.conf_agency_id = $5 OR o.follow_agency_id = $5)`,
      [src.ids, F, T, ALERT_PAY_FROM, src.agency],
    );
    for (const o of back) await takeBack(task, o, false, null);
  }
  // suivi: the parcels he followed that were delivered (no follow-up agent: whoever set « Livré »). A parcel that was an
  // alert (delivered from ALERT_PAY_FROM): paid only when a suivi agent sent its last alert back on the road with
  // « Relivrer », to the person who pressed it; an alert kept « En cours » (calls, a réclamation) or nobody touched pays
  // nobody (the owner, 26 Nov 2026: « paid only if he acts and sends it back to delivery, then delivered »). A parcel a
  // swap gave to this order (another customer's, saved from going back) pays the one who made the swap — a « Commande
  // sauvée » too (the owner, 30 Nov 2026: « yes, always by delivered »)
  if (tasks.has('suivi')) {
    const os = await src.db.query(
      `SELECT o.id, o.ref, o.delivered_at, o.orig_items, ${ITEMS}
         FROM sales o
        WHERE o.follow_status = ANY($4) AND o.delivered_at >= $2 AND o.delivered_at < $3 AND ($5::bigint IS NULL OR o.follow_agency_id = $5)
          AND (CASE WHEN o.delivered_at >= $6::timestamptz AND (${hadAlertSql('o')} OR ${swappedInSql('o')}) THEN ${saverSql('o')} = ANY($1)
                    ELSE (o.follow_agent_id = ANY($1) OR (o.follow_agent_id IS NULL AND (SELECT e.user_id FROM order_events e WHERE e.order_id = o.id AND e.kind = 'follow_status' AND e.to_value = 'delivered' ORDER BY e.at DESC LIMIT 1) = ANY($1))) END)`,
      [src.ids, F, T, PAID, src.agency, ALERT_PAY_FROM],
    );
    for (const o of os) {
      const at = Date.parse(iso(o.delivered_at));
      const tm = termAt(terms, 'suivi', at);
      if (tm && tm.config!.trigger === 'delivered') push('suivi', tm, o, 'delivered', iso(o.delivered_at), true, false, null);
    }
    // (the one its delivery paid, as said when it stopped: suivi_by)
    const back = await src.db.query(
      `SELECT m.delivered_at AS was, m.at AS stopped_at, o.id, o.ref, o.orig_items, ${ITEMS}
         FROM pay_takebacks m JOIN sales o ON o.id = m.order_id
        WHERE m.suivi_by = ANY($1) AND ($4::bigint IS NULL OR o.follow_agency_id = $4) AND m.at >= $2 AND m.at < $3`,
      [src.ids, F, T, src.agency],
    );
    for (const o of back) await takeBack('suivi', o, false, null);
  }
  }
  store = null;
  services = await servicesOf(db);
  // dépôt: each order he prepared first (preparing it again pays nobody)
  if (tasks.has('depot') && !agencySpace) {
    const os = await db.query(
      `SELECT o.id, o.ref, o.orig_items, f.at AS prepared_at, ${ITEMS}
         FROM (SELECT DISTINCT ON (e.order_id) e.order_id, e.user_id, e.at FROM order_events e
                WHERE e.kind = 'follow_status' AND e.to_value = 'prepared' AND e.user_id IS NOT NULL
                  AND e.order_id IN (SELECT order_id FROM order_events WHERE kind = 'follow_status' AND to_value = 'prepared' AND at >= $2 AND at < $3)
                ORDER BY e.order_id, e.at, e.id) f
         JOIN orders o ON o.id = f.order_id
        WHERE f.user_id = $1 AND f.at >= $2 AND f.at < $3`,
      [personId, F, T],
    );
    for (const o of os) {
      const at = Date.parse(iso(o.prepared_at));
      const tm = termAt(terms, 'depot', at);
      if (tm && tm.config!.trigger === 'prepared') push('depot', tm, o, 'prepared', iso(o.prepared_at), true, false, null);
    }
  }
  // a marketing agency: its people's ad sets in each seller's store — each one judged « réussi », the bonus after N of
  // them in a month, the % of the month's net profit (mkpay.ts; the owner's choices of 17 Dec 2026)
  if (mkSpace(db)) rows.push(...(await mkPayRows(db, personId, terms, from, to, opts.now ?? Date.now())));
  // a monthly salary: once a month, in the period holding the 1st of the month. Someone turned off earns none for a month
  // that starts while he is away (Paie step 1, 11 Dec 2026: an agent turned off still counted a salary in December; back at
  // work later, the months he was away never come back: pay_away)
  const away = (await db.query('SELECT from_at, to_at FROM pay_away WHERE profile_id = $1', [personId])).map((r: any) => ({ from: Date.parse(iso(r.from_at)), to: r.to_at ? Date.parse(iso(r.to_at)) : Infinity }));
  for (const task of PAY_TASKS) {
    if (!tasks.has(task)) continue;
    for (let m = payMonthStart(from); m < to; m = payMonthStart(m + 32 * 86_400_000)) {
      if (m < from) continue;
      if (away.some((a) => m >= a.from && m < a.to)) continue;
      const tm = termAt(terms, task, m);
      if (tm && tm.config!.monthly > 0)
        rows.push({ kind: 'salary', task, orderId: null, ref: null, product: '', price: 0, qty: 0, ordered: 0, extra: 0, at: new Date(m).toISOString(), event: 'month', step: null, base: Math.round(tm.config!.monthly), upsell: 0, amount: Math.round(tm.config!.monthly), agent: null, plan: tm.name });
    }
  }
  // an agency Directeur's share of a month's net profit, at the end of that month once it is over (agencyprofit.ts ›
  // shareLineAt; `now`: the caller's clock); never when the net profit itself is being counted (`profit: false`: the
  // team's pay, his salary in it, not his share)
  if (opts.profit !== false && tasks.has('directeur') && SPACE.has(db)) rows.push(...(await profitRows(db, personId, terms, from, to, opts.now ?? Date.now())));
  return rows.sort((a, b) => b.at.localeCompare(a.at));
}

/** A confirmed order given to another agent or agent manager: who held it before, for the pay above (`pay_moves`). Not
 *  confirmed yet: nothing (nobody can have been paid for it). */
export async function movePaid(db: Db, orderId: number, from: { agent: number | null; manager: number | null }, to: { agent: number | null; manager: number | null }, by: number | null) {
  if (from.agent === to.agent && from.manager === to.manager) return;
  await db.query(
    `INSERT INTO pay_moves (order_id, from_id, from_manager, to_id, to_manager, moved_by)
     SELECT o.id, $2::bigint, $3::bigint, $4::bigint, $5::bigint, $6::bigint FROM orders o WHERE o.id = $1 AND o.confirmed_at IS NOT NULL`,
    [orderId, from.agent, from.manager, to.agent, to.manager, by],
  );
}

/** An order stops being « Livrée » (orders.setFollow, undo): its delivery is written in pay_takebacks for the pay above
 *  (who was paid its suivi is said now, while its history still says it). Call it before the order changes. */
export async function takeBackDelivery(db: Db, orderId: number, at?: string) {
  await db.query(
    `INSERT INTO pay_takebacks (order_id, delivered_at, suivi_by, at)
     SELECT o.id, o.delivered_at,
            CASE WHEN o.delivered_at >= $2::timestamptz AND (${hadAlertSql('o')} OR ${swappedInSql('o')}) THEN ${saverSql('o')}
                 ELSE coalesce(o.follow_agent_id, (SELECT e.user_id FROM order_events e WHERE e.order_id = o.id AND e.kind = 'follow_status' AND e.to_value = 'delivered' ORDER BY e.at DESC LIMIT 1)) END,
            coalesce($4::timestamptz, now())
       FROM orders o WHERE o.id = $1 AND o.delivered_at IS NOT NULL AND o.follow_status = ANY($3)`,
    [orderId, ALERT_PAY_FROM, PAID, at ?? null],
  );
}

// ---------------------------------------------------------------- one person's money
type PayPayment = {
  id: number;
  kind: 'pay' | 'acompte';
  from: string | null;
  to: string | null;
  amount: number;
  caisse: string;
  caisseName: string | null;
  paidAt: string;
  paidBy: string | null;
  status: 'paid' | 'received' | 'not_received' | 'cancelled';
  answeredAt: string | null;
  note: string | null;
};

async function paymentsOf(db: Db, personId: number, limit = 200): Promise<PayPayment[]> {
  const rows = await db.query(
    `SELECT p.*, u.name AS paid_by_name FROM pay_payments p LEFT JOIN profiles u ON u.id = p.paid_by WHERE p.profile_id = $1 ORDER BY p.paid_at DESC, p.id DESC LIMIT $2`,
    [personId, limit],
  );
  const out: PayPayment[] = [];
  for (const r of rows)
    out.push({
      id: num(r.id),
      kind: r.kind,
      from: r.period_from ? iso(r.period_from) : null,
      to: r.period_to ? iso(r.period_to) : null,
      amount: num(r.amount),
      caisse: String(r.caisse),
      caisseName: await caisseLabelOf(db, String(r.caisse)),
      paidAt: iso(r.paid_at),
      paidBy: (r.paid_by_name as string | null) ?? null,
      status: r.status,
      answeredAt: r.answered_at ? iso(r.answered_at) : null,
      note: (r.note as string | null) ?? null,
    });
  return out;
}

export interface PayPeriodSum {
  from: string;
  to: string;
  /** when its pay is ready (payReadyAt): a monthly pay, on its day of the month after */
  readyAt: string;
  /** what the period earned, minus the deliveries taken back (`back`) */
  earned: number;
  acomptes: number;
  net: number;
  orders: number;
  upsells: number;
  /** deliveries paid before that stopped being « Livrée » in this period, taken back (a positive amount) */
  back: number;
}

const sumRows = (rows: PayRow[], from: number, to: number) => {
  const r = rows.filter((x) => {
    const t = Date.parse(x.at);
    return t >= from && t < to;
  });
  return {
    earned: r.reduce((s, x) => s + x.amount, 0),
    // (an order of two different products has two confirmation lines: still one order)
    orders: new Set(r.filter((x) => x.kind === 'order').map((x) => `${x.task}:${x.store ?? ''}#${x.orderId}`)).size,
    upsells: r.reduce((s, x) => s + x.extra, 0),
    back: r.filter((x) => x.kind === 'correction').reduce((s, x) => s - x.amount, 0),
  };
};

/** Where a person's money stands: ready (closed, not paid), the open period, what is coming, acomptes, payments. */
export async function payLedger(db: Db, personId: number, now: number, override?: PayTerm[]) {
  const cal = await payCalendarOf(db);
  // `override`: the plans as they would be after a change not saved yet (a plan's new prices: the money shown first)
  const terms = override ?? (await termsOf(db, [personId])).get(personId) ?? [];
  const payments = await paymentsOf(db, personId);
  const live = payments.filter((p) => p.status !== 'cancelled');
  const current = payPeriodAt(cal, now);
  const openReadyAt = new Date(payReadyAt(cal, current)).toISOString();
  if (!terms.length) {
    return { cal, terms, start: null as string | null, paidUntil: null as string | null, ready: { periods: [] as PayPeriodSum[], total: 0 }, due: null as PayPeriodSum | null, open: { from: new Date(current.from).toISOString(), to: new Date(current.to).toISOString(), readyAt: openReadyAt, earned: 0, acomptes: 0, net: 0, orders: 0, upsells: 0, back: 0 }, owed: 0, rows: [] as PayRow[], payments };
  }
  const start = Math.min(...terms.map((t) => t.at));
  const pays = live.filter((p) => p.kind === 'pay');
  const paidUntil = Math.max(start, ...pays.map((p) => Date.parse(p.to!)));
  const rows = await payRows(db, personId, terms, paidUntil, current.to, { now });
  const acomptes = live.filter((p) => p.kind === 'acompte' && Date.parse(p.paidAt) >= paidUntil);
  const acompteIn = (a: number, b: number) => acomptes.filter((p) => Date.parse(p.paidAt) >= a && Date.parse(p.paidAt) < b).reduce((s, p) => s + p.amount, 0);
  // closed periods: ready once their pay day came; the month just over waits for its day (`due`) and is never paid
  // before it (the owner, 12 Dec 2026: « on the 8th whats ready is last month the 1 - 7 does not count its not ready »)
  const periods: PayPeriodSum[] = [];
  let due: PayPeriodSum | null = null;
  for (const p of payPeriods(cal, paidUntil, now)) {
    const from = Math.max(p.from, paidUntil);
    if (p.to > now || from >= p.to) continue;
    const s = sumRows(rows, from, p.to);
    const a = acompteIn(from, p.to);
    const readyAt = payReadyAt(cal, p);
    const sum: PayPeriodSum = { from: new Date(from).toISOString(), to: new Date(p.to).toISOString(), readyAt: new Date(readyAt).toISOString(), earned: s.earned, acomptes: a, net: s.earned - a, orders: s.orders, upsells: s.upsells, back: s.back };
    if (readyAt > now) due = sum;
    else periods.push(sum);
  }
  const readyTotal = periods.reduce((s, p) => s + p.net, 0);
  // more acomptes than pay: what is missing is taken from the next money, the month waiting, then the open period
  if (due) due.net += Math.min(0, readyTotal);
  const carry = due ? Math.min(0, due.net) : Math.min(0, readyTotal);
  const oFrom = Math.max(current.from, paidUntil);
  const os = sumRows(rows, oFrom, current.to);
  const oa = acompteIn(oFrom, current.to);
  const open = { from: new Date(oFrom).toISOString(), to: new Date(current.to).toISOString(), readyAt: openReadyAt, earned: os.earned, acomptes: oa, net: os.earned - oa + carry, orders: os.orders, upsells: os.upsells, back: os.back };
  return {
    cal,
    terms,
    start: new Date(start).toISOString(),
    paidUntil: new Date(paidUntil).toISOString(),
    ready: { periods, total: readyTotal },
    due,
    open,
    owed: Math.max(0, readyTotal) + Math.max(0, due?.net ?? 0) + Math.max(0, open.net),
    rows,
    payments,
  };
}

/** The money of the closed periods not paid: ready, plus the month waiting for its pay day (its net carries a minus). */
const closedTotal = (l: { ready: { total: number }; due: PayPeriodSum | null }) => (l.due ? Math.max(0, l.ready.total) + l.due.net : l.ready.total);

/** Orders still on their way that will pay this person when delivered (an estimate: the Confirmation and Superviseur
 *  plans of the day each was confirmed, planDay; the suivi under today's plan). */
async function coming(db: Db, personId: number, terms: PayTerm[], now: number) {
  const out = { count: 0, amount: 0 };
  // (a marketing agency pays no order: nothing on the road)
  if (mkSpace(db)) return out;
  const road = `(o.follow_status IS NULL OR o.follow_status IN ('to_prepare','prepared','shipped','out_for_delivery','failed','alert','in_exchange'))`;
  for (const src of await sourcesOf(db, personId, !!termAt(terms, 'directeur', now) || terms.some((x) => x.task === 'superviseur'))) {
  const services = new Set<number>((await src.db.query('SELECT id FROM products WHERE is_service')).map((r: any) => num(r.id)));
  for (const task of ['confirmation', 'superviseur', 'suivi'] as const) {
    if (!terms.some((x) => x.task === task) || (task !== 'superviseur' && !src.ids.length)) continue;
    const os =
      task === 'suivi'
        ? await src.db.query(`SELECT o.id, o.orig_items, ${ITEMS} FROM sales o WHERE o.follow_agent_id = ANY($1) AND ($2::bigint IS NULL OR o.follow_agency_id = $2) AND o.conf_status = 'confirmed' AND ${road}`, [src.ids, src.agency])
        : task === 'confirmation'
          ? await src.db.query(`SELECT o.id, o.orig_items, o.confirmed_at, ${ITEMS} FROM sales o WHERE o.agent_id = ANY($1) AND ($2::bigint IS NULL OR o.conf_agency_id = $2) AND o.conf_status = 'confirmed' AND NOT o.no_conf_pay AND ${road}`, [src.ids, src.agency])
          : // the agent manager: the orders in his box or a chef's under him (an empty box: his own work), as payRows
            await src.db.query(
              `SELECT o.id, o.orig_items, o.confirmed_at, ${ITEMS} FROM sales o
                WHERE (CASE WHEN o.conf_manager_id IS NULL THEN o.agent_id = ANY($1::bigint[]) ELSE o.conf_manager_id = ANY($3::bigint[]) END)
                  AND ($2::bigint IS NULL OR o.conf_agency_id = $2) AND o.conf_status = 'confirmed' AND NOT o.no_conf_pay AND ${road}`,
              [src.ids, src.agency, [...new Set([...src.ids, ...(await teamIn(src, await teamUnder(db, personId)))])]],
            );
    for (const o of os) {
      // (delivered from now on: the plan of its confirmation day, as payRows will pay it)
      const est = Math.max(now, Date.parse(MANAGER_BOX_FROM));
      const p = task === 'suivi' ? (termAt(terms, task, now) ? { term: termAt(terms, task, now)!, first: false } : null) : termFor(terms, task, planDay(o.confirmed_at ? Date.parse(iso(o.confirmed_at)) : null, est), est);
      const tm = p?.term;
      if (!tm || (tm.config!.trigger !== 'delivered' && !p!.first)) continue;
      const s = payOrderShape(o.items, o.orig_items, services);
      out.count++;
      out.amount += (task === 'suivi' ? s.base.slice(0, 1) : s.base).reduce((n, b) => n + planFee(tm.config!, b.price).fee, 0);
    }
  }
  // an agency's Directeur and Client manager: the agency's orders on the road there
  for (const task of ['directeur', 'client_manager'] as const) {
    const tm = termAt(terms, task, now);
    if (!tm || !src.agency || (task === 'client_manager' && !src.ids.length)) continue;
    const os = await src.db.query(`SELECT o.id, o.orig_items, ${ITEMS} FROM sales o WHERE (o.conf_agency_id = $1 OR o.follow_agency_id = $1) AND NOT o.no_conf_pay AND o.conf_status = 'confirmed' AND ${road}`, [src.agency]);
    for (const o of os) {
      out.count++;
      out.amount += planFee(tm.config!, payOrderShape(o.items, o.orig_items, services).price).fee;
    }
  }
  }
  return out;
}

/** How much this person may ask as an acompte right now, and why not when he can't. */
async function acompteRoom(db: Db, personId: number, now: number, open: { net: number }, payments: PayPayment[]) {
  const rule = await payAcompteOf(db);
  const month = payMonthStart(now);
  const taken = payments.filter((p) => p.kind === 'acompte' && p.status !== 'cancelled' && Date.parse(p.paidAt) >= month).reduce((s, p) => s + p.amount, 0);
  const pending = (await db.query(`SELECT id, amount, note, asked_at FROM pay_requests WHERE profile_id = $1 AND status = 'pending'`, [personId]))[0];
  const asked = pending ? num(pending.amount) : 0;
  const room = Math.max(0, Math.min(rule.max - taken - asked, open.net - asked));
  const why = rule.max <= 0 ? 'off' : pending ? 'pending' : payLocalDay(now) < rule.fromDay ? 'day' : room <= 0 ? (rule.max - taken <= 0 ? 'max' : 'earned') : null;
  return {
    max: rule.max,
    fromDay: rule.fromDay,
    taken,
    available: why === 'day' || why === 'off' || why === 'pending' ? 0 : room,
    why,
    pending: pending ? { id: num(pending.id), amount: num(pending.amount), note: (pending.note as string | null) ?? null, askedAt: iso(pending.asked_at) } : null,
  };
}

const termOut = (t: PayTerm) => ({ task: t.task, name: t.name, planId: t.planId, config: t.config!, since: new Date(t.at).toISOString() });

/** The plans in force now, one per job. */
function plansNow(terms: PayTerm[], now: number) {
  return PAY_TASKS.map((task) => termAt(terms, task, now)).filter((t): t is PayTerm => !!t).map(termOut);
}

/**
 * The plans of someone who left that are stopped now: the plan, and the day it stopped (« Partis » › « Changer le jour
 * d’arrêt », the owner, 12 Dec 2026: an agent's plans stopped from 11 Dec still counted his December salary).
 */
function plansStopped(terms: PayTerm[], now: number) {
  const out: { task: PayTask; name: string; since: string }[] = [];
  for (const task of PAY_TASKS) {
    let cur: PayTerm | null = null;
    for (const x of terms) if (x.task === task && x.at <= now && (!cur || x.at > cur.at || (x.at === cur.at && x.id > cur.id))) cur = x;
    if (!cur || cur.config) continue;
    const stop = cur;
    // (terms come in order: the last plan before the stop)
    const plan = terms.filter((x) => x.task === task && !!x.config && (x.at < stop.at || (x.at === stop.at && x.id < stop.id))).pop();
    if (plan) out.push({ task, name: plan.name, since: new Date(stop.at).toISOString() });
  }
  return out;
}

async function admins(db: Db): Promise<number[]> {
  return (await db.query(`SELECT id FROM profiles WHERE active AND 'admin' = ANY(roles)`)).map((r: any) => num(r.id));
}

/** The people paid here (not owners, vendeurs or a partner agency's agents) and the jobs they must have a plan for. */
export async function payPeople(db: Db) {
  const rows = await db.query(`SELECT id, name, roles, created_by FROM profiles WHERE active AND archived_at IS NULL AND agency_id IS NULL ORDER BY name`);
  // an administrator is paid only if he was given a plan (he may have none)
  const withPlan = new Set((await db.query('SELECT DISTINCT profile_id FROM pay_plan_slots')).map((r: any) => num(r.profile_id)));
  const job = await jobsHere(db);
  return rows
    .map((r: any) => ({ id: num(r.id), name: String(r.name), roles: (r.roles ?? []) as string[], createdBy: r.created_by === null || r.created_by === undefined ? null : num(r.created_by) }))
    .map((p: { id: number; name: string; roles: string[]; createdBy: number | null }) => ({ ...p, required: tasksOf(db, p.roles, false, job(p.id, p.roles)), allowed: tasksOf(db, p.roles, true, job(p.id, p.roles)) }))
    .filter((p: { id: number; required: PayTask[] }) => p.required.length > 0 || withPlan.has(p.id));
}

/**
 * People turned off who still have a plan written (Paie step 1, 11 Dec 2026): their last pay may still be owed (paid here),
 * and a plan of theirs may still count (stopped here: an agent turned off still counted a salary in December).
 */
async function payLeavers(db: Db) {
  const rows = await db.query(
    `SELECT p.id, p.name, p.roles, p.archived_at, (SELECT max(a.from_at) FROM pay_away a WHERE a.profile_id = p.id AND a.to_at IS NULL) AS left_at FROM profiles p
      WHERE NOT p.active AND p.agency_id IS NULL
        AND EXISTS (SELECT 1 FROM pay_plan_terms t WHERE t.profile_id = p.id AND t.voided_at IS NULL)
        -- archived too, while something can still be owed to him: a payment he has not confirmed, a plan still in force
        -- (archived before 11 Dec 2026), or days of a plan not paid yet; paid past his last plan, his pay is not worked
        -- out again on every visit
        AND (p.archived_at IS NULL
          OR EXISTS (SELECT 1 FROM pay_payments x WHERE x.profile_id = p.id AND x.status IN ('paid', 'not_received'))
          OR EXISTS (SELECT 1 FROM pay_plan_terms t WHERE t.profile_id = p.id AND t.voided_at IS NULL AND t.plan_id IS NOT NULL
               AND NOT EXISTS (SELECT 1 FROM pay_plan_terms u WHERE u.profile_id = p.id AND u.task = t.task AND u.voided_at IS NULL
                 AND (u.effective_at > t.effective_at OR (u.effective_at = t.effective_at AND u.id > t.id))))
          OR (SELECT max(t.effective_at) FROM pay_plan_terms t WHERE t.profile_id = p.id AND t.voided_at IS NULL)
             > COALESCE((SELECT max(x.period_to) FROM pay_payments x WHERE x.profile_id = p.id AND x.kind = 'pay' AND x.status <> 'cancelled'), '-infinity'::timestamptz))
      ORDER BY p.name`,
  );
  // archived too: what is still owed to him stays in sight until it is paid (« Archiver » stops his plans, 11 Dec 2026)
  return rows.map((r: any) => ({ id: num(r.id), name: String(r.name), roles: (r.roles ?? []) as string[], leftAt: r.left_at ? iso(r.left_at) : null, archived: !!r.archived_at }));
}

/**
 * A person turned off (`active` false: « Désactiver », archived, his account deleted, an old owner) or back at work
 * (true), at `at`: the time he is away is written (pay_away) and no salary counts for a month that starts in it. People
 * turned off before 11 Dec 2026 have none: the day they left is unknown (« Partis » says so).
 */
export async function markAway(db: Db, personId: number, active: boolean, at: number) {
  const when = new Date(at).toISOString();
  if (active) await db.query('UPDATE pay_away SET to_at = $2 WHERE profile_id = $1 AND to_at IS NULL', [personId, when]);
  else await db.query('INSERT INTO pay_away (profile_id, from_at) SELECT $1, $2 WHERE NOT EXISTS (SELECT 1 FROM pay_away WHERE profile_id = $1 AND to_at IS NULL)', [personId, when]);
}

/**
 * Stops every plan in force of these people from `from` (null: now), all or nothing (the owner, 11 Dec 2026, about an agent:
 * « I should be able to delete him », his choice 1: turning someone off or archiving him asks from which day his pay
 * plans stop). A day before someone's first plan counts from that plan. Days already paid never change: one person paid
 * past the day refuses it all, and a past day waits for a pay in progress (pay.pay holds the same mark). `then`: the write
 * that goes with it (turning him off, archiving), done in the same transaction, so both happen or neither. Returns how
 * many plans were stopped. A store without Caisse › Paie: nothing to stop (`then` is still done).
 */
export async function stopAllPlans(ctx: Ctx, ids: number[], from: number | null, then: (db: Db) => Promise<void> = async () => {}): Promise<number> {
  if (!payIsOn(ctx.shop) || !ids.length) {
    await then(ctx.db);
    return 0;
  }
  paySpace(ctx);
  const now = ctx.now();
  if (from !== null && !Number.isFinite(from)) throw bad('Choisissez le jour où ses plans s’arrêtent');
  // « Aujourd’hui » sent by a screen whose clock is a little ahead: now
  if (from !== null && from > now) {
    if (from - now > 3_600_000) throw bad('Choisissez aujourd’hui ou un jour passé');
    from = now;
  }
  const terms = await termsOf(ctx.db, ids);
  const names = new Map<number, string>((await ctx.db.query('SELECT id, name FROM profiles WHERE id = ANY($1)', [ids])).map((r: any) => [num(r.id), String(r.name)]));
  const todo: { id: number; task: PayTask; at: number | null }[] = [];
  const late: string[] = [];
  let earliest = -Infinity;
  for (const id of ids) {
    const list = terms.get(id) ?? [];
    if (!list.length) continue;
    const at = from === null ? null : Math.max(from, Math.min(...list.map((t) => t.at)));
    // every job that still counts from that day, not only those in force now: a plan already stopped on the 5th still
    // counts from the 1st to the 5th, so it is stopped from the 1st too (that later stop is replaced)
    const base = at ?? now;
    const tasks = PAY_TASKS.filter((t) => !!termAt(list, t, base) || list.some((x) => x.task === t && x.at > base && !!x.config));
    if (!tasks.length) continue;
    if (at !== null) {
      const paid = (await ctx.db.query(`SELECT max(period_to) AS t FROM pay_payments WHERE profile_id = $1 AND kind = 'pay' AND status <> 'cancelled'`, [id]))[0]?.t;
      const floor = paid ? Date.parse(iso(paid)) : -Infinity;
      if (at < floor) {
        late.push(names.get(id) ?? String(id));
        earliest = Math.max(earliest, floor);
      }
    }
    for (const task of tasks) todo.push({ id, task, at });
  }
  if (late.length) throw bad(`Déjà payé pour ${late.join(', ')} : choisissez une date à partir du ${dayText(earliest)}`);
  if (!todo.length) {
    await then(ctx.db);
    return 0;
  }
  const by = ctx.session.profile.id;
  const write = () =>
    ctx.db.tx(async (tx) => {
      paySpace({ ...ctx, db: tx });
      for (const t of todo) await assignPayPlan(tx, now, t.id, t.task, null, by, undefined, t.at, 'stop');
      await then(tx);
    });
  if (from === null) {
    await write();
    return todo.length;
  }
  const keys = [...new Set(todo.map((t) => t.id))].sort((a, b) => a - b).map((id) => `pay:${id}`);
  const lock = await takeActionLocks(ctx.db, keys, by);
  if (lock.taken.size < keys.length) {
    await lock.release();
    throw new AppError('conflict', 'Un paiement de cette personne est en cours, réessayez');
  }
  try {
    await write();
  } finally {
    await lock.release();
  }
  return todo.length;
}

/** Whom a pay manager who is not an administrator never sees nor changes: himself and the administrators (pay.board). */
export async function payKeep(ctx: Ctx): Promise<Set<number>> {
  return ctx.session.isAdmin ? new Set<number>() : new Set<number>([ctx.session.profile.id, ...(await admins(ctx.db))]);
}

/** Red alerts for the owners: people without a plan for one of their jobs, payments an agent says he did not get. */
export async function payAlerts(db: Db, now: number) {
  const people = await payPeople(db);
  const terms = await termsOf(db, people.map((p) => p.id));
  // a marketing agency (17 Dec 2026): « sans plan » only once it made its first pay plan (its Paie et tarifs opened), so
  // the marketers already working in Pilotix are not told every morning about a page they never used
  const started = !mkSpace(db) || (await db.query(`SELECT 1 FROM management_payment_plans WHERE kind = 'agent' LIMIT 1`)).length > 0;
  const noPlan = people
    .map((p) => ({ id: p.id, name: p.name, createdBy: p.createdBy, missing: started ? p.required.filter((t) => !termAt(terms.get(p.id) ?? [], t, now)) : [] }))
    .filter((p) => p.missing.length > 0);
  const notReceived = (
    await db.query(`SELECT p.id, p.profile_id, p.amount, p.kind, p.answered_at, u.name FROM pay_payments p JOIN profiles u ON u.id = p.profile_id WHERE p.status = 'not_received' ORDER BY p.answered_at DESC`)
  ).map((r: any) => ({ id: num(r.id), personId: num(r.profile_id), name: String(r.name), amount: num(r.amount), kind: r.kind as 'pay' | 'acompte', at: r.answered_at ? iso(r.answered_at) : null }));
  return { noPlan, notReceived };
}

/**
 * A chef d'équipe's « Son équipe » pay of the open period, per person of his team: the same rows as his pay, so the same
 * numbers as his line in the admin's Caisse (the owner, 12 Dec 2026: « each user see only his team or himself … the mes
 * gain for the others »). Never a team member's own pay. A row whose agent is not known is « unknown » (agentId null).
 */
function teamGains(rows: PayRow[], from: string) {
  const at = Date.parse(from);
  const m = new Map<string, { agentId: number | null; name: string; orders: Set<string>; amount: number; upsell: number }>();
  for (const r of rows) {
    if (Date.parse(r.at) < at || payPartOf(r) !== 'equipe') continue;
    const id = r.agentId ?? null;
    const key = id === null ? 'unknown' : `p${id}`;
    let x = m.get(key);
    if (!x) m.set(key, (x = { agentId: id, name: id === null ? '' : (r.agent ?? ''), orders: new Set(), amount: 0, upsell: 0 }));
    x.amount += r.amount;
    x.upsell += r.upsell;
    // each store numbers its own orders (as Paie); a delivery taken back is not one more order (a marketing agency: each
    // ad set réussi of his team)
    if (r.kind === 'order' && r.orderId !== null) x.orders.add(`${r.store ?? ''}#${r.orderId}`);
    else if (r.kind === 'adset' && r.adsetId) x.orders.add(`ad:${r.store ?? ''}#${r.adsetId}`);
  }
  return [...m.values()]
    .map((x) => ({ agentId: x.agentId, name: x.name, orders: x.orders.size, amount: x.amount, upsell: x.upsell }))
    .filter((x) => x.orders > 0 || x.amount !== 0)
    .sort((a, b) => Number(a.agentId === null) - Number(b.agentId === null) || b.amount - a.amount || a.name.localeCompare(b.name));
}

/** The month before the one holding t (AAAA-MM, Algiers). */
const monthBefore = (t: number) => {
  const d = new Date(t + 3_600_000);
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - 1, 1)).toISOString().slice(0, 7);
};
/** A person's full page (Ma caisse for himself, or the owner looking at him). */
async function personView(ctx: Ctx, personId: number) {
  const now = ctx.now();
  const l = await payLedger(ctx.db, personId, now);
  const room = await acompteRoom(ctx.db, personId, now, l.open, l.payments);
  const requests = (await ctx.db.query(`SELECT r.*, u.name AS decided_by_name FROM pay_requests r LEFT JOIN profiles u ON u.id = r.decided_by WHERE r.profile_id = $1 ORDER BY r.asked_at DESC LIMIT 30`, [personId])).map(
    (r: any) => ({ id: num(r.id), amount: num(r.amount), note: (r.note as string | null) ?? null, status: r.status as string, askedAt: iso(r.asked_at), decidedAt: r.decided_at ? iso(r.decided_at) : null, decidedBy: (r.decided_by_name as string | null) ?? null, reason: (r.reason as string | null) ?? null }),
  );
  const person = (await ctx.db.query('SELECT id, name, roles FROM profiles WHERE id = $1', [personId]))[0];
  const roles = ((person?.roles ?? []) as string[]) ?? [];
  const job = (await jobsHere(ctx.db))(personId, roles);
  return {
    person: { id: personId, name: String(person?.name ?? ''), required: tasksOf(ctx.db, roles, false, job), allowed: tasksOf(ctx.db, roles, true, job) },
    calendar: l.cal,
    plans: plansNow(l.terms, now),
    start: l.start,
    paidUntil: l.paidUntil,
    owed: l.owed,
    ready: l.ready,
    due: l.due,
    open: l.open,
    coming: await coming(ctx.db, personId, l.terms, now),
    acompte: room,
    payments: l.payments.slice(0, 60),
    toConfirm: l.payments.filter((p) => p.status === 'paid' || p.status === 'not_received'),
    requests,
    /** a chef d'équipe: what he earned from each person of his team in the open period (the Caisse is the admin's only) */
    team: teamGains(l.rows, l.open.from),
    /** a marketing agency: his % of his ad sets' profit, this month and the one before (the net so far, the loss carried) */
    mkProfit: mkSpace(ctx.db) ? (await mkShares(ctx.db, personId, l.terms, now)).filter((s) => s.month >= monthBefore(now)) : [],
    /** the open period's orders (newest first) */
    rows: l.rows.filter((r) => Date.parse(r.at) >= Date.parse(l.open.from)).slice(0, 300),
  };
}

// ---------------------------------------------------------------- giving plans
/**
 * Gives (or takes away: null) this person's plan for one job. His first plan for it counts from the start of the pay
 * period not paid yet; a change counts from now, or from `from` — a day he chose in the time not paid yet (the owner,
 * 10 Dec 2026: « when we change it app ask if it counts last month with that or we use the old plan for past month did
 * not pay », his design 5 « Date au choix »). Days already paid never change: their pay was counted and handed over.
 * The plans given for that job from that day on are replaced: kept written (voided_at), never counted again.
 */
export async function assignPayPlan(db: Db, now: number, personId: number, task: PayTask, planId: number | null, by: number | null, job?: string | null, from?: number | null, reason?: string) {
  const target = (await db.query('SELECT id, roles, active, agency_id FROM profiles WHERE id = $1', [personId]))[0];
  // someone turned off may still be owed his last pay, and a plan of his may still count (an agent's salary, 11 Dec 2026):
  // a plan of his can be stopped (« Aucun plan »), never given
  if (!target || target.agency_id || (!target.active && planId !== null)) throw notFound('Choisissez une personne active de votre équipe');
  // the job the person is being saved with (Utilisateurs), else the one saved
  if (planId !== null && !tasksOf(db, target.roles ?? [], true, job || (await jobsHere(db))(personId, target.roles ?? [])).includes(task)) throw bad('Cette personne ne fait pas ce travail : donnez-lui d’abord le rôle dans Utilisateurs');
  const plan = planId === null ? null : (await db.query(`SELECT * FROM management_payment_plans WHERE id = $1 AND kind = 'agent' AND active`, [planId]))[0];
  if (planId !== null && !plan) throw bad('Plan introuvable ou archivé');
  const config = plan ? (json(plan.configuration) as ManagementPlanConfig) : null;
  if (config && agentPlanTask(config) !== task) throw bad('Ce plan est fait pour un autre travail');
  const before = (await db.query('SELECT 1 FROM pay_plan_terms WHERE profile_id = $1 AND task = $2 LIMIT 1', [personId, task])).length > 0;
  const cal = await payCalendarOf(db);
  const paid = (await db.query(`SELECT max(period_to) AS t FROM pay_payments WHERE profile_id = $1 AND kind = 'pay' AND status <> 'cancelled'`, [personId]))[0]?.t;
  let at = before ? now : Math.max(payPeriodAt(cal, now).from, paid ? Date.parse(iso(paid)) : 0);
  if (from !== undefined && from !== null) {
    if (!before) throw bad('Le premier plan compte depuis le début de la période de paie : la date se choisit quand le plan change');
    // the time not paid yet starts where payLedger says (paidUntil): his first plan, or the end of his last pay
    const terms = (await termsOf(db, [personId])).get(personId) ?? [];
    const floor = Math.max(terms.length ? Math.min(...terms.map((t) => t.at)) : now, paid ? Date.parse(iso(paid)) : -Infinity);
    const day = new Date(floor + 3_600_000).toISOString().slice(0, 10).split('-').reverse().join('/'); // Algiers
    if (!Number.isFinite(from) || from < floor) throw bad(`Ces jours sont déjà payés : choisissez une date à partir du ${day}`);
    if (from > now) throw bad('Choisissez aujourd’hui ou un jour passé');
    at = from;
  }
  await db.tx(async (tx) => {
    // a change counted from an earlier day: the plans given for this job from that day on are replaced (kept written)
    if (from !== undefined && from !== null)
      await tx.query('UPDATE pay_plan_terms SET voided_at = now() WHERE profile_id = $1 AND task = $2 AND voided_at IS NULL AND effective_at >= $3', [personId, task, new Date(at).toISOString()]);
    await tx.query('INSERT INTO pay_plan_terms (profile_id, task, plan_id, name, configuration, effective_at, created_by, reason) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)', [
      personId,
      task,
      plan ? num(plan.id) : null,
      plan ? String(plan.name) : 'Plan retiré',
      config ? JSON.stringify({ ...config, agentTask: task }) : null,
      new Date(at).toISOString(),
      by,
      reason ?? (plan ? (before ? 'change' : 'first') : 'stop'),
    ]);
    if (plan) await tx.query('INSERT INTO pay_plan_slots (profile_id, task, plan_id, updated_at) VALUES ($1,$2,$3,now()) ON CONFLICT (profile_id, task) DO UPDATE SET plan_id = EXCLUDED.plan_id, updated_at = now()', [personId, task, num(plan.id)]);
    else await tx.query('DELETE FROM pay_plan_slots WHERE profile_id = $1 AND task = $2', [personId, task]);
  });
}

const dayText = (ms: number) => new Date(ms + 3_600_000).toISOString().slice(0, 10).split('-').reverse().join('/'); // Algiers

/**
 * The people who hold this plan for this job now (Paie step 1, 11 Dec 2026: a plan in use can change its prices, which
 * then reach them from a day not paid yet, instead of « Dupliquez-le »). Someone turned off, or no longer doing this job,
 * keeps the copy he was given. Throws, naming them, when `from` is a day already paid (or before the first plan) for one.
 */
export async function planHolders(db: Db, planId: number, task: PayTask, now: number, from: number | null, keep: ReadonlySet<number> = new Set()) {
  const rows = await db.query(
    `SELECT p.id, p.name, p.roles FROM pay_plan_slots s JOIN profiles p ON p.id = s.profile_id
      WHERE s.plan_id = $1 AND s.task = $2 AND p.active AND p.agency_id IS NULL ORDER BY p.name`,
    [planId, task],
  );
  const terms = await termsOf(db, rows.map((r: any) => num(r.id)));
  const job = await jobsHere(db);
  const people: { id: number; name: string; from: number | null }[] = [];
  // a pay manager who is not an administrator: never his own pay, never an administrator's (they keep their copy)
  const kept: string[] = [];
  const late: string[] = [];
  let earliest = -Infinity;
  for (const r of rows) {
    const id = num(r.id);
    const roles = (r.roles ?? []) as string[];
    const list = terms.get(id) ?? [];
    if (termAt(list, task, now)?.planId !== planId) continue;
    if (!tasksOf(db, roles, true, job(id, roles)).includes(task)) continue;
    if (keep.has(id)) {
      kept.push(String(r.name));
      continue;
    }
    let at: number | null = null;
    if (from !== null) {
      // since when he has this plan without a break: a day before it stays with the plan he had then (second review:
      // given on 9 Dec, new prices « from 1 Dec » never replace his 1–8 Dec)
      const mine = list.filter((t) => t.task === task && t.at <= now).sort((a, b) => a.at - b.at);
      let since = now;
      for (let k = mine.length - 1; k >= 0 && mine[k].planId === planId; k--) since = mine[k].at;
      at = Math.max(from, since);
      const paid = (await db.query(`SELECT max(period_to) AS t FROM pay_payments WHERE profile_id = $1 AND kind = 'pay' AND status <> 'cancelled'`, [id]))[0]?.t;
      const floor = paid ? Date.parse(iso(paid)) : -Infinity;
      if (at < floor) {
        late.push(String(r.name));
        earliest = Math.max(earliest, floor);
      }
    }
    people.push({ id, name: String(r.name), from: at });
  }
  if (late.length) throw bad(`Déjà payé pour ${late.join(', ')} : choisissez une date à partir du ${dayText(earliest)}`);
  return { people, kept };
}

/**
 * Each person on this plan, his money before and after new prices counted from `from` (none: now) — what
 * management.planSave › apply would write for him, from the same day (Paie step 1). `keep`: as planHolders.
 */
export async function planPreview(db: Db, now: number, planId: number, config: ManagementPlanConfig, from: number | null, keep: ReadonlySet<number> = new Set()) {
  const task = agentPlanTask(config) as PayTask;
  const plan = (await db.query('SELECT name FROM management_payment_plans WHERE id = $1', [planId]))[0];
  let error: string | null = from !== null && from > now ? 'Choisissez aujourd’hui ou un jour passé' : null;
  let list: Awaited<ReturnType<typeof planHolders>>;
  try {
    list = await planHolders(db, planId, task, now, error ? null : from, keep);
  } catch (e: any) {
    error = String(e?.message ?? e);
    list = await planHolders(db, planId, task, now, null, keep);
  }
  const out = [];
  for (const p of list.people) {
    const terms = (await termsOf(db, [p.id])).get(p.id) ?? [];
    const at = p.from ?? now;
    const before = await payLedger(db, p.id, now, terms);
    const next: PayTerm = { id: Number.MAX_SAFE_INTEGER, task, planId, name: String(plan?.name ?? ''), config: { ...config, agentTask: task } as ManagementPlanConfig, at };
    const after = await payLedger(db, p.id, now, [...terms.filter((t) => !(t.task === task && t.at >= at)), next]);
    out.push({ id: p.id, name: p.name, from: p.from === null ? null : new Date(p.from).toISOString(), before: { ready: closedTotal(before), open: before.open.earned }, after: { ready: closedTotal(after), open: after.open.earned } });
  }
  return { people: out, kept: list.kept, error };
}

/**
 * Moves the day this person's plan for one job counts from; the plan and the prices he was given stay the same (the owner,
 * 11 Dec 2026: an agent's suivi counted from the 11th only, and the screen could move it only by switching to another plan
 * and back, « Fix all of them »). Earlier: the days between count with this plan, and the plans given for this job from
 * that day on are replaced (kept written, voided). Later: until that day, the plan he had before counts again (or none).
 * Days already paid never change: a plan that started in a paid pay keeps its start, and the new day is a day not paid yet.
 */
export async function redatePayPlan(db: Db, now: number, personId: number, task: PayTask, from: number | null, by: number | null) {
  const target = (await db.query('SELECT id, active, agency_id FROM profiles WHERE id = $1', [personId]))[0];
  if (!target || !target.active || target.agency_id) throw notFound('Choisissez une personne active de votre équipe');
  if (from === null || !Number.isFinite(from)) throw bad('Choisissez le jour à partir duquel ce plan compte');
  if (from > now) throw bad('Choisissez aujourd’hui ou un jour passé');
  const terms = (await termsOf(db, [personId])).get(personId) ?? [];
  const cur = termAt(terms, task, now);
  if (!cur) throw bad('Ce travail n’a pas de plan : choisissez d’abord un plan');
  const paid = (await db.query(`SELECT max(period_to) AS t FROM pay_payments WHERE profile_id = $1 AND kind = 'pay' AND status <> 'cancelled'`, [personId]))[0]?.t;
  const paidTo = paid ? Date.parse(iso(paid)) : -Infinity;
  const first = Math.min(...terms.map((t) => t.at));
  if (from < paidTo) throw bad(`Ces jours sont déjà payés : choisissez une date à partir du ${dayText(paidTo)}`);
  if (from < first) throw bad(`Sa paie compte depuis le ${dayText(first)} (son premier plan) : choisissez une date à partir de ce jour`);
  if (cur.at < paidTo) throw bad('Ce plan a commencé dans une paie déjà payée : son début ne change plus. Donnez-le à nouveau à partir d’un jour pas encore payé');
  if (from === cur.at) return;
  await db.tx(async (tx) => {
    await tx.query('UPDATE pay_plan_terms SET voided_at = now() WHERE profile_id = $1 AND task = $2 AND voided_at IS NULL AND effective_at >= $3', [personId, task, new Date(Math.min(from, cur.at)).toISOString()]);
    await tx.query('INSERT INTO pay_plan_terms (profile_id, task, plan_id, name, configuration, effective_at, created_by, reason) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)', [
      personId,
      task,
      cur.planId,
      cur.name,
      JSON.stringify(cur.config),
      new Date(from).toISOString(),
      by,
      'redate',
    ]);
  });
}


// ---------------------------------------------------------------- plans when a person is added or changed (Utilisateurs)
/** The active plans of each job, for the user form. */
async function planChoices(db: Db) {
  return (await db.query(`SELECT id, name, configuration FROM management_payment_plans WHERE kind = 'agent' AND active ORDER BY name`)).map((r: any) => ({
    id: num(r.id),
    name: String(r.name),
    task: agentPlanTask(json(r.configuration) as ManagementPlanConfig) as PayTask,
  }));
}

/**
 * Users › save: each job of the person (Confirmation, Suivi…) gets its plan. A job without a plan blocks the save when
 * the shop has a plan for that job (with none yet, the person is saved and stays in the red alert until he gets one).
 * Called before the save (check) and after it (write), with the plans the form sent.
 */
export async function payPlansOnSave(
  ctx: Ctx,
  p: { personId: number | null; roles: string[]; active: boolean; plans: { task: PayTask; planId: number }[] | undefined; write: boolean; job?: string | null },
): Promise<void> {
  if (!payIsOn(ctx.shop)) return;
  paySpace(ctx);
  if (!p.active) return;
  // an agency person's job: the one the form sends, else the one saved (agencyjobs.ts)
  const job = p.job ? p.job : p.personId ? (await jobsHere(ctx.db))(p.personId, p.roles) : null;
  const need = tasksOf(ctx.db, p.roles, false, job);
  const allowed = tasksOf(ctx.db, p.roles, true, job);
  const choices = await planChoices(ctx.db);
  const now = ctx.now();
  const terms = p.personId ? ((await termsOf(ctx.db, [p.personId])).get(p.personId) ?? []) : [];
  const given = new Map((p.plans ?? []).filter((x) => allowed.includes(x.task)).map((x) => [x.task, x.planId]));
  for (const [task, planId] of given) {
    const c = choices.find((x) => x.id === planId);
    if (!c || c.task !== task) throw bad('Plan de paie introuvable, archivé ou fait pour un autre travail');
  }
  if (!p.write) {
    const LABEL: Record<PayTask, string> = { confirmation: 'Confirmation', suivi: 'Suivi', superviseur: 'Superviseur', depot: 'Dépôt', directeur: 'Directeur', client_manager: 'Client manager', sav: 'SAV', reclamation: 'Réclamation', sponsor: 'Agent sponsor' };
    const missing = need.filter((t) => !given.has(t) && !termAt(terms, t, now) && choices.some((c) => c.task === t));
    if (missing.length) throw bad(`Choisissez le plan de paie : ${missing.map((t) => LABEL[t]).join(', ')}`);
    return;
  }
  for (const [task, planId] of given) {
    if (termAt(terms, task, now)?.planId === planId) continue;
    await assignPayPlan(ctx.db, now, p.personId!, task, planId, me(ctx), job);
  }
  // an agency person given a job: a plan of a job they no longer do stops now (a Directeur moved to SAV is no longer paid
  // on all the agency's orders; a suivi agent moved to SAV is not paid twice for one saved parcel)
  if (job && SPACE.has(ctx.db)) {
    for (const task of PAY_TASKS) if (!allowed.includes(task) && termAt(terms, task, now)) await assignPayPlan(ctx.db, now, p.personId!, task, null, me(ctx), job, null, 'job');
  }
}

/**
 * A person whose job changed outside Utilisateurs (the agency's administrator leaving the Directeur job: agencyjobs.ts):
 * each plan of a job they no longer do stops now.
 */
export async function stopJobPlans(ctx: Ctx, personId: number, job?: string | null): Promise<void> {
  if (!payIsOn(ctx.shop)) return;
  paySpace(ctx);
  const person = (await ctx.db.query('SELECT roles FROM profiles WHERE id = $1', [personId]))[0];
  if (!person) return;
  const roles = (person.roles ?? []) as string[];
  // `job`: the job he is about to have (null: none), before it is saved — else the one saved
  const allowed = tasksOf(ctx.db, roles, true, job !== undefined ? job : (await jobsHere(ctx.db))(personId, roles));
  const now = ctx.now();
  const terms = (await termsOf(ctx.db, [personId])).get(personId) ?? [];
  for (const task of PAY_TASKS) if (!allowed.includes(task) && termAt(terms, task, now)) await assignPayPlan(ctx.db, now, personId, task, null, me(ctx), undefined, null, 'job');
}

/** The people without a plan this person must hear about: an admin, all of them; someone else, those he added. */
async function noPlanFor(ctx: Ctx) {
  const all = (await payAlerts(ctx.db, ctx.now())).noPlan;
  return ctx.session.isAdmin ? all : all.filter((x) => x.createdBy === ctx.session.profile.id);
}

const TASK_FR: Record<PayTask, string> = { confirmation: 'confirmation', suivi: 'suivi', superviseur: 'superviseur', depot: 'dépôt', directeur: 'directeur', client_manager: 'client manager', sav: 'SAV', reclamation: 'réclamation', sponsor: 'agent sponsor' };
const PUSHED_KEY = 'payNoPlanPushedOn';

// ---------------------------------------------------------------- paying
const PERIOD_FMT = new Intl.DateTimeFormat('fr-FR', { day: 'numeric', month: 'short', timeZone: 'Africa/Algiers' });
function periodText(from: string, to: string) {
  const last = new Date(Date.parse(to) - 1);
  return `${PERIOD_FMT.format(new Date(from))} – ${PERIOD_FMT.format(last)}`;
}

/** Writes a payment and its « Salaire » expense in the caisse. */
export async function recordPayment(
  db: Db,
  p: { personId: number; kind: 'pay' | 'acompte'; from?: string; to?: string; amount: number; caisse: string; by: number | null; at?: string; requestId?: number; details?: unknown; status?: string; answeredAt?: string | null },
) {
  const name = String((await db.query('SELECT name FROM profiles WHERE id = $1', [p.personId]))[0]?.name ?? '');
  const note = p.kind === 'pay' ? `Paie ${periodText(p.from!, p.to!)} · ${name}` : `Acompte · ${name}`;
  const at = p.at ?? new Date().toISOString();
  return db.tx(async (tx) => {
    const m = await tx.query(`INSERT INTO cash_moves (caisse, amount, kind, category, note, created_by, created_at) VALUES ($1,$2,'expense','salary',$3,$4,$5) RETURNING id`, [p.caisse, -p.amount, note, p.by, at]);
    const r = await tx.query(
      `INSERT INTO pay_payments (profile_id, kind, period_from, period_to, amount, details, caisse, cash_move_id, request_id, paid_by, paid_at, status, answered_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING id`,
      [p.personId, p.kind, p.from ?? null, p.to ?? null, p.amount, p.details ? JSON.stringify(p.details) : null, p.caisse, num(m[0].id), p.requestId ?? null, p.by, at, p.status ?? 'paid', p.answeredAt ?? null],
    );
    if (p.requestId) await tx.query(`UPDATE pay_requests SET status = 'paid', decided_by = $2, decided_at = $3 WHERE id = $1`, [p.requestId, p.by, at]);
    return num(r[0].id);
  });
}

async function balanceOf(ctx: Ctx, key: string) {
  // an agency keeps no caisse in Pilotix: what it pays is written, never checked against a balance
  if (SPACE.has(ctx.db)) return null;
  return (await caisseChoices(ctx)).find((c) => c.key === key)?.balance ?? null;
}

// ---------------------------------------------------------------- procedures
const me = (ctx: Ctx) => ctx.session.profile.id;

/** A pay manager who is not an admin never touches his own pay, nor an admin's. */
async function notHisOwn(ctx: Ctx, personId: number) {
  if (ctx.session.isAdmin) return;
  if (personId === me(ctx)) throw forbidden('Votre propre paie est gérée par l’administrateur');
  const r = (await ctx.db.query('SELECT roles FROM profiles WHERE id = $1', [personId]))[0];
  if (r && (r.roles as string[]).includes('admin')) throw forbidden('La paie d’un administrateur est gérée par l’administrateur');
}
/** payProc for the owner's side: the admin or a person he chose. */
const bossProc: typeof proc = (_roles, input, run) =>
  payProc(null, input, async (ctx, i) => {
    await payBoss(ctx);
    return run(ctx, i);
  });

/** Agent pay is a store's (payIsOn): in a partner's space, or a plan without Caisse › Paie, every action answers no. */
const PAY_OFF = 'La paie des agents n’est pas disponible ici';
const payProc: typeof proc = (roles, input, run) =>
  proc(roles, input, async (ctx, i) => {
    if (!payIsOn(ctx.shop)) throw forbidden(PAY_OFF);
    paySpace(ctx);
    return run(ctx, i);
  });

/** A calendar month, « AAAA-MM » (a payslip's, Paie › Mois's). */
const MonthIn = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Mois invalide (AAAA-MM)');

/** A month's pay, period by period: paid (when, from which caisse, his answer), ready and not paid, waiting for its
 *  day, or still running. */
export type MonthPayPeriod = { from: string; to: string; status: 'paid' | 'ready' | 'waiting' | 'open'; readyAt: string; paidAt: string | null; answer: 'received' | 'paid' | 'not_received' | null; caisse: string | null };
/** A month's pay as a whole (the owner, 12 Dec 2026: « add filter for all to see per month and if its paid or not »):
 *  all of it paid, part of it, none of it, still running, or nothing earned and nothing to pay. */
export type MonthPay = { month: string; status: 'paid' | 'partly' | 'unpaid' | 'running' | 'nothing'; periods: MonthPayPeriod[]; acomptes: number };

/**
 * Whether each of these months (« AAAA-MM ») is paid: its pay periods (the shop's calendar) against the person's pays —
 * a period is paid once a pay (not cancelled) covers it, the pays go in order (payLedger › paidUntil) — and the
 * acomptes he took in it. A month not paid with nothing earned in it is « nothing ».
 */
export async function monthsPaid(db: Db, personId: number, months: string[], now: number): Promise<MonthPay[]> {
  const HOUR = 3_600_000;
  const l = await payLedger(db, personId, now);
  const live = l.payments.filter((p) => p.status !== 'cancelled');
  const pays = live.filter((p) => p.kind === 'pay' && p.from && p.to);
  const start = l.start ? Date.parse(l.start) : Infinity;
  const paidUntil = l.paidUntil ? Date.parse(l.paidUntil) : -Infinity;
  return months.map((month) => {
    const [y, m] = month.split('-').map(Number);
    const F = Date.UTC(y, m - 1, 1) - HOUR;
    const T = Date.UTC(y, m, 1) - HOUR;
    const periods: MonthPayPeriod[] = [];
    for (const p of payPeriods(l.cal, F, T - 1)) {
      if (p.from >= T || p.to <= F || p.to <= start) continue;
      const readyAt = new Date(payReadyAt(l.cal, p)).toISOString();
      const iso2 = (t: number) => new Date(t).toISOString();
      if (p.to <= paidUntil) {
        // the pay that covered it (the last one, if paid again after a cancelled one)
        const pay = pays.find((x) => Date.parse(x.from!) < p.to && Date.parse(x.to!) > p.from) ?? null;
        periods.push({ from: iso2(p.from), to: iso2(p.to), status: 'paid', readyAt, paidAt: pay?.paidAt ?? null, answer: pay ? (pay.status as MonthPayPeriod['answer']) : null, caisse: pay?.caisseName ?? null });
      } else periods.push({ from: iso2(p.from), to: iso2(p.to), status: p.to > now ? 'open' : Date.parse(readyAt) > now ? 'waiting' : 'ready', readyAt, paidAt: null, answer: null, caisse: null });
    }
    const paid = periods.filter((x) => x.status === 'paid').length;
    const acomptes = live.filter((x) => x.kind === 'acompte' && Date.parse(x.paidAt) >= F && Date.parse(x.paidAt) < T).reduce((n, x) => n + x.amount, 0);
    // (not paid yet: what it earned, from the ledger's rows — they start where the pays stop)
    const earned = l.rows.filter((r) => Date.parse(r.at) >= F && Date.parse(r.at) < T).reduce((n, r) => n + r.amount, 0);
    const status: MonthPay['status'] = periods.some((x) => x.status === 'open')
      ? 'running'
      : periods.length && paid === periods.length
        ? 'paid'
        : paid > 0
          ? 'partly'
          : earned !== 0
            ? 'unpaid'
            : 'nothing';
    return { month, status, periods, acomptes };
  });
}

/**
 * One person's month, line by line: his payslip — his pay rows over the calendar month (Algiers time), the same as his
 * line in pay.month and in the agency's Caisse, so every page says the same total. The admin's « Fiche de paie »
 * (pay.slip) and the person's own one in « Mes gains » (pay.mySlip) both read it.
 */
async function slipOf(ctx: Ctx, personId: number, month: string) {
  const now = ctx.now();
  const HOUR = 3_600_000;
  const current = new Date(now + HOUR).toISOString().slice(0, 7);
  if (month > current) throw bad('Ce mois n’a pas encore commencé');
  const [y, m] = month.split('-').map(Number);
  const from = Date.UTC(y, m - 1, 1) - HOUR;
  const to = Math.min(Date.UTC(y, m, 1) - HOUR, now);
  const p = (await ctx.db.query('SELECT id, name FROM profiles WHERE id = $1 AND agency_id IS NULL', [personId]))[0];
  if (!p) throw notFound('Personne introuvable');
  const list = (await termsOf(ctx.db, [personId])).get(personId) ?? [];
  const rows = list.length && to > from ? await payRows(ctx.db, personId, list, from, to, { now }) : [];
  const teams = await getSetting(ctx.db, 'teams');
  const led = teams.find((t) => t.managerId === personId) ?? null;
  const team = led ?? teams.find((t) => t.agentIds.includes(personId)) ?? null;
  const [pay] = await monthsPaid(ctx.db, personId, [month], now);
  return { month, running: month === current, person: { id: num(p.id), name: String(p.name), team: team?.name ?? null, lead: !!led, agents: led ? led.agentIds.length : 0 }, rows, pay };
}

/** The months a person's own payslip can open: from the month of his first plan to this one, newest first (12 at most). */
async function slipMonths(ctx: Ctx, personId: number): Promise<string[]> {
  const HOUR = 3_600_000;
  const list = (await termsOf(ctx.db, [personId])).get(personId) ?? [];
  const firstAt = list.filter((x) => x.config !== null).reduce((a, x) => Math.min(a, x.at), Infinity);
  const current = new Date(ctx.now() + HOUR).toISOString().slice(0, 7);
  const first = firstAt === Infinity ? current : new Date(firstAt + HOUR).toISOString().slice(0, 7);
  const out: string[] = [];
  let [y, m] = current.split('-').map(Number);
  while (out.length < 12) {
    const k = `${y}-${String(m).padStart(2, '0')}`;
    out.push(k);
    if (k <= first) break;
    m -= 1;
    if (m === 0) {
      m = 12;
      y -= 1;
    }
  }
  return out;
}

export const payProcs = {
  /** Ma caisse: my pay (ready, open period, coming), my plans, my acomptes, what was paid and waits for my answer. */
  'pay.mine': payProc([...STAFF], z.object({}), async (ctx) => personView(ctx, me(ctx))),

  /** The rows of one period (mine, or a person's for the owner). */
  'pay.rows': payProc([...STAFF], z.object({ personId: Id.optional(), from: isoDateTime(), to: isoDateTime() }), async (ctx, i) => {
    const pid = i.personId ?? me(ctx);
    if (pid !== me(ctx) && !ctx.session.isAdmin) throw forbidden('Vous ne voyez que votre propre paie');
    const terms = (await termsOf(ctx.db, [pid])).get(pid) ?? [];
    return payRows(ctx.db, pid, terms, Date.parse(i.from), Date.parse(i.to), { now: ctx.now() });
  }),

  /** Asks an acompte (never more than the room left). */
  'pay.ask': payProc([...STAFF], z.object({ amount: Money, note: z.string().trim().max(CAISSE_LIMITS.payNoteMax).optional() }), async (ctx, i) => {
    const pid = me(ctx);
    const l = await payLedger(ctx.db, pid, ctx.now());
    if (!l.terms.length) throw bad('Vous n’avez pas encore de plan de paie : demandez à votre responsable');
    const room = await acompteRoom(ctx.db, pid, ctx.now(), l.open, l.payments);
    if (room.why === 'off') throw bad('La boutique ne donne pas d’acompte');
    if (room.why === 'pending') throw bad('Vous avez déjà une demande en attente');
    if (room.why === 'day') throw bad(`Les acomptes se demandent à partir du ${room.fromDay} du mois`);
    if (i.amount > room.available) throw bad(`Vous pouvez demander au plus ${room.available} DA`);
    await ctx.db.query('INSERT INTO pay_requests (profile_id, amount, note, asked_at) VALUES ($1,$2,$3,$4)', [pid, i.amount, i.note || null, new Date(ctx.now()).toISOString()]);
    await sendPush(ctx, await admins(ctx.db), { title: `${ctx.session.profile.name} demande un acompte`, body: `${i.amount} DA${i.note ? ` · ${i.note}` : ''}`, tag: `pay-ask-${pid}`, url: boardUrl(ctx.db) }).catch(() => 0);
    return { ok: true };
  }),
  'pay.askCancel': payProc([...STAFF], z.object({}), async (ctx) => {
    await ctx.db.query(`UPDATE pay_requests SET status = 'cancelled', decided_at = $2 WHERE profile_id = $1 AND status = 'pending'`, [me(ctx), new Date(ctx.now()).toISOString()]);
    return { ok: true };
  }),

  /** « Reçu » or « Pas encore reçu » for a payment made to me (the owners are told at once when it is not received). */
  'pay.answer': payProc([...STAFF], z.object({ paymentId: Id, received: z.boolean(), note: z.string().trim().max(CAISSE_LIMITS.payNoteMax).optional() }), async (ctx, i) => {
    const p = (await ctx.db.query('SELECT * FROM pay_payments WHERE id = $1 AND profile_id = $2', [i.paymentId, me(ctx)]))[0];
    if (!p) throw notFound('Paiement introuvable');
    if (!['paid', 'not_received'].includes(p.status)) throw bad('Ce paiement est déjà confirmé ou annulé');
    const at = new Date(ctx.now()).toISOString();
    await ctx.db.query('UPDATE pay_payments SET status = $2, answered_at = $3, note = $4 WHERE id = $1', [i.paymentId, i.received ? 'received' : 'not_received', at, i.note || null]);
    if (!i.received) {
      const to = [...new Set([...(await admins(ctx.db)), ...(p.paid_by ? [num(p.paid_by)] : [])])];
      await sendPush(ctx, to, { title: `${ctx.session.profile.name} : paiement pas reçu`, body: `${num(p.amount)} DA marqués payés ne sont pas arrivés${i.note ? ` · ${i.note}` : ''}`, tag: `pay-not-${i.paymentId}`, url: boardUrl(ctx.db) }).catch(() => 0);
    }
    return { ok: true };
  }),


  /** The plans the user form offers, by job, and the jobs a set of roles needs (admins and user managers). */
  'pay.planChoices': payProc(null, z.object({ personId: Id.nullable().optional() }), async (ctx, i) => {
    if (!(await can(ctx, 'x:users'))) throw forbidden();
    const now = ctx.now();
    const terms = i.personId ? ((await termsOf(ctx.db, [i.personId])).get(i.personId) ?? []) : [];
    // where his time not paid yet starts (payLedger › paidUntil): « Désactiver » / « Archiver » stop his plans from a day after it
    const paid = i.personId ? (await ctx.db.query(`SELECT max(period_to) AS t FROM pay_payments WHERE profile_id = $1 AND kind = 'pay' AND status <> 'cancelled'`, [i.personId]))[0]?.t : null;
    return {
      plans: await planChoices(ctx.db),
      current: PAY_TASKS.map((task) => termAt(terms, task, now)).filter((t): t is PayTerm => !!t).map((t) => ({ task: t.task, planId: t.planId, name: t.name })),
      paidUntil: terms.length ? new Date(Math.max(Math.min(...terms.map((t) => t.at)), paid ? Date.parse(iso(paid)) : -Infinity)).toISOString() : null,
      tasks: { confirmation: tasksOf(ctx.db, ['confirmation']), suivi: tasksOf(ctx.db, ['suivi']), agent_manager: tasksOf(ctx.db, ['agent_manager'], true), depot: tasksOf(ctx.db, ['depot']) },
      kind: kindOf(ctx.db),
      plansUrl: mkSpace(ctx.db) ? '#/paie/modeles' : SPACE.has(ctx.db) ? '#/equipe/paie' : '#/management/plans',
    };
  }),

  /** Utilisateurs: each person's plan per job now, and the jobs left without one (admins and user managers). */
  'pay.teamPlans': proc(null, z.object({}), async (ctx) => {
    if (!payIsOn(ctx.shop) || !(await can(ctx, 'x:users'))) return [];
    paySpace(ctx);
    const now = ctx.now();
    const people = await payPeople(ctx.db);
    const terms = await termsOf(ctx.db, people.map((p) => p.id));
    return people.map((p) => {
      const l = terms.get(p.id) ?? [];
      const plans = p.allowed.map((task) => termAt(l, task, now)).filter((x): x is PayTerm => !!x).map((x) => ({ task: x.task, name: x.name }));
      // only an administrator sees which plan (and so which rate) each person has; the others see who has none
      return { id: p.id, plans: ctx.session.isAdmin ? plans : [], missing: p.required.filter((task) => !plans.some((x) => x.task === task)) };
    });
  }),

  /** The red alert of the home page: the people without a plan (an admin: all; someone else: those he added). */
  'pay.noPlan': proc(null, z.object({}), async (ctx) => {
    if (!payIsOn(ctx.shop)) return { people: [], url: '' };
    paySpace(ctx);
    if (!(await can(ctx, 'x:users'))) return { people: [], url: boardUrl(ctx.db) };
    return { people: await noPlanFor(ctx), url: ctx.session.isAdmin ? boardUrl(ctx.db) : SPACE.has(ctx.db) ? '#/equipe/personnes' : '#/management/utilisateurs' };
  }),

  /**
   * Once a day (the morning job): each admin, and each person who added someone, hears who still has no plan.
   * Runs as the shop's system admin; a second run the same day sends nothing.
   */
  'pay.noPlanPush': proc([], z.object({}), async (ctx) => {
    if (!payIsOn(ctx.shop)) return { sent: 0 };
    paySpace(ctx);
    const now = ctx.now();
    const day = new Date(now + 3_600_000).toISOString().slice(0, 10);
    if ((await getRaw<string | null>(ctx.db, PUSHED_KEY, null)) === day) return { sent: 0, skipped: 'today' };
    const list = (await payAlerts(ctx.db, now)).noPlan;
    await setRaw(ctx.db, PUSHED_KEY, day);
    if (!list.length) return { sent: 0 };
    const text = (l: typeof list) => l.slice(0, 5).map((x) => `${x.name} (${x.missing.map((t) => TASK_FR[t]).join(', ')})`).join(' · ') + (l.length > 5 ? ` · +${l.length - 5}` : '');
    const adminIds = await admins(ctx.db);
    let sent = 0;
    await sendPush(ctx, adminIds, { title: `${list.length} personne(s) sans plan de paie`, body: text(list), tag: 'pay-noplan', url: boardUrl(ctx.db) }).catch(() => 0);
    sent += adminIds.length;
    const byCreator = new Map<number, typeof list>();
    for (const x of list) if (x.createdBy && !adminIds.includes(x.createdBy)) byCreator.set(x.createdBy, [...(byCreator.get(x.createdBy) ?? []), x]);
    for (const [who, l] of byCreator) {
      await sendPush(ctx, [who], { title: `${l.length} personne(s) ajoutée(s) par vous sans plan de paie`, body: text(l), tag: 'pay-noplan', url: SPACE.has(ctx.db) ? '#/equipe/personnes' : '#/management/utilisateurs' }).catch(() => 0);
      sent++;
    }
    return { sent };
  }),

  // ---------- the owner (Caisse › Paie)
  /**
   * Paie by calendar month (the owner, 10 Dec 2026: « filter per team per agent per month »): what each person earned
   * in the month, split by job — his own confirmations, his team's part (a chef), the suivi, the other jobs — then the
   * salaries and, for an agency's Directeur, his share of the profit. The payment itself keeps its pay days. A pay
   * manager who is not an admin never sees his own row nor an admin's (as « pay.board »).
   */
  'pay.month': bossProc(
    [],
    z.object({ month: MonthIn, teamId: z.string().max(80).optional(), personId: Id.optional() }),
    async (ctx, i) => {
      const now = ctx.now();
      const HOUR = 3_600_000;
      const current = new Date(now + HOUR).toISOString().slice(0, 7);
      if (i.month > current) throw bad('Ce mois n’a pas encore commencé');
      const [y, m] = i.month.split('-').map(Number);
      const from = Date.UTC(y, m - 1, 1) - HOUR;
      const to = Math.min(Date.UTC(y, m, 1) - HOUR, now);
      // everyone who has (or had) a plan here, the ones who left too; never another space's agents
      const adminSet = new Set(await admins(ctx.db));
      const seen = (id: number) => ctx.session.isAdmin || (id !== me(ctx) && !adminSet.has(id));
      const everyone = (
        await ctx.db.query(
          `SELECT p.id, p.name, (p.active AND p.archived_at IS NULL) AS is_on FROM profiles p
            WHERE p.agency_id IS NULL AND EXISTS (SELECT 1 FROM pay_plan_terms t WHERE t.profile_id = p.id) ORDER BY p.name, p.id`,
        )
      )
        .map((r: any) => ({ id: num(r.id), name: String(r.name), active: r.is_on === true }))
        .filter((p: { id: number }) => seen(p.id));
      // the teams (Affectation › Équipes): a person's team is the one he leads, else the one he is in
      const teams = (await getSetting(ctx.db, 'teams')).map((t) => ({ id: t.id, name: t.name, managerId: t.managerId, agentIds: t.agentIds }));
      const teamOf = new Map<number, string>();
      for (const t of teams) if (t.managerId && !teamOf.has(t.managerId)) teamOf.set(t.managerId, t.id);
      for (const t of teams) for (const a of t.agentIds) if (!teamOf.has(a)) teamOf.set(a, t.id);
      const teamName = new Map(teams.map((t) => [t.id, t.name]));
      // one team per person, the same on the board's list below (the web reads the same teams)
      const inTeam = (id: number) => !i.teamId || (i.teamId === 'none' ? !teamOf.has(id) : teamOf.get(id) === i.teamId);
      const shown = everyone.filter((p) => inTeam(p.id) && (!i.personId || p.id === i.personId));
      const terms = await termsOf(ctx.db, shown.map((p) => p.id));
      // (the owner, 12 Dec 2026, choice 3: agents, superviseurs and the others in tables of their own, the upsell beside
      // what it was earned on: `confirmationUp` / `equipeUp` are the upsell inside `confirmation` / `equipe`; `jobs` the
      // jobs he had a plan for this month; `agents` the people of the team he leads)
      type MonthRow = { id: number; name: string; teamId: string | null; team: string | null; lead: boolean; agents: number; jobs: PayTask[]; orders: number; ordersConf: number; ordersEquipe: number; confirmation: number; confirmationUp: number; equipe: number; equipeUp: number; suivi: number; autres: number; salaire: number; part: number; upsell: number; upsells: number; total: number };
      const people: MonthRow[] = [];
      // the orders that paid someone this month, each once (an order pays its agent, his chef and its suivi)
      const paidOrders = new Set<string>();
      // the extra pieces (the real upsell) of those orders, each order once (the owner, 11 Dec 2026: « Show in the table
      // upsell as well »: its own column, the money and the pieces)
      const allExtra = new Map<string, number>();
      for (const p of shown) {
        const list = terms.get(p.id) ?? [];
        const rows = list.length && to > from ? await payRows(ctx.db, p.id, list, from, to, { now }) : [];
        // not paid here this month (his plan began after it, or was taken back before its end) and no line: not listed
        if (!rows.length && !PAY_TASKS.some((task) => termAt(list, task, to - 1))) continue;
        const sum = { confirmation: 0, confirmationUp: 0, equipe: 0, equipeUp: 0, suivi: 0, autres: 0, salaire: 0, part: 0, upsell: 0 };
        const orders = new Set<string>();
        const conf = new Set<string>();
        const equipe = new Set<string>();
        const extra = new Map<string, number>();
        for (const r of rows) {
          sum[payPartOf(r)] += r.amount;
          if (r.kind !== 'salary' && r.kind !== 'profit') {
            // (the upsell inside his Confirmation or his « Son équipe » column)
            if (r.task === 'confirmation') sum.confirmationUp += r.upsell;
            else if (r.task === 'superviseur') sum.equipeUp += r.upsell;
            // (a delivery taken back takes its upsell back too: its line is negative)
            sum.upsell += r.upsell;
            // a marketing agency: each ad set réussi is one line, counted as the orders are (« Ses ad sets », « Son équipe »)
            if (r.kind === 'adset' && r.adsetId) {
              const key = `ad:${r.store ?? ''}#${r.adsetId}`;
              orders.add(key);
              paidOrders.add(key);
              if (r.task === 'sponsor') conf.add(key);
              else if (r.task === 'superviseur') equipe.add(key);
            }
            if (r.kind === 'order') {
              if (r.orderId !== null) {
                // each store numbers its own orders: in an agency, one order is its store and its number
                const key = `${r.store ?? ''}#${r.orderId}`;
                orders.add(key);
                paidOrders.add(key);
                if (r.task === 'confirmation') conf.add(key);
                else if (r.task === 'superviseur') equipe.add(key);
                // (an order he is paid twice on — his Confirmation and his Superviseur plan — has its pieces once;
                // only an upsell his plan pays: the money and the pieces count the same orders)
                if (r.extra > 0 && r.upsell > 0) {
                  extra.set(key, Math.max(extra.get(key) ?? 0, r.extra));
                  allExtra.set(key, Math.max(allExtra.get(key) ?? 0, r.extra));
                }
              }
            }
          }
        }
        const total = sum.confirmation + sum.equipe + sum.suivi + sum.autres + sum.salaire + sum.part;
        const t = teamOf.get(p.id) ?? null;
        const upsells = [...extra.values()].reduce((n, x) => n + x, 0);
        const led = teams.find((x) => x.managerId === p.id) ?? null;
        const jobs = PAY_TASKS.filter((task) => !!termAt(list, task, to - 1) || rows.some((r) => r.task === task));
        people.push({ id: p.id, name: p.name, teamId: t, team: t ? (teamName.get(t) ?? null) : null, lead: !!t && teams.some((x) => x.id === t && x.managerId === p.id), agents: led ? led.agentIds.length : 0, jobs, orders: orders.size, ordersConf: conf.size, ordersEquipe: equipe.size, ...sum, upsells, total });
      }
      people.sort((a, b) => b.total - a.total || a.name.localeCompare(b.name));
      const keys = ['confirmation', 'confirmationUp', 'equipe', 'equipeUp', 'suivi', 'autres', 'salaire', 'part', 'upsell', 'total'] as const;
      const totals = {
        ...(Object.fromEntries(keys.map((k) => [k, people.reduce((n, p) => n + p[k], 0)])) as Record<(typeof keys)[number], number>),
        orders: paidOrders.size,
        upsells: [...allExtra.values()].reduce((n, x) => n + x, 0),
      };
      return {
        month: i.month,
        current,
        running: i.month === current,
        // (the board's people to pay are filtered by these too: each team with its chef and its agents — for a pay
        // manager who is not an admin, without his own id nor an admin's)
        teams: ctx.session.isAdmin ? teams : teams.map((t) => ({ ...t, managerId: t.managerId !== null && seen(t.managerId) ? t.managerId : null, agentIds: t.agentIds.filter(seen) })),
        everyone: everyone.map((p) => ({ ...p, teamId: teamOf.get(p.id) ?? null })),
        people,
        totals,
      };
    },
  ),

  /**
   * One person's month, line by line: his payslip (the owner, 12 Dec 2026, choice 3, « Fiche de paie »: pressing a name
   * in the month table shows why he earns what he earns — each price step × its amount, each agent of his team, each
   * upsell and take-back, his salary). The same rows as his line in pay.month (payRows over the calendar month, Algiers
   * time), so both always say the same total; seen by the same people (a pay manager who is not an admin: never his own
   * nor an admin's).
   */
  'pay.slip': bossProc([], z.object({ month: MonthIn, personId: Id }), async (ctx, i) => {
    if (!ctx.session.isAdmin && (i.personId === me(ctx) || (await admins(ctx.db)).includes(i.personId))) throw forbidden('Vous ne voyez pas cette paie');
    const p = (await ctx.db.query('SELECT 1 FROM profiles p WHERE p.id = $1 AND p.agency_id IS NULL AND EXISTS (SELECT 1 FROM pay_plan_terms t WHERE t.profile_id = p.id)', [i.personId]))[0];
    if (!p) throw notFound('Personne introuvable');
    return slipOf(ctx, i.personId, i.month);
  }),

  /**
   * « Mes gains » › « Fiche de paie »: my own payslip for one month (the owner, 12 Dec 2026: « build this as well for
   * gain so each one see its gain with details »). The very slip the admin opens on my name in Paie › Mois (slipOf), so
   * my month there, in the agency's Caisse and here is one number; `months`: the months I can open, from my first plan.
   */
  'pay.mySlip': payProc([...STAFF], z.object({ month: MonthIn.optional() }), async (ctx, i) => {
    // (no month: this one, as the server's clock says, Algiers time)
    const slip = await slipOf(ctx, me(ctx), i.month ?? new Date(ctx.now() + 3_600_000).toISOString().slice(0, 7));
    // each month with whether it is paid (the owner, 12 Dec 2026: « filter … per month and if its paid or not »)
    return { ...slip, months: await monthsPaid(ctx.db, me(ctx), await slipMonths(ctx, me(ctx)), ctx.now()) };
  }),

  /** Everyone paid here: alerts, plans per job, ready / open / waiting money, acompte requests, settings, caisses. */
  'pay.board': bossProc([], z.object({}), async (ctx) => {
    const now = ctx.now();
    const adminSet = ctx.session.isAdmin ? new Set<number>() : new Set(await admins(ctx.db));
    // a pay manager who is not an admin: never his own row, never an admin's
    const people = (await payPeople(ctx.db)).filter((p) => ctx.session.isAdmin || (p.id !== me(ctx) && !adminSet.has(p.id)));
    const out = [];
    for (const p of people) {
      const l = await payLedger(ctx.db, p.id, now);
      const plans = plansNow(l.terms, now);
      const req = (await ctx.db.query(`SELECT id, amount, note, asked_at FROM pay_requests WHERE profile_id = $1 AND status = 'pending'`, [p.id]))[0];
      out.push({
        id: p.id,
        name: p.name,
        roles: p.roles,
        required: p.required,
        allowed: p.allowed,
        plans,
        missing: p.required.filter((t) => !plans.some((x) => x.task === t)),
        owed: l.owed,
        ready: l.ready,
        due: l.due,
        open: l.open,
        waiting: l.payments.filter((x) => x.status === 'paid' || x.status === 'not_received'),
        lastPaid: l.payments.find((x) => x.kind === 'pay' && x.status !== 'cancelled') ?? null,
        // where the time not paid yet starts: a changed plan may count from there (« Changer », design 5)
        paidUntil: l.paidUntil,
        request: req ? { id: num(req.id), amount: num(req.amount), note: (req.note as string | null) ?? null, askedAt: iso(req.asked_at) } : null,
        // turned off (Paie step 1): his last pay is paid here and his plans can only be stopped; null: working here
        off: null as { leftAt: string | null; archived: boolean } | null,
        stopped: [] as { task: PayTask; name: string; since: string }[],
      });
    }
    // people turned off whose pay still counts: listed apart, never as « sans plan »
    for (const p of (await payLeavers(ctx.db)).filter((p) => ctx.session.isAdmin || (p.id !== me(ctx) && !adminSet.has(p.id)))) {
      const l = await payLedger(ctx.db, p.id, now);
      const waiting = l.payments.filter((x) => x.status === 'paid' || x.status === 'not_received');
      if (!l.ready.total && !l.due?.earned && !l.due?.net && !l.open.earned && !l.open.net && !waiting.length) continue;
      out.push({
        id: p.id,
        name: p.name,
        roles: p.roles,
        required: [] as PayTask[],
        allowed: [] as PayTask[],
        plans: plansNow(l.terms, now),
        missing: [] as PayTask[],
        owed: l.owed,
        ready: l.ready,
        due: l.due,
        open: l.open,
        waiting,
        lastPaid: l.payments.find((x) => x.kind === 'pay' && x.status !== 'cancelled') ?? null,
        paidUntil: l.paidUntil,
        request: null,
        off: { leftAt: p.leftAt, archived: p.archived },
        stopped: plansStopped(l.terms, now),
      });
    }
    const plans = (await ctx.db.query(`SELECT id, name, configuration FROM management_payment_plans WHERE kind = 'agent' AND active ORDER BY name`)).map((r: any) => {
      const c = json(r.configuration) as ManagementPlanConfig;
      return { id: num(r.id), name: String(r.name), task: agentPlanTask(c), config: c };
    });
    return { now: new Date(now).toISOString(), calendar: await payCalendarOf(ctx.db), acompte: await payAcompteOf(ctx.db), alerts: await payAlerts(ctx.db, now), people: out, plans, cashless: SPACE.has(ctx.db), caisses: SPACE.has(ctx.db) ? [{ key: 'main', name: 'Paiement agence', balance: 0 }] : await caisseChoices(ctx) };
  }),

  /** One person seen by the owner (the same page as his Ma caisse). */
  'pay.person': bossProc([], z.object({ personId: Id }), async (ctx, i) => {
    await notHisOwn(ctx, i.personId);
    return personView(ctx, i.personId);
  }),

  /**
   * `from`: the instant a changed plan counts from, in the time not paid yet (design 5); none: from now. `redate`: the plan
   * he has stays the same and only the day it counts from moves to `from` (Paie step 1, 11 Dec 2026).
   */
  'pay.assign': bossProc([], z.object({ personId: Id, task: z.enum(PAY_TASKS), planId: Id.nullable(), from: isoDateTime().optional(), redate: z.boolean().optional() }), async (ctx, i) => {
    await notHisOwn(ctx, i.personId);
    const at = i.from ? Date.parse(i.from) : null;
    const run = () => (i.redate ? redatePayPlan(ctx.db, ctx.now(), i.personId, i.task, at, me(ctx)) : assignPayPlan(ctx.db, ctx.now(), i.personId, i.task, i.planId, me(ctx), undefined, at));
    // a change counted from a past day never runs while this person is being paid (pay.pay holds the same mark): the days
    // it reads as not paid yet stay so until it is written (second review, 10 Dec 2026)
    if (i.from || i.redate) await withActionLock(ctx.db, `pay:${i.personId}`, me(ctx), 'Un paiement de cette personne est en cours, réessayez', run);
    else await run();
    return { ok: true };
  }),

  /**
   * Someone who left: his plans stop from an earlier day than the one chosen when they were stopped (« Partis » ›
   * « Changer le jour d’arrêt », the owner, 12 Dec 2026). Every plan that still counts from that day stops from it, in one
   * step; the days already paid never change.
   */
  'pay.stopFrom': bossProc([], z.object({ personId: Id, from: isoDateTime() }), async (ctx, i) => {
    await notHisOwn(ctx, i.personId);
    const p = (await ctx.db.query('SELECT active, agency_id FROM profiles WHERE id = $1', [i.personId]))[0];
    if (!p || p.agency_id) throw notFound('Choisissez une personne de votre équipe');
    if (p.active) throw bad('Cette personne travaille encore : changez ses plans avec « Changer »');
    const stopped = await stopAllPlans(ctx, [i.personId], Date.parse(i.from));
    if (!stopped) throw bad('Rien à changer : à partir de ce jour, ses plans ne comptent déjà plus');
    return { ok: true, stopped };
  }),

  /** Who changed this person's plans, when and why: every plan he was given, the replaced ones too (Paie step 1). */
  'pay.history': bossProc([], z.object({ personId: Id }), async (ctx, i) => {
    await notHisOwn(ctx, i.personId);
    const rows = await ctx.db.query(
      `SELECT t.id, t.task, t.plan_id, t.name, t.configuration, t.effective_at, t.voided_at, t.created_at, t.reason, u.name AS by_name
         FROM pay_plan_terms t LEFT JOIN profiles u ON u.id = t.created_by WHERE t.profile_id = $1 ORDER BY t.id DESC LIMIT 201`,
      [i.personId],
    );
    return {
      // the 200 newest; `more`: older ones exist
      more: rows.length > 200,
      items: rows.slice(0, 200).map((r: any) => ({
        id: num(r.id),
        task: r.task as PayTask,
        planId: r.plan_id === null ? null : num(r.plan_id),
        name: String(r.name),
        config: r.configuration ? (json(r.configuration) as ManagementPlanConfig) : null,
        since: iso(r.effective_at),
        voidedAt: r.voided_at ? iso(r.voided_at) : null,
        // written before 11 Dec 2026: its day is unknown
        createdAt: r.created_at ? iso(r.created_at) : null,
        reason: (r.reason as string | null) ?? null,
        by: (r.by_name as string | null) ?? null,
      })),
    };
  }),

  'pay.settings': bossProc([], z.object({ calendar: Calendar, acompte: Acompte }), async (ctx, i) => {
    await setRaw(ctx.db, PAY_CALENDAR_KEY, i.calendar, me(ctx));
    await setRaw(ctx.db, PAY_ACOMPTE_KEY, i.acompte, me(ctx));
    return { ok: true };
  }),

  /**
   * Pays everything ready for one person, or an acompte he asked, from a caisse. The admin only (the owner, 12 Dec 2026:
   * « just admin send money to all team not chef manager », then « correct » to « a person given Paie access can still
   * press Payer »): a person he chose in Paie et tarifs › Accès prepares the pay (plans, the board, a refused acompte),
   * never sends the money.
   */
  'pay.pay': payProc(
    [],
    z.union([
      z.object({ kind: z.literal('pay'), personId: Id, caisse: CaisseKey, amount: Money }),
      z.object({ kind: z.literal('acompte'), requestId: Id, caisse: CaisseKey, amount: Money }),
    ]),
    async (ctx, i) => {
      if (i.caisse.startsWith('u')) throw bad('Payez depuis une caisse de la boutique');
      await checkCaisse(ctx.db, i.caisse);
      const now = ctx.now();
      const by = me(ctx);
      if (i.kind === 'acompte') {
        const r = (await ctx.db.query(`SELECT * FROM pay_requests WHERE id = $1`, [i.requestId]))[0];
        if (!r || r.status !== 'pending') throw notFound('Cette demande n’est plus en attente');
        await notHisOwn(ctx, num(r.profile_id));
        if (i.amount > num(r.amount)) throw bad(`Au plus ${num(r.amount)} DA (le montant demandé)`);
        return withActionLock(ctx.db, `pay:${num(r.profile_id)}`, by, 'Un autre paiement de cette personne est en cours, réessayez', async () => {
          // S-12f: read again under the lock — a second « Payer » that read the request before the first one was done
          // would otherwise pay the same acompte twice
          if ((await ctx.db.query('SELECT status FROM pay_requests WHERE id = $1', [i.requestId]))[0]?.status !== 'pending') throw notFound('Cette demande n’est plus en attente');
          const bal = await balanceOf(ctx, i.caisse);
          if (bal !== null && bal < i.amount) throw bad(`Solde insuffisant : ${bal} DA dans cette caisse`);
          const id = await recordPayment(ctx.db, { personId: num(r.profile_id), kind: 'acompte', amount: i.amount, caisse: i.caisse, by, at: new Date(now).toISOString(), requestId: i.requestId });
          await sendPush(ctx, [num(r.profile_id)], { title: 'Ton acompte est payé', body: `${ctx.session.profile.name} a payé ${i.amount} DA. Tu l’as reçu ? Réponds dans ${mineName(ctx.db)}.`, tag: `pay-${id}`, url: mineUrl(ctx.db) }).catch(() => 0);
          return { id };
        });
      }
      await notHisOwn(ctx, i.personId);
      return withActionLock(ctx.db, `pay:${i.personId}`, by, 'Un autre paiement de cette personne est en cours, réessayez', async () => {
        const l = await payLedger(ctx.db, i.personId, now);
        if (!l.ready.periods.length || l.ready.total <= 0)
          throw bad(!l.ready.periods.length && l.due ? `Pas encore prête : la paie du ${periodText(l.due.from, l.due.to)} est prête le ${dayText(Date.parse(l.due.readyAt))}` : 'Rien n’est prêt à payer pour cette personne');
        if (i.amount !== l.ready.total) throw bad(`Le montant a changé : ${l.ready.total} DA sont prêts, rechargez la page`);
        const bal = await balanceOf(ctx, i.caisse);
        if (bal !== null && bal < i.amount) throw bad(`Solde insuffisant : ${bal} DA dans cette caisse`);
        const from = l.paidUntil!;
        const to = l.ready.periods[l.ready.periods.length - 1].to;
        const rows = l.rows.filter((r) => Date.parse(r.at) >= Date.parse(from) && Date.parse(r.at) < Date.parse(to));
        const id = await recordPayment(ctx.db, { personId: i.personId, kind: 'pay', from, to, amount: i.amount, caisse: i.caisse, by, at: new Date(now).toISOString(), details: { periods: l.ready.periods, orders: rows.filter((r) => r.kind === 'order').length, earned: rows.reduce((s, r) => s + r.amount, 0) } });
        // an agency Directeur's share just paid: the months it was counted on keep their net as it is now (agencyprofit.ts;
        // never a reason to undo the payment: the next look keeps it otherwise)
        if (SPACE.has(ctx.db) && l.terms.some((t) => t.task === 'directeur' && (t.config?.profitRate ?? 0) > 0)) await keepPaidNets(ctx.db, l.terms, now).catch(() => undefined);
        // a marketing agency's person's % of his ad sets' profit just paid: the same, for his months (mkpay.ts)
        if (mkSpace(ctx.db)) await keepMkNets(ctx.db, i.personId, l.terms, now).catch(() => undefined);
        await sendPush(ctx, [i.personId], { title: 'Ta paie est payée', body: `${ctx.session.profile.name} a payé ${i.amount} DA (${periodText(from, to)}). Tu l’as reçue ? Réponds dans ${mineName(ctx.db)}.`, tag: `pay-${id}`, url: mineUrl(ctx.db) }).catch(() => 0);
        return { id };
      });
    },
  ),

  'pay.refuse': bossProc([], z.object({ requestId: Id, reason: z.string().trim().max(CAISSE_LIMITS.payNoteMax).optional() }), async (ctx, i) => {
    const r = (await ctx.db.query(`SELECT * FROM pay_requests WHERE id = $1 AND status = 'pending'`, [i.requestId]))[0];
    if (!r) throw notFound('Cette demande n’est plus en attente');
    await notHisOwn(ctx, num(r.profile_id));
    // S-12f: under the person's pay lock, and only while still waiting — a « Refuser » that read the request while a
    // « Payer » was paying it turned the paid acompte into « refusé »
    await withActionLock(ctx.db, `pay:${num(r.profile_id)}`, me(ctx), 'Un autre paiement de cette personne est en cours, réessayez', async () => {
      const done = await ctx.db.query(`UPDATE pay_requests SET status = 'refused', decided_by = $2, decided_at = $3, reason = $4 WHERE id = $1 AND status = 'pending' RETURNING id`, [i.requestId, me(ctx), new Date(ctx.now()).toISOString(), i.reason || null]);
      if (!done.length) throw notFound('Cette demande n’est plus en attente');
    });
    await sendPush(ctx, [num(r.profile_id)], { title: 'Acompte refusé', body: `${num(r.amount)} DA${i.reason ? ` · ${i.reason}` : ''}`, tag: `pay-ask-${num(r.profile_id)}`, url: mineUrl(ctx.db) }).catch(() => 0);
    return { ok: true };
  }),

  /** Cancels a payment (an acompte, or the person's last pay): its money goes back into the caisse. The admin only, as
   *  paying (12 Dec 2026). */
  'pay.cancel': payProc([], z.object({ paymentId: Id }), async (ctx, i) => {
    const p = (await ctx.db.query('SELECT * FROM pay_payments WHERE id = $1', [i.paymentId]))[0];
    if (!p || p.status === 'cancelled') throw notFound('Paiement introuvable');
    await notHisOwn(ctx, num(p.profile_id));
    if (p.kind === 'pay') {
      const last = (await ctx.db.query(`SELECT id FROM pay_payments WHERE profile_id = $1 AND kind = 'pay' AND status <> 'cancelled' ORDER BY period_to DESC, id DESC LIMIT 1`, [p.profile_id]))[0];
      if (num(last?.id) !== i.paymentId) throw bad('Annulez d’abord le dernier paiement de cette personne');
    }
    const at = new Date(ctx.now()).toISOString();
    await ctx.db.tx(async (tx) => {
      await tx.query(`UPDATE pay_payments SET status = 'cancelled', cancelled_by = $2, cancelled_at = $3 WHERE id = $1`, [i.paymentId, me(ctx), at]);
      if (p.cash_move_id) await tx.query('UPDATE cash_moves SET cancelled_at = $2 WHERE id = $1 AND cancelled_at IS NULL', [p.cash_move_id, at]);
      if (p.request_id) await tx.query(`UPDATE pay_requests SET status = 'pending', decided_by = NULL, decided_at = NULL WHERE id = $1 AND NOT EXISTS (SELECT 1 FROM pay_requests x WHERE x.profile_id = $2 AND x.status = 'pending')`, [p.request_id, p.profile_id]);
    });
    return { ok: true };
  }),

  /** Paie et tarifs › Accès: who besides the admin manages the pay (the admin only). */
  'pay.access': proc([], z.object({}), async (ctx) => {
    const ids = await payManagers(ctx.db);
    const people = (await ctx.db.query(`SELECT id, name, roles FROM profiles WHERE active AND archived_at IS NULL AND agency_id IS NULL AND NOT ('admin' = ANY(roles)) ORDER BY name`)).map((r: any) => ({ id: num(r.id), name: String(r.name), roles: r.roles as string[], on: ids.includes(num(r.id)) }));
    return { people };
  }),
  'pay.accessSet': proc([], z.object({ personId: Id, on: z.boolean() }), async (ctx, i) => {
    const p = (await ctx.db.query(`SELECT id, roles FROM profiles WHERE id = $1 AND active AND agency_id IS NULL`, [i.personId]))[0];
    if (!p) throw notFound('Personne introuvable');
    if ((p.roles as string[]).includes('admin')) throw bad('Un administrateur gère déjà la paie');
    const ids = new Set(await payManagers(ctx.db));
    if (i.on) ids.add(i.personId);
    else ids.delete(i.personId);
    await setRaw(ctx.db, PAY_MANAGERS_KEY, [...ids].sort((a, b) => a - b), me(ctx));
    return { ok: true };
  }),
};
