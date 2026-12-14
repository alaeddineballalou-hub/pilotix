// Rate limits counted in Redis (ledger S-04): every copy of the server shares the same counters (S-05), and an update
// (a restart) does not start them again from zero. The numbers live in one place: `@pilotix/shared › rate-limits.ts`.
//   - A visitor is an address; an IPv6 /64 block is one visitor (`core.ipNet`). Redis keeps a fingerprint of it, never
//     the address itself (like limits.ts).
//   - A window starts at the visitor's first request: SET NX with the window's length, then INCR, in one MULTI (so the
//     two always happen together); the key disappears with its window.
//   - Redis away, too slow (300 ms) or not configured: counted in this copy's memory, exactly as before S-04 — a limit is
//     never a reason to refuse a real customer because Redis has a problem. After a failed answer Redis is left alone
//     5 s (`RATE_REDIS_PAUSE_MS`), so a stalled Redis slows one request, not every one.
import { createHash } from 'node:crypto';
import IORedis from 'ioredis';
import * as core from '@pilotix/core';
import { DOOR_RATE_LIMITS, doorRateKind, LANDING_PHONE_RATE_LIMITS, LANDING_RATE_LIMITS, MCP_RATE_LIMITS, USER_RATE_LIMITS, type DoorRateKind, type LandingRateKind, type RateLimit } from '@pilotix/shared';

export const RATE_KEY_PREFIX = 'pilotix:rl:';
/** the longest a request waits for Redis before it is counted in memory */
export const RATE_REDIS_TIMEOUT_MS = 300;
/** after Redis failed to answer, it is left alone this long (memory meanwhile): a stalled Redis costs one wait, not one per request */
export const RATE_REDIS_PAUSE_MS = 5_000;
/** memory is cleaned of ended windows above this many counters */
const MEMORY_SWEEP_AT = 50_000;

/** the counters are kept under a fingerprint of their key (an address): never the address itself */
const fp = (key: string) => createHash('sha256').update(key).digest('base64url').slice(0, 24);

// ---------------------------------------------------------------- memory (Redis away)
const hits = new Map<string, { n: number; until: number }>();

/** One more request in memory; its count in the window. */
function hitMemory(key: string, windowMs: number, now = Date.now()): number {
  if (hits.size > MEMORY_SWEEP_AT) {
    for (const [k, v] of hits) if (v.until < now) hits.delete(k);
    // still full (a flood of new keys): the oldest go, down to 80 %, so the next sweep is far away (S-04c review)
    for (const k of hits.keys()) {
      if (hits.size <= MEMORY_SWEEP_AT * 0.8) break;
      hits.delete(k);
    }
  }
  const a = hits.get(key);
  if (!a || a.until < now) {
    hits.set(key, { n: 1, until: now + windowMs });
    return 1;
  }
  return ++a.n;
}

// ---------------------------------------------------------------- Redis
let redis: IORedis | null = null;
let prefix = RATE_KEY_PREFIX;
/** Redis is not asked before this time (it just failed to answer) */
let pausedUntil = 0;

/**
 * Connects to Redis (at the server's start). `keyPrefix`: another place only for a test that runs beside a real server
 * (scripts/ratelimit-test.mjs). No address, or Redis away: memory only, as before.
 */
export async function keepRateLimits(redisUrl: string, keyPrefix = RATE_KEY_PREFIX): Promise<void> {
  if (!redisUrl || redis) return;
  prefix = keyPrefix;
  redis = new IORedis(redisUrl, { lazyConnect: true, maxRetriesPerRequest: 1, connectTimeout: 2500, enableOfflineQueue: false, commandTimeout: RATE_REDIS_TIMEOUT_MS });
  redis.on('error', () => null);
  try {
    await redis.connect();
  } catch {
    /* Redis away: memory until it answers (ioredis keeps trying) */
  }
}

export async function stopRateLimits(): Promise<void> {
  const r = redis;
  redis = null;
  prefix = RATE_KEY_PREFIX;
  pausedUntil = 0;
  r?.disconnect();
}

/** One more request in Redis; its count in the window, or null when Redis cannot answer now. */
async function hitRedis(key: string, windowMs: number): Promise<number | null> {
  const r = redis;
  if (!r || r.status !== 'ready' || Date.now() < pausedUntil) return null;
  try {
    const out = await r.multi().set(prefix + key, '0', 'PX', windowMs, 'NX').incr(prefix + key).exec();
    const n = out?.[1]?.[0] ? null : Number(out?.[1]?.[1]);
    if (n && Number.isFinite(n)) return n;
  } catch {
    /* too slow (commandTimeout) or gone mid-request */
  }
  pausedUntil = Date.now() + RATE_REDIS_PAUSE_MS;
  return null;
}

/** One more request for this key; true = over the limit. Redis first, memory when Redis cannot answer. */
export async function overRate(kind: string, who: string, limit: RateLimit): Promise<boolean> {
  const key = `${kind}:${fp(who)}`;
  const n = (await hitRedis(key, limit.windowMs)) ?? hitMemory(key, limit.windowMs);
  return n > limit.max;
}

/** A landing page's public door: one more request from this address; true = over the limit (handled silently). */
export function overLanding(ip: string, kind: LandingRateKind): Promise<boolean> {
  return overRate(`lp-${kind}`, core.ipNet(ip) || 'unknown', LANDING_RATE_LIMITS[kind]);
}

/**
 * A landing page's order per phone number (S-04b): one more order from this number in this shop; true = over the limit
 * (handled silently, D30). A number that is not an Algerian mobile is not counted (the order refuses it anyway); the
 * same number written another way (+213, 00213, spaces, Arabic digits, a JSON number) is the same number: the field is
 * read exactly as the order reads it (`landing.ts › str(40)`). Kept as a fingerprint.
 */
export function overLandingPhone(shopId: number | string, phone: unknown): Promise<boolean> {
  const p = core.mobileOf((phone === null || phone === undefined || typeof phone === 'object' ? '' : String(phone)).slice(0, 40));
  if (!p) return Promise.resolve(false);
  return overRate('lp-order-phone', `${shopId}:${p}`, LANDING_PHONE_RATE_LIMITS.order);
}

// ---------------------------------------------------------------- public pages, pictures, webhooks (S-04c)
/**
 * Which counted door a request goes through (S-04c), or null: not one of these doors (the app's own actions, logins,
 * the landing pages' forms of S-04a…, an address no route answers).
 * `route`: the route Fastify found for the request (its template, e.g. `/api/s/:shop/hooks/courier/:companyId`), never
 * the address as sent — so `%68ooks`, `//` or any other spelling of the same route is the same door (S-04c review).
 * `params`: its parameters as Fastify read them (decoded).
 * `keys`: what is counted, every one must stay under the door's limit — the visitor's address for a page or a picture;
 * for a webhook, the sender's address over every webhook (`webhookSender`: changing the address it calls never escapes
 * the limit) and, under it, the webhook itself (route + its shop / company / channel + host) with the sender's address,
 * so a stranger flooding a shop's webhook never blocks the real sender. Never the query (a key there is not kept).
 */
export function doorOf(route: string | undefined, params: Record<string, unknown> | undefined, host: string | undefined, ip: string): { kind: DoorRateKind; keys: Array<[DoorRateKind | 'webhookSender', string]> } | null {
  const path = String(route || '');
  if (!path.startsWith('/api/')) return null;
  const who = core.ipNet(ip) || 'unknown';
  const kind = doorRateKind(path);
  if (kind === 'webhook') {
    const p = Object.entries(params ?? {})
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([k, v]) => `${k}=${String(v).toLowerCase()}`)
      .join('&');
    return { kind: 'webhook', keys: [['webhookSender', who], ['webhook', `${String(host || '').toLowerCase()}${path}?${p}|${who}`]] };
  }
  if (kind === 'picture') return { kind: 'picture', keys: [['picture', who]] };
  if (kind === 'page') return { kind: 'page', keys: [['page', who]] };
  return null;
}

/** One more request through a door: each of its keys counted in turn; true = one is over its limit (the next ones are then not counted). */
export async function overDoor(keys: Array<[DoorRateKind | 'webhookSender', string]>): Promise<boolean> {
  for (const [kind, key] of keys) if (await overRate(`door-${kind}`, key, DOOR_RATE_LIMITS[kind])) return true;
  return false;
}

export const TOO_MANY = 'Trop de requêtes, réessayez dans quelques minutes';

/**
 * The public pages, their pictures and the webhooks counted before the body is read (S-04c): above the limit, 429
 * « Trop de requêtes » and nothing else done. Placed on the server's Fastify instance at the start (main.ts). A limit
 * never breaks a request: a counting error lets it through.
 */
export function guardPublicDoors(fastify: { addHook: (name: 'onRequest', fn: (req: any, reply: any) => Promise<unknown>) => unknown }, origins: readonly string[] = []): void {
  fastify.addHook('onRequest', async (req: any, reply: any) => {
    let over = false;
    try {
      const door = doorOf(req.routeOptions?.url, req.params, req.headers?.host, req.ip || '');
      over = !!door && (await overDoor(door.keys));
    } catch {
      over = false;
    }
    if (!over) return;
    // the answer leaves before the CORS hook runs: the site's own pages still get to read its message (like the shield)
    const origin = String(req.headers?.origin ?? '');
    if (origin && origins.includes(origin)) reply.header('access-control-allow-origin', origin).header('access-control-allow-credentials', 'true').header('vary', 'Origin');
    return reply.code(429).header('retry-after', '60').header('cache-control', 'no-store').send({ statusCode: 429, error: 'Too Many Requests', message: TOO_MANY });
  });
}

// ---------------------------------------------------------------- the app's own actions per person (S-04e)
export const TOO_MANY_ACTIONS = 'Trop de demandes en peu de temps depuis votre compte : attendez quelques minutes puis réessayez';

/**
 * One more request from a logged-in account (`who`: its shop and account, e.g. `12:345`); true = over
 * `USER_RATE_LIMITS.actions`. A counting error never refuses anybody: false.
 */
export async function overUser(who: string): Promise<boolean> {
  try {
    return await overRate('user', who, USER_RATE_LIMITS.actions);
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------- the MCP connector (P1-04e)
/**
 * One more call through an MCP link (`grantId`: the link); true = over `MCP_RATE_LIMITS.calls`. A counting error never
 * refuses anybody: false.
 */
export async function overMcpCall(grantId: number): Promise<boolean> {
  try {
    return await overRate('mcp-calls', String(grantId), MCP_RATE_LIMITS.calls);
  } catch {
    return false;
  }
}

/**
 * One more photo sent to an MCP upload address from this address (an IPv6 /64 block is one visitor, `core.ipNet`);
 * true = over `MCP_RATE_LIMITS.photos`. A counting error never refuses anybody: false.
 */
export async function overMcpPhoto(ip: string): Promise<boolean> {
  try {
    return await overRate('mcp-photos', core.ipNet(ip) || 'unknown', MCP_RATE_LIMITS.photos);
  } catch {
    return false;
  }
}

/** Only for the tests: empties the memory counters. */
export function clearRateMemory(): void {
  hits.clear();
}
