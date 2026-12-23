// Who is still on an old phone app, as a number (ledger R-07b; docs/old-apps.md). The app's pages send the app's build in
// the X-Pilotix-App header (web lib/appBuild.ts); the sign-in check (api.ts › AuthGuard) hands it here. No AI, no customer
// data: one mark per login session and day, the build only, under a fingerprint that cannot be turned back into the
// session. It is only a count: nothing is allowed or refused with it
// (the minimum build: oldapp.ts).
//   - Kept 30 days in Redis, one hash per day (session → build), added every minute and when the server stops. A mark is
//     a plain « this session has this build »: written twice, or by two copies of the server, it is still one.
//   - A session counts under the last build it was seen with: a phone that updated leaves its old build at once.
//   - Redis away: kept in memory, sent once it answers. No Redis at all: memory only.
import { createHmac } from 'node:crypto';
import type { DoctorAppBuild } from '@pilotix/shared';
import { APP_BUILD_HEADER, appBuildOf } from '@pilotix/shared';
import IORedis from 'ioredis';
import { apiDayOf } from './apistats';
import { config } from './config';

const D = 86_400_000;
export const APP_BUILD_DAYS = 30;
/** « This week » in the Doctor: a phone session ends after 7 days unused (core APP_SESSION), so older ones are gone. */
export const APP_BUILD_WEEK = 7;
/** At most this many sessions a day (memory and Redis stay small whatever is sent). */
export const APP_BUILD_MAX = 20_000;
export const APP_BUILD_KEY = 'pilotix:appbuild:';

type Marks = Map<string, number>;

export class AppBuilds {
  /** not yet in Redis (all of them, with no Redis): day → session → build */
  private days = new Map<string, Marks>();
  /** today's marks, also those already sent: a session is written again only when its build changes */
  private seen: { day: string; marks: Marks } = { day: '', marks: new Map() };

  mark(session: string, build: number, now = Date.now()) {
    const day = apiDayOf(now);
    if (this.seen.day !== day) {
      this.seen = { day, marks: new Map() };
      const oldest = apiDayOf(now - (APP_BUILD_DAYS - 1) * D);
      for (const d of [...this.days.keys()]) if (d < oldest) this.days.delete(d);
    }
    const { marks } = this.seen;
    if (marks.get(session) === build) return;
    if (!marks.has(session) && marks.size >= APP_BUILD_MAX) return;
    marks.set(session, build);
    let waiting = this.days.get(day);
    if (!waiting) this.days.set(day, (waiting = new Map()));
    waiting.set(session, build);
  }

  take() {
    const out = this.days;
    this.days = new Map();
    return out;
  }
  /** What could not be sent; a mark made meanwhile is newer and stays. */
  putBack(days: Map<string, Marks>) {
    for (const [day, marks] of days) {
      const cur = this.days.get(day);
      this.days.set(day, cur ? new Map([...marks, ...cur]) : marks);
    }
  }
  pending(day: string): Marks {
    return this.days.get(day) ?? new Map();
  }
}

export const appBuilds = new AppBuilds();

/**
 * Called for every signed-in request: marks the session's build when the header says one. `session`: the login's own id
 * (its token's `jti`, kept when the token is renewed), or shop and person for a login made before that id existed.
 * Never fails the request.
 */
export function noteAppBuild(headers: Record<string, unknown> | undefined, session: string, builds: AppBuilds = appBuilds) {
  const build = appBuildOf(headers?.[APP_BUILD_HEADER]);
  if (build === null) return;
  builds.mark(createHmac('sha256', config.jwtSecret).update(`appbuild:${session}`).digest('hex').slice(0, 16), build);
}

/** The builds of the last 30 days, the newest first. `days`: each day's marks, today first. */
export function countBuilds(days: { day: string; marks: Marks }[]): DoctorAppBuild[] {
  const known = new Set<string>();
  const out = new Map<number, DoctorAppBuild>();
  days.forEach(({ day, marks }, i) => {
    for (const [session, build] of marks) {
      if (known.has(session)) continue; // already counted under a later day's build
      known.add(session);
      let b = out.get(build);
      if (!b) out.set(build, (b = { build, week: 0, month: 0, lastDay: day }));
      b.month++;
      if (i < APP_BUILD_WEEK) b.week++;
    }
  });
  return [...out.values()].sort((a, b) => b.build - a.build);
}

// ---------------------------------------------------------------- kept in Redis
let keeper: IORedis | null = null;
let timer: NodeJS.Timeout | null = null;
let sending: Promise<void> | null = null;
let prefix = APP_BUILD_KEY;

/** `every`, `keyPrefix`: another rhythm and place only for a test (scripts/appbuilds-test.mjs). */
export async function keepAppBuilds(redisUrl: string, builds: AppBuilds = appBuilds, every = 60_000, keyPrefix = APP_BUILD_KEY): Promise<void> {
  if (!redisUrl || keeper) return;
  prefix = keyPrefix;
  keeper = new IORedis(redisUrl, { lazyConnect: true, maxRetriesPerRequest: 1, connectTimeout: 2500, enableOfflineQueue: false });
  keeper.on('error', () => null);
  try {
    await keeper.connect();
  } catch {
    /* Redis away: kept in memory until it answers (ioredis keeps trying) */
  }
  timer = setInterval(() => void sendAppBuilds(builds), every);
  timer.unref?.();
}

/** Writes what is new since the last time. Two sends at once share one; what failed is sent again (the same marks). */
export function sendAppBuilds(builds: AppBuilds = appBuilds): Promise<void> {
  sending ??= sendOnce(builds).finally(() => {
    sending = null;
  });
  return sending;
}

async function sendOnce(builds: AppBuilds): Promise<void> {
  if (!keeper || keeper.status !== 'ready') return;
  const days = builds.take();
  if (!days.size) return;
  const m = keeper.multi();
  for (const [day, marks] of days) {
    m.hset(prefix + day, Object.fromEntries(marks));
    m.pexpire(prefix + day, (APP_BUILD_DAYS + 1) * D);
  }
  const res = await m.exec().catch(() => null);
  if (!res || res.some(([e]) => e)) builds.putBack(days);
}

export async function stopKeepingAppBuilds(builds: AppBuilds = appBuilds): Promise<void> {
  if (timer) clearInterval(timer);
  timer = null;
  // a send already running took only what was marked before it: wait for it, then send the rest
  if (sending) await sending;
  await sendAppBuilds(builds);
  keeper?.disconnect();
  keeper = null;
  prefix = APP_BUILD_KEY;
}

/**
 * For the Doctor: what Redis holds, and what still waits to be sent (newer: it wins). Null when Redis is there but cannot be
 * read: part of the count would look like all of it.
 */
export async function appBuildReport(builds: AppBuilds = appBuilds, now = Date.now()): Promise<DoctorAppBuild[] | null> {
  const days = Array.from({ length: APP_BUILD_DAYS }, (_, i) => apiDayOf(now - i * D));
  const kept: Record<string, string>[] = [];
  if (keeper) {
    if (keeper.status !== 'ready') return null;
    const p = keeper.pipeline();
    for (const d of days) p.hgetall(prefix + d);
    const res = await p.exec().catch(() => null);
    if (!res || res.some(([e]) => e)) return null;
    res.forEach(([, h], i) => (kept[i] = h as Record<string, string>));
  }
  return countBuilds(
    days.map((day, i) => {
      const marks: Marks = new Map();
      for (const [s, b] of Object.entries(kept[i] ?? {})) {
        const build = appBuildOf(b);
        if (build !== null) marks.set(s, build);
      }
      for (const [s, b] of builds.pending(day)) marks.set(s, b);
      return { day, marks };
    }),
  );
}
