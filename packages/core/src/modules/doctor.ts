// Co-Pilot (Accueil): looks at the shop and warns before a problem grows — stock running out, orders nobody called,
// parcels stuck, returns going up, agents slowing down, cash not collected. Each check gives an item (bad / warn / ok);
// the app writes the sentences (doctor.c.<id>).
//
// Each person sees the part that is theirs, so their score is about their own work:
//   - admin / vendeur: the whole shop;
//   - agent manager: the areas the admin gave them (team-wide: Confirmation, Dépôt, Suivi);
//   - confirmation agent: their own orders (not called, late callbacks, their rate, them vs the team);
//   - suivi agent: their own parcels (stuck, alerts, their delivery rate);
//   - dépôt: stock and orders waiting to leave;  marketer: orders dropping, fake orders (the ads' quality).
// Someone with several roles gets each part. Nobody else (livreur) gets any check.
import { isShopOwner, jobSuiviOnly } from '@pilotix/shared';
import { algiersDayStart, CONF_DONE_BAD, CONF_TODO, DoctorItem, DoctorLine, doctorScore, doctorSort, FOLLOW_ON_ROAD, payIsOn, ShopDoctorReport, SQL_CONF_CONFIRMED, SQL_FOLLOW_BACK, SQL_FOLLOW_DELIVERED, SQL_FOLLOW_TO_PREPARE } from '@pilotix/shared';
import { z } from 'zod';
import { iso, num } from '../db';
import { Ctx, proc } from '../rpc';
import { teamCountsSql } from './carts';
import { payAlerts } from './pay';
import { allowedAreas } from './stats';

const H = 3_600_000;
const D = 24 * H;
const ratio = (a: number, b: number) => (b > 0 ? a / b : null);
const pts = (x: number) => Math.round(x * 1000) / 10; // 0.123 → 12.3

type CheckId = 'stockOut' | 'stockSoon' | 'notCalled' | 'lateCallbacks' | 'confRate' | 'fakeOrders' | 'weakAgents' | 'meVsTeam' | 'notShipped' | 'stuckParcels' | 'openAlerts' | 'returns' | 'badWilayas' | 'ordersDrop' | 'adIssues' | 'cashLate' | 'payNoPlan' | 'payNotReceived';
const ALL: CheckId[] = ['stockOut', 'stockSoon', 'notCalled', 'lateCallbacks', 'confRate', 'fakeOrders', 'weakAgents', 'notShipped', 'stuckParcels', 'openAlerts', 'returns', 'badWilayas', 'ordersDrop', 'adIssues', 'cashLate', 'payNoPlan', 'payNotReceived'];
const CONF_TEAM: CheckId[] = ['notCalled', 'lateCallbacks', 'confRate', 'fakeOrders', 'weakAgents'];
const CONF_MINE: CheckId[] = ['notCalled', 'lateCallbacks', 'confRate', 'meVsTeam'];
const DEPOT: CheckId[] = ['stockOut', 'stockSoon', 'notShipped'];
const SUIVI_TEAM: CheckId[] = ['stuckParcels', 'openAlerts', 'returns', 'badWilayas'];
const SUIVI_MINE: CheckId[] = ['stuckParcels', 'openAlerts', 'returns'];
const MARKETER: CheckId[] = ['ordersDrop', 'fakeOrders', 'adIssues'];

export interface DoctorScope {
  checks: Set<CheckId>;
  /** the whole shop (admin / vendeur) */
  whole: boolean;
  /** confirmation checks on this agent's own orders */
  mineConf: boolean;
  /** suivi checks on this agent's own parcels */
  mineSuivi: boolean;
}

/** What this person's Co-Pilot looks at (see the top of the file). */
export async function doctorScope(ctx: Ctx): Promise<DoctorScope> {
  const s = ctx.session;
  if (isShopOwner(s)) return { checks: new Set(ALL), whole: true, mineConf: false, mineSuivi: false };
  const checks = new Set<CheckId>();
  let mineConf = false;
  let mineSuivi = false;
  const team = s.roles.includes('agent_manager') ? await allowedAreas(ctx) : [];
  if (team.includes('confirmation')) CONF_TEAM.forEach((c) => checks.add(c));
  else if (s.roles.includes('confirmation')) {
    mineConf = true;
    CONF_MINE.forEach((c) => checks.add(c));
  }
  if (team.includes('suivi')) SUIVI_TEAM.forEach((c) => checks.add(c));
  // (an agent manager's Suivi from his job alone: his Doctor stays a manager's — shared › jobSuiviOnly)
  else if (s.roles.includes('suivi') && !jobSuiviOnly(s)) {
    mineSuivi = true;
    SUIVI_MINE.forEach((c) => checks.add(c));
  }
  if (team.includes('depot') || s.roles.includes('depot')) DEPOT.forEach((c) => checks.add(c));
  if (s.roles.includes('marketer')) MARKETER.forEach((c) => checks.add(c));
  return { checks, whole: false, mineConf, mineSuivi };
}

export async function shopDoctor(ctx: Ctx): Promise<ShopDoctorReport> {
  const scope = await doctorScope(ctx);
  const want = (c: CheckId) => scope.checks.has(c);
  const me = Number(ctx.session.profile.id);
  // an agent's own orders / parcels (the id is a number from the session, never text from a request)
  const confMine = scope.mineConf ? ` AND agent_id = ${me}` : '';
  const suiviMine = scope.mineSuivi ? ` AND follow_agent_id = ${me}` : '';
  const now = ctx.now();
  const at = (ms: number) => new Date(now - ms).toISOString();
  const q = (sql: string, params: unknown[] = []) => ctx.db.query(sql, params);
  const one = async (sql: string, params: unknown[] = []) => (await q(sql, params))[0] ?? {};
  const items: DoctorItem[] = [];
  const money = ctx.session.isAdmin;

  // ------------------------------------------------------------ stock
  // sold per day = quantities of the orders confirmed in the last 7 days; days left = (stock − what confirmed orders still
  // need) ÷ sold per day. Stock leaves the shelves when the parcel is shipped: to_prepare and prepared orders still need it.
  if (want('stockOut') || want('stockSoon')) {
  const stock = await q(
    `WITH sold AS (
       SELECT i.variant_id, sum(i.qty)::numeric / 7 AS per_day
         FROM order_items i JOIN sales o ON o.id = i.order_id
        WHERE o.confirmed_at >= $1 AND o.conf_status IN (${SQL_CONF_CONFIRMED}) AND i.variant_id IS NOT NULL
        GROUP BY i.variant_id),
     waiting AS (
       SELECT i.variant_id, sum(i.qty)::int AS qty
         FROM order_items i JOIN sales o ON o.id = i.order_id
        WHERE (o.conf_status = 'no_stock' OR (o.conf_status = 'confirmed' AND COALESCE(o.follow_status, 'to_prepare') IN ('to_prepare','prepared')))
          AND i.variant_id IS NOT NULL
        GROUP BY i.variant_id),
     have AS (SELECT variant_id, sum(qty)::int AS qty FROM stock GROUP BY variant_id)
     SELECT v.id, p.name, v.title, COALESCE(h.qty, 0) AS qty, COALESCE(s.per_day, 0) AS per_day, COALESCE(w.qty, 0) AS waiting
       FROM product_variants v JOIN products p ON p.id = v.product_id
       LEFT JOIN have h ON h.variant_id = v.id LEFT JOIN sold s ON s.variant_id = v.id LEFT JOIN waiting w ON w.variant_id = v.id
      WHERE v.active AND p.active AND NOT p.is_service AND (COALESCE(s.per_day, 0) > 0 OR COALESCE(w.qty, 0) > 0)`,
    [at(7 * D)],
  );
  const vname = (r: any) => (r.title ? `${r.name} · ${r.title}` : (r.name as string));
  const out = stock.filter((r: any) => num(r.waiting) > num(r.qty)).map((r: any) => ({ label: vname(r), n: num(r.waiting) - num(r.qty), unit: 'n' as const }));
  out.sort((a, b) => b.n - a.n);
  items.push(
    out.length
      ? { id: 'stockOut', level: 'bad', area: 'stock', params: { count: out.length, orders: out.reduce((s, x) => s + x.n, 0) }, list: out.slice(0, 6), href: '#/produits/stock' }
      : { id: 'stockOut', level: 'ok', area: 'stock', href: '#/produits/stock' },
  );
  const soon: DoctorLine[] = stock
    .filter((r: any) => num(r.per_day) > 0 && num(r.qty) >= num(r.waiting))
    .map((r: any) => ({ label: vname(r), n: Math.max(1, Math.floor((num(r.qty) - num(r.waiting)) / Number(r.per_day))), unit: 'days' as const }))
    .filter((x: DoctorLine) => x.n <= 5)
    .sort((a: DoctorLine, b: DoctorLine) => a.n - b.n);
  items.push(
    soon.length
      ? { id: 'stockSoon', level: soon[0].n <= 2 ? 'bad' : 'warn', area: 'stock', params: { count: soon.length, days: soon[0].n }, list: soon.slice(0, 6), href: '#/produits/achats' }
      : { id: 'stockSoon', level: 'ok', area: 'stock', href: '#/produits/achats' },
  );
  }

  // ------------------------------------------------------------ confirmation
  if (want('notCalled')) {
  const nc = await one(
    `SELECT count(*)::int AS n, min(created_at) AS oldest FROM sales WHERE conf_status IN ('new','to_check') AND attempts = 0 AND created_at < $1${confMine}`,
    [at(2 * H)],
  );
  const ncN = num(nc.n);
  const ncH = nc.oldest ? Math.floor((now - Date.parse(iso(nc.oldest))) / H) : 0;
  items.push(
    ncN
      ? { id: 'notCalled', level: ncN >= 20 || ncH >= 24 ? 'bad' : 'warn', area: 'confirmation', params: { count: ncN, hours: ncH }, href: '#/confirmation/nouvelles' }
      : { id: 'notCalled', level: 'ok', area: 'confirmation', href: '#/confirmation/nouvelles' },
  );
  }
  if (want('lateCallbacks')) {
  const cb = num((await one(`SELECT count(*)::int AS n FROM sales WHERE conf_status = ANY($1) AND next_call_at IS NOT NULL AND next_call_at < $2${confMine}`, [CONF_TODO, at(H)])).n);
  items.push(cb ? { id: 'lateCallbacks', level: cb >= 30 ? 'bad' : 'warn', area: 'confirmation', params: { count: cb }, href: '#/confirmation/attente' } : { id: 'lateCallbacks', level: 'ok', area: 'confirmation', href: '#/confirmation/attente' });
  }

  // confirmation rate: orders received in the last 7 days vs the 7 days before (decided ones only)
  if (want('confRate')) {
  const rate = async (from: string, to: string) => {
    const r = await one(
      `SELECT count(*) FILTER (WHERE conf_status IN (${SQL_CONF_CONFIRMED}))::int AS ok, count(*) FILTER (WHERE conf_status = ANY($3))::int AS ko
         FROM sales WHERE created_at >= $1 AND created_at < $2 AND ${teamCountsSql()}${confMine}`,
      [from, to, CONF_DONE_BAD],
    );
    return { ok: num(r.ok), all: num(r.ok) + num(r.ko) };
  };
  const c1 = await rate(at(7 * D), at(0));
  const c0 = await rate(at(14 * D), at(7 * D));
  const r1 = ratio(c1.ok, c1.all);
  const r0 = ratio(c0.ok, c0.all);
  if (r1 === null || r0 === null || c1.all < 20 || c0.all < 20) items.push({ id: 'confRate', level: 'info', area: 'confirmation', href: '#/dashboard/confirmation' });
  else {
    const drop = r0 - r1;
    items.push({ id: drop >= 0.05 ? 'confRateDrop' : 'confRate', level: drop >= 0.15 ? 'bad' : drop >= 0.05 ? 'warn' : 'ok', area: 'confirmation', params: { now: pts(r1), before: pts(r0), drop: pts(Math.max(drop, 0)) }, href: '#/dashboard/confirmation' });
  }
  }

  // fake / wrong numbers: more than 1 order in 7 → bad ads or someone playing
  if (want('fakeOrders')) {
  const fk = await one(`SELECT count(*) FILTER (WHERE conf_status IN ('fake','wrong_number'))::int AS f, count(*)::int AS n FROM sales WHERE created_at >= $1`, [at(7 * D)]);
  const fr = ratio(num(fk.f), num(fk.n));
  items.push(
    fr !== null && num(fk.n) >= 20 && fr >= 0.08
      ? { id: 'fakeOrders', level: fr >= 0.15 ? 'bad' : 'warn', area: 'confirmation', params: { pct: pts(fr), count: num(fk.f) }, href: '#/commandes/tout' }
      : { id: 'fakeOrders', level: 'ok', area: 'confirmation', params: { pct: fr === null ? 0 : pts(fr) } },
  );
  }

  // agents far below the team (7 days, at least 20 orders decided)
  if (want('weakAgents') || want('meVsTeam')) {
  const ag = await q(
    `SELECT o.agent_id AS id, p.name, count(*) FILTER (WHERE o.conf_status IN (${SQL_CONF_CONFIRMED}))::int AS ok, count(*) FILTER (WHERE o.conf_status = ANY($2))::int AS ko
       FROM sales o JOIN profiles p ON p.id = o.agent_id
      WHERE o.created_at >= $1 AND o.agent_id IS NOT NULL AND ${teamCountsSql('o.')} GROUP BY o.agent_id, p.name`,
    [at(7 * D), CONF_DONE_BAD],
  );
  const team = ratio(
    ag.reduce((s: number, a: any) => s + num(a.ok), 0),
    ag.reduce((s: number, a: any) => s + num(a.ok) + num(a.ko), 0),
  );
  const weak: DoctorLine[] =
    team === null
      ? []
      : ag
          .filter((a: any) => num(a.ok) + num(a.ko) >= 20)
          .map((a: any) => ({ label: a.name as string, n: pts(num(a.ok) / (num(a.ok) + num(a.ko))), unit: 'pct' as const }))
          .filter((a: DoctorLine) => a.n <= pts(team) - 12)
          .sort((a: DoctorLine, b: DoctorLine) => a.n - b.n);
  if (want('weakAgents'))
  items.push(
    weak.length
      ? { id: 'weakAgents', level: 'warn', area: 'team', params: { count: weak.length, team: pts(team!) }, list: weak.slice(0, 5), href: '#/dashboard/confirmation' }
      : { id: 'weakAgents', level: team === null ? 'info' : 'ok', area: 'team', params: { team: team === null ? 0 : pts(team) }, href: '#/dashboard/confirmation' },
  );
  // an agent: their own rate next to the team's (7 days, at least 20 orders decided)
  if (want('meVsTeam')) {
    const mine = ag.find((a: any) => num(a.id) === me);
    const n = mine ? num(mine.ok) + num(mine.ko) : 0;
    const my = mine && n ? num(mine.ok) / n : null;
    if (my === null || team === null || n < 20) items.push({ id: 'meVsTeam', level: 'info', area: 'team', params: { me: my === null ? 0 : pts(my), team: team === null ? 0 : pts(team) }, href: '#/confirmation' });
    else {
      const gap = team - my;
      items.push({ id: 'meVsTeam', level: gap >= 0.2 ? 'bad' : gap >= 0.1 ? 'warn' : 'ok', area: 'team', params: { me: pts(my), team: pts(team), gap: pts(Math.max(gap, 0)) }, href: '#/confirmation' });
    }
  }
  }

  // ------------------------------------------------------------ depot
  if (want('notShipped')) {
  const st = await one(`SELECT count(*)::int AS n, min(confirmed_at) AS oldest FROM sales WHERE follow_status IN (${SQL_FOLLOW_TO_PREPARE}) AND confirmed_at < $1`, [at(2 * D)]);
  const stN = num(st.n);
  items.push(
    stN
      ? { id: 'notShipped', level: stN >= 30 ? 'bad' : 'warn', area: 'depot', params: { count: stN, days: st.oldest ? Math.floor((now - Date.parse(iso(st.oldest))) / D) : 2 }, href: '#/depot/preparer' }
      : { id: 'notShipped', level: 'ok', area: 'depot', href: '#/depot/preparer' },
  );
  }

  // ------------------------------------------------------------ delivery
  if (want('stuckParcels')) {
  const road = num(
    (await one(`SELECT count(*)::int AS n FROM sales WHERE follow_status = ANY($1) AND shipped_at < $2 AND COALESCE(ext_status_at, shipped_at) < $3${suiviMine}`, [FOLLOW_ON_ROAD, at(8 * D), at(3 * D)])).n,
  );
  items.push(road ? { id: 'stuckParcels', level: road >= 20 ? 'bad' : 'warn', area: 'delivery', params: { count: road }, href: '#/suivi' } : { id: 'stuckParcels', level: 'ok', area: 'delivery', href: '#/suivi' });
  }

  if (want('openAlerts')) {
  const al = num((await one(`SELECT count(*)::int AS n FROM sales WHERE follow_status = 'alert' AND COALESCE(sub_status,'') <> 'alert_traitee'${suiviMine}`)).n);
  items.push(al ? { id: 'openAlerts', level: al >= 15 ? 'bad' : 'warn', area: 'delivery', params: { count: al }, href: '#/suivi/alertes' } : { id: 'openAlerts', level: 'ok', area: 'delivery', href: '#/suivi/alertes' });
  }

  // delivery rate: last 14 days vs the 14 before (delivered ÷ delivered + returned)
  if (want('returns')) {
  const dr = async (from: string, to: string) => {
    const r = await one(
      `SELECT count(*) FILTER (WHERE follow_status IN (${SQL_FOLLOW_DELIVERED}) AND delivered_at >= $1 AND delivered_at < $2)::int AS d,
              count(*) FILTER (WHERE follow_status IN (${SQL_FOLLOW_BACK}) AND COALESCE(returning_at, returned_at, updated_at) >= $1 AND COALESCE(returning_at, returned_at, updated_at) < $2)::int AS r
         FROM sales WHERE TRUE${suiviMine}`,
      [from, to],
    );
    return { d: num(r.d), all: num(r.d) + num(r.r) };
  };
  const d1 = await dr(at(14 * D), at(0));
  const d0 = await dr(at(28 * D), at(14 * D));
  const e1 = ratio(d1.d, d1.all);
  const e0 = ratio(d0.d, d0.all);
  if (e1 === null || d1.all < 20) items.push({ id: 'returns', level: 'info', area: 'delivery', href: '#/dashboard/suivi' });
  else {
    const drop = e0 === null || d0.all < 20 ? 0 : e0 - e1;
    const level = e1 < 0.55 || drop >= 0.12 ? 'bad' : e1 < 0.7 || drop >= 0.05 ? 'warn' : 'ok';
    items.push({ id: level === 'ok' ? 'returns' : 'returnsUp', level, area: 'delivery', params: { now: pts(e1), before: e0 === null ? pts(e1) : pts(e0), back: pts(1 - e1) }, href: '#/dashboard/suivi' });
  }
  }
  // wilayas that send many parcels back (30 days, at least 12 parcels)
  if (want('badWilayas')) {
  const wl = await q(
    `SELECT wilaya_id AS w,
            count(*) FILTER (WHERE follow_status IN (${SQL_FOLLOW_DELIVERED}))::int AS d,
            count(*) FILTER (WHERE follow_status IN (${SQL_FOLLOW_BACK}))::int AS r
       FROM sales WHERE shipped_at >= $1 AND follow_status IN ('delivered','exchanged','returning','returned') GROUP BY 1`,
    [at(30 * D)],
  );
  const badW: DoctorLine[] = wl
    .filter((x: any) => num(x.d) + num(x.r) >= 12)
    .map((x: any) => ({ label: '', wilaya: num(x.w), n: pts(num(x.r) / (num(x.d) + num(x.r))), unit: 'pct' as const }))
    .filter((x: DoctorLine) => x.n >= 40)
    .sort((a: DoctorLine, b: DoctorLine) => b.n - a.n);
  items.push(
    badW.length
      ? { id: 'badWilayas', level: badW[0].n >= 55 ? 'bad' : 'warn', area: 'delivery', params: { count: badW.length }, list: badW.slice(0, 5), href: '#/dashboard/suivi' }
      : { id: 'badWilayas', level: 'ok', area: 'delivery' },
  );
  }

  // ------------------------------------------------------------ sales
  // yesterday (Algeria day) vs the 7 days before it
  if (want('ordersDrop')) {
  const today0 = algiersDayStart(now);
  const y0 = new Date(today0 - D).toISOString();
  const yN = num((await one(`SELECT count(*)::int AS n FROM sales WHERE created_at >= $1 AND created_at < $2`, [y0, new Date(today0).toISOString()])).n);
  const wkN = num((await one(`SELECT count(*)::int AS n FROM sales WHERE created_at >= $1 AND created_at < $2`, [new Date(today0 - 8 * D).toISOString(), y0])).n);
  const avg = wkN / 7;
  if (avg < 5) items.push({ id: 'ordersDrop', level: 'info', area: 'sales', params: { yesterday: yN, avg: Math.round(avg) } });
  else {
    const fall = 1 - yN / avg;
    items.push({ id: fall >= 0.3 ? 'ordersDrop' : 'ordersOk', level: fall >= 0.5 ? 'bad' : fall >= 0.3 ? 'warn' : 'ok', area: 'sales', params: { yesterday: yN, avg: Math.round(avg), drop: pts(Math.max(fall, 0)) }, href: '#/marketing' });
  }
  }

  // ------------------------------------------------------------ ads
  // Meta's ad account webhooks (hooks/meta-app): ads, ad sets or campaigns rejected or with a problem, not fixed yet (14 days)
  if (want('adIssues')) {
    const ai = await q(
      `SELECT i.object_id, i.level, i.kind, i.summary, COALESCE(a.name, s.name) AS name
         FROM ad_issues i LEFT JOIN ads a ON a.id = i.object_id LEFT JOIN adsets s ON s.id = i.object_id
        WHERE i.resolved_at IS NULL AND i.at >= $1 ORDER BY (i.kind = 'rejected') DESC, i.at DESC`,
      [at(14 * D)],
    );
    const rejected = ai.filter((r: any) => r.kind === 'rejected').length;
    const list: DoctorLine[] = ai.slice(0, 6).map((r: any) => ({ label: `${r.name ?? `#${r.object_id}`}${r.summary ? ` · ${r.summary}` : r.kind === 'rejected' ? ' · DISAPPROVED' : ''}`, n: 0, unit: 'text' as const }));
    items.push(
      ai.length
        ? { id: 'adIssues', level: rejected ? 'bad' : 'warn', area: 'ads', params: { count: ai.length, rejected }, list, href: '#/marketing/publicite' }
        : { id: 'adIssues', level: 'ok', area: 'ads', href: '#/marketing/publicite' },
    );
  }

  // ------------------------------------------------------------ cash
  if (want('cashLate')) {
  const cash = await one(`SELECT count(*)::int AS n, COALESCE(sum(total),0)::bigint AS v FROM sales WHERE follow_status = 'delivered' AND NOT cashed AND delivered_at < $1`, [at(10 * D)]);
  const cN = num(cash.n);
  items.push(
    cN
      ? { id: 'cashLate', level: cN >= 50 ? 'bad' : 'warn', area: 'cash', params: money ? { count: cN, amount: num(cash.v) } : { count: cN }, href: '#/caisse/due' }
      : { id: 'cashLate', level: 'ok', area: 'cash', href: '#/caisse/due' },
  );
  }

  // ------------------------------------------------------------ agent pay (the owner only: it is about money; a store's only)
  if (money && payIsOn(ctx.shop) && (want('payNoPlan') || want('payNotReceived'))) {
    const pa = await payAlerts(ctx.db, now);
    items.push(
      pa.noPlan.length
        ? { id: 'payNoPlan', level: 'bad', area: 'cash', params: { count: pa.noPlan.length }, list: pa.noPlan.slice(0, 6).map((x) => ({ label: x.name, n: 0, unit: 'text' as const })), href: '#/caisse/paie' }
        : { id: 'payNoPlan', level: 'ok', area: 'cash', href: '#/caisse/paie' },
    );
    items.push(
      pa.notReceived.length
        ? { id: 'payNotReceived', level: 'bad', area: 'cash', params: { count: pa.notReceived.length, amount: pa.notReceived.reduce((s, x) => s + x.amount, 0) }, list: pa.notReceived.slice(0, 6).map((x) => ({ label: x.name, n: x.amount, unit: 'da' as const })), href: '#/caisse/paie' }
        : { id: 'payNotReceived', level: 'ok', area: 'cash', href: '#/caisse/paie' },
    );
  }

  const sorted = doctorSort(items);
  // a shop with no order yet: every check is « fine » only because there is nothing to look at
  const any = await one('SELECT EXISTS (SELECT 1 FROM sales) AS x');
  return { checkedAt: new Date(now).toISOString(), score: doctorScore(sorted), items: sorted, scope: { whole: scope.whole, mine: scope.mineConf || scope.mineSuivi }, empty: !any.x };
}

/** One ad object Meta warned about (an ad account webhook): stored, or marked fixed when Meta says it runs again. */
export const AdIssueInput = z.object({
  accountId: z.string().max(40),
  objectId: z.string().regex(/^\d{1,30}$/),
  level: z.string().max(20),
  kind: z.enum(['issue', 'rejected', 'ok']),
  code: z.string().max(20).nullable(),
  summary: z.string().max(200).nullable(),
  message: z.string().max(1000).nullable(),
});
export async function adIssue(ctx: Ctx, i: z.infer<typeof AdIssueInput>): Promise<{ ok: true }> {
  if (i.kind === 'ok') await ctx.db.query(`UPDATE ad_issues SET resolved_at = now() WHERE object_id = $1 AND resolved_at IS NULL`, [i.objectId]);
  else
    await ctx.db.query(
      `INSERT INTO ad_issues (object_id, account_id, level, kind, code, summary, message, at, resolved_at) VALUES ($1,$2,$3,$4,$5,$6,$7, now(), NULL)
       ON CONFLICT (object_id) DO UPDATE SET account_id = EXCLUDED.account_id, level = EXCLUDED.level,
         kind = CASE WHEN ad_issues.resolved_at IS NULL AND ad_issues.kind = 'rejected' THEN 'rejected' ELSE EXCLUDED.kind END,
         code = COALESCE(EXCLUDED.code, ad_issues.code), summary = COALESCE(EXCLUDED.summary, ad_issues.summary),
         message = COALESCE(EXCLUDED.message, ad_issues.message), at = now(), resolved_at = NULL`,
      [i.objectId, i.accountId, i.level, i.kind, i.code, i.summary, i.message],
    );
  return { ok: true };
}

export const doctorProcs = {
  // Meta's ad account webhooks (the server, with the shop's system session)
  'ads.issue': proc([], AdIssueInput, (ctx, i) => adIssue(ctx, i)),
  // everyone: each person gets the checks of their own work (none for a livreur)
  'stats.doctor': proc(null, z.object({}), (ctx) => shopDoctor(ctx)),
};
