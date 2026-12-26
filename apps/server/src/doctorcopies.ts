// S-05b: the Doctor with 2+ copies of the website. Each copy keeps its own lines in a place of its own in Redis, so two
// copies never write over each other, and every Doctor report reads all the places (doctor.ts › doctorView).
//   - 8 places, numbered. The first one is the key a single website always used: with one website nothing changes, and
//     going back to an older version finds its lines there.
//   - A copy holds its place with a short lease, renewed at each save. It stops, or dies: the lease ends, its lines stay
//     in the reports until they are too old (24 h, 30 days for the error groups) or until another copy takes the place and
//     its lines with it: one that starts, or, for the first place, one that runs (it moves there, so the first place is
//     never left behind).
//   - One copy at a time sends the « worker silent » alerts (`myTurnToTell`).
import * as os from 'node:os';
import type IORedis from 'ioredis';
import { config } from './config';

export const DOCTOR_PLACES = 8;
const FIRST = 'pilotix:doctor:state';
/** Where the copy at place `n` (1…8) keeps its lines. */
export const placeKey = (n: number) => (n === 1 ? FIRST : `${FIRST}:${n}`);
/** Who holds the place now (ends by itself). */
export const leaseKey = (n: number) => `pilotix:doctor:copy:${n}`;
const SOLVED_KEY = 'pilotix:doctor:solved';
const TELLER_KEY = 'pilotix:doctor:teller';
const TELLER_ROW = 'doctor_teller';
const PLACES = Array.from({ length: DOCTOR_PLACES }, (_, i) => i + 1);

/** This process's name: the same after a crash (it finds its place again at once), never another live copy's. */
export const copyId = () => `${config.processRole}:${os.hostname()}:${config.port}`;

// still ours, or free: kept; another's: left alone
const HOLD = `
local v = redis.call('GET', KEYS[1])
if v and v ~= ARGV[1] then return 0 end
redis.call('SET', KEYS[1], ARGV[1], 'PX', ARGV[2])
return 1`;
// the lines are written only by the one that holds the place
const SAVE = `
local v = redis.call('GET', KEYS[1])
if v and v ~= ARGV[1] then return 0 end
redis.call('SET', KEYS[1], ARGV[1], 'PX', ARGV[2])
redis.call('SET', KEYS[2], ARGV[3], 'PX', ARGV[4])
return 1`;
const FREE = `if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('DEL', KEYS[1]) end return 0`;

// the lines of two places written as one: the new place's, then the old one is gone with its lease
const MOVE = `
if redis.call('GET', KEYS[1]) ~= ARGV[1] then return 0 end
redis.call('SET', KEYS[2], ARGV[2], 'PX', ARGV[3])
if redis.call('GET', KEYS[3]) == ARGV[1] then redis.call('DEL', KEYS[3], KEYS[4]) end
return 1`;

/** Held (or taken again when its lease had ended); false: another copy has it. */
export const holdPlace = async (r: IORedis, n: number, me: string, ttl: number) => (await r.eval(HOLD, 1, leaseKey(n), me, ttl)) === 1;
export const savePlace = async (r: IORedis, n: number, me: string, ttl: number, lines: string, keep: number) => (await r.eval(SAVE, 2, leaseKey(n), placeKey(n), me, ttl, lines, keep)) === 1;
export const freePlace = (r: IORedis, n: number, me: string) => r.eval(FREE, 1, leaseKey(n), me);

export const movePlace = async (r: IORedis, from: number, to: number, me: string, lines: string, keep: number) => (await r.eval(MOVE, 4, leaseKey(to), placeKey(to), leaseKey(from), placeKey(from), me, lines, keep)) === 1;

/** One « Résolu », kept 10 minutes: for the lines of a copy that could not hear it (killed, Redis away). */
export interface Solved {
  id: string;
  keys?: string[];
  at: number;
}
export const tellSolved = (r: IORedis, s: Solved) => r.multi().lpush(SOLVED_KEY, JSON.stringify(s)).ltrim(SOLVED_KEY, 0, 49).pexpire(SOLVED_KEY, 600_000).exec();
/** The oldest first. */
export async function readSolved(r: IORedis): Promise<Solved[]> {
  return (await r.lrange(SOLVED_KEY, 0, -1)).map((x) => JSON.parse(x) as Solved).reverse();
}

/** A place for this copy: its own from before a crash, else the first free one (null: the 8 are held). */
export async function takePlace(r: IORedis, me: string, ttl: number): Promise<number | null> {
  const held = await r.mget(PLACES.map(leaseKey));
  const before = PLACES.find((n) => held[n - 1] === me);
  for (const n of before ? [before, ...PLACES] : PLACES) if ((!held[n - 1] || n === before) && (await holdPlace(r, n, me, ttl))) return n;
  return null;
}

/** The lines of every place but `mine`; `live`: a copy holds it now. */
export async function readPlaces(r: IORedis, mine: number | null): Promise<{ n: number; live: boolean; lines: unknown }[]> {
  const all = await r.mget([...PLACES.map(placeKey), ...PLACES.map(leaseKey)]);
  const read = (raw: string | null): unknown => {
    try {
      return raw ? JSON.parse(raw) : null;
    } catch {
      return null;
    }
  };
  return PLACES.filter((n) => n !== mine && (all[n - 1] || all[DOCTOR_PLACES + n - 1])).map((n) => ({ n, live: !!all[DOCTOR_PLACES + n - 1], lines: read(all[n - 1]) }));
}

/** The lines of a place no copy holds, changed by `fn` (« Résolu »); a copy that starts meanwhile takes another place. */
export async function changeFreePlace(r: IORedis, n: number, me: string, fn: (lines: unknown) => unknown): Promise<void> {
  const once = `${me}:solve`;
  if ((await r.set(leaseKey(n), once, 'PX', 5000, 'NX')) !== 'OK') return;
  try {
    const raw = await r.get(placeKey(n));
    if (raw) await r.set(placeKey(n), JSON.stringify(fn(JSON.parse(raw))), 'KEEPTTL');
  } finally {
    await freePlace(r, n, once);
  }
}

/** Another copy tells the alerts, as far as this one knows, until then. */
let otherTells = 0;

/**
 * True for the one copy of the website that sends the alerts in the silent worker's place; it keeps the turn while it
 * goes on asking, and another copy has it `ttl` after its last word. Redis decides; away, the database; both away, the
 * last one that had the turn (then, after `ttl`, each copy: an alert twice rather than never).
 */
export async function myTurnToTell(r: IORedis | null, query: (sql: string, args: unknown[]) => Promise<unknown[]>, ttl: number, me = copyId(), wait = 2000): Promise<boolean> {
  const inTime = <T>(p: Promise<T>): Promise<T | null> => {
    let t: NodeJS.Timeout | undefined;
    return Promise.race([p, new Promise<null>((ok) => (t = setTimeout(() => ok(null), wait)))])
      .catch(() => null)
      .finally(() => clearTimeout(t));
  };
  // the row in the database: ours, free or ended (`take`: whoever had it, Redis has decided)
  const row = (take: boolean) =>
    inTime(
      (async () =>
        (
          await query(
            `INSERT INTO platform.settings AS s (key, value, updated_at)
             VALUES ($1, jsonb_build_object('by', $2::text, 'until', extract(epoch FROM now()) * 1000 + $3::float8), now())
             ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()
             WHERE $4::boolean OR s.value->>'by' = $2::text OR s.value->>'until' IS NULL OR (s.value->>'until')::float8 < extract(epoch FROM now()) * 1000
             RETURNING key`,
            [TELLER_ROW, me, ttl, take],
          )
        ).length > 0)(),
    );
  let mine: boolean | null = r?.status === 'ready' ? await inTime(r.eval(HOLD, 1, TELLER_KEY, me, ttl).then((x) => x === 1)) : null;
  if (mine) await row(true);
  if (mine === null) mine = await row(false);
  if (mine === null) return Date.now() >= otherTells;
  otherTells = mine ? 0 : Date.now() + ttl;
  return mine;
}
