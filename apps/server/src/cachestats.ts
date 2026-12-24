// What each small memory cache of the server is worth (ledger S-03a): how many reads it answered from memory (hits) and
// how many had to be read again (misses), per cache and per day (Algiers). No AI, no customer data: a cache's name and
// two numbers. The caches and how long they keep: @pilotix/core › CACHE_MS; each one says its reads with noteCache.
//   - The website and the worker (S-11) each count their own reads; both are added together in Redis.
//   - Added into Redis every minute and when the process stops (HINCRBY, one hash per day, kept CACHE_DAYS_KEPT days).
//     Redis away: kept in memory, added once it answers. No Redis at all: memory only.
//   - A send whose answer is lost after Redis applied it may count that minute twice (as apistats.ts): counters, not money.
import { CACHE_MS, cacheMeter, boardCache } from '@pilotix/core';
import type { CacheName, DoctorCache } from '@pilotix/shared';
import { CACHE_NAMES } from '@pilotix/shared';
import IORedis from 'ioredis';
import { apiDayOf } from './apistats';

const D = 86_400_000;
export const CACHE_DAYS_KEPT = 40;
/** The Doctor's days: today and the 6 before. */
export const CACHE_DAYS_SHOWN = 7;
export const CACHE_KEY_PREFIX = 'pilotix:cache:';

type Reads = { hits: number; misses: number };
type Day = Map<CacheName, Reads>;

export class CacheStats {
  /** not yet in Redis (all of them, with no Redis): day → cache → reads */
  private days = new Map<string, Day>();

  count(name: CacheName, hit: boolean, now = Date.now()) {
    const day = apiDayOf(now);
    let d = this.days.get(day);
    if (!d) {
      this.days.set(day, (d = new Map()));
      const oldest = apiDayOf(now - (CACHE_DAYS_KEPT - 1) * D);
      for (const k of [...this.days.keys()]) if (k < oldest) this.days.delete(k);
    }
    let r = d.get(name);
    if (!r) d.set(name, (r = { hits: 0, misses: 0 }));
    if (hit) r.hits++;
    else r.misses++;
  }

  take() {
    const out = this.days;
    this.days = new Map();
    return out;
  }
  /** What could not be sent, added to what was counted since. */
  putBack(days: Map<string, Day>) {
    for (const [day, reads] of days) {
      const cur = this.days.get(day);
      if (!cur) {
        this.days.set(day, reads);
        continue;
      }
      for (const [name, r] of reads) {
        const to = cur.get(name) ?? { hits: 0, misses: 0 };
        cur.set(name, { hits: to.hits + r.hits, misses: to.misses + r.misses });
      }
    }
  }
  pending(day: string): Day {
    return this.days.get(day) ?? new Map();
  }
}

export const cacheStats = new CacheStats();

// ---------------------------------------------------------------- kept in Redis
let keeper: IORedis | null = null;
let timer: NodeJS.Timeout | null = null;
let sending: Promise<void> | null = null;
let prefix = CACHE_KEY_PREFIX;

/** Starts counting this process's caches. `every`, `keyPrefix`: another rhythm and place only for a test (scripts/cachestats-test.mjs). */
export async function keepCacheStats(redisUrl: string, stats: CacheStats = cacheStats, every = 60_000, keyPrefix = CACHE_KEY_PREFIX): Promise<void> {
  cacheMeter.count = (name, hit) => stats.count(name, hit);
  if (!redisUrl || keeper) return;
  prefix = keyPrefix;
  keeper = new IORedis(redisUrl, { lazyConnect: true, maxRetriesPerRequest: 1, connectTimeout: 2500, enableOfflineQueue: false });
  keeper.on('error', () => null);
  try {
    await keeper.connect();
  } catch {
    /* Redis away: kept in memory until it answers (ioredis keeps trying) */
  }
  timer = setInterval(() => void sendCacheStats(stats), every);
  timer.unref?.();
}

/** Adds what was counted since the last time. Two sends at once share one. */
export function sendCacheStats(stats: CacheStats = cacheStats): Promise<void> {
  sending ??= sendOnce(stats).finally(() => {
    sending = null;
  });
  return sending;
}

async function sendOnce(stats: CacheStats): Promise<void> {
  if (!keeper || keeper.status !== 'ready') return;
  const days = stats.take();
  if (!days.size) return;
  // one MULTI per day: a day Redis refused is put back alone, never one that went in
  for (const [day, reads] of days) {
    const m = keeper.multi();
    for (const [name, r] of reads) {
      if (r.hits) m.hincrby(prefix + day, `${name}:h`, r.hits);
      if (r.misses) m.hincrby(prefix + day, `${name}:m`, r.misses);
    }
    m.pexpire(prefix + day, (CACHE_DAYS_KEPT + 1) * D);
    const res = await m.exec().catch(() => null);
    if (!res || res.some(([e]) => e)) stats.putBack(new Map([[day, reads]]));
  }
}

export async function stopKeepingCacheStats(stats: CacheStats = cacheStats): Promise<void> {
  if (timer) clearInterval(timer);
  timer = null;
  // a send already running took only what was counted before it: wait for it, then send the rest
  if (sending) await sending;
  await sendCacheStats(stats);
  keeper?.disconnect();
  keeper = null;
  prefix = CACHE_KEY_PREFIX;
}

/**
 * For the Doctor: every cache, today and over 7 days: what Redis holds and what still waits here to be sent. Null when
 * Redis is there but cannot be read: part of the count would look like all of it.
 */
export async function cacheReport(stats: CacheStats = cacheStats, now = Date.now()): Promise<DoctorCache[] | null> {
  // a send going on holds counts that are neither here nor in Redis yet
  if (sending) await sending;
  const days = Array.from({ length: CACHE_DAYS_SHOWN }, (_, i) => apiDayOf(now - i * D));
  const kept: Record<string, string>[] = [];
  if (keeper) {
    if (keeper.status !== 'ready') return null;
    const p = keeper.pipeline();
    for (const d of days) p.hgetall(prefix + d);
    const res = await p.exec().catch(() => null);
    if (!res || res.some(([e]) => e)) return null;
    res.forEach(([, h], i) => (kept[i] = h as Record<string, string>));
  }
  const num = (v: string | undefined) => (Number.isSafeInteger(Number(v)) && Number(v) > 0 ? Number(v) : 0);
  return CACHE_NAMES.map((name) => {
    const per = days.map((day, i) => {
      const w = stats.pending(day).get(name);
      return { hits: num(kept[i]?.[`${name}:h`]) + (w?.hits ?? 0), misses: num(kept[i]?.[`${name}:m`]) + (w?.misses ?? 0) };
    });
    const sum = (list: Reads[]) => list.reduce((a, r) => ({ hits: a.hits + r.hits, misses: a.misses + r.misses }), { hits: 0, misses: 0 });
    return { name, keptMs: name === 'boards' ? boardCache.ttlMs : CACHE_MS[name], today: per[0], week: sum(per) };
  });
}
