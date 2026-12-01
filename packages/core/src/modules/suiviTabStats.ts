// Suivi › each tab's own « Statistiques » (the owner, 1 Dec 2026): Nouvelles alertes · Alertes en cours · Swap ·
// Commandes sauvées · Réclamation, behind the chart next to « Réglages ». Counted by the alert's day (« date de création
// de l'alerte », never the order's), each person his own numbers, a manager his team's, the seller his agents and each
// agency as one line (its agents stay private), an agency's chief one line per team.
// The owner's words for each number are in docs/suivi-stats.md. Money (« Argent sauvé ») only in Sauvé, only for the
// seller (store owner, administrators) — and the agency's chief on its own orders.
import { isShopManager, isShopOwner, kfRange, SHOP_MANAGERS } from '@pilotix/shared';
import { z } from 'zod';
import { iso, num, numOrNull } from '../db';
import { Ctx, forbidden, hasRole, proc } from '../rpc';
import { getSetting } from '../settings';
import { agencyLead, agencyOf, andSql, queueSql, suiviQueue } from './agencyscope';
import { agencyNames } from './agencies';
import { getPrefs } from './prefs';
import { deliveryDoneSql, deliveryOutcomeSql, followChangedHintSql } from './statusday';

const MIN = 60_000;
const HOUR = 60 * MIN;

export const SUIVI_STATS_TABS = ['alertes_new', 'alertes_encours', 'swap', 'traites', 'reclamation'] as const;
export type SuiviStatsTab = (typeof SUIVI_STATS_TABS)[number];

const input = z.object({
  tab: z.enum(SUIVI_STATS_TABS),
  per: z.enum(['today', 'yesterday', '7', '30', 'month', 'custom']).default('today'),
  from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
});

/** Who may open them: the suivi people, the store's managers and owner, an agency's chiefs (on its orders). */
export const canSuiviTabStats = (ctx: Ctx) =>
  ctx.shop?.kind !== 'marketer' && (hasRole(ctx.session, 'suivi', 'confirmation') || isShopManager(ctx.session) || agencyLead(ctx));

/** One line of a table: an agent, an agency (one line, its agents private), « Non affectées ». */
export interface SuiviStatsLine {
  key: string;
  kind: 'agent' | 'agency' | 'none';
  name: string;
  /** his team (an agency's chief groups the lines by team) */
  team: { key: string; name: string } | null;
  n: SuiviNums;
}

/** Every number of the five tabs, added up per line (medians: the raw minutes, `*Min` lists). */
export interface SuiviNums {
  // Nouvelles alertes
  received: number;
  firstMin: number[];
  onTime: number;
  waiting: number;
  reachedFirst: number;
  missed: number;
  // Alertes en cours
  inProgress: number;
  forgotten: number;
  reachedFinal: number;
  treated: number;
  decideMin: number[];
  relivrer: number;
  modifier: number;
  annuler: number;
  lostInProgress: number;
  // Swap
  swappable: number;
  swapped: number;
  swapDelivered: number;
  swapCancelled: number;
  swapMissed: number;
  swapMin: number[];
  // Commandes sauvées
  saved: number;
  savedRelivrer: number;
  savedModifier: number;
  savedSwap: number;
  pending: number;
  failed: number;
}

export const blankNums = (): SuiviNums => ({
  received: 0, firstMin: [], onTime: 0, waiting: 0, reachedFirst: 0, missed: 0,
  inProgress: 0, forgotten: 0, reachedFinal: 0, treated: 0, decideMin: [], relivrer: 0, modifier: 0, annuler: 0, lostInProgress: 0,
  swappable: 0, swapped: 0, swapDelivered: 0, swapCancelled: 0, swapMissed: 0, swapMin: [],
  saved: 0, savedRelivrer: 0, savedModifier: 0, savedSwap: 0, pending: 0, failed: 0,
});

export function addNums(a: SuiviNums, b: SuiviNums): SuiviNums {
  const x = blankNums() as unknown as Record<string, number | number[]>;
  const A = a as unknown as Record<string, number | number[]>;
  const B = b as unknown as Record<string, number | number[]>;
  for (const k of Object.keys(x)) x[k] = Array.isArray(A[k]) ? [...(A[k] as number[]), ...(B[k] as number[])] : (A[k] as number) + (B[k] as number);
  return x as unknown as SuiviNums;
}

/** Réclamation: one line per delivery company (it judges the company, not the agent). */
export interface ClaimLine {
  key: string;
  name: string;
  kind: string | null;
  total: number;
  open: number;
  silent48: number;
  answerMin: number[];
  delivered: number;
  closed: number;
  /** the réclamations by motif (« Livreur n'appelle pas », « Livreur a annulé »…) */
  reasons: Record<string, number>;
}

/** En cours › « Délai courier »: minutes from the réclamation to the parcel back on the road, one company. */
export interface CourierLine {
  key: string;
  name: string;
  kind: string | null;
  min: number[];
}

/** Argent sauvé (Commandes sauvées only): margin + return fee for Relivrer/Modifier, return fee − swap fee for a swap. */
export interface SavedMoney {
  total: number;
  margin: number;
  returnFees: number;
  swapNet: number;
  /** saved orders whose return fee is not known (no fee typed for their company and wilaya): not in the total */
  unknown: number;
  /** delivery rate with the team's saves, and without them (Relivrer and Modifier only, the owner's rule) */
  rate: { shipped: number; delivered: number; saved: number };
}

type Ev = { at: number; kind: string; from: string; to: string; user: number | null; data: any; note: string };

const t = (v: unknown) => (v === null || v === undefined ? NaN : v instanceof Date ? v.getTime() : Date.parse(iso(v)));
const BACK = (s: string) => s === 'returning' || s === 'returned';
/** a line a person wrote (not the company's news brought by a sync) */
const byPerson = (e: Ev) => e.user !== null && String(e.data?.courier ?? '') !== 'true';
/** « Perdu · Injoignable »: closed by the tries with no answer, never reached */
const UNREACHABLE = /injoignable|unreachable|no_answer|pas de r[ée]ponse/i;

async function suiviTabStats(ctx: Ctx, i: z.infer<typeof input>) {
  if (!canSuiviTabStats(ctx)) throw forbidden();
  const now = ctx.now();
  const { a, b } = kfRange(now, i);
  const prefs = await getPrefs(ctx.db);
  const firstMinutes = Math.round(prefs.suiviClock.firstHours * 60);
  const solveHours = prefs.suiviClock.solveHours;
  const scope = queueSql(ctx, suiviQueue(ctx));
  const teams = await getSetting(ctx.db, 'teams');
  const agencyId = agencyOf(ctx);
  const owner = agencyId === null && isShopOwner(ctx.session);
  // the store's agent manager: his team and himself (never another manager's team); an agency's chef d'équipe the same
  const me = Number(ctx.session.profile.id);
  const manager = agencyId === null && !owner && isShopManager(ctx.session);
  const mineOnly = !owner && !manager && !agencyLead(ctx);
  const managed = ctx.deliveryStatsRestricted
    ? new Set([me, ...(ctx.deliveryStatsTeams ?? []).flatMap((x) => x.agentIds)])
    : manager
      ? new Set([me, ...teams.filter((x) => x.managerId === me).flatMap((x) => x.agentIds)])
      : null;
  const names = new Map<number, string>((await ctx.db.query('SELECT id, name FROM profiles')).map((r: any) => [num(r.id), String(r.name ?? '')]));
  const agencies = agencyId === null ? new Map((await agencyNames(ctx)).map((x) => [x.id, x.name])) : new Map<number, string>();
  const inAgency = agencyId !== null ? new Map<number, number>((await ctx.db.query('SELECT id, agency_profile_id FROM profiles WHERE agency_id = $1', [agencyId])).map((r: any) => [num(r.id), r.agency_profile_id === null || r.agency_profile_id === undefined ? num(r.id) : num(r.agency_profile_id)])) : null;
  const teamOf = (agent: number | null) => {
    if (agent === null) return null;
    const at = ctx.deliveryStatsTeams?.find((x) => x.agentIds.includes(agent));
    if (at) return { key: String(at.id), name: at.name };
    const st = agencyId === null ? teams.find((x) => x.agentIds.includes(agent) || x.managerId === agent) : null;
    return st ? { key: String(st.id), name: st.name } : null;
  };
  /** the line an order counts on: its agent, its agency (a store's view), or « Non affectées » */
  const lineOf = (agent: number | null, agency: number | null): Omit<SuiviStatsLine, 'n'> => {
    if (agencyId === null && agency !== null) return { key: `agency:${agency}`, kind: 'agency', name: agencies.get(agency) ?? '', team: null };
    if (agent === null) return { key: 'none', kind: 'none', name: '', team: null };
    return { key: `agent:${inAgency?.get(agent) ?? agent}`, kind: 'agent', name: names.get(agent) ?? '—', team: teamOf(agent) };
  };
  const lines = new Map<string, SuiviStatsLine>();
  const bump = (agent: number | null, agency: number | null, f: (n: SuiviNums) => void) => {
    if (mineOnly && agent !== me) return;
    if (managed && agent !== null && !managed.has(agent)) return;
    const l = lineOf(agent, agency);
    let row = lines.get(l.key);
    if (!row) lines.set(l.key, (row = { ...l, n: blankNums() }));
    f(row.n);
  };

  if (i.tab === 'reclamation') return { tab: i.tab, firstMinutes, solveHours, lines: [] as SuiviStatsLine[], claims: await claimStats(ctx, scope, a, b, now, mineOnly ? me : null, managed), money: null as SavedMoney | null, courier: [] as CourierLine[] };

  // the parcels whose alert came in the period (the alert's day: « date de création de l'alerte »)
  const rows = await ctx.db.query(
    `SELECT o.id, o.follow_status, o.follow_agent_id, o.follow_agency_id, o.company_id, o.wilaya_id, o.shipped_at, co.name AS company_name, co.kind AS company_kind,
            (SELECT count(*) FROM order_events w WHERE w.order_id = o.id AND w.kind = 'follow_status' AND w.data->>'swap_from' IS NOT NULL)::int AS swaps_in,
            (SELECT min(e.at) FROM order_events e WHERE e.order_id = o.id AND e.kind = 'follow_status' AND e.to_value = 'alert' AND e.at >= $1 AND e.at < $2) AS alert_at
       FROM sales o LEFT JOIN delivery_companies co ON co.id = o.company_id
      WHERE EXISTS (SELECT 1 FROM order_events e WHERE e.order_id = o.id AND e.kind = 'follow_status' AND e.to_value = 'alert' AND e.at >= $1 AND e.at < $2)${andSql(scope)}`,
    [new Date(a).toISOString(), new Date(b).toISOString()],
  );
  const ids = rows.map((r: any) => num(r.id));
  const evs = new Map<number, Ev[]>();
  const changes = new Map<number, number[]>();
  const claimsOf = new Map<number, number[]>();
  const swapsOut = new Map<number, { id: number; at: number; by: number | null; status: string }>();
  for (let k = 0; k < ids.length; k += 1000) {
    const part = ids.slice(k, k + 1000);
    for (const e of await ctx.db.query(
      `SELECT order_id, at, kind, from_value, to_value, user_id, data, note FROM order_events
        WHERE order_id = ANY($1) AND kind IN ('follow_status', 'call', 'suivi_motif', 'sub_status', 'note', 'suivi_stuck') ORDER BY at, id`,
      [part],
    )) {
      const id = num(e.order_id);
      if (!evs.has(id)) evs.set(id, []);
      evs.get(id)!.push({ at: t(e.at), kind: String(e.kind), from: String(e.from_value ?? ''), to: String(e.to_value ?? ''), user: numOrNull(e.user_id), data: typeof e.data === 'string' ? JSON.parse(e.data || '{}') : e.data ?? {}, note: String(e.note ?? '') });
    }
    for (const p of await ctx.db.query('SELECT order_id, created_at FROM parcel_changes WHERE order_id = ANY($1) AND created_by IS NOT NULL', [part])) {
      const id = num(p.order_id);
      if (!changes.has(id)) changes.set(id, []);
      changes.get(id)!.push(t(p.created_at));
    }
    for (const c of await ctx.db.query('SELECT order_id, created_at FROM claims WHERE order_id = ANY($1) AND created_by IS NOT NULL', [part])) {
      const id = num(c.order_id);
      if (!claimsOf.has(id)) claimsOf.set(id, []);
      claimsOf.get(id)!.push(t(c.created_at));
    }
    // the swaps: another order got this parcel (« Colis swappé depuis … », not undone since)
    for (const s of await ctx.db.query(
      `SELECT s.order_id, (s.data->>'swap_from')::bigint AS from_id, s.at, s.user_id, o.follow_status FROM order_events s JOIN orders o ON o.id = s.order_id
        WHERE s.kind = 'follow_status' AND (s.data->>'swap_from')::bigint = ANY($1)
          AND NOT EXISTS (SELECT 1 FROM order_events u WHERE u.order_id = s.order_id AND u.kind = 'follow_status' AND u.data->>'unswap' IS NOT NULL AND u.at >= s.at)`,
      [part],
    ))
      swapsOut.set(num(s.from_id), { id: num(s.order_id), at: t(s.at), by: numOrNull(s.user_id), status: String(s.follow_status ?? '') });
  }

  // money (Commandes sauvées, the seller and an agency's chief only): margin of each saved order, return fee of its
  // company and wilaya, swap fee kept on the swap line
  const showMoney = i.tab === 'traites' && (owner || (agencyLead(ctx) && !ctx.deliveryStatsRestricted));
  const money: SavedMoney | null = showMoney ? { total: 0, margin: 0, returnFees: 0, swapNet: 0, unknown: 0, rate: { shipped: 0, delivered: 0, saved: 0 } } : null;
  const savedRelOrMod: number[] = [];
  // En cours › « Délai courier » (not in the agent's score): from the réclamation of « Relivrer » to the parcel back on
  // the road, by delivery company
  const courier = new Map<string, CourierLine>();
  const savedSwap: { id: number; fee: number }[] = [];

  for (const r of rows) {
    const id = num(r.id);
    const alertAt = t(r.alert_at);
    const status = String(r.follow_status ?? '');
    const agent = numOrNull(r.follow_agent_id);
    const agency = numOrNull(r.follow_agency_id);
    const E = (evs.get(id) ?? []).filter((e) => e.at >= alertAt);
    // the people's real work on the alert: a call, a status, a motif, a réclamation, a change sent to the company
    const work = [
      ...E.filter((e) => byPerson(e) && (['call', 'suivi_motif', 'sub_status', 'suivi_stuck'].includes(e.kind) || (e.kind === 'follow_status' && e.to !== 'delivered' && e.to !== 'alert') || (e.kind === 'note' && e.to === 'suivi_rappel'))).map((e) => ({ at: e.at, e })),
      ...(claimsOf.get(id) ?? []).filter((x) => x >= alertAt).map((at) => ({ at, e: null as Ev | null })),
      ...(changes.get(id) ?? []).filter((x) => x >= alertAt).map((at) => ({ at, e: null as Ev | null })),
    ].sort((x, y) => x.at - y.at);
    const first = work[0] ?? null;
    // the first thing done reached the client unless it was « Pas de réponse » / « Occupé »
    const firstReached = !!first && !(first.e?.kind === 'call' && (first.e.to === 'no_answer' || first.e.to === 'busy'));
    // the decision: back on the road (Relivrer / Modifier: a person moved it from alert to the road) or cancelled (« Perdu »)
    const back = E.find((e) => byPerson(e) && e.kind === 'follow_status' && e.from === 'alert' && (e.to === 'shipped' || e.to === 'out_for_delivery'));
    const lost = E.find((e) => e.kind === 'suivi_motif' && e.from === 'lost');
    const decided = [back?.at, lost?.at].filter((x): x is number => x !== undefined).sort((x, y) => x - y)[0];
    const modified = !!back && (changes.get(id) ?? []).some((x) => x >= alertAt && x <= back.at);
    const unreachable = !!lost && UNREACHABLE.test(`${lost.to} ${lost.note}`);
    const delivered = status === 'delivered';
    const deliveredAfterBack = !!back && delivered;
    const goneBack = BACK(status) || status === 'cancelled' || status === 'lost';
    const swap = swapsOut.get(id);
    // whose number: who did it (the « Relivrer », the « Perdu », the swap), else the parcel's agent
    const doer = (u: number | null | undefined) => (u !== null && u !== undefined && (agencyId !== null || agency === null) ? u : agent);

    bump(agent, agency, (n) => {
      n.received++;
      if (first) {
        const d = Math.max(0, (first.at - alertAt) / MIN);
        n.firstMin.push(d);
        if (d <= firstMinutes) n.onTime++;
        if (firstReached) n.reachedFirst++;
      } else if (status === 'alert') n.waiting++;
      else if (goneBack) n.missed++;
      if (first && status === 'alert' && decided === undefined) {
        n.inProgress++;
        if (now - alertAt > solveHours * HOUR) n.forgotten++;
      }
      if (first && decided === undefined && goneBack && !swap) n.lostInProgress++;
    });
    if (decided !== undefined) {
      const by = back ? back.user : lost?.user ?? null;
      bump(doer(by), agency, (n) => {
        n.treated++;
        n.decideMin.push(Math.max(0, (decided - alertAt) / MIN));
        if (back && back.at === decided) {
          if (modified) n.modifier++;
          else n.relivrer++;
        } else n.annuler++;
        if (!unreachable) n.reachedFinal++;
      });
    }
    // Swap: a parcel cancelled by its customer, or never reached after the tries (the owner, 30 Nov 2026)
    if (back && !modified) {
      const claimAt = (claimsOf.get(id) ?? []).filter((x) => x >= alertAt && x <= back.at).sort((x, y) => x - y)[0];
      if (claimAt !== undefined && (!mineOnly || agent === me) && (!managed || agent === null || managed.has(agent))) {
        const key = r.company_id === null || r.company_id === undefined ? 'own' : String(r.company_id);
        let c = courier.get(key);
        if (!c) courier.set(key, (c = { key, name: String(r.company_name ?? 'Livreurs internes'), kind: r.company_kind ?? null, min: [] }));
        c.min.push(Math.max(0, (back.at - claimAt) / MIN));
      }
    }
    // Swap only where the company swaps (ZR), a parcel cancelled by its customer or never reached, fewer than 2 swaps
    // already (ZR's rule, the owner 30 Nov 2026)
    if (lost && String(r.company_kind ?? '').startsWith('zr') && num(r.swaps_in) < 2) {
      bump(swap ? doer(swap.by) : doer(lost.user), agency, (n) => {
        n.swappable++;
        if (swap) {
          n.swapped++;
          n.swapMin.push(Math.max(0, (swap.at - lost.at) / MIN));
          if (swap.status === 'delivered') n.swapDelivered++;
          else if (BACK(swap.status) || swap.status === 'cancelled') n.swapCancelled++;
        } else if (goneBack) n.swapMissed++;
      });
    }
    // Commandes sauvées: delivered after « Relivrer » or « Modifier », or its parcel delivered to a swap's new client
    if (back) {
      bump(doer(back.user), agency, (n) => {
        if (deliveredAfterBack) {
          n.saved++;
          if (modified) n.savedModifier++;
          else n.savedRelivrer++;
        } else if (status === 'alert' || goneBack) n.failed++;
        else n.pending++;
      });
      if (deliveredAfterBack) savedRelOrMod.push(id);
    }
    if (swap && swap.status === 'delivered') {
      bump(doer(swap.by), agency, (n) => {
        n.saved++;
        n.savedSwap++;
      });
      const sw = (evs.get(swap.id) ?? []).find((e) => e.data?.swap_fee !== undefined);
      savedSwap.push({ id, fee: Number((sw?.data?.swap_fee as number) ?? 0) || 0 });
    }
    if (money && deliveredAfterBack) money.rate.saved++;
  }

  if (money) {
    // the delivery rate of the period, as En livraison counts it (each order on the day its status changed): delivered ÷
    // finished; « sans Suivi » takes the saves by Relivrer and Modifier out (a swap is the new client's order)
    const d = (
      await ctx.db.query(
        `SELECT count(*) FILTER (WHERE x.outcome = 'delivered')::int AS delivered, count(*)::int AS done
           FROM (SELECT ${deliveryOutcomeSql('o')} AS outcome, ${deliveryDoneSql('o')} AS done_at FROM sales o
                  WHERE o.follow_status IS NOT NULL AND ${followChangedHintSql('o', '$1', '$2', ['shipped_at'])}${andSql(scope)} OFFSET 0) x
          WHERE x.done_at >= $1 AND x.done_at < $2`,
        [new Date(a).toISOString(), new Date(b).toISOString()],
      )
    )[0];
    money.rate.shipped = num(d?.done);
    money.rate.delivered = num(d?.delivered);
    const all = [...savedRelOrMod, ...savedSwap.map((x) => x.id)];
    const fees = new Map<number, number | null>();
    if (all.length)
      for (const f of await ctx.db.query(
        `SELECT o.id, COALESCE((o.courier_fees->>'ret')::numeric, NULLIF(df.return_fee, 0)) AS return_fee FROM orders o LEFT JOIN delivery_fees df ON df.company_id = o.company_id AND df.wilaya_id = o.wilaya_id WHERE o.id = ANY($1)`,
        [all],
      ))
        fees.set(num(f.id), f.return_fee === null || f.return_fee === undefined || num(f.return_fee) <= 0 ? null : num(f.return_fee));
    const margins = new Map<number, number>();
    if (savedRelOrMod.length)
      for (const m of await ctx.db.query(
        `SELECT order_id, sum(qty * (unit_price - coalesce(purchase_price, 0))) AS m FROM order_items WHERE order_id = ANY($1) GROUP BY order_id`,
        [savedRelOrMod],
      ))
        margins.set(num(m.order_id), Math.round(num(m.m)));
    for (const id of savedRelOrMod) {
      const fee = fees.get(id) ?? null;
      const m = margins.get(id) ?? 0;
      money.margin += m;
      if (fee === null) money.unknown++;
      else money.returnFees += fee;
    }
    for (const s of savedSwap) {
      const fee = fees.get(s.id) ?? null;
      if (fee === null) money.unknown++;
      else money.swapNet += fee - s.fee;
    }
    money.total = money.margin + money.returnFees + money.swapNet;
  }
  return { tab: i.tab, firstMinutes, solveHours, lines: [...lines.values()], claims: null as ClaimLine[] | null, money, courier: [...courier.values()].sort((x, y) => y.min.length - x.min.length) };
}

/** Réclamation: the réclamations sent in the period, by delivery company — how fast it answers, how many end delivered. */
async function claimStats(ctx: Ctx, scope: string, a: number, b: number, now: number, mine: number | null, managed: Set<number> | null): Promise<ClaimLine[]> {
  const rows = await ctx.db.query(
    `SELECT c.id, c.company_id, co.name AS company_name, co.kind AS company_kind, c.status, c.created_at, c.sent_at, c.resolved_at, c.ext_answer, c.ext_synced_at, c.created_by, c.reason, o.follow_status, o.follow_agent_id
       FROM claims c JOIN sales o ON o.id = c.order_id LEFT JOIN delivery_companies co ON co.id = c.company_id
      WHERE c.created_at >= $1 AND c.created_at < $2${andSql(scope)}`,
    [new Date(a).toISOString(), new Date(b).toISOString()],
  );
  const out = new Map<string, ClaimLine>();
  for (const c of rows) {
    const agent = numOrNull(c.follow_agent_id) ?? numOrNull(c.created_by);
    if (mine !== null && agent !== mine) continue;
    if (managed && agent !== null && !managed.has(agent)) continue;
    const key = c.company_id === null || c.company_id === undefined ? 'own' : String(c.company_id);
    let l = out.get(key);
    if (!l) out.set(key, (l = { key, name: String(c.company_name ?? 'Livreurs internes'), kind: c.company_kind ?? null, total: 0, open: 0, silent48: 0, answerMin: [], delivered: 0, closed: 0, reasons: {} }));
    l.total++;
    const why = String(c.reason ?? 'other');
    l.reasons[why] = (l.reasons[why] ?? 0) + 1;
    const sent = t(c.sent_at ?? c.created_at);
    const answered = !Number.isNaN(t(c.resolved_at)) ? t(c.resolved_at) : c.ext_answer ? t(c.ext_synced_at) : NaN;
    const done = c.status === 'resolved' || c.status === 'lost';
    if (!done) l.open++;
    if (Number.isNaN(answered)) {
      if (!done && now - sent > 48 * HOUR) l.silent48++;
    } else l.answerMin.push(Math.max(0, (answered - sent) / MIN));
    if (done || c.follow_status === 'delivered' || BACK(String(c.follow_status))) {
      l.closed++;
      if (c.follow_status === 'delivered') l.delivered++;
    }
  }
  return [...out.values()].sort((x, y) => y.total - x.total);
}

export const suiviTabStatsProcs = {
  // the suivi and confirmation people (their own numbers), the store's managers and owner (the administrators always)
  'suivi.tabStats': proc(['suivi', 'confirmation', ...SHOP_MANAGERS], input, suiviTabStats),
};
