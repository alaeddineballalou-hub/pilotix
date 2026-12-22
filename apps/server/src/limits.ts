import { HttpException } from '@nestjs/common';
import { createHash } from 'node:crypto';
import IORedis from 'ioredis';

/**
 * Failed logins: 10 per 15 minutes per address, and 5 per account from one address. Never per account alone: a stranger
 * sending wrong passwords from a few addresses would keep the owner out of the shop. Only failures count, and a
 * good password clears the counter. Also used by "mot de passe oublié" and the control room's login.
 */
const attempts = new Map<string, { n: number; until: number; pending: number[] }>();
/** the counters are kept under a fingerprint of their key (an address, an e-mail): never the key itself */
const fp = (key: string) => createHash('sha256').update(key).digest('base64url').slice(0, 24);
/** a try still being checked (its password): counted until its answer is known, 15 s at most */
const PENDING_MS = 15_000;

/**
 * Refuses when the limit is reached. `held` (one account's password): the tries still being checked count too, so many
 * sent at the same moment never pass together — each one is counted the moment it arrives; a failure keeps it, a good
 * password clears the counter (clearLogin). The other limits count failures only.
 */
export function checkLogin(raw: string, max: number, held = false) {
  const key = fp(raw);
  const now = Date.now();
  let a = attempts.get(key);
  if (a && a.until < now) {
    attempts.delete(key);
    a = undefined;
  }
  const live = a ? a.pending.filter((t) => now - t < PENDING_MS) : [];
  // the other copies' failures, for the next check (S-04d): never waited for
  refreshShared(key);
  if ((a?.n ?? 0) + live.length >= max) throw new HttpException({ message: 'Trop de tentatives, réessayez dans quelques minutes' }, 429);
  if (!held) return;
  if (attempts.size > 10_000) for (const [k, v] of attempts) if (v.until < now) attempts.delete(k);
  if (!a) {
    a = { n: 0, until: now + 15 * 60_000, pending: [] };
    attempts.set(key, a);
  }
  a.pending = [...live, now];
}

/** One failure more. `windowMs`: how long its count lasts from the first one (15 minutes; a day for the slow tries, api.ts › twoStepTry). */
export function failedLogin(raw: string, windowMs = WINDOW_MS) {
  const key = fp(raw);
  const now = Date.now();
  if (attempts.size > 10_000) for (const [k, v] of attempts) if (v.until < now) attempts.delete(k);
  const a = attempts.get(key);
  if (!a || a.until < now) attempts.set(key, { n: 1, until: now + windowMs, pending: [] });
  else {
    a.n++;
    // its try is known now: no longer « being checked »
    a.pending.shift();
  }
  addShared(key, windowMs);
}

export function clearLogin(raw: string) {
  const key = fp(raw);
  attempts.delete(key);
  clearShared(key);
}

/**
 * A try counted while being checked (`held`) that turned out good, on a counter a good password must not empty (an
 * address shared by a whole office): it is simply no longer « being checked ».
 */
export function settleLogin(raw: string) {
  const a = attempts.get(fp(raw));
  if (a) a.pending.shift();
}

/** The failures counted now for this key (0 once its 15 minutes are over). */
export function failuresOf(raw: string): number {
  const a = attempts.get(fp(raw));
  return a && a.until >= Date.now() ? a.n : 0;
}

// ---------------------------------------------------------------- shared by every copy (S-04d)
// Every copy of the server (S-05) counts the same failures: each failure is also added to a counter in Redis
// (`pilotix:ll:<fingerprint>`, SET NX with 15 minutes then INCR, in one MULTI: its window starts at the first failure, as
// in memory), and the copy keeps the larger of its own count and the shared one. A check never waits for Redis: it
// decides on this copy's memory now and asks Redis in the background (at most once a second per key), so a failure
// made on another copy counts from the next try at the latest. A good password clears the shared counter too.
// The numbers do not change: they stay where they are read (checkLogin(key, max)). The tries still « being checked »
// (`pending`, at most 15 s) stay per copy. Redis away, too slow (300 ms) or not configured: memory only, as before;
// after a failed answer Redis is left alone 5 s (like ratelimit.ts).
export const SHARED_KEY_PREFIX = 'pilotix:ll:';
const WINDOW_MS = 15 * 60_000;
export const DAY_MS = 24 * 3600_000;
/** the longest a shared count is waited for */
export const SHARED_TIMEOUT_MS = 300;
const SHARED_PAUSE_MS = 5_000;
/** a key is asked to Redis at most this often by checks (a failure always adds to it) */
const REFRESH_EVERY_MS = 1_000;
let shared: IORedis | null = null;
let sharedPrefix = SHARED_KEY_PREFIX;
let sharedPausedUntil = 0;
/** when each key was last asked to Redis (bounded) */
const asked = new Map<string, number>();
/**
 * Each answer from Redis is applied only if no clearLogin of its key came after it was asked: a good password must
 * not be undone by the answer to a failure sent just before it. `seq` orders the two.
 */
let seq = 0;
const clearedAt = new Map<string, { seq: number; at: number }>();

const sharedReady = () => !!shared && shared.status === 'ready' && Date.now() >= sharedPausedUntil;
const sharedFailed = () => {
  sharedPausedUntil = Date.now() + SHARED_PAUSE_MS;
};

/** The shared count (and its time left) as Redis answered it, kept when larger than this copy's. */
function applyShared(key: string, askedSeq: number, n: number, ttl: number) {
  const c = clearedAt.get(key);
  if (c && c.seq > askedSeq) return;
  if (!Number.isFinite(n) || n <= 0 || !Number.isFinite(ttl) || ttl <= 0) return;
  const now = Date.now();
  if (attempts.size > 10_000) for (const [k, v] of attempts) if (v.until < now) attempts.delete(k);
  const a = attempts.get(key);
  if (!a || a.until < now) attempts.set(key, { n, until: now + ttl, pending: a && a.until >= now ? a.pending : [] });
  else if (n > a.n) {
    a.n = n;
    a.until = Math.max(a.until, now + ttl);
  }
}

function sweep(now: number) {
  if (asked.size > 10_000) for (const [k, t] of asked) if (now - t > REFRESH_EVERY_MS) asked.delete(k);
  if (clearedAt.size > 10_000) for (const [k, c] of clearedAt) if (now - c.at > 60_000) clearedAt.delete(k);
}

function refreshShared(key: string) {
  if (!sharedReady()) return;
  const now = Date.now();
  const last = asked.get(key);
  if (last !== undefined && now - last < REFRESH_EVERY_MS) return;
  sweep(now);
  asked.set(key, now);
  const s = ++seq;
  shared!
    .multi()
    .get(sharedPrefix + key)
    .pttl(sharedPrefix + key)
    .exec()
    .then((out) => {
      if (!out || out[0]?.[0] || out[1]?.[0] || out[0]?.[1] == null) return;
      applyShared(key, s, Number(out[0][1]), Number(out[1][1]));
    })
    .catch(sharedFailed);
}

function addShared(key: string, windowMs: number) {
  if (!sharedReady()) return;
  const s = ++seq;
  shared!
    .multi()
    .set(sharedPrefix + key, '0', 'PX', windowMs, 'NX')
    .incr(sharedPrefix + key)
    .pttl(sharedPrefix + key)
    .exec()
    .then((out) => {
      if (!out || out[1]?.[0] || out[2]?.[0]) return;
      applyShared(key, s, Number(out[1][1]), Number(out[2][1]));
    })
    .catch(sharedFailed);
}

function clearShared(key: string) {
  const now = Date.now();
  sweep(now);
  clearedAt.set(key, { seq: ++seq, at: now });
  asked.delete(key);
  // a good password clears it even just after Redis was slow once: not paused here
  if (!shared || shared.status !== 'ready') return;
  shared.del(sharedPrefix + key).catch(() => null);
}

/**
 * Connects the shared counters (at the server's start, with keepLimits). `keyPrefix`: another place only for a test
 * beside a real server (scripts/ratelimit-test.mjs).
 */
export async function shareLimits(redisUrl: string, keyPrefix = SHARED_KEY_PREFIX): Promise<void> {
  if (!redisUrl || shared) return;
  sharedPrefix = keyPrefix;
  shared = new IORedis(redisUrl, { lazyConnect: true, maxRetriesPerRequest: 1, connectTimeout: 2500, enableOfflineQueue: false, commandTimeout: SHARED_TIMEOUT_MS });
  shared.on('error', () => null);
  try {
    await shared.connect();
  } catch {
    /* Redis away: memory until it answers (ioredis keeps trying) */
  }
}

export async function stopSharingLimits(): Promise<void> {
  const r = shared;
  shared = null;
  sharedPrefix = SHARED_KEY_PREFIX;
  sharedPausedUntil = 0;
  asked.clear();
  clearedAt.clear();
  r?.disconnect();
}

/** Only for the tests: empties this copy's memory (as another copy, or a restart without the 30 s snapshot, has it). */
export function clearLimitsMemory(): void {
  attempts.clear();
  asked.clear();
  clearedAt.clear();
}

// ---------------------------------------------------------------- kept across restarts
// An update restarts the server: without this, every counter would start again from zero after each update. The
// failures counted (their fingerprints, their end) are written to Redis every 30 seconds and when the server stops,
// and read back when it starts. Redis away: the counters simply live in memory, as before.
const KEEP_KEY = 'pilotix:login-limits';
let keeper: IORedis | null = null;
let keepTimer: NodeJS.Timeout | null = null;

export async function keepLimits(redisUrl: string): Promise<void> {
  await shareLimits(redisUrl);
  if (!redisUrl || keeper) return;
  keeper = new IORedis(redisUrl, { lazyConnect: true, maxRetriesPerRequest: 1, connectTimeout: 2500, enableOfflineQueue: false });
  keeper.on('error', () => null);
  try {
    await keeper.connect();
    const saved = JSON.parse((await keeper.get(KEEP_KEY)) ?? '[]') as [string, number, number][];
    const now = Date.now();
    for (const [k, n, until] of Array.isArray(saved) ? saved : [])
      if (typeof k === 'string' && Number.isFinite(n) && n > 0 && until > now && !attempts.has(k)) attempts.set(k, { n, until, pending: [] });
  } catch {
    /* Redis away: in memory only */
  }
  keepTimer = setInterval(() => void saveLimits(), 30_000);
  keepTimer.unref?.();
}

export async function saveLimits(): Promise<void> {
  if (!keeper || keeper.status !== 'ready') return;
  const now = Date.now();
  const live = [...attempts].filter(([, v]) => v.until > now && v.n > 0).map(([k, v]) => [k, v.n, v.until]);
  // (each counter keeps its own end; a day's counter outlives a server stopped for more than 15 minutes)
  await keeper.set(KEEP_KEY, JSON.stringify(live), 'PX', DAY_MS).catch(() => null);
}

export async function stopKeepingLimits(): Promise<void> {
  if (keepTimer) clearInterval(keepTimer);
  keepTimer = null;
  await saveLimits();
  keeper?.disconnect();
  keeper = null;
  await stopSharingLimits();
}
