// S-11e1: ZR's speed limits shared by the website and the worker (PROCESS_ROLE=web / worker). Both call ZR from this
// server's one address, and ZR's firewall counts them together (600 calls in 5 minutes): with a budget each (500, core
// couriers/zrgate.ts) they could make 1 000. So the buckets and the pauses live in Redis, and a turn is taken there in one
// step (a script: two processes never take the same turn).
//   - PROCESS_ROLE unset: nothing here runs, the buckets stay in the process as before.
//   - Redis away or slow (300 ms): the process counts alone in its memory (half of each limit), and asks Redis again 5 s
//     later. A courier call never fails because of Redis. A pause ZR asked is told again every second until Redis has it.
//   - A shop's ZR key is never written: only a fingerprint of the bucket's name.
import { createHash } from 'node:crypto';
import IORedis from 'ioredis';
import { shareZrGate, type ZrShared, type ZrTake } from '@pilotix/core/dist/couriers/zrgate';
import { config } from './config';

export const ZR_KEY_PREFIX = 'pilotix:zr:';
const TIMEOUT_MS = 300;
const RETRY_MS = 5_000;

const fp = (key: string) => createHash('sha256').update(key).digest('base64url').slice(0, 24);

// KEYS: the pause of all, the pause of background reads, then one hash per bucket. ARGV: low (1/0), then rate, burst, need
// of each bucket. Redis's own clock (TIME), the same for both processes. Answers 0 (turn taken) or the ms to wait.
const TAKE = `
local t = redis.call('TIME')
local now = t[1] * 1000 + math.floor(t[2] / 1000)
local wait = tonumber(redis.call('GET', KEYS[1]) or '0') - now
if ARGV[1] == '1' then wait = math.max(wait, tonumber(redis.call('GET', KEYS[2]) or '0') - now) end
if wait > 0 then return math.ceil(wait) end
wait = 0
local left = {}
for i = 3, #KEYS do
  local a = 2 + (i - 3) * 3
  local rate, burst, need = tonumber(ARGV[a]), tonumber(ARGV[a + 1]), tonumber(ARGV[a + 2])
  local b = redis.call('HMGET', KEYS[i], 'n', 'at')
  local n = burst
  if b[1] and b[2] then n = math.min(burst, tonumber(b[1]) + math.max(0, now - tonumber(b[2])) * rate) end
  left[i] = n
  if n < need then wait = math.max(wait, (need - n) / rate) end
end
if wait > 0 then return math.ceil(wait) end
for i = 3, #KEYS do
  local a = 2 + (i - 3) * 3
  redis.call('HSET', KEYS[i], 'n', string.format('%.6f', left[i] - 1), 'at', string.format('%.0f', now))
  redis.call('PEXPIRE', KEYS[i], math.ceil(tonumber(ARGV[a + 1]) / tonumber(ARGV[a])) + 1000)
end
return 0`;

// the longest pause asked wins
const PAUSE = `
local t = redis.call('TIME')
local until_ = t[1] * 1000 + math.floor(t[2] / 1000) + tonumber(ARGV[1])
if until_ > tonumber(redis.call('GET', KEYS[1]) or '0') then redis.call('SET', KEYS[1], string.format('%.0f', until_), 'PX', ARGV[1]) end
return 0`;

/** The shared buckets on this Redis connection (`prefix`: another place only for a test). */
export function redisZrShared(redis: IORedis, prefix = ZR_KEY_PREFIX): ZrShared {
  let restUntil = 0;
  const run = async (script: string, keys: string[], args: (string | number)[], always = false): Promise<number | null> => {
    if (redis.status !== 'ready' || (!always && Date.now() < restUntil)) return null;
    try {
      const r = Number(await redis.eval(script, keys.length, ...keys, ...args));
      return Number.isFinite(r) ? r : null;
    } catch {
      restUntil = Date.now() + RETRY_MS;
      return null;
    }
  };
  return {
    take: (takes: ZrTake[], low: boolean) =>
      run(TAKE, [`${prefix}pause:all`, `${prefix}pause:low`, ...takes.map((t) => `${prefix}b:${fp(t.key)}`)], [low ? 1 : 0, ...takes.flatMap((t) => [t.rate, t.burst, t.need])]),
    pause: (kind, ms) => {
      const end = Date.now() + ms;
      const tell = async () => {
        const left = Math.ceil(end - Date.now());
        // (stopped: the connection is closed for good)
        if (left <= 0 || redis.status === 'end') return;
        if ((await run(PAUSE, [`${prefix}pause:${kind}`], [left], true)) === null) setTimeout(() => void tell(), 1_000).unref();
      };
      void tell();
    },
  };
}

let conn: IORedis | null = null;

/** At the start of each process: turns shared when there are two processes, else nothing (as before). */
export async function keepZrShared(redisUrl = config.redisUrl, role = config.processRole): Promise<void> {
  if (role === 'all' || !redisUrl || conn) return;
  conn = new IORedis(redisUrl, { lazyConnect: true, maxRetriesPerRequest: 1, connectTimeout: 2500, enableOfflineQueue: false, commandTimeout: TIMEOUT_MS });
  conn.on('error', () => null);
  shareZrGate(redisZrShared(conn));
  await conn.connect().catch(() => null); // away: in memory until it answers (ioredis keeps trying)
}

export function stopZrShared(): void {
  shareZrGate(null);
  conn?.disconnect();
  conn = null;
}
