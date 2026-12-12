// Rate limits counted in Redis (ledger S-04): every copy of the server shares the same counters (S-05), and an update
// (a restart) does not start them again from zero. The numbers live in one place: `@pilotix/shared › rate-limits.ts`.
//   - A visitor is an address; an IPv6 /64 block is one visitor (`core.ipNet`). Redis keeps a fingerprint of it, never
//     the address itself (like limits.ts).
//   - A window starts at the visitor's first request: SET NX with the window's length, then INCR, in one MULTI (so the
//     two always happen together); the key disappears with its window.
//   - Redis away, too slow (300 ms) or not configured: counted in this copy's memory, exactly as before S-04 — a limit is
//     never a reason to refuse a real customer because Redis has a problem.
import { createHash } from 'node:crypto';
import IORedis from 'ioredis';
import * as core from '@pilotix/core';
import { LANDING_RATE_LIMITS, type LandingRateKind, type RateLimit } from '@pilotix/shared';

export const RATE_KEY_PREFIX = 'pilotix:rl:';
/** the longest a request waits for Redis before it is counted in memory */
export const RATE_REDIS_TIMEOUT_MS = 300;
/** memory is cleaned of ended windows above this many counters */
const MEMORY_SWEEP_AT = 50_000;

/** the counters are kept under a fingerprint of their key (an address): never the address itself */
const fp = (key: string) => createHash('sha256').update(key).digest('base64url').slice(0, 24);

// ---------------------------------------------------------------- memory (Redis away)
const hits = new Map<string, { n: number; until: number }>();

/** One more request in memory; its count in the window. */
function hitMemory(key: string, windowMs: number, now = Date.now()): number {
  if (hits.size > MEMORY_SWEEP_AT) for (const [k, v] of hits) if (v.until < now) hits.delete(k);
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
  r?.disconnect();
}

/** One more request in Redis; its count in the window, or null when Redis cannot answer now. */
async function hitRedis(key: string, windowMs: number): Promise<number | null> {
  const r = redis;
  if (!r || r.status !== 'ready') return null;
  try {
    const out = await r.multi().set(prefix + key, '0', 'PX', windowMs, 'NX').incr(prefix + key).exec();
    const n = out?.[1]?.[0] ? null : Number(out?.[1]?.[1]);
    return n && Number.isFinite(n) ? n : null;
  } catch {
    return null;
  }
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

/** Only for the tests: empties the memory counters. */
export function clearRateMemory(): void {
  hits.clear();
}
