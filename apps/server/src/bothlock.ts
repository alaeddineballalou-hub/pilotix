// S-11f: « one at a time » for the website and the worker together (PROCESS_ROLE=web / worker). A button of the control
// room runs in the website, the timer's run of the same thing in the worker: each one's own « already running » does not
// see the other. A lock in Redis does: taken before the work, kept while it runs, given back after.
//   - PROCESS_ROLE unset: nothing here runs, each module's own guard is enough, as before.
//   - Redis away or slow: the work runs all the same, guarded in its own process only (never blocked by Redis).
//   - A process killed in the middle: its lock ends by itself after a minute.
import { randomUUID } from 'node:crypto';
import IORedis from 'ioredis';
import { config } from './config';

const PREFIX = 'pilotix:one:';
/** Kept again every quarter of it while the work runs. */
const TTL_MS = 60_000;
const TIMEOUT_MS = 1_000;
const LOOK_MS = 250;

/** The other process is doing it. */
export const BUSY = Symbol('busy');

// still ours, or gone (Redis started again): kept; another's: left alone
const KEEP = `
local v = redis.call('GET', KEYS[1])
if not v then redis.call('SET', KEYS[1], ARGV[1], 'PX', ARGV[2]) return 1 end
if v == ARGV[1] then return redis.call('PEXPIRE', KEYS[1], ARGV[2]) end
return 0`;
const GIVE_BACK = `if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('DEL', KEYS[1]) end return 0`;

let conn: IORedis | null = null;

/** At the start of each process; nothing when there is only one. */
export async function keepBothLock(redisUrl = config.redisUrl, role = config.processRole): Promise<void> {
  if (role === 'all' || !redisUrl || conn) return;
  conn = new IORedis(redisUrl, { lazyConnect: true, maxRetriesPerRequest: 1, connectTimeout: 2500, enableOfflineQueue: false, commandTimeout: TIMEOUT_MS });
  conn.on('error', () => null);
  await conn.connect().catch(() => null); // away: each process alone until it answers (ioredis keeps trying)
}

export function stopBothLock(): void {
  conn?.disconnect();
  conn = null;
}

/**
 * `fn` run while no other process runs the same `name`. BUSY (and `fn` not run) when the other one is still at it after
 * `waitMs`. Guards the processes from each other only: inside one process, the caller's own guard.
 */
export async function oneForBoth<T>(name: string, fn: () => Promise<T>, waitMs = 0, ttl = TTL_MS): Promise<T | typeof BUSY> {
  const c = conn;
  if (!c) return fn();
  const key = PREFIX + name;
  const me = randomUUID();
  for (const end = Date.now() + waitMs; ; await new Promise((r) => setTimeout(r, LOOK_MS))) {
    // no answer: goes on without it (it may have been taken all the same: kept and given back as if it was)
    const got = await c.set(key, me, 'PX', ttl, 'NX').catch(() => 'OK');
    if (got === 'OK') break;
    if (Date.now() >= end) return BUSY;
  }
  const timer = setInterval(() => void c.eval(KEEP, 1, key, me, ttl).catch(() => null), ttl / 4);
  timer.unref();
  try {
    return await fn();
  } finally {
    clearInterval(timer);
    await c.eval(GIVE_BACK, 1, key, me).catch(() => null);
  }
}

/** Is a process doing it now? (Redis away: not known, false) */
export async function heldForBoth(name: string): Promise<boolean> {
  return !!(await conn?.exists(PREFIX + name).catch(() => 0));
}
