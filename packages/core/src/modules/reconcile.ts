// « Rapprochement de la nuit » (ledger P2-08, ROADMAP Phase 2 items 3-4): does the stock equal its movements, and the
// delivered parcels' money equal what was received plus what is still outside? One shop at a time, READ ONLY: nothing is
// ever corrected here (AGENTS.md §8) — each difference is told with its orders, in the control room's Doctor.
//
// No rule is written here: this compares what the owning modules saved (stock: catalog.ts › moveStock / brokenMove,
// orders.ts › setFollow, undo.ts; money: cash.ts › receive / cash.cancel, caisses.ts for the transfers).
//
// Stock, all time (a total has no month):
//   stock       a product in a depot: its quantity (to sell, or broken) is not the sum of its movements
//   lots        its lots hold more pieces than the depot has
// Stock, by month of the parcel (Algiers), the last `MONTHS`:
//   shipped     what left with the parcel is not what the order says (nothing taken out, or twice)
//   returned    a parcel received back whose pieces did not all come back in the stock
//   resent      a parcel received back (its pieces in the stock again), then on the road or delivered: they left once more
//               and nothing took them out
// Money, by month of the delivery: delivered = received (in a versement not cancelled) + outside (not « encaissée »).
//   nowhere     « encaissée », but in no versement
//   twice       counted more than once: in two versements, or in one and still « à recevoir »
//   notDelivered in a versement, or « encaissée », and not delivered any more
//   versement   (month of the versement) its amount is not the sum of its orders, or its net is not amount − fees
//   transfer    a transfer between two caisses whose two sides do not cancel out
import { FOLLOW_DELIVERED, FOLLOW_ON_ROAD, SQL_FOLLOW_DELIVERED, type DoctorItem, type DoctorLine } from '@pilotix/shared';
import { Db, num } from '../db';

export const RECONCILE_MONTHS = 12;
/** orders (or products) named per difference */
const REFS = 5;
const LINES = 12;

export type ReconcileCheck = 'stock' | 'lots' | 'shipped' | 'returned' | 'resent' | 'nowhere' | 'twice' | 'notDelivered' | 'versement' | 'transfer';

export interface ReconcileFinding {
  check: ReconcileCheck;
  /** « 2026-12 »; null: all time */
  month: string | null;
  /** how many products, orders, versements */
  n: number;
  /** pieces (stock) or DA (money) that do not match, each one's difference counted as positive */
  gap: number;
  /** the first ones: order refs, « n° 12 [its first orders] » for a versement, the product with its two numbers for a stock */
  refs: string[];
  /** every one of them with its own gap: only when asked (`full`, the report of the old differences, P2-09) */
  items?: { label: string; gap: number; detail: string }[];
}
export interface ReconcileMonth {
  month: string;
  delivered: number;
  received: number;
  outside: number;
  /** delivered − received − outside (0: exact) */
  diff: number;
}
export interface ShopReconcile {
  months: ReconcileMonth[];
  findings: ReconcileFinding[];
}

const signed = (n: number) => `${n > 0 ? '+' : n < 0 ? '−' : ''}${Math.abs(n)}`;
const monthOf = (col: string) => `to_char(${col} AT TIME ZONE 'Africa/Algiers', 'YYYY-MM')`;
/** The first day (Algiers) of the oldest month looked at; $1 = now, $2 = months. */
const SINCE = `(date_trunc('month', $1::timestamptz AT TIME ZONE 'Africa/Algiers') - make_interval(months => $2::int - 1)) AT TIME ZONE 'Africa/Algiers'`;

/** `label`: short, for the night's line. `name`: the report's own (nothing cut off, no guess); absent: the label.
 *  `detail`: which way it is wrong, with the numbers (never how to correct it: D50), only read with `full` */
type Row = { month: string | null; label: string; gap: number; name?: string; detail?: string };

/** Rows of one check → one finding per month (`full`: every row kept). */
function byMonthOf(full: boolean, check: ReconcileCheck, rows: Row[]): ReconcileFinding[] {
  const out = new Map<string | null, ReconcileFinding>();
  for (const r of rows) {
    let f = out.get(r.month);
    if (!f) out.set(r.month, (f = { check, month: r.month, n: 0, gap: 0, refs: [] }));
    f.n++;
    f.gap += Math.abs(r.gap);
    if (f.refs.length < REFS) f.refs.push(r.label);
    if (full) (f.items ??= []).push({ label: r.name ?? r.label, gap: r.gap, detail: r.detail ?? '' });
  }
  return [...out.values()];
}

/**
 * One shop's stock and money compared. Each comparison is one statement, so it sees one moment of the shop.
 * `full`: every difference named, not only the first ones (never at night: the report of P2-09, on a restored copy).
 */
export async function reconcileShop(db: Db, o: { now?: number; months?: number; full?: boolean } = {}): Promise<ShopReconcile> {
  const full = o.full === true;
  const byMonth = (check: ReconcileCheck, rows: Row[]) => byMonthOf(full, check, rows);
  const p = [new Date(o.now ?? Date.now()).toISOString(), o.months ?? RECONCILE_MONTHS];
  return db.tx(async (tx) => {
    // the database itself refuses any write in this transaction
    await tx.query('SET TRANSACTION READ ONLY');
    const findings: ReconcileFinding[] = [];
    // (full only) per order, each product: the pieces asked for, gone out with it, come back with it
    const pieces = async (rows: any[]): Promise<Map<number, string>> => {
      const out = new Map<number, string>();
      if (!full || !rows.length) return out;
      const list = await tx.query(
        `WITH i AS (SELECT order_id, variant_id, sum(qty) AS qty FROM order_items WHERE order_id = ANY($1) AND variant_id IS NOT NULL GROUP BY 1, 2),
         m AS (SELECT order_id, variant_id, -COALESCE(sum(delta) FILTER (WHERE reason = 'shipped'), 0) AS gone,
                      COALESCE(sum(delta + broken_delta) FILTER (WHERE reason IN ('returned', 'broken_return')), 0) AS back
                 FROM stock_movements WHERE order_id = ANY($1) GROUP BY 1, 2)
         SELECT COALESCE(i.order_id, m.order_id) AS id, COALESCE(i.qty, 0) AS qty, COALESCE(m.gone, 0) AS gone, COALESCE(m.back, 0) AS back, p.name, v.title
           FROM i FULL JOIN m ON m.order_id = i.order_id AND m.variant_id = i.variant_id
           LEFT JOIN product_variants v ON v.id = COALESCE(i.variant_id, m.variant_id) LEFT JOIN products p ON p.id = v.product_id
          WHERE p.is_service IS NOT TRUE ORDER BY 1, v.id`,
        [rows.map((r) => num(r.id))],
      );
      for (const r of list as any[]) {
        const id = num(r.id);
        const line = `${r.name ?? '?'}${r.title ? ` ${r.title}` : ''} : commandé ${num(r.qty)}, sorti ${num(r.gone)}, revenu ${num(r.back)}`;
        out.set(id, out.has(id) ? `${out.get(id)} ; ${line}` : line);
      }
      return out;
    };

    // ---------------------------------------------------------------- stock = its movements
    const stock = await tx.query(
      `WITH m AS (SELECT variant_id, warehouse_id, sum(delta) AS qty, sum(broken_delta) AS broken FROM stock_movements GROUP BY 1, 2),
       d AS (SELECT COALESCE(s.variant_id, m.variant_id) AS variant_id, COALESCE(s.warehouse_id, m.warehouse_id) AS warehouse_id,
                    COALESCE(s.qty, 0) AS qty, COALESCE(m.qty, 0) AS mqty, COALESCE(s.broken, 0) AS broken, COALESCE(m.broken, 0) AS mbroken
               FROM stock s FULL JOIN m ON m.variant_id = s.variant_id AND m.warehouse_id = s.warehouse_id)
       SELECT d.*, p.name, v.title, w.name AS depot
         FROM d LEFT JOIN product_variants v ON v.id = d.variant_id LEFT JOIN products p ON p.id = v.product_id LEFT JOIN warehouses w ON w.id = d.warehouse_id
        WHERE d.qty <> d.mqty OR d.broken <> d.mbroken
        ORDER BY abs(d.qty - d.mqty) + abs(d.broken - d.mbroken) DESC, d.variant_id, d.warehouse_id`,
    );
    // the ones named (the biggest): the orders that left with this product and no movement of it, a likely cause
    for (const r of stock.slice(0, REFS) as any[])
      r.orders = (
        await tx.query(
          `SELECT DISTINCT o.ref, o.shipped_at, o.id FROM order_items i JOIN orders o ON o.id = i.order_id
            WHERE i.variant_id = $1 AND o.warehouse_id = $2 AND o.shipped_at IS NOT NULL
              AND NOT EXISTS (SELECT 1 FROM stock_movements y WHERE y.order_id = o.id AND y.variant_id = i.variant_id)
              AND NOT EXISTS (SELECT 1 FROM order_events e WHERE e.order_id = o.id AND e.kind = 'follow_status' AND e.data->>'swap_from' IS NOT NULL)
            ORDER BY o.shipped_at DESC, o.id DESC LIMIT 3`,
          [r.variant_id, r.warehouse_id],
        )
      ).map((o: any) => o.ref).join(', ');
    const what = (r: any) => `${r.name ?? `variante n° ${num(r.variant_id)}`}${r.title ? ` ${r.title}` : ''} (${r.depot ?? '?'})`;
    const stockGap = (r: any) => [
      num(r.qty) !== num(r.mqty) ? `stock ${num(r.qty)}, mouvements ${num(r.mqty)}` : '',
      num(r.broken) !== num(r.mbroken) ? `cassé ${num(r.broken)}, mouvements ${num(r.mbroken)}` : '',
    ].filter(Boolean).join(' ; ');
    findings.push(
      ...byMonth('stock', stock.map((r: any) => ({
        month: null,
        name: `${what(r)} : ${stockGap(r)}`, // no order beside it: they may not be the cause, and only three are read
        gap: Math.abs(num(r.qty) - num(r.mqty)) + Math.abs(num(r.broken) - num(r.mbroken)),
        detail: [
          num(r.qty) !== num(r.mqty) ? `stock moins mouvements : ${signed(num(r.qty) - num(r.mqty))} à vendre` : '',
          num(r.broken) !== num(r.mbroken) ? `stock moins mouvements : ${signed(num(r.broken) - num(r.mbroken))} cassé` : '',
        ].filter(Boolean).join(' ; '),
        label: `${what(r)} : ${stockGap(r)}${r.orders ? ` [${r.orders}]` : ''}`,
      }))),
    );

    const lots = await tx.query(
      `SELECT b.variant_id, b.warehouse_id, b.qty AS lots, COALESCE(s.qty, 0) AS qty, p.name, v.title, w.name AS depot
         FROM (SELECT variant_id, warehouse_id, sum(qty) AS qty FROM stock_batches GROUP BY 1, 2) b
         LEFT JOIN stock s ON s.variant_id = b.variant_id AND s.warehouse_id = b.warehouse_id
         LEFT JOIN product_variants v ON v.id = b.variant_id LEFT JOIN products p ON p.id = v.product_id LEFT JOIN warehouses w ON w.id = b.warehouse_id
        WHERE b.qty > GREATEST(COALESCE(s.qty, 0), 0) ORDER BY b.qty - GREATEST(COALESCE(s.qty, 0), 0) DESC, b.variant_id, b.warehouse_id`,
    );
    findings.push(...byMonth('lots', lots.map((r: any) => ({ month: null, gap: num(r.lots) - Math.max(0, num(r.qty)), label: `${what(r)} : lots ${num(r.lots)}, stock ${num(r.qty)}` }))));

    // ---------------------------------------------------------------- each parcel's own movements
    // (services are no pieces, also a product made a service since; an order that took another one's parcel by a swap moved no stock when it left: swapwrite.ts;
    // « Mauvaise quantité » lowers the order's quantity after the parcel left and has its own count: stock_recounts)
    const shipped = await tx.query(
      `WITH o AS (SELECT id, ref, shipped_at FROM orders o WHERE shipped_at >= ${SINCE} AND warehouse_id IS NOT NULL
                    AND NOT EXISTS (SELECT 1 FROM stock_recounts r WHERE r.order_id = o.id)),
       i AS (SELECT i.order_id, i.variant_id, sum(i.qty) AS qty FROM order_items i JOIN o ON o.id = i.order_id JOIN products p ON p.id = i.product_id
              WHERE i.variant_id IS NOT NULL AND NOT p.is_service GROUP BY 1, 2),
       m AS (SELECT m.order_id, m.variant_id, -sum(m.delta) AS qty FROM stock_movements m JOIN o ON o.id = m.order_id WHERE m.reason = 'shipped'
                 AND NOT EXISTS (SELECT 1 FROM product_variants v JOIN products p ON p.id = v.product_id WHERE v.id = m.variant_id AND p.is_service) GROUP BY 1, 2),
       d AS (SELECT COALESCE(i.order_id, m.order_id) AS order_id, sum(abs(COALESCE(i.qty, 0) - COALESCE(m.qty, 0))) AS gap
               FROM i FULL JOIN m ON m.order_id = i.order_id AND m.variant_id = i.variant_id GROUP BY 1)
       SELECT o.id, o.ref AS label, ${monthOf('o.shipped_at')} AS month, d.gap FROM d JOIN o ON o.id = d.order_id
        WHERE d.gap > 0 AND NOT EXISTS (SELECT 1 FROM order_events e WHERE e.order_id = o.id AND e.kind = 'follow_status' AND e.data->>'swap_from' IS NOT NULL)
        ORDER BY o.shipped_at DESC, o.id DESC`,
      p,
    );
    const shippedPieces = await pieces(shipped);
    findings.push(...byMonth('shipped', shipped.map((r: any) => ({ month: r.month, label: r.label, gap: num(r.gap), detail: shippedPieces.get(num(r.id)) }))));

    // (left out, each with its own count: « Mauvaise quantité » (stock_recounts), a real content written by « Recommander »
    // (parcel_contents), an old product already back with its SAV exchange (`exchange_in`); « Cassé » moves the pieces
    // from the stock to the broken stock, so both are added)
    const returned = await tx.query(
      `WITH o AS (SELECT id, ref, returned_at FROM orders o WHERE returned_at >= ${SINCE} AND follow_status = 'returned' AND shipped_at IS NOT NULL AND warehouse_id IS NOT NULL
                    AND NOT EXISTS (SELECT 1 FROM stock_recounts r WHERE r.order_id = o.id)
                    AND NOT EXISTS (SELECT 1 FROM parcel_contents c WHERE c.order_id = o.id)
                    AND NOT EXISTS (SELECT 1 FROM stock_movements y WHERE y.order_id = o.id AND y.reason = 'exchange_in')),
       i AS (SELECT i.order_id, i.variant_id, sum(i.qty) AS qty FROM order_items i JOIN o ON o.id = i.order_id JOIN products p ON p.id = i.product_id
              WHERE i.variant_id IS NOT NULL AND NOT p.is_service GROUP BY 1, 2),
       m AS (SELECT m.order_id, m.variant_id, sum(m.delta + m.broken_delta) AS qty FROM stock_movements m JOIN o ON o.id = m.order_id
              WHERE m.reason IN ('returned', 'broken_return')
                AND NOT EXISTS (SELECT 1 FROM product_variants v JOIN products p ON p.id = v.product_id WHERE v.id = m.variant_id AND p.is_service) GROUP BY 1, 2),
       d AS (SELECT COALESCE(i.order_id, m.order_id) AS order_id, sum(abs(COALESCE(i.qty, 0) - COALESCE(m.qty, 0))) AS gap
               FROM i FULL JOIN m ON m.order_id = i.order_id AND m.variant_id = i.variant_id GROUP BY 1)
       SELECT o.id, o.ref AS label, ${monthOf('o.returned_at')} AS month, d.gap FROM d JOIN o ON o.id = d.order_id WHERE d.gap > 0 ORDER BY o.returned_at DESC, o.id DESC`,
      p,
    );
    const returnedPieces = await pieces(returned);
    findings.push(...byMonth('returned', returned.map((r: any) => ({ month: r.month, label: r.label, gap: num(r.gap), detail: returnedPieces.get(num(r.id)) }))));

    const resent = await tx.query(
      `SELECT o.id, o.ref AS label, ${monthOf('o.returned_at')} AS month, sum(m.delta + m.broken_delta) AS gap
         FROM orders o JOIN stock_movements m ON m.order_id = o.id AND m.reason IN ('returned', 'broken_return')
        WHERE o.returned_at >= ${SINCE} AND o.follow_status = ANY($3)
        GROUP BY o.id, o.ref, o.returned_at HAVING sum(m.delta + m.broken_delta) > 0 ORDER BY o.returned_at DESC, o.id DESC`,
      [...p, [...FOLLOW_ON_ROAD, ...FOLLOW_DELIVERED]],
    );
    const resentPieces = await pieces(resent);
    findings.push(...byMonth('resent', resent.map((r: any) => ({ month: r.month, label: r.label, gap: num(r.gap), detail: resentPieces.get(num(r.id)) }))));

    // ---------------------------------------------------------------- delivered = received + outside
    // `n`: the versements not cancelled that hold the order. Exact: cashed and in one, or not cashed and in none.
    const LIVE = `live AS (SELECT x.oid, count(*)::int AS n, string_agg('n° ' || h.id, ', ' ORDER BY h.id) AS ids FROM cash_handovers h CROSS JOIN LATERAL unnest(h.orders) AS x(oid) WHERE h.cancelled_at IS NULL GROUP BY 1)`;
    const AT = 'COALESCE(o.delivered_at, o.cashed_at, o.updated_at)';
    const money = await tx.query(
      `WITH ${LIVE}
       SELECT o.ref, o.total, o.cashed, COALESCE(l.n, 0) AS n, l.ids, o.follow_status, ${monthOf(AT)} AS month
         FROM orders o LEFT JOIN live l ON l.oid = o.id
        WHERE ${AT} >= ${SINCE} AND (o.follow_status IN (${SQL_FOLLOW_DELIVERED}) OR o.cashed OR l.n > 0)
        ORDER BY ${AT} DESC, o.id DESC`,
      p,
    );
    const months = new Map<string, ReconcileMonth>();
    const odd: Record<'nowhere' | 'twice' | 'notDelivered', Row[]> = { nowhere: [], twice: [], notDelivered: [] };
    for (const r of money as any[]) {
      const total = num(r.total);
      const n = num(r.n);
      const detail = `${r.cashed ? 'encaissée' : 'encore « à recevoir »'}, ${r.ids ? `versement ${r.ids}` : 'aucun versement'}`;
      if (!(FOLLOW_DELIVERED as readonly string[]).includes(r.follow_status)) {
        odd.notDelivered.push({ month: r.month, label: r.ref, gap: total, detail });
        continue;
      }
      let m = months.get(r.month);
      if (!m) months.set(r.month, (m = { month: r.month, delivered: 0, received: 0, outside: 0, diff: 0 }));
      m.delivered += total;
      m.received += n * total;
      if (!r.cashed) m.outside += total;
      const times = n + (r.cashed ? 0 : 1);
      if (times === 0) odd.nowhere.push({ month: r.month, label: r.ref, gap: total, detail });
      if (times > 1) odd.twice.push({ month: r.month, label: r.ref, gap: (times - 1) * total, detail });
    }
    for (const m of months.values()) m.diff = m.delivered - m.received - m.outside;
    for (const k of ['nowhere', 'twice', 'notDelivered'] as const) findings.push(...byMonth(k, odd[k]));

    // (read here, not at the top: cash.ts is in an import circle, and the night needs no name)
    const caisse = async (key: string) => (await import('./cash')).caisseLabelOf(tx, key);
    const versements = await tx.query(
      `SELECT h.id, h.received_into, h.collected, h.fees, h.net, COALESCE(s.total, 0) AS total, ${monthOf('h.created_at')} AS month,
              (SELECT string_agg(x.ref, ', ' ORDER BY x.id) FROM (SELECT o.id, o.ref FROM orders o WHERE o.id = ANY(h.orders) ORDER BY o.id LIMIT 3) x) AS refs, cardinality(h.orders) AS n${full ? `,
              (SELECT string_agg(o.ref, ', ' ORDER BY o.id) FROM orders o WHERE o.id = ANY(h.orders)) AS all_refs` : ''}
         FROM cash_handovers h LEFT JOIN LATERAL (SELECT sum(o.total) AS total FROM orders o WHERE o.id = ANY(h.orders)) s ON true
        WHERE h.cancelled_at IS NULL AND h.created_at >= ${SINCE} AND (h.collected <> COALESCE(s.total, 0) OR h.net <> h.collected - h.fees)
        ORDER BY h.created_at DESC, h.id DESC`,
      p,
    );
    if (full) for (const r of versements as any[]) r.into = await caisse(r.received_into ?? 'main'); // null: the main one (migration 026, caisses.ts)
    findings.push(
      ...byMonth('versement', versements.map((r: any) => ({
        month: r.month,
        label: `n° ${num(r.id)}${r.refs ? ` [${r.refs}${num(r.n) > 3 ? '…' : ''}]` : ''}`,
        name: `n° ${num(r.id)}${r.all_refs ? ` [${r.all_refs}]` : ''}`,
        detail: `montant ${num(r.collected)}, total de ses ${num(r.n)} commandes ${num(r.total)}, frais ${num(r.fees)}, net ${num(r.net)} (montant − frais = ${num(r.collected) - num(r.fees)}), reçu dans : ${r.into}`,
        gap: Math.abs(num(r.collected) - num(r.total)) + Math.abs(num(r.net) - (num(r.collected) - num(r.fees))),
      }))),
    );

    const transfers = await tx.query(
      `SELECT pair_id, sum(amount)::bigint AS gap, ${monthOf('min(created_at)')} AS month FROM cash_moves
        WHERE kind = 'transfer' AND cancelled_at IS NULL AND pair_id IS NOT NULL GROUP BY pair_id HAVING sum(amount) <> 0 AND min(created_at) >= ${SINCE} ORDER BY pair_id DESC`,
      p,
    );
    const sides = new Map<number, string[]>();
    if (full && transfers.length)
      for (const m of await tx.query('SELECT pair_id, caisse, amount, cancelled_at FROM cash_moves WHERE pair_id = ANY($1) ORDER BY id', [transfers.map((r: any) => num(r.pair_id))])) {
        const k = num(m.pair_id);
        sides.set(k, [...(sides.get(k) ?? []), `${await caisse(m.caisse as string)} ${signed(num(m.amount))}${m.cancelled_at ? ' (annulé)' : ''}`]);
      }
    findings.push(...byMonth('transfer', transfers.map((r: any) => ({ month: r.month, label: `n° ${num(r.pair_id)}`, gap: num(r.gap), detail: sides.get(num(r.pair_id))?.join(' ; ') }))));

    return { months: [...months.values()].sort((a, b) => b.month.localeCompare(a.month)), findings };
  });
}

// ---------------------------------------------------------------- the night's result, and its line in the Doctor
export interface ReconcileReport {
  /** when the night's check ended (ms) */
  at: number;
  /** shops compared */
  shops: number;
  /** shops that could not be read (their name) */
  failed: string[];
  findings: (ReconcileFinding & { shop: string })[];
}

/** A saved report read back (null: none yet, or not one). */
export function reconcileFrom(x: unknown): ReconcileReport | null {
  const r = x as Partial<ReconcileReport> | null;
  return r && typeof r === 'object' && typeof r.at === 'number' && typeof r.shops === 'number' && Array.isArray(r.failed) && Array.isArray(r.findings) ? (r as ReconcileReport) : null;
}

/** (French, like the control room's other labels: watchers.ts › DATA_LABEL) */
export const RECONCILE_LABEL: Record<ReconcileCheck, string> = {
  stock: 'stock différent de ses mouvements',
  lots: 'lots plus grands que le stock',
  shipped: 'colis partis sans la bonne sortie de stock',
  returned: 'retours reçus sans la bonne entrée de stock',
  resent: 'retours repartis sans nouvelle sortie de stock',
  nowhere: 'encaissées mais dans aucun versement',
  twice: 'argent compté deux fois',
  notDelivered: 'encaissées mais plus livrées',
  versement: 'versements différents de leurs commandes',
  transfer: 'transferts entre caisses déséquilibrés',
};
export const RECONCILE_MONEY: ReconcileCheck[] = ['nowhere', 'twice', 'notDelivered', 'versement', 'transfer'];
/** a night missed: the report is told as old after this */
export const RECONCILE_STALE_MS = 50 * 3_600_000;

/**
 * The Doctor's line. Amber at most, never red: a red one is e-mailed again every 6 hours (alertStaff), and an old
 * difference stays until the owner decides its correction (P2-09).
 */
export function reconcileItem(r: ReconcileReport | null, now: number): DoctorItem {
  if (!r) return { id: 'reconcileWaiting', level: 'info', area: 'data' };
  const list: DoctorLine[] = [
    ...r.failed.map((s) => ({ label: `${s} · pas pu être comparée cette nuit`, n: 0, unit: 'text' as const })),
    ...[...r.findings]
      .sort((a, b) => (b.month ?? '9999').localeCompare(a.month ?? '9999') || b.gap - a.gap)
      .map((f) => ({
        label: `${f.shop} · ${f.month ? `${f.month.slice(5)}/${f.month.slice(0, 4)} · ` : ''}${RECONCILE_LABEL[f.check]} (${f.n}) : ${f.refs.join(', ')}${f.n > f.refs.length ? '…' : ''}`,
        n: f.gap,
        unit: RECONCILE_MONEY.includes(f.check) ? ('da' as const) : ('n' as const),
      })),
  ];
  if (now - r.at > RECONCILE_STALE_MS) return { id: 'reconcileOld', level: 'warn', area: 'data', params: { hours: Math.round((now - r.at) / 3_600_000) }, ...(list.length ? { list: list.slice(0, LINES) } : {}) };
  if (!list.length) return { id: 'reconcile', level: 'ok', area: 'data', params: { shops: r.shops } };
  return {
    id: 'reconcile',
    level: 'warn',
    area: 'data',
    params: { count: r.findings.reduce((n, f) => n + f.n, 0) + r.failed.length, shops: new Set([...r.findings.map((f) => f.shop), ...r.failed]).size },
    list: list.slice(0, LINES),
  };
}
