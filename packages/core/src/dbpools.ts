import type { ProcessRole } from './processrole';

/**
 * R-08a: the database connections of one server copy (`apps/server/src/core.service.ts › openPool`).
 *
 * Two pools: the team's screens (`DB_POOL_MAX`) and the customers' own (`DB_PUBLIC_POOL_MAX`: landing pages and their
 * orders, so busy screens never make a customer wait). R-08's load test (`docs/load.md`) found the customers' 6
 * connections the first thing to break at 1 000 people at once: pages queued with no limit (one waited 247 s, built
 * for a customer long gone). So the customers' pool is bigger: 20 (R-08a, 15 Dec 2026: at 1 000 at once 0 errors,
 * about twice the orders, and no backlog — a page asked right after the load answered in 0.05 s).
 *
 * A waiting limit (`customersWaitMs`, DB_PUBLIC_WAIT_MS) exists but is OFF: measured at 1 000 with the pool at 20, a
 * limit of 5 s or 20 s answered « réessayez » to about half the customers' orders (refused customers come back sooner
 * and add to the queue), while no limit gave 0 errors. Turned on (a number of ms), a page that got no connection in time
 * answers « réessayez » at once (503 + Retry-After) instead of waiting.
 *
 * Both pools together, on every server copy, must stay under PostgreSQL's `max_connections` (100 in
 * `deploy/docker-compose.yml`, PostgreSQL's own default), less its connections kept for the superuser and the few the
 * rest of the installation opens (migrations, the night copy, a manual psql): `copiesThatFit` says how many copies fit.
 */
export const DB_POOLS = {
  /** the team's screens and the background jobs (DB_POOL_MAX) */
  team: 20,
  /** the customers' landing pages and orders (DB_PUBLIC_POOL_MAX) — was 6 before R-08a */
  customers: 20,
  /** how long a customer's page waits for a free connection before « réessayez » (DB_PUBLIC_WAIT_MS; 0 = no limit: off, see above) */
  customersWaitMs: 0,
  /** what the busy answer asks the browser to wait before trying again (Retry-After) */
  retryAfterSeconds: 5,
  /** PostgreSQL's max_connections on the live server (not set in deploy/docker-compose.yml: PostgreSQL's default) */
  maxConnections: 100,
  /** PostgreSQL's superuser_reserved_connections (its default) */
  reserved: 3,
  /** opened beside the server: migrations (2, `migrate.ts`), the night copy (`backup.sh`), one manual psql */
  others: 4,
} as const;

/**
 * Set on every connection of the server: PostgreSQL's JIT compiler off (ledger S-06, docs/slow-queries.md). It is made for
 * reports of minutes; here it compiled Suivi › Statistiques for 11 seconds, a query that runs in 0.1 s (one piece per
 * month of `order_events` and per look in it). No answer changes, only the time.
 */
export const DB_SESSION_OPTIONS = '-c jit=off';

/** How many server copies fit in PostgreSQL's connections with these pool sizes (S-05: 2+ copies). */
export function copiesThatFit(team: number = DB_POOLS.team, customers: number = DB_POOLS.customers, max: number = DB_POOLS.maxConnections): number {
  const room = max - DB_POOLS.reserved - DB_POOLS.others;
  const per = Math.max(0, team) + Math.max(0, customers);
  return per > 0 ? Math.max(0, Math.floor(room / per)) : Infinity;
}

/**
 * S-05d: the pools for 2 copies of the website + the worker. With today's numbers the three would ask for 127 connections
 * of PostgreSQL's 100 (`connectionsOf`), so the day a second website starts (S-01), each process gets these instead
 * (DB_POOL_MAX, DB_PUBLIC_POOL_MAX): 91 in all, max_connections unchanged. Together the two websites have 32 + 32, more
 * than the one of today (20 + 20). The worker keeps a few for the customers' saved messages (hookqueue.ts › intake).
 * Used when SECOND_COPY=1 (`poolsFor`, S-01: not the live server today), by `scripts/staging-local.sh --two` and by
 * `scripts/two-copies-test.mjs`.
 */
export const TWO_COPIES = {
  website: { team: 16, customers: 16 },
  worker: { team: 16, customers: 4 },
} as const;

/** SECOND_COPY (deploy/.env): 1 = a second copy of the website runs; empty or 0 = one. Any other word stops the start. */
export function secondCopy(raw: string | undefined): boolean {
  const v = String(raw ?? '').trim();
  if (v === '' || v === '0') return false;
  if (v === '1') return true;
  throw new Error(`SECOND_COPY must be 0 or 1: got « ${raw} »`);
}

/** The pools of one process when DB_POOL_MAX and DB_PUBLIC_POOL_MAX say nothing (apps/server/src/config.ts). */
export function poolsFor(role: ProcessRole, second: boolean): { team: number; customers: number } {
  if (!second) return { team: DB_POOLS.team, customers: DB_POOLS.customers };
  return role === 'worker' ? TWO_COPIES.worker : TWO_COPIES.website;
}

/** The most connections PostgreSQL is asked for when these processes run together, its own and the others' included. */
export function connectionsOf(processes: readonly { team: number; customers: number }[]): number {
  return processes.reduce((n, p) => n + p.team + p.customers, DB_POOLS.reserved + DB_POOLS.others);
}

/** The error `pg-pool` gives when no connection was free within `connectionTimeoutMillis` (pg-pool 3.x, word for word). */
export const POOL_WAIT_TIMEOUT = 'timeout exceeded when trying to connect';

/** True: the pool had no free connection in time (nothing was sent to the database). */
export function isPoolWaitTimeout(e: unknown): boolean {
  return e instanceof Error && e.message === POOL_WAIT_TIMEOUT;
}

/** The answer of an order or a public action while the customers' connections are all busy (the page asks to try again). */
export const CUSTOMERS_BUSY = 'Beaucoup de monde en ce moment : réessayez dans quelques secondes.';

/**
 * The landing page while the customers' connections are all busy: a small page (French and Arabic) that loads the
 * page again by itself after Retry-After, instead of a customer waiting minutes in front of a blank screen.
 */
export function busyPageHtml(retryAfterSeconds: number = DB_POOLS.retryAfterSeconds): string {
  const s = Math.max(1, Math.trunc(retryAfterSeconds));
  return (
    '<!doctype html><html lang="fr"><head><meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width,initial-scale=1">' +
    `<meta http-equiv="refresh" content="${s}"><meta name="robots" content="noindex">` +
    '<title>Un instant…</title>' +
    '<style>body{font-family:system-ui,sans-serif;display:flex;min-height:100vh;margin:0;align-items:center;justify-content:center;text-align:center;color:#333;background:#fafafa}p{margin:.6em 1em;font-size:1.1em}</style>' +
    '</head><body><div>' +
    '<p>Beaucoup de monde en ce moment : la page se recharge dans quelques secondes.</p>' +
    '<p dir="rtl" lang="ar">الكثير من الزوار الآن، ستُعاد الصفحة بعد بضع ثوانٍ.</p>' +
    '</div></body></html>'
  );
}
