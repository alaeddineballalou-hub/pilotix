import type { DbWeek } from './dbweek';
// The Doctor: checks that warn before a problem grows.
//   - Pilotix Doctor (each shop, Dashboard › Doctor): the shop's business — stock, orders waiting, returns, agents, cash.
//   - Doctor (Pilotix's control room): the server, the database, background jobs, errors in the code, silent shops.
// Both answer with the same items; the app writes the sentences (doctor.c.<id> in the locales).
import { isAppPage, isPublicRoot } from './links';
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

/** S-11d: a background job that failed, kept 7 days: which job, which shop, why, how many tries. */
export interface DoctorFailedJob {
  /** a timer job (`courier-sync`…) or a received message's work (`hook-incoming`…) or an e-mail (`mail-reset`…), given up after its tries */
  name: string;
  /** null: the whole job, not one shop's part of it */
  shop: string | null;
  /** the error, without phones or e-mails */
  why: string;
  /** a timer job: failures in a row at the last one; a received message: the tries made before it was given up */
  tries: number;
  /** how many times this same failure was seen */
  count: number;
  firstAt: string;
  lastAt: string;
  /** the same job worked again (for this shop) since; null: not yet. A received message given up is never tried again */
  okAt: string | null;
}

/** S-11d: one queue's jobs right now. */
export interface DoctorQueue {
  name: 'jobs' | 'hooks' | 'couriers' | 'answers' | 'mails';
  waiting: number;
  active: number;
  delayed: number;
  /** how long the oldest waiting job has waited (ms; null: none waiting) */
  oldestWaitMs: number | null;
}

/** S-14b: an outside service whose calls were stopped (core breaker.ts) in the last 7 days. */
export interface DoctorBreaker {
  /** its address (`api.zrexpress.app`) */
  service: string;
  /** open: no call until `until` · trying: the next call is the test call · closed: it answers again */
  state: 'open' | 'trying' | 'closed';
  until: string | null;
  /** times it was stopped per day (Algiers), today first; the website and the worker each count their own */
  days: { day: string; n: number }[];
  lastOpenAt: string;
  /** it answered again (null: not since) */
  okAt: string | null;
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
  /** how many people met it (signed-in requests only; at most 50 counted) */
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
  /** S-15e: a browser error: where it happened the last time and the steps before it (absent: a server error) */
  sample?: DoctorErrorSample;
}

/** S-15e: where a browser error happened the last time, and the last steps on that screen (no personal data). */
export interface DoctorErrorSample {
  page: string;
  device: 'phone' | 'computer';
  /** which copy of Pilotix: the site in a browser, the phone app's window, or the Chrome extension (S-15e3) */
  copy: DoctorCopy;
  /** the person's roles in the shop (« admin », « agent+livreur »…) */
  role: string;
  /** the last steps on that screen before the error, oldest first (at most STEPS_MAX) */
  steps: string[];
  /** S-15e2: the site's own version that ran it (its build's git sha; absent: an older site, or a build without it) */
  site?: string;
  at: string;
}

/** S-15e: the copies of Pilotix a browser error comes from (S-15e3: + the Chrome extension, apps/extension). */
export const DOCTOR_COPIES = ['site', 'app', 'extension'] as const;
export type DoctorCopy = (typeof DOCTOR_COPIES)[number];

/**
 * S-15e3: the pieces of the Chrome extension that tell the Doctor their errors (apps/extension/errors.js names the
 * same): its service worker, its own pages (the popup, the customer card on WhatsApp Web, the Ads Manager panel) and its
 * scripts on other sites. Its page in the Doctor is « ext-<piece> ».
 */
export const EXT_PIECES = ['worker', 'popup', 'card', 'adspanel', 'bridge', 'whatsapp', 'library', 'adsmanager', 'zr'] as const;
export type ExtPiece = (typeof EXT_PIECES)[number];
export const isExtPiece = (x: unknown): x is ExtPiece => (EXT_PIECES as readonly unknown[]).includes(x);
export const extPage = (piece: ExtPiece) => `ext-${piece}`;
/** S-15e3: the extension's version as its manifest says it (« 2.6.0 »). */
export const EXT_VERSION_RE = /^\d{1,5}(\.\d{1,5}){0,3}$/;

/** S-15e3: one extension error ready for the Doctor: its piece, its message (+ the extension's version), its steps. */
export interface ExtErrorItem {
  piece: ExtPiece;
  message: string;
  steps: string[];
}

/**
 * S-15e3: what the extension's bridge hands the page ({ version, items: [{ piece, message, steps: [{ text, inRow }] }] },
 * apps/extension/errors.js), checked: at most 10 errors of a known piece; a message cut to 300 (the version added only
 * when it is numbers and dots); the steps of that piece's screen through browserStep like the site's own (a button's
 * words only when it is not in a list's line: a step is « in a line » unless it says `inRow: false`), at most STEPS_MAX.
 */
export function extErrorItems(d: unknown): ExtErrorItem[] {
  const o = d as { version?: unknown; items?: unknown } | null;
  if (!o || typeof o !== 'object' || !Array.isArray(o.items)) return [];
  const version = typeof o.version === 'string' && EXT_VERSION_RE.test(o.version) ? o.version : '';
  const out: ExtErrorItem[] = [];
  for (const it of o.items.slice(0, 10)) {
    const e = it as { piece?: unknown; message?: unknown; steps?: unknown } | null;
    if (!e || typeof e !== 'object' || !isExtPiece(e.piece) || typeof e.message !== 'string') continue;
    const msg = e.message.replace(/\s+/g, ' ').trim();
    if (!msg) continue;
    const steps: string[] = [];
    const raw = Array.isArray(e.steps) ? e.steps.slice(-STEPS_MAX) : [];
    for (const x of [browserStep({ kind: 'page', page: extPage(e.piece) }), ...raw.map((b) => extButton(b))])
      if (x && steps[steps.length - 1] !== x) steps.push(x);
    out.push({ piece: e.piece, message: `${msg.slice(0, 280)}${version ? ` · extension ${version}` : ''}`.slice(0, 300), steps: steps.slice(-STEPS_MAX) });
  }
  return out;
}
function extButton(b: unknown): string | null {
  const s = b as { text?: unknown; inRow?: unknown } | null;
  if (!s || typeof s !== 'object' || typeof s.text !== 'string') return null;
  const inRow = s.inRow !== false;
  return browserStep({ kind: 'button', inRow, text: inRow ? '' : s.text.slice(0, 100) });
}

/**
 * S-15e4: the pieces of the phone app (mobile/) that tell the Doctor their own errors, outside the site's window: its
 * start page (« Connexion à Pilotix… », mobile/www/index.html), its page shown when a page can't load (offline.html) and
 * its Android code (a crash of the app or of one of its plugins; mobile/android/…/AppErrorsPlugin.java names the same).
 * Its page in the Doctor is « app-<piece> »; the copy stays « app ».
 */
export const APP_PIECES = ['start', 'offline', 'native'] as const;
export type AppPiece = (typeof APP_PIECES)[number];
export const isAppPiece = (x: unknown): x is AppPiece => (APP_PIECES as readonly unknown[]).includes(x);
export const appPiecePage = (piece: AppPiece) => `app-${piece}`;
/** S-15e4: the piece of a page « app-<piece> », or null: a page of the site itself. */
export const appPieceOf = (page: string): AppPiece | null => {
  const p = /^app-([a-z]+)$/.exec(page)?.[1];
  return isAppPiece(p) ? p : null;
};
/** S-15e4: the app's build (GitHub's build number, Android's version code): digits only. */
export const APP_BUILD_RE = /^\d{1,9}$/;

/** S-15e4: one phone app error ready for the Doctor: its piece, its message (+ the app's build), its one step (the piece). */
export interface AppErrorItem {
  piece: AppPiece;
  message: string;
  steps: string[];
}

/**
 * S-15e4: what the app's AppErrors plugin hands the site ({ build, items: [{ piece, message }] }), checked: at most 10
 * errors of a known piece; a message cut to 300 (the build added only when it is digits). No button steps: the app's own
 * pages have one button (« Réessayer ») and its Android code none; the step is the piece's page, through browserStep.
 */
export function appErrorItems(d: unknown): AppErrorItem[] {
  const o = d as { build?: unknown; items?: unknown } | null;
  if (!o || typeof o !== 'object' || !Array.isArray(o.items)) return [];
  const b = typeof o.build === 'number' ? String(o.build) : o.build;
  const build = typeof b === 'string' && APP_BUILD_RE.test(b) && b !== '0' ? b : '';
  const out: AppErrorItem[] = [];
  for (const it of o.items.slice(0, 10)) {
    const e = it as { piece?: unknown; message?: unknown } | null;
    if (!e || typeof e !== 'object' || !isAppPiece(e.piece) || typeof e.message !== 'string') continue;
    const msg = e.message.replace(/\s+/g, ' ').trim();
    if (!msg) continue;
    const step = browserStep({ kind: 'page', page: appPiecePage(e.piece) });
    out.push({ piece: e.piece, message: `${msg.slice(0, 280)}${build ? ` · app ${build}` : ''}`.slice(0, 300), steps: step ? [step] : [] });
  }
  return out;
}

/**
 * S-15e4: one relay of the app's errors (website lib/appErrors): ask the app's AppErrors plugin for them (`list`), send
 * the checked ones, and only once the send went through tell the app to forget them up to the last id it gave
 * (`clear`): an error kept meanwhile stays for the next relay. A failed ask or send forgets nothing. Returns how many
 * were sent; never throws.
 */
export async function relayAppErrors(
  ask: (method: 'list' | 'clear', options?: { upTo: number }) => Promise<unknown>,
  send: (items: AppErrorItem[]) => Promise<unknown>,
): Promise<number> {
  try {
    const got = (await ask('list')) as { upTo?: unknown } | null;
    const upTo = got && typeof got === 'object' && typeof got.upTo === 'number' && Number.isFinite(got.upTo) ? got.upTo : null;
    if (upTo === null || upTo <= 0) return 0;
    const items = appErrorItems(got);
    // ones the check left out (malformed, unknown piece) are forgotten with the others: they could never be sent
    if (items.length) await send(items);
    await ask('clear', { upTo });
    return items.length;
  } catch {
    return 0;
  }
}

/** S-15e: steps kept per screen and sent with an error. */
export const STEPS_MAX = 10;
/** S-15e: the longest text of one step. */
export const STEP_LEN = 60;
/** S-15e: a button's words longer than this are not told (a card, or data). */
export const BUTTON_WORDS = 25;

/** S-15e: a screen's sample has the right shape (the server checks what it reads back from Redis with it too). */
export function browserSampleOk(x: unknown): x is Omit<DoctorErrorSample, 'at'> {
  const o = x as Partial<DoctorErrorSample> | null;
  return (
    !!o &&
    typeof o === 'object' &&
    typeof o.page === 'string' &&
    (o.device === 'phone' || o.device === 'computer') &&
    (DOCTOR_COPIES as readonly unknown[]).includes(o.copy) &&
    typeof o.role === 'string' &&
    Array.isArray(o.steps) &&
    o.steps.length <= STEPS_MAX &&
    o.steps.every((t) => typeof t === 'string') &&
    (o.site === undefined || (typeof o.site === 'string' && /^[0-9a-f]{7,40}$/.test(o.site)))
  );
}

/**
 * S-15e: one step for the Doctor, from what was done on a screen (web lib/watch); null: not told. No personal data:
 * a page by its name; a link only by the page it opens; a button by its own short words (at most BUTTON_WORDS), but
 * never one inside a list's line, a card acting as a button or one marked `data-private` (a customer's name, a phone:
 * `inRow`), digits blurred, nothing with « @ ».
 */
export function browserStep(s: { kind: 'page' | 'link' | 'button'; page?: string; href?: string; text?: string; inRow?: boolean }): string | null {
  const name = (x: string | undefined) => (x && /^[a-z][a-z0-9-]{0,29}$/i.test(x) ? x.toLowerCase() : '');
  if (s.kind === 'page') {
    const p = name(s.page);
    return p ? `Page ${p}` : null;
  }
  if (s.kind === 'link') {
    // « #/<page>/… » in the preview; « /<boutique>/<page>/… » on the site (like web lib/watch › page)
    const h = (s.href ?? '').replace(/^https?:\/\/[^/]+/, '').replace(/^#?\/?/, '');
    const parts = h.split(/[?#]/)[0].split('/').filter(Boolean);
    const p = name(parts.length > 1 && !isAppPage(parts[0]) && !isPublicRoot(parts[0]) ? parts[1] : parts[0]);
    return p ? `Lien → ${p}` : 'Lien';
  }
  if (s.inRow) return 'Bouton dans une ligne';
  const t = (s.text ?? '').replace(/\s+/g, ' ').trim();
  // a long text is a card or a sentence with data in it, not a button's own words (S-15e review)
  if (!t || t.length > BUTTON_WORDS || /@/.test(t) || !/\p{L}/u.test(t)) return 'Bouton';
  return `Bouton « ${t.replace(/\d+/g, '#')} »`.slice(0, STEP_LEN);
}

/** S-15e: the « Copier pour Claude » text of an error group: message, where, version, steps; paste it and say « fix ». */
export function errorForClaude(g: DoctorErrorGroup): string {
  const s = g.sample;
  const lines = [
    `Erreur Pilotix (Doctor › Erreurs sur 30 jours) — ${g.level === 'error' ? 'erreur' : 'avertissement'}`,
    `Message : ${g.message}`,
    `Où : ${g.source}${s ? ` · page ${s.page} · ${s.device === 'phone' ? 'téléphone' : 'ordinateur'} · ${s.copy === 'app' ? "l'app téléphone" : s.copy === 'extension' ? "l'extension Chrome" : 'le site'} · rôle ${s.role}` : ''}`,
    `Version : 1re fois ${g.firstVersion} · dernière ${g.lastVersion}${s?.site ? ` · site ${s.site}` : ''}`,
    `Vue ${g.count} fois du ${g.firstAt} au ${g.lastAt} · ${g.people} personne(s) · ${g.shops} boutique(s)${g.isNew ? ' · nouvelle depuis la mise à jour' : ''}${g.cameBack ? ' · revenue après Résolu' : ''}`,
  ];
  if (s?.steps.length) lines.push('Derniers pas avant l’erreur :', ...s.steps.map((x, i) => `${i + 1}. ${x}`));
  lines.push('', 'Trouve la cause dans le code de Pilotix et corrige-la (AGENTS.md).');
  return lines.join('\n');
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
    /** S-08a: the database's week from the Doctor's measures (size, growth, cache hit, busiest hour's commits) */
    dbWeek?: DbWeek;
  };
  jobs: DoctorJob[];
  /** S-11d: the failed jobs of the last 7 days, the newest first (at most 100) */
  failedJobs?: DoctorFailedJob[];
  /** S-11d: each queue's backlog (absent: no Redis) */
  queues?: DoctorQueue[];
  /** S-14b: the services stopped in the last 7 days, the ones stopped now first */
  breakers?: DoctorBreaker[];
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
  /** R-07b: the phone apps in use, the newest build first; null: Redis cannot be read now (server appbuilds.ts) */
  apps?: DoctorAppBuild[] | null;
  /** S-03a: what each small memory cache answered; null: Redis cannot be read now (server cachestats.ts) */
  caches?: DoctorCache[] | null;
}

/** The server's small memory caches whose reads are counted (S-03a; how long each keeps: core › CACHE_MS). */
export const CACHE_NAMES = ['sessions', 'shops', 'settings', 'rights', 'boards', 'system'] as const;
export type CacheName = (typeof CACHE_NAMES)[number];

/** One cache's reads: answered from memory (hits), read again from the database (misses). */
export interface DoctorCache {
  name: CacheName;
  /** how long an answer is kept, ms (0: this cache is off) */
  keptMs: number;
  today: { hits: number; misses: number };
  /** today and the 6 days before */
  week: { hits: number; misses: number };
}

/** One build of the phone app: how many login sessions use it (each counted under the last build it was seen with). */
export interface DoctorAppBuild {
  /** 0: an app made before it could say its build */
  build: number;
  /** sessions seen in the last 7 days */
  week: number;
  /** and in the last 30 days */
  month: number;
  /** the last day one was seen (YYYY-MM-DD, Algiers) */
  lastDay: string;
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
