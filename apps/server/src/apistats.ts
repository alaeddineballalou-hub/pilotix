// Every API request's time and result, counted per route and per day (ledger S-15b), and one request id on every log
// line of a request. No AI, no customer data: a route is its pattern (`POST /api/rpc/orders.list`,
// `GET /api/s/:shop/lp/:slug`: never the shop, the order or the person), a time falls in one of a few fixed boxes, a
// result is its status class.
//   - API p95 and error rate per day (2 of the 8 weekly indicators, D17): apiDays() below, in the Doctor's report.
//   - Kept across a restart or an update: the counts are added into Redis every minute and when the server stops
//     (HINCRBY, one hash per day, kept 40 days). Adding is safe with 2+ copies of the server (ledger S-05). Redis away:
//     counted in memory, added as soon as it answers; no Redis at all: memory only, as before.
//   - The request id: 12 random hex characters, sent back as `x-request-id`, written on every line the server prints
//     while it handles that request (`req=<id>`), so the lines of one request can be found together.
import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash, randomBytes } from 'node:crypto';
import IORedis from 'ioredis';
import { REGISTRY } from '@pilotix/core';
import { config } from './config';

const H = 3_600_000;
const D = 24 * H;

/** The time boxes, in ms (upper bounds); one more box for anything slower than the last one. */
export const API_TIME_BOXES = [5, 10, 25, 50, 100, 200, 300, 500, 750, 1000, 1500, 2000, 3000, 5000, 10000, 30000, 60000] as const;
const NBOX = API_TIME_BOXES.length + 1;
/** Days kept (the weekly indicators compare a week with the 4 before it). */
export const API_DAYS_KEPT = 40;
/** At most this many routes a day; the rest is counted under « other » (memory and Redis stay small). */
export const API_MAX_ROUTES = 400;
export const API_OTHER = '(other)';
export const API_KEY_PREFIX = 'pilotix:api:';

/** The day in Algiers (UTC+1, no summer time), like the shops' own days. */
export const apiDayOf = (t: number) => new Date(t + H).toISOString().slice(0, 10);

export interface RouteCounts {
  /** requests */
  n: number;
  /** 4xx (refused, not found, wrong input) */
  c4: number;
  /** 5xx: the server failed — the error rate */
  c5: number;
  /** total time, ms (whole ms) */
  ms: number;
  /** how many in each time box */
  b: number[];
}

export interface ApiRouteDay {
  route: string;
  requests: number;
  errors: number;
  p95Ms: number;
}

export interface ApiDay {
  /** YYYY-MM-DD, Algiers */
  day: string;
  requests: number;
  /** 5xx answers */
  errors: number;
  /** 4xx answers (not counted in the error rate) */
  refused: number;
  /** errors / requests (0 when no request), 4 decimals */
  errorRate: number;
  /** the upper bound of the time box that holds the 95th percentile (60000: a minute or more); 0 when no request */
  p95Ms: number;
  avgMs: number;
  /** the slowest routes of the day (p95, then requests), at most 10 */
  slowest: ApiRouteDay[];
}

const empty = (): RouteCounts => ({ n: 0, c4: 0, c5: 0, ms: 0, b: new Array(NBOX).fill(0) });

function boxOf(ms: number) {
  for (let i = 0; i < API_TIME_BOXES.length; i++) if (ms <= API_TIME_BOXES[i]) return i;
  return API_TIME_BOXES.length;
}

/** The p95 of a set of boxes: the upper bound of the box where 95 % of the requests are reached. */
export function p95Of(b: number[]): number {
  const n = b.reduce((a, x) => a + x, 0);
  if (!n) return 0;
  const want = Math.ceil(n * 0.95);
  let seen = 0;
  for (let i = 0; i < b.length; i++) {
    seen += b[i];
    if (seen >= want) return API_TIME_BOXES[Math.min(i, API_TIME_BOXES.length - 1)];
  }
  return API_TIME_BOXES[API_TIME_BOXES.length - 1];
}

function add(to: RouteCounts, c: RouteCounts) {
  to.n += c.n;
  to.c4 += c.c4;
  to.c5 += c.c5;
  to.ms += c.ms;
  for (let i = 0; i < NBOX; i++) to.b[i] += c.b[i] ?? 0;
}

/**
 * The route a request is counted under, or null when it is not counted (CORS checks, HEAD, the health check that
 * monitors call every few seconds). `pattern` is Fastify's route pattern (no value of the request in it); an unknown
 * address (no pattern) is « (no route) ». An action's name is part of the route (`/api/rpc/orders.list`) only when it is
 * one of the core's actions (REGISTRY): a name the caller makes up (`zz.0660123456`) stays the pattern, whatever the
 * answer (S-15b review: a 401 comes before any 404, so the answer cannot tell).
 */
export function apiRouteOf(method: string, pattern: string | undefined, params: unknown, isAction: (name: string) => boolean = isCoreAction): string | null {
  const m = String(method || '').toUpperCase();
  if (m === 'OPTIONS' || m === 'HEAD') return null;
  if (!pattern) return `${m} (no route)`;
  if (pattern === '/api/health') return null;
  let route = `${m} ${pattern}`;
  const name = (params as { name?: unknown } | null)?.name;
  if (pattern === '/api/rpc/:name' && typeof name === 'string' && isAction(name)) route = `${m} /api/rpc/${name}`;
  return route;
}

/** One of the core's actions (its list, not anything the caller sends). */
export const isCoreAction = (name: string) => Object.prototype.hasOwnProperty.call(REGISTRY, name);

/** The counts not yet added into Redis (or all of them, with no Redis): day → route → counts. */
export class ApiStats {
  private days = new Map<string, Map<string, RouteCounts>>();
  /** a day's routes, ever (also those already sent): the cap of API_MAX_ROUTES a day holds across the sends */
  private known = new Map<string, Set<string>>();

  count(route: string, status: number, ms: number, now = Date.now()) {
    const day = apiDayOf(now);
    let routes = this.days.get(day);
    if (!routes) {
      routes = new Map();
      this.days.set(day, routes);
      this.prune(now);
    }
    let known = this.known.get(day);
    if (!known) {
      known = new Set();
      this.known.set(day, known);
    }
    if (!known.has(route)) {
      if (known.size >= API_MAX_ROUTES) route = API_OTHER;
      known.add(route);
    }
    let c = routes.get(route);
    if (!c) {
      c = empty();
      routes.set(route, c);
    }
    const t = Math.max(0, Number.isFinite(ms) ? ms : 0);
    c.n++;
    if (status >= 500) c.c5++;
    else if (status >= 400) c.c4++;
    c.ms += Math.round(t);
    c.b[boxOf(t)]++;
  }

  /** Days older than API_DAYS_KEPT are forgotten. */
  private prune(now: number) {
    const oldest = apiDayOf(now - (API_DAYS_KEPT - 1) * D);
    for (const d of [...this.days.keys()]) if (d < oldest) this.days.delete(d);
    for (const d of [...this.known.keys()]) if (d < oldest) this.known.delete(d);
  }

  /** Takes what is waiting to be sent (and empties it). */
  take(): Map<string, Map<string, RouteCounts>> {
    const out = this.days;
    this.days = new Map();
    return out;
  }

  /** Puts back what could not be sent. */
  putBack(days: Map<string, Map<string, RouteCounts>>) {
    for (const [day, routes] of days) {
      let cur = this.days.get(day);
      if (!cur) {
        cur = new Map();
        this.days.set(day, cur);
      }
      for (const [route, c] of routes) {
        const to = cur.get(route) ?? empty();
        add(to, c);
        cur.set(route, to);
      }
    }
  }

  /** What is waiting for that day (not yet in Redis). */
  pending(day: string): Map<string, RouteCounts> {
    return this.days.get(day) ?? new Map();
  }
}

/** A day's counts in Redis: one field per route and measure (`<route>\t<n|c4|c5|ms|b0…b17>`). */
export function toFields(routes: Map<string, RouteCounts>): [string, number][] {
  const out: [string, number][] = [];
  for (const [route, c] of routes) {
    for (const k of ['n', 'c4', 'c5', 'ms'] as const) if (c[k]) out.push([`${route}\t${k}`, c[k]]);
    c.b.forEach((v, i) => v && out.push([`${route}\tb${i}`, v]));
  }
  return out;
}

export function fromFields(h: Record<string, string>): Map<string, RouteCounts> {
  const out = new Map<string, RouteCounts>();
  for (const [f, v] of Object.entries(h ?? {})) {
    const tab = f.lastIndexOf('\t');
    if (tab <= 0) continue;
    const route = f.slice(0, tab);
    const k = f.slice(tab + 1);
    const n = Number(v);
    if (!Number.isFinite(n) || n < 0) continue;
    const c = out.get(route) ?? empty();
    if (k === 'n' || k === 'c4' || k === 'c5' || k === 'ms') c[k] += n;
    else if (/^b\d+$/.test(k) && Number(k.slice(1)) < NBOX) c.b[Number(k.slice(1))] += n;
    else continue;
    out.set(route, c);
  }
  return out;
}

/** One day's numbers from its routes' counts. */
export function summarize(day: string, routes: Map<string, RouteCounts>): ApiDay {
  const all = empty();
  for (const c of routes.values()) add(all, c);
  const slowest = [...routes.entries()]
    .map(([route, c]) => ({ route, requests: c.n, errors: c.c5, p95Ms: p95Of(c.b) }))
    .filter((r) => r.requests > 0)
    .sort((a, b) => b.p95Ms - a.p95Ms || b.requests - a.requests || a.route.localeCompare(b.route))
    .slice(0, 10);
  return {
    day,
    requests: all.n,
    errors: all.c5,
    refused: all.c4,
    errorRate: all.n ? Math.round((all.c5 / all.n) * 10000) / 10000 : 0,
    p95Ms: p95Of(all.b),
    avgMs: all.n ? Math.round(all.ms / all.n) : 0,
    slowest,
  };
}

export const apiStats = new ApiStats();

// ---------------------------------------------------------------- kept in Redis
let keeper: IORedis | null = null;
let timer: NodeJS.Timeout | null = null;
let sending: Promise<void> | null = null;
let prefix = API_KEY_PREFIX;

/**
 * `every`: how often the counts are added into Redis (a minute; shorter only in a test); `keyPrefix`: another place only
 * for a test that runs beside a real server (scripts/apistats-test.mjs).
 */
export async function keepApiStats(redisUrl: string, stats: ApiStats = apiStats, every = 60_000, keyPrefix = API_KEY_PREFIX): Promise<void> {
  if (!redisUrl || keeper) return;
  prefix = keyPrefix;
  keeper = new IORedis(redisUrl, { lazyConnect: true, maxRetriesPerRequest: 1, connectTimeout: 2500, enableOfflineQueue: false });
  keeper.on('error', () => null);
  try {
    await keeper.connect();
  } catch {
    /* Redis away: counted in memory until it answers (ioredis keeps trying) */
  }
  timer = setInterval(() => void sendApiStats(stats), every);
  timer.unref?.();
}

/**
 * Adds what was counted since the last time into Redis, in one MULTI; what could not be sent is put back and sent next
 * time. Two sends at once share one. A day whose commands all went through is never put back (no double count when
 * another day's key refused them); if the answer itself is lost after Redis applied them (the connection cut at that
 * very moment), that minute may be counted twice: these are counters, not money, and a lost minute would be worse.
 */
export function sendApiStats(stats: ApiStats = apiStats): Promise<void> {
  sending ??= sendOnce(stats).finally(() => {
    sending = null;
  });
  return sending;
}

async function sendOnce(stats: ApiStats): Promise<void> {
  if (!keeper || keeper.status !== 'ready') return;
  const days = stats.take();
  if (!days.size) return;
  const m = keeper.multi();
  // which commands belong to which day: [day, first command, after the last]
  const spans: [string, number, number][] = [];
  let i = 0;
  for (const [day, routes] of days) {
    const fields = toFields(routes);
    if (!fields.length) continue;
    const key = prefix + day;
    const from = i;
    for (const [f, v] of fields) {
      m.hincrby(key, f, v);
      i++;
    }
    m.pexpire(key, API_DAYS_KEPT * D + D);
    i++;
    spans.push([day, from, i]);
  }
  if (!spans.length) return;
  let res: [Error | null, unknown][] | null = null;
  try {
    res = await m.exec();
  } catch {
    res = null;
  }
  // not sent at all (Redis gone between the check and the send): everything kept for the next time
  if (!res) return stats.putBack(days);
  // refused for one day (e.g. its key is not a hash): that day kept, the others are in
  const failed = new Map<string, Map<string, RouteCounts>>();
  for (const [day, from, to] of spans) if (res.slice(from, to).some(([e]) => e)) failed.set(day, days.get(day)!);
  if (failed.size) stats.putBack(failed);
}

export async function stopKeepingApiStats(stats: ApiStats = apiStats): Promise<void> {
  if (timer) clearInterval(timer);
  timer = null;
  // a send already running took only what was counted before it: wait for it, then send the rest
  if (sending) await sending.catch(() => null);
  await sendApiStats(stats);
  keeper?.disconnect();
  keeper = null;
  prefix = API_KEY_PREFIX;
}

/** The last `n` days (today first): what Redis holds plus what is still waiting to be sent. */
export async function apiDays(n = 7, stats: ApiStats = apiStats, now = Date.now()): Promise<ApiDay[]> {
  const out: ApiDay[] = [];
  for (let i = 0; i < n; i++) {
    const day = apiDayOf(now - i * D);
    let routes = new Map<string, RouteCounts>();
    if (keeper && keeper.status === 'ready') {
      try {
        routes = fromFields(await keeper.hgetall(prefix + day));
      } catch {
        /* Redis gone: what is in memory */
      }
    }
    for (const [route, c] of stats.pending(day)) {
      const to = routes.get(route) ?? empty();
      add(to, c);
      routes.set(route, to);
    }
    out.push(summarize(day, routes));
  }
  return out;
}

// ---------------------------------------------------------------- the request id
const requestStore = new AsyncLocalStorage<{ id: string; shop?: string; who?: string }>();

/** The id of the request being handled here (undefined outside a request: jobs, the start). */
export const currentRequestId = (): string | undefined => requestStore.getStore()?.id;

/**
 * S-15d: who is behind the request, once the sign-in check knows it (api.ts): the shop's slug and a short fingerprint
 * of « shop id : person id » (never a name, an e-mail or a phone). The Doctor counts how many people and shops met an
 * error with it.
 */
export function noteRequestWho(shop: string, person: string) {
  const st = requestStore.getStore();
  if (!st) return;
  st.shop = shop;
  // salted with the server's own secret: the fingerprint cannot be turned back into the ids (S-15d review)
  st.who = createHash('sha256').update(`${config.jwtSecret}:who:${person}`).digest('hex').slice(0, 12);
}
export const currentRequestWho = (): { shop?: string; who?: string } => {
  const st = requestStore.getStore();
  return st ? { shop: st.shop, who: st.who } : {};
};

/** For Fastify's `genReqId`: 12 random hex characters (never taken from the request: a caller cannot choose it). */
export const newRequestId = () => randomBytes(6).toString('hex');

type Done = (e?: Error) => void;

/**
 * Fastify hooks (main.ts): the request id for the whole request (and sent back as `x-request-id`), and the time and
 * result of every request counted when its answer is sent.
 */
export function watchRequests(fastify: any, stats: ApiStats = apiStats) {
  fastify.addHook('onRequest', (req: any, reply: any, done: Done) => {
    const store = { id: String(req.id) };
    reply.header('x-request-id', store.id);
    // the rest of the request (body read, handler, errors) runs inside: Fastify 5 keeps this context while it reads a
    // body, even one that arrives slowly in pieces (scripts/apistats-test.mjs checks it)
    requestStore.run(store, () => done());
  });
  fastify.addHook('onResponse', (req: any, reply: any, done: Done) => {
    try {
      const status = Number(reply.statusCode) || 0;
      const route = apiRouteOf(req.method, req.routeOptions?.url, req.params);
      if (route) stats.count(route, status, Number(reply.elapsedTime) || 0);
    } catch {
      /* counting never breaks an answer */
    }
    done();
  });
}

/** Lines written with console.* during a request (some core modules) carry its id too. */
let consoleTagged = false;
export function tagConsole() {
  if (consoleTagged) return;
  consoleTagged = true;
  for (const k of ['log', 'warn', 'error'] as const) {
    const orig = console[k].bind(console);
    console[k] = (...args: unknown[]) => {
      const id = currentRequestId();
      if (id && typeof args[0] === 'string' && !args[0].includes(`req=${id}`)) args[0] = `req=${id} ${args[0]}`;
      orig(...args);
    };
  }
}
