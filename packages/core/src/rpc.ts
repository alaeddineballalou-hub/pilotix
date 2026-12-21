import { type Business, expandRoles, featureOn, hasAnyRole, procFeature, Role, Session, soonHas } from '@pilotix/shared';
import { z, ZodTypeAny } from 'zod';
import './zodtexts';
import type { Db } from './db';
import type { Tenancy } from './platform/tenancy';
import type { SettingsMap } from './settings';

/** An error the app can show as-is (in French — the app translates known codes). */
export class AppError extends Error {
  constructor(
    public code: 'bad_request' | 'forbidden' | 'not_found' | 'conflict' | 'unauthorized' | 'payment_required',
    message: string,
  ) {
    super(message);
  }
}
export const bad = (m: string) => new AppError('bad_request', m);
export const forbidden = (m = 'Accès refusé') => new AppError('forbidden', m);
export const notFound = (m = 'Introuvable') => new AppError('not_found', m);

export interface LiveEvent {
  /** inbox: a line in some people's bell (data: { to: told now, quiet: their line changed, no sound }) */
  type: 'order' | 'orderNote' | 'orders' | 'presence' | 'chat' | 'sav' | 'stock' | 'settings' | 'inbox' | 'rdv' | 'lead';
  id?: number;
  data?: unknown;
  /** the boutique it happened in (set by the server: a person with several boutiques hears of all of them) */
  shop?: number;
  /** Agency inbox events go only to the named profiles in the destination shop. */
  privateInbox?: boolean;
  /** Order IDs used by the server to notify the agencies that work on them. */
  orderIds?: number[];
}

/** The shop a request works for, on a server that hosts several shops (missing = a single-shop install or the preview). */
export interface ShopCtx {
  id: number;
  /** its name on the platform, also the first part of its links (site/<store>/<page>, /api/s/<store>/…) */
  slug: string;
  /** shop #1, the server owner's (schema "public") */
  primary: boolean;
  /** null = every feature */
  features: string[] | null;
  /** « Bientôt » (control room › Réglages): what its plan includes but Pilotix keeps closed for now (off in `features`) */
  soon?: string[];
  /** unpaid or suspended: only the user's own account answers (the app shows the lock screen) */
  locked: boolean;
  /** the demo shop (fake data, nothing leaves the server) */
  demo: boolean;
  /** active accounts the plan allows (null = no limit) */
  maxUsers: number | null;
  /** active livreurs the plan allows (null = no limit) */
  maxDrivers: number | null;
  /** a store, or a partner's own space: a confirmation agency or a marketer (missing = a store) */
  kind?: 'store' | 'agency' | 'marketer';
  /** its public code (others type it to find it) */
  code?: string | null;
  /** a store's kind of business (shared business.ts; missing = « produits »): a service has Leads instead of orders */
  business?: Business;
}

export interface Ctx {
  db: Db;
  session: Session;
  shop?: ShopCtx;
  now: () => number;
  /** Tell connected screens that something changed. */
  emit: (e: LiveEvent) => void;
  /** Server-only abilities (courier APIs, Meta). Missing in the browser preview. */
  server?: ServerHooks;
  /**
   * The whole server's data (the platform and every shop's schema), for what joins two shops (a confirmation agency and
   * the stores it works for). Missing in the browser preview and on a single-shop install.
   */
  t?: Tenancy;
  /**
   * In a confirmation agency's space: the seller (store) its person works on now — one store, or 'all' of them (the
   * picker at the top of the page). The work on orders runs in that store (modules/agencywork.ts).
   */
  seller?: number | 'all';
  /** Internal team scope for agency delivery statistics (seller profile IDs). */
  deliveryStatsTeams?: { id:string; name:string; agentIds:number[] }[];
  deliveryStatsRestricted?: boolean;
  /**
   * In a store, for an agency's chief or chef d'équipe: the agency's teams he may look at one by one, its people by their
   * ids in the agency (agencywork.ts › storeCtx: En cours › Statistiques, « Par équipe »).
   */
  agencyTeams?: SettingsMap['teams'];
  /**
   * In a store, for someone with several boutiques: « Toutes les boutiques » ('all', each one answering, put together) or
   * one of their other boutiques, whose order is open on screen (its work runs there, as their account there):
   * modules/boutiquework.ts.
   */
  boutique?: number | 'all';
  /** The server's way to act inside another shop (its live updates, its couriers): that shop's ctx for one of its accounts. */
  otherShop?: (shopId: number, profileId: number) => Promise<Ctx>;
  /**
   * Dellal's AI when it runs inside the page (the Pilotix preview opened in Claude): Claude answers through the page, with
   * no API key, and runs Dellal's tools itself through `runTool` (the same tool code as on the server). Only that preview
   * sets it; on the server, Dellal uses `server.dellal`.
   */
  dellalAi?: DellalPageAi;
}

/** One answer from the page's Claude. Tools run inside the call through `runTool`, so the answer is the final text. */
export type DellalPageAi = ((req: {
  model: string;
  system: string;
  messages: { role: 'user' | 'assistant'; content: any }[];
  tools: readonly { name: string; description: string; input_schema: unknown }[];
  max_tokens: number;
  runTool: (name: string, input: any) => Promise<any>;
}) => Promise<{ content: { type: 'text'; text: string }[]; stop_reason: string; usage?: { input_tokens: number; output_tokens: number } }>) & {
  /** this page's Claude can look at pictures (a customer's photo, compared with the catalogue's, before Dellal answers) */
  sees?: boolean;
};

export interface ServerHooks {
  courier: (action: string, args: unknown, ctx: Ctx) => Promise<unknown>;
  meta: (action: string, args: unknown, ctx: Ctx) => Promise<unknown>;
  /** Dellal (AI sales agent): 'complete' (the AI), 'send' (a message to WhatsApp / Messenger / Instagram / TikTok), 'ping'. */
  dellal?: (action: string, args: unknown, ctx: Ctx) => Promise<unknown>;
  /** Linked accounts (Pilot AI › Comptes): 'test' (tries a linked Facebook / TikTok account now, line by line). */
  social?: (action: string, args: unknown, ctx: Ctx) => Promise<unknown>;
  /**
   * The shop's files on the server's disk (Pilot Comments › Planner's videos): 'finish' (a video sent in pieces is complete:
   * { id, key, ext, size }), 'remove' ({ id, key, ext }). Missing in the browser preview.
   */
  media?: (action: 'finish' | 'remove', args: { id: number; key: string; ext: string; size?: number }) => Promise<unknown>;
  /** AI Spy: 'search' (ScrapeCreators / SearchAPI.io), 'media' (a competitor's picture), 'site' (a competitor's page). */
  spy?: (action: string, args: unknown, ctx: Ctx) => Promise<unknown>;
  /**
   * AI Spy's copies of competitors' videos on the server's disk: 'keep' (Facebook's link, downloaded once → the copy's key,
   * played at publicApi/lp/spyvid/<key>.mp4). Missing in the browser preview.
   */
  spyVideo?: (action: 'keep', args: { url: string }) => Promise<{ key: string; bytes: number }>;
  /** Cloudflare Turnstile: is this page token real (true / false), null when Cloudflare cannot be reached. */
  turnstile?: (secret: string, token: string, ip: string) => Promise<boolean | null>;
  /** Turnstile managed by the platform for every shop: the site key for a page on this host (null: none) */
  turnstileSite?: (host: string) => Promise<string | null>;
  /** and the check of a page's token with the secret of that site key's widget (null: cannot tell) */
  turnstileCheck?: (siteKey: string, token: string, ip: string) => Promise<boolean | null>;
  /** Google Sheets sales channel: the CSV text of a public sheet (docs.google.com only). */
  sheetCsv?: (url: string) => Promise<string>;
  hashPassword: (pw: string) => Promise<string>;
  /** Web Push: a new key pair for the shop (once), and sending one notification to devices (gone: unsubscribed, to forget) */
  pushKeys?: () => { publicKey: string; privateKey: string };
  push?: (keys: { publicKey: string; privateKey: string }, subs: { endpoint: string; p256dh: string; auth: string }[], payload: Record<string, unknown>) => Promise<{ endpoint: string; ok: boolean; gone: boolean }[]>;
  /**
   * The Pilotix Android app's phones (Firebase): one message to each token (gone: the app is no longer there, to forget).
   * Missing on a server without the Firebase key (deploy/.env › FIREBASE_SERVICE_ACCOUNT_B64) and in the browser preview.
   */
  fcm?: (tokens: string[], payload: Record<string, unknown>) => Promise<{ token: string; ok: boolean; gone: boolean }[]>;
  /** the server's public address (PUBLIC_URL): couriers call it back (webhooks) */
  publicUrl?: string;
  /** the landing pages' address in use (https://go.<domain> once it answers, else publicUrl) */
  pagesUrl?: () => string;
  /** a shop's own ready domain still reaches this server (checked every 10 minutes): its page links may use it (modules/pagelinks.ts) */
  shopDomainLive?: (shopId: number) => boolean;
  /** the shop's public API address: PUBLIC_URL/api, or PUBLIC_URL/api/s/<shop> for a shop other than the first */
  publicApi?: string;
  /** another shop of the platform already has this name (the first part of its links) */
  storeTaken?: (store: string) => Promise<boolean>;
  /** a shop's name, link or logo changed (« Mes boutiques »): the server forgets what it keeps of the shops */
  platformChanged?: () => void;
  /**
   * « J'ai payé »: tells Pilotix's team on WhatsApp (the control room's numbers, Pilotix's own WhatsApp number) about this
   * claim of platform.payment_claims. Answers what happened: 'sent', 'off' (not set up) or the error, kept on the claim.
   */
  payAlert?: (claimId: number) => Promise<string>;
}

/** Where links given to others (courier webhooks, landing pages) point: the shop's public API address ('' = unknown). */
export const publicApi = (ctx: Ctx) => ctx.server?.publicApi ?? (ctx.server?.publicUrl ? `${ctx.server.publicUrl}/api` : '');

export interface Procedure<S extends ZodTypeAny = ZodTypeAny, R = unknown> {
  /** null = every logged-in user; [] = admin only. Admin always passes. */
  roles: Role[] | null;
  input: S;
  run: (ctx: Ctx, input: z.infer<S>) => Promise<R>;
}

export const proc = <S extends ZodTypeAny, R>(roles: Role[] | null, input: S, run: (ctx: Ctx, input: z.infer<S>) => Promise<R>): Procedure<S, R> => ({
  roles,
  input,
  run,
});

export function hasRole(s: Session, ...roles: Role[]): boolean {
  return hasAnyRole(s, roles);
}

export function makeSession(profile: Session['profile']): Session {
  const roles = expandRoles(profile.roles);
  const isAdmin = roles.includes('admin');
  return { profile, roles, isAdmin, canManageUsers: isAdmin || !!profile.canManageUsers };
}

/** What an unpaid (locked) shop may still do: read and change the user's own account. */
// callrec.purge: the 30-day deletion of call recordings goes on in a shop whose subscription stopped (the server's job)
const WHEN_LOCKED = new Set(['me.get', 'me.language', 'me.ui', 'me.setUi', 'me.seen', 'me.password', 'me.update', 'boutiques.list', 'billing.claims', 'billing.claim', 'callrec.purge']);
export const FEATURE_OFF = 'Cette fonction n’est pas incluse dans votre formule Pilotix';
export const FEATURE_SOON = 'Bientôt dans Pilotix : cette fonction n’est pas encore ouverte';
export const SHOP_LOCKED = 'Votre abonnement Pilotix n’est pas actif';

/** Can this shop run this action (its plan includes the feature, the subscription is active)? */
export function shopAllows(shop: ShopCtx | undefined, name: string): { ok: true } | { ok: false; error: AppError } {
  if (!shop) return { ok: true };
  if (shop.locked && !WHEN_LOCKED.has(name)) return { ok: false, error: new AppError('payment_required', SHOP_LOCKED) };
  const f = procFeature(name);
  if (f && !featureOn(shop.features, f)) return { ok: false, error: new AppError('forbidden', soonHas(shop.soon, f) ? FEATURE_SOON : FEATURE_OFF) };
  return { ok: true };
}

/** A last check of an action with its checked input (who may call it on what), before it runs. */
export type Gate = (name: string, ctx: Ctx, input: unknown) => Promise<void>;

/**
 * What one call or one request may carry, counted before its schema checks it: Zod 3 checks every item of a list
 * before its length, so a list of millions of wrong items would fill the memory with errors (GHSA-mrhx-c7xc-m3w5).
 * The biggest list an action takes is 5 000 items; the deepest input a few levels.
 */
export const INPUT_LIMITS = { items: 20_000, values: 400_000, depth: 64 } as const;

/** Why this input is too big to check (null: it is fine). Walks it without recursion, stops at the first excess. */
export function inputTooBig(v: unknown, lim: { items: number; values: number; depth: number } = INPUT_LIMITS): string | null {
  let values = 0;
  const stack: [unknown, number][] = [[v, 0]];
  while (stack.length) {
    const [x, depth] = stack.pop()!;
    if (++values > lim.values) return 'Envoi trop gros';
    if (x === null || typeof x !== 'object') continue;
    if (depth >= lim.depth) return 'Envoi trop imbriqué';
    const items = Array.isArray(x) ? x : Object.values(x as Record<string, unknown>);
    if (items.length > lim.items) return `Liste trop longue (${items.length} éléments, ${lim.items} au plus)`;
    for (const y of items) stack.push([y, depth + 1]);
  }
  return null;
}

export async function dispatch(registry: Record<string, Procedure>, name: string, ctx: Ctx, rawInput: unknown, gate?: Gate): Promise<unknown> {
  const p = registry[name];
  if (!p) throw notFound(`Action inconnue : ${name}`);
  const allowed = shopAllows(ctx.shop, name);
  if (!allowed.ok) throw allowed.error;
  if (p.roles !== null && !hasRole(ctx.session, ...p.roles)) throw forbidden();
  const big = inputTooBig(rawInput);
  if (big) throw bad(big);
  const parsed = p.input.safeParse(rawInput ?? {});
  if (!parsed.success) {
    const i = parsed.error.issues[0];
    throw bad(`Champ invalide : ${i.path.join('.') || 'entrée'} (${i.message})`);
  }
  if (gate) await gate(name, ctx, parsed.data);
  return p.run(ctx, parsed.data);
}

/**
 * Runs `fn` while holding a short "in progress" mark on `key` (e.g. 'send:42'). A second call with the same key while
 * the first runs is refused with `busyMessage` instead of doing the work twice (double click, retry, the background
 * job at the same moment). A mark older than `staleSec` (a crashed run) is ignored.
 */
export async function withActionLock<T>(db: Db, key: string, userId: number | null, busyMessage: string, fn: () => Promise<T>, staleSec = 120): Promise<T> {
  const lock = await takeActionLocks(db, [key], userId, staleSec);
  if (!lock.taken.size) throw new AppError('conflict', busyMessage);
  try {
    return await fn();
  } finally {
    await lock.release();
  }
}

/**
 * Takes the "in progress" marks it can among `keys` (see withActionLock); returns those taken and how to free them.
 * The marks are this run's own: renewed while it works (a long send to a slow courier is never taken for a stuck
 * one by a second run, which would send the same parcels again), and freed at the end only while still its own.
 * A run that died (the server stopped) leaves marks that a next run takes over after `staleSec`.
 */
export async function takeActionLocks(db: Db, keys: string[], userId: number | null, staleSec = 120) {
  if (!keys.length) return { taken: new Set<string>(), release: async () => {} };
  await db.query(`DELETE FROM action_locks WHERE key = ANY($1) AND created_at < now() - make_interval(secs => $2)`, [keys, staleSec]);
  const rows = await db.query<{ key: string; at: string }>(
    'INSERT INTO action_locks (key, user_id) SELECT k, $2 FROM unnest($1::text[]) AS k ON CONFLICT (key) DO NOTHING RETURNING key, created_at::text AS at',
    [keys, userId],
  );
  const taken = new Set(rows.map((x) => x.key));
  const mine = [...taken];
  // every mark of one run has the same time (one statement): it says the mark is still this run's
  let stamp: string | null = rows[0]?.at ?? null;
  let beat: Promise<unknown> = Promise.resolve();
  const timer =
    mine.length && stamp
      ? setInterval(() => {
          beat = beat
            .then(async () => {
              const r = await db.query<{ at: string }>(
                'UPDATE action_locks SET created_at = now() WHERE key = ANY($1) AND created_at = $2::timestamptz RETURNING created_at::text AS at',
                [mine, stamp],
              );
              if (r[0]) stamp = r[0].at;
            })
            .catch(() => undefined);
        }, Math.max(5, Math.floor(staleSec / 3)) * 1000)
      : null;
  (timer as { unref?: () => void } | null)?.unref?.();
  return {
    taken,
    release: async () => {
      if (timer) clearInterval(timer);
      await beat;
      if (mine.length && stamp) await db.query('DELETE FROM action_locks WHERE key = ANY($1) AND created_at = $2::timestamptz', [mine, stamp]);
    },
  };
}
