// Pilotix shield (ledger P1-00, ROADMAP Phase 1 item 7): switch off one dangerous door of the server in a minute, with
// no deploy and no restart. A plain system, no AI inside.
//   - A shield = a method (or any) + a path (exact, or a prefix ending in `*`), a reason and an end time (24 h at most:
//     it lifts itself).
//   - « Surveiller » (watch): counts and logs what it would block, blocks nothing. « Bloquer » (block): 503 with a plain
//     French message and Retry-After.
//   - Kept in platform.shields (step p047); every server process reads the live ones again every 10 s and checks them
//     early in each request (apps/server/src/shields.ts, an `onRequest` hook): both doors (Cloudflare and
//     direct.<platform>) reach the same hook.
//   - Never: /api/health, the Pilotix team's login, the shield actions themselves and what the control room needs to show
//     them (PROTECTED below). A shield that would cover one is refused, and a request to one is never stopped.
//   - Every change goes to the control room's journal (procs.ts › p.shields.*).
import type { Tenancy } from './tenancy';

export type ShieldMode = 'watch' | 'block';
export const SHIELD_MODES: readonly ShieldMode[] = ['watch', 'block'];
/** `*` = any method. */
export const SHIELD_METHODS = ['*', 'GET', 'POST', 'PUT', 'PATCH', 'DELETE'] as const;
export type ShieldMethod = (typeof SHIELD_METHODS)[number];

export const SHIELD_LIMITS = {
  pathMax: 200,
  reasonMin: 3,
  reasonMax: 300,
  /** the end time: 5 minutes at least, 24 h at most */
  minutesMin: 5,
  minutesMax: 24 * 60,
  /** live shields at once */
  activeMax: 20,
  /** how often every server process reads them again */
  refreshMs: 10_000,
} as const;

/** The table (platform step p047_shields). */
export const SHIELDS_SQL = `
CREATE TABLE IF NOT EXISTS platform.shields (
  id          bigserial PRIMARY KEY,
  method      text        NOT NULL,
  path        text        NOT NULL,
  mode        text        NOT NULL CHECK (mode IN ('watch', 'block')),
  reason      text        NOT NULL,
  ends_at     timestamptz NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  created_by  text        NOT NULL DEFAULT '',
  lifted_at   timestamptz,
  lifted_by   text,
  hits        bigint      NOT NULL DEFAULT 0,
  last_hit_at timestamptz
);
CREATE INDEX IF NOT EXISTS shields_live ON platform.shields (ends_at) WHERE lifted_at IS NULL;
`;

export interface Shield {
  id: number;
  method: ShieldMethod;
  /** normalized: lower case, starts with /api/, a prefix ends in `*` */
  path: string;
  mode: ShieldMode;
  reason: string;
  endsAt: string;
  createdAt: string;
  createdBy: string;
  liftedAt: string | null;
  liftedBy: string | null;
  /** requests it caught (watched or blocked), every server process together, written every 10 s */
  hits: number;
  lastHitAt: string | null;
}

/**
 * The doors a shield can never close: the server's health check, the Pilotix team's login, the shield actions and the
 * two calls the control room makes to show its pages (who is logged in, the menu's counts). `prefix` = everything
 * under it.
 */
const PROTECTED: { path: string; prefix: boolean }[] = [
  { path: '/api/health', prefix: false },
  { path: '/api/platform/auth/', prefix: true },
  { path: '/api/platform/rpc/p.shields.', prefix: true },
  { path: '/api/platform/rpc/p.me', prefix: false },
  { path: '/api/platform/rpc/p.dashboard', prefix: false },
  // the control room's own health views (Doctor, Sauvegardes): what tells the owner a shield went wrong
  { path: '/api/platform/doctor', prefix: false },
  { path: '/api/platform/health', prefix: false },
];

/**
 * A request's path as a shield sees it: no query, percent-escapes opened, `.` and `..` resolved, no double or trailing
 * slash, lower case, and a shop's own links (/api/s/<shop>/…) the same as the first shop's (/api/…): one shield covers
 * the door in every shop, whatever way of writing it the caller chose.
 */
export function shieldRequestPath(url: string, keepDots = false): string {
  // an absolute-form request line (GET http://host/api/… HTTP/1.1): Fastify still routes it, so the shield reads its path
  let p = String(url ?? '').replace(/^[a-z][a-z0-9+.-]*:\/\/[^/?#]*/i, '').split(/[?#]/, 1)[0];
  try {
    p = decodeURIComponent(p);
  } catch {
    /* a broken escape: as it came */
  }
  p = p.replace(/\\/g, '/');
  const out: string[] = [];
  for (const seg of p.split('/')) {
    if (!seg || (seg === '.' && !keepDots)) continue;
    // keepDots: the path as the router reads it (it never resolves « . » / « .. »), see shieldFor
    if (seg === '..' && !keepDots) out.pop();
    else out.push(seg);
  }
  let path = `/${out.join('/')}`.toLowerCase();
  path = path.replace(/^\/api\/s\/[^/]+(?=\/|$)/, '/api');
  return path;
}

/** Is this request path a door no shield may close? */
export function shieldProtected(path: string): boolean {
  const p = path.endsWith('/') ? path : `${path}/`;
  return PROTECTED.some((x) => (x.prefix ? p.startsWith(x.path) || p === x.path : p === `${x.path}/`));
}

/** Would a shield with this (normalized) path cover a protected door? */
export function shieldCoversProtected(path: string): boolean {
  if (!path.endsWith('*')) return shieldProtected(path);
  const pre = path.slice(0, -1);
  // the prefix itself is under a protected door, or a protected door is under the prefix
  return shieldProtected(pre) || PROTECTED.some((x) => x.path.startsWith(pre) || (x.prefix && pre.startsWith(x.path)));
}

/**
 * The path a person typed, checked: starts with /api/, a prefix only as a final `*`, written for every shop (no
 * /api/s/<shop>/), never a protected door. Returns the normalized path or throws a French sentence.
 */
export function cleanShieldPath(raw: string): string {
  const s = String(raw ?? '').trim();
  if (!s) throw new Error('Écrivez le chemin à fermer, par exemple /api/hooks/orders/*');
  if (s.length > SHIELD_LIMITS.pathMax) throw new Error(`Chemin trop long (${SHIELD_LIMITS.pathMax} caractères au plus)`);
  if (/[?#\s]/.test(s)) throw new Error('Le chemin seul, sans espace, sans ? ni #');
  const star = s.endsWith('*');
  if (s.slice(0, -1).includes('*') || (!star && s.includes('*'))) throw new Error('Une seule * et seulement à la fin (« tout ce qui commence par »)');
  const body = star ? s.slice(0, -1) : s;
  let path = shieldRequestPath(body);
  // « /api/hooks/ * » keeps its slash: everything under /api/hooks/, not /api/hooksX
  if (star && body.endsWith('/') && path !== '/') path = `${path}/`;
  if (/^\/api\/s\//.test(body.toLowerCase())) throw new Error('Un bouclier couvre toutes les boutiques : écrivez le chemin sans /s/<boutique>');
  if (!path.startsWith('/api/') || path.length <= '/api/'.length) throw new Error('Le chemin commence par /api/ et nomme une porte (pas toute l’API)');
  const out = star ? `${path}*` : path;
  if (shieldCoversProtected(out)) throw new Error('Cette porte ne peut pas être fermée : /api/health, la connexion de l’équipe Pilotix et les pages des boucliers restent toujours ouvertes');
  return out;
}

/** Does this live shield catch this request? (`path` from shieldRequestPath) */
export function shieldCatches(s: Pick<Shield, 'method' | 'path' | 'endsAt' | 'liftedAt'>, method: string, path: string, now: number): boolean {
  if (s.liftedAt || Date.parse(s.endsAt) <= now) return false;
  const m = String(method ?? '').toUpperCase();
  // a browser's CORS check does nothing by itself: never stopped (else the browser hides the 503's message)
  if (m === 'OPTIONS') return false;
  // HEAD is answered by the GET route
  if (s.method !== '*' && s.method !== m && !(s.method === 'GET' && m === 'HEAD')) return false;
  if (shieldProtected(path)) return false;
  return s.path.endsWith('*') ? path.startsWith(s.path.slice(0, -1)) : path === s.path;
}

/** The shield for this request, if any: a « Bloquer » one wins over a « Surveiller » one. */
export function shieldFor<S extends Pick<Shield, 'method' | 'path' | 'endsAt' | 'liftedAt' | 'mode'>>(list: readonly S[], method: string, url: string, now: number): S | null {
  if (!list.length) return null;
  const path = shieldRequestPath(url);
  // the router does not resolve « . » / « .. » (/api/hooks/orders/%2e%2e still reaches hooks/orders/:channel): a shield
  // catches the request when it covers either way of reading it, unless the resolved one is a protected door (review
  // P1-00, round 2)
  const literal = shieldRequestPath(url, true);
  const both = literal !== path && !shieldProtected(path);
  let watch: S | null = null;
  for (const s of list) {
    if (!shieldCatches(s, method, path, now) && (!both || !shieldCatches(s, method, literal, now))) continue;
    if (s.mode === 'block') return s;
    watch ??= s;
  }
  return watch;
}

/** Seconds a caller should wait before trying again: until the shield ends, an hour at most, a minute at least. */
export const shieldRetryAfter = (s: Pick<Shield, 'endsAt'>, now: number) => Math.max(60, Math.min(3600, Math.ceil((Date.parse(s.endsAt) - now) / 1000)));

/** The message a blocked request receives. */
export const SHIELD_MESSAGE = 'Cette fonction de Pilotix est fermée un moment pour la sécurité. Réessayez un peu plus tard.';

const iso = (v: unknown) => (v == null ? null : new Date(v as string).toISOString());
export function shieldRow(r: any): Shield {
  return {
    id: Number(r.id),
    method: r.method,
    path: r.path,
    mode: r.mode,
    reason: r.reason,
    endsAt: iso(r.ends_at)!,
    createdAt: iso(r.created_at)!,
    createdBy: r.created_by ?? '',
    liftedAt: iso(r.lifted_at),
    liftedBy: r.lifted_by ?? null,
    hits: Number(r.hits ?? 0),
    lastHitAt: iso(r.last_hit_at),
  };
}

/** The live shields (not lifted, not ended), what every server process applies. */
export async function activeShields(t: Tenancy, now: number): Promise<Shield[]> {
  const rows = await t.platform.query(`SELECT * FROM platform.shields WHERE lifted_at IS NULL AND ends_at > $1::timestamptz ORDER BY id`, [new Date(now).toISOString()]);
  return rows.map(shieldRow);
}

/** The control room's list: the live ones, then the last 20 that ended or were lifted. */
export async function listShields(t: Tenancy, now: number): Promise<{ active: Shield[]; ended: Shield[] }> {
  const at = new Date(now).toISOString();
  const active = await activeShields(t, now);
  const ended = (await t.platform.query(`SELECT * FROM platform.shields WHERE lifted_at IS NOT NULL OR ends_at <= $1::timestamptz ORDER BY id DESC LIMIT 20`, [at])).map(shieldRow);
  return { active, ended };
}

/** Adds what each server process counted since its last write (one row per shield). */
export async function addShieldHits(t: Tenancy, counts: ReadonlyMap<number, number>, now: number): Promise<void> {
  for (const [id, n] of counts)
    if (n > 0) await t.platform.query(`UPDATE platform.shields SET hits = hits + $2, last_hit_at = $3::timestamptz WHERE id = $1`, [id, n, new Date(now).toISOString()]);
}
