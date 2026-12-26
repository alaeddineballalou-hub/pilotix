// Doctor (control room, Pilotix staff): the health of the server that runs every shop.
//   - the machine: processor, memory, disk
//   - the database: answer time, size, connections, queries stuck
//   - Redis and the background jobs (courier sync, Dellal, landing pages…): late, failing
//   - the code: every error / warning the server writes is kept here (24 h, grouped), so a repeating bug shows; and
//     30 days per group (S-15d): first and last seen, how many times, people and shops, the version that was live
//   - the shops: one that received orders every day and suddenly none (its website link may be broken)
//   - the settings: e-mail, public address, production mode
// What it keeps lives in memory and is written to Redis every minute and when the server stops (keepDoctor below), so
// an update or a restart keeps the last 24 h of errors and the jobs' last runs (ledger S-15a).
import { ConsoleLogger } from '@nestjs/common';
import { billDoctorItem, browserSampleOk, dbWeek, DoctorAction, DoctorBreaker, DoctorError, DoctorErrorGroup, DoctorErrorSample, DoctorFailedJob, DoctorQueue, STEP_LEN, STEPS_MAX, DoctorMuted, DoctorItem, DoctorJob, DoctorLine, doctorScore, doctorSort, ServerDoctorReport } from '@pilotix/shared';
import IORedis from 'ioredis';
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import { maskPersonal, onBreaker, lateItem, readBill, reconcileItem, type BreakerEvent, type ProcessRole } from '@pilotix/core';
import { config } from './config';
import type { CoreService } from './core.service';
import { turnstileStatus } from './turnstile';
import { appBuildReport } from './appbuilds';
import { apiDayOf, apiDays, currentRequestId, currentRequestWho } from './apistats';
import { cacheReport } from './cachestats';
import { changeFreePlace, copyId, freePlace, holdPlace, leaseKey, movePlace, myTurnToTell, placeKey, readPlaces, readSolved, savePlace, takePlace, tellSolved, type Solved } from './doctorcopies';
import { newerWatch, readSamples, robotReport, type Sample as WatchSample, watchCopy, watchFrom, watchItems, watchState } from './watchers';
import { listCuts } from './cuts';
import { shieldGate, shieldItem } from './shields';
import { readTrapRows, trapItem } from './trap';
import { examItem } from './securityexam';
import { keyChangeItem, keyChangeState } from './keychange';
import { readLateCheck, readReconcile } from './reconcile';

const MIN = 60_000;
const H = 60 * MIN;
const D = 24 * H;

/** The background jobs and how often each one should run (jobs.ts). */
export const JOB_EVERY: Record<string, number> = {
  'courier-sync': 30 * MIN,
  'sheets-sync': 2 * MIN,
  'notify-run': MIN,
  'auto-run': MIN,
  'landing-run': MIN,
  'cm-plan': MIN,
  'cm-sweep': 3 * MIN,
  'leads-catchup': 10 * MIN,
  'campaigns-run': MIN,
  'catalog-run': 10 * MIN,
  'ready-sync': 10 * MIN,
  'ads-pilot': 15 * MIN,
  'dellal-catchup': 3 * MIN,
  'dellal-followups': 15 * MIN,
  'spy-scan': H,
  'spy-videos': 30 * MIN,
  'meta-sync': D,
  'platform-reminders': D,
  'courier-watch': D,
  reconcile: D,
  'turnstile-sync': 30 * MIN,
  'offsite-backup': 30 * MIN,
  'pilot-ai-night': D,
  'pay-plan-alert': D,
  'doctor-watch': 10 * MIN,
  'noanswer-sweep': 10 * MIN,
};

interface Seen {
  level: 'error' | 'warn';
  source: string;
  shop: string | null;
  message: string;
  times: number[];
}

interface JobSeen {
  runs: number;
  fails: number;
  lastOkAt: number | null;
  lastErrorAt: number | null;
  lastError: string | null;
}

/** One delivery company of one shop, as the courier sync saw it (S-15c). */
export interface CourierSeen {
  /** its last sync with no error (null: none since it was first seen) */
  lastOkAt: number | null;
  firstSeenAt: number;
  /** the last courier-sync run that looked at it (its shop's call failed: looked at, not good) */
  lastSeenAt: number;
  lastError: string | null;
}

/** S-11d: a background job that failed, kept KEEP_FAILED days (`job|shop|error`: the same failure is one line). */
export interface FailedSeen {
  name: string;
  shop: string | null;
  why: string;
  tries: number;
  count: number;
  firstAt: number;
  lastAt: number;
  /** its next good run (a timer job only) */
  okAt: number | null;
}

/** S-14b: one outside service whose calls were stopped (core breaker.ts). */
export interface BreakerSeen {
  /** stops per Algiers day (a test call that fails goes on with the same stop: counted once on each day it lasts) */
  days: Record<string, number>;
  lastOpenAt: number;
  /** when its next try is, while stopped (null: calls go on) */
  openUntil: number | null;
  okAt: number | null;
}

/** What is written to Redis: the error groups with their times, and each job's last runs. */
export interface DoctorSnapshot {
  v: 1;
  at: number;
  seen: Seen[];
  jobs: [string, JobSeen][];
  /** S-15c (absent in a copy written before): failed runs per Algiers day and job */
  fails?: [string, [string, number][]][];
  /** S-15c: failures in a row, per job (`job`) or per job and shop (`job|shop`) */
  streaks?: [string, number][];
  /** S-15c: each shop's delivery companies (`shop|company`) */
  couriers?: [string, CourierSeen][];
  /** S-11d (absent in a copy written before): the failed jobs of the last 7 days */
  failed?: FailedSeen[];
  /** S-14b (absent in a copy written before): the outside services stopped in the last 7 days */
  breakers?: [string, BreakerSeen][];
  /** S-15d (absent in a copy written before): the error groups of the last 30 days */
  history?: [string, Hist][];
  /** S-15d: each version the server ran, and when it first started it */
  versions?: [string, number][];
  /** S-11b (absent in a copy written before): when the process that wrote it started, and its last « Résolu » on the jobs */
  startedAt?: number;
  jobsSince?: number;
}

/** S-15d: one error group over 30 days (all shops together; the shops and people are counted inside). */
export interface Hist {
  level: 'error' | 'warn';
  source: string;
  message: string;
  firstAt: number;
  lastAt: number;
  count: number;
  /** the version that was live the first and the last time it was seen (the deploy's sha) */
  firstVersion: string;
  lastVersion: string;
  /** the shops' slugs (at most HIST_SHOPS) */
  shops: string[];
  /** short fingerprints of « shop id : person id » (apistats.ts › noteRequestWho; at most HIST_PEOPLE) */
  people: string[];
  /** « Résolu » pressed at that time (null: not since it came back, or never) */
  resolvedAt: number | null;
  /** seen again after « Résolu »: when (null: not) */
  backAt: number | null;
  /** S-15e: a browser error: where it happened the last time and the steps before it (absent: a server error) */
  sample?: Sample;
}

/** S-15e: the sample as kept (its time in ms). */
export type Sample = Omit<DoctorErrorSample, 'at'> & { at: number };
/** S-15e: what a screen tells about its error (api.ts › clientReport); the time is the server's. */
export type SampleIn = Omit<DoctorErrorSample, 'at'>;

/** S-15e: a sample made safe to keep: steps and role masked (phones, e-mails) and cut short, or null if malformed. */
function cleanSample(x: unknown, at: number): Sample | null {
  if (!browserSampleOk(x)) return null;
  return {
    page: x.page.slice(0, 40),
    device: x.device,
    copy: x.copy,
    role: maskPersonal(x.role).slice(0, 60),
    steps: x.steps.map((t) => maskPersonal(t).slice(0, STEP_LEN)).slice(-STEPS_MAX),
    ...(x.site ? { site: x.site } : {}),
    at,
  };
}

/** S-15d: the error groups are kept 30 days. */
export const HIST_DAYS = 30;
const MAX_HIST = 300;
const HIST_SHOPS = 50;
const HIST_PEOPLE = 50;
const MAX_VERSIONS = 60;

/** The version live on this server: the deploy's sha (deploy/install.sh › APP_VERSION), else the package's. */
export const liveVersion = () => (process.env.APP_VERSION || process.env.GIT_SHA || process.env.npm_package_version || '3.0.0').slice(0, 40);
/** A git sha (short or full): only such a version can make errors « new » (S-15d review). */
const isSha = (v: string) => /^[0-9a-f]{7,40}$/.test(v);
/** Like the 24 h groups (keyOf): numbers blurred, the first 160 characters, but all shops together. */
const histKeyOf = (level: string, source: string, message: string) => `${level}|${source}|${message.replace(/\d+/g, '#').slice(0, 160)}`;
/** S-05b: a group's name between two processes (never its text). */
const shortKey = (h: { level: string; source: string; message: string }) => createHash('sha1').update(histKeyOf(h.level, h.source, h.message)).digest('hex').slice(0, 16);

/** The failed runs counted per day are kept 8 days (today and the week before). */
const FAIL_DAYS = 8;
const MAX_STREAKS = 2000;
const MAX_COURIERS = 3000;
/** S-11d: failed jobs kept this long (like the webhooks' own failed jobs in Redis), this many lines at most */
const KEEP_FAILED = 7 * D;
const MAX_FAILED = 300;

/** S-14b: the stops of an outside service are kept this many days (today included), this many services at most */
const BREAKER_DAYS = 7;
const MAX_BREAKERS = 100;
/** S-14b: nobody called it for this long after its stop: the breaker forgets it too (breaker.ts › FORGET_MS) */
const BREAKER_QUIET = H;
const hostOk = (s: string) => /^[a-z0-9.:[\]_-]{1,120}$/i.test(s);

const MAX_GROUPS = 400;
const MAX_TIMES = 500;
const keyOf = (s: Pick<Seen, 'level' | 'source' | 'shop' | 'message'>) => `${s.level}|${s.source}|${s.shop ?? ''}|${s.message.replace(/\d+/g, '#').slice(0, 160)}`;
/** S-11d: the same job, the same shop, the same error (its numbers left out) = one line. */
const failedKey = (f: Pick<FailedSeen, 'name' | 'shop' | 'why'>) => `${f.name}|${f.shop ?? ''}|${f.why.replace(/\d+/g, '#').slice(0, 160)}`;
const numOrNull = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const isJobName = (s: string) => /^[a-z][a-z0-9-]{0,39}$/.test(s);
/** A shop's slug as the jobs write it (`[slug]`); anything else is not kept. */
const shopOk = (s: string) => /^[a-z0-9-]{1,60}$/i.test(s);

/** S-15c thresholds (starting numbers; D17: failed jobs > 20 a day or 3 in a row, courier sync > 60 min). */
export const JOB_HEALTH = {
  /** waiting jobs (ready to run, not started): warn / red */
  backlogWarn: 30,
  backlogBad: 100,
  /** the oldest waiting job has waited this long (ms): warn / red */
  waitWarn: 5 * MIN,
  waitBad: 15 * MIN,
  /** failed runs today (Algiers): warn above / red above (D17) */
  failsWarn: 5,
  failsBad: 20,
  /** the same job (or the same job for one shop) failed this many times in a row: red (D17) */
  streakBad: 3,
  /** a shop's delivery company with no good sync for this long (ms): warn / red above (D17: 60 min) */
  courierWarn: 30 * MIN,
  courierBad: 60 * MIN,
} as const;

/** S-11d: a received message's work, given up (hookqueue.ts): `incoming` → `hook-incoming`, `adIssues` → `hook-ad-issues`. */
export const hookJobName = (kind: string) => `hook-${kind.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}`;

/** The queue's numbers the Doctor reads (jobs.ts gives them; null: no Redis or not read). */
export interface JobBacklog {
  waiting: number;
  active: number;
  delayed: number;
  /** how long the oldest waiting job has waited (ms; null: none waiting) */
  oldestWaitMs: number | null;
}
/** S-11d: the queues of the received messages (hookqueue.ts gives them; null: no Redis). */
let hookProbe: (() => Promise<DoctorQueue[]>) | null = null;
export function setHookProbe(fn: (() => Promise<DoctorQueue[]>) | null) {
  hookProbe = fn;
}
/** R-02: the e-mails' queue (mailqueue.ts gives it; null: no Redis). */
let mailProbe: (() => Promise<DoctorQueue>) | null = null;
export function setMailProbe(fn: (() => Promise<DoctorQueue>) | null) {
  mailProbe = fn;
}
let backlogProbe: (() => Promise<JobBacklog>) | null = null;
/** jobs.ts: how the Doctor reads the queue (null: no queue). */
export function setBacklogProbe(fn: (() => Promise<JobBacklog>) | null) {
  backlogProbe = fn;
}

/** Every queue's numbers now (backlog null: no Redis, or not read). */
export async function readQueues(): Promise<{ backlog: JobBacklog | null; hooks: DoctorQueue[] }> {
  const [backlog, hooks, mails] = await Promise.all([backlogProbe ? backlogProbe().catch(() => null) : null, hookProbe ? hookProbe().catch(() => []) : [], mailProbe ? mailProbe().catch(() => null) : null]);
  return { backlog, hooks: mails ? [...hooks, mails] : hooks };
}

export class DoctorState {
  readonly startedAt: number;
  private seen = new Map<string, Seen>();
  private jobs = new Map<string, JobSeen>();
  /** S-15c: failed runs per Algiers day and job (a whole run, or one shop's run inside it) */
  private failDays = new Map<string, Map<string, number>>();
  /** S-15c: failures in a row, `job` (whole runs) or `job|shop` (one shop's runs); a good run puts it back to 0 */
  private streaks = new Map<string, number>();
  /** S-15c: each shop's delivery companies, `shop|company` */
  private couriers = new Map<string, CourierSeen>();
  /** S-11d: the failed jobs of the last 7 days */
  private failedJobs = new Map<string, FailedSeen>();
  /** S-14b: the outside services stopped in the last 7 days, by address */
  private breakers = new Map<string, BreakerSeen>();
  /** Goes up with every change: the keeper writes only when it moved. */
  changes = 0;
  /** S-11b: in the website's combined view, the worker's last watch (robot, outside, data checks) as its copy says */
  peerWatch: unknown = null;
  /** S-05c: the last watch of each other copy of the website (« Lancer les tests » pressed there) */
  siteWatches: unknown[] = [];
  /** S-15d: the error groups of the last 30 days */
  private history = new Map<string, Hist>();
  /** S-15d: each version the server ran → when it first started it */
  private versions = new Map<string, number>();
  /** S-15d: the version live now (a test may give another one) */
  readonly version: string;

  /** `from`: S-11b's combined view takes the start and the last « Résolu » on the jobs of the process that runs them. */
  constructor(version = liveVersion(), from: { startedAt?: number; jobsSince?: number } = {}) {
    this.version = version;
    this.startedAt = from.startedAt ?? Date.now();
    this.jobsSince = from.jobsSince ?? this.startedAt;
    this.versions.set(version, this.startedAt);
  }

  /** S-15d: one more time for the group of this line (all shops together). */
  private remember(level: 'error' | 'warn', source: string, shop: string | null, text: string, now: number, sample?: SampleIn) {
    const who = currentRequestWho();
    const sh = shop ?? (who.shop && shopOk(who.shop) ? who.shop : null);
    const hk = histKeyOf(level, source, text);
    let h = this.history.get(hk);
    if (!h) {
      if (this.history.size >= MAX_HIST) this.pruneHistory(now, true);
      h = { level, source, message: text, firstAt: now, lastAt: now, count: 0, firstVersion: this.version, lastVersion: this.version, shops: [], people: [], resolvedAt: null, backAt: null };
      this.history.set(hk, h);
    }
    h.message = text;
    h.lastAt = now;
    h.lastVersion = this.version;
    h.count++;
    if (sh && !h.shops.includes(sh) && h.shops.length < HIST_SHOPS) h.shops.push(sh);
    if (who.who && !h.people.includes(who.who) && h.people.length < HIST_PEOPLE) h.people.push(who.who);
    // S-15e: a browser error keeps where it happened the last time and the steps before it
    const smp = sample ? cleanSample(sample, now) : null;
    if (smp) h.sample = smp;
    // seen again after « Résolu »: it came back
    if (h.resolvedAt !== null && now >= h.resolvedAt) {
      h.resolvedAt = null;
      h.backAt = now;
    }
  }

  /** S-15d: forget the groups not seen for 30 days (and, when full, the 50 seen longest ago). */
  private pruneHistory(now: number, full = false) {
    for (const [k, h] of this.history) if (now - h.lastAt >= HIST_DAYS * D) this.history.delete(k);
    if (full && this.history.size >= MAX_HIST) {
      const old = [...this.history.entries()].sort((a, b) => a[1].lastAt - b[1].lastAt).slice(0, 50);
      for (const [k] of old) this.history.delete(k);
    }
  }

  /**
   * S-15d: another version ran before this one (with only one version known, nothing is « new since the update »).
   * Only a git sha counts (deploy/install.sh bakes it into the image): a server started without it (« 3.0.0 », a test
   * copy) never makes the errors « new » (S-15d review). Known limit: after going back to an older version (A → B → A),
   * A's first start is the older one, so its errors are not « new » again.
   */
  private hadEarlierVersion(): boolean {
    if (!isSha(this.version)) return false;
    const mine = this.versions.get(this.version) ?? this.startedAt;
    for (const [v, at] of this.versions) if (v !== this.version && isSha(v) && at < mine) return true;
    return false;
  }

  /** S-15d: first seen in the version live now, after another version ran, never « Résolu ». */
  private isNew(h: Hist): boolean {
    return h.firstVersion === this.version && h.resolvedAt === null && h.backAt === null && this.hadEarlierVersion();
  }

  /** S-15d: the error groups of the last 30 days: the new and the come-back ones first, then the latest. */
  history30(now = Date.now()): DoctorErrorGroup[] {
    this.pruneHistory(now);
    const iso = (t: number) => new Date(t).toISOString();
    return [...this.history.values()]
      .map((h) => ({
        level: h.level,
        source: h.source,
        message: h.message,
        firstAt: iso(h.firstAt),
        lastAt: iso(h.lastAt),
        count: h.count,
        people: h.people.length,
        shops: h.shops.length,
        shopList: h.shops.slice(0, 5),
        firstVersion: h.firstVersion,
        lastVersion: h.lastVersion,
        isNew: this.isNew(h),
        cameBack: h.backAt !== null,
        ...(h.sample ? { sample: { ...h.sample, steps: [...h.sample.steps], at: iso(h.sample.at) } } : {}),
      }))
      .sort((a, b) => Number(b.isNew || b.cameBack) - Number(a.isNew || a.cameBack) || (a.level === b.level ? 0 : a.level === 'error' ? -1 : 1) || b.lastAt.localeCompare(a.lastAt));
  }

  /**
   * S-15d: the alert « new errors since the update / came back after Résolu » (errors only, not warnings): red while
   * one of them appeared (or came back) in the last 24 h, so it goes out by e-mail and WhatsApp (P0-07, at most every
   * 6 h); after that amber, still listed, no more messages (S-15d review: no alert for days for one error).
   */
  newErrorsItem(now = Date.now()): DoctorItem {
    const hs = [...this.history.values()].filter((h) => h.level === 'error' && now - h.lastAt < HIST_DAYS * D);
    const fresh = hs.filter((h) => this.isNew(h));
    const back = hs.filter((h) => h.backAt !== null);
    const recent = fresh.some((h) => now - h.firstAt < D) || back.some((h) => now - (h.backAt as number) < D);
    const list: DoctorLine[] = [...fresh, ...back].slice(0, 5).map((h) => ({ label: `${this.isNew(h) ? 'Nouvelle' : 'Revenue après Résolu'} · ${h.message.slice(0, 90)}`, n: h.count, unit: 'n' as const }));
    return {
      id: 'errorsNew',
      level: recent ? 'bad' : fresh.length || back.length ? 'warn' : 'ok',
      area: 'code',
      params: { fresh: fresh.length, back: back.length, version: this.version.slice(0, 12) },
      ...(list.length ? { list } : {}),
    };
  }

  /** S-15d: « Résolu » on the alert errorsNew: only the new and come-back errors (the others are left as they are). */
  resolveNewErrors(now = Date.now(), keys?: string[]) {
    const named = keys && new Set(keys);
    this.resolveHistory((h) => (named ? named.has(shortKey(h)) : this.newOrBack(h)), now);
  }
  private newOrBack(h: Hist) {
    return h.level === 'error' && (this.isNew(h) || h.backAt !== null);
  }
  /** S-05b: the groups the alert shows. One copy alone may not know that a group is new, or came back: it is told which. */
  newErrorKeys(): string[] {
    return [...this.history.values()].filter((h) => this.newOrBack(h)).map(shortKey);
  }

  /** S-15d: « Résolu »: they are no longer new; seen again, they come back. */
  resolveHistory(match?: (h: Hist) => boolean, now = Date.now()) {
    for (const h of this.history.values())
      if (!match || match(h)) {
        h.resolvedAt = now;
        h.backAt = null;
      }
    this.changes++;
  }

  /** One line the server wrote (error / warning). Numbers are blurred so the same bug groups together. */
  record(level: 'error' | 'warn', source: string, raw: unknown, sample?: SampleIn) {
    let text = raw instanceof Error ? raw.message : typeof raw === 'string' ? raw : JSON.stringify(raw);
    if (!text) return;
    text = maskPersonal(text);
    let shop: string | null = null;
    const m = /^\[([a-z0-9-]{1,60})\]\s*/i.exec(text);
    if (m) {
      shop = m[1];
      text = text.slice(m[0].length);
    }
    text = text.slice(0, 400);
    const key = keyOf({ level, source, shop, message: text });
    const now = Date.now();
    let s = this.seen.get(key);
    if (!s) {
      if (this.seen.size >= MAX_GROUPS) this.prune(now, true);
      s = { level, source, shop, message: text, times: [] };
      this.seen.set(key, s);
    }
    s.message = text;
    s.times.push(now);
    if (s.times.length > MAX_TIMES) s.times.splice(0, s.times.length - MAX_TIMES);
    this.remember(level, source, shop, text, now, sample);
    this.changes++;
  }

  /** Everything kept, to be written down (the last 24 h only). */
  snapshot(now = Date.now()): DoctorSnapshot {
    this.prune(now);
    this.pruneFails(now);
    this.pruneHistory(now);
    return {
      v: 1,
      at: now,
      seen: [...this.seen.values()].map((s) => ({ ...s, times: [...s.times] })),
      jobs: [...this.jobs.entries()].map(([k, j]) => [k, { ...j }]),
      fails: [...this.failDays.entries()].map(([d, m]) => [d, [...m.entries()]]),
      streaks: [...this.streaks.entries()],
      couriers: [...this.couriers.entries()].map(([k, c]) => [k, { ...c }]),
      failed: this.failedList(now).map((f) => ({ ...f })),
      breakers: this.pruneBreakers(now).map(([k, b]) => [k, { ...b, days: { ...b.days } }]),
      history: [...this.history.entries()].map(([k, h]) => [k, { ...h, shops: [...h.shops], people: [...h.people], ...(h.sample ? { sample: { ...h.sample, steps: [...h.sample.steps] } } : {}) }]),
      versions: [...this.versions.entries()],
      startedAt: this.startedAt,
      jobsSince: this.jobsSince,
    };
  }

  /**
   * What was written down before a restart, read back. What happened since the start is kept too: an error group seen
   * on both sides counts both, a job takes its newest run. Anything malformed or older than 24 h is left out, and the
   * same limits as in memory apply (400 groups, 500 times each).
   */
  restore(snap: unknown, now = Date.now()) {
    const s = snap as Partial<DoctorSnapshot> | null;
    if (!s || s.v !== 1) return;
    for (const g of Array.isArray(s.seen) ? s.seen : []) {
      if (!g || (g.level !== 'error' && g.level !== 'warn') || typeof g.source !== 'string' || typeof g.message !== 'string' || !Array.isArray(g.times)) continue;
      const shop = typeof g.shop === 'string' ? g.shop : null;
      const message = g.message.slice(0, 400);
      const times = g.times.filter((t): t is number => typeof t === 'number' && Number.isFinite(t) && t <= now && now - t < D);
      if (!times.length) continue;
      const key = keyOf({ level: g.level, source: g.source, shop, message });
      const cur = this.seen.get(key);
      if (cur) {
        cur.times = [...times, ...cur.times].sort((a, b) => a - b).slice(-MAX_TIMES);
      } else {
        if (this.seen.size >= MAX_GROUPS) this.prune(now, true);
        if (this.seen.size >= MAX_GROUPS) continue;
        this.seen.set(key, { level: g.level, source: g.source, shop, message, times: times.sort((a, b) => a - b).slice(-MAX_TIMES) });
      }
    }
    for (const e of Array.isArray(s.jobs) ? s.jobs : []) {
      if (!Array.isArray(e) || typeof e[0] !== 'string' || !JOB_EVERY[e[0]] || !e[1] || typeof e[1] !== 'object') continue;
      const o = e[1] as Partial<JobSeen>;
      const old: JobSeen = {
        runs: Math.max(0, Math.floor(numOrNull(o.runs) ?? 0)),
        fails: Math.max(0, Math.floor(numOrNull(o.fails) ?? 0)),
        lastOkAt: numOrNull(o.lastOkAt),
        lastErrorAt: numOrNull(o.lastErrorAt),
        lastError: typeof o.lastError === 'string' ? o.lastError.slice(0, 300) : null,
      };
      const cur = this.jobs.get(e[0]);
      if (!cur) {
        this.jobs.set(e[0], old);
        continue;
      }
      // the runs since the start are newer than the saved ones: they win where both have a time
      cur.runs += old.runs;
      cur.fails += old.fails;
      cur.lastOkAt = cur.lastOkAt ?? old.lastOkAt;
      if (cur.lastErrorAt === null && old.lastErrorAt !== null) {
        cur.lastErrorAt = old.lastErrorAt;
        cur.lastError = old.lastError;
      }
    }
    // S-15c: the failed runs of the days kept add up; a streak or a company seen since the start is newer and wins
    const today = apiDayOf(now);
    const oldest = apiDayOf(now - (FAIL_DAYS - 1) * D);
    for (const e of Array.isArray(s.fails) ? s.fails : []) {
      if (!Array.isArray(e) || typeof e[0] !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(e[0]) || e[0] > today || e[0] < oldest || !Array.isArray(e[1])) continue;
      const m = this.failDays.get(e[0]) ?? new Map<string, number>();
      for (const p of e[1]) {
        if (!Array.isArray(p) || typeof p[0] !== 'string' || !isJobName(p[0])) continue;
        const n = Math.max(0, Math.floor(numOrNull(p[1]) ?? 0));
        if (n) m.set(p[0], (m.get(p[0]) ?? 0) + n);
      }
      if (m.size) this.failDays.set(e[0], m);
    }
    for (const e of Array.isArray(s.streaks) ? s.streaks : []) {
      if (!Array.isArray(e) || typeof e[0] !== 'string' || this.streaks.has(e[0]) || this.streaks.size >= MAX_STREAKS) continue;
      if (!isJobName(e[0].split('|')[0])) continue;
      const n = Math.max(0, Math.floor(numOrNull(e[1]) ?? 0));
      if (n) this.streaks.set(e[0].slice(0, 120), n);
    }
    for (const e of Array.isArray(s.couriers) ? s.couriers : []) {
      if (!Array.isArray(e) || typeof e[0] !== 'string' || !e[0].includes('|') || this.couriers.has(e[0]) || this.couriers.size >= MAX_COURIERS) continue;
      const o = (e[1] ?? {}) as Partial<CourierSeen>;
      const firstSeenAt = numOrNull(o.firstSeenAt);
      const lastSeenAt = numOrNull(o.lastSeenAt);
      if (firstSeenAt === null || lastSeenAt === null || now - lastSeenAt >= D) continue;
      this.couriers.set(e[0].slice(0, 200), { firstSeenAt, lastSeenAt, lastOkAt: numOrNull(o.lastOkAt), lastError: typeof o.lastError === 'string' ? o.lastError.slice(0, 200) : null });
    }
    // S-11d: the same failure on both sides is one line: its times add up, the newest one speaks
    for (const e of Array.isArray(s.failed) ? s.failed : []) {
      if (!e || typeof e !== 'object' || typeof e.name !== 'string' || !isJobName(e.name) || typeof e.why !== 'string') continue;
      const shop = typeof e.shop === 'string' && shopOk(e.shop) ? e.shop : null;
      const firstAt = numOrNull(e.firstAt);
      const lastAt = numOrNull(e.lastAt);
      if (firstAt === null || lastAt === null || lastAt > now || now - lastAt >= KEEP_FAILED) continue;
      const old: FailedSeen = { name: e.name, shop, why: maskPersonal(e.why).slice(0, 300), tries: Math.max(1, Math.floor(numOrNull(e.tries) ?? 1)), count: Math.max(1, Math.floor(numOrNull(e.count) ?? 1)), firstAt: Math.min(firstAt, lastAt), lastAt, okAt: numOrNull(e.okAt) };
      const key = failedKey(old);
      const cur = this.failedJobs.get(key);
      if (!cur) {
        this.failedJobs.set(key, old);
        continue;
      }
      const last = cur.lastAt >= old.lastAt ? cur : old;
      const okAt = Math.max(cur.okAt ?? 0, old.okAt ?? 0);
      this.failedJobs.set(key, { ...last, count: cur.count + old.count, firstAt: Math.min(cur.firstAt, old.firstAt), okAt: okAt > last.lastAt ? okAt : null });
    }
    this.pruneFailed(now);
    // S-14b: the stops of both sides add up; stopped on one side = stopped
    for (const e of Array.isArray(s.breakers) ? s.breakers : []) {
      if (!Array.isArray(e) || typeof e[0] !== 'string' || !hostOk(e[0]) || !e[1] || typeof e[1] !== 'object') continue;
      const o = e[1] as Partial<BreakerSeen>;
      const lastOpenAt = numOrNull(o.lastOpenAt);
      if (lastOpenAt === null || lastOpenAt > now) continue;
      const cur = this.breakers.get(e[0]);
      const days: Record<string, number> = { ...cur?.days };
      for (const [d, v] of Object.entries(o.days && typeof o.days === 'object' ? o.days : {})) {
        const n = Math.max(0, Math.floor(numOrNull(v) ?? 0));
        if (/^\d{4}-\d{2}-\d{2}$/.test(d) && d <= today && n) days[d] = (days[d] ?? 0) + n;
      }
      const max = (a: number | null | undefined, b: number | null) => Math.max(a ?? 0, b ?? 0) || null;
      const soon = (t: number | null) => (t !== null && t - now < H ? t : null);
      this.breakers.set(e[0], { days, lastOpenAt: Math.max(cur?.lastOpenAt ?? 0, lastOpenAt), openUntil: max(cur?.openUntil, soon(numOrNull(o.openUntil))), okAt: max(cur?.okAt, numOrNull(o.okAt)) });
    }
    this.pruneBreakers(now);
    // S-15d: the versions run before (the oldest start of each wins), then the 30-day error groups
    for (const e of Array.isArray(s.versions) ? s.versions : []) {
      if (!Array.isArray(e) || typeof e[0] !== 'string' || !e[0] || e[0].length > 40) continue;
      const at = numOrNull(e[1]);
      if (at === null || at > now) continue;
      const cur = this.versions.get(e[0]);
      if (cur === undefined ? this.versions.size < MAX_VERSIONS : at < cur) this.versions.set(e[0], at);
    }
    const strs = (v: unknown, max: number, ok: (x: string) => boolean) => (Array.isArray(v) ? [...new Set(v.filter((x): x is string => typeof x === 'string' && ok(x)))].slice(0, max) : []);
    for (const e of Array.isArray(s.history) ? s.history : []) {
      if (!Array.isArray(e) || !e[1] || typeof e[1] !== 'object') continue;
      const o = e[1] as Partial<Hist>;
      if ((o.level !== 'error' && o.level !== 'warn') || typeof o.source !== 'string' || typeof o.message !== 'string') continue;
      const firstAt = numOrNull(o.firstAt);
      const lastAt = numOrNull(o.lastAt);
      if (firstAt === null || lastAt === null || lastAt > now || now - lastAt >= HIST_DAYS * D) continue;
      const old: Hist = {
        level: o.level,
        source: o.source.slice(0, 120),
        message: o.message.slice(0, 400),
        firstAt: Math.min(firstAt, lastAt),
        lastAt,
        count: Math.max(1, Math.floor(numOrNull(o.count) ?? 1)),
        firstVersion: typeof o.firstVersion === 'string' ? o.firstVersion.slice(0, 40) : '',
        lastVersion: typeof o.lastVersion === 'string' ? o.lastVersion.slice(0, 40) : '',
        shops: strs(o.shops, HIST_SHOPS, shopOk),
        people: strs(o.people, HIST_PEOPLE, (x) => /^[0-9a-f]{12}$/.test(x)),
        resolvedAt: numOrNull(o.resolvedAt),
        backAt: numOrNull(o.backAt),
      };
      // S-15e: the sample read back like a new one (malformed: left out, the group kept)
      const saved = o.sample as Partial<Sample> | undefined;
      const sat = numOrNull(saved?.at);
      const smp = saved && sat !== null && sat <= now ? cleanSample(saved, sat) : null;
      if (smp) old.sample = smp;
      const key = histKeyOf(old.level, old.source, old.message);
      const cur = this.history.get(key);
      if (!cur) {
        if (this.history.size >= MAX_HIST) this.pruneHistory(now, true);
        if (this.history.size >= MAX_HIST) continue;
        this.history.set(key, old);
        continue;
      }
      // seen on both sides (before the restart, or by another process): one group, the older first time, both counts,
      // the newest line
      if (old.firstAt <= cur.firstAt) cur.firstVersion = old.firstVersion || cur.firstVersion;
      cur.firstAt = Math.min(cur.firstAt, old.firstAt);
      const oldLast = old.lastAt;
      const curLast = cur.lastAt;
      if (oldLast > curLast) Object.assign(cur, { lastAt: oldLast, lastVersion: old.lastVersion || cur.lastVersion, message: old.message });
      cur.count += old.count;
      for (const x of old.shops) if (!cur.shops.includes(x) && cur.shops.length < HIST_SHOPS) cur.shops.push(x);
      for (const x of old.people) if (!cur.people.includes(x) && cur.people.length < HIST_PEOPLE) cur.people.push(x);
      if (old.sample && (!cur.sample || cur.sample.at < old.sample.at)) cur.sample = old.sample;
      // « Résolu » on both: solved. On one only: solved too, unless the other side saw it since: it came back (S-05b:
      // either side may be the newer one)
      if (cur.resolvedAt !== null && old.resolvedAt !== null) cur.resolvedAt = Math.max(cur.resolvedAt, old.resolvedAt);
      else if (cur.resolvedAt === null && old.resolvedAt === null) cur.backAt = Math.max(cur.backAt ?? 0, old.backAt ?? 0) || null;
      else {
        const solved = (cur.resolvedAt ?? old.resolvedAt) as number;
        const [back, last] = cur.resolvedAt === null ? [cur.backAt, curLast] : [old.backAt, oldLast];
        cur.backAt = back !== null && back >= solved ? back : last >= solved ? last : null;
        cur.resolvedAt = cur.backAt === null ? solved : null;
      }
    }
    this.changes++;
  }

  /**
   * S-05b: take out what a saved copy holds: another process has those lines now, only what came after stays here.
   * (The jobs' lines stay: a website runs none.)
   */
  forget(snap: DoctorSnapshot) {
    for (const g of snap.seen) {
      const cur = this.seen.get(keyOf(g));
      if (!cur) continue;
      const had = [...g.times];
      cur.times = cur.times.filter((t) => {
        const i = had.indexOf(t);
        if (i >= 0) had.splice(i, 1);
        return i < 0;
      });
      if (!cur.times.length) this.seen.delete(keyOf(g));
    }
    for (const [, h] of snap.history ?? []) {
      const cur = this.history.get(histKeyOf(h.level, h.source, h.message));
      if (cur && (cur.count -= h.count) <= 0) this.history.delete(histKeyOf(h.level, h.source, h.message));
    }
    for (const [day, l] of snap.fails ?? []) {
      const m = this.failDays.get(day);
      for (const [job, n] of m ? l : []) {
        const left = (m!.get(job) ?? 0) - n;
        if (left > 0) m!.set(job, left);
        else m!.delete(job);
      }
    }
    for (const f of snap.failed ?? []) {
      const cur = this.failedJobs.get(failedKey(f));
      if (cur && (cur.count -= f.count) <= 0) this.failedJobs.delete(failedKey(f));
    }
    for (const [host, b] of snap.breakers ?? []) {
      const cur = this.breakers.get(host);
      if (!cur) continue;
      for (const [day, n] of Object.entries(b.days)) if ((cur.days[day] = (cur.days[day] ?? 0) - n) <= 0) delete cur.days[day];
      if (!Object.keys(cur.days).length) this.breakers.delete(host);
    }
    this.changes++;
  }

  /** Forget what is older than 24 h (and, when full, the oldest groups). */
  private prune(now: number, full = false) {
    for (const [k, s] of this.seen) {
      s.times = s.times.filter((t) => now - t < D);
      if (!s.times.length) this.seen.delete(k);
    }
    if (full && this.seen.size >= MAX_GROUPS) {
      const old = [...this.seen.entries()].sort((a, b) => a[1].times[a[1].times.length - 1] - b[1].times[b[1].times.length - 1]).slice(0, 100);
      for (const [k] of old) this.seen.delete(k);
    }
  }

  errors(now = Date.now()): DoctorError[] {
    this.prune(now);
    return [...this.seen.values()]
      .map((s) => ({ at: new Date(s.times[s.times.length - 1]).toISOString(), level: s.level, source: s.source, shop: s.shop, message: s.message, count: s.times.length }))
      .sort((a, b) => (a.level === b.level ? b.at.localeCompare(a.at) : a.level === 'error' ? -1 : 1));
  }

  /** How many lines of that level in the last `ms` (and not before `from`, e.g. this run's start). */
  inLast(ms: number, level: 'error' | 'warn', now = Date.now(), from = 0) {
    let n = 0;
    for (const s of this.seen.values()) if (s.level === level) n += s.times.filter((t) => now - t < ms && t >= from).length;
    return n;
  }

  /** « Résolu » on the errors: forget what was written (all of it, or the lines that match). */
  clear(match?: (s: { level: 'error' | 'warn'; source: string; shop: string | null; message: string }) => boolean, now = Date.now()) {
    for (const [k, s] of this.seen) if (!match || match(s)) this.seen.delete(k);
    // S-15d: the 30-day groups stay (their counts are the history), marked « Résolu »: seen again, they came back
    // (a group holds all shops: the matcher sees its first shop; today's matchers read only the source or match all)
    this.resolveHistory(match ? (h) => match({ level: h.level, source: h.source, shop: h.shops[0] ?? null, message: h.message }) : undefined, now);
    this.changes++;
  }

  /** « Résolu » on the jobs: start counting again from now (each job waits for its next run). */
  resetJobs() {
    this.jobs.clear();
    // the failures in a row start again too; the failed runs of each day stay (they are the day's count)
    this.streaks.clear();
    this.jobsSince = Date.now();
    this.changes++;
  }
  private jobsSince: number;

  /** `ran`: false when the run did no work itself (S-11d: an earlier failure is then not said to be over). */
  job(name: string, ok: boolean, error?: string, now = Date.now(), ran = true) {
    const j = this.jobs.get(name) ?? { runs: 0, fails: 0, lastOkAt: null, lastErrorAt: null, lastError: null };
    j.runs++;
    if (ok) j.lastOkAt = now;
    else {
      j.fails++;
      j.lastErrorAt = now;
      j.lastError = (error ?? '').slice(0, 300);
    }
    this.jobs.set(name, j);
    if (isJobName(name)) {
      this.streak(name, ok, now);
      if (ran) this.kept(name, null, ok, error, now);
    }
    this.changes++;
  }

  /** S-11d: the work of a received message given up after its tries: nothing works it again by itself. */
  hookFailed(kind: string, shop: string | null, error: string, tries: number, now = Date.now()) {
    this.gaveUp(hookJobName(kind), shop, error, tries, now);
  }
  /** R-02: an e-mail given up after its tries (`mail-reset`…), any address in the reason masked. */
  mailFailed(kind: string, error: string, tries: number, now = Date.now()) {
    this.gaveUp(`mail-${kind}`, null, error, tries, now);
  }
  private gaveUp(name: string, shop: string | null, error: string, tries: number, now: number) {
    if (!isJobName(name)) return;
    this.countFail(name, now);
    this.keepFailed(name, shop && shopOk(shop) ? shop : null, error, tries, now);
    this.changes++;
  }

  /** S-11d: a timer job's run (for a shop, or whole): a failure is kept with its reason, a good run says the earlier ones are over. */
  private kept(name: string, shop: string | null, ok: boolean, error: string | undefined, now: number) {
    if (!ok) return this.keepFailed(name, shop, error ?? '', this.streaks.get(shop ? `${name}|${shop}` : name) ?? 1, now);
    for (const f of this.failedJobs.values()) if (f.name === name && f.shop === shop && f.okAt === null) f.okAt = now;
  }

  private keepFailed(name: string, shop: string | null, error: string, tries: number, now: number) {
    const f: FailedSeen = { name, shop, why: maskPersonal(error).slice(0, 300), tries: Math.max(1, tries), count: 1, firstAt: now, lastAt: now, okAt: null };
    const key = failedKey(f);
    const cur = this.failedJobs.get(key);
    this.failedJobs.set(key, cur ? { ...f, count: cur.count + 1, firstAt: cur.firstAt } : f);
    if (this.failedJobs.size > MAX_FAILED) this.pruneFailed(now);
  }

  /** Too old: forgotten; too many: the ones not seen for the longest time go first. */
  private pruneFailed(now: number) {
    for (const [k, f] of this.failedJobs) if (now - f.lastAt >= KEEP_FAILED) this.failedJobs.delete(k);
    if (this.failedJobs.size <= MAX_FAILED) return;
    const byAge = [...this.failedJobs.entries()].sort((a, b) => a[1].lastAt - b[1].lastAt);
    for (const [k] of byAge.slice(0, this.failedJobs.size - MAX_FAILED)) this.failedJobs.delete(k);
  }

  /** S-11d: the failed jobs of the last 7 days, the newest first. */
  failedList(now = Date.now()): FailedSeen[] {
    this.pruneFailed(now);
    return [...this.failedJobs.values()].sort((a, b) => b.lastAt - a.lastAt || a.name.localeCompare(b.name));
  }

  /** S-14b: an outside service stopped, tried again without an answer, or answering again (core breaker.ts). */
  breaker(e: BreakerEvent) {
    if (!hostOk(e.service)) return;
    const b = this.breakers.get(e.service);
    if (e.kind === 'closed') {
      if (!b) return;
      b.openUntil = null;
      b.okAt = e.at;
    } else {
      // the test call failed too: the same stop goes on, counted once on each day it lasts (a line forgotten comes back)
      const again = e.kind === 'again';
      const day = apiDayOf(e.at);
      const n = b?.days[day] ?? 0;
      this.breakers.set(e.service, { days: { ...b?.days, [day]: again ? Math.max(1, n) : n + 1 }, lastOpenAt: again && b ? b.lastOpenAt : e.at, openUntil: e.until, okAt: b?.okAt ?? null });
      this.pruneBreakers(e.at);
    }
    this.changes++;
  }

  /** Days too old are forgotten, then the services with none left; too many: the oldest stops go first. */
  private pruneBreakers(now: number): [string, BreakerSeen][] {
    const oldest = apiDayOf(now - (BREAKER_DAYS - 1) * D);
    for (const [k, b] of this.breakers) {
      for (const d of Object.keys(b.days)) if (d < oldest) delete b.days[d];
      if (!Object.keys(b.days).length && !this.stopped(b, now)) this.breakers.delete(k);
    }
    const list = [...this.breakers.entries()].sort((a, b) => b[1].lastOpenAt - a[1].lastOpenAt);
    for (const [k] of list.splice(MAX_BREAKERS)) this.breakers.delete(k);
    return list;
  }

  private stopped(b: BreakerSeen, now: number) {
    return b.openUntil !== null && now - b.openUntil < BREAKER_QUIET;
  }

  /** S-14b: the services stopped in the last 7 days: the ones stopped now first, then the newest stop. */
  breakerList(now = Date.now()): DoctorBreaker[] {
    const iso = (t: number | null) => (t ? new Date(t).toISOString() : null);
    return this.pruneBreakers(now)
      .map(([service, b]): DoctorBreaker => {
        const state = !this.stopped(b, now) ? 'closed' : now < b.openUntil! ? 'open' : 'trying';
        return {
          service,
          state,
          until: state === 'open' ? iso(b.openUntil) : null,
          days: Object.entries(b.days).map(([day, n]) => ({ day, n })).sort((x, y) => y.day.localeCompare(x.day)),
          lastOpenAt: iso(b.lastOpenAt)!,
          okAt: b.okAt && b.okAt >= b.lastOpenAt ? iso(b.okAt) : null,
        };
      })
      .sort((a, b) => Number(a.state === 'closed') - Number(b.state === 'closed'));
  }

  /** S-15c: one shop's run inside a job (jobs.ts: the job goes on for the other shops when one fails). */
  jobShop(name: string, shop: string, ok: boolean, now = Date.now(), error?: string) {
    if (!isJobName(name) || !shopOk(shop)) return;
    this.streak(`${name}|${shop}`, ok, now);
    this.kept(name, shop, ok, error, now);
    this.changes++;
  }

  private streak(key: string, ok: boolean, now: number) {
    if (ok) {
      this.streaks.delete(key);
      return;
    }
    if (this.streaks.has(key) || this.streaks.size < MAX_STREAKS) this.streaks.set(key, (this.streaks.get(key) ?? 0) + 1);
    this.countFail(key.split('|')[0], now);
  }

  /** One more failure in the Algiers day. */
  private countFail(job: string, now: number) {
    const day = apiDayOf(now);
    const m = this.failDays.get(day) ?? new Map<string, number>();
    m.set(job, (m.get(job) ?? 0) + 1);
    this.failDays.set(day, m);
    this.pruneFails(now);
  }

  private pruneFails(now: number) {
    const oldest = apiDayOf(now - (FAIL_DAYS - 1) * D);
    for (const d of this.failDays.keys()) if (d < oldest) this.failDays.delete(d);
  }

  /** Failed runs of one Algiers day, per job (most first). */
  failsOf(day: string): { job: string; n: number }[] {
    return [...(this.failDays.get(day) ?? new Map<string, number>()).entries()].map(([job, n]) => ({ job, n })).sort((a, b) => b.n - a.n || a.job.localeCompare(b.job));
  }

  /** Failures in a row, worst first (`job` or `job · shop`). */
  streakList(): { label: string; n: number }[] {
    return [...this.streaks.entries()].map(([k, n]) => ({ label: k.replace('|', ' · '), n })).sort((a, b) => b.n - a.n || a.label.localeCompare(b.label));
  }

  /**
   * S-15c: one shop's courier sync. `companies`: what `delivery.sync` answered (each company, with its error if it
   * failed); null: the shop's whole call failed (its companies are looked at, not good). `full`: the run that checks
   * every company (not the fast one, which leaves the webhook companies out): a company it no longer lists is forgotten.
   */
  courierShop(shop: string, companies: { company: string; error?: string }[] | null, full: boolean, now = Date.now()) {
    if (!shopOk(shop)) return;
    const pre = `${shop}|`;
    if (companies === null) {
      for (const [k, c] of this.couriers) if (k.startsWith(pre)) c.lastSeenAt = now;
    } else {
      const named = new Set<string>();
      for (const x of companies) {
        if (!x || typeof x.company !== 'string' || !x.company) continue;
        const key = pre + x.company.slice(0, 80);
        named.add(key);
        let c = this.couriers.get(key);
        if (!c) {
          if (this.couriers.size >= MAX_COURIERS) continue;
          c = { lastOkAt: null, firstSeenAt: now, lastSeenAt: now, lastError: null };
          this.couriers.set(key, c);
        }
        c.lastSeenAt = now;
        if (x.error) c.lastError = maskPersonal(String(x.error)).slice(0, 200);
        else {
          c.lastOkAt = now;
          c.lastError = null;
        }
      }
      if (full) for (const k of [...this.couriers.keys()]) if (k.startsWith(pre) && !named.has(k)) this.couriers.delete(k);
    }
    this.changes++;
  }

  /** S-15c: the end of a job's run over the shops: the streaks of shops it did not look at (asleep, stopped, no longer
   *  paid) are forgotten, so a shop that is no longer run never stays red (S-15c review). */
  jobRunDone(name: string, shops: string[]) {
    const keep = new Set(shops);
    const pre = `${name}|`;
    for (const k of [...this.streaks.keys()]) if (k.startsWith(pre) && !keep.has(k.slice(pre.length))) this.streaks.delete(k);
    this.changes++;
  }

  /** S-15c: the end of a courier-sync run: the shops it did not look at (asleep, stopped, no longer paid) are forgotten. */
  courierRunDone(shops: string[]) {
    const keep = new Set(shops);
    for (const k of [...this.couriers.keys()]) if (!keep.has(k.slice(0, k.indexOf('|')))) this.couriers.delete(k);
    this.changes++;
  }

  /**
   * How long each shop's company has gone without a good sync, worst first. Like the jobs, a time from before the
   * start counts from the start: a long stop is not a late sync (S-15a).
   */
  courierDelays(now = Date.now()): { label: string; ms: number; error: string | null }[] {
    return [...this.couriers.entries()]
      .map(([k, c]) => ({ label: k.replace('|', ' · '), ms: Math.max(0, now - Math.max(c.lastOkAt ?? c.firstSeenAt, this.startedAt)), error: c.lastError }))
      .sort((a, b) => b.ms - a.ms || a.label.localeCompare(b.label));
  }

  /** S-15c: the three checks (queue backlog, failed jobs per day, courier sync delay). */
  healthItems(backlog: JobBacklog | null, now = Date.now(), hooks: DoctorQueue[] = []): DoctorItem[] {
    const items: DoctorItem[] = [];
    const T = JOB_HEALTH;
    if (backlog) {
      // S-11d: the received messages' queues count by their oldest wait only (many at once is an ad that works, not a delay)
      const sum = (k: 'waiting' | 'active' | 'delayed') => backlog[k] + hooks.reduce((s, q) => s + q[k], 0);
      const wait = Math.max(backlog.oldestWaitMs ?? 0, ...hooks.map((q) => q.oldestWaitMs ?? 0));
      const level: DoctorItem['level'] = backlog.waiting >= T.backlogBad || wait >= T.waitBad ? 'bad' : backlog.waiting >= T.backlogWarn || wait >= T.waitWarn ? 'warn' : 'ok';
      items.push({ id: 'jobBacklog', level, area: 'jobs', params: { waiting: sum('waiting'), active: sum('active'), delayed: sum('delayed'), min: Math.round(wait / MIN) } });
    }
    const today = apiDayOf(now);
    const fails = this.failsOf(today);
    const n = fails.reduce((s, f) => s + f.n, 0);
    const yesterday = this.failsOf(apiDayOf(now - D)).reduce((s, f) => s + f.n, 0);
    const streaks = this.streakList();
    const inRow = streaks.filter((s) => s.n >= T.streakBad);
    const list: DoctorLine[] = [...inRow.slice(0, 5).map((s) => ({ label: s.label, n: s.n, unit: 'n' as const })), ...fails.slice(0, Math.max(0, 8 - Math.min(5, inRow.length))).map((f) => ({ label: `${f.job} (24 h)`, n: f.n, unit: 'n' as const }))];
    items.push({
      id: 'jobFails',
      level: n > T.failsBad || inRow.length ? 'bad' : n > T.failsWarn ? 'warn' : 'ok',
      area: 'jobs',
      params: { count: n, yesterday, inRow: inRow.length, streak: streaks[0]?.n ?? 0 },
      ...(list.length ? { list } : {}),
    });
    const delays = this.courierDelays(now);
    if (delays.length) {
      const worst = delays[0].ms;
      const over = delays.filter((d) => d.ms > T.courierWarn);
      items.push({
        id: 'courierDelay',
        level: worst > T.courierBad ? 'bad' : worst > T.courierWarn ? 'warn' : 'ok',
        area: 'jobs',
        params: { min: Math.round(worst / MIN), count: over.length, companies: delays.length },
        ...(over.length ? { list: over.slice(0, 5).map((d) => ({ label: d.error ? `${d.label} · ${d.error.slice(0, 60)}` : d.label, n: Math.round(d.ms / MIN), unit: 'min' as const })) } : {}),
      });
    } else items.push({ id: 'courierDelay', level: 'info', area: 'jobs', params: { min: 0, count: 0, companies: 0 } });
    return items;
  }

  jobList(now = Date.now()): DoctorJob[] {
    const from = Math.max(this.startedAt, this.jobsSince);
    const up = now - from;
    return Object.entries(JOB_EVERY).map(([name, every]) => {
      const j = this.jobs.get(name);
      let state: DoctorJob['state'];
      if (!config.redisUrl) state = 'off';
      else if (j?.lastErrorAt && (!j.lastOkAt || j.lastErrorAt >= j.lastOkAt)) state = 'failing';
      // a run read back from before the start (S-15a): the job gets the same time to run again as a new one
      else if (j?.lastOkAt) state = now - Math.max(j.lastOkAt, from) > 3 * every + 2 * MIN ? 'late' : 'ok';
      else state = up > 3 * every + 2 * MIN ? 'late' : 'waiting';
      const iso = (t: number | null | undefined) => (t ? new Date(t).toISOString() : null);
      return { name, every, state, lastOkAt: iso(j?.lastOkAt), lastErrorAt: iso(j?.lastErrorAt), lastError: j?.lastError ?? null, runs: j?.runs ?? 0, fails: j?.fails ?? 0 };
    });
  }
}

export const doctorState = new DoctorState();
// S-14b: this process's breaker tells its stops here
onBreaker((e) => doctorState.breaker(e));

/** The same for anything given to the log: text, an error (a copy: the error itself is unchanged), the rest as is. */
function masked(v: unknown): unknown {
  if (typeof v === 'string') return maskPersonal(v);
  if (v instanceof Error) {
    const e = new Error(maskPersonal(v.message));
    e.name = v.name;
    e.stack = v.stack ? maskPersonal(v.stack) : undefined;
    return e;
  }
  return v;
}

/** Nest's logger, writing as before, and also telling the Doctor every error and warning. */
export class DoctorLogger extends ConsoleLogger {
  /** Every line printed while a request is handled carries its id (S-15b); the Doctor's groups do not (see record). */
  protected formatContext(context: string): string {
    const id = currentRequestId();
    return id ? `${super.formatContext(context)}req=${id} ` : super.formatContext(context);
  }
  private ctxOf(rest: unknown[]) {
    const last = rest[rest.length - 1];
    return typeof last === 'string' && last.length < 60 && !last.includes('\n') ? last : this.context || 'Pilotix';
  }
  log(message: any, ...rest: any[]) {
    super.log(masked(message), ...rest.map(masked));
  }
  error(message: any, ...rest: any[]) {
    message = masked(message);
    rest = rest.map(masked);
    super.error(message, ...rest);
    try {
      doctorState.record('error', this.ctxOf(rest), message);
    } catch {
      /* the Doctor never breaks the log */
    }
  }
  warn(message: any, ...rest: any[]) {
    message = masked(message);
    rest = rest.map(masked);
    super.warn(message, ...rest);
    try {
      doctorState.record('warn', this.ctxOf(rest), message);
    } catch {
      /* idem */
    }
  }
}

/** Errors that escape everything (they would otherwise only be in the console). */
export function watchProcess() {
  process.on('unhandledRejection', (e) => doctorState.record('error', 'Process (promise)', e));
  process.on('uncaughtExceptionMonitor', (e) => doctorState.record('error', 'Process', e));
}

// ---------------------------------------------------------------- kept across a restart (ledger S-15a)
// Like the login counters (limits.ts › keepLimits): written to Redis every minute when something changed and when the
// server stops, read back at the start. Redis away: in memory only, as before. The texts are already masked (record).
// PROCESS_ROLE=web: each copy of the website has a place of its own (doctorcopies.ts, S-05b), the first one is this key.
export const DOCTOR_KEY = 'pilotix:doctor:state';
/** S-11a: the worker process's own Doctor lines (PROCESS_ROLE=worker): never written over the website's (S-11b reads them). */
export const WORKER_DOCTOR_KEY = 'pilotix:doctor:worker';
const KEEP_LINES = (HIST_DAYS + 1) * D;
let docKeeper: IORedis | null = null;
let docTimer: NodeJS.Timeout | null = null;
let docSaved = -1;
let docKey = DOCTOR_KEY;
/** S-05b: a website among others (PROCESS_ROLE=web): its key is the place it holds (null: none yet) */
let docCopies = false;
let docPlace: number | null = null;
let docTtl = 0;
/** what the place holds of this copy's lines (read there, or written there last) */
let docLast: DoctorSnapshot | null = null;
/** The saved copy was read (or there was none): only then may it be written over (S-15a review). */
let docRead = false;

let docReading: Promise<boolean> | null = null;
let docPlacing: Promise<boolean> | null = null;

/** S-05b: this copy's place, held again or taken (false: Redis away, or every place held by others: tried again later). */
function ownPlace(state: DoctorState): Promise<boolean> {
  if (!docCopies) return Promise.resolve(true);
  docPlacing ??= ownPlaceOnce(state)
    .catch(() => false)
    .finally(() => {
      docPlacing = null;
    });
  return docPlacing;
}

async function ownPlaceOnce(state: DoctorState): Promise<boolean> {
  const r = docKeeper;
  if (!r || r.status !== 'ready') return false;
  if (docPlace !== null && (await holdPlace(r, docPlace, copyId(), docTtl))) {
    if (docPlace !== 1 && docRead) await moveToFirst(r, docPlace, state);
    return true;
  }
  // lost (Redis was away longer than the lease): the lines written there are the new holder's, never counted twice
  // (Redis emptied meanwhile: they are nowhere else, kept here)
  if (docPlace !== null && docLast && holds(readJson(await r.get(docKey)), docLast)) state.forget(docLast);
  docLast = null;
  // none yet, or lost
  docPlace = await takePlace(r, copyId(), docTtl);
  if (docPlace === null) return false;
  docKey = placeKey(docPlace);
  docRead = false;
  docSaved = -1;
  return true;
}

/**
 * The first place is free (its copy stopped, or was killed by an update before this one started): this copy moves there,
 * the lines of both as one. So one website alone always ends in the first place, the one an older version reads.
 */
async function moveToFirst(r: IORedis, from: number, state: DoctorState): Promise<void> {
  const me = copyId();
  if ((await r.set(leaseKey(1), me, 'PX', docTtl, 'NX')) !== 'OK') return;
  const left = callsGoOn(afterSolved(readJson(await r.get(DOCTOR_KEY)), await readSolved(r).catch(() => [])));
  const both = new DoctorState(state.version, { startedAt: state.startedAt });
  both.restore(left);
  const mine = state.snapshot();
  both.restore(mine);
  const lines = both.snapshot();
  if (!(await movePlace(r, from, 1, me, JSON.stringify(lines), KEEP_LINES))) return;
  state.restore(left);
  docPlace = 1;
  docKey = DOCTOR_KEY;
  docLast = lines;
  docSaved = -1;
}

const readJson = (raw: string | null): unknown => {
  try {
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
};

/** Are these saved lines, or more, in the place now? (every error group, counted at least as often) */
function holds(place: unknown, lines: DoctorSnapshot): boolean {
  const there = new Map((place as DoctorSnapshot | null)?.history?.map(([k, h]) => [k, h.count]));
  return (lines.history ?? []).every(([k, h]) => (there.get(k) ?? 0) >= h.count);
}

/** S-05b: saved lines, without what a later « Résolu » forgot (their copy was killed, or away: it did not hear it). */
function afterSolved(lines: unknown, solved: Solved[]): unknown {
  const at = (lines as DoctorSnapshot | null)?.at;
  const late = typeof at === 'number' ? solved.filter((s) => s.at > at) : [];
  if (!late.length) return lines;
  const old = new DoctorState();
  old.restore(lines);
  for (const s of late) resolveLines(old, s.id, s.keys, s.at);
  return old.snapshot();
}

/** Reads the saved copy back once Redis answers; false while it does not (tried again at the next tick). */
function readDoctor(state: DoctorState): Promise<boolean> {
  if (docRead) return Promise.resolve(true);
  // two saves at the same moment (a tick and « Résolu ») share one read: the copy is never merged twice
  docReading ??= readDoctorOnce(state).finally(() => {
    docReading = null;
  });
  return docReading;
}

/** S-14b: a restarted process starts with every service called again (breaker.ts keeps its stops in memory only). */
export function callsGoOn(snap: unknown): unknown {
  const s = snap as DoctorSnapshot | null;
  if (!s || !Array.isArray(s.breakers)) return snap;
  return { ...s, breakers: s.breakers.map((e) => (Array.isArray(e) ? [e[0], { ...e[1], openUntil: null }] : e)) };
}

async function readDoctorOnce(state: DoctorState): Promise<boolean> {
  if (docRead) return true;
  if (!docKeeper || docKeeper.status !== 'ready') return false;
  let raw: string | null;
  try {
    raw = await docKeeper.get(docKey);
  } catch {
    return false;
  }
  try {
    if (raw && !docCopies) state.restore(callsGoOn(JSON.parse(raw)));
    else if (raw) {
      const lines = callsGoOn(afterSolved(JSON.parse(raw), await readSolved(docKeeper).catch(() => [])));
      state.restore(lines);
      // what was read, in the shape it is kept (an older version's copy may lack some lists)
      const read = new DoctorState();
      read.restore(lines);
      docLast = read.snapshot();
    }
  } catch {
    /* an unreadable copy: nothing to keep from it, it is written over */
  }
  docRead = true;
  return true;
}

/**
 * `key`: another place only for a test that runs beside a real server (scripts/doctor-test.mjs); `every`: how often it
 * writes (a minute; shorter only in that test). Redis late at the start (a reboot of the whole machine): the copy is
 * read as soon as it answers and never written over before.
 */
export async function keepDoctor(redisUrl: string, state: DoctorState = doctorState, key?: string, every = 60_000): Promise<void> {
  if (!redisUrl || docKeeper) return;
  docKey = key ?? DOCTOR_KEY;
  docCopies = !key && config.processRole === 'web';
  docPlace = null;
  docLast = null;
  docTtl = 3 * every;
  docRead = false;
  docKeeper = new IORedis(redisUrl, { lazyConnect: true, maxRetriesPerRequest: 1, connectTimeout: 2500, enableOfflineQueue: false });
  docKeeper.on('error', () => null);
  try {
    await docKeeper.connect();
  } catch {
    /* Redis away: in memory only until it answers (ioredis keeps trying) */
  }
  if (await ownPlace(state)) await readDoctor(state);
  docTimer = setInterval(() => void saveDoctor(state), every);
  docTimer.unref?.();
}

/** Written only when something changed since the last time; kept 31 days (S-15d: the error groups of 30 days; the rest is 24 h). */
export async function saveDoctor(state: DoctorState = doctorState): Promise<void> {
  if (!docKeeper || docKeeper.status !== 'ready') return;
  if (!(await ownPlace(state)) || !(await readDoctor(state))) return;
  const changes = state.changes;
  if (changes === docSaved) return;
  try {
    // S-11b: the worker's copy also carries its last watch (robot, outside, data), which the website's Doctor shows;
    // S-05c: a copy of the website too, once « Lancer les tests » ran there: the other copies show it
    const watched = config.processRole === 'worker' || (docCopies && watchState.runs > 0);
    const snap = watched ? { ...state.snapshot(), watch: watchCopy() } : state.snapshot();
    if (!docCopies) await docKeeper.set(docKey, JSON.stringify(snap), 'PX', KEEP_LINES);
    else {
      // lost just now: another place next time
      if (docPlace === null || !(await savePlace(docKeeper, docPlace, copyId(), docTtl, JSON.stringify(snap), KEEP_LINES))) return;
      docLast = snap;
    }
    docSaved = changes;
  } catch {
    /* next minute */
  }
}

export async function stopKeepingDoctor(state: DoctorState = doctorState): Promise<void> {
  if (docTimer) clearInterval(docTimer);
  docTimer = null;
  await saveDoctor(state);
  // the next copy that starts goes on from its lines
  if (docPlace !== null && docKeeper?.status === 'ready') await freePlace(docKeeper, docPlace, copyId()).catch(() => null);
  docPlace = null;
  docLast = null;
  docCopies = false;
  docKeeper?.disconnect();
  docKeeper = null;
  docSaved = -1;
  docRead = false;
}

// ---------------------------------------------------------------- the website and the worker as one (ledger S-11b)
// With PROCESS_ROLE=web / worker (S-11a) each process keeps its own Doctor lines under its own key. Each Doctor report
// reads the other's copy (written every minute, every 10 s by the worker) and judges from both: the jobs, their failed
// runs and the courier sync from the process that runs them (the worker), the errors of both. « Résolu » goes to both.
// PROCESS_ROLE unset (`all`): one process, its own lines, exactly as before.
// S-05b: with 2+ copies of the website, every report reads the lines of all of them (one that stopped too, until they are
// too old), and « Résolu » reaches them all.

/** S-11b: « Résolu » pressed in one process, done in the other too (liverelay.ts listens). */
export const DOCTOR_CMD_CHANNEL = 'pilotix:doctor:cmd';

/** S-11d, R-02: a received message or an e-mail given up (not a timer job): each process keeps its own. */
const isGivenUp = (name: unknown) => /^(hook|mail)-/.test(String(name));

/** A copy without the jobs' lines (runs, failed runs, streaks, courier sync): only the process that runs the jobs has them.
 *  S-11d: a received message this process had to work itself (Redis away) and lost stays: it is its own. */
function withoutJobs(snap: unknown): unknown {
  if (!snap || typeof snap !== 'object') return snap;
  const s = snap as DoctorSnapshot;
  const fails = (Array.isArray(s.fails) ? s.fails : []).map(([day, l]): [string, [string, number][]] => [day, (Array.isArray(l) ? l : []).filter((x) => isGivenUp(x?.[0]))]);
  return { ...s, jobs: [], fails, streaks: [], couriers: [], failed: (Array.isArray(s.failed) ? s.failed : []).filter((f) => isGivenUp(f?.name)) };
}

const timeOrNull = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : null);

/**
 * S-11b: the Doctor of two processes as one. `own`: this process's state; `peer`: the other's saved copy (null: none yet,
 * e.g. the worker has not started: its jobs then wait, and turn « late » like on a server whose jobs never run).
 * The jobs' lines and their clock (start, last « Résolu » on the jobs) come from the worker; the errors from both.
 * `sites`: the lines of the other copies of the website (S-05b).
 */
export function combinedDoctor(own: DoctorState, peer: unknown, role: ProcessRole, now = Date.now(), sites: unknown[] = []): DoctorState {
  if (role === 'all') return own;
  const mine = own.snapshot(now);
  const readable = (x: unknown) => (x && typeof x === 'object' && (x as DoctorSnapshot).v === 1 ? (x as DoctorSnapshot) : null);
  const p = readable(peer);
  // the process that runs the jobs: the worker (itself, or the copy the website reads)
  const runner = role === 'worker' ? mine : p;
  const startedAt = timeOrNull(runner?.startedAt) ?? own.startedAt;
  const jobsSince = Math.max(startedAt, timeOrNull(runner?.jobsSince) ?? startedAt);
  const view = new DoctorState(own.version, { startedAt: Math.min(startedAt, now), jobsSince: Math.min(jobsSince, now) });
  if (role === 'worker') {
    view.restore(mine, now);
    for (const s of [p, ...sites.map(readable)]) if (s) view.restore(withoutJobs(s), now);
  } else {
    if (p) view.restore(p, now);
    for (const s of sites.map(readable)) if (s) view.restore(withoutJobs(s), now);
    // the website's own job lines are old ones (read back from before the switch): left out
    view.restore(withoutJobs(mine), now);
    view.peerWatch = (p as { watch?: unknown } | null)?.watch ?? null;
  }
  return view;
}

/** The worker's saved copy (null: PROCESS_ROLE unset, Redis away, or none yet). */
export async function readWorkerDoctor(role: ProcessRole = config.processRole): Promise<DoctorSnapshot | null> {
  if (role === 'all' || !docKeeper || docKeeper.status !== 'ready') return null;
  try {
    const raw = await docKeeper.get(WORKER_DOCTOR_KEY);
    return raw ? (JSON.parse(raw) as DoctorSnapshot) : null;
  } catch {
    return null;
  }
}

/** S-05b: every copy of the website but this process (none: PROCESS_ROLE unset, or Redis away). */
async function readSites(role: ProcessRole) {
  if (role === 'all' || !docKeeper || docKeeper.status !== 'ready') return [];
  const r = docKeeper;
  const [places, solved] = await Promise.all([readPlaces(r, docPlace).catch(() => []), readSolved(r).catch(() => [])]);
  // `at`: when the copy wrote them; one that is gone calls no outside service any more
  return places.map((p) => {
    const lines = afterSolved(p.lines, solved);
    return { ...p, at: (p.lines as DoctorSnapshot | null)?.at ?? 0, watch: (p.lines as { watch?: unknown } | null)?.watch ?? null, lines: p.live ? lines : callsGoOn(lines) };
  });
}

/** S-11e1: the worker writes its copy every 10 s when something changed (a job runs every 30 s): silent this long = stopped. */
export const WORKER_SILENT_MS = 20 * MIN;
/** when the website last heard the worker (from its own start, so an update gives the worker the time to start) */
let workerHeard = Date.now();
/** Redis was away at the last look */
let workerAway = false;

/**
 * S-11e1: how long the website has not heard the worker (ms; its last written copy). `away`: Redis does not answer (then
 * no job can run either, and « Redis arrêté » says it).
 */
export async function workerSilence(now = Date.now()): Promise<{ ms: number; away: boolean }> {
  const at = (await readWorkerDoctor('web'))?.at;
  if (typeof at === 'number') workerHeard = Math.max(workerHeard, Math.min(at, now));
  const away = docKeeper?.status !== 'ready';
  // Redis just back: the worker could not be heard meanwhile, it gets 2 minutes to write its copy again (less than the
  // time between two looks: a Redis that comes and goes never hides a stopped worker for long)
  if (workerAway && !away) workerHeard = Math.max(workerHeard, now - WORKER_SILENT_MS + 2 * MIN);
  workerAway = away;
  return { ms: Math.max(0, now - workerHeard), away };
}

/** S-11e1: the red alert « the worker is stopped » (null: heard lately, or Redis away). */
export function workerItem(s: { ms: number; away: boolean }): DoctorItem | null {
  return s.away || s.ms < WORKER_SILENT_MS ? null : { id: 'workerDown', level: 'bad', area: 'jobs', params: { min: Math.round(s.ms / MIN) } };
}

/** S-05b: true for the one copy of the website that sends the alerts in the silent worker's place (doctorcopies.ts). */
export const doctorTurn = (c: CoreService, ttl: number) => myTurnToTell(docKeeper, async (sql, args) => c.t.platform.query(sql, args), ttl);

/** What this process's Doctor judges from: itself (PROCESS_ROLE unset), or itself and the other processes (S-11b, S-05b). */
export async function doctorView(now = Date.now()): Promise<DoctorState> {
  const role = config.processRole;
  if (role === 'all') return doctorState;
  const [worker, sites] = await Promise.all([role === 'web' ? readWorkerDoctor(role) : null, readSites(role)]);
  const view = combinedDoctor(doctorState, worker, role, now, sites.map((s) => s.lines));
  if (role === 'web') view.siteWatches = sites.map((s) => s.watch);
  return view;
}

/** « Résolu » on an alert that forgets lines (errors, courier sync, jobs, new errors, browser): true when it was one.
 *  `keys` (S-05b): the new errors the page showed; `at`: when it was pressed (an error seen after that came back). */
export function resolveLines(state: DoctorState, id: string, keys?: string[], at = Date.now()): boolean {
  if (id === 'errors') state.clear(undefined, at);
  else if (id === 'courierSync') state.clear((s) => /courier/i.test(s.source), at);
  else if (id === 'jobs') state.resetJobs();
  else if (id === 'errorsNew') state.resolveNewErrors(at, keys);
  else if (id === 'browser') state.clear((s) => s.source.startsWith('Navigateur'), at);
  else return false;
  return true;
}

/** S-11b: another process asked for « Résolu » (liverelay.ts): done here, written down at once. */
export async function resolveFromPeer(raw: string, role: ProcessRole = config.processRole): Promise<boolean> {
  let m: { id?: unknown; from?: unknown; by?: unknown; keys?: unknown };
  try {
    m = JSON.parse(raw);
  } catch {
    return false;
  }
  if (!m || typeof m.id !== 'string' || (m.from !== 'web' && m.from !== 'worker')) return false;
  // its own word comes back to it too (S-05b: another copy of the website has the same role, not the same name)
  if (typeof m.by === 'string' ? m.by === copyId() : m.from === role) return false;
  const keys = Array.isArray(m.keys) ? m.keys.filter((k): k is string => typeof k === 'string').slice(0, 2 * MAX_HIST) : undefined;
  if (!DISMISSABLE[m.id]?.includes('solve') || !resolveLines(doctorState, m.id, keys)) return false;
  await saveDoctor();
  return true;
}

/**
 * S-11b: « Résolu » sent to the other processes, then the report waits (2 s at most) until their copies are written
 * again, so the page shown right after the click no longer has the lines it forgot. S-05b: it is also kept a while for a
 * website that was killed and cannot hear it (afterSolved), and done at once on the lines of one that stopped before.
 */
async function resolveElsewhere(id: string, role: ProcessRole, keys?: string[], wait = 2000) {
  const r = docKeeper;
  if (role === 'all' || !r || r.status !== 'ready') return;
  const t = Date.now();
  try {
    await tellSolved(r, { id, keys, at: t });
    await r.publish(DOCTOR_CMD_CHANNEL, JSON.stringify({ id, from: role, by: copyId(), keys }));
  } catch {
    return;
  }
  const onFree = async () => {
    const solved = await readSolved(r);
    for (const s of await readSites(role)) if (!s.live && s.at < t) await changeFreePlace(r, s.n, copyId(), (lines) => afterSolved(lines, solved)).catch(() => null);
  };
  await onFree().catch(() => null);
  // a copy killed just before still holds its place: its lines are done once its lease has ended
  setTimeout(() => void onFree().catch(() => null), docTtl + 1000).unref();
  const done = (x: unknown) => ((x as DoctorSnapshot | null)?.at ?? 0) >= t;
  while (Date.now() - t < wait) {
    await new Promise((ok) => setTimeout(ok, 100));
    const [worker, sites] = await Promise.all([role === 'web' ? readWorkerDoctor(role) : null, readSites(role)]);
    if ((role !== 'web' || done(worker)) && sites.every((s) => !s.live || s.at >= t)) return;
  }
}

// ---------------------------------------------------------------- measures
function memoryUsed(): number {
  try {
    // MemAvailable counts the cache the system gives back: free memory alone looks too low on Linux
    const t = fs.readFileSync('/proc/meminfo', 'utf8');
    const total = Number(/MemTotal:\s+(\d+)/.exec(t)?.[1]);
    const avail = Number(/MemAvailable:\s+(\d+)/.exec(t)?.[1]);
    if (total > 0 && avail >= 0) return 1 - avail / total;
  } catch {
    /* not Linux */
  }
  return 1 - os.freemem() / os.totalmem();
}

function disk(): { used: number; totalMb: number } | null {
  try {
    const s = fs.statfsSync('/');
    if (!s.blocks) return null;
    return { used: 1 - s.bavail / s.blocks, totalMb: Math.round((s.blocks * s.bsize) / 1048576) };
  } catch {
    return null;
  }
}

async function redisPing(): Promise<number | null> {
  if (!config.redisUrl) return null;
  const r = new IORedis(config.redisUrl, { lazyConnect: true, maxRetriesPerRequest: 0, connectTimeout: 2500, retryStrategy: () => null });
  r.on('error', () => {});
  const t = Date.now();
  try {
    await r.connect();
    await Promise.race([r.ping(), new Promise((_, no) => setTimeout(() => no(new Error('timeout')), 2500))]);
    return Date.now() - t;
  } catch {
    return -1;
  } finally {
    r.disconnect();
  }
}

// ---------------------------------------------------------------- « Résolu » / « Ignorer » (owner and managers)
/** The alerts no page of Pilotix can fix, and what the owner may do with each. */
export const DISMISSABLE: Record<string, DoctorAction[]> = {
  restarted: ['solve'],
  errors: ['solve', 'ignore'],
  courierSync: ['solve', 'ignore'],
  jobs: ['solve', 'ignore'],
  jobBacklog: ['solve', 'ignore'],
  jobFails: ['solve', 'ignore'],
  courierDelay: ['solve', 'ignore'],
  dbSlow: ['solve'],
  dbPoolFull: ['solve'],
  silentShops: ['solve', 'ignore'],
  bill: ['solve', 'ignore'],
  config: ['ignore'],
  redisOff: ['ignore'],
  // the bug detector (watchers.ts)
  robot: ['solve', 'ignore'],
  browser: ['solve', 'ignore'],
  socialLinks: ['solve', 'ignore'],
  certs: ['solve', 'ignore'],
  backup: ['solve', 'ignore'],
  // S-07a3: the change log (WAL) off the server
  wal: ['solve', 'ignore'],
  dataIssues: ['solve', 'ignore'],
  // P2-08: the night's comparison of the stock and the money
  reconcile: ['solve', 'ignore'],
  // S-10c: the night's comparison of the boards and the stats with the orders
  lateNumbers: ['solve', 'ignore'],
  diskSoon: ['solve', 'ignore'],
  memoryLeak: ['solve', 'ignore'],
  errorsAfterUpdate: ['solve', 'ignore'],
  // P1-03f: the security exam (a point red 2 nights in a row, or no report last night)
  securityExam: ['solve', 'ignore'],
  securityExamStale: ['solve', 'ignore'],
  // S-15d: new errors since the update, or come back after « Résolu »
  errorsNew: ['solve', 'ignore'],
  // P1-01: the trap alarm (red again as soon as a new address or a new journal line comes)
  trap: ['solve', 'ignore'],
};
const DISMISS_KEY = 'doctor_dismissed';
const IGNORE_DAYS = 7;
interface Dismissed {
  kind: DoctorAction;
  at: string;
  by: string;
  /** solve: hidden while the alert stays the same (its level and numbers) */
  sig?: string;
  /** ignore: hidden until */
  until?: string;
}
/** S-15c: alerts whose numbers move every minute (minutes, waiting jobs): « Résolu » holds while the level and the
 *  list stay the same (S-15c review). */
const SIG_NO_PARAMS = new Set(['courierDelay', 'jobBacklog']);
const sigOf = (i: DoctorItem) =>
  i.id === 'restarted' ? `start:${doctorState.startedAt}` : JSON.stringify([i.level, SIG_NO_PARAMS.has(i.id) ? {} : (i.params ?? {}), (i.list ?? []).map((l) => (SIG_NO_PARAMS.has(i.id) ? l.label.split(' · ').slice(0, 2).join(' · ') : l.label))]);

async function readDismissed(core: CoreService): Promise<Record<string, Dismissed>> {
  const r = (await core.t.platform.query(`SELECT value FROM platform.settings WHERE key = $1`, [DISMISS_KEY]))[0];
  const v = r?.value;
  return v && typeof v === 'object' ? (v as Record<string, Dismissed>) : {};
}
async function writeDismissed(core: CoreService, v: Record<string, Dismissed>) {
  await core.t.platform.query(
    `INSERT INTO platform.settings (key, value, updated_at) VALUES ($1, $2, now()) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`,
    [DISMISS_KEY, JSON.stringify(v)],
  );
}

/**
 * « Résolu »: the errors are forgotten (they come back if they happen again), the jobs are counted again from now, the
 * other alerts are hidden while they stay the same. « Ignorer »: hidden 7 days. « Ré-afficher »: shown again.
 */
export async function dismissDoctor(core: CoreService, id: string, kind: DoctorAction | 'restore', by: string) {
  const allowed = DISMISSABLE[id];
  if (!allowed) throw new Error('Cette alerte ne peut pas être cachée : elle se règle dans Pilotix');
  const all = await readDismissed(core);
  let lines = false;
  // S-05b: the new errors as the page shows them, all copies together
  const keys = id === 'errorsNew' && kind === 'solve' && config.processRole !== 'all' ? (await doctorView()).newErrorKeys() : undefined;
  if (kind === 'restore') delete all[id];
  else {
    if (!allowed.includes(kind)) throw new Error('Action impossible pour cette alerte');
    const now = Date.now();
    if (kind === 'ignore') all[id] = { kind, at: new Date(now).toISOString(), by, until: new Date(now + IGNORE_DAYS * D).toISOString() };
    else if (resolveLines(doctorState, id, keys)) {
      delete all[id];
      lines = true;
    } else {
      // hidden while it stays the same: the report that is shown right now gives its signature
      const cur = (await serverDoctor(core, { raw: true })).items.find((i) => i.id === id);
      if (!cur) return;
      all[id] = { kind, at: new Date(now).toISOString(), by, sig: sigOf(cur) };
    }
  }
  await writeDismissed(core, all);
  // what « Résolu » forgot stays forgotten after a restart
  await saveDoctor();
  // S-11b: and is forgotten by the other processes too (PROCESS_ROLE=web / worker)
  if (lines) await resolveElsewhere(id, config.processRole, keys);
}

const lv = (v: number | null, warn: number, bad: number): DoctorItem['level'] => (v === null ? 'info' : v >= bad ? 'bad' : v >= warn ? 'warn' : 'ok');
const pct = (x: number) => Math.round(x * 1000) / 10;

/** The whole check (a few hundred milliseconds: one small query per shop). */
const failedOut = (f: FailedSeen): DoctorFailedJob => ({ ...f, firstAt: new Date(f.firstAt).toISOString(), lastAt: new Date(f.lastAt).toISOString(), okAt: f.okAt ? new Date(f.okAt).toISOString() : null });

export async function serverDoctor(core: CoreService, opts: { raw?: boolean } = {}): Promise<ServerDoctorReport> {
  const now = Date.now();
  // S-11b: this process's Doctor lines, and with PROCESS_ROLE=web / worker the other process's too (the jobs from the worker)
  const view = await doctorView(now);
  // S-11b: the website shows the worker's watch (it runs the « doctor-watch » job), or its own if it ran later, or the
  // one of another copy of the website (S-05c): the last one that ran
  const watch = [view.peerWatch, ...view.siteWatches].reduce<typeof watchState>((w, x) => newerWatch(w, watchFrom(x)), watchState);
  const items: DoctorItem[] = [];
  const cores = os.cpus().length || 1;

  // ------------------------------------------------------------ the machine
  const cpu = Math.min(1, os.loadavg()[1] / cores); // 5-minute average
  items.push({ id: 'cpu', level: lv(cpu, 0.75, 0.95), area: 'server', params: { pct: pct(cpu), cores } });
  const mem = memoryUsed();
  items.push({ id: 'memory', level: lv(mem, 0.8, 0.92), area: 'server', params: { pct: pct(mem), total: Math.round(os.totalmem() / 1048576) } });
  const dk = disk();
  items.push({ id: 'disk', level: lv(dk?.used ?? null, 0.8, 0.9), area: 'server', params: { pct: dk ? pct(dk.used) : 0, free: dk ? Math.round(dk.totalMb * (1 - dk.used)) : 0 } });
  const appUp = Math.round(process.uptime());
  items.push({ id: 'restarted', level: appUp < 15 * 60 ? 'warn' : 'ok', area: 'server', params: { minutes: Math.round(appUp / 60) } });
  // Pilotix shield (P1-00): every live shield, so a closed door is never forgotten (« Bloquer » = warn, « Surveiller » = info)
  items.push(shieldItem(shieldGate.live(now), now));
  // P1-01: someone used a fake key or a fake address of a downloaded copy (the journal's last 24 h; memory if the base is away)
  items.push(trapItem(await readTrapRows(core.t, now).catch(() => null), undefined, now));
  // P1-03f: the security exam's score (« N of 27 known checks passed — not a guarantee »), red only for 2 nights in a row
  items.push(await examItem(undefined, now));
  // R-12: « La facture du mois » — red when a line passes its limit (an alert through P0-07), yellow when one doubled
  try {
    items.push(billDoctorItem(await readBill(core.t, now)));
  } catch (e) {
    doctorState.record('warn', 'Doctor', `bill: ${(e as Error).message}`);
  }

  // ------------------------------------------------------------ the database
  let dbPing: number | null = null;
  let dbSize: number | null = null;
  let dbConn: number | null = null;
  try {
    const t = Date.now();
    await core.t.platform.query('SELECT 1');
    dbPing = Date.now() - t;
    const r = (
      await core.t.platform.query(
        `SELECT pg_database_size(current_database())::bigint AS size,
                (SELECT count(*) FROM pg_stat_activity)::int AS conns,
                current_setting('max_connections')::int AS max_conns,
                (SELECT count(*) FROM pg_stat_activity WHERE state = 'active' AND query_start < now() - interval '30 seconds' AND pid <> pg_backend_pid())::int AS slow`,
      )
    )[0];
    dbSize = Math.round(Number(r.size) / 1048576);
    dbConn = Number(r.conns) / Math.max(1, Number(r.max_conns));
    items.push({ id: 'dbPing', level: lv(dbPing, 150, 500), area: 'database', params: { ms: dbPing } });
    items.push({ id: 'dbConnections', level: lv(dbConn, 0.7, 0.9), area: 'database', params: { used: Number(r.conns), max: Number(r.max_conns), waiting: core.pool.waitingCount } });
    items.push({ id: 'dbSlow', level: Number(r.slow) ? (Number(r.slow) >= 5 ? 'bad' : 'warn') : 'ok', area: 'database', params: { count: Number(r.slow) } });
  } catch (e) {
    items.push({ id: 'dbDown', level: 'bad', area: 'database', params: { error: (e as Error).message.slice(0, 120) } });
  }
  if (core.pool.waitingCount > 0) items.push({ id: 'dbPoolFull', level: 'warn', area: 'database', params: { waiting: core.pool.waitingCount, max: config.dbPoolMax } });

  // ------------------------------------------------------------ Redis and the jobs
  const rp = await redisPing();
  if (rp === null) items.push({ id: 'redisOff', level: 'warn', area: 'jobs' });
  else if (rp < 0) items.push({ id: 'redisDown', level: 'bad', area: 'jobs' });
  else items.push({ id: 'redis', level: lv(rp, 100, 1000), area: 'jobs', params: { ms: rp } });
  if (config.redisUrl && config.processRole === 'web') {
    const down = workerItem(await workerSilence(now));
    if (down) items.push(down);
  }
  const jobs = view.jobList(now);
  const badJobs = jobs.filter((j) => j.state === 'failing' || j.state === 'late');
  if (config.redisUrl)
    items.push(
      badJobs.length
        ? {
            id: 'jobs',
            level: badJobs.some((j) => j.state === 'failing' || j.name === 'courier-sync') ? 'bad' : 'warn',
            area: 'jobs',
            params: { count: badJobs.length },
            list: badJobs.map((j) => ({ label: j.name, n: j.lastOkAt ? Math.round((now - Date.parse(j.lastOkAt)) / MIN) : Math.round((now - view.startedAt) / MIN), unit: 'min' as const })),
          }
        : { id: 'jobs', level: jobs.some((j) => j.state === 'waiting') ? 'info' : 'ok', area: 'jobs' },
    );
  // S-15c: the queue's backlog, the failed runs of the day, each shop's courier sync delay
  let queues: DoctorQueue[] | undefined;
  if (config.redisUrl) {
    const { backlog, hooks } = await readQueues();
    items.push(...view.healthItems(backlog, now, hooks));
    if (backlog) queues = [{ name: 'jobs', ...backlog }, ...hooks];
  }

  // ------------------------------------------------------------ the code (errors the server wrote)
  const errors = view.errors(now);
  const errH = view.inLast(H, 'error', now);
  const err24 = view.inLast(D, 'error', now);
  const repeat = errors.filter((e) => e.level === 'error' && e.count >= 10);
  const topErr: DoctorLine[] = errors
    .filter((e) => e.level === 'error')
    .sort((a, b) => b.count - a.count)
    .slice(0, 5)
    .map((e) => ({ label: `${e.shop ? `[${e.shop}] ` : ''}${e.message.slice(0, 90)}`, n: e.count, unit: 'n' as const }));
  items.push({ id: 'errors', level: errH >= 20 || repeat.length ? 'bad' : err24 ? 'warn' : 'ok', area: 'code', params: { hour: errH, day: err24, repeat: repeat.length }, list: topErr.length ? topErr : undefined });
  // S-15d: new since the update, or back after « Résolu » (red: e-mail + WhatsApp, P0-07)
  items.push(view.newErrorsItem(now));
  const courier = errors.filter((e) => /courier/i.test(e.source) && e.shop);
  if (courier.length)
    items.push({
      id: 'courierSync',
      level: courier.some((e) => e.count >= 6) ? 'bad' : 'warn',
      area: 'code',
      params: { count: new Set(courier.map((e) => e.shop)).size },
      list: courier.slice(0, 5).map((e) => ({ label: `${e.shop} · ${e.message.slice(0, 70)}`, n: e.count, unit: 'n' as const })),
    });

  // ------------------------------------------------------------ the shops
  let shopsN = 0;
  const silent: DoctorLine[] = [];
  try {
    for (const ref of await core.jobShops()) {
      if (ref.shop.demo) continue;
      shopsN++;
      const r = (await ref.db.query(`SELECT max(created_at) AS last, count(*) FILTER (WHERE created_at >= now() - interval '14 days')::int AS n14 FROM orders`))[0];
      const last = r?.last ? new Date(r.last).getTime() : 0;
      if (Number(r?.n14) >= 14 && last && now - last > 36 * H) silent.push({ label: ref.shop.name, n: Math.round((now - last) / H), unit: 'hours' });
    }
  } catch (e) {
    doctorState.record('warn', 'Doctor', `shops check: ${(e as Error).message}`);
  }
  silent.sort((a, b) => b.n - a.n);
  items.push(silent.length ? { id: 'silentShops', level: 'warn', area: 'shops', params: { count: silent.length }, list: silent.slice(0, 8) } : { id: 'silentShops', level: 'ok', area: 'shops', params: { count: shopsN } });

  // ------------------------------------------------------------ the settings
  const missing: DoctorLine[] = [];
  if (process.env.NODE_ENV !== 'production') missing.push({ label: 'NODE_ENV=production', n: 0, unit: 'text' });
  if (!config.smtp.host) missing.push({ label: 'SMTP_HOST (e-mails)', n: 0, unit: 'text' });
  if (!config.publicUrl) missing.push({ label: 'PUBLIC_URL', n: 0, unit: 'text' });
  if (!config.trustProxy) missing.push({ label: 'TRUST_PROXY', n: 0, unit: 'text' });
  items.push(missing.length ? { id: 'config', level: 'warn', area: 'config', params: { count: missing.length }, list: missing } : { id: 'config', level: 'ok', area: 'config' });
  // R-11b: DATA_KEY is being changed (nothing otherwise)
  const keyChange = keyChangeItem(await keyChangeState(core.t));
  if (keyChange) items.push(keyChange);

  // ------------------------------------------------------------ Cloudflare (robot check of every shop's pages)
  const ts = await turnstileStatus(core).catch(() => null);
  if (ts) {
    const used = ts.domains / ts.maxDomains;
    items.push(
      !ts.configured
        ? { id: 'turnstileOff', level: 'info', area: 'config', params: { max: ts.maxDomains } }
        : {
            id: 'turnstile',
            level: ts.waiting.length || used >= 0.95 ? 'bad' : used >= 0.8 || ts.lastError ? 'warn' : 'ok',
            area: 'config',
            params: { domains: ts.domains, max: ts.maxDomains, pct: pct(used), widgets: ts.widgets.length, maxWidgets: ts.maxWidgets, waiting: ts.waiting.length },
            ...(ts.lastError ? { list: [{ label: ts.lastError.slice(0, 140), n: 0, unit: 'text' as const }] } : {}),
          },
    );
  }

  // ------------------------------------------------------------ the bug detector (watchers.ts): robot, screens, outside, data, trends
  let samples: WatchSample[] = [];
  try {
    samples = await readSamples(core);
    items.push(...watchItems(samples, now, watch, view));
  } catch (e) {
    doctorState.record('warn', 'Doctor', `watchers: ${(e as Error).message}`);
  }
  // P2-08: the stock and the money compared last night (reconcile.ts); an unreadable database is said elsewhere
  const night = await readReconcile(core).catch(() => undefined);
  if (night !== undefined) items.push(reconcileItem(night, now));
  // S-10c: the team boards and the stats compared with the orders, the same night
  const screens = await readLateCheck(core).catch(() => undefined);
  if (screens !== undefined) items.push(lateItem(screens, now));

  // what the owner hid: « Ignorer » for 7 days, « Résolu » while the alert stays the same; what can be hidden says so
  const muted: DoctorMuted[] = [];
  let shown = items;
  if (!opts.raw) {
    const dis = await readDismissed(core).catch(() => ({}) as Record<string, Dismissed>);
    let changed = false;
    shown = [];
    for (const i of items) {
      const d = dis[i.id];
      const problem = i.level === 'bad' || i.level === 'warn';
      if (d && d.kind === 'ignore' && d.until && Date.parse(d.until) > now) {
        muted.push({ id: i.id, until: d.until, by: d.by, ...(i.params ? { params: i.params } : {}) });
        continue;
      }
      if (d && d.kind === 'solve' && problem && d.sig === sigOf(i)) continue;
      if (d && (d.kind === 'ignore' || !problem || d.sig !== sigOf(i))) {
        // expired, fixed, or changed: forgotten
        delete dis[i.id];
        changed = true;
      }
      shown.push(problem && DISMISSABLE[i.id] ? { ...i, actions: DISMISSABLE[i.id] } : i);
    }
    if (changed) await writeDismissed(core, dis).catch(() => {});
  }
  const sorted = doctorSort(shown);
  return {
    checkedAt: new Date(now).toISOString(),
    score: doctorScore(sorted),
    items: sorted,
    gauges: { cpu, memory: mem, disk: dk?.used ?? null, dbConnections: dbConn },
    facts: {
      serverUptimeS: Math.round(os.uptime()),
      appUptimeS: appUp,
      node: process.version,
      version: doctorState.version,
      cores,
      memoryTotalMb: Math.round(os.totalmem() / 1048576),
      diskTotalMb: dk?.totalMb ?? null,
      dbSizeMb: dbSize,
      dbPingMs: dbPing,
      shops: shopsN,
      dbWeek: dbWeek(samples, now),
    },
    jobs,
    failedJobs: view.failedList(now).slice(0, 100).map(failedOut),
    ...(queues ? { queues } : {}),
    breakers: view.breakerList(now),
    errors: errors.slice(0, 40),
    // S-15d: the error groups of the last 30 days, with their versions, people and shops
    history: view.history30(now).slice(0, 100),
    muted,
    ...(ts ? { turnstile: ts } : {}),
    robot: robotReport(watch),
    // the cuts seen on people's screens, each with where the road was cut (cuts.ts)
    cuts: await listCuts(core).catch(() => []),
    // every API request's time and result, per day (S-15b): today first, the last 7 days
    api: await apiDays(7).catch(() => []),
    // how many login sessions are on each phone app (R-07b)
    apps: await appBuildReport().catch(() => null),
    // what each small memory cache answered, today and over 7 days (S-03a)
    caches: await cacheReport().catch(() => null),
  };
}
