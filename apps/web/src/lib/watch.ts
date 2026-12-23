/**
 * The browser watcher (Control room › Doctor): what goes wrong on people's screens, told to the server so the owner
 * sees it before anyone complains.
 * - an error on a page (uncaught, a promise nobody waited for, a page that crashed),
 * - a loop: the same action asked again and again (the Accueil bug of Nov. 2026 asked stats.overview ~60 times a
 *   second without end),
 * - a slow action (over 8 s),
 * - a cut (« coupure »): the server could not be reached from this screen for 10 s or more — when it started and
 *   ended, and whether the device itself had lost internet or had internet but could not reach Pilotix (owner's ask,
 *   14 Nov 2026: cuts seen in Algeria while the server and Cloudflare were fine).
 * - the backup door (« porte de secours », lib/door): each move to it and back, with why.
 * A cut and a move to the backup door also carry the road test (lib/roads, 27 Nov 2026): which roads still answered from
 * this screen at that moment, so the owner sees where the road was cut (Control room › Doctor › Coupures).
 * The same problem is told once per 10 minutes per screen; at most 10 a send, every 20 s; nothing in the demo.
 */
import { appPiecePage, browserStep, extPage, isAppPage, isPublicRoot, roadVerdict, STEPS_MAX, type AppErrorItem, type DoctorCopy, type ExtErrorItem, type RoadTest } from '@pilotix/shared';

type Kind = 'error' | 'loop' | 'slow' | 'cut' | 'door';
export interface ClientReport {
  kind: Kind;
  page: string;
  message: string;
  device: 'phone' | 'computer';
  /** a cut or a move to the backup door: what still answered from this screen (lib/roads) */
  roads?: RoadTest;
  /** a cut: when it started and ended on this screen (ms) */
  start?: number;
  end?: number;
  /** S-15e: an error: the last steps on this screen before it (no personal data: shared browserStep) */
  steps?: string[];
  /** S-15e: an error: the site in a browser, or the phone app's window */
  copy?: DoctorCopy;
  /** S-15e2: an error: this site's own version (its build's git sha, deploy/web.Dockerfile); absent outside that build */
  site?: string;
}

/** S-15e2: the site's version, set by the server's build only (a git sha), so its error is matched with the right maps. */
const SITE_VERSION = /^[0-9a-f]{7,40}$/.test(String(import.meta.env.VITE_APP_VERSION ?? '')) ? String(import.meta.env.VITE_APP_VERSION) : '';

// ---------------------------------------------------------------- S-15e: the last steps before an error
const steps: string[] = [];
function noteStep(s: string | null) {
  if (!s || steps[steps.length - 1] === s) return;
  steps.push(s);
  if (steps.length > STEPS_MAX) steps.splice(0, steps.length - STEPS_MAX);
}
/** A click: a link by the page it opens, a button by its own words (never one in a list's line: shared browserStep). */
function noteClick(e: Event) {
  const t = e.target as Element | null;
  const el = t && typeof t.closest === 'function' ? t.closest('a[href],button,[role="button"],.pxp-card') : null;
  if (!el) return;
  if (el.tagName === 'A') return noteStep(browserStep({ kind: 'link', href: el.getAttribute('href') ?? '' }));
  // a card that acts as a button (role=button, or the phone's order card; not a <button>) holds a whole order (a customer's name): never its words;
  // a <button>: its own words, never its title (a phone hides there) — S-15e review
  const inRow = el.tagName !== 'BUTTON' || !!el.closest('tr,li,[role="row"],[role="listitem"],[data-private]');
  noteStep(browserStep({ kind: 'button', inRow, text: inRow ? '' : el.getAttribute('aria-label') || el.textContent || '' }));
}
const notePage = () => noteStep(browserStep({ kind: 'page', page: page() }));
const copy = (): 'site' | 'app' => (typeof navigator !== 'undefined' && /\bPilotixApp\b/.test(navigator.userAgent) ? 'app' : 'site');

/** What a report may carry besides its sentence. */
export type ReportExtra = Pick<ClientReport, 'roads' | 'start' | 'end'>;

const QUIET_MS = 10 * 60_000;
const LOOP_WINDOW_MS = 10_000;
/** The same action this many times in 10 s from one screen: a loop (normal pages ask each thing a few times). */
export const LOOP_AT = 40;
export const SLOW_MS = 8_000;

const queue: ClientReport[] = [];
const told = new Map<string, number>();
const calls = new Map<string, number[]>();
let sender: ((items: ClientReport[]) => Promise<unknown>) | null = null;

/**
 * The page on this screen: « #/<page>/… » in the preview, the real address on the site (pilotix.online/<boutique>/<page>/…:
 * lib/route), where the address has no « # » (before 27 Nov 2026 every report from the site said « accueil »).
 */
function page(): string {
  const h = location.hash.replace(/^#\/?/, '');
  if (h && !h.startsWith('porte=')) return (h.split(/[/?]/)[0] || 'accueil').slice(0, 40);
  const p = location.pathname.split('/').filter(Boolean);
  const w = p.length && !isAppPage(p[0]) && !isPublicRoot(p[0]) ? p[1] : p[0];
  return (w || 'accueil').slice(0, 40);
}
const device = (): 'phone' | 'computer' => (typeof matchMedia === 'function' && matchMedia('(max-width: 760px)').matches ? 'phone' : 'computer');

/** Noise that is not Pilotix's: browser extensions, the resize-observer warning, a phone without network. */
function noise(message: string, stack = ''): boolean {
  return (
    /extension:\/\//.test(stack) ||
    /ResizeObserver loop/.test(message) ||
    /^(Script error\.?|Load failed|Failed to fetch|NetworkError when attempting to fetch resource\.?)$/.test(message.trim())
  );
}

export function report(kind: Kind, message: string, extra?: ReportExtra) {
  message = message.replace(/\s+/g, ' ').trim().slice(0, 300);
  if (!message) return;
  const p = page();
  const key = `${kind}|${p}|${message.replace(/\d+/g, '#')}`;
  const now = Date.now();
  if (now - (told.get(key) ?? 0) < QUIET_MS) return;
  told.set(key, now);
  if (told.size > 300) for (const [k, t] of told) if (now - t > QUIET_MS) told.delete(k);
  const ctx = kind === 'error' ? { steps: [...steps], copy: copy(), ...(SITE_VERSION ? { site: SITE_VERSION } : {}) } : {};
  if (queue.length < 30) queue.push({ kind, page: p, message, device: device(), ...ctx, ...extra });
}

/** Every action asked (lib/backend's rpc): counts it for the loop check, and reports a slow one. */
export function noteCall(name: string, ms: number) {
  const now = Date.now();
  const t = (calls.get(name) ?? []).filter((x) => now - x < LOOP_WINDOW_MS);
  t.push(now);
  calls.set(name, t);
  if (t.length >= LOOP_AT) {
    report('loop', `${name} demandé ${t.length} fois en 10 s`);
    calls.set(name, []);
  }
  if (ms >= SLOW_MS) report('slow', `${name} a pris ${Math.round(ms / 1000)} s`);
}

/**
 * S-15e3: the Chrome extension's errors (shared extErrorItems: checked, steps through browserStep) as this screen's
 * reports, copy « extension ». Sent at once by the caller (ui/ExtBridgeHost), not queued: the extension forgets them
 * only once the server took them.
 */
export function extensionReports(items: ExtErrorItem[]): ClientReport[] {
  return items.slice(0, 10).map((e) => ({ kind: 'error', page: extPage(e.piece), message: e.message, device: device(), steps: e.steps, copy: 'extension' }));
}

/**
 * S-15e4: the phone app's own errors (its start page, its offline page, its Android code; shared appErrorItems) as this
 * screen's reports, copy « app », page « app-<piece> ». Sent at once by lib/appErrors, not queued: the app forgets them
 * only once the server took them.
 */
export function appReports(items: AppErrorItem[]): ClientReport[] {
  return items.slice(0, 10).map((e) => ({ kind: 'error', page: appPiecePage(e.piece), message: e.message, device: device(), steps: e.steps, copy: 'app' }));
}

/** A page's own error (the error box of a page that crashed). */
export function reportCrash(e: unknown) {
  const err = e as { message?: string; stack?: string };
  const msg = String(err?.message ?? e ?? '');
  if (!noise(msg, String(err?.stack ?? ''))) report('error', firstLine(msg, err?.stack));
}

function firstLine(msg: string, stack?: string): string {
  // the message and where it happened (the first line of the stack that is ours), without the address
  const at = (stack ?? '').split('\n').find((l) => /\/assets\/|\/src\//.test(l));
  const where = at ? at.replace(/^\s*at\s+/, '').replace(/https?:\/\/[^/\s)]+/g, '').trim() : '';
  return where ? `${msg} — ${where}` : msg;
}

/** Starts listening (once). `send`: the server's door; without it (the demo) nothing leaves the page. */
export function startWatch(send: (items: ClientReport[]) => Promise<unknown>) {
  if (sender) return;
  sender = send;
  // S-15e: the steps (the page opened, the links and buttons pressed), kept on this screen only, sent with an error
  notePage();
  window.addEventListener('hashchange', notePage);
  window.addEventListener('popstate', notePage);
  document.addEventListener('click', noteClick, true);
  window.addEventListener('error', (e) => {
    const err = e.error as { stack?: string } | undefined;
    if (!e.message || noise(e.message, String(err?.stack ?? e.filename ?? ''))) return;
    report('error', firstLine(e.message, err?.stack));
  });
  window.addEventListener('unhandledrejection', (e) => {
    const r = e.reason as { message?: string; stack?: string; status?: number } | undefined;
    // a refused or failed request is already shown to the person and logged by the server: not a page bug
    if (r && typeof r === 'object' && 'status' in r) return;
    const msg = String(r?.message ?? r ?? '');
    if (!noise(msg, String(r?.stack ?? ''))) report('error', firstLine(msg, r?.stack));
  });
  setInterval(() => void flush(), 20_000);
}

async function flush() {
  if (!sender || !queue.length) return;
  const items = queue.splice(0, 10);
  try {
    await sender(items);
  } catch {
    /* the watcher never bothers anyone: what could not be sent is dropped */
  }
}

// ---------------------------------------------------------------- coupures (cuts)
/** Fired on window at every request that got no answer (lib/door listens). */
export const NET_FAIL = 'px:netfail';
/** A cut shorter than this is not told (one lost request on a moving phone is not a cut). */
export const CUT_MIN_MS = 10_000;
const PROBE_MS = 15_000;
let cut: { start: number; why: string; offline: boolean; probe: string; timer: ReturnType<typeof setInterval> | null; roads: RoadTest | null } | null = null;

const hms = (t: number) => new Date(t).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
function lasted(ms: number): string {
  const s = Math.round(ms / 1000);
  return s < 60 ? `${s} s` : s < 3600 ? `${Math.floor(s / 60)} min ${s % 60} s` : `${Math.floor(s / 3600)} h ${Math.floor((s % 3600) / 60)} min`;
}
function connection(): string {
  const c = (navigator as unknown as { connection?: { type?: string; effectiveType?: string } }).connection;
  return [c?.type, c?.effectiveType].filter(Boolean).join(' ') || 'réseau inconnu';
}

/**
 * A request to the server failed (nothing answered, or Cloudflare could not reach the server: `why`).
 * `probe`: an address of the server to test every 15 s until it answers again.
 */
export function noteNetFail(why: string, probe: string) {
  // the backup door checks the roads (lib/door: the main address cut while the backup door answers)
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(NET_FAIL));
  if (typeof navigator !== 'undefined' && navigator.onLine === false && cut) cut.offline = true;
  if (cut) return;
  cut = { start: Date.now(), why, offline: typeof navigator !== 'undefined' && navigator.onLine === false, probe, timer: null, roads: null };
  cut.timer = setInterval(() => {
    if (!cut) return;
    if (navigator.onLine === false) cut.offline = true;
    fetch(`${cut.probe}${cut.probe.includes('?') ? '&' : '?'}cut=${Date.now()}`, { cache: 'no-store' })
      .then((r) => {
        if (r.status < 500) noteNetOk();
      })
      .catch(() => {});
  }, PROBE_MS);
}

/**
 * The road test during the cut in progress (lib/door runs it on the live site). The first one that saw something cut is
 * kept: a later one may only see the end of the cut.
 */
export function noteRoads(roads: RoadTest) {
  if (!cut) return;
  if (!cut.roads || roadVerdict(cut.roads) === 'ok') cut.roads = roads;
}

/** The server answered: a cut in progress is over (told when it lasted 10 s or more). */
export function noteNetOk() {
  if (!cut) return;
  const c = cut;
  cut = null;
  if (c.timer) clearInterval(c.timer);
  const end = Date.now();
  if (end - c.start < CUT_MIN_MS) return;
  const where = c.offline ? "l'appareil n'avait plus internet" : 'internet marchait, Pilotix ne répondait pas';
  const message = `Coupure de ${lasted(end - c.start)} (${hms(c.start)} → ${hms(end)}) · ${where} · ${c.why} · ${connection()}`;
  // every cut is told (no 10-minute quiet: each one is a fact with its own time), at most 30 waiting
  if (queue.length < 30) queue.push({ kind: 'cut', page: page(), message: message.slice(0, 300), device: device(), start: c.start, end, ...(c.roads ? { roads: c.roads } : {}) });
}

/** Tests only. */
export const _watch = { queue, told, calls, steps, flush, reset: () => (queue.splice(0), steps.splice(0), told.clear(), calls.clear(), cut?.timer && clearInterval(cut.timer), (cut = null)) };
