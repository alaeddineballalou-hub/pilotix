// Confirmation queue: lists with call deadlines, the agent banner, and the KPI blocks of
// Nouvelles / En cours / Confirmées. Order changes go through modules/orders.ts.
import { CONF_MANAGERS, CONF_MOVES, CONF_NEEDS_REASON, CONF_NEEDS_WHY, isShopManager, isShopOwner, LOST_FIX, LOST_FIX_FAKE, type LostFix, ORDER_LIMITS, REQUEST_LIMITS, SHOP_MANAGERS, WHY_MIN_WORDS, whyOk } from '@pilotix/shared';
import { algiersDayStart, algiersHour, type CallHours, CallSettings, kfRange, CLIENT_LEVELS, CONF_DONE_BAD, CONF_STATUSES, CONF_TODO, ConfStatus, FOLLOW_BACK, FOLLOW_DELIVERED, FOLLOW_ON_ROAD, FOLLOW_TO_PREPARE, LEVEL_RANK, messageTry, nextDue, oldAfterMs, Order, slotAt, wilayaAndOld, SQL_FOLLOW_TO_PREPARE, CONF_CONFIRMED } from '@pilotix/shared';
import { z } from 'zod';
import { Db, iso, isoOrNull, num, numOrNull } from '../db';
import { bad, Ctx, forbidden, hasRole, proc } from '../rpc';
import { getSetting, setSetting, type SettingsMap } from '../settings';
import { addEvent, ConfInput, dueNowSql, getOrder, highestGridFee, holdOrder, lineGrids, ListInput, listOrders, setConf, teamMembers, triedSince, withClientScores } from './orders';
import { landingSettings, onLandingConf } from './landingquery';
import { agencyLead, agencyOf, andSql, chefTree, queueSql } from './agencyscope';
import { managerPicks, managerTeam, withConfManagers } from './ordermanagers';
import { HAS_GUIDE } from './guide';
import { assignedProductIds } from './productscope';
import { readMontage } from './montage';
import { rotateTimes } from './assign';
import { ageHours, ageOf, byCallFirst, byTurn, type CallWhy, callWhy, callWindow, EC_FIRST, EN_COURS, enCoursSince, isOld, leftToday, turnOf, waitsForTime } from './encours';
import { CART_CAME, cartLeftOut, teamCountsSql } from './carts';
import { attackOf, AUTO_NO_ANSWER, cancelReason, CONFIRMED_LIKE, type Lead, leadOf, lostKind, noAnswerNote, teamNote } from './leadkind';
import { reasonCode } from './pilotlearn';
import { checkRules } from './pilotchecks';
import { blackNumbers, shareBlacklist } from './sharedblacklist';
import { withNewWilayas } from '../newwilayas';
import { agencyNames, confirmationAgencies, sideNameOf } from './agencies';
import { bossOf, teamsUnder, underOf } from './teamtree';

// ---------------------------------------------------------------- sub-pages
export const CONF_SUBS = {
  nouvelles: ['new'],
  attente: EN_COURS,
  confirmees: [...CONF_CONFIRMED],
  terminees: ['duplicate', 'wrong_number', 'fake'],
  /** the agent's confirmed orders that reached the customer (admin and managers see the whole team's) */
  livrees: ['confirmed'],
} as const satisfies Record<string, readonly ConfStatus[]>;
export type ConfSub = keyof typeof CONF_SUBS;
const SUB = z.enum(['nouvelles', 'attente', 'confirmees', 'terminees', 'livrees']);
/** « Confirmées »: the confirmed orders their delivery company does not have yet, with where each one is (the owner's ask,
 *  25 Nov 2026): not in the dépôt yet (sans stock), « À préparer », « En dispatch », « Dispatchées » (handed over, not
 *  taken yet). An agent can still cancel the ones not sent; the dépôt is alerted for a printed label. Once the company has
 *  the parcel (taken_at) it leaves this list: it is in Commandes › En livraison. */
const NOT_SENT = ['none', 'to_prepare', 'prepared', 'shipped'] as const;
const NOT_SENT_SQL = `(follow_status IS NULL OR follow_status IN (${SQL_FOLLOW_TO_PREPARE}) OR (follow_status = 'shipped' AND taken_at IS NULL))`;
/** Confirmées' stages, the Dépôt's words: sans stock › en préparation › en dispatch › dispatchées */
export const CONF_STAGES = ['nostock', 'preparer', 'prepares', 'dispatchees'] as const;
export type ConfStage = (typeof CONF_STAGES)[number];
const STAGE_WHERE: Record<ConfStage, { conf?: ConfStatus[]; follow: ('none' | 'to_prepare' | 'prepared' | 'shipped')[] }> = {
  nostock: { conf: ['no_stock'], follow: ['none'] },
  preparer: { conf: ['confirmed'], follow: ['to_prepare'] },
  prepares: { follow: ['prepared'] },
  dispatchees: { follow: ['shipped'] },
};
/** The status is one of the « En cours » tab's. */
const inEnCours = (s: string | null | undefined) => (EN_COURS as readonly string[]).includes(s ?? '');
const id = z.number().int().positive();
const ids = z.array(id).min(1).max(500);
const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 86_400_000;

/** Managers see the team: statistics, assign / remove agents. */
export const isManager = (ctx: Ctx) => isShopManager(ctx.session);

/**
 * Who saves, deletes and puts in use the column presets of his team: a store's administrator, for the store's team; in
 * a confirmation agency's own space, its chief and its chefs d'équipe, for the agency's team only, in every seller and
 * in « Tous les vendeurs » (owner's choice, 25 Nov 2026). Inside a seller's store an agency's people stay agents: the
 * store's presets are the store's team's, never theirs to change.
 */
export const presetLead = (ctx: Ctx) => ctx.session.isAdmin || (ctx.shop?.kind === 'agency' && hasRole(ctx.session, 'agent_manager'));

// ---------------------------------------------------------------- call deadlines
/** The countdown shown on a row: t = deadline, m = first call / end of slot / start of the next slot (then e = its end). */
export interface Deadline {
  t: number;
  m: 'first' | 'slot' | 'start';
  e?: number;
}
export interface DueInfo {
  kind: ReturnType<typeof nextDue>['kind'];
  at: number | null;
  start: number;
  deadline: Deadline | null;
}
interface TodoRow {
  id: number;
  ref: string;
  name: string;
  agentId: number | null;
  createdAt: number;
  start: number;
  attempts: number;
  nextCallAt: string | null;
  lastCallAt: string | null;
  status: ConfStatus;
}

/** When the clock starts for an order: its assignment (or arrival); at night, the first slot. */
export function workStart(t: number, s: CallSettings): number {
  const sl = slotAt(t, s);
  return sl.open ? t : sl.from;
}

/** The orders still to call (`queue`: only one person's work queue, see queueSql). */
async function loadTodo(db: Db, queue = ''): Promise<TodoRow[]> {
  const rows = await db.query(
    `SELECT id, ref, customer_name, agent_id, created_at, assigned_at, attempts, next_call_at, last_call_at, conf_status
       FROM sales o WHERE conf_status = ANY($1)${andSql(queue)}`,
    [CONF_TODO],
  );
  return rows.map((r: any) => {
    const created = Date.parse(iso(r.created_at));
    const assigned = r.agent_id && r.assigned_at ? Date.parse(iso(r.assigned_at)) : null;
    return {
      id: num(r.id),
      ref: r.ref,
      name: r.customer_name,
      agentId: numOrNull(r.agent_id),
      createdAt: created,
      start: assigned && assigned > created ? assigned : created,
      attempts: num(r.attempts),
      nextCallAt: isoOrNull(r.next_call_at),
      lastCallAt: isoOrNull(r.last_call_at),
      status: r.conf_status,
    };
  });
}

/**
 * Next call of every order still in the queue (shared timers.ts rules).
 * Never-called orders: newest first per agent (last in, first out), so each more recent order
 * waiting in the same list pushes the deadline by `paceMinutes`.
 */
export function computeDue(rows: TodoRow[], s: CallSettings, now: number): Map<number, DueInfo> {
  const out = new Map<number, DueInfo>();
  const isFirst = (r: TodoRow) => r.attempts === 0 && !r.nextCallAt;
  const groups = new Map<string, TodoRow[]>();
  for (const r of rows.filter(isFirst)) {
    const k = String(r.agentId ?? '');
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k)!.push(r);
  }
  const ahead = new Map<number, number>();
  for (const g of groups.values()) {
    g.sort((a, b) => b.start - a.start || b.id - a.id);
    g.forEach((r, i) => ahead.set(r.id, i));
  }
  for (const r of rows) {
    const d = nextDue(
      { createdAt: new Date(r.start).toISOString(), attempts: r.attempts, nextCallAt: r.nextCallAt, lastCallAt: r.lastCallAt, done: false, aheadInList: ahead.get(r.id) ?? 0 },
      s,
      now,
    );
    let deadline: Deadline | null = null;
    if (d.kind.startsWith('first') && d.at !== null) deadline = { t: d.at, m: 'first' };
    else if (d.kind === 'now' && d.at !== null) {
      if (r.nextCallAt) deadline = { t: d.at, m: 'first' };
      // the end of the call slot its try was due in: this slot = the time left (green), an earlier one = a missed call,
      // red since then and first in the list (the owner, 18 Dec 2026: « when we miss the appel it goes to the top »).
      // Before, this clock started again at every slot: an order nobody had called for 3 days was green.
      else deadline = { t: slotAt(d.at, s).to, m: 'slot' };
    } else if (d.kind === 'later' && d.at !== null) {
      deadline = { t: d.at, m: 'start', e: r.nextCallAt ? d.at + 30 * MIN : slotAt(d.at, s).to };
    } else if (d.kind === 'missed') {
      const last = r.lastCallAt ? Date.parse(r.lastCallAt) : r.start;
      const sl = slotAt(last, s);
      deadline = { t: sl.open ? sl.to : sl.from, m: 'slot' };
    }
    out.set(r.id, { kind: d.kind, at: d.at, start: workStart(r.start, s), deadline });
  }
  return out;
}

// ---------------------------------------------------------------- periods (Algiers days)
const DATE = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
export const KfInput = z.object({
  per: z.enum(['today', 'yesterday', '7', '30', 'month', 'custom']).default('today'),
  from: DATE.optional(),
  to: DATE.optional(),
  basis: z.enum(['created', 'updated']).default('created'),
});
export type KfInput = z.infer<typeof KfInput>;

// kfRange (a period → its Algiers days) lives in @pilotix/shared: faults.ts uses it too
export { kfRange };
/**
 * « Date de changement de statut » (the owner's rule, 27 Nov 2026): the day an order's CONFIRMATION status changed —
 * never its last change of any kind (updated_at moves when the depot or the courier touches the order: an order
 * delivered today was counted as confirmed today). « Date de création »: the day it came in. `alias`: the orders row.
 */
const periodSql = (basis: KfInput['basis'], alias: string) =>
  basis === 'updated'
    ? `EXISTS (SELECT 1 FROM order_events e WHERE e.order_id = ${alias}.id AND e.kind = 'conf_status' AND e.at >= $1 AND e.at < $2)`
    : `${alias}.created_at >= $1 AND ${alias}.created_at < $2`;
const isoT = (t: number) => new Date(t).toISOString();
const pc = (a: number, b: number) => (b > 0 ? Math.round((a * 100) / b) : null);
const median = (xs: number[]) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
};

async function names(db: Db): Promise<Map<number, string>> {
  const rows = await db.query('SELECT id, name FROM profiles');
  return new Map(rows.map((r: any) => [num(r.id), r.name as string]));
}

/**
 * An agency's chief or one of its chefs d'équipe, in a store (owner's choice, 28 Nov 2026: the statistics for every
 * view): his agency's orders are his team's, its people his agents — each one by his id in the agency (the same in
 * every seller's store, so « Tous les vendeurs » adds a person up once: fanout.ts). null: anyone else.
 */
async function agencyPeople(ctx: Ctx): Promise<Map<number, number> | null> {
  if (!agencyLead(ctx)) return null;
  const rows = await ctx.db.query('SELECT id, agency_profile_id FROM profiles WHERE agency_id = $1', [agencyOf(ctx)]);
  return new Map(rows.map((r: any) => [num(r.id), r.agency_profile_id === null || r.agency_profile_id === undefined ? num(r.id) : num(r.agency_profile_id)]));
}

/** The statistics: the owner, the administrators and the agent managers — and an agency's chief and chefs d'équipe. */
function needStats(ctx: Ctx) {
  if (!ctx.session.isAdmin && !hasRole(ctx.session, ...SHOP_MANAGERS) && !agencyLead(ctx)) throw forbidden();
}

const CANCELLED_LIKE: readonly string[] = CONF_DONE_BAD;

// ---------------------------------------------------------------- list rows
export interface QueueRow extends Order {
  skus: string[];
  creatorName: string | null;
  deadline: Deadline | null;
  dueKind: string | null;
  /** stock for every line: 'ok' all available, 'short' something missing, null nothing to check */
  stock: 'ok' | 'short' | null;
  /** confirmation statuses the order went through (oldest first, without repeats in a row) */
  passed: string[];
  /** when it goes to another agent if nobody acts (Affectation › rotation), ms; null: it will not move */
  rotateAt: number | null;
  /** its last call was « Occupé » (En cours says « Occupé » next to its tries) */
  lastBusy: boolean;
  /**
   * its shop's « annuler après N tentatives » (En cours' dots), on each row: in « Tous les vendeurs » and « Toutes les
   * boutiques » the rows of several shops are in one list, each with its own number (null: not a queue list)
   */
  tries: number | null;
  /** En cours: since when it is there (ms), null elsewhere */
  since: number | null;
  /** En cours: over the shop's hours (36 at the start): red, and first while it can be called */
  old: boolean;
  /** its place by the countdown (the most urgent first): « Tous les vendeurs » puts several shops' rows in one order */
  rank: number | null;
}

const QueueInput = z.object({
  sub: SUB,
  status: z.enum(CONF_STATUSES).optional(),
  /** Confirmées: one stage only (where the order is in the dépôt) */
  stage: z.enum(CONF_STAGES).optional(),
  q: z.string().max(100).optional(),
  wilayaId: z.number().int().min(1).max(69).optional(),
  agentId: z.union([id, z.literal('none'), z.literal('any')]).optional(),
  /** the orders given to this agency (the seller's agency line of the « Agent » filter) */
  confAgencyId: id.optional(),
  /** the managers' « Toutes / Non affectées / Affectées » (Nouvelles, En cours): no agent yet, or given to one */
  assigned: z.enum(['free', 'given']).optional(),
  /** one of the counters over the list (QUEUE_BUCKETS): only those orders */
  bucket: z.enum(['late', 'soon', 'ontime', 'old', 'now', 'later', 'postponed']).optional(),
  /** a team from the settings: its manager and its agents */
  teamId: z.string().max(40).optional(),
  /** « Agent manager » (the owner, 9 Dec 2026): the orders this manager or anyone under him holds */
  managerId: id.optional(),
  productId: id.optional(),
  variantId: id.optional(),
  channel: ListInput.shape.channel,
  from: DATE.optional(),
  to: DATE.optional(),
  /** the customer's score level (Top / Bon / À surveiller / Risqué / Nouveau) */
  level: z.enum(CLIENT_LEVELS).optional(),
  /** deadline: the call countdown (most urgent first), only for Nouvelles and En cours · score: the best customers first
   *  (desc: a customer we know is good, then a new one, then the ones to watch; the countdown decides between equals) */
  sort: z.enum(['created_at', 'confirmed_at', 'next_call_at', 'total', 'customer_name', 'deadline', 'score', 'last_recorded_call_at']).optional(),
  dir: z.enum(['asc', 'desc']).optional(),
  page: z.number().int().min(1).default(1),
  pageSize: z.number().int().min(1).max(REQUEST_LIMITS.rows).default(50),
});

export const DEFAULT_SORT: Record<ConfSub, { sort: 'created_at' | 'confirmed_at' | 'next_call_at' | 'deadline'; dir: 'asc' | 'desc' }> = {
  nouvelles: { sort: 'deadline', dir: 'asc' },
  attente: { sort: 'deadline', dir: 'asc' },
  confirmees: { sort: 'confirmed_at', dir: 'desc' },
  terminees: { sort: 'created_at', dir: 'desc' },
  livrees: { sort: 'confirmed_at', dir: 'desc' },
};

// ---------------------------------------------------------------- the counters over the lists
/**
 * The counters at the top of Nouvelles and En cours (the owner's design, 25 Nov 2026); each is a filter too.
 * - Nouvelles: « En retard » (its first call is past due: the row's chrono shows + in red, the banner's « en retard »),
 *   « À appeler vite » (due in the next 30 minutes), « À temps » (later, or the next call slot).
 * - En cours: « Plus de 36 h » (18 Dec 2026: there for too long, isOld), « Reportées » (the customer asked for another
 *   day), « Plus tard » (a time to come: a callback, the next slot), « À rappeler » (due now or late, a missed try too).
 */
export const QUEUE_BUCKETS = { nouvelles: ['late', 'soon', 'ontime'], attente: ['old', 'now', 'later', 'postponed'] } as const;
export type QueueBucket = (typeof QUEUE_BUCKETS)[keyof typeof QUEUE_BUCKETS][number];
const SOON = 30 * MIN;
/** before every clock (any moment in ms is far above it) */
const OLD_FIRST = -1e14;
export function bucketOf(sub: 'nouvelles' | 'attente', o: { confStatus: string }, d: DueInfo | undefined, now: number, old = false): QueueBucket {
  if (sub === 'nouvelles') {
    const dl = d?.deadline;
    // 'start': the clock starts at a later slot (nothing to do before)
    if (!dl || dl.m === 'start') return 'ontime';
    if (dl.t < now) return 'late';
    return dl.t - now <= SOON ? 'soon' : 'ontime';
  }
  if (old) return 'old';
  if (o.confStatus === 'postponed') return 'postponed';
  return d && (d.kind === 'later' || d.kind === 'first_next') ? 'later' : 'now';
}

/** The people of a team (its manager and agents); an unknown team matches nobody. */
const teamAgents = (ctx: Ctx, teamId: string) => teamMembers(ctx.db, teamId);
/** The people a list's « Équipe » filter keeps, undefined: no such filter. */
async function agentIdsOf(ctx: Ctx, i: { teamId?: string }): Promise<number[] | undefined> {
  return i.teamId ? await teamAgents(ctx, i.teamId) : undefined;
}

async function queueList(ctx: Ctx, i: z.infer<typeof QueueInput>) {
  const allowed = CONF_SUBS[i.sub] as readonly ConfStatus[];
  if (i.status && !allowed.includes(i.status)) throw bad('Statut hors de cette liste');
  const def = DEFAULT_SORT[i.sub];
  const day = (s: string) => Date.parse(s + 'T00:00:00Z') - 3_600_000;
  const queue = i.sub === 'nouvelles' || i.sub === 'attente';
  let sort = i.sort ?? def.sort;
  if (sort === 'deadline' && !queue) sort = 'created_at';
  const byDeadline = sort === 'deadline';
  const byScore = sort === 'score';
  const dir = i.dir ?? (i.sort ? (i.sort === 'total' || i.sort === 'score' ? 'desc' : 'asc') : def.dir);
  // « Toutes / Non affectées / Affectées » (the owner's ask, 25 Nov 2026): the managers' switch in Nouvelles and En
  // cours — the owner, the agent managers, a confirmation agency's chiefs; never a plain agent (he has his own orders)
  const split = queue && (ctx.session.isAdmin || isManager(ctx) || agencyLead(ctx));
  // sorted or filtered by something the database does not hold (the countdown, the score), or split in two: the whole
  // list (3000 at most), sorted here, then the page cut
  // (Nouvelles and En cours: always, their counters count the whole list)
  const whole = queue || byDeadline || byScore || !!i.level || split || !!i.assigned;
  const base = byDeadline || byScore ? (queue ? 'deadline' : def.sort === 'deadline' ? 'created_at' : def.sort) : sort;
  const stage = i.sub === 'confirmees' && i.stage ? STAGE_WHERE[i.stage] : null;
  const conf = (i.status ? [i.status] : [...allowed]).filter((s) => !stage?.conf || stage.conf.includes(s));
  // (a status and a stage that never meet: « Confirmée » and « Sans stock »)
  if (!conf.length) return { rows: [] as QueueRow[], total: 0, page: i.page, pageSize: i.pageSize, assign: null, buckets: null, tries: null, oldHours: null, missed: null };
  const found = await listOrders(ctx, {
    conf,
    follow: i.sub === 'livrees' ? ['delivered'] : stage ? stage.follow : i.sub === 'confirmees' ? [...NOT_SENT] : undefined,
    // Confirmées: until the delivery company has the parcel
    taken: i.sub === 'confirmees' ? false : undefined,
    q: i.q,
    wilayaId: i.wilayaId,
    agentId: i.sub === 'livrees' && !ctx.session.isAdmin && !isManager(ctx) && !agencyLead(ctx) ? ctx.session.profile.id : i.agentId,
    agentIds: await agentIdsOf(ctx, i),
    // « Agent manager »: the orders in his box or his whole team's (its manager box, or an older order's agent)
    managerTeam: i.managerId ? await managerTeam(ctx, i.managerId) : undefined,
    confAgencyId: i.confAgencyId,
    productId: i.productId,
    variantId: i.variantId,
    channel: i.channel,
    dateField: 'created_at',
    from: i.from ? isoT(day(i.from)) : undefined,
    to: i.to ? isoT(day(i.to) + DAY) : undefined,
    sort: base === 'deadline' ? 'created_at' : (base as Exclude<typeof sort, 'deadline' | 'score'>),
    dir: base === 'deadline' ? 'asc' : byScore ? def.dir : dir,
    page: whole ? 1 : i.page,
    pageSize: whole ? REQUEST_LIMITS.rows : i.pageSize,
  }, { queue: 'conf' });
  let due = new Map<number, DueInfo>();
  /** the shop's « annuler après N tentatives » (the dots of En cours) */
  let tries: number | null = null;
  const now = ctx.now();
  /** En cours: since when each order is there, the ones over the shop's hours, and the ones whose call was missed */
  const since = new Map<number, number>();
  const old = new Set<number>();
  const late = new Set<number>();
  /** the shop's « plus de N heures » (0: off), null elsewhere */
  let oldHours: number | null = null;
  if (queue) {
    const calls = await getSetting(ctx.db, 'calls');
    tries = calls.tries;
    const todo = await loadTodo(ctx.db, queueSql(ctx, 'conf'));
    due = computeDue(todo, calls, now);
    if (i.sub === 'attente') {
      const after = oldAfterMs(calls);
      oldHours = after / HOUR;
      const mine = todo.filter((o) => inEnCours(o.status));
      const at = await enCoursSince(ctx.db, mine.map((o) => o.id));
      for (const o of mine) {
        const t = at.get(o.id) ?? o.createdAt;
        since.set(o.id, t);
        if (isOld(o, t, now, after)) old.add(o.id);
        const w = callWindow(o, calls);
        if (w && w.end < now) late.add(o.id);
      }
    }
  }
  // the countdown that shows (a waiting order counts from the end of its first slot) — and before every countdown, the
  // orders over the shop's hours that can be called now, the oldest first (called in this slot: back to its next slot)
  const rank = (id: number) => {
    const d = due.get(id)?.deadline;
    if (old.has(id) && d?.m !== 'start') return OLD_FIRST + since.get(id)!;
    return d ? (d.m === 'start' ? d.e ?? d.t : d.t) : null;
  };
  let page: typeof found & { cut?: boolean } = found;
  let scoredAll = false;
  // (`cut`: more orders than the 3000 read, so a filter made here — level, agent, counter — did not see them all)
  /** the switch's numbers: orders of this list (its search and filters) with no agent yet / given to one */
  let assign: { free: number; given: number } | null = null;
  /** the counters over the list (its search, filters and switch), before one of them filters it */
  let buckets: Partial<Record<QueueBucket, number>> | null = null;
  /** En cours: of « À rappeler », the calls already missed */
  let missed: number | null = null;
  if (whole) {
    let all = [...found.rows];
    if (base === 'deadline') {
      const key = (id: number) => rank(id) ?? Number.POSITIVE_INFINITY;
      all.sort((a, b) => (key(a.id) - key(b.id)) * (byDeadline && dir === 'desc' ? -1 : 1) || a.id - b.id);
    }
    if (byScore || i.level) {
      all = await withClientScores(ctx, all);
      scoredAll = true;
      // a customer with no score here (a livreur's own view) is « nouveau »
      const lv = (o: Order) => o.clientScore?.level ?? 'new';
      if (i.level) all = all.filter((o) => lv(o) === i.level);
      if (byScore) {
        const rank = (o: Order) => LEVEL_RANK[lv(o)] * 1000 + (o.clientScore?.score ?? 60);
        // stable: between equals the countdown (or the list's own order) decides
        all = all.map((o, k) => ({ o, k })).sort((a, b) => (rank(b.o) - rank(a.o)) * (dir === 'asc' ? -1 : 1) || a.k - b.k).map((x) => x.o);
      }
    }
    if (split) assign = { free: all.filter((o) => !o.agentId).length, given: all.filter((o) => !!o.agentId).length };
    if (i.assigned) all = all.filter((o) => (i.assigned === 'free' ? !o.agentId : !!o.agentId));
    if (i.sub === 'nouvelles' || i.sub === 'attente') {
      const sub = i.sub;
      const of = new Map(all.map((o) => [o.id, bucketOf(sub, o, due.get(o.id), now, old.has(o.id))] as const));
      buckets = Object.fromEntries(QUEUE_BUCKETS[sub].map((k) => [k, 0]));
      for (const k of of.values()) buckets[k] = (buckets[k] ?? 0) + 1;
      if (sub === 'attente') missed = all.filter((o) => of.get(o.id) === 'now' && late.has(o.id)).length;
      if (i.bucket) all = all.filter((o) => of.get(o.id) === i.bucket);
    }
    page = { ...found, total: i.level || i.assigned || i.bucket ? all.length : found.total, page: i.page, pageSize: i.pageSize, rows: all.slice((i.page - 1) * i.pageSize, i.page * i.pageSize), cut: found.total > found.rows.length };
  }
  const vids = [...new Set(page.rows.flatMap((o) => o.items.map((it) => it.variantId).filter((v): v is number => !!v)))];
  const skuOf = new Map<number, string>();
  if (vids.length) for (const r of await ctx.db.query('SELECT id, sku FROM product_variants WHERE id = ANY($1)', [vids])) skuOf.set(num(r.id), r.sku);
  const who = await names(ctx.db);
  // stock: sum over the depots for each variant
  const stockOf = new Map<number, number>();
  if (vids.length) for (const r of await ctx.db.query('SELECT variant_id, sum(qty)::int AS q FROM stock WHERE variant_id = ANY($1) GROUP BY 1', [vids])) stockOf.set(num(r.variant_id), num(r.q));
  // statuses passed
  const oids = page.rows.map((o) => o.id);
  const passedOf = new Map<number, string[]>();
  /** the last call was « Occupé » (an action since 25 Nov 2026: the order stays « Tentative 0N », its line says « Occupé ») */
  const busyLast = new Set<number>();
  if (oids.length) {
    // (a « Tentative » made by « Occupé » shows « Occupé », one made by « Rappel » « À rappeler »: orders.ts › setConf)
    for (const r of await ctx.db.query(
      `SELECT order_id, array_agg(CASE WHEN data->>'busy' = 'true' THEN 'busy' WHEN data->>'callback' IS NOT NULL THEN 'callback' ELSE to_value END ORDER BY at, id) AS v
         FROM order_events WHERE kind = 'conf_status' AND order_id = ANY($1) GROUP BY 1`,
      [oids],
    )) {
      const v: string[] = (Array.isArray(r.v) ? r.v : String(r.v ?? '').replace(/[{}]/g, '').split(',')).filter(Boolean);
      passedOf.set(num(r.order_id), v.filter((x, k) => k === 0 || v[k - 1] !== x));
    }
    for (const r of await ctx.db.query(
      `SELECT DISTINCT ON (order_id) order_id, kind, to_value, data->>'busy' AS busy FROM order_events
        WHERE order_id = ANY($1) AND (kind = 'conf_status' OR (kind = 'call' AND to_value = 'busy')) ORDER BY order_id, at DESC, id DESC`,
      [oids],
    ))
      if (r.kind === 'call' || r.busy === 'true' || r.to_value === 'busy') busyLast.add(num(r.order_id));
  }
  const scored = scoredAll ? page.rows : await withClientScores(ctx, page.rows);
  const rot = queue ? await rotateTimes(ctx, 'conf', oids) : new Map<number, number>();
  const rows: QueueRow[] = scored.map((o) => ({
    ...o,
    skus: [...new Set(o.items.map((it) => (it.variantId ? skuOf.get(it.variantId) : undefined)).filter((s): s is string => !!s))],
    creatorName: o.createdBy ? who.get(o.createdBy) ?? null : null,
    deadline: due.get(o.id)?.deadline ?? null,
    dueKind: due.get(o.id)?.kind ?? null,
    stock: o.items.some((it) => it.variantId) ? (o.items.every((it) => !it.variantId || (stockOf.get(it.variantId) ?? 0) >= it.qty) ? 'ok' : 'short') : null,
    passed: passedOf.get(o.id) ?? [],
    rotateAt: rot.get(o.id) ?? null,
    lastBusy: busyLast.has(o.id),
    tries,
    since: since.get(o.id) ?? null,
    old: old.has(o.id),
    rank: queue ? rank(o.id) : null,
  }));
  return { ...page, rows, assign, buckets, tries, oldHours, missed };
}

// ---------------------------------------------------------------- the red box « plus de 36 h » (the superviseur gets involved)
export interface OldPerson {
  /** a<id> an agent · g<id> a confirmation agency (one line: its agents stay private to the seller) · none: no agent yet */
  key: string;
  kind: 'agent' | 'agency' | 'none';
  /** the agent's account here (an agency's chief: his account in this store); the agency's id */
  id: number | null;
  /** an agency's chief: the agent's id in the agency, the same in every seller's store (« Tous les vendeurs ») */
  aid: number | null;
  name: string;
  n: number;
  value: number;
  /** since when his oldest one is in En cours (ms) */
  since: number;
  /** his orders, the oldest first (« Donner à… » gives them all at once) */
  ids: number[];
  /** « Tous les vendeurs »: the same, seller by seller (fanout.ts) */
  at?: { seller: { id: number; name: string }; ids: number[] }[];
}

/**
 * The orders over the shop's hours in En cours, person by person, for who leads: the owner and the administrators (an
 * agency is one line, its agents stay private), an agent manager his team's, an agency's chief and chefs d'équipe
 * theirs. The same orders as « Plus de 36 h » over the list.
 */
export async function oldOrders(ctx: Ctx): Promise<{ hours: number; n: number; value: number; people: OldPerson[] }> {
  const now = ctx.now();
  const after = oldAfterMs(await getSetting(ctx.db, 'calls'));
  const none = { hours: after / HOUR, n: 0, value: 0, people: [] as OldPerson[] };
  if (!after) return none;
  const rows = await ctx.db.query(`SELECT id, agent_id, conf_agency_id, total, next_call_at, created_at FROM sales o WHERE conf_status = ANY($1)${statsSql(ctx, 'o')}`, [EN_COURS]);
  const at = await enCoursSince(ctx.db, rows.map((r: any) => num(r.id)));
  const list = rows
    .map((r: any) => ({ id: num(r.id), agentId: numOrNull(r.agent_id), agencyId: numOrNull(r.conf_agency_id), total: num(r.total), nextCallAt: isoOrNull(r.next_call_at), since: at.get(num(r.id)) ?? Date.parse(iso(r.created_at)) }))
    .filter((o) => isOld(o, o.since, now, after))
    .sort((a, b) => a.since - b.since || a.id - b.id);
  if (!list.length) return none;
  const AP = await agencyPeople(ctx);
  const storeSide = agencyOf(ctx) === null;
  const [who, agencies] = await Promise.all([names(ctx.db), storeSide && list.some((o) => o.agencyId !== null) ? agencyNames(ctx) : Promise.resolve([])]);
  const people = new Map<string, OldPerson>();
  for (const o of list) {
    const ag = storeSide ? o.agencyId : null;
    const key = ag !== null ? `g${ag}` : o.agentId !== null ? `a${AP?.get(o.agentId) ?? o.agentId}` : 'none';
    const p = people.get(key) ?? {
      key,
      kind: ag !== null ? ('agency' as const) : o.agentId !== null ? ('agent' as const) : ('none' as const),
      id: ag ?? o.agentId,
      aid: ag === null && o.agentId !== null ? AP?.get(o.agentId) ?? null : null,
      name: ag !== null ? agencies.find((a) => a.id === ag)?.name ?? '—' : o.agentId !== null ? who.get(o.agentId) ?? '—' : '',
      n: 0,
      value: 0,
      since: o.since,
      ids: [],
    };
    p.n++;
    p.value += o.total;
    p.ids.push(o.id);
    people.set(key, p);
  }
  return { hours: after / HOUR, n: list.length, value: list.reduce((s, o) => s + o.total, 0), people: [...people.values()].sort((a, b) => b.n - a.n || a.since - b.since) };
}

// ---------------------------------------------------------------- KPI blocks
/**
 * What « Statistiques » count: the same orders as the person's lists (owner's choice, 27 Nov 2026 — Confirmation in three
 * views). The Super admin view (the owner, the administrators): every order of the shop; the Admin view (an agent
 * manager): his team's and the ones no agent has yet, never another manager's team (82 in the numbers and 50 in his list
 * before). `alias`: the table's name or alias in the query ('sales' when it has none).
 */
const statsSql = (ctx: Ctx, alias: string) => andSql(queueSql(ctx, 'conf', alias));

async function firstCall(ctx: Ctx, i: KfInput) {
  const now = ctx.now();
  const calls = await getSetting(ctx.db, 'calls');
  const R = kfRange(now, i);
  const made = await ctx.db.query(
    `SELECT id, ref, customer_name, created_at, assigned_at, agent_id, conf_status FROM sales
      WHERE ((created_at >= $1 AND created_at < $2) OR conf_status IN ('new','to_check'))${statsSql(ctx, 'sales')}`,
    [isoT(R.a - DAY), isoT(R.b)],
  );
  const all = made.map((r: any) => {
    const created = Date.parse(iso(r.created_at));
    const assigned = r.agent_id && r.assigned_at ? Date.parse(iso(r.assigned_at)) : null;
    const r0 = assigned && assigned > created ? assigned : created;
    return { id: num(r.id), ref: r.ref as string, name: r.customer_name as string, agentId: numOrNull(r.agent_id), created, r: r0, s: workStart(r0, calls), status: r.conf_status as ConfStatus };
  });
  const first = new Map<number, { at: number; by: number }>();
  const idList = all.map((o) => o.id);
  for (let k = 0; k < idList.length; k += 1000) {
    const ev = await ctx.db.query(
      `SELECT DISTINCT ON (order_id) order_id, at, user_id FROM order_events
        WHERE kind = 'conf_status' AND user_id IS NOT NULL AND order_id = ANY($1) ORDER BY order_id, at`,
      [idList.slice(k, k + 1000)],
    );
    for (const e of ev) first.set(num(e.order_id), { at: Date.parse(iso(e.at)), by: num(e.user_id) });
  }
  // called in the period
  const groups = new Map<string, typeof all>();
  for (const o of all) {
    const g = String(o.agentId ?? '');
    if (!groups.has(g)) groups.set(g, []);
    groups.get(g)!.push(o);
  }
  const called: { d: number; ok: boolean }[] = [];
  for (const g of groups.values())
    for (const x of g) {
      const f = first.get(x.id);
      if (!f) continue;
      // date de création: orders created in the period · changement de statut: first call made in the period
      if (i.basis === 'created' ? x.created < R.a || x.created >= R.b : f.at < R.a || f.at >= R.b) continue;
      const newer = g.filter((y) => y.r > x.r && y.s <= f.at).length;
      const due = Math.min(x.s + (calls.firstMinutes + newer * calls.paceMinutes) * MIN, x.s + DAY);
      called.push({ d: Math.max(0, (f.at - x.s) / MIN), ok: f.at <= due });
    }
  // waiting now
  const todo = await loadTodo(ctx.db, queueSql(ctx, 'conf'));
  const waitingRows = todo.filter((o) => (o.status === 'new' || o.status === 'to_check') && o.attempts === 0 && !o.nextCallAt && !first.has(o.id));
  const due = computeDue(waitingRows, calls, now);
  const waiting = waitingRows.map((o) => ({ o, s: due.get(o.id)!.start, at: due.get(o.id)!.at ?? o.start }));
  const late = waiting.filter((x) => now > x.at).length;
  const oldest = waiting.filter((x) => x.s <= now).sort((a, b) => a.s - b.s)[0] ?? null;
  const ds = called.map((x) => x.d);
  const bounds = [5, 15, 30, 60, Infinity];
  const buckets = bounds.map(() => 0);
  for (const d of ds) buckets[bounds.findIndex((b) => d <= b)]++;
  return {
    waiting: waiting.length,
    waitingNoAgent: waiting.filter((x) => !x.o.agentId).length,
    late,
    oldest: oldest ? { id: oldest.o.id, ref: oldest.o.ref, name: oldest.o.name, since: isoT(oldest.s) } : null,
    received: all.filter((o) => o.created >= R.a && o.created < R.b && o.status !== 'duplicate').length,
    called: called.length,
    onTime: called.filter((x) => x.ok).length,
    medianMin: median(ds),
    under5: ds.filter((d) => d <= 5).length,
    buckets,
    firstMinutes: calls.firstMinutes,
  };
}

// ---------------------------------------------------------------- Nouvelles › Statistiques (27 Nov 2026)
/** A first call that found the client: he answered (confirmed, said no, asked to postpone, out of stock, « never ordered »). */
const REACHED_FIRST = ['confirmed', 'cancelled', 'postponed', 'no_stock', 'fake'];
/** First changes that are not a call: an order put back to « Nouvelle » / « À vérifier », or marked as a duplicate. */
const NOT_A_CALL = ['new', 'to_check', 'duplicate'];
export interface NvSum {
  /** orders that came in (duplicates left out) */
  received: number;
  /** first calls made */
  called: number;
  under5: number;
  onTime: number;
  /** minutes, the middle value (null: no call) */
  median: number | null;
  /** first calls where the client answered */
  reached: number;
  /** first calls that confirmed the order */
  converted: number;
  /** an agency's chief: each first call's minutes (« Tous les vendeurs » makes the median of every seller's again) */
  ds?: number[];
}
export interface NvAgent extends Omit<NvSum, 'received'> {
  id: number;
  name: string;
  /** his orders waiting for their first call past the deadline, now */
  late: number;
}
export interface NvTeam extends NvSum {
  key: string;
  /** 'none': what no team has (orders with no agent yet, people in no team); 'seller': a seller of an agency */
  kind: 'team' | 'agency' | 'none' | 'seller';
  /** a seller's store id (an agency's « Par vendeur ») */
  id?: number;
  name: string;
  /** agents who made a first call today (null: an agency — its agents stay private) */
  agents: number | null;
  late: number;
  /** orders waiting for a first call that no agent has yet (null: a team of the store — those orders belong to no team) */
  unassigned: number | null;
}

type Teams = SettingsMap['teams'];
/**
 * A team the director (the store's owner, an administrator) opened from his teams table: what its manager sees in his
 * lists (confSeeSql) — his agents' orders and the ones no agent has yet. No team opened: everything in view.
 */
function teamView(T: Teams, key: string | undefined) {
  const opened = key ? T.find((t) => `t${t.id}` === key) ?? null : null;
  const membersOf = (t: Teams[number]) => new Set<number>([...(t.managerId ? [t.managerId] : []), ...t.agentIds]);
  const mine = opened ? membersOf(opened) : null;
  const inView = (agentId: number | null, _agencyId: number | null) => !mine || agentId === null || mine.has(agentId);
  return { opened, membersOf, inView };
}

/**
 * Nouvelles › Statistiques, as the owner's sketches (27 Nov 2026, « Agent manager view » and « Teams director view »):
 * today only, live, no filters. The first calls made today (by status change) and the orders that came in today; the
 * same numbers yesterday at the same hour (the arrows); what waits right now; one line per agent. The store's owner and
 * administrators get all the teams together and each team side by side — his own teams, and each confirmation agency as
 * one line whose agents stay private — and the load per agent; `team` (one of his teams): that team's manager view.
 */
async function nouvellesStats(ctx: Ctx, i: { team?: string; per?: z.infer<typeof KfInput>['per']; from?: string; to?: string } = {}) {
  const now = ctx.now();
  const calls = await getSetting(ctx.db, 'calls');
  const day = algiersDayStart(now);
  // the period (the owner, 1 Dec 2026: « with dates… even confirmation, so we can track »): today by default, compared
  // with yesterday at the same hour; another period is compared with the one just before it, of the same length
  const dated = !!i.per && i.per !== 'today';
  const R = dated ? kfRange(now, { per: i.per!, from: i.from, to: i.to }) : { a: day, b: now + 1 };
  const span = Math.max(1, R.b - R.a);
  const director = isShopOwner(ctx.session) && agencyOf(ctx) === null;
  const T = director ? await getSetting(ctx.db, 'teams') : [];
  const { opened, membersOf, inView } = teamView(T, director ? i.team : undefined);
  // an agency's chief or chef d'équipe: his agency's orders and people are his team's (AP: their ids in the agency)
  const AP = await agencyPeople(ctx);
  const ownA = AP ? agencyOf(ctx) : null;
  const ours = (by: number) => !AP || AP.has(by);
  const rows = await ctx.db.query(
    `SELECT id, created_at, assigned_at, agent_id, conf_status, conf_agency_id FROM sales
      WHERE (created_at >= $1 OR conf_status IN ('new','to_check'))${statsSql(ctx, 'sales')}`,
    [isoT(Math.min(day - 3 * DAY, R.a - span - DAY))],
  );
  const all = rows
    .map((r: any) => {
      const created = Date.parse(iso(r.created_at));
      const assigned = r.agent_id && r.assigned_at ? Date.parse(iso(r.assigned_at)) : null;
      const r0 = assigned && assigned > created ? assigned : created;
      return { id: num(r.id), agentId: numOrNull(r.agent_id), agencyId: numOrNull(r.conf_agency_id), created, r: r0, s: workStart(r0, calls), status: r.conf_status as ConfStatus };
    })
    .filter((o) => inView(o.agentId, o.agencyId));
  const agencyOfOrder = new Map(all.map((o) => [o.id, o.agencyId]));
  // each order's first call: the first change of its confirmation status made by a person (not a duplicate mark)
  const first = new Map<number, { at: number; by: number; to: string }>();
  const idList = all.map((o) => o.id);
  for (let k = 0; k < idList.length; k += 1000) {
    const ev = await ctx.db.query(
      `SELECT DISTINCT ON (order_id) order_id, at, user_id, to_value FROM order_events
        WHERE kind = 'conf_status' AND user_id IS NOT NULL AND order_id = ANY($1) AND NOT (to_value = ANY($2)) ORDER BY order_id, at`,
      [idList.slice(k, k + 1000), NOT_A_CALL],
    );
    for (const e of ev) first.set(num(e.order_id), { at: Date.parse(iso(e.at)), by: num(e.user_id), to: String(e.to_value ?? '') });
  }
  type Call = { at: number; by: number; d: number; ok: boolean; reached: boolean; converted: boolean; agencyId: number | null };
  const made: Call[] = [];
  const groups = new Map<string, typeof all>();
  for (const o of all) {
    const g = String(o.agentId ?? '');
    if (!groups.has(g)) groups.set(g, []);
    groups.get(g)!.push(o);
  }
  for (const g of groups.values())
    for (const x of g) {
      const f = first.get(x.id);
      if (!f) continue;
      // on time: within the first-call minutes, + the pace for each newer order called before it (as « Appel à temps »)
      const newer = g.filter((y) => y.r > x.r && y.s <= f.at).length;
      const due = Math.min(x.s + (calls.firstMinutes + newer * calls.paceMinutes) * MIN, x.s + DAY);
      made.push({ at: f.at, by: f.by, d: Math.max(0, (f.at - x.s) / MIN), ok: f.at <= due, reached: REACHED_FIRST.includes(f.to), converted: f.to === 'confirmed', agencyId: x.agencyId });
    }
  type Ord = (typeof all)[number];
  const W0 = { a: R.a, b: Math.min(R.b, now + 1) };
  const W1 = dated ? { a: R.a - span, b: R.a } : { a: day - DAY, b: now - DAY + 1 };
  const sumOf = (cs: Call[], received: number): NvSum => {
    const ds = cs.map((c) => c.d);
    return {
      received,
      called: cs.length,
      under5: ds.filter((d) => d <= 5).length,
      onTime: cs.filter((c) => c.ok).length,
      median: median(ds),
      reached: cs.filter((c) => c.reached).length,
      converted: cs.filter((c) => c.converted).length,
      ...(AP ? { ds } : {}),
    };
  };
  const inW = (w: { a: number; b: number }, t: number) => t >= w.a && t < w.b;
  const newIn = (w: { a: number; b: number }, keepO: (o: Ord) => boolean = () => true) => all.filter((o) => inW(w, o.created) && o.status !== 'duplicate' && keepO(o)).length;
  const sum = (w: { a: number; b: number }) => sumOf(made.filter((c) => inW(w, c.at)), newIn(w));
  // what waits right now (the orders never called yet)
  const todo = await loadTodo(ctx.db, queueSql(ctx, 'conf'));
  const waitingRows = todo.filter((o) => (o.status === 'new' || o.status === 'to_check') && o.attempts === 0 && !o.nextCallAt && !first.has(o.id));
  const dueW = computeDue(waitingRows, calls, now);
  const waiting = waitingRows
    .map((o) => ({ agentId: o.agentId, agencyId: agencyOfOrder.get(o.id) ?? null, late: now > (dueW.get(o.id)!.at ?? o.start) }))
    .filter((w) => inView(w.agentId, w.agencyId));
  const live = { waiting: waiting.length, late: waiting.filter((w) => w.late).length, noAgent: waiting.filter((w) => w.agentId === null).length };
  // one line per agent: the store's own agents (an agency's agents stay private: never a line here) — for an agency's
  // chief, his agency's agents
  const who = await names(ctx.db);
  const today = made.filter((c) => inW(W0, c.at) && c.agencyId === ownA && ours(c.by));
  const ids = new Set<number>([...today.map((c) => c.by), ...waiting.filter((w) => w.late && w.agentId !== null && w.agencyId === ownA && ours(w.agentId)).map((w) => w.agentId!)]);
  const agents: NvAgent[] = [...ids]
    .map((id) => {
      const x = sumOf(today.filter((c) => c.by === id), 0);
      return { id: AP ? AP.get(id)! : id, name: who.get(id) ?? '—', called: x.called, under5: x.under5, onTime: x.onTime, median: x.median, reached: x.reached, converted: x.converted, ...(x.ds ? { ds: x.ds } : {}), late: waiting.filter((w) => w.late && w.agentId === id).length };
    })
    .sort((a, b) => b.called - a.called || a.name.localeCompare(b.name));
  // the store's owner and administrators (not inside one of his teams): each team side by side, the load per agent
  const dir = director && !opened;
  let teams: NvTeam[] | null = null;
  let allTeams: NvTeam | null = null;
  let perAgent: { orders: number; agents: number; ids?: number[] } | null = null;
  let perAgentPrev: { orders: number; agents: number; ids?: number[] } | null = null;
  if (AP) {
    // an agency's chief: the load too — the agency's new orders ÷ its agents who made a first call — and who they are
    const load = (w: { a: number; b: number }) => {
      const on = new Set(made.filter((c) => inW(w, c.at) && c.agencyId === ownA && ours(c.by)).map((c) => AP.get(c.by)!));
      return { orders: newIn(w, (o) => o.agencyId === ownA), agents: on.size, ids: [...on] };
    };
    perAgent = load(W0);
    perAgentPrev = load(W1);
  }
  if (dir) {
    // the load: the store's own new orders ÷ its agents who made a first call (now, and yesterday at the same hour)
    const load = (w: { a: number; b: number }) => ({
      orders: newIn(w, (o) => o.agencyId === null),
      agents: new Set(made.filter((c) => inW(w, c.at) && c.agencyId === null).map((c) => c.by)).size,
    });
    perAgent = load(W0);
    perAgentPrev = load(W1);
    const own = new Set(today.map((c) => c.by));
    const A = await agencyNames(ctx);
    const built = [
      ...T.map((t) => {
        const m = membersOf(t);
        const cs = made.filter((c) => inW(W0, c.at) && c.agencyId === null && m.has(c.by));
        const row: NvTeam = {
          key: `t${t.id}`,
          kind: 'team',
          name: t.name,
          ...sumOf(cs, newIn(W0, (o) => o.agencyId === null && o.agentId !== null && m.has(o.agentId))),
          agents: [...own].filter((id) => m.has(id)).length,
          late: waiting.filter((w) => w.late && w.agencyId === null && w.agentId !== null && m.has(w.agentId)).length,
          unassigned: null,
        };
        return { row, cs };
      }),
      ...A.map((a) => {
        const cs = made.filter((c) => inW(W0, c.at) && c.agencyId === a.id);
        const row: NvTeam = {
          key: `a${a.id}`,
          kind: 'agency',
          name: a.name,
          ...sumOf(cs, newIn(W0, (o) => o.agencyId === a.id)),
          agents: null,
          late: waiting.filter((w) => w.late && w.agencyId === a.id).length,
          unassigned: waiting.filter((w) => w.agencyId === a.id && w.agentId === null).length,
        };
        return { row, cs };
      }),
    ].filter((x) => x.row.kind === 'team' || x.row.received || x.row.called);
    // what no team has: the orders no agent has yet, the people in no team — one line, so the lines add up to the cards
    const inTeams = new Set<number>(T.flatMap((t) => [...membersOf(t)]));
    const restCs = made.filter((c) => inW(W0, c.at) && c.agencyId === null && !inTeams.has(c.by));
    const restRec = newIn(W0, (o) => o.agencyId === null && (o.agentId === null || !inTeams.has(o.agentId)));
    const restWait = waiting.filter((w) => w.agencyId === null && (w.agentId === null || !inTeams.has(w.agentId)));
    if (restCs.length || restRec || restWait.length)
      built.push({
        row: { key: 'none', kind: 'none', name: '', ...sumOf(restCs, restRec), agents: [...own].filter((x) => !inTeams.has(x)).length, late: restWait.filter((w) => w.late).length, unassigned: restWait.filter((w) => w.agentId === null).length },
        cs: restCs,
      });
    teams = built.map((x) => x.row);
    // « Toutes les équipes »: the lines above added up (every call once), never an average of the teams
    const union = [...new Set(built.flatMap((x) => x.cs))];
    allTeams = {
      key: 'all',
      kind: 'team',
      name: '',
      ...sumOf(union, teams.reduce((s, r) => s + r.received, 0)),
      agents: teams.reduce((s, r) => s + (r.agents ?? 0), 0),
      late: teams.reduce((s, r) => s + r.late, 0),
      unassigned: live.noAgent,
    };
  }
  return {
    firstMinutes: calls.firstMinutes,
    today: sum(W0),
    prev: sum(W1),
    live,
    agents,
    /** the agent table's « Équipe » line: every call of those agents added up (an agency's calls are not in it) */
    agentsTotal: sumOf(today, 0),
    director: dir,
    /** the team the director opened (its manager view), or null */
    team: opened ? { key: `t${opened.id}`, name: opened.name } : null,
    perAgent,
    perAgentPrev,
    teams,
    allTeams,
    /** an agency's chief or chef d'équipe (his agency's numbers) */
    agency: AP !== null,
    /** « Tous les vendeurs » of an agency: each seller side by side, and all of them (fanout.ts; one store: none) */
    sellers: null as NvTeam[] | null,
    allSellers: null as NvTeam | null,
  };
}

// ---------------------------------------------------------------- En cours › Statistiques (27 Nov 2026; his mix, 19 Dec 2026)
// The owner, 19 Dec 2026, out of 5 pictures: « Mix between 3 and 2 », then « Add join rate and mid join tentative ».
// His design 3: how long the orders of En cours have been there. His design 2: the ones called today, the ones left, and
// which to call first. Then, over the days he picks, the clients reached (« taux de joints »), at which call (the middle
// number, the average under it), and what En cours saved (his « taux de conversion », 18 Dec 2026). It takes the place of
// the cards of 27 Nov (calls, on time, « how today's closed orders ended ») and of the « Taux de conversion » block.
// Every number opens its orders (enCoursOrders): both read the same loaders, so a number and its list never differ.
//
// Its filters (the owner, 19 Dec 2026: « ADD FILTER PER DATE IN STATISTIC IN ENCOUR AND ADD PER PRODUCT PER TEAM PER AGENT
// PER SELER »): the dates, a team, an agent, a product — and, in an agency's « Tous les vendeurs », a seller (the request's
// own `shops`: agencywork.ts › sellerCall). Every number of the page and its orders follow them; the table is per agent,
// per team, per product or per seller.

/** How an order leaves En cours: confirmed (also « sans stock »), cancelled, a fake, a wrong number. */
const EC_CLOSED = ['confirmed', 'no_stock', 'cancelled', 'fake', 'wrong_number'];
/** Closed without ever reaching the client: cancelled after the tries with no answer (or « injoignable »), a wrong number. */
const neverReached = (to: string, note: string | null) =>
  to === 'wrong_number' || (to === 'cancelled' && (noAnswerNote(note) || reasonCode(note) === 'unreachable' || /^\s*(pas de r[ée]ponse|no answer)/i.test(note ?? '')));

/** Who holds an order: its agent, its agency. */
type Held = { agentId: number | null; agencyId: number | null };
/** … the chef whose box it waits in (« Assigner un manager »: no agent yet), and its products (read only when needed). */
type EcHeld = Held & { managerId: number | null; prods: { id: number; name: string }[] };
/** A line of the table (the owner, 4 Dec 2026: « by agency or by team member »): an agent (an agency's chief: his id in
 *  the agency), an agency (its agents private), a seller of an agency — and the orders nobody has, so the lines always
 *  add up to the cards. Per team: a team, the agents of no team. Per product: an order is on each of its products' lines. */
export interface EcWho {
  key: string;
  kind: 'agent' | 'agency' | 'none' | 'seller' | 'team' | 'noteam' | 'product';
  /** an agent's id, a product's, a seller's store id */
  id?: number;
  name: string;
  /** a product, when several sellers are together: its seller's name (fanout.ts) */
  of?: string;
  /** the store's owner and administrators, an agency's chief: the team this agent is in (the table groups them, team by team) */
  team: { key: string; name: string } | null;
}

/** What the page's filters keep. One input for its three requests: a number and its list never differ. */
const EcInput = z.object({
  /** a team (t3: its people, and everyone under its chef) — the store's owner: or a confirmation agency (a2) */
  team: z.string().max(40).optional(),
  /** an agent: his id in the store (an agency's chief: in the agency, the same in every seller's store) */
  agent: id.optional(),
  /** the orders with this product… */
  product: id.optional(),
  /** … and the seller's store it is in (« Tous les vendeurs »: a product is one store's, the others have none of it) */
  shop: id.optional(),
  /** the table's lines (per seller: fanout.ts gives them next to these) */
  by: z.enum(['people', 'team', 'product']).default('people'),
  /** the days: what became of the orders over them (the last 7 by default)… */
  per: KfInput.shape.per.unwrap().default('7'),
  from: DATE.optional(),
  to: DATE.optional(),
  /** … and what waits too: only the orders that entered En cours then (false: all of them, whatever their day) */
  dated: z.boolean().default(false),
});
type EcInput = z.infer<typeof EcInput>;

/** A team as this page reads it: its own people (who leads others is in his own team, never in his chef's: each person is
 *  in one team, so the lines add up), and everyone under its chef, down the tree. */
interface EcTeam {
  key: string;
  name: string;
  own: Set<number>;
  all: Set<number>;
}
/**
 * The teams to look at one by one, their people by the ids the teams know them by: the store's owner and administrators,
 * every team of the store; an agency's chief, every team of the agency (ctx.agencyTeams); a chef d'équipe with other
 * chefs under him (team levels, 8 Dec 2026), his own and theirs. A chef with agents only has one team: none to pick.
 */
async function ecTeams(ctx: Ctx): Promise<EcTeam[]> {
  const own = agencyOf(ctx) === null;
  const all = own ? await getSetting(ctx.db, 'teams') : (ctx.agencyTeams ?? []);
  const mine = own && !isShopOwner(ctx.session) ? teamsUnder(all, Number(ctx.session.profile.id)) : all;
  // (a team left with nobody in it: its chef is one of his own chef's people again)
  const leads = new Set(all.flatMap((t) => (t.managerId && t.agentIds.length ? [Number(t.managerId)] : [])));
  return mine.map((t) => {
    const chef = t.managerId ? [Number(t.managerId)] : [];
    const under = t.agentIds.map(Number);
    return {
      key: `t${t.id}`,
      name: t.name,
      own: new Set([...chef.filter((c) => leads.has(c) || bossOf(all, c) === null), ...under.filter((a) => !leads.has(a))]),
      all: new Set([...chef, ...under, ...chef.flatMap((c) => underOf(all, c))]),
    };
  });
}

/**
 * Whose orders, for who looks and with the filters picked: a manager his agents, an agency's chief or chef d'équipe his
 * agency's, the store's owner and administrators every agent of the store, team by team, and each agency. An order is on
 * one line per agent and per team: its agent's — no agent yet, the chef's whose box it waits in.
 */
async function ecView(ctx: Ctx, i: EcInput) {
  const own = agencyOf(ctx);
  const director = isShopOwner(ctx.session) && own === null;
  const A = new Map((own === null ? await agencyNames(ctx) : []).map((a) => [a.id, a.name]));
  const AP = await agencyPeople(ctx);
  const who = await names(ctx.db);
  const T = await ecTeams(ctx);
  const opened = T.find((t) => t.key === i.team) ?? null;
  const agency = director ? ([...A.keys()].find((a) => `a${a}` === i.team) ?? null) : null;
  /** a person by the id the teams know him by: an agency's people by their id in the agency */
  const pid = (p: number | null) => (p === null ? null : AP ? (AP.get(p) ?? null) : p);
  // an agency's agents are nobody else's to see: on the store's side, its orders are one line (and in none of its teams)
  const theirs = (o: Held) => own === null && o.agencyId !== null;
  /** who answers for an order in the teams */
  const holder = (o: EcHeld) => (theirs(o) ? null : pid(o.agentId ?? o.managerId));
  const teamOf = (o: EcHeld) => {
    const p = holder(o);
    return p === null ? null : (T.find((t) => t.own.has(p)) ?? null);
  };
  const agencyLine = (o: Held): EcWho => ({ key: `a${o.agencyId}`, kind: 'agency', name: A.get(o.agencyId!) ?? '—', team: null });
  /** the line an order is on, per agent */
  const personLine = (o: EcHeld): EcWho => {
    if (theirs(o)) return agencyLine(o);
    const t = teamOf(o);
    const team = t && { key: t.key, name: t.name };
    const p = pid(o.agentId);
    if (p === null) return { key: team ? `n${team.key}` : 'none', kind: 'none', name: '', team };
    return { key: `u${p}`, kind: 'agent', id: p, name: who.get(o.agentId!) ?? '—', team };
  };
  /** … and per team */
  const teamLine = (o: EcHeld): EcWho => {
    if (theirs(o)) return agencyLine(o);
    const t = teamOf(o);
    if (t) return { key: t.key, kind: 'team', name: t.name, team: null };
    return pid(o.agentId) === null ? { key: 'none', kind: 'none', name: '', team: null } : { key: 'noteam', kind: 'noteam', name: '', team: null };
  };
  const linesOf = (o: EcHeld): EcWho[] =>
    i.by === 'product'
      ? o.prods.filter((p) => !i.product || p.id === i.product).map((p) => ({ key: `p${p.id}`, kind: 'product', id: p.id, name: p.name, team: null }))
      : [i.by === 'team' ? teamLine(o) : personLine(o)];
  return {
    opened: opened ? { key: opened.key, name: opened.name } : agency !== null ? { key: `a${agency}`, name: A.get(agency)! } : null,
    director: director && !opened && agency === null,
    agency: AP !== null,
    who,
    /** the team picked */
    inView: (o: EcHeld) => {
      if (agency !== null) return o.agencyId === agency;
      const p = opened && holder(o);
      return !opened || (p !== null && opened.all.has(p));
    },
    /** the agent and the product picked */
    keep: (o: EcHeld) => {
      const p = i.agent ? personLine(o) : null;
      return (!p || (p.kind === 'agent' && p.id === i.agent)) && (!i.product || ((!i.shop || i.shop === ctx.shop?.id) && o.prods.some((x) => x.id === i.product)));
    },
    linesOf,
    /** is an order behind this line of the table: `all`, one line (u12, a2, p40, none), or a whole team (t3) */
    onLine: (key: string) => (o: EcHeld) => key === 'all' || personLine(o).key === key || teamLine(o).key === key || o.prods.some((p) => `p${p.id}` === key),
    /** what the filters offer: the teams, then the agents and the products of these orders (before the two are picked) */
    teams: [...T.map((t) => ({ key: t.key, name: t.name, kind: 'team' as const })), ...(director ? [...A].map(([a, name]) => ({ key: `a${a}`, name, kind: 'agency' as const })) : [])],
    choices: (orders: EcHeld[]) => {
      const sorted = <X extends { id: number; name: string }>(xs: X[]) => [...new Map(xs.map((x) => [x.id, x])).values()].sort((a, b) => a.name.localeCompare(b.name));
      return {
        agents: sorted(orders.flatMap((o) => { const p = personLine(o); return p.kind === 'agent' ? [{ id: p.id!, name: p.name }] : []; })),
        /** (`seller`: whose product it is, in « Tous les vendeurs »: fanout.ts) */
        products: sorted(orders.flatMap((o) => o.prods)) as { id: number; name: string; seller?: { id: number; name: string } }[],
      };
    },
  };
}
type EcView = Awaited<ReturnType<typeof ecView>>;
/** The lines of the table: these orders, line by line. */
function ecLines<O extends EcHeld>(v: EcView, orders: O[]): { who: EcWho; orders: O[] }[] {
  const m = new Map<string, { who: EcWho; orders: O[] }>();
  for (const o of orders)
    for (const w of v.linesOf(o)) {
      const l = m.get(w.key);
      if (l) l.orders.push(o);
      else m.set(w.key, { who: w, orders: [o] });
    }
  return [...m.values()];
}
/** The products of these orders. */
async function ecProducts(db: Db, ids: number[]): Promise<Map<number, EcHeld['prods']>> {
  const out = new Map<number, EcHeld['prods']>();
  for (let k = 0; k < ids.length; k += 1000)
    for (const r of await db.query(`SELECT DISTINCT i.order_id, p.id, p.name FROM order_items i JOIN products p ON p.id = i.product_id WHERE i.order_id = ANY($1) ORDER BY i.order_id, p.id`, [ids.slice(k, k + 1000)])) {
      const o = num(r.order_id);
      const p = { id: num(r.id), name: String(r.name) };
      if (out.has(o)) out.get(o)!.push(p);
      else out.set(o, [p]);
    }
  return out;
}

/** What waits in En cours now: the cards, and each line of the table. */
export interface EcSum {
  /** every order of the tab */
  inProgress: number;
  /** waiting for the time picked with the customer (« Rappel », « Reportée » to come): in none of the numbers below */
  wait: number;
  /** the others by how long they have been there, the 4 ages (encours.ts › ageOf), and what each age is worth (DA) */
  ages: number[];
  ageValue: number[];
  /** of them, over the shop's hours, and what they are worth (the hours turned off: none — so « Tous les vendeurs » adds up
   *  each seller's own rule) */
  old: number;
  oldValue: number;
  /** of them too, called today, and still to call today (encours.ts › leftToday) */
  called: number;
  left: number;
}
/** The orders of the En cours tab, as the statistics read them: the ones the filters keep, and what the filters offer. */
async function ecLive(ctx: Ctx, i: EcInput, v: EcView) {
  const now = ctx.now();
  const after = oldAfterMs(await getSetting(ctx.db, 'calls'));
  const hours = ageHours(after);
  const inTab = await ctx.db.query(
    `SELECT id, ref, agent_id, conf_agency_id, conf_manager_id, total, conf_status, attempts, next_call_at, last_call_at, created_at FROM sales o WHERE conf_status = ANY($1)${statsSql(ctx, 'o')}`,
    [EN_COURS],
  );
  const ids = inTab.map((r: any) => num(r.id));
  const since = await enCoursSince(ctx.db, ids);
  const prods = await ecProducts(ctx.db, ids);
  const all = inTab
    .map((r: any) => {
      const id = num(r.id);
      const createdAt = iso(r.created_at);
      const t = { nextCallAt: isoOrNull(r.next_call_at), lastCallAt: isoOrNull(r.last_call_at), createdAt };
      const wait = waitsForTime(t, now);
      const from = since.get(id) ?? Date.parse(createdAt);
      return {
        id,
        ref: String(r.ref ?? ''),
        agentId: numOrNull(r.agent_id),
        agencyId: numOrNull(r.conf_agency_id),
        managerId: numOrNull(r.conf_manager_id),
        prods: prods.get(id) ?? [],
        total: num(r.total),
        status: String(r.conf_status),
        attempts: num(r.attempts),
        ...t,
        since: from,
        wait,
        age: wait ? -1 : ageOf(now - from, hours),
        old: isOld(t, from, now, after),
        left: leftToday(t, now),
        ...callWhy(t),
      };
    })
    .filter(v.inView);
  // the days picked: the orders that entered En cours then, as « Sauvées » counts them
  const R = i.dated ? kfRange(now, i) : null;
  const rows = all.filter((o) => v.keep(o) && (!R || (o.since >= R.a && o.since < R.b)));
  const sumOf = (L: typeof rows): EcSum => {
    const worth = (xs: typeof rows) => xs.reduce((s, o) => s + o.total, 0);
    const byAge = [0, 1, 2, 3].map((a) => L.filter((o) => o.age === a));
    const old = L.filter((o) => o.old);
    const wait = L.filter((o) => o.wait).length;
    const left = L.filter((o) => o.left).length;
    return { inProgress: L.length, wait, ages: byAge.map((x) => x.length), ageValue: byAge.map(worth), old: old.length, oldValue: worth(old), called: L.length - wait - left, left };
  };
  return { rows, sumOf, hours, oldHours: after / HOUR, choices: v.choices(all) };
}
/** En cours › Statistiques, what waits now: how long, called today or not, and which to call first. */
async function enCoursStats(ctx: Ctx, i: EcInput) {
  const v = await ecView(ctx, i);
  const { rows, sumOf, hours, oldHours, choices } = await ecLive(ctx, i, v);
  const storeSide = agencyOf(ctx) === null;
  return {
    live: sumOf(rows),
    /** the limits between the 4 ages, in hours; the shop's « plus de N heures » (0: turned off, nothing red) */
    ages: hours,
    oldHours,
    /** « À appeler en premier »: the most urgent of those still to call today */
    first: rows
      .filter((o) => o.left)
      .sort(byCallFirst)
      .slice(0, EC_FIRST)
      .map((o) => ({
        id: o.id,
        ref: o.ref,
        total: o.total,
        why: o.why,
        at: o.at,
        // the store's side never reads an agency's agents (its badge names the agency)
        agentName: o.agentId === null || (storeSide && o.agencyId !== null) ? null : (v.who.get(o.agentId) ?? null),
        confAgencyId: o.agencyId,
      })),
    /** what the lines are, and the lines */
    by: i.by,
    lines: ecLines(v, rows).map((l): EcWho & EcSum => ({ ...l.who, ...sumOf(l.orders) })),
    /** the filters' choices: the teams (and, for the store's owner, the agencies), the agents, the products */
    teams: v.teams,
    ...choices,
    director: v.director,
    /** the team or the agency picked */
    team: v.opened,
    /** an agency's chief or chef d'équipe (his agency's numbers) */
    agency: v.agency,
    /** « Tous les vendeurs » of an agency: each seller side by side (fanout.ts; one store: none) */
    sellers: null as (EcWho & EcSum)[] | null,
  };
}

/** A call that left the order in En cours (« À vérifier » waits for its first call: it has not entered yet). */
const CALLED_EN_COURS = EN_COURS.filter((k) => k !== 'to_check');
/** What became of En cours' orders over some days: the cards, and each line of the table. */
export interface EdSum {
  /** orders that entered En cours in those days: their first call (or the one after « comme nouvelle ») did not end them */
  entered: number;
  /** of those: confirmed since (« sans stock » too); cancelled, fake or a wrong number since; still in En cours (or back
   *  in « Nouvelle ») */
  saved: number;
  lost: number;
  pending: number;
  /** orders finished in En cours in those days without the client ever answering; the ones he answered are in `at` */
  never: number;
  /** at which call he answered: how many at the 1st, the 2nd, the 3rd… (shared › callsToReach: the middle, the average) */
  at: number[];
}
/** How an order that was in En cours stands now. */
const nowIs = (status: string): 'saved' | 'lost' | 'pending' => (CONFIRMED_LIKE.includes(status) ? 'saved' : CANCELLED_LIKE.includes(status) ? 'lost' : 'pending');

/**
 * The orders of those days (the last 7 by default), the lists' own scope, by the order's agent of today:
 * - « entered »: each order that entered En cours then, and what became of it. A « taux » counts every one of them, the
 *   ones still waiting too (his rule, 27 Nov 2026): the last days' rate can still go up.
 * - « ended »: each order finished in En cours then (called once at least before), reached or never, and at which call.
 * A duplicate counts for nobody, an abandoned cart only once confirmed (carts.ts). `prods`: the caller needs their
 * products (else read only for a filter).
 */
async function ecDays(ctx: Ctx, i: EcInput, v: EcView, prods: boolean) {
  const now = ctx.now();
  const R = kfRange(now, i);
  const W = { a: R.a, b: Math.min(R.b, now + 1) };
  const row = (r: any) => ({
    id: num(r.id),
    agentId: numOrNull(r.agent_id),
    agencyId: numOrNull(r.conf_agency_id),
    managerId: numOrNull(r.conf_manager_id),
    prods: [] as EcHeld['prods'],
    came: (r.came ?? null) as string | null,
    total: num(r.total),
    status: String(r.conf_status),
    follow: (r.follow_status ?? null) as string | null,
    attempts: num(r.attempts),
  });
  const COLS = 'o.id, o.agent_id, o.conf_agency_id, o.conf_manager_id, o.came, o.total, o.conf_status, o.follow_status, o.attempts';
  const inDays = (
    W.b <= W.a
      ? []
      : await ctx.db.query(
          `SELECT ${COLS}, e.at FROM (SELECT order_id, max(at) AS at FROM order_events
              WHERE kind = 'conf_status' AND at >= $1 AND at < $2 AND to_value = ANY($3) AND NOT (COALESCE(from_value, '') = ANY($3)) GROUP BY 1) e
             JOIN sales o ON o.id = e.order_id WHERE true${statsSql(ctx, 'o')}`,
          [isoT(W.a), isoT(W.b), CALLED_EN_COURS],
        )
  )
    .map((r: any) => ({ ...row(r), at: iso(r.at), how: nowIs(r.conf_status) }))
    .filter((o) => o.status !== 'duplicate' && !cartLeftOut(o.came, o.status) && v.inView(o));
  // finished in En cours in those days: their last closing then, and every call made until it
  const over = (
    W.b <= W.a
      ? []
      : await ctx.db.query(
          `SELECT ${COLS}, e.at, e.to_value, e.note FROM (SELECT DISTINCT ON (order_id) order_id, at, to_value, note FROM order_events
              WHERE kind = 'conf_status' AND at >= $1 AND at < $2 AND to_value = ANY($3) AND from_value = ANY($4) ORDER BY order_id, at DESC, id DESC) e
             JOIN sales o ON o.id = e.order_id WHERE true${statsSql(ctx, 'o')}`,
          [isoT(W.a), isoT(W.b), EC_CLOSED, EN_COURS],
        )
  )
    .map((r: any) => ({ ...row(r), at: iso(r.at), to: String(r.to_value), note: (r.note ?? null) as string | null }))
    .filter((o) => o.status !== 'duplicate' && !cartLeftOut(o.came, o.to) && v.inView(o));
  if (prods || i.product) {
    const P = await ecProducts(ctx.db, [...new Set([...inDays, ...over].map((o) => o.id))]);
    for (const o of [...inDays, ...over]) o.prods = P.get(o.id) ?? [];
  }
  const choices = v.choices([...inDays, ...over]);
  const entered = inDays.filter(v.keep);
  const closed = over.filter(v.keep);
  const calls = new Map<number, number[]>();
  for (let k = 0; k < closed.length; k += 1000)
    // a call: a person's change of the confirmation (not a reset to « Nouvelle », not a duplicate mark), or « Occupé »
    for (const e of await ctx.db.query(
      `SELECT order_id, at FROM order_events WHERE order_id = ANY($1) AND user_id IS NOT NULL
          AND ((kind = 'conf_status' AND NOT (to_value = ANY($2))) OR (kind = 'call' AND to_value = 'busy')) ORDER BY order_id, at, id`,
      [closed.slice(k, k + 1000).map((o) => o.id), NOT_A_CALL],
    )) {
      const id = num(e.order_id);
      if (!calls.has(id)) calls.set(id, []);
      calls.get(id)!.push(Date.parse(iso(e.at)));
    }
  const ended = closed.flatMap((o) => {
    const t = Date.parse(o.at);
    const made = (calls.get(o.id) ?? []).filter((x) => x <= t);
    // called once at least before it was closed (else its first call closed it: Nouvelles')
    if (!made.some((x) => x < t)) return [];
    return [{ ...o, never: neverReached(o.to, o.note), call: made.length }];
  });
  const sumOf = (E: typeof entered, X: typeof ended): EdSum => {
    const of = (how: string) => E.filter((o) => o.how === how).length;
    const at: number[] = [];
    for (const o of X) if (!o.never) at[o.call - 1] = (at[o.call - 1] ?? 0) + 1;
    return {
      entered: E.length,
      saved: of('saved'),
      lost: of('lost'),
      pending: of('pending'),
      never: X.filter((o) => o.never).length,
      at: Array.from(at, (n) => n ?? 0),
    };
  };
  return { entered, ended, sumOf, choices };
}

/** Two results saved on an order this close are one call, put right: the last one is its result. */
const SAME_CALL = 5 * MIN;
/**
 * « Meilleures heures pour appeler » (the owner, 22 Dec 2026: « based on the last 7 days »): every confirmation call of the
 * last 7 days — first calls too, whatever the dates picked — at the hour its result was saved, and the ones the customer
 * answered: confirmed, said no, « Reportée », « Rappel » (the hour is picked with him), « fake ». Not answered: a try,
 * « Occupé », a wrong number, a cancel for no answer. Never what Pilotix did by itself, nor Suivi's calls. The page's team,
 * agent and product apply, by the order's agent of today as everywhere on it.
 */
async function ecHours(ctx: Ctx, i: EcInput, v: EcView): Promise<CallHours> {
  const now = ctx.now();
  const R = kfRange(now, { per: '7' });
  const rows = (
    await ctx.db.query(
      `SELECT e.order_id, e.at, e.to_value, e.note, (e.data->>'callback') IS NOT NULL AS rappel, o.agent_id, o.conf_agency_id, o.conf_manager_id
         FROM order_events e JOIN sales o ON o.id = e.order_id
        WHERE e.at >= $1 AND e.at < $2 AND e.user_id IS NOT NULL
          AND ((e.kind = 'conf_status' AND e.from_value = ANY($3) AND NOT (e.to_value = ANY($4)))
            OR (e.kind = 'call' AND e.to_value = 'busy' AND e.data->>'result' IS NULL))${statsSql(ctx, 'o')}
        ORDER BY e.order_id, e.at, e.id`,
      [isoT(R.a), isoT(Math.min(R.b, now + 1)), ['new', ...EN_COURS], NOT_A_CALL],
    )
  ).map((r: any) => ({
    id: num(r.order_id),
    agentId: numOrNull(r.agent_id),
    agencyId: numOrNull(r.conf_agency_id),
    managerId: numOrNull(r.conf_manager_id),
    prods: [] as EcHeld['prods'],
    at: Date.parse(iso(r.at)),
    ok: !!r.rappel || ((REACHED_FIRST.includes(String(r.to_value)) || r.to_value === 'callback') && !neverReached(String(r.to_value), (r.note ?? null) as string | null)),
  }));
  if (i.product) {
    const P = await ecProducts(ctx.db, [...new Set(rows.map((o) => o.id))]);
    for (const o of rows) o.prods = P.get(o.id) ?? [];
  }
  const out: CallHours = { calls: Array(24).fill(0), ok: Array(24).fill(0) };
  rows.forEach((o, k) => {
    const next = rows[k + 1];
    if (next && next.id === o.id && next.at - o.at < SAME_CALL) return;
    if (!v.inView(o) || !v.keep(o)) return;
    const h = Math.floor(algiersHour(o.at));
    out.calls[h]++;
    if (o.ok) out.ok[h]++;
  });
  return out;
}

/** En cours › Statistiques, over the days picked: « Joints », « Appels pour joindre » and « Sauvées ». */
async function enCoursDays(ctx: Ctx, i: EcInput) {
  const v = await ecView(ctx, i);
  const { entered, ended, sumOf, choices } = await ecDays(ctx, i, v, true);
  return {
    sum: sumOf(entered, ended),
    /** the last 7 days' calls, hour by hour (shared › bestHours) */
    hours: await ecHours(ctx, i, v),
    by: i.by,
    lines: ecLines(v, [...entered.map((e) => ({ ...e, e, x: null })), ...ended.map((x) => ({ ...x, e: null, x }))]).map((l): EcWho & EdSum => ({
      ...l.who,
      ...sumOf(l.orders.flatMap((o) => o.e ?? []), l.orders.flatMap((o) => o.x ?? [])),
    })),
    /** the agents and the products of those days, for the filters */
    ...choices,
    /** « Tous les vendeurs » of an agency: each seller side by side (fanout.ts; one store: none) */
    sellers: null as (EcWho & EdSum)[] | null,
  };
}

/** The numbers of En cours › Statistiques that open their orders: what waits now, then over the days picked. */
export const EC_SETS = ['all', 'age0', 'age1', 'age2', 'age3', 'old', 'left', 'called', 'wait', 'reached', 'never', 'entered', 'saved', 'lost', 'pending'] as const;
export type EcSet = (typeof EC_SETS)[number];
/** the ones counted over the days picked */
const EC_DAY_SETS: readonly EcSet[] = ['reached', 'never', 'entered', 'saved', 'lost', 'pending'];
export const EcOrdersInput = EcInput.extend({
  /** a line of the table, by its key (u12 an agent, t3 a whole team, a2 an agency, p40 a product, none), or every line (all) */
  line: z.string().max(40).default('all'),
  /** the number pressed */
  set: z.enum(EC_SETS),
  offset: z.number().int().min(0).max(100_000).default(0),
  limit: z.number().int().min(1).max(2000).default(30),
});

/**
 * The orders behind a number of En cours › Statistiques (his rule of 10 Dec 2026: a number pressed opens the same window
 * as Confirmées'): the very orders the number counts. What waits now: the most urgent first (« À appeler en premier »'s
 * order for « à appeler », else the oldest first); over some days: the latest first.
 */
async function enCoursOrders(ctx: Ctx, i: z.infer<typeof EcOrdersInput>) {
  const v = await ecView(ctx, i);
  const here = v.onLine(i.line);
  const cut = <O>(xs: O[]) => xs.slice(i.offset, i.offset + i.limit);
  const none = { since: null as string | null, lastCallAt: null as string | null, why: null as CallWhy | null, call: null as number | null };
  if (EC_DAY_SETS.includes(i.set)) {
    const { entered, ended } = await ecDays(ctx, i, v, i.line[0] === 'p');
    // reached or never: as it ended then, and at which call; the others: what became of the orders that entered
    const closing = i.set === 'reached' || i.set === 'never';
    const of: (CardBase & EcHeld & { call: number | null })[] = closing ? ended.filter((o) => o.never === (i.set === 'never')) : entered.filter((o) => i.set === 'entered' || o.how === i.set).map((o) => ({ ...o, call: null }));
    const mine = of.filter(here);
    // saved or lost: the day it was (one still waiting: the day it entered), and why it was lost — its last change
    const last = new Map<number, { at: string; note: string | null }>();
    const over = mine.filter((o) => nowIs(o.status) !== 'pending').map((o) => o.id);
    for (let k = 0; k < over.length; k += 1000)
      for (const e of await ctx.db.query(`SELECT DISTINCT ON (order_id) order_id, at, note FROM order_events WHERE kind = 'conf_status' AND order_id = ANY($1) ORDER BY order_id, at DESC, id DESC`, [over.slice(k, k + 1000)]))
        last.set(num(e.order_id), { at: iso(e.at), note: e.note ?? null });
    const xs = mine.map((o) => ({ ...o, at: closing ? o.at : (last.get(o.id)?.at ?? o.at) })).sort((a, b) => Date.parse(b.at) - Date.parse(a.at) || b.id - a.id);
    const page = cut(xs);
    const cards = await orderCards(ctx, page.map((o) => ({ ...o, kind: nowIs(o.status), lost: nowIs(o.status) === 'lost' ? lostOf(o.status, last.get(o.id)?.note ?? null, o.came) : null })), v.who);
    return { total: xs.length, rows: cards.map((c, k) => ({ ...c, ...none, call: page[k].call })) };
  }
  const { rows } = await ecLive(ctx, i, v);
  const age = /^age(\d)$/.exec(i.set);
  const inSet = (o: (typeof rows)[number]) =>
    age ? o.age === Number(age[1]) : i.set === 'old' ? o.old : i.set === 'left' ? o.left : i.set === 'called' ? !o.left && !o.wait : i.set === 'wait' ? o.wait : true;
  const xs = rows.filter((o) => inSet(o) && here(o)).sort(i.set === 'left' ? byCallFirst : (a, b) => a.since - b.since || a.id - b.id);
  const page = cut(xs);
  const cards = await orderCards(ctx, page.map((o) => ({ ...o, at: isoT(o.since), follow: null, kind: 'pending', lost: null })), v.who);
  // (why to call it: only while it is still to call)
  return { total: xs.length, rows: cards.map((c, k) => ({ ...c, ...none, since: isoT(page[k].since), lastCallAt: page[k].lastCallAt, why: page[k].left ? { why: page[k].why, at: page[k].at } : null })) };
}

async function periodNew(ctx: Ctx, i: KfInput) {
  const R = kfRange(ctx.now(), i);
  const O = await ctx.db.query(`SELECT id, conf_status, attempts, agent_id, total FROM sales WHERE ${periodSql(i.basis, 'sales')}${statsSql(ctx, 'sales')}`, [isoT(R.a), isoT(R.b)]);
  const news = O.filter((o: any) => o.conf_status === 'new' || o.conf_status === 'to_check');
  const called = O.filter((o: any) => num(o.attempts) > 0 || !['new', 'to_check'].includes(o.conf_status));
  const conf = O.filter((o: any) => o.conf_status === 'confirmed').length;
  const canc = O.filter((o: any) => CANCELLED_LIKE.includes(o.conf_status)).length;
  return {
    received: O.length,
    value: O.reduce((s: number, o: any) => s + num(o.total), 0),
    notCalled: news.length,
    notCalledNoAgent: news.filter((o: any) => !o.agent_id).length,
    called: called.length,
    calledPct: pc(called.length, O.length),
    confirmed: conf,
    cancelled: canc,
    rate: pc(conf, conf + canc),
  };
}

const PREP: readonly string[] = FOLLOW_TO_PREPARE;
const ROUTE: readonly string[] = FOLLOW_ON_ROAD;
const OK: readonly string[] = FOLLOW_DELIVERED;
/** back, counting a lost parcel too (this page's own count) */
const BACK: readonly string[] = [...FOLLOW_BACK, 'lost'];

async function deliveryPerf(ctx: Ctx, i: KfInput & { on: 'created' | 'confirmed' }) {
  const R = kfRange(ctx.now(), i);
  const col = i.on === 'confirmed' && i.basis === 'updated' ? 'confirmed_at' : 'created_at';
  const O = await ctx.db.query(`SELECT total, follow_status FROM sales WHERE conf_status = 'confirmed' AND ${col} >= $1 AND ${col} < $2${statsSql(ctx, 'sales')}`, [isoT(R.a), isoT(R.b)]);
  const f = (L: readonly string[]) => O.filter((o: any) => L.includes(o.follow_status));
  const val = (L: any[]) => L.reduce((s: number, o: any) => s + num(o.total), 0);
  const ok = f(OK);
  const back = f(BACK);
  return {
    confirmed: O.length,
    value: val(O),
    depot: O.filter((o: any) => !o.follow_status || PREP.includes(o.follow_status)).length,
    route: f(ROUTE).length,
    delivered: ok.length,
    deliveredValue: val(ok),
    back: back.length,
    rate: pc(ok.length, ok.length + back.length),
    overall: pc(ok.length, O.length),
    cancelledAfter: f(['cancelled']).length,
  };
}

// ---------------------------------------------------------------- Confirmées › Statistiques (27 Nov 2026)
/** What became of a confirmed order out of the depot: left (on the road, delivered, back) and delivered. */
const SHIPPED = [...ROUTE, ...OK, ...BACK];
export interface CfSum {
  /** every order of the period (an abandoned cart only once confirmed) */
  leads: number;
  /** the abandoned carts not confirmed of the period: marketing brought them, no rate of the team counts them. The page's
   *  « Leads » = leads + carts, every lead that entered (the owner, 24 Dec 2026: « leads here should show the real number
   *  as marketing the one leads entered all of them ») */
  carts: number;
  /** not a fake, a competitor, a duplicate, a wrong number or a « never answered » (a pending order stays qualified) */
  qualified: number;
  confirmed: number;
  /** cancelled at the confirmation, every reason (a real client's no, no answer, a fake, a duplicate, a wrong number):
   *  Commandes › Annulé's words (CONF_DONE_BAD) — the owner's ask, 28 Nov 2026 */
  cancelled: number;
  /** the fakes among them: Terminé › Annulé's « Fake » — a fake, a wrong number, « n'a pas commandé », a competitor (the
   *  owner's ask, 2 Dec 2026: a « Fake » column) */
  fake: number;
  /** not confirmed or cancelled yet: new, or between two calls (Tentative X) — leads = confirmed + cancelled + pending */
  pending: number;
  /** confirmed with an upsell */
  upsell: number;
  /** confirmed and gone out of the depot (on the road counted), and delivered */
  shipped: number;
  delivered: number;
}
export interface CfRow extends CfSum {
  key: string;
  name: string;
  kind?: 'team' | 'agency' | 'none' | 'seller';
  /** a seller's store id (an agency's « Par vendeur ») */
  id?: number;
  /** agents with leads (a team; null: an agency — its agents stay private) */
  agents?: number | null;
}
/** Why real clients said no, as the sketch groups the agents' reasons. */
const CF_REASON: Record<string, string> = { price: 'price', fee: 'price', changed_mind: 'mind', too_long: 'slow', elsewhere: 'elsewhere', not_serious: 'not_serious' };
export const CfInput = KfInput.extend({
  /** one agent: the cards are his, the table per product */
  agent: id.optional(),
  /** one product: every number keeps only the orders with it */
  product: id.optional(),
  /** the store's owner: one of his teams (t<id>: its manager view) or a confirmation agency (a<id>) */
  team: z.string().max(40).optional(),
  /** the table: per agent (per team for the owner) or per product — an agency's « Tous les vendeurs »: or per seller */
  by: z.enum(['people', 'product', 'seller']).default('people'),
});

/**
 * The numbers of the table that open their orders (the owner, 2 Dec 2026: « when we press any number in the table it
 * opens the orders counted… and why »), and the boxes each one is split into: why an order was lost (Terminé ›
 * Annulé's types), where a confirmed one is, how far a pending one got.
 */
export const CF_SETS = ['entered', 'leads', 'qualified', 'confirmed', 'cancelled', 'fake', 'pending', 'bad', 'notConfirmed', 'upsell', 'notDelivered', 'notFinal', 'final'] as const;
export type CfSet = (typeof CF_SETS)[number];
// A rate opens the orders that pull it down (the owner's answer « a », 2 Dec 2026): Qualité → the bad leads, Taux conf.
// → the clean leads not confirmed, Taux livr. → the parcels gone and not delivered, Taux final → the clean leads not
// delivered. Upsell opens its own orders: the confirmed WITH an upsell (the owner, 21 Dec 2026: « here we show order
// with upsell not sans upsell »; until then the confirmed without one).
// « Annulées » never holds a fake (the owner, 2 Dec 2026: « annuler do not contain fake order, its client annuler or ne
// répond pas »): the leads are confirmées + annulées + fake + en cours.
export const CF_KINDS: Record<CfSet, readonly string[]> = {
  // every lead that entered, the abandoned carts not confirmed in their own box (24 Dec 2026)
  entered: ['confirmed', 'cancelled', 'fake', 'pending', 'cart'],
  leads: ['confirmed', 'cancelled', 'fake', 'pending'],
  qualified: ['confirmed', 'client', 'cart', 'pending'],
  confirmed: ['depot', 'road', 'delivered', 'back', 'cancelled'],
  cancelled: ['client', 'noAnswer', 'cart', 'duplicate'],
  fake: ['fake', 'wrong_number', 'not_ordered', 'competitor'],
  pending: ['new', 't1', 't2', 't3'],
  bad: ['fake', 'noAnswer', 'duplicate'],
  notConfirmed: ['client', 'cart', 'pending'],
  upsell: [],
  notDelivered: ['road', 'back'],
  notFinal: ['client', 'cart', 'pending', 'depot', 'road', 'back', 'cancelled'],
  // Taux final's bubble (the owner, 8 Dec 2026, his « 3 » then « okk »): every clean lead and where it is now — livré,
  // en route, en préparation (not out of the depot yet: no company took it), en confirmation, annulé
  final: ['delivered', 'road', 'depot', 'pending', 'client', 'cart', 'back', 'cancelled'],
};
export const CfOrdersInput = CfInput.extend({
  /** a line of the table, by its key (u12 an agent, t3 a team, a2 an agency, p40 a product, none), or every line (all) */
  line: z.string().max(40).default('all'),
  /** the number pressed */
  set: z.enum(CF_SETS),
  /** one of its boxes (CF_KINDS), or several joined by « , » (Taux final's « Annulé »), or all of them */
  kind: z.string().max(80).optional(),
  offset: z.number().int().min(0).max(100_000).default(0),
  // (2000: « Voir plus » reaches the whole list; « Tous les vendeurs » asks each seller for its first ones up to the
  // page asked, fanout.ts › CFO_FAN)
  limit: z.number().int().min(1).max(2000).default(30),
});

/**
 * The leads Confirmées › Statistiques counts — its filters and its view — each with what became of it, and the lines of
 * its table. The page's numbers (confirmeesStats) and the orders behind each of them (confirmeesOrders) both come from
 * here, so a number and its list never differ.
 */
async function cfLeads(ctx: Ctx, i: z.infer<typeof CfInput>) {
  const R = kfRange(ctx.now(), i);
  const director = isShopOwner(ctx.session) && agencyOf(ctx) === null;
  const T = director ? await getSetting(ctx.db, 'teams') : [];
  const A = director ? await agencyNames(ctx) : [];
  const agency = director && i.team?.startsWith('a') ? A.find((a) => `a${a.id}` === i.team) ?? null : null;
  const { opened, membersOf, inView } = teamView(T, director && !agency ? i.team : undefined);
  // an agency's chief or chef d'équipe: his agency's orders and people are his team's, each agent by his id in the
  // agency (pid; the store's own people: their own id)
  const AP = await agencyPeople(ctx);
  const ownA = AP ? agencyOf(ctx) : null;
  const pid = (aid: number | null) => (aid === null ? null : AP ? (AP.get(aid) ?? null) : aid);
  const rows = await ctx.db.query(
    `SELECT id, conf_status, follow_status, taken_at, agent_id, conf_agency_id, has_upsell, came, attempts, created_at FROM sales WHERE ${periodSql(i.basis, 'sales')}${statsSql(ctx, 'sales')}`,
    [isoT(R.a), isoT(R.b)],
  );
  let O = rows
    .map((o: any) => ({
      id: num(o.id),
      // an abandoned cart not confirmed: a lead that entered, in no other number (carts.ts)
      cart: cartLeftOut(o.came, o.conf_status),
      status: String(o.conf_status),
      follow: (o.follow_status ?? null) as string | null,
      // the delivery company took the parcel (a dispatched one it has not taken is still in the depot)
      taken: !!o.taken_at,
      agentId: numOrNull(o.agent_id),
      agencyId: numOrNull(o.conf_agency_id),
      up: !!o.has_upsell,
      came: (o.came ?? null) as string | null,
      attempts: num(o.attempts),
      created: iso(o.created_at),
    }))
    .filter((o) => (agency ? o.agencyId === agency.id : inView(o.agentId, o.agencyId)));
  // each order's products, and its last confirmation change: when, and its note (the reason of a cancel, a fake…)
  const prods = new Map<number, { id: number; name: string }[]>();
  const last = new Map<number, { note: string | null; at: string; to: string | null }>();
  const ids = O.map((o) => o.id);
  for (let k = 0; k < ids.length; k += 1000) {
    const part = ids.slice(k, k + 1000);
    for (const e of await ctx.db.query(`SELECT DISTINCT ON (order_id) order_id, note, at, to_value FROM order_events WHERE kind = 'conf_status' AND order_id = ANY($1) ORDER BY order_id, at DESC, id DESC`, [part]))
      last.set(num(e.order_id), { note: e.note ?? null, at: iso(e.at), to: e.to_value ?? null });
    for (const r of await ctx.db.query(`SELECT DISTINCT i.order_id, p.id, p.name FROM order_items i JOIN products p ON p.id = i.product_id WHERE i.order_id = ANY($1) ORDER BY i.order_id, p.id`, [part])) {
      const o = num(r.order_id);
      if (!prods.has(o)) prods.set(o, []);
      prods.get(o)!.push({ id: num(r.id), name: String(r.name) });
    }
  }
  const who = await names(ctx.db);
  // the filters' choices (before the agent and product filters themselves)
  const agentChoices = [...new Set(O.filter((o) => o.agencyId === ownA && o.agentId !== null && pid(o.agentId) !== null).map((o) => o.agentId!))]
    .map((aid) => ({ id: pid(aid)!, name: who.get(aid) ?? '—' }))
    .sort((a, b) => a.name.localeCompare(b.name));
  const prodChoices = [...new Map(O.flatMap((o) => prods.get(o.id) ?? []).map((p) => [p.id, p])).values()].sort((a, b) => a.name.localeCompare(b.name));
  // (on the store's side, never an agency's agent, even asked by his number: its agents are private)
  if (i.agent) O = O.filter((o) => o.agencyId === ownA && o.agentId !== null && pid(o.agentId) === i.agent);
  if (i.product) O = O.filter((o) => (prods.get(o.id) ?? []).some((p) => p.id === i.product));
  const L = O.map((o) => {
    const note = last.get(o.id)?.note ?? null;
    const lead = leadOf(o.status, note);
    const atk = lead === 'attack' ? attackOf(o.status, note) : null;
    // (lastTo: the status its last change gave — « Changer le motif » corrects that change only when it lost the order)
    return { ...o, note, at: last.get(o.id)?.at ?? null, lastTo: last.get(o.id)?.to ?? null, lead, fake: atk === 'fake' || atk === 'wrong' };
  });
  type Ld = (typeof L)[number];
  // the lines of the table: per product (one agent, an agency, « Par produit »), per team (the owner), else per agent
  const dir = director && !opened && !agency;
  const lines: 'product' | 'team' | 'agent' = i.by === 'product' || i.agent || agency ? 'product' : dir ? 'team' : 'agent';
  const inTeams = new Set<number>(T.flatMap((t) => [...membersOf(t)]));
  const agentKey = (o: Ld) => {
    const p = pid(o.agentId);
    return p === null ? 'none' : `u${p}`;
  };
  /** the leads of a line of the table (its key), or of every line ('all') */
  const lineOf = (key: string): ((o: Ld) => boolean) => {
    if (key === 'all') return () => true;
    if (lines === 'product') return (o) => (prods.get(o.id) ?? []).some((p) => `p${p.id}` === key);
    if (lines === 'team') {
      const t = T.find((x) => `t${x.id}` === key);
      if (t) {
        const m = membersOf(t);
        return (o) => o.agencyId === null && o.agentId !== null && m.has(o.agentId);
      }
      // the leads no team has (no agent yet, or an agent in no team)
      if (key === 'none') return (o) => o.agencyId === null && (o.agentId === null || !inTeams.has(o.agentId));
      return (o) => o.agencyId !== null && `a${o.agencyId}` === key;
    }
    return (o) => agentKey(o) === key;
  };
  return { director, dir, lines, T, A, agency, opened, AP, L, prods, who, agentChoices, prodChoices, lineOf, agentKey };
}

/**
 * Confirmées › Statistiques, as the owner's sketch (27 Nov 2026, « Agent manager view — Confirmées »): are the leads good,
 * does the team confirm them, and do the confirmed orders end up delivered? Filters: the dates (by creation, or by the
 * day the CONFIRMATION status changed), an agent, a product — and, for the store's owner, a team or an agency. Every
 * number is a « taux » (pending orders counted). Cards: leads, qualified leads, confirmed, cancelled, fake and in progress
 * (« Annulées », « En cours »: the owner's ask, 28 Nov 2026; « Fake » apart from « Annulées » since 2 Dec 2026 — the four
 * add up to the leads), lead quality (qualified ÷
 * leads), taux conf. (confirmed ÷ qualified), upsell; why real clients said no (bad leads left out); a table per agent
 * (per team for the owner) or per product, with the fakes (2 Dec 2026) and the delivery only there: taux livr.
 * (delivered ÷ shipped) and taux final (delivered ÷ qualified).
 */
async function confirmeesStats(ctx: Ctx, i: z.infer<typeof CfInput>) {
  const { director, dir, lines, T, A, agency, opened, AP, L, prods, who, agentChoices, prodChoices, lineOf, agentKey } = await cfLeads(ctx, i);
  type Ld = (typeof L)[number];
  const sumOf = (all: Ld[]): CfSum => {
    const xs = all.filter((o) => !o.cart);
    const conf = xs.filter((o) => o.lead === 'confirmed');
    return {
      leads: xs.length,
      carts: all.length - xs.length,
      qualified: xs.filter((o) => o.lead === 'confirmed' || o.lead === 'refused' || o.lead === 'pending').length,
      confirmed: conf.length,
      // a real client's no, no answer or a duplicate — never a fake (its own number: the owner, 2 Dec 2026)
      cancelled: xs.filter((o) => lostLead(o) && !o.fake).length,
      fake: xs.filter((o) => o.fake).length,
      pending: xs.filter((o) => o.lead === 'pending').length,
      upsell: conf.filter((o) => o.up).length,
      shipped: conf.filter((o) => o.follow !== null && SHIPPED.includes(o.follow)).length,
      delivered: conf.filter((o) => o.follow !== null && OK.includes(o.follow)).length,
    };
  };
  // why real clients said no (fakes, competitors, wrong numbers, no answers and duplicates are not clients' answers)
  const RS = new Map<string, number>();
  for (const o of L.filter((x) => !x.cart && x.lead === 'refused')) {
    const k = CF_REASON[cancelReason(o.note)] ?? 'other';
    RS.set(k, (RS.get(k) ?? 0) + 1);
  }
  // the table: each line keeps its leads by cfLeads › lineOf, the very rule its orders open with
  let table: CfRow[];
  if (lines === 'product')
    table = [...new Map(L.flatMap((o) => (prods.get(o.id) ?? []).map((p) => [p.id, p] as const))).values()]
      .filter((p) => !i.product || p.id === i.product)
      .map((p) => ({ key: `p${p.id}`, name: p.name, ...sumOf(L.filter(lineOf(`p${p.id}`))) }));
  else if (lines === 'team') {
    table = [
      ...T.map((t): CfRow => {
        const xs = L.filter(lineOf(`t${t.id}`));
        return { key: `t${t.id}`, name: t.name, kind: 'team', agents: new Set(xs.map((o) => o.agentId)).size, ...sumOf(xs) };
      }),
      ...A.map((a): CfRow => ({ key: `a${a.id}`, name: a.name, kind: 'agency', agents: null, ...sumOf(L.filter(lineOf(`a${a.id}`))) })),
    ].filter((r) => r.kind === 'team' || r.leads || r.carts);
    // the leads no team has (no agent yet, or an agent in no team): one line, so the lines add up to the cards
    const rest = L.filter(lineOf('none'));
    if (rest.length) table.push({ key: 'none', name: '', kind: 'none', agents: null, ...sumOf(rest) });
  } else {
    const per = new Map<string, { name: string; xs: Ld[] }>();
    for (const o of L) {
      const k = agentKey(o);
      if (!per.has(k)) per.set(k, { name: k === 'none' ? '' : (who.get(o.agentId!) ?? '—'), xs: [] });
      per.get(k)!.xs.push(o);
    }
    table = [...per.entries()].map(([k, v]) => ({ key: k, name: v.name, ...(k === 'none' ? { kind: 'none' as const } : {}), ...sumOf(v.xs) }));
  }
  table.sort((a, b) => (a.kind === 'none' ? 1 : 0) - (b.kind === 'none' ? 1 : 0) || b.leads + b.carts - (a.leads + a.carts) || a.name.localeCompare(b.name));
  // Leads/agent (the owner): his own agents with leads in the period — an agency's chief: his agency's (and who they are)
  const ownAgents = new Set(L.filter((o) => o.agencyId === null && o.agentId !== null).map((o) => o.agentId)).size;
  const agencyAgents = AP ? [...new Set(L.flatMap((o) => (o.agentId !== null && AP.has(o.agentId) ? [AP.get(o.agentId)!] : [])))] : [];
  return {
    director: dir,
    /** the owner's choices: his teams and the agencies (null: not the owner) */
    teams: director ? [...T.map((t) => ({ key: `t${t.id}`, name: t.name, kind: 'team' as const })), ...A.map((a) => ({ key: `a${a.id}`, name: a.name, kind: 'agency' as const }))] : null,
    team: opened ? { key: `t${opened.id}`, name: opened.name } : agency ? { key: `a${agency.id}`, name: agency.name } : null,
    agents: agency ? [] : agentChoices,
    products: prodChoices,
    sum: sumOf(L),
    perAgent: AP
      ? { leads: L.length, agents: agencyAgents.length, ids: agencyAgents as number[] | undefined }
      : director && !agency
        ? { leads: L.filter((o) => o.agencyId === null).length, agents: ownAgents, ids: undefined as number[] | undefined }
        : null,
    reasons: [...RS.entries()].map(([code, n]) => ({ code, n })).sort((a, b) => b.n - a.n),
    by: (lines === 'product' ? 'product' : 'people') as 'people' | 'product' | 'seller',
    table,
    /** an agency's chief or chef d'équipe (his agency's numbers) */
    agency: AP !== null,
    /** « Tous les vendeurs » of an agency: the table can be per seller too (fanout.ts; one store: no) */
    bySeller: false,
  };
}

/** The leads behind each number of a line (CfSum's own rules: a list is always its number). */
const shippedOf = (f: string | null) => f !== null && SHIPPED.includes(f);
const deliveredOf = (f: string | null) => f !== null && OK.includes(f);
/** lost at the confirmation: a real client's no, an attack (fake, wrong number, no answer, competitor) or a duplicate */
const lostLead = (o: { lead: Lead }) => o.lead === 'refused' || o.lead === 'attack' || o.lead === 'duplicate';
const CF_IN: Record<CfSet, (o: { lead: Lead; fake: boolean; up: boolean; follow: string | null }) => boolean> = {
  entered: () => true,
  leads: () => true,
  qualified: (o) => o.lead === 'confirmed' || o.lead === 'refused' || o.lead === 'pending',
  confirmed: (o) => o.lead === 'confirmed',
  // every lost lead but the fakes, which have their own number
  cancelled: (o) => lostLead(o) && !o.fake,
  fake: (o) => o.fake,
  pending: (o) => o.lead === 'pending',
  // leads − qualified
  bad: (o) => o.lead === 'attack' || o.lead === 'duplicate',
  // qualified − confirmed
  notConfirmed: (o) => o.lead === 'refused' || o.lead === 'pending',
  // the table's upsell: the confirmed with one (21 Dec 2026)
  upsell: (o) => o.lead === 'confirmed' && o.up,
  // shipped − delivered
  notDelivered: (o) => o.lead === 'confirmed' && shippedOf(o.follow) && !deliveredOf(o.follow),
  // qualified − delivered
  notFinal: (o) => o.lead === 'refused' || o.lead === 'pending' || (o.lead === 'confirmed' && !deliveredOf(o.follow)),
  // every clean lead (as qualified), split by where it is now
  final: (o) => o.lead === 'confirmed' || o.lead === 'refused' || o.lead === 'pending',
};

/** The box of a lead in the number pressed (CF_KINDS). */
function cfKind(set: CfSet, o: { cart: boolean; lead: Lead; fake: boolean; status: string; note: string | null; came: string | null; follow: string | null; taken?: boolean; attempts: number }): string {
  if (set === 'upsell') return '';
  if (o.cart) return 'cart';
  if (set === 'leads' || set === 'entered') return o.lead === 'confirmed' ? 'confirmed' : o.lead === 'pending' ? 'pending' : o.fake ? 'fake' : 'cancelled';
  if (o.lead === 'confirmed') {
    if (set === 'qualified') return 'confirmed';
    const f = o.follow;
    if (f === null) return 'depot';
    // Taux final: « En préparation » = not out of the depot yet, as Confirmées counts it (NOT_SENT)
    if (set === 'final' && f === 'shipped' && !o.taken) return 'depot';
    return OK.includes(f) ? 'delivered' : BACK.includes(f) ? 'back' : ROUTE.includes(f) ? 'road' : f === 'cancelled' ? 'cancelled' : 'depot';
  }
  if (o.lead === 'pending') return set === 'pending' ? (o.attempts <= 0 ? 'new' : o.attempts >= 3 ? 't3' : `t${o.attempts}`) : 'pending';
  // lost: as the page counted it (leadOf), in Terminé › Annulé's words — a rare note never puts an order out of its box
  if (set === 'fake') {
    const l = lostKind(o.status, o.note, o.came);
    return l.type === 'fake' ? l.reason : attackOf(o.status, o.note) === 'wrong' ? 'wrong_number' : 'fake';
  }
  if (o.lead === 'duplicate') return 'duplicate';
  if (o.lead === 'attack') return attackOf(o.status, o.note) === 'noAnswer' ? 'noAnswer' : 'fake';
  return lostKind(o.status, o.note, o.came).type === 'cart' ? 'cart' : 'client';
}

/**
 * The orders behind a number of Confirmées › Statistiques (the owner's choice, 2 Dec 2026: a bubble on hover, a window
 * with a tab per number on a click): the same leads as the page — its filters, its view, the line's own rule — newest
 * first, a page at a time, with the boxes the number splits into and, for a lost order, why (Terminé › Annulé's type,
 * its reason and what the team wrote).
 */
async function confirmeesOrders(ctx: Ctx, i: z.infer<typeof CfOrdersInput>) {
  const { L, who, lineOf } = await cfLeads(ctx, i);
  const inLine = lineOf(i.line);
  const xs = L.filter((o) => inLine(o) && (i.set === 'entered' || !o.cart) && CF_IN[i.set](o));
  const K = new Map(xs.map((o) => [o.id, cfKind(i.set, o)]));
  const boxes = new Map<string, number>();
  for (const k of K.values()) boxes.set(k, (boxes.get(k) ?? 0) + 1);
  const want = i.kind ? new Set(i.kind.split(',')) : null;
  const pick = want ? xs.filter((o) => want.has(K.get(o.id)!)) : xs;
  // newest first: by the day its confirmation changed (« changement de statut ») or it came in (« date de création »)
  const when = (o: (typeof xs)[number]) => (i.basis === 'updated' ? (o.at ?? o.created) : o.created);
  pick.sort((a, b) => Date.parse(when(b)) - Date.parse(when(a)) || b.id - a.id);
  return {
    /** every order of the number (the table's number) */
    total: xs.length,
    /** its boxes, those with orders */
    boxes: CF_KINDS[i.set].map((k) => ({ k, n: boxes.get(k) ?? 0 })).filter((b) => b.n > 0),
    /** the orders of the box picked (all of them without one) */
    count: pick.length,
    // (fix: « Changer le motif » can correct it — the window's button, fixLost's own rule)
    rows: await orderCards(
      ctx,
      pick.slice(i.offset, i.offset + i.limit).map((o) => {
        const lost = lostLead(o) ? lostOf(o.status, o.note, o.came) : null;
        return { ...o, at: when(o), kind: K.get(o.id)!, lost: lost && { ...lost, fix: fixable(o.status, lost.type, o.lastTo, o.follow) } };
      }),
      who,
    ),
  };
}

/** Why an order was lost, as the windows say it: Terminé › Annulé's type, its reason and what the team wrote. */
function lostOf(status: string, note: string | null, came: string | null) {
  return { ...lostKind(status, note, came), note: teamNote(note), asked: CONF_NEEDS_WHY.includes(status as ConfStatus) && !AUTO_NO_ANSWER.test(note ?? ''), fix: false };
}
/** An order behind a number of the statistics, as its loader read it. */
interface CardBase extends Held {
  id: number;
  status: string;
  came: string | null;
  follow: string | null;
  attempts: number;
  /** the day the window says */
  at: string;
}
/** … and before its card: the box of the number it is in, and why when it was lost. */
interface CardOrder extends Omit<CardBase, 'came'> {
  /** the box of the number it is in */
  kind: string;
  lost: ReturnType<typeof lostOf> | null;
}
/** The cards of a window of orders (Confirmées' and En cours' numbers), in the order given: the customer, the amount, the
 *  products, who has it, and why when it was lost. On the store's side an agency's order shows the agency, never its agent. */
async function orderCards(ctx: Ctx, page: CardOrder[], who: Map<number, string>) {
  const ids = page.map((o) => o.id);
  const info = new Map<number, any>();
  const items = new Map<number, string[]>();
  if (ids.length) {
    for (const r of await ctx.db.query(`SELECT id, ref, customer_name, total, wilaya_id, next_call_at FROM sales WHERE id = ANY($1)`, [ids])) info.set(num(r.id), r);
    for (const r of await ctx.db.query(`SELECT i.order_id, i.qty, p.name FROM order_items i JOIN products p ON p.id = i.product_id WHERE i.order_id = ANY($1) ORDER BY i.order_id, i.id`, [ids])) {
      const o = num(r.order_id);
      if (!items.has(o)) items.set(o, []);
      items.get(o)!.push(`${num(r.qty) > 1 ? `${num(r.qty)} × ` : ''}${String(r.name)}`);
    }
  }
  const storeSide = agencyOf(ctx) === null;
  return page.map((o) => {
    const r = info.get(o.id) ?? {};
    return {
      id: o.id,
      ref: String(r.ref ?? ''),
      customer: String(r.customer_name ?? ''),
      total: num(r.total),
      wilayaId: num(r.wilaya_id),
      products: (items.get(o.id) ?? []).join(' + '),
      confStatus: o.status,
      followStatus: o.follow,
      attempts: o.attempts,
      nextCallAt: isoOrNull(r.next_call_at),
      // the store's side never reads an agency's agents (its badge names the agency)
      agentName: o.agentId === null || (storeSide && o.agencyId !== null) ? null : (who.get(o.agentId) ?? null),
      confAgencyId: o.agencyId,
      at: o.at,
      kind: o.kind,
      lost: o.lost,
    };
  });
}

/**
 * « Changer le motif » (the owner, 2 Dec 2026: in the window of Confirmées › Statistiques, tap an order's reason —
 * « Fausse commande » — and make it another: « Client non sérieux », « Client ne répond pas », a fake…). A correction
 * of why the order was lost, not a new cancel: the change that lost it keeps its day and its agent (the numbers by
 * « changement de statut » do not move it to today, nobody else's count gets it); its status and its first words
 * become the reason picked, followed by why, who changed it and the reason before; one line in the order's history says
 * so. Only the people who see these stats (the seller, the admins, the managers, an agency's chiefs: never the agent
 * whose rate it is), on an order they see, lost and never sent: not a duplicate, not an abandoned cart (always
 * « Panier abandonné »). Nothing is said to the customer; a landing page's fake mark follows (Meta), as for setConf.
 */
export const LostFixInput = z.object({ orderId: z.number().int().positive(), to: z.enum(LOST_FIX), why: z.string().trim().max(500) });
/** the words a reason starts the note with (French, as Pilotix's own notes: lostKind reads them back in any language) */
const FIX_WORDS: Record<LostFix, string> = {
  not_serious: 'Client non sérieux',
  changed_mind: "Changé d'avis",
  price: 'Prix trop cher',
  fee: 'Frais de livraison trop chers',
  elsewhere: 'A commandé ailleurs',
  too_long: 'Délai trop long',
  other: 'Autre',
  no_answer: 'Client ne répond pas',
  fake: 'Fausse commande',
  wrong_number: 'Faux numéro',
};
/** the statuses « Changer le motif » corrects: those that ask why (a duplicate stays a duplicate) */
const FIX_FROM: readonly string[] = CONF_NEEDS_REASON;
/**
 * May a lost order's reason change (the window's button, fixLost's own rule): cancelled or a fake, never a cart's,
 * never sent, and its last change of status is the one that lost it (that change is what gets corrected).
 */
function fixable(status: string, type: string, lastTo: string | null, follow: string | null): boolean {
  return FIX_FROM.includes(status) && type !== 'cart' && type !== 'duplicate' && lastTo === status && (follow === null || (CONF_MOVES.openFollow as readonly string[]).includes(follow));
}
/** the reason an order was lost for, as « Changer le motif » names it (null: none of its choices) */
function fixOf(l: { type: string; reason: string }): LostFix | null {
  if (l.type === 'noAnswer') return 'no_answer';
  if (l.type === 'fake') return l.reason === 'wrong_number' ? 'wrong_number' : l.reason === 'fake' ? 'fake' : null;
  if (l.type === 'client') return (LOST_FIX as readonly string[]).includes(l.reason) ? (l.reason as LostFix) : null;
  return null;
}
/** the words of a lost order's reason before the change (« Annulée » when nobody said why) */
function wordsOf(l: { type: string; reason: string }): string {
  const f = fixOf(l);
  if (f) return FIX_WORDS[f];
  if (l.type === 'fake') return l.reason === 'competitor' ? 'Concurrent' : "N'a pas commandé";
  return 'Annulée';
}

export async function fixLost(ctx: Ctx, i: z.infer<typeof LostFixInput>) {
  needStats(ctx);
  if (!whyOk(i.why)) throw bad(`Écrivez pourquoi, en ${WHY_MIN_WORDS} mots au moins`);
  const me = ctx.session.profile.id;
  const by = String(ctx.session.profile.name ?? '').trim() || 'un responsable';
  const status = (LOST_FIX_FAKE as readonly string[]).includes(i.to) ? i.to : 'cancelled';
  const landing = await landingSettings(ctx.db);
  const out = await ctx.db.tx(async (tx) => {
    // an order of the person's own stats (statsSql: his team, his agency…)
    const o = (await tx.query(`SELECT o.id, o.ref, o.conf_status, o.follow_status, o.shipped_at, o.came, o.landing_id, o.conversation_id, o.is_exchange FROM orders o WHERE o.id = $1${statsSql(ctx, 'o')} FOR UPDATE`, [i.orderId]))[0];
    if (!o) throw bad('Commande introuvable dans vos statistiques');
    const from = String(o.conf_status);
    if (!FIX_FROM.includes(from)) throw bad(`${o.ref} n’est pas une commande annulée ou fake`);
    // an exchange is never in these numbers (the stats read « sales »)
    if (o.is_exchange) throw bad(`${o.ref} est un échange : son motif ne se change pas ici`);
    if (CART_CAME.includes(String(o.came ?? ''))) throw bad(`${o.ref} vient d’un panier abandonné : elle reste « Panier abandonné »`);
    if (o.shipped_at || (o.follow_status && !(CONF_MOVES.openFollow as readonly string[]).includes(String(o.follow_status)))) throw bad(`${o.ref} est déjà partie chez la société de livraison`);
    const ev = (await tx.query(`SELECT id, note, to_value FROM order_events WHERE order_id = $1 AND kind = 'conf_status' ORDER BY at DESC, id DESC LIMIT 1`, [o.id]))[0];
    // the change corrected is the one that lost it: never another one (a confirmation, a call) written over
    if (!ev || ev.to_value !== from) throw bad(`${o.ref} n’a pas de changement de statut à corriger`);
    const was = lostKind(from, ev.note ?? null, o.came ?? null);
    if (was.type === 'cart') throw bad(`${o.ref} vient d’un panier abandonné : elle reste « Panier abandonné »`);
    if (fixOf(was) === i.to) throw bad(`C’est déjà le motif de ${o.ref}`);
    const before = wordsOf(was);
    const note = `${FIX_WORDS[i.to]} — ${i.why} · motif changé par ${by} (avant : ${before})`.slice(0, 1000);
    await tx.query(`UPDATE orders SET conf_status = $2, updated_at = now(), version = version + 1 WHERE id = $1`, [o.id, status]);
    // the change that lost it says the new reason, keeping its day and its person
    await tx.query(`UPDATE order_events SET to_value = $2, note = $3, data = coalesce(data, '{}'::jsonb) || jsonb_build_object('lostFix', $4::jsonb) WHERE id = $1`, [
      num(ev.id),
      status,
      note,
      JSON.stringify({ from, note: ev.note ?? null, by: me, at: new Date(ctx.now()).toISOString() }),
    ]);
    await addEvent(tx, num(o.id), me, 'note', null, 'event', `Motif changé : « ${before} » → « ${FIX_WORDS[i.to]} » — ${i.why}`.slice(0, 1000), { lostFix: { from, to: status, reason: i.to } });
    // a landing page's order: Meta's fake mark follows (marked when it becomes a fake, lifted when it is one no more)
    if (status !== from && (status === 'fake' || from === 'fake'))
      await onLandingConf(tx, landing, { id: num(o.id), landing_id: o.landing_id, conversation_id: o.conversation_id, is_exchange: !!o.is_exchange }, from, status, ctx.now(), status === 'fake' ? FIX_WORDS[i.to] : null, me);
    return { id: num(o.id), ref: String(o.ref), status, lost: lostKind(status, note, o.came ?? null) };
  });
  ctx.emit({ type: 'orders', orderIds: [out.id] });
  return out;
}

async function confirmedKpis(ctx: Ctx, i: KfInput) {
  const R = kfRange(ctx.now(), i);
  const upd = i.basis === 'updated';
  const cc = upd ? 'confirmed_at' : 'created_at';
  const O = await ctx.db.query(
    `SELECT id, total, agent_id, created_at, confirmed_at, has_upsell, upsell_value FROM sales WHERE conf_status = 'confirmed' AND ${cc} >= $1 AND ${cc} < $2${statsSql(ctx, 'sales')}`,
    [isoT(R.a), isoT(R.b)],
  );
  const X = num(
    (
      await ctx.db.query(
        upd
          ? `SELECT count(*)::int AS n FROM sales o WHERE o.conf_status = ANY($3) AND ${teamCountsSql('o.')}${statsSql(ctx, 'o')} AND EXISTS
              (SELECT 1 FROM order_events e WHERE e.order_id = o.id AND e.kind = 'conf_status' AND e.to_value = o.conf_status AND e.at >= $1 AND e.at < $2)`
          : `SELECT count(*)::int AS n FROM sales WHERE conf_status = ANY($3) AND created_at >= $1 AND created_at < $2 AND ${teamCountsSql()}${statsSql(ctx, 'sales')}`,
        [isoT(R.a), isoT(R.b), CANCELLED_LIKE],
      )
    )[0]?.n,
  );
  const oids = O.map((o: any) => num(o.id));
  const items = oids.length
    ? await ctx.db.query(`SELECT i.order_id, i.qty, i.unit_price, p.packs FROM order_items i JOIN products p ON p.id = i.product_id WHERE i.order_id = ANY($1)`, [oids])
    : [];
  const byOrder = new Map<number, any[]>();
  for (const it of items) {
    const k = num(it.order_id);
    if (!byOrder.has(k)) byOrder.set(k, []);
    byOrder.get(k)!.push(it);
  }
  const info = (o: any) => {
    const I = byOrder.get(num(o.id)) ?? [];
    const packsOf = (it: any) => (typeof it.packs === 'string' ? JSON.parse(it.packs) : it.packs ?? []) as { qty: number }[];
    const pk = I.some((x) => num(x.qty) >= 2 && packsOf(x).some((p) => Number(p.qty) === num(x.qty)));
    const qty = I.reduce((s, x) => s + num(x.qty), 0);
    // the upsell Pilotix counted on the order: above what the customer first ordered (a pack they chose themselves is not one)
    return { up: !!o.has_upsell, upV: num(o.upsell_value), pk, qty };
  };
  const U = new Map(O.map((o: any) => [num(o.id), info(o)]));
  const n = O.length;
  const val = O.reduce((s: number, o: any) => s + num(o.total), 0);
  const lead = O.filter((o: any) => o.confirmed_at)
    .map((o: any) => Date.parse(iso(o.confirmed_at)) - Date.parse(iso(o.created_at)))
    .filter((d: number) => d >= 0);
  const who = await names(ctx.db);
  const M = new Map<string, { agentId: number | null; name: string | null; n: number; value: number; up: number; upValue: number }>();
  for (const o of O) {
    const k = String(o.agent_id ?? '');
    if (!M.has(k)) M.set(k, { agentId: numOrNull(o.agent_id), name: o.agent_id ? who.get(num(o.agent_id)) ?? '—' : null, n: 0, value: 0, up: 0, upValue: 0 });
    const v = M.get(k)!;
    const u = U.get(num(o.id))!;
    v.n++;
    v.value += num(o.total);
    if (u.up) v.up++;
    v.upValue += u.upV;
  }
  const ups = O.filter((o: any) => U.get(num(o.id))!.up).length;
  return {
    confirmed: n,
    value: val,
    cancelled: X,
    rate: pc(n, n + X),
    basket: n ? Math.round(val / n) : null,
    itemsPerOrder: n ? [...U.values()].reduce((s, u) => s + u.qty, 0) / n : null,
    leadMedianMs: median(lead),
    upsellOrders: ups,
    upsellRate: pc(ups, n),
    upsellValue: [...U.values()].reduce((s, u) => s + u.upV, 0),
    packs: [...U.values()].filter((u) => u.pk).length,
    byAgent: [...M.values()].sort((a, b) => b.n - a.n),
  };
}

// ---------------------------------------------------------------- Confirmation › Statistiques (one page)
// the cancel reason an agent picked (in any language), and what became of a lead (confirmed, refused, an attack…):
// leadkind.ts, shared with Publicité's « Qualité des leads » and Terminé › Annulé
export { attackOf, cancelReason, leadOf };

/**
 * Confirmation › Statistiques: everything about the leads of the period on one page.
 * Leads quality = confirmed ÷ (confirmed + cancelled by a real client): attacks, duplicates and the leads still to call
 * never count. « Ancienne formule » = confirmed ÷ every finished lead, kept so the two can be compared.
 */
async function overview(ctx: Ctx, i: KfInput) {
  const now = ctx.now();
  const R = kfRange(now, i);
  const calls = await getSetting(ctx.db, 'calls');
  const all = await ctx.db.query(
    `SELECT id, conf_status, follow_status, agent_id, created_at, total, has_upsell, upsell_value, came, next_call_at FROM sales WHERE ${periodSql(i.basis, 'sales')}${statsSql(ctx, 'sales')}`,
    [isoT(R.a), isoT(R.b)],
  );
  // abandoned carts (leadkind.ts): on their own line; in the team's numbers only once confirmed
  const cartRows = all.filter((o: any) => CART_CAME.includes(String(o.came)));
  const cartsOk = cartRows.filter((o: any) => CONFIRMED_LIKE.includes(o.conf_status));
  const carts = {
    n: cartRows.length,
    confirmed: cartsOk.length,
    value: cartsOk.reduce((s: number, o: any) => s + num(o.total), 0),
    pending: cartRows.filter((o: any) => leadOf(o.conf_status, null) === 'pending').length,
  };
  const O = all.filter((o: any) => !cartLeftOut(o.came, o.conf_status));
  const ids = O.map((o: any) => num(o.id));
  const last = new Map<number, { by: number | null; note: string | null }>();
  const touch = new Map<number, number>();
  const given = new Map<number, number>();
  const prods = new Map<number, { id: number; name: string }[]>();
  for (let k = 0; k < ids.length; k += 1000) {
    const part = ids.slice(k, k + 1000);
    // who settled the lead, and the reason written with it (« Changé d'avis — … »)
    for (const e of await ctx.db.query(
      `SELECT DISTINCT ON (order_id) order_id, user_id, note FROM order_events WHERE kind = 'conf_status' AND order_id = ANY($1) ORDER BY order_id, at DESC, id DESC`,
      [part],
    ))
      last.set(num(e.order_id), { by: numOrNull(e.user_id), note: e.note ?? null });
    // first time a person called or changed it, first time it was given to an agent
    for (const e of await ctx.db.query(
      `SELECT order_id, min(at) AS at FROM order_events WHERE kind IN ('call', 'conf_status') AND user_id IS NOT NULL AND order_id = ANY($1) GROUP BY order_id`,
      [part],
    ))
      touch.set(num(e.order_id), Date.parse(iso(e.at)));
    for (const e of await ctx.db.query(`SELECT order_id, min(at) AS at FROM order_events WHERE kind = 'assign' AND order_id = ANY($1) GROUP BY order_id`, [part]))
      given.set(num(e.order_id), Date.parse(iso(e.at)));
    for (const r of await ctx.db.query(
      `SELECT DISTINCT i.order_id, p.id, p.name FROM order_items i JOIN products p ON p.id = i.product_id WHERE i.order_id = ANY($1) ORDER BY i.order_id, p.id`,
      [part],
    )) {
      const k2 = num(r.order_id);
      if (!prods.has(k2)) prods.set(k2, []);
      prods.get(k2)!.push({ id: num(r.id), name: r.name as string });
    }
  }
  const who = await names(ctx.db);
  const L = O.map((o: any) => {
    const id = num(o.id);
    const e = last.get(id);
    const status = o.conf_status as string;
    const lead = leadOf(status, e?.note);
    const created = Date.parse(iso(o.created_at));
    return {
      id,
      status,
      lead,
      reason: lead === 'refused' ? cancelReason(e?.note) : null,
      attack: attackOf(status, e?.note),
      by: e?.by ?? null,
      agentId: numOrNull(o.agent_id),
      follow: o.follow_status as string | null,
      total: num(o.total),
      up: lead === 'confirmed' && !!o.has_upsell,
      upV: lead === 'confirmed' ? num(o.upsell_value) : 0,
      created,
      night: workStart(created, calls) > created,
      // a « Tentative » waiting for its « Rappel » (an action since 25 Nov 2026): « Plus tard », not « Pas de réponse »
      callback: !!o.next_call_at && ['no_answer', 'busy'].includes(status),
    };
  });
  type Row = (typeof L)[number];
  const count = (f: (o: Row) => boolean) => L.filter(f).length;
  const sum = (f: (o: Row) => boolean) => L.filter(f).reduce((s: number, o: Row) => s + o.total, 0);
  const is = (k: Lead) => (o: Row) => o.lead === k;
  const conf = count(is('confirmed'));
  const refused = count(is('refused'));
  const attacks = count(is('attack'));
  const dups = count(is('duplicate'));
  const pending = count(is('pending'));
  const confValue = sum(is('confirmed'));
  const ups = count((o) => o.up);
  // why real clients said no
  const RS = new Map<string, { code: string; n: number; value: number }>();
  for (const o of L.filter(is('refused'))) {
    if (!RS.has(o.reason!)) RS.set(o.reason!, { code: o.reason!, n: 0, value: 0 });
    const r = RS.get(o.reason!)!;
    r.n++;
    r.value += o.total;
  }
  // when the leads came in (Algiers time) and how fast the first call came
  const hours = Array.from({ length: 24 }, () => 0);
  for (const o of L) hours[new Date(o.created + 3_600_000).getUTCHours()]++;
  const dayFirst: number[] = [];
  const dayGiven: number[] = [];
  const nightWait: number[] = [];
  const nightOpen: number[] = [];
  let onTime = 0;
  for (const o of L) {
    const f = touch.get(o.id);
    if (f === undefined || f < o.created) continue;
    if (o.night) {
      nightWait.push((f - o.created) / MIN);
      nightOpen.push(Math.max(0, (f - workStart(o.created, calls)) / MIN));
      continue;
    }
    const d = (f - o.created) / MIN;
    dayFirst.push(d);
    if (d <= calls.firstMinutes) onTime++;
    const g = given.get(o.id);
    if (g !== undefined && g >= o.created && g <= f) dayGiven.push((g - o.created) / MIN);
  }
  const mins = (xs: number[]) => {
    const m = median(xs);
    return m === null ? null : Math.round(m);
  };
  // per agent: who settled the lead (an admin who confirms counts too); « à rappeler »: the orders given to them
  type A = { agentId: number | null; name: string | null; treated: number; confirmed: number; refused: number; attacks: number; fake: number; wrong: number; noAnswer: number; duplicates: number; toCall: number; toCallNight: number; upsell: number; delivered: number; returned: number };
  const AG = new Map<string, A>();
  const ag = (id: number | null): A => {
    const k = String(id ?? '');
    if (!AG.has(k)) AG.set(k, { agentId: id, name: id ? who.get(id) ?? '—' : null, treated: 0, confirmed: 0, refused: 0, attacks: 0, fake: 0, wrong: 0, noAnswer: 0, duplicates: 0, toCall: 0, toCallNight: 0, upsell: 0, delivered: 0, returned: 0 });
    return AG.get(k)!;
  };
  for (const o of L) {
    if (o.lead === 'pending') {
      if (o.agentId) {
        const a = ag(o.agentId);
        a.toCall++;
        if (o.night) a.toCallNight++;
      }
      if (o.by) ag(o.by).treated++;
      continue;
    }
    const a = ag(o.by);
    a.treated++;
    if (o.lead === 'confirmed') {
      a.confirmed++;
      if (o.up) a.upsell++;
      if (o.follow && OK.includes(o.follow)) a.delivered++;
      if (o.follow && BACK.includes(o.follow)) a.returned++;
    } else if (o.lead === 'refused') a.refused++;
    else if (o.lead === 'duplicate') a.duplicates++;
    else {
      a.attacks++;
      a[o.attack as 'fake' | 'wrong' | 'noAnswer']++;
    }
  }
  const byAgent = [...AG.values()]
    .map((a) => ({
      ...a,
      leadsQuality: pc(a.confirmed, a.confirmed + a.refused),
      oldRate: pc(a.confirmed, a.confirmed + a.refused + a.attacks + a.duplicates),
      upsellRate: pc(a.upsell, a.confirmed),
      deliveryRate: pc(a.delivered, a.delivered + a.returned),
    }))
    .sort((x, y) => y.confirmed - x.confirmed || y.treated - x.treated || (x.name ?? '').localeCompare(y.name ?? ''));
  // per product (an order with two products counts for both)
  type P = { productId: number; name: string; n: number; confirmed: number; refused: number; attacks: number; duplicates: number; pending: number; attackValue: number };
  const PR = new Map<number, P>();
  for (const o of L)
    for (const p of prods.get(o.id) ?? []) {
      if (!PR.has(p.id)) PR.set(p.id, { productId: p.id, name: p.name, n: 0, confirmed: 0, refused: 0, attacks: 0, duplicates: 0, pending: 0, attackValue: 0 });
      const v = PR.get(p.id)!;
      v.n++;
      if (o.lead === 'confirmed') v.confirmed++;
      else if (o.lead === 'refused') v.refused++;
      else if (o.lead === 'duplicate') v.duplicates++;
      else if (o.lead === 'pending') v.pending++;
      else {
        v.attacks++;
        v.attackValue += o.total;
      }
    }
  const byProduct = [...PR.values()]
    .map((p) => ({ ...p, real: p.confirmed + p.refused, leadsQuality: pc(p.confirmed, p.confirmed + p.refused) }))
    .sort((x, y) => y.n - x.n || x.name.localeCompare(y.name));
  const finished = conf + refused + attacks + dups;
  // the judge is Pilot Checks « Leads quality » (Q2), with the owner's own limits: good, alert, stop, and how many real
  // leads before judging at all
  const q2 = (await checkRules(ctx.db)).find((r) => r.id === 'Q2');
  return {
    limits: { good: q2?.g ?? 65, alert: q2?.v ?? 60, stop: q2?.s ?? 55, wait: q2?.wait ?? 30 },
    received: L.length,
    value: sum(() => true),
    pending: { n: pending, value: sum(is('pending')), fresh: count((o) => o.status === 'new' || o.status === 'to_check'), noAnswer: count((o) => (o.status === 'no_answer' || o.status === 'busy') && !o.callback), later: count((o) => o.status === 'callback' || o.status === 'postponed' || o.callback) },
    confirmed: { n: conf, value: confValue, basket: conf ? Math.round(confValue / conf) : null },
    refused: { n: refused, value: sum(is('refused')), reasons: [...RS.values()].sort((x, y) => y.n - x.n || y.value - x.value) },
    /** the abandoned carts of the period: the confirmed ones are in every number of this page, the others in none */
    carts,
    attacks: {
      n: attacks,
      value: sum(is('attack')),
      fake: count((o) => o.attack === 'fake'),
      wrong: count((o) => o.attack === 'wrong'),
      noAnswer: count((o) => o.attack === 'noAnswer'),
      fakeValue: sum((o) => o.attack === 'fake'),
      wrongValue: sum((o) => o.attack === 'wrong'),
      noAnswerValue: sum((o) => o.attack === 'noAnswer'),
    },
    duplicates: { n: dups, value: sum(is('duplicate')) },
    finished,
    real: conf + refused,
    leadsQuality: pc(conf, conf + refused),
    oldRate: pc(conf, finished),
    upsell: { orders: ups, rate: pc(ups, conf), value: L.reduce((s: number, o: Row) => s + o.upV, 0) },
    hours,
    slots: calls.slots.map((s: any) => ({ from: s.from, to: s.to })),
    night: { n: count((o) => o.night), noAnswer: count((o) => o.night && (o.status === 'no_answer' || o.status === 'busy') && !o.callback), noAnswerAll: count((o) => (o.status === 'no_answer' || o.status === 'busy') && !o.callback) },
    /** « Annuler automatiquement après N appels sans réponse » (0: off) */
    cancelAfter: calls.cancelAfterNoAnswer,
    speed: {
      firstMinutes: calls.firstMinutes,
      dayCalled: dayFirst.length,
      dayMedianMin: mins(dayFirst),
      onTime,
      givenMedianMin: mins(dayGiven),
      nightCalled: nightWait.length,
      nightMedianMin: mins(nightWait),
      nightAfterOpenMedianMin: mins(nightOpen),
    },
    byAgent,
    byProduct,
  };
}

// ---------------------------------------------------------------- the agent banner
async function banner(ctx: Ctx) {
  const now = ctx.now();
  const me = ctx.session.profile.id;
  const calls = await getSetting(ctx.db, 'calls');
  // what this person sees: an agent his own orders (the same numbers as his lists)
  const todo = await loadTodo(ctx.db, queueSql(ctx, 'conf'));
  const due = computeDue(todo, calls, now);
  const L = todo.map((o) => ({ o, d: due.get(o.id)! }));
  const forMe = (x: (typeof L)[number]) => !x.o.agentId || x.o.agentId === me;
  const mine = L.filter((x) => x.o.agentId === me);
  // a call of En cours missed (its slot gone by without a call, a « Rappel » past its time): the very rule of the lists and
  // the statistics (callWindow). Until 18 Dec 2026 only an order past its last try was late: the others stayed « à appeler
  // maintenant », slot after slot, and the banner never turned red for them
  const isLate = (x: (typeof L)[number]) => {
    const w = isNew(x) ? null : callWindow(x.o, calls);
    return !!w && w.end < now;
  };
  // « nouvelles commandes » and their « en retard »: Nouvelles' own orders, so the banner and Nouvelles' « En retard »
  // counter say the same number (an order « À vérifier » never called is in En cours: a try to make there)
  const isNew = (x: (typeof L)[number]) => x.o.status === 'new';
  const late = mine.filter(isLate).length;
  const nowN = mine.filter((x) => !isNew(x) && !isLate(x) && ['now', 'first_late', 'first_due'].includes(x.d.kind)).length;
  // his orders of En cours over the shop's hours (36 at the start): red and first in his list
  const oldAfter = oldAfterMs(calls);
  const wait = oldAfter ? mine.filter((x) => inEnCours(x.o.status)) : [];
  const since = await enCoursSince(ctx.db, wait.map((x) => x.o.id));
  const old = new Set(wait.filter((x) => isOld(x.o, since.get(x.o.id) ?? x.o.createdAt, now, oldAfter)).map((x) => x.o.id));
  const fresh = L.filter((x) => isNew(x) && forMe(x) && (x.d.kind === 'first_late' || x.d.kind === 'first_due' || x.d.kind === 'now')).length;
  const night = L.filter((x) => isNew(x) && forMe(x) && x.d.kind === 'first_next').length;
  // (the very rule of Nouvelles' « En retard » counter: bucketOf)
  const firstLate = L.filter((x) => isNew(x) && forMe(x) && bucketOf('nouvelles', { confStatus: 'new' }, x.d, now) === 'late').length;
  // « Prochaine » (encours.ts › NextCall): red and late before a try that has the rest of the slot — until 18 Dec 2026 that
  // one came first, « Prochaine … 3 h » in a red banner
  const next = L.filter((x) => forMe(x) && x.d.deadline && ['first_late', 'first_due', 'first_next', 'now', 'missed'].includes(x.d.kind))
    .map(({ o, d }) => ({ id: o.id, ref: o.ref, deadline: d.deadline!, turn: turnOf(d.deadline!, old.has(o.id), now), t: d.deadline!.t, since: since.get(o.id) ?? o.createdAt }))
    .sort(byTurn)[0];
  const sl = slotAt(now, calls);
  return {
    late,
    old: old.size,
    oldHours: oldAfter / HOUR,
    now: nowN,
    fresh,
    night,
    firstLate,
    slot: sl.open ? { key: sl.key, to: Math.round((sl.to - algiersDayStart(now)) / 3_600_000) } : null,
    nightFrom: calls.slots[0]?.from ?? 9,
    next: next ?? null,
  };
}

// ---------------------------------------------------------------- the procedures
export const confirmationProcs = {
  /** Shop name, WhatsApp template, call rules and the agents for the pickers. */
  'confirmation.meta': proc(['confirmation'], z.object({}), async (ctx) => {
    const agency = agencyOf(ctx);
    const [shop, calls, agents] = await Promise.all([
      getSetting(ctx.db, 'shop'),
      getSetting(ctx.db, 'calls'),
      agency === null
        ? // the store's own people (its Community managers too: they confirm their own orders) — never an agency's
          // agents: the seller gives an order to the agency itself (owner's rule, 26 Nov 2026)
          ctx.db.query(`SELECT id, name FROM profiles WHERE active AND agency_id IS NULL AND roles && '{confirmation,agent_manager,vendeur,admin,cm}'::text[] ORDER BY name`)
        : // an agency's people: its own confirmation agents here, never the store's team (its chiefs give them its orders)
          ctx.db.query(`SELECT id, name FROM profiles WHERE active AND agency_id = $1 AND 'confirmation' = ANY(roles) ORDER BY name`, [agency]),
    ]);
    // a chef d'équipe: only his tree in « Assigner un agent » (the server refuses anyone else: orders.assignAgent)
    const tree = await chefTree(ctx);
    return {
      shopName: shop.name,
      whatsappTemplate: shop.whatsappTemplate,
      calls,
      agents: agents.filter((a: any) => !tree || tree.includes(num(a.id))).map((a: any) => ({ id: num(a.id), name: a.name as string })),
      // the seller's « Assigner un agent »: his confirmation agency, as one line (orders.giveAgency)
      agencies: agency === null && hasRole(ctx.session, 'vendeur') ? await confirmationAgencies(ctx).catch(() => []) : [],
      teams: (await getSetting(ctx.db, 'teams')).map((t) => ({ id: t.id, name: t.name })),
      manager: isManager(ctx) || agencyLead(ctx),
      // « Assigner un manager » (the owner, 9 Dec 2026, design 1): the chefs d'équipe the orders go to first
      managers: isManager(ctx) || agencyLead(ctx) ? await managerPicks(ctx, 'confirmation').catch(() => []) : [],
    };
  }),

  /** Counts of the stage bar. */
  /**
   * Column presets of every order list: everyone reads them and picks one for himself; only a preset lead (presetLead:
   * a store's admin; in a confirmation agency's own space, its chief and its chefs d'équipe) adds or deletes, and the
   * one he saves or picks goes to his whole team; a saved preset is never changed. `all`: every column of the list it
   * was saved in (elsewhere it decides only those, the other columns keep their default).
   */
  'confirmation.colPresets': proc(null, z.object({}), async (ctx) => getSetting(ctx.db, 'colPresets')),
  'confirmation.addColPreset': proc(['confirmation'], z.object({ name: z.string().trim().min(1).max(40), cols: z.array(z.string().max(30)).min(1).max(40), all: z.array(z.string().max(30)).max(60).optional() }), async (ctx, i) => {
    if (!presetLead(ctx)) throw forbidden();
    const list = await getSetting(ctx.db, 'colPresets');
    if (list.some((p) => p.name.toLowerCase() === i.name.toLowerCase())) throw bad('Un préréglage porte déjà ce nom');
    if (list.length >= 30) throw bad('30 préréglages au maximum');
    const cols = [...new Set(i.cols)];
    const preset = {
      id: `p${ctx.now().toString(36)}`,
      name: i.name,
      cols,
      // the list's columns, with the ones kept (an older screen sends none: the preset then decides its own columns only)
      ...(i.all?.length ? { all: [...new Set([...i.all, ...cols])] } : {}),
      by: ctx.session.profile.name,
      at: new Date(ctx.now()).toISOString(),
    };
    await setSetting(ctx.db, 'colPresets', [...list, preset], ctx.session.profile.id);
    // a saved preset is used by every team at once
    await setSetting(ctx.db, 'colPresetActive', { id: preset.id, at: ctx.now(), by: ctx.session.profile.name }, ctx.session.profile.id);
    return preset;
  }),
  'confirmation.deleteColPreset': proc(['confirmation'], z.object({ id: z.string().max(40) }), async (ctx, { id }) => {
    if (!presetLead(ctx)) throw forbidden();
    const list = await getSetting(ctx.db, 'colPresets');
    await setSetting(ctx.db, 'colPresets', list.filter((p) => p.id !== id), ctx.session.profile.id);
    if ((await getSetting(ctx.db, 'colPresetActive'))?.id === id) await setSetting(ctx.db, 'colPresetActive', null, ctx.session.profile.id);
    return { ok: true };
  }),
  /**
   * The preset a lead put in use for his whole team (null: none). It replaces the columns each user chose before it;
   * anyone can tick his own again after. Everyone reads it; only a preset lead sets it.
   */
  'confirmation.colActive': proc(null, z.object({}), async (ctx) => getSetting(ctx.db, 'colPresetActive')),
  'confirmation.setColActive': proc(null, z.object({ id: z.string().max(40).nullable() }), async (ctx, { id }) => {
    if (!presetLead(ctx)) throw forbidden();
    if (id && !(await getSetting(ctx.db, 'colPresets')).some((p) => p.id === id)) throw bad('Préréglage introuvable');
    const v = id ? { id, at: ctx.now(), by: ctx.session.profile.name } : null;
    await setSetting(ctx.db, 'colPresetActive', v, ctx.session.profile.id);
    return v;
  }),
  /** For every screen: names of users and delivery companies (to write order history in words), and the WhatsApp message. */
  'orders.uiMeta': proc(null, z.object({}), async (ctx) => {
    const [shop, people, companies, calls, nameOf] = await Promise.all([getSetting(ctx.db, 'shop'), ctx.db.query('SELECT id, name, agency_id FROM profiles'), ctx.db.query('SELECT id, name FROM delivery_companies'), getSetting(ctx.db, 'calls'), sideNameOf(ctx)]);
    return {
      shopName: shop.name,
      whatsappTemplate: shop.whatsappTemplate,
      cancelAfterNoAnswer: calls.cancelAfterNoAnswer,
      /** the try at which the agent sends the shop's first message (Management › Statuts › « Messages client ») */
      messageAtTry: messageTry(calls),
      // (an agency's person: the agency, for the store's side — sideNameOf)
      names: Object.fromEntries([...people.map((p: any) => [String(p.id), nameOf(numOrNull(p.agency_id), p.name as string)]), ...companies.map((c: any) => [`c${c.id}`, c.name as string])]) as Record<string, string>,
    };
  }),
  'confirmation.counts': proc(['confirmation'], z.object({}), async (ctx) => {
    const q = andSql(queueSql(ctx, 'conf'));
    const rows = await ctx.db.query(`SELECT conf_status AS k, count(*)::int AS n FROM sales o WHERE true${q} GROUP BY 1`);
    const by = Object.fromEntries(rows.map((r: any) => [r.k, num(r.n)]));
    const sum = (s: readonly string[]) => s.reduce((t, k) => t + (by[k] ?? 0), 0);
    const all = ctx.session.isAdmin || isManager(ctx) || agencyLead(ctx);
    const dl = (await ctx.db.query(`SELECT count(*)::int AS n FROM sales o WHERE conf_status = 'confirmed' AND follow_status = 'delivered'${all ? '' : ' AND agent_id = $1'}${q}`, all ? [] : [ctx.session.profile.id]))[0];
    // Confirmées, and how many at each stage of the dépôt (the stage bar)
    const st = await ctx.db.query(
      `SELECT CASE WHEN follow_status IS NULL AND conf_status = 'no_stock' THEN 'nostock'
                   WHEN follow_status = 'to_prepare' AND conf_status = 'confirmed' THEN 'preparer'
                   WHEN follow_status = 'prepared' THEN 'prepares'
                   WHEN follow_status = 'shipped' THEN 'dispatchees' END AS k, count(*)::int AS n
         FROM sales o WHERE conf_status = ANY($1) AND ${NOT_SENT_SQL}${q} GROUP BY 1`,
      [[...CONF_SUBS.confirmees]],
    );
    const at = Object.fromEntries(st.map((r: any) => [r.k ?? '', num(r.n)]));
    const stages = Object.fromEntries(CONF_STAGES.map((k) => [k, at[k] ?? 0])) as Record<ConfStage, number>;
    const confirmees = st.reduce((t: number, r: any) => t + num(r.n), 0);
    return { nouvelles: sum(CONF_SUBS.nouvelles), attente: sum(CONF_SUBS.attente), confirmees, terminees: sum(CONF_SUBS.terminees), livrees: num(dl?.n), stages };
  }),

  /** One page of a confirmation list, with SKUs, creator and call deadline per row. */
  // each row with its « Agent manager » (the owner, 9 Dec 2026, design 1: ordermanagers.ts)
  'confirmation.list': proc(['confirmation'], QueueInput, async (ctx, i) => {
    const out = await queueList(ctx, i);
    return { ...out, rows: await withConfManagers(ctx, out.rows) };
  }),

  /** Products for the open row: variants, packs, linked products, and the client delivery price of the order. */
  'confirmation.catalog': proc(['confirmation'], z.object({}), async (ctx) => {
    const allowed = await assignedProductIds(ctx);
    const P = await ctx.db.query(`SELECT id, name, sku, price, fixed_price, max_discount, packs, linked, is_service, fee_grid, montage, ${HAS_GUIDE('products')} AS has_guide FROM products WHERE active AND archived_at IS NULL${allowed ? ' AND id = ANY($1)' : ''} ORDER BY name`, allowed ? [allowed] : []);
    const V = P.length ? await ctx.db.query('SELECT v.id, v.product_id, v.title, v.sku, v.price, COALESCE((SELECT sum(qty) FROM stock s WHERE s.variant_id = v.id), 0)::int AS stock FROM product_variants v WHERE v.active AND v.product_id = ANY($1) ORDER BY v.id', [P.map((p) => num(p.id))]) : [];
    return P.map((p: any) => ({
      id: num(p.id),
      name: p.name as string,
      sku: p.sku as string,
      price: num(p.price),
      fixedPrice: !!p.fixed_price,
      /** biggest discount per unit the agent may give (null: no limit) */
      maxDiscount: numOrNull(p.max_discount),
      isService: !!p.is_service,
      feeGrid: (p.fee_grid as string | null) ?? null,
      /** a sales guide to open during the call (« Guide » on the order's line) */
      hasGuide: !!p.has_guide,
      /** montage: price, cost, wilayas (null: the shop's list); null: none */
      montage: readMontage(p.montage),
      packs: ((typeof p.packs === 'string' ? JSON.parse(p.packs) : p.packs) ?? []).map((x: any) => ({ qty: Number(x.qty), price: Number(x.price) })) as { qty: number; price: number }[],
      linked: ((p.linked ?? []) as unknown[]).map(num).filter((id) => allowed === null || allowed.includes(id)),
      variants: V.filter((v: any) => num(v.product_id) === num(p.id)).map((v: any) => ({ id: num(v.id), title: v.title as string, sku: v.sku as string, price: numOrNull(v.price), stock: num(v.stock) })),
    }));
  }),

  /**
   * The grid price of an order's delivery (its lines' client grids, a size's own first, the highest one, like the order
   * form); `wilayaId` / `isStopdesk` give the price for another choice before it is saved.
   */
  'confirmation.gridFee': proc(['confirmation'], z.object({ id, isStopdesk: z.boolean().optional(), wilayaId: z.number().int().min(1).max(69).optional() }), async (ctx, { id, isStopdesk, wilayaId }) => {
    const o = await getOrder(ctx, id);
    const grids = await lineGrids(ctx.db, o.items.map((l: any) => ({ productId: l.productId, variantId: l.variantId })));
    return { fee: (await highestGridFee(ctx.db, wilayaId ?? o.wilayaId, isStopdesk ?? o.isStopdesk, grids)).fee };
  }),

  /**
   * Delivery choices for a wilaya: each active company says whether it delivers there at home and to a bureau
   * (own / manual companies always do; a courier with a tariff must have a price for it), and the bureaus (stop desks) there.
   */
  'confirmation.deskOptions': proc(['confirmation'], z.object({ wilayaId: z.number().int().min(1).max(69) }), async (ctx, { wilayaId }) => {
    const cos = await ctx.db.query(
      `SELECT c.id, c.name, c.kind, (SELECT count(*)::int FROM delivery_fees f WHERE f.company_id = c.id) AS n
         FROM delivery_companies c WHERE c.active ORDER BY c.name`,
    );
    // a new wilaya (2026): a company without its own price there has its old wilaya's, and its bureaus there count (newwilayas.ts)
    const here = wilayaAndOld(wilayaId);
    const F = new Map(
      withNewWilayas(await ctx.db.query('SELECT company_id, wilaya_id, home, desk FROM delivery_fees WHERE wilaya_id = ANY($1::int[])', [here]))
        .filter((f: any) => num(f.wilaya_id) === wilayaId)
        .map((f: any) => [num(f.company_id), f]),
    );
    const companies = cos.map((c: any) => {
      const free = c.kind === 'own' || c.kind === 'manual' || num(c.n) === 0;
      const f: any = F.get(num(c.id));
      return { id: num(c.id), name: c.name as string, kind: c.kind as string, home: free || num(f?.home) > 0, desk: free || num(f?.desk) > 0 };
    });
    const C = new Map(companies.map((c) => [c.id, c]));
    const desks = (await ctx.db.query('SELECT id, company_id, commune, name, address FROM stopdesks WHERE wilaya_id = ANY($1::int[]) AND gone_at IS NULL ORDER BY name', [here]))
      .filter((d: any) => C.has(num(d.company_id)))
      .map((d: any) => ({ id: num(d.id), companyId: num(d.company_id), companyName: C.get(num(d.company_id))!.name, name: d.name as string, commune: d.commune as string, address: d.address as string, served: C.get(num(d.company_id))!.desk }));
    return { companies, desks };
  }),

  /** "Tentative 01/02/03": no answer, with the attempt number set. */
  'confirmation.setTry': proc(['confirmation'], z.object({ ids, n: z.number().int().min(1).max(ORDER_LIMITS.tryMax), note: z.string().max(ORDER_LIMITS.statusNoteMax).nullable().optional(), messageSentVia: ConfInput.shape.messageSentVia, reorderToken: ConfInput.shape.reorderToken }), async (ctx, i) => {
    // the number of this call, never lower than the calls already made + 1 (so « Annuler après N appels » can be reached)
    return setConf(ctx, ConfInput.parse({ ids: i.ids, status: 'no_answer', note: i.note ?? null, messageSentVia: i.messageSentVia, reorderToken: i.reorderToken, tryN: i.n }));
  }),

  /** Blacklists the customers of these orders ("Bloquer le client"). */
  'confirmation.block': proc(['confirmation'], z.object({ ids, reason: z.string().max(200).nullable().optional() }), async (ctx, i) => {
    const rows = await ctx.db.query('SELECT DISTINCT customer_id FROM sales WHERE id = ANY($1) AND customer_id IS NOT NULL', [i.ids]);
    const cids = rows.map((r: any) => num(r.customer_id));
    // a person's decision: it stays (never lifted by itself), and the owner's other boutiques follow
    if (cids.length) await ctx.db.query('UPDATE customers SET blacklisted = true, blacklist_reason = COALESCE($2, blacklist_reason), blacklist_auto = false, blacklist_shop = NULL WHERE id = ANY($1)', [cids, i.reason ?? null]);
    const shared = cids.length ? await shareBlacklist(ctx, await blackNumbers(ctx.db, cids), true, i.reason ?? null) : [];
    ctx.emit({ type: 'orders' });
    return { customers: cids.length, shared };
  }),

  /** An order opened from a list: kept for this agent 10 minutes; held by another agent: who has it. */
  'confirmation.hold': proc(['confirmation'], z.object({ id }), (ctx, { id }) => holdOrder(ctx, id)),

  /** Gives back the order taken with orders.next (another agent can take it). */
  'confirmation.release': proc(['confirmation'], z.object({ id }), async (ctx, { id }) => {
    await ctx.db.query('UPDATE orders SET locked_by = NULL, locked_until = NULL WHERE id = $1 AND conf_agency_id IS NOT DISTINCT FROM $4::integer AND (locked_by = $2 OR $3)', [id, ctx.session.profile.id, ctx.session.isAdmin, agencyOf(ctx)]);
    return { ok: true };
  }),

  /** Small numbers above the single-order mode. */
  'confirmation.mine': proc(['confirmation'], z.object({}), async (ctx) => {
    const me = ctx.session.profile.id;
    const day = isoT(algiersDayStart(ctx.now()));
    const r = (
      await ctx.db.query(
        `SELECT
           count(*) FILTER (WHERE conf_status = ANY($1) AND ${dueNowSql(4)})::int AS due,
           count(*) FILTER (WHERE conf_status = ANY($1) AND NOT ${dueNowSql(4)})::int AS later,
           count(*) FILTER (WHERE conf_status = 'confirmed' AND agent_id = $2 AND confirmed_at >= $3)::int AS confirmed
         FROM sales o WHERE true${andSql(queueSql(ctx, 'conf'))}`,
        [CONF_TODO, me, day, await triedSince(ctx)],
      )
    )[0];
    const canc = (
      await ctx.db.query(
        `SELECT count(DISTINCT order_id)::int AS n FROM order_events WHERE kind = 'conf_status' AND user_id = $1 AND to_value IN ('cancelled','fake','wrong_number') AND at >= $2`,
        [me, day],
      )
    )[0];
    return { due: num(r?.due), later: num(r?.later), confirmed: num(r?.confirmed), cancelled: num(canc?.n) };
  }),

  /** Late calls / night orders / current slot for the agent (banner on every page). */
  'confirmation.banner': proc(['confirmation'], z.object({}), (ctx) => banner(ctx)),

  // ---- statistics (managers)
  'confirmation.firstCall': proc([...SHOP_MANAGERS], KfInput, (ctx, i) => firstCall(ctx, i)),
  /** Nouvelles › Statistiques: today only, live, no filters (the owner's design, 27 Nov 2026). */
  // (an agency's chief and chefs d'équipe too, on its orders: its people have the confirmation role there — 28 Nov 2026)
  'confirmation.nouvelles': proc([...CONF_MANAGERS], z.object({ team: z.string().max(40).optional(), per: KfInput.shape.per.unwrap().optional(), from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(), to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional() }), async (ctx, i) => {
    needStats(ctx);
    return nouvellesStats(ctx, i);
  }),
  'confirmation.period': proc([...SHOP_MANAGERS], KfInput, (ctx, i) => periodNew(ctx, i)),
  'confirmation.delivery': proc([...SHOP_MANAGERS], KfInput.extend({ on: z.enum(['created', 'confirmed']).default('created') }), (ctx, i) => deliveryPerf(ctx, i)),
  /** En cours › Statistiques, right now: how long the orders wait, called today or not, which to call first. */
  'confirmation.enCours': proc([...CONF_MANAGERS], EcInput, async (ctx, i) => {
    needStats(ctx);
    return enCoursStats(ctx, i);
  }),
  /** En cours › Statistiques over the days picked: the clients reached, at which call, and what was saved. */
  'confirmation.enCoursDays': proc([...CONF_MANAGERS], EcInput, async (ctx, i) => {
    needStats(ctx);
    return enCoursDays(ctx, i);
  }),
  /** The orders behind a number of En cours › Statistiques: the same people, the same orders. */
  'confirmation.enCoursOrders': proc([...CONF_MANAGERS], EcOrdersInput, async (ctx, i) => {
    needStats(ctx);
    return enCoursOrders(ctx, i);
  }),
  /** The red box over En cours (who leads the team): the orders there for more than 36 h, person by person. */
  'confirmation.old': proc([...CONF_MANAGERS], z.object({}), async (ctx) => {
    needStats(ctx);
    return oldOrders(ctx);
  }),
  'confirmation.confirmed': proc([...SHOP_MANAGERS], KfInput, (ctx, i) => confirmedKpis(ctx, i)),
  /** Confirmation › Statistiques: leads, Leads quality, why we lose them, upsell, speed, agents and products. */
  'confirmation.overview': proc([...SHOP_MANAGERS], KfInput, (ctx, i) => overview(ctx, i)),
  'confirmation.confirmees': proc([...CONF_MANAGERS], CfInput, async (ctx, i) => {
    needStats(ctx);
    return confirmeesStats(ctx, i);
  }),
  /** The orders behind a number of Confirmées › Statistiques (its bubble and its window): the same people, the same leads. */
  'confirmation.confirmeesOrders': proc([...CONF_MANAGERS], CfOrdersInput, async (ctx, i) => {
    needStats(ctx);
    return confirmeesOrders(ctx, i);
  }),
  /** « Changer le motif » of a lost order in that window (the owner, 2 Dec 2026): the same people (fixLost). */
  'confirmation.lostFix': proc([...CONF_MANAGERS], LostFixInput, (ctx, i) => fixLost(ctx, i)),
};

