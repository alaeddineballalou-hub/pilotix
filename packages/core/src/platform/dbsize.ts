// The database's size and each store's (control room › Serveur, `p.health.db`). Read only, numbers only.
//
// S-08a: since the shared tables (platform/shared.ts) every shop's rows are in the same tables of "public", so summing
// table sizes per schema gave every byte to the first shop and 0 to the others. A shop's share is now counted by
// shop_id: its rows in the biggest shared tables, each through the shop's own database (its filter, as px_app sees it),
// and its bytes estimated as each table's size × the shop's part of the table's rows.
import type { DbShopSize } from '@pilotix/shared';
import { num } from '../db';
import { loadShops } from './shops';
import { detectShared, type Tenancy } from './tenancy';

/** how many of the biggest shared tables are counted per shop (they hold almost every byte: orders, events, calls…) */
export const DB_SIZE_TABLES = 6;

export interface HealthDb {
  /** pg_database_size, bytes */
  total: number;
  /** the platform's own tables, bytes */
  platform: number;
  /** each store not deleted, the biggest first */
  shops: DbShopSize[];
  /** the shared tables the shops' rows and bytes were counted in (empty: a database before the shared tables) */
  tables: { name: string; bytes: number; rows: number }[];
  /** when the shops' rows were counted (ISO; null: a database before the shared tables) */
  countedAt: string | null;
  /** a count failed for some shop: its rows show as 0 and the byte shares lean on the others */
  partial: boolean;
}

/**
 * The shops' counts (and the biggest tables' sizes they are shared out from) are kept this long: counting rows is real
 * work on a big database, and the control room's Serveur page asks again every minute while it is open. The database's
 * size and the platform's are read each time: cheap.
 */
export const DB_COUNT_KEEP_MS = 30 * 60_000;

interface Kept {
  t: Tenancy;
  at: number;
  key: string;
  big: { name: string; bytes: number }[];
  per: Map<number, number[]>;
  failed: boolean;
}
let kept: Kept | null = null;

/** tests: forget the kept counts */
export function forgetDbCounts(): void {
  kept = null;
}

const TABLE_RE = /^[a-z_][a-z0-9_]{0,62}$/;

/** The biggest tables that carry shop_id (a table split by month counts its parts: order_events), and every shop's rows. */
async function countShops(t: Tenancy, shops: { id: number; schema: string }[], now: number, key: string): Promise<Kept> {
  const big = (
    await t.platform.query(
      `SELECT c.relname AS name,
              (CASE WHEN c.relkind = 'p' THEN (SELECT coalesce(sum(pg_total_relation_size(p.relid)), 0) FROM pg_partition_tree(c.oid) p)
                    ELSE pg_total_relation_size(c.oid) END)::bigint AS bytes
         FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p') AND NOT c.relispartition
          AND EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid = c.oid AND a.attname = 'shop_id' AND a.attnum > 0 AND NOT a.attisdropped)
        ORDER BY 2 DESC, 1
        LIMIT $1`,
      [DB_SIZE_TABLES],
    )
  )
    .map((r: any) => ({ name: String(r.name), bytes: num(r.bytes) }))
    .filter((x) => TABLE_RE.test(x.name));
  // every shop's rows in each of them (deleted shops too: their rows are still in the tables), through its own filter
  const per = new Map<number, number[]>();
  let failed = false;
  for (const s of shops) {
    const db = t.shop(s.schema);
    const counts: number[] = [];
    for (const tb of big) {
      const r = await db.query(`SELECT count(*)::bigint AS n FROM public."${tb.name}" WHERE shop_id = public.px_shop_id()`).catch(() => {
        failed = true;
        return [{ n: 0 }];
      });
      counts.push(num(r[0]?.n));
    }
    per.set(s.id, counts);
  }
  return { t, at: now, key, big, per, failed };
}

export async function healthDb(t: Tenancy, now = Date.now()): Promise<HealthDb> {
  const total = num((await t.platform.query('SELECT pg_database_size(current_database())::bigint AS n'))[0]?.n);
  const rows = await t.platform.query(
    `SELECT n.nspname AS schema, sum(pg_total_relation_size(c.oid))::bigint AS bytes
       FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE c.relkind IN ('r', 'm') AND (n.nspname = 'public' OR n.nspname = 'platform' OR n.nspname LIKE 'shop\\_%')
      GROUP BY n.nspname`,
  );
  const bySchema = new Map(rows.map((r: any) => [r.schema as string, num(r.bytes)]));
  const shops = await loadShops(t);
  const live = shops.filter((x) => x.status !== 'deleted');
  const mode = await detectShared((sql) => t.platform.query(sql));
  if (!mode.shared) {
    // a database before the shared tables: each shop has its own schema, its size is its schema's
    return {
      total,
      platform: bySchema.get('platform') ?? 0,
      shops: live.map((x) => ({ id: x.id, name: x.name, rows: 0, bytes: bySchema.get(x.schema) ?? 0 })).sort((a, b) => b.bytes - a.bytes),
      tables: [],
      countedAt: null,
      partial: false,
    };
  }
  // read again only after DB_COUNT_KEEP_MS, or when the shops changed
  const key = shops.map((s) => s.id).join(',');
  const k = kept && kept.t === t && kept.key === key && now >= kept.at && now - kept.at < DB_COUNT_KEEP_MS ? kept : (kept = await countShops(t, shops, now, key));
  const tableRows = k.big.map((_, i) => [...k.per.values()].reduce((a, c) => a + c[i], 0));
  const out: DbShopSize[] = live.map((s) => {
    const c = k.per.get(s.id) ?? k.big.map(() => 0);
    const bytes = k.big.reduce((a, tb, i) => a + (tableRows[i] ? (tb.bytes * c[i]) / tableRows[i] : 0), 0);
    return { id: s.id, name: s.name, rows: c.reduce((a, x) => a + x, 0), bytes: Math.round(bytes) };
  });
  return {
    total,
    platform: bySchema.get('platform') ?? 0,
    shops: out.sort((a, b) => b.bytes - a.bytes || b.rows - a.rows),
    tables: k.big.map((tb, i) => ({ ...tb, rows: tableRows[i] })),
    countedAt: new Date(k.at).toISOString(),
    partial: k.failed,
  };
}
