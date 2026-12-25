// « Les chiffres des équipes » compared with the orders each night (ledger S-10c, docs/late-numbers.md): do the team boards
// (Dashboard, Accueil: late on purpose for 20 s) and the stats say what the orders say? One shop at a time, READ ONLY, all
// from one moment of the shop, so an order that moves meanwhile is never a difference. Nothing is corrected.
//
// The screen's side is the screen's own code (board.ts, stats.ts), asked as an administrator. The other side is counted
// here straight from the tables, another way on purpose (days cut by the database's own Algiers clock); only the groups of
// statuses are shared (@pilotix/shared). The period: the last `LATE_CHECK_DAYS` whole Algiers days, today left out.
//
// Not compared: speeds, on-time rates, reasons, upsell, calls and ignored alerts (rules of their own: no plain count of the
// orders to put beside them), an agent's own day (`stats.me`, counted by the boards' code), and the 20 s memory itself: it
// lives in the website's process, and test/nocache.test.ts holds it to 20 s.
import { algiersDayStart, CONF_CONFIRMED, CONF_TODO, SQL_CONF_CONFIRMED, SQL_FOLLOW_BACK, SQL_FOLLOW_DELIVERED, SQL_FOLLOW_ON_ROAD, sqlStatuses, type DoctorItem, type DoctorLine } from '@pilotix/shared';
import { Db, num } from '../db';
import { Ctx, makeSession } from '../rpc';
import { board } from './board';
import { CART_CAME } from './carts';
import { livreursStats, statsProcs } from './stats';

export const LATE_CHECK_DAYS = 30;
const DAY = 86_400_000;
const LINES = 12;

export interface LateFinding {
  /** the screen, then its number (French, like the control room's other labels) */
  what: string;
  unit: 'n' | 'da';
  /** the screen's total, and the orders' */
  shown: number;
  exact: number;
  /** what does not match, member by member (or day by day), each counted as positive */
  gap: number;
}

/** What the orders say, for one value of a column (an agent, a livreur, a day…). */
type Exact = Record<
  'received' | 'confirmed' | 'shipped' | 'delivered' | 'revenue' | 'returned' | 'todo' | 'noStock' | 'toPrepare' | 'prepared' | 'onRoad' | 'alerts' | 'returning' | 'due' | 'dueN',
  number
>;
type By = Map<string, number>;
const keyOf = (x: unknown) => (x === null || x === undefined ? '' : String(x));
const mapOf = <T>(rows: Iterable<T>, k: (x: T) => unknown, v: (x: T) => unknown): By => {
  const m: By = new Map();
  for (const r of rows) m.set(keyOf(k(r)), (m.get(keyOf(k(r))) ?? 0) + num(v(r)));
  return m;
};
const total = (m: By) => [...m.values()].reduce((s, n) => s + n, 0);
const one = (n: unknown): By => new Map([['', num(n)]]);

/** The screens' numbers against the orders'. `now`: the moment of the check. */
export async function checkLateNumbers(db: Db, o: { now?: number } = {}): Promise<LateFinding[]> {
  const now = o.now ?? Date.now();
  const to = algiersDayStart(now);
  const range = { from: new Date(to - LATE_CHECK_DAYS * DAY).toISOString(), to: new Date(to).toISOString() };
  return db.tx(async (tx) => {
    // the database itself refuses any write here, and every read sees the shop as it was at the first one
    await tx.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY');
    const ctx: Ctx = {
      db: tx,
      // no real person: an administrator who sees every team
      session: makeSession({ id: 0, name: 'Pilotix', email: '', roles: ['admin'] } as unknown as Ctx['session']['profile']),
      now: () => now,
      emit: () => undefined,
    };
    const out: LateFinding[] = [];
    /** `hi`: the most the orders allow, when two things happened at the very same moment and either may count. */
    const compare = (what: string, unit: 'n' | 'da', shown: By, exact: By, hi: By = exact) => {
      let gap = 0;
      for (const k of new Set([...shown.keys(), ...exact.keys(), ...hi.keys()])) {
        const s = shown.get(k) ?? 0;
        gap += Math.max(0, (exact.get(k) ?? 0) - s, s - (hi.get(k) ?? 0));
      }
      if (gap) out.push({ what, unit, shown: total(shown), exact: total(exact), gap });
    };

    // ---------------------------------------------------------------- the orders' side
    // (an SAV exchange's parcel is no sale: left out of every one of these screens)
    const back = 'COALESCE(returned_at, returning_at, updated_at)';
    const inPeriod = (at: string) => `${at} >= $1 AND ${at} < $2`;
    const exactBy = async (column: string): Promise<Map<string, Exact>> => {
      const rows = await tx.query(
        `SELECT ${column} AS k,
           count(*) FILTER (WHERE ${inPeriod('created_at')}) AS received,
           count(*) FILTER (WHERE conf_status IN (${SQL_CONF_CONFIRMED}) AND ${inPeriod('confirmed_at')}) AS confirmed,
           count(*) FILTER (WHERE ${inPeriod('shipped_at')}) AS shipped,
           count(*) FILTER (WHERE follow_status IN (${SQL_FOLLOW_DELIVERED}) AND ${inPeriod('delivered_at')}) AS delivered,
           COALESCE(sum(total) FILTER (WHERE follow_status IN (${SQL_FOLLOW_DELIVERED}) AND ${inPeriod('delivered_at')}), 0) AS revenue,
           count(*) FILTER (WHERE follow_status IN (${SQL_FOLLOW_BACK}) AND ${inPeriod(back)}) AS returned,
           count(*) FILTER (WHERE conf_status IN (${sqlStatuses(CONF_TODO)})) AS todo,
           count(*) FILTER (WHERE conf_status = 'no_stock') AS "noStock",
           count(*) FILTER (WHERE follow_status = 'to_prepare') AS "toPrepare",
           count(*) FILTER (WHERE follow_status = 'prepared') AS prepared,
           count(*) FILTER (WHERE follow_status IN (${SQL_FOLLOW_ON_ROAD})) AS "onRoad",
           count(*) FILTER (WHERE follow_status = 'alert' AND sub_status IS DISTINCT FROM 'alert_traitee') AS alerts,
           count(*) FILTER (WHERE follow_status = 'returning') AS returning,
           COALESCE(sum(total) FILTER (WHERE follow_status = 'delivered' AND NOT cashed), 0) AS due,
           count(*) FILTER (WHERE follow_status = 'delivered' AND NOT cashed) AS "dueN"
         FROM orders WHERE NOT is_exchange GROUP BY 1`,
        [range.from, range.to],
      );
      return new Map(rows.map(({ k, ...v }: any) => [keyOf(k), Object.fromEntries(Object.entries(v).map(([n, x]) => [n, num(x)])) as Exact]));
    };
    const pick = (m: Map<string, Exact>, k: keyof Exact, only?: Set<string>): By => new Map([...m].filter(([id]) => (only ? only.has(id) : true)).map(([id, v]) => [id, v[k]]));
    const days = async (at: string, statuses: string) =>
      mapOf(
        await tx.query(`SELECT to_char(${at} AT TIME ZONE 'Africa/Algiers', 'YYYY-MM-DD') AS d, count(*) AS n FROM orders WHERE NOT is_exchange AND ${statuses} AND ${inPeriod(at)} GROUP BY 1`, [range.from, range.to]),
        (r: any) => r.d,
        (r: any) => r.n,
      );

    const byAgent = await exactBy('agent_id');
    const byFollow = await exactBy('follow_agent_id');
    const byLivreur = await exactBy('livreur_id');
    const byCompany = await exactBy('company_id');
    const all = (k: keyof Exact) => one(total(pick(byAgent, k)));
    const deliveredDays = await days('delivered_at', `follow_status IN (${SQL_FOLLOW_DELIVERED})`);
    const livreurDays = await days('delivered_at', `livreur_id IS NOT NULL AND follow_status IN (${SQL_FOLLOW_DELIVERED})`);
    byLivreur.delete(''); // a parcel without a livreur is a company's

    // each agent's last word on each order in the period (their history, not the order's status of today)
    const word = await tx.query(
      `WITH e AS (SELECT e.order_id, e.user_id, e.to_value = ANY($3) AS ok, e.at, max(e.at) OVER (PARTITION BY e.order_id, e.user_id) AS last
                    FROM order_events e WHERE e.kind = 'conf_status' AND e.user_id IS NOT NULL AND ${inPeriod('e.at')}),
       w AS (SELECT order_id, user_id, bool_and(ok) AS sure, bool_or(ok) AS may FROM e WHERE at = last GROUP BY 1, 2)
       SELECT w.user_id AS u, count(*) FILTER (WHERE w.sure) AS lo, count(*) FILTER (WHERE w.may) AS hi,
              count(*) FILTER (WHERE w.sure OR o.came IS NULL OR NOT o.came = ANY($4)) AS tlo, count(*) FILTER (WHERE w.may OR o.came IS NULL OR NOT o.came = ANY($4)) AS thi
         FROM w JOIN orders o ON o.id = w.order_id WHERE NOT o.is_exchange GROUP BY 1`,
      [range.from, range.to, CONF_CONFIRMED, CART_CAME],
    );
    const words = (k: 'lo' | 'hi' | 'tlo' | 'thi', only: Set<string>) => mapOf(word.filter((r: any) => only.has(keyOf(r.u))), (r: any) => r.u, (r: any) => r[k]);

    // ---------------------------------------------------------------- the team boards
    type Board = Awaited<ReturnType<typeof board>>;
    /** a number of a board: its total for the team, then who did it */
    const onBoard = (b: Board, name: string, v: string, unit: 'n' | 'da', exact: By, hi: By = exact) => {
      const n = out.length;
      compare(name, unit, one(b.team[v]), one(total(exact)), one(total(hi)));
      if (out.length === n) compare(`${name}, par membre`, unit, mapOf(b.members, (m) => m.id, (m) => m.v[v]), exact, hi);
    };
    const conf = await board(ctx, { ...range, area: 'confirmation' });
    // the board has the teams' agents only: the others' orders are not on it
    const agents = new Set(conf.members.map((m) => keyOf(m.id)));
    onBoard(conf, 'Dashboard › Confirmation · traitées', 'treated', 'n', words('tlo', agents), words('thi', agents));
    onBoard(conf, 'Dashboard › Confirmation · confirmées', 'confirmed', 'n', words('lo', agents), words('hi', agents));
    onBoard(conf, 'Dashboard › Confirmation · livrées', 'delivered', 'n', pick(byAgent, 'delivered', agents));
    onBoard(conf, 'Dashboard › Confirmation · retournées', 'returned', 'n', pick(byAgent, 'returned', agents));
    onBoard(conf, 'Dashboard › Confirmation · à appeler', 'inProgress', 'n', pick(byAgent, 'todo', agents));

    const suivi = await board(ctx, { ...range, area: 'suivi' });
    onBoard(suivi, 'Dashboard › Suivi · livrées', 'delivered', 'n', pick(byFollow, 'delivered'));
    onBoard(suivi, 'Dashboard › Suivi · retournées', 'returned', 'n', pick(byFollow, 'returned'));
    onBoard(suivi, 'Dashboard › Suivi · alertes', 'alertsNow', 'n', pick(byFollow, 'alerts'));
    compare('Dashboard › Suivi · livrées, par jour', 'n', mapOf(suivi.days, (d) => d.d, (d) => d.n), deliveredDays);

    const liv = await board(ctx, { ...range, area: 'livreurs' });
    onBoard(liv, 'Dashboard › Livreurs · livrées', 'delivered', 'n', pick(byLivreur, 'delivered'));
    onBoard(liv, 'Dashboard › Livreurs · retournées', 'returned', 'n', pick(byLivreur, 'returned'));
    onBoard(liv, 'Dashboard › Livreurs · en main', 'inHand', 'n', pick(byLivreur, 'onRoad'));
    onBoard(liv, 'Dashboard › Livreurs · à rapporter', 'toBring', 'n', pick(byLivreur, 'returning'));
    onBoard(liv, 'Dashboard › Livreurs · argent à verser', 'uncashed', 'da', pick(byLivreur, 'due'));
    compare('Dashboard › Livreurs · livrées, par jour', 'n', mapOf(liv.days, (d) => d.d, (d) => d.n), livreurDays);

    const depot = await board(ctx, { ...range, area: 'depot' });
    const nowOf = (b: Board, k: string) => one(b.now.find((x) => x.key === k)?.n);
    compare('Dashboard › Dépôt · à préparer', 'n', nowOf(depot, 'toPrepare'), all('toPrepare'));
    compare('Dashboard › Dépôt · retours à recevoir', 'n', nowOf(depot, 'toReceive'), all('returning'));
    const steps = mapOf(
      await tx.query(
        `SELECT e.to_value AS s, count(DISTINCT e.order_id) AS n FROM order_events e JOIN orders o ON o.id = e.order_id
          WHERE NOT o.is_exchange AND e.kind = 'follow_status' AND e.to_value = ANY($3) AND e.user_id IS NOT NULL AND ${inPeriod('e.at')} GROUP BY 1`,
        [range.from, range.to, ['prepared', 'shipped', 'returned']],
      ),
      (r: any) => r.s,
      (r: any) => r.n,
    );
    for (const [name, v, s] of [['préparées', 'packed', 'prepared'], ['expédiées', 'shipped', 'shipped'], ['retours reçus', 'returnsIn', 'returned']] as const)
      compare(`Dashboard › Dépôt · ${name}`, 'n', one(depot.team[v]), one(steps.get(s)));

    const sav = await board(ctx, { ...range, area: 'sav' });
    const tickets = (
      await tx.query(`SELECT count(*) FILTER (WHERE status = 'resolved' AND ${inPeriod('resolved_at')}) AS settled, count(*) FILTER (WHERE status IN ('open', 'progress')) AS todo FROM complaints`, [range.from, range.to])
    )[0] as any;
    compare('Dashboard › SAV · réglées', 'n', one(sav.team.settled), one(tickets.settled));
    compare('Dashboard › SAV · à traiter', 'n', one(sav.team.todo), one(tickets.todo));

    // ---------------------------------------------------------------- the stats
    const live: any = await statsProcs['stats.now'].run(ctx, {});
    compare('Accueil › Maintenant · à appeler', 'n', one(num(live.toCall) + num(live.callbacksLater)), all('todo'));
    compare('Accueil › Maintenant · sans stock', 'n', one(live.noStock), all('noStock'));
    compare('Accueil › Maintenant · à préparer', 'n', one(live.toPrepare), all('toPrepare'));
    compare('Accueil › Maintenant · prêtes', 'n', one(live.prepared), all('prepared'));
    compare('Accueil › Maintenant · en route', 'n', one(live.onRoad), all('onRoad'));
    compare('Accueil › Maintenant · argent dehors', 'da', one(live.moneyDue), all('due'));
    compare('Accueil › Maintenant · colis à encaisser', 'n', one(live.moneyDueCount), all('dueN'));

    const period: any = await statsProcs['stats.overview'].run(ctx, range);
    for (const [name, v, k, unit] of [['reçues', 'received', 'received', 'n'], ['confirmées', 'confirmed', 'confirmed', 'n'], ['expédiées', 'shipped', 'shipped', 'n'], ['livrées', 'delivered', 'delivered', 'n'], ['argent des livrées', 'cashed', 'revenue', 'da']] as const)
      compare(`Accueil › Période · ${name}`, unit, one(period[v]), all(k));

    const shop: any = await statsProcs['stats.overview2'].run(ctx, range);
    compare('Vue d’ensemble · reçues', 'n', one(shop.kpis.received), all('received'));
    compare('Vue d’ensemble · livrées', 'n', one(shop.kpis.delivered), all('delivered'));
    compare('Vue d’ensemble · chiffre d’affaires', 'da', one(shop.kpis.revenue), all('revenue'));
    compare('Vue d’ensemble · reçues, par jour', 'n', mapOf(shop.series, (d: any) => d.day, (d: any) => d.received), await days('created_at', 'true'));
    compare('Vue d’ensemble · livrées, par jour', 'n', mapOf(shop.series, (d: any) => d.day, (d: any) => d.delivered), deliveredDays);
    compare('Vue d’ensemble · canaux de vente', 'n', one(shop.channels.reduce((s: number, c: any) => s + num(c.n), 0)), all('received'));

    // each agent, livreur and company listed there (the others are not on these screens)
    const table: any[] = await statsProcs['stats.agents'].run(ctx, range);
    const listed = new Set(table.map((a) => keyOf(a.id)));
    compare('Accueil › Agents · confirmées', 'n', mapOf(table, (a) => a.id, (a) => a.confirmed), words('lo', listed), words('hi', listed));
    compare('Accueil › Agents · livrées', 'n', mapOf(table, (a) => a.id, (a) => a.delivered), pick(byAgent, 'delivered', listed));
    for (const [by, name, exact] of [['livreur', 'Livreurs', byLivreur], ['company', 'Sociétés de livraison', byCompany]] as const) {
      const s = await livreursStats(ctx, { ...range, by, dateType: 'delivered' });
      const ids = new Set(s.all.map((l) => keyOf(l.id)));
      compare(`${name} · livrées`, 'n', mapOf(s.all, (l) => l.id, (l) => l.delivered), pick(exact, 'delivered', ids));
      compare(`${name} · en route`, 'n', mapOf(s.all, (l) => l.id, (l) => l.inHand), pick(exact, 'onRoad', ids));
      compare(`${name} · argent dehors`, 'da', mapOf(s.all, (l) => l.id, (l) => l.uncashed), pick(exact, 'due', ids));
    }
    return out;
  });
}

// ---------------------------------------------------------------- the night's result, and its line in the Doctor
export interface LateReport {
  /** when the night's check ended (ms) */
  at: number;
  /** shops compared */
  shops: number;
  /** shops that could not be read (their name) */
  failed: string[];
  findings: (LateFinding & { shop: string })[];
}

/** A saved report read back (null: none yet, or not one). */
export function lateReportFrom(x: unknown): LateReport | null {
  const r = x as Partial<LateReport> | null;
  return r && typeof r === 'object' && typeof r.at === 'number' && typeof r.shops === 'number' && Array.isArray(r.failed) && Array.isArray(r.findings) ? (r as LateReport) : null;
}

/** a night missed: the report is told as old after this */
export const LATE_STALE_MS = 50 * 3_600_000;

/** The Doctor's line. Amber at most, never red, like the stock and the money (reconcile.ts): a red one is e-mailed every 6 hours. */
export function lateItem(r: LateReport | null, now: number): DoctorItem {
  if (!r) return { id: 'lateNumbersWaiting', level: 'info', area: 'data' };
  const list: DoctorLine[] = [
    ...r.failed.map((s) => ({ label: `${s} · pas pu être comparée cette nuit`, n: 0, unit: 'text' as const })),
    ...r.findings.map((f) => ({ label: `${f.shop} · ${f.what} : écran ${f.shown}, commandes ${f.exact}`, n: f.gap, unit: f.unit })),
  ];
  if (now - r.at > LATE_STALE_MS) return { id: 'lateNumbersOld', level: 'warn', area: 'data', params: { hours: Math.round((now - r.at) / 3_600_000) }, ...(list.length ? { list: list.slice(0, LINES) } : {}) };
  if (!list.length) return { id: 'lateNumbers', level: 'ok', area: 'data', params: { shops: r.shops } };
  return {
    id: 'lateNumbers',
    level: 'warn',
    area: 'data',
    params: { count: list.length, shops: new Set([...r.findings.map((f) => f.shop), ...r.failed]).size },
    list: list.slice(0, LINES),
  };
}
