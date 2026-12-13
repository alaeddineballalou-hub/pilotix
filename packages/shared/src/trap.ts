// Trap alarm (ledger P1-01, ROADMAP Phase 1 item 8): one fake API key and one fake API address per copy of Pilotix that
// people can download (the web app's files, the Chrome extension, the phone app). Pilotix itself never sends them and
// no screen, button or link leads to them: only someone reading the downloaded code finds them. A request that carries
// one gets a plain « not found » and the Doctor raises an alarm with the address it came from (apps/server/src/trap.ts).
// Never a real secret: these keys open nothing anywhere. No scrambling of the code (the Chrome Web Store forbids it).
// The extension (apps/extension/background.js) and the phone app (mobile/www/door.js) keep a literal copy of their own pair: scripts/trap-test.mjs
// checks that they are the same as here.

export const TRAP_COPIES = ['web', 'extension', 'app'] as const;
export type TrapCopy = (typeof TRAP_COPIES)[number];

/** Fake keys: shaped like a key so they look worth trying, random so nothing real ever carries them. One constant per
 *  copy, so a copy's built files carry its own pair only (an unused object is dropped by the build, a used one whole). */
export const TRAP_WEB_KEY = 'plx_live_m4A-uTtKUDY53z7COvabgn_b';
export const TRAP_EXTENSION_KEY = 'plx_live_cL0mMCKhVBRevOjsqTYn5Gqe';
export const TRAP_APP_KEY = 'plx_live_jdLvvnAMkm9fG5eKeSQ_srE9';
/** Fake addresses on Pilotix's own server: no route answers them (scripts/trap-test.mjs checks that none ever will). */
export const TRAP_WEB_PATH = '/api/internal/export';
export const TRAP_EXTENSION_PATH = '/api/internal/sync';
export const TRAP_APP_PATH = '/api/internal/backup';

export const TRAP_KEYS: Readonly<Record<TrapCopy, string>> = { web: TRAP_WEB_KEY, extension: TRAP_EXTENSION_KEY, app: TRAP_APP_KEY };
export const TRAP_PATHS: Readonly<Record<TrapCopy, string>> = { web: TRAP_WEB_PATH, extension: TRAP_EXTENSION_PATH, app: TRAP_APP_PATH };

export const TRAP_LIMITS = Object.freeze({
  /** one journal line per address and copy at most this often (a robot trying the key in a loop writes one line) */
  journalEveryMs: 10 * 60_000,
  /** and at most this many journal lines a minute, all addresses together (the rest counted in memory only) */
  journalPerMinute: 20,
  /** the Doctor's alarm shows the journal lines of the last 24 h */
  doctorWindowMs: 24 * 3_600_000,
});

export interface TrapHit {
  copy: TrapCopy;
  /** what gave it away: the fake key (in a header or the address's query) or the fake address itself */
  how: 'key' | 'address';
}

/** The request's headers that could carry a key (a person trying the key puts it in one of these, or in the query). */
const KEY_HEADERS = ['authorization', 'x-api-key', 'x-pilotix-key', 'x-access-token', 'api-key', 'cookie'] as const;

/**
 * Is this request someone using a trap? `url` as the server got it (path + query), `headers` lower-case as Node gives
 * them; `path`: the request's path already cleaned by the server (escapes opened, double slashes and « .. » resolved,
 * a shop's /api/s/<shop>/… read as /api/…: core › shieldRequestPath), else only the query and a last slash dropped.
 * Cheap: a few string searches, so it can run first on every request.
 */
export function trapHit(url: string, headers: Record<string, unknown> | undefined, cleanPath?: string): TrapHit | null {
  const u = String(url ?? '');
  const q = u.indexOf('?');
  let path = (cleanPath ?? (q < 0 ? u : u.slice(0, q))).toLowerCase();
  while (path.length > 1 && path.endsWith('/')) path = path.slice(0, -1);
  for (const copy of TRAP_COPIES) {
    const p = TRAP_PATHS[copy];
    if (path === p || path.startsWith(`${p}/`)) return { copy, how: 'address' };
  }
  let carried = q < 0 ? '' : u.slice(q);
  if (carried.includes('%'))
    try {
      carried = decodeURIComponent(carried);
    } catch {
      /* a broken escape: as it came */
    }
  if (headers)
    for (const h of KEY_HEADERS) {
      const v = headers[h];
      if (typeof v === 'string') carried += `\n${v}`;
      else if (Array.isArray(v)) carried += `\n${v.join('\n')}`;
    }
  if (!carried.includes('plx_live_')) return null;
  for (const copy of TRAP_COPIES) if (carried.includes(TRAP_KEYS[copy])) return { copy, how: 'key' };
  return null;
}
