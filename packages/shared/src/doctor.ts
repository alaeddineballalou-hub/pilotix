// The Doctor: checks that warn before a problem grows.
//   - Pilotix Doctor (each shop, Dashboard › Doctor): the shop's business — stock, orders waiting, returns, agents, cash.
//   - Doctor (Pilotix's control room): the server, the database, background jobs, errors in the code, silent shops.
// Both answer with the same items; the app writes the sentences (doctor.c.<id> in the locales).
import type { DoctorCut } from './roads';

/** bad = act today · warn = look soon · ok = checked, fine · info = nothing to judge yet */
export type DoctorLevel = 'bad' | 'warn' | 'ok' | 'info';

export interface DoctorLine {
  label: string;
  /** a wilaya: the app writes its name */
  wilaya?: number;
  n: number;
  /** text = no number shown */
  unit: 'n' | 'pct' | 'days' | 'hours' | 'min' | 'da' | 'ms' | 'mb' | 'text';
}

export interface DoctorItem {
  /** the check (its sentences: doctor.c.<id>.title / .fix) */
  id: string;
  level: DoctorLevel;
  /** the part of the shop / of the system it is about (groups and icons) */
  area: string;
  /** numbers for the sentence */
  params?: Record<string, string | number>;
  /** the worst cases (products, wilayas, agents, errors…) */
  list?: DoctorLine[];
  /** where to fix it */
  href?: string;
  /** the control room's Doctor: what the owner may do with an alert no page can fix (solve = hide until it changes,
   *  ignore = hide 7 days) */
  actions?: DoctorAction[];
}

export type DoctorAction = 'solve' | 'ignore';

/** An alert the owner hid (« Ignorer »): until when, by whom. */
export interface DoctorMuted {
  id: string;
  /** the alert's numbers when it was hidden (its sentence) */
  params?: Record<string, string | number>;
  until: string;
  by: string;
}

export interface ShopDoctorReport {
  checkedAt: string;
  /** 0–100: 100 = nothing to worry about */
  score: number;
  items: DoctorItem[];
  /** whose work it looks at: the whole shop (admin / vendeur), or this person's own orders / parcels (an agent) */
  scope?: { whole: boolean; mine: boolean };
  /** the shop has no order yet: nothing to judge, so no score (Co-Pilot says what to do first instead of « 100 ») */
  empty?: boolean;
}

export interface DoctorJob {
  name: string;
  /** expected time between runs (ms) */
  every: number;
  state: 'ok' | 'late' | 'failing' | 'waiting' | 'off';
  lastOkAt: string | null;
  lastErrorAt: string | null;
  lastError: string | null;
  runs: number;
  fails: number;
}

export interface DoctorError {
  /** last time seen */
  at: string;
  level: 'error' | 'warn';
  /** the part of the server that wrote it (Jobs, Courier sync, ExceptionsHandler…) */
  source: string;
  shop: string | null;
  message: string;
  /** times seen in the last 24 h */
  count: number;
}


/** S-15d: one error group over the last 30 days (all shops together; server doctor.ts › history30). */
export interface DoctorErrorGroup {
  level: 'error' | 'warn';
  source: string;
  message: string;
  firstAt: string;
  lastAt: string;
  /** times seen in 30 days */
  count: number;
  /** how many people met it (signed-in requests only; at most 100 counted) */
  people: number;
  /** how many shops (at most 50 counted) */
  shops: number;
  /** a few of the shops' slugs */
  shopList: string[];
  /** the version live the first and the last time it was seen (the deploy's sha) */
  firstVersion: string;
  lastVersion: string;
  /** first seen in the version live now, after an earlier version ran (never « Résolu ») */
  isNew: boolean;
  /** seen again after « Résolu » */
  cameBack: boolean;
}
export interface ServerDoctorReport {
  checkedAt: string;
  score: number;
  items: DoctorItem[];
  /** 0–1 (null: unknown) */
  gauges: { cpu: number | null; memory: number | null; disk: number | null; dbConnections: number | null };
  facts: {
    serverUptimeS: number;
    appUptimeS: number;
    node: string;
    version: string;
    cores: number;
    memoryTotalMb: number;
    diskTotalMb: number | null;
    dbSizeMb: number | null;
    dbPingMs: number | null;
    shops: number;
  };
  jobs: DoctorJob[];
  errors: DoctorError[];
  /** S-15d: the error groups of the last 30 days, the new and come-back ones first (at most 100) */
  history?: DoctorErrorGroup[];
  /** alerts hidden with « Ignorer » (they come back by themselves after 7 days, or with « Ré-afficher ») */
  muted?: DoctorMuted[];
  /** the bug detector's test robot: its last run, step by step (null: not run yet since the server started) */
  robot?: { at: string; shop: string | null; steps: { name: string; label: string; ok: boolean; ms: number; error?: string; skipped?: boolean }[] } | null;
  /** Cloudflare Turnstile kept by Pilotix for every shop: how full the free plan is */
  turnstile?: DoctorTurnstile;
  /** the cuts seen on people's screens, each with where the road was cut (shared/roads; the last 14 days, newest first) */
  cuts?: DoctorCut[];
  /** every API request's time and result per day, Algiers time, today first (the last 7 days; server apistats.ts) */
  api?: DoctorApiDay[];
}

/** One day of API requests (no customer data: routes are patterns). */
export interface DoctorApiDay {
  day: string;
  requests: number;
  /** 5xx answers */
  errors: number;
  /** 4xx answers (not in the error rate) */
  refused: number;
  /** errors / requests, 0–1 */
  errorRate: number;
  /** the upper bound of the time box that holds the 95th percentile, ms (60000: a minute or more) */
  p95Ms: number;
  avgMs: number;
  slowest: { route: string; requests: number; errors: number; p95Ms: number }[];
}

export interface DoctorTurnstile {
  configured: boolean;
  /** shortened (the token never leaves the server) */
  accountId: string | null;
  widgets: { sitekey: string; name: string; domains: string[] }[];
  domains: number;
  maxDomains: number;
  maxWidgets: number;
  perWidget: number;
  /** domains with no place left (every widget full) */
  waiting: string[];
  lastSyncAt: string | null;
  lastError: string | null;
}

/** 100 minus 15 per "bad" and 5 per "warn" (never below 5). */
export function doctorScore(items: readonly DoctorItem[]): number {
  let s = 100;
  for (const i of items) s -= i.level === 'bad' ? 15 : i.level === 'warn' ? 5 : 0;
  return Math.max(5, s);
}

/** Worst first (bad, warn, info, ok), the order of the checks kept inside each level. */
export function doctorSort(items: DoctorItem[]): DoctorItem[] {
  const rank: Record<DoctorLevel, number> = { bad: 0, warn: 1, info: 2, ok: 3 };
  return items.map((x, i) => [x, i] as const).sort((a, b) => rank[a[0].level] - rank[b[0].level] || a[1] - b[1]).map(([x]) => x);
}
