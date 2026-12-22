// ZR's speed limits, kept by Pilotix itself so ZR never has to say « trop de demandes » (429).
//
// ZR's own page « Limites d'appels de l'API » (the owner's ZR account, read 9 Dec 2026):
//   all routes, per token ............................ 200 / minute
//   parcel search (POST /parcels/search), per token .. 120 / minute
//   bulk create / delete, per account ................ 10 / minute
//   firewall, per source IP ........................... 600 / 5 minutes  ← the tightest: every shop of this server shares it
// Its answers carry RateLimit-Remaining / RateLimit-Reset, and Retry-After on a 429. A refused request is not done:
// wait, never loop. Before (9 Dec 2026): ~900 parcels read at 0.3 s each every 30 min = 3+ a second, over the 2 a second
// the firewall allows: ZR refused 31 times in a day.
//
// Here: every call to ZR waits its turn in a few shared buckets set a little under each quota, so the server as a whole
// stays under ZR's limits whatever runs at the same time (syncs, webhooks, agents). Background reads (`low`: the parcel
// reads of a sync, old history lines) leave a reserve for the people working, and give up (keeping what they read) rather
// than wait long; a person's action waits its turn. ZR's own headers and Retry-After pause everybody.
//
// With the website and the worker as two processes (ledger S-11e1), both call ZR from the same address: they take their
// turns from the same buckets, kept in Redis (`shareZrGate`, given by apps/server/src/zrshare.ts). One process: in its own
// memory, as before. Redis away: each process counts alone, on half of each limit, until it answers.

type Bucket = { rate: number; burst: number; tokens: number; at: number };

/** a little under each of ZR's quotas (its counters and ours never start at the same second) */
export const ZR_LIMITS = {
  ip: { n: 500, ms: 300_000, burst: 40 },
  token: { n: 180, ms: 60_000, burst: 30 },
  search: { n: 110, ms: 60_000, burst: 10 },
  bulk: { n: 9, ms: 60_000, burst: 3 },
};
/** calls kept for the people working: a background read waits while fewer are left in the server's bucket */
const RESERVE = 15;
/** the longest a background read waits for its turn before giving up (the next sync goes on from there) */
const LOW_MAX_WAIT = 90_000;
/** the longest a person's action waits for its turn */
const HIGH_MAX_WAIT = 45_000;

const buckets = new Map<string, Bucket>();
/** nobody calls ZR before this (a 429's Retry-After, or ZR saying its window is used up) */
let pausedUntil = 0;
/** background reads wait until this (ZR said few calls are left in its window) */
let lowPausedUntil = 0;
/** 429s in a row: each one waits longer (ZR: « backoff exponentiel ») */
let strikes = 0;

/** One bucket a call takes its turn from: `rate` per ms, `need`: the calls that must be left in it. */
export type ZrTake = { key: string; rate: number; burst: number; need: number };
/** S-11e1: the buckets and pauses shared by every process of this server. */
export interface ZrShared {
  /** 0: the turn is taken in every bucket; more: nothing taken, ms to wait; null: not reachable now */
  take(takes: ZrTake[], low: boolean): Promise<number | null>;
  /** nobody (`all`) or no background read (`low`) calls ZR for this long */
  pause(kind: 'all' | 'low', ms: number): void;
}
let shared: ZrShared | null = null;
/** Turns taken with the other process (null: this process alone, the default). */
export function shareZrGate(s: ZrShared | null): void {
  shared = s;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function bucket(key: string, l: { n: number; ms: number; burst: number }, now: number): Bucket {
  let b = buckets.get(key);
  if (!b) buckets.set(key, (b = { rate: l.n / l.ms, burst: l.burst, tokens: l.burst, at: now }));
  b.tokens = Math.min(b.burst, b.tokens + (now - b.at) * b.rate);
  b.at = now;
  return b;
}

/** Is this address ZR's API? (a shop may have typed its own base address: only ZR's real host is limited here) */
export const isZr = (url: string) => /^https:\/\/([a-z0-9-]+\.)*zrexpress\.app(\/|$)/i.test(url);

/** The buckets one call to ZR takes a turn from. */
function keysOf(url: string, method: string, token: string): [string, { n: number; ms: number; burst: number }][] {
  const path = url.replace(/^https:\/\/[^/]+/, '').replace(/[?#].*$/, '');
  const k: [string, { n: number; ms: number; burst: number }][] = [
    ['ip', ZR_LIMITS.ip],
    [`token:${token}`, ZR_LIMITS.token],
  ];
  if (method === 'POST' && /\/parcels\/search$/.test(path)) k.push([`search:${token}`, ZR_LIMITS.search]);
  if ((method === 'POST' || method === 'DELETE') && /\/bulk/.test(path)) k.push([`bulk:${token}`, ZR_LIMITS.bulk]);
  return k;
}

/** A turn from this process's own buckets: 0 when taken, else the ms until each bucket has what this call needs. */
function takeHere(keys: [string, { n: number; ms: number; burst: number }][], takes: ZrTake[], now: number): number {
  const bs = keys.map(([k, l]) => bucket(k, l, now));
  const wait = Math.max(0, ...bs.map((b, i) => (b.tokens >= takes[i].need ? 0 : (takes[i].need - b.tokens) / b.rate)));
  if (!wait) for (const b of bs) b.tokens -= 1;
  return wait;
}

/** The shared buckets do not answer: half of each limit for each of the two processes, so both together stay under ZR's. */
function takeHalf(keys: [string, { n: number; ms: number; burst: number }][], takes: ZrTake[], now: number): number {
  const half = keys.map(([k, l]): [string, { n: number; ms: number; burst: number }] => [`half:${k}`, { n: l.n / 2, ms: l.ms, burst: Math.max(1, Math.floor(l.burst / 2)) }]);
  return takeHere(half, takes.map((t, i) => ({ ...t, need: Math.min(t.need, half[i][1].burst) })), now);
}

/** Waits for this call's turn at ZR. `low`: a background read. Throws (status 429) when the wait would be too long. */
export async function zrTurn(url: string, method: string, token: string, low: boolean, who: string, err: (msg: string) => Error): Promise<void> {
  const keys = keysOf(url, method, token);
  const start = Date.now();
  for (;;) {
    const now = Date.now();
    let wait = Math.max(0, pausedUntil - now, low ? lowPausedUntil - now : 0);
    if (!wait) {
      // what each bucket must have (a bucket smaller than the reserve: what it can hold)
      const takes = keys.map(([key, l]) => ({ key, rate: l.n / l.ms, burst: l.burst, need: Math.min(low && key === 'ip' ? 1 + RESERVE : 1, l.burst) }));
      const asked = shared ? await shared.take(takes, low).catch(() => null) : null;
      wait = asked ?? (shared ? takeHalf(keys, takes, Date.now()) : takeHere(keys, takes, Date.now()));
      if (!wait) return;
    }
    if (now - start + wait > (low ? LOW_MAX_WAIT : HIGH_MAX_WAIT)) throw err(`${who} : trop de demandes, réessayez dans une minute`);
    await sleep(Math.min(Math.ceil(wait) + 5, 2_000));
  }
}

/** What ZR's answer says about its window: few calls left → background reads wait; none left → everybody waits. */
export function zrHeard(status: number, headers: Headers): void {
  const now = Date.now();
  const num = (h: string) => {
    const v = headers.get(h);
    if (v === null || v.trim() === '') return null;
    const n = Number(v.split(',')[0]);
    return Number.isFinite(n) ? n : null;
  };
  if (status === 429) {
    strikes++;
    const ra = num('retry-after');
    // Retry-After, else 5 s, doubled for each 429 in a row; never more than 5 minutes (ZR's longest window)
    const ms = Math.min(300_000, Math.max(1_000, (ra ?? 5) * 1000) * 2 ** Math.min(strikes - 1, 5));
    pausedUntil = Math.max(pausedUntil, now + ms);
    shared?.pause('all', ms);
    return;
  }
  if (status < 400) strikes = 0;
  const left = num('ratelimit-remaining');
  const reset = num('ratelimit-reset');
  if (left === null || reset === null) return;
  const ms = Math.min(300, Math.max(0, reset)) * 1000;
  if (left <= 2) {
    pausedUntil = Math.max(pausedUntil, now + ms);
    shared?.pause('all', ms);
  } else if (left <= RESERVE + 5) {
    lowPausedUntil = Math.max(lowPausedUntil, now + ms);
    shared?.pause('low', ms);
  }
}

/** Tests only: every bucket full again, no pause. */
export function resetZrGate(): void {
  shared = null;
  buckets.clear();
  pausedUntil = 0;
  lowPausedUntil = 0;
  strikes = 0;
}
