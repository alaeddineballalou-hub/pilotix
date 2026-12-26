import { Global, Injectable, Logger, Module, OnModuleDestroy, OnModuleInit, ServiceUnavailableException } from '@nestjs/common';
import * as core from '@pilotix/core';
import type { Ctx, Db, LiveEvent, PCtx, PlatformSettings, ServerHooks, Shop, ShopCtx, ShopStatus, StaffSession, Tenancy } from '@pilotix/core';
import type { Session } from '@pilotix/shared';
import { promises as dnsp, lookup as dnsLookup } from 'node:dns';
import * as http from 'node:http';
import * as https from 'node:https';
import { Pool, PoolClient } from 'pg';
import type { CacheClear } from './cacheclear';
import { config } from './config';
import { reachDomain } from './domainEcho';
import { mediaHooks, spyVideoHooks } from './media';
import { payAlert } from './payalert';
import { mailConfigured } from './mail';
import { queueMail } from './mailqueue';
import { pilotRestMail } from './mails';
import { turnstileCheck, turnstileSiteKey } from './turnstile';
import { fcmHooks } from './fcm';
import { push, pushKeys } from './push';

const PATH = Symbol('pilotix.search_path');
const ROLE = Symbol('pilotix.role');
type Client = PoolClient & { [PATH]?: string; [ROLE]?: boolean };

/** A SQL error leaves the connection usable; anything else (connection lost, protocol error) destroys it. */
const broken = (e: unknown) => {
  const code = (e as { code?: unknown })?.code;
  return typeof code !== 'string' || /^(08|57P|53|XX)/.test(code);
};

/**
 * Every shop through one pool. Shared tables (core platform/shared.ts): a connection takes the app's role (px_app,
 * filtered by row level security) and the shop of the query (app.shop_id) before each query; it remembers both and
 * sets them again only when the next query is for another shop (outside any transaction, so a rollback never undoes
 * them). A database not moved yet keeps the old way (search_path = the shop's schema). bigint/numeric come back as
 * strings; the core converts with num().
 */
export function poolTenancy(pool: Pool): Tenancy {
  /**
   * R-08a: no connection came free within the pool's waiting limit (only the customers' pool has one): « réessayez »
   * at once (503 + Retry-After, api.ts › ErrorFilter), nothing was sent to the database.
   */
  const busy = (e: unknown): never => {
    throw core.isPoolWaitTimeout(e) ? new ServiceUnavailableException({ message: core.CUSTOMERS_BUSY, retryAfter: core.DB_POOLS.retryAfterSeconds }) : e;
  };
  const take = () => (pool.connect() as Promise<Client>).catch(busy);
  let mode: Promise<core.SharedMode> | null = null;
  const getMode = () => {
    if (!mode) {
      mode = core.detectShared(async (sql) => (await pool.query(sql).catch(busy)).rows);
      mode.catch(() => (mode = null)); // looked at again next time
    }
    return mode;
  };
  /** Puts the connection on this schema's shop; true: shared tables. */
  const ready = async (c: Client, schema: string): Promise<boolean> => {
    const m = await getMode();
    const key = m.shared ? `shop:${core.shopIdOf(schema, m.primary)}` : `path:${core.searchPath(schema)}`;
    if (m.shared && !c[ROLE]) {
      c[PATH] = undefined;
      await c.query('SET ROLE px_app');
      c[ROLE] = true;
    }
    if (c[PATH] === key) return m.shared;
    c[PATH] = undefined; // unknown until the query below succeeds
    if (m.shared) await c.query(core.SHARED_ENTER, [String(core.shopIdOf(schema, m.primary))]);
    else await c.query(`SELECT set_config('search_path', $1, false)`, [core.searchPath(schema)]);
    c[PATH] = key;
    return m.shared;
  };
  const scoped = (schema: string, isShop: boolean): Db => {
    const sqlOf = (shared: boolean, sql: string) => (shared && isShop ? core.sharedSql(sql) : sql);
    const inTx = (c: Client, shared: boolean): Db => {
      const db: Db = {
        async query(sql, params = []) {
          return (await c.query(sqlOf(shared, sql), params as unknown[])).rows;
        },
        async tx(fn) {
          return fn(db); // already in a transaction
        },
      };
      return db;
    };
    return {
      async query(sql, params = []) {
        const c = await take();
        let bad: Error | undefined;
        try {
          const shared = await ready(c, schema);
          return (await c.query(sqlOf(shared, sql), params as unknown[])).rows;
        } catch (e) {
          if (broken(e)) bad = e as Error;
          throw e;
        } finally {
          c.release(bad);
        }
      },
      async tx(fn) {
        const c = await take();
        let bad: Error | undefined;
        try {
          const shared = await ready(c, schema);
          await c.query('BEGIN');
          try {
            const out = await fn(inTx(c, shared));
            await c.query('COMMIT');
            return out;
          } catch (e) {
            await c.query('ROLLBACK').catch((re) => (bad = re as Error));
            throw e;
          }
        } catch (e) {
          if (!bad && broken(e)) bad = e as Error;
          throw e;
        } finally {
          c.release(bad);
        }
      },
    };
  };
  const shops = new Map<string, Db>();
  return {
    platform: scoped('platform', false),
    shop(schema) {
      core.shopIdOf(schema, 1); // checks the name
      let d = shops.get(schema);
      if (!d) shops.set(schema, (d = scoped(schema, true)));
      return d;
    },
    // migrations: as the owner (no filter), in the schema itself; afterwards the database may have changed way
    async exec(schema, sql) {
      const c = await take();
      let bad: Error | undefined;
      try {
        c[PATH] = undefined;
        if (c[ROLE]) await c.query('RESET ROLE');
        c[ROLE] = false;
        await c.query(`SELECT set_config('search_path', $1, false), set_config('app.shop_id', '', false)`, [core.searchPath(schema)]);
        await c.query(sql);
      } catch (e) {
        if (broken(e)) bad = e as Error;
        throw e;
      } finally {
        mode = null;
        c.release(bad);
      }
    },
  };
}

/** Loads the optional server-only modules (courier APIs, Meta Ads) built inside the core. */
function optional(path: string): any {
  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    return require(path);
  } catch {
    return null;
  }
}

/** A shop as one request sees it: its row, its subscription state, its database, what its requests carry. */
export interface ShopRef {
  shop: Shop;
  status: ShopStatus;
  db: Db;
  /** the rules the core checks (features, lock, limits) */
  rules: ShopCtx;
  /** server abilities for this shop (none for the demo shop: it simulates, like the preview) */
  hooks: ServerHooks | undefined;
}

/**
 * Orders, landing pages and parcel statuses keep coming in while a shop is unpaid (locked): no customer order is lost,
 * the shop sees them once it pays. Everything else of a locked shop stays closed.
 */
export const intake = (ref: ShopRef): ShopRef => (ref.status.state === 'expired' ? { ...ref, rules: { ...ref.rules, locked: false } } : ref);

// a team's board asked again within 20 s: the same answer (some thirty reads each time)
core.boardCache.ttlMs = Number(process.env.BOARD_CACHE_MS ?? core.CACHE_MS.boards);

/**
 * The database connections. Each one is replaced after DB_CONN_MAX_USES queries or DB_CONN_MAX_SECONDS: a connection
 * remembers every shop schema it opened (~1.5 MB each), and with hundreds of shops a long-lived one grows until
 * PostgreSQL is killed for lack of memory. A connection that breaks while idle (PostgreSQL restarting) is only written
 * in the log: without this listener the error would stop the whole server.
 */

function openPool(max = config.dbPoolMax, waitMs = 0): Pool {
  const pool = new Pool({
    connectionString: config.databaseUrl,
    options: core.DB_SESSION_OPTIONS,
    max,
    maxUses: config.dbConnMaxUses,
    maxLifetimeSeconds: config.dbConnMaxSeconds,
    // R-08a: how long a request waits for a free connection (0: as long as it takes — the team's pool)
    ...(waitMs > 0 ? { connectionTimeoutMillis: waitMs } : {}),
  });
  const log = new Logger('Database');
  let last = 0;
  const lost = (e: Error) => {
    // at most one line every 10 seconds (a restart breaks every connection at once)
    if (Date.now() - last < 10_000) return;
    last = Date.now();
    log.error(`connection lost: ${e.message}`);
  };
  // idle connections (the pool's own listener) and connections in use: the query that was running fails, the request
  // answers with an error, and the broken connection is thrown away when it comes back (core.service: broken())
  pool.on('error', lost);
  pool.on('connect', (c) => c.on('error', lost));
  return pool;
}

@Injectable()
export class CoreService implements OnModuleInit, OnModuleDestroy {
  readonly pool = openPool();
  readonly t = poolTenancy(this.pool);
  /** the customers' own connections (landing pages, orders): the team's screens can be busy, a sale never waits for them */
  // R-08a: with DB_PUBLIC_WAIT_MS set, a page waits at most that long for one, then answers « réessayez » (off by default: docs/load.md)
  private readonly publicPool = config.dbPublicPoolMax ? openPool(config.dbPublicPoolMax, config.dbPublicWaitMs) : null;
  private readonly tPublic = this.publicPool ? poolTenancy(this.publicPool) : null;
  private readonly log = new Logger('Core');
  private listeners = new Set<(shopId: number, e: LiveEvent) => void>();
  /** Pilot AI's daily limit: looked at most every 10 seconds (many answers can come at once), and once after the last one */
  private pilotRestAt = 0;
  private pilotRestLater: NodeJS.Timeout | null = null;

  /** Today's limit just reached: one e-mail to the owner and the managers (core.takePilotRestAlert says it once a day). */
  private async pilotRestCheck(t: Tenancy): Promise<void> {
    const wait = this.pilotRestAt + 10_000 - Date.now();
    if (wait > 0) {
      // too soon: look again when the 10 seconds are over (the answer that reached the limit may be the day's last one)
      if (!this.pilotRestLater) {
        this.pilotRestLater = setTimeout(() => ((this.pilotRestLater = null), void this.pilotRestCheck(t)), wait + 50);
        this.pilotRestLater.unref?.();
      }
      return;
    }
    this.pilotRestAt = Date.now();
    try {
      const hit = await core.takePilotRestAlert(t);
      if (!hit || !mailConfigured()) return;
      this.log.warn(`Pilot AI: today's limit reached (${hit.usd.toFixed(2)} $ of ${hit.dayUsd} $): the AI rests until midnight`);
      const staff = await t.platform.query<{ name: string; email: string }>(`SELECT name, email FROM platform.staff WHERE active AND role IN ('owner', 'manager')`);
      for (const s of staff) await queueMail('ai-limit', pilotRestMail({ to: s.email, name: s.name, ...hit }));
    } catch (e) {
      this.log.warn(`Pilot AI limit check: ${(e as Error).message}`);
    }
  }

  readonly baseHooks: ServerHooks = {
    pushKeys,
    push,
    // the Pilotix Android app's phones (Firebase), when this server has the key
    ...fcmHooks(),
    // « Mes boutiques »: a shop's name, link or logo changed — every request sees it at once
    platformChanged: () => this.invalidate(),
    courier: async (action, args, ctx) => {
      const m = optional('@pilotix/core/dist/couriers');
      if (!m?.runCourier) throw new core.AppError('bad_request', 'Intégration des sociétés de livraison indisponible sur ce serveur');
      return m.runCourier(action, args, ctx);
    },
    meta: async (action, args, ctx) => {
      const m = optional('@pilotix/core/dist/meta');
      if (!m?.runMeta) throw new core.AppError('bad_request', 'Connexion Meta indisponible sur ce serveur');
      return m.runMeta(action, args, ctx);
    },
    dellal: async (action, args, ctx) => {
      const m = optional('@pilotix/core/dist/dellal-server');
      if (!m?.runDellal) throw new core.AppError('bad_request', 'Dellal indisponible sur ce serveur');
      const out = await m.runDellal(action, args, ctx);
      // Pilot AI: an answer may have reached today's limit; the owner and the managers hear it (once a day)
      if (action === 'complete' && ctx.t) void this.pilotRestCheck(ctx.t);
      return out;
    },
    social: async (action, args, ctx) => {
      const m = optional('@pilotix/core/dist/social-server');
      if (!m?.runSocial) throw new core.AppError('bad_request', 'Comptes liés indisponibles sur ce serveur');
      return m.runSocial(action, args, ctx);
    },
    spy: async (action, args, ctx) => {
      const m = optional('@pilotix/core/dist/spy-server');
      if (!m?.runSpy) throw new core.AppError('bad_request', 'AI Spy indisponible sur ce serveur');
      return m.runSpy(action, args, ctx);
    },
    sheetCsv: async (url) => {
      // only Google (the link was checked by the core); a sheet that is not public answers with a Google sign-in page
      const res = await core.askOutside('Google Sheets', url, () => fetch(url, { redirect: 'follow', signal: AbortSignal.timeout(20_000), headers: { Accept: 'text/csv,*/*' } })).catch((e) => {
        throw core.orDown(e, new core.AppError('bad_request', 'Impossible de lire la feuille Google (délai dépassé ou lien faux)'));
      });
      const host = new URL(res.url).hostname;
      if (!/(^|\.)(google\.com|googleusercontent\.com)$/.test(host)) throw new core.AppError('bad_request', 'La feuille Google a renvoyé vers un autre site');
      const type = res.headers.get('content-type') || '';
      if (!res.ok || /text\/html/i.test(type))
        throw new core.AppError('bad_request', 'La feuille n’est pas publique. Dans Google Sheets : Partager › « Tous les utilisateurs disposant du lien » (lecteur), ou Fichier › Partager › Publier sur le web.');
      const text = await res.text();
      if (text.length > 5_000_000) throw new core.AppError('bad_request', 'Feuille trop grande (plus de 5 Mo) : gardez les commandes récentes');
      return text;
    },
    turnstile: async (secret, token, ip) => {
      // Cloudflare's own check of the invisible widget's token (5 s at most: an order never waits for it longer)
      const body = new URLSearchParams({ secret, response: token, ...(ip ? { remoteip: ip } : {}) });
      const res = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', { method: 'POST', body, signal: AbortSignal.timeout(5_000) }).catch(() => null);
      if (!res?.ok) return null;
      const r: any = await res.json().catch(() => null);
      return r ? !!r.success : null;
    },
    turnstileSite: (host) => turnstileSiteKey(this, host),
    turnstileCheck: (siteKey, token, ip) => turnstileCheck(this, siteKey, token, ip),
    hashPassword: (pw) => core.hashPassword(pw),
    // « J'ai payé »: Pilotix's WhatsApp tells the team (control room › Réglages › Paiement)
    payAlert: (claimId) => payAlert(this, claimId),
    publicUrl: config.publicUrl,
    // the landing pages' address in use (their own once it answers, else the site's)
    pagesUrl: () => this.landingBase(),
    // a shop's own domain still reaches this server: its page links may use it (core modules/pagelinks.ts)
    shopDomainLive: (id) => this.shopDomainLive(id),
  };

  // ---------------------------------------------------------------- the landing pages' own address (go.<domain>)
  /** it answers (its DNS, its certificate, Caddy): checked at start and every 5 minutes */
  private landingOk = false;
  private landingFails = 0;
  private landingTimer: NodeJS.Timeout | null = null;
  private landingStopped = false;

  /** go.<domain> (lower case), null when the server has no LANDING_URL */
  landingHost(): string | null {
    try {
      return config.landingUrl ? new URL(config.landingUrl).hostname.toLowerCase() : null;
    } catch {
      return null;
    }
  }

  /** the pages are served at their own address now (it answered) */
  landingReady(): boolean {
    return this.landingOk && !!config.landingUrl;
  }

  /** the address of the pages in use: their own once it answers, else the site's (as before) */
  landingBase(): string {
    return this.landingReady() ? config.landingUrl : config.publicUrl;
  }

  /**
   * Asks go.<domain> who answers there: its public DNS record, its certificate, Caddy, this server. On once it answers,
   * off after 2 failures in a row (a short glitch changes nothing).
   */
  async checkLanding() {
    if (!config.landingUrl) return;
    const was = this.landingOk;
    let ok = false;
    try {
      // the name exists for visitors (through LANDING_CHECK_VIA the road below skips the public DNS)
      if (config.landingCheckVia) await dnsp.lookup(this.landingHost() ?? '');
      ok = await this.landingAsk();
    } catch {
      ok = false;
    }
    this.landingFails = ok ? 0 : this.landingFails + 1;
    if (ok) this.landingOk = true;
    else if (this.landingFails >= 2) this.landingOk = false;
    if (was !== this.landingOk) {
      this.log.log(this.landingOk ? `Landing pages: served at ${config.landingUrl}` : `Landing pages: ${config.landingUrl} does not answer, served at ${config.publicUrl}`);
      this.invalidate();
    }
  }

  /** GET <LANDING_URL>/api/landing-ready: its name, its certificate checked; connected through LANDING_CHECK_VIA when set. */
  private landingAsk(): Promise<boolean> {
    const u = new URL(`${config.landingUrl}/api/landing-ready`);
    const via = config.landingCheckVia;
    const mod = u.protocol === 'https:' ? https : http;
    return new Promise((resolve) => {
      const req = mod.request(
        u,
        {
          method: 'GET',
          headers: { Accept: 'application/json', 'User-Agent': 'Pilotix-landing-check/1' },
          timeout: 10_000,
          ...(via ? { lookup: ((_h: string, o: any, cb: any) => dnsLookup(via, o, cb)) as any } : {}),
        },
        (res) => {
          let body = '';
          res.setEncoding('utf8');
          res.on('data', (d: string) => {
            if (body.length < 2000) body += d;
          });
          res.on('end', () => {
            try {
              resolve(res.statusCode === 200 && JSON.parse(body)?.landing === true);
            } catch {
              resolve(false);
            }
          });
          res.on('error', () => resolve(false));
        },
      );
      req.on('timeout', () => req.destroy(new Error('timeout')));
      req.on('error', () => resolve(false));
      req.end();
    });
  }

  /** the next check: soon after the start (the server listens by then), every 30 s while off, every minute while on */
  private nextLandingCheck(ms: number) {
    if (this.landingTimer) clearTimeout(this.landingTimer);
    if (this.landingStopped) return;
    this.landingTimer = setTimeout(() => {
      void this.checkLanding().finally(() => this.nextLandingCheck(this.landingOk ? 60_000 : 30_000));
    }, ms);
    this.landingTimer.unref?.();
  }

  // ---------------------------------------------------------------- the shops' own domains (Landing pages › Réglages)
  /** failed checks in a row, per shop whose own domain is ready */
  private domainFails = new Map<number, number>();
  private domainTimer: NodeJS.Timeout | null = null;

  /**
   * A shop's own ready domain still answers in HTTPS from this server (straight or through Cloudflare): Pilotix's links
   * use it (Réglages › « Liens des pages »), else the platform's pages address, by themselves. Off after 2 failed checks
   * in a row (a short glitch changes nothing), on again at the first good one. Its pages stay served at the domain all
   * along (its « Prêt » never changes here), so links already out keep working.
   */
  shopDomainLive(shopId: number): boolean {
    return (this.domainFails.get(shopId) ?? 0) < 2;
  }

  /**
   * Every ready own domain: does it still answer in HTTPS from this server? (every 10 minutes; domainEcho.ts). Its
   * addresses are not looked at: behind Cloudflare's orange cloud they are Cloudflare's. 4 domains at a time, 10 s each.
   */
  async checkShopDomains(reach: (domain: string) => Promise<{ ok: boolean; why?: string }> = (d) => reachDomain(d, 10_000)) {
    const rows = await this.t.platform.query<{ id: number; domain: string }>(`SELECT id, domain FROM platform.shops WHERE domain IS NOT NULL AND domain_status = 'ok' AND status = 'active'`).catch(() => [] as { id: number; domain: string }[]);
    const seen = new Set<number>();
    const one = async (r: { id: number; domain: string }) => {
      const id = Number(r.id);
      seen.add(id);
      const got = await reach(String(r.domain)).catch(() => ({ ok: false, why: 'error' }));
      const was = this.shopDomainLive(id);
      this.domainFails.set(id, got.ok ? 0 : (this.domainFails.get(id) ?? 0) + 1);
      if (was !== this.shopDomainLive(id)) this.log.log(got.ok ? `Own domain ${r.domain} (shop ${id}) answers again: its links use it` : `Own domain ${r.domain} (shop ${id}) does not answer in HTTPS (${got.why ?? 'error'}): its links use the platform's address`);
    };
    for (let i = 0; i < rows.length; i += 4) await Promise.all(rows.slice(i, i + 4).map(one));
    for (const id of [...this.domainFails.keys()]) if (!seen.has(id)) this.domainFails.delete(id);
  }

  private nextDomainCheck(ms: number) {
    if (this.domainTimer) clearTimeout(this.domainTimer);
    if (this.landingStopped) return;
    this.domainTimer = setTimeout(() => {
      void this.checkShopDomains()
        .catch((e) => this.log.warn(`own domains check failed: ${(e as Error).message}`))
        .finally(() => this.nextDomainCheck(10 * 60_000));
    }, ms);
    this.domainTimer.unref?.();
  }

  onModuleInit() {
    if (config.landingUrl) this.nextLandingCheck(2_000);
    this.nextDomainCheck(60_000);
  }

  // ---------------------------------------------------------------- shops
  private cache = new Map<string, { at: number; p: Promise<ShopRef | null> }>();
  private settingsCache: { at: number; p: Promise<PlatformSettings> } | null = null;

  /** The platform's settings (trial, payment details, message to shops), kept 15 s. */
  settings(): Promise<PlatformSettings> {
    const kept = this.settingsCache;
    const fresh = !!kept && Date.now() - kept.at < core.CACHE_MS.settings;
    core.noteCache('settings', fresh);
    if (kept && fresh) return kept.p;
    const p = core.platformSettings(this.t);
    this.settingsCache = { at: Date.now(), p };
    p.catch(() => (this.settingsCache = null));
    return p;
  }

  /**
   * Raised when sessions must be read again at once (a password changed, an account switched off, an agency's agents
   * opened or closed, a change in the control room): the login guard keeps sessions 30 s otherwise. Raised through
   * sessionsChanged() or invalidate(), so that the server's other copies do the same.
   */
  authEpoch = 0;

  // ---------------------------------------------------------------- sessions ended with « Se déconnecter »
  /** the ids of tokens ended by their logout (until they would have ended anyway), read again every 30 s */
  private revoked = new Map<string, number>();
  private revokedAt: Date | null = null;
  private revokedRead: Promise<void> | null = null;

  private async readRevoked() {
    const since = this.revokedAt ? new Date(this.revokedAt.getTime() - 5_000) : null;
    const now = new Date();
    for (const r of await core.revokedSince(this.t, since)) this.revoked.set(r.jti, r.exp);
    this.revokedAt = now;
    const t = Date.now();
    for (const [k, exp] of this.revoked) if (exp < t) this.revoked.delete(k);
  }

  /** Is this session's token ended (« Se déconnecter » on that device)? */
  async isRevoked(jti: string | undefined): Promise<boolean> {
    if (!jti) return false;
    if (!this.revokedAt || Date.now() - this.revokedAt.getTime() > 30_000) {
      this.revokedRead ??= this.readRevoked()
        .catch((e) => this.log.warn(`ended sessions: ${(e as Error).message}`))
        .finally(() => (this.revokedRead = null));
      await this.revokedRead;
    }
    return this.revoked.has(jti);
  }

  /** Ends this token now (its id and when it would have ended). False: it was ended already, by any copy of the server. */
  async revoke(jti: string, exp: Date): Promise<boolean> {
    const first = await core.revokeToken(this.t, jti, exp);
    this.revoked.set(jti, exp.getTime());
    this.tellCopies?.({ k: 'revoked', jti, exp: exp.getTime() });
    return first;
  }

  /** S-03b: each clear made here is told to the server's other copies and the worker (cacheclear.ts); null: no Redis. */
  tellCopies: ((c: CacheClear) => void) | null = null;

  /** Forget what is kept (after a change in the control room: seen at once, sessions included). */
  invalidate() {
    this.clearKept();
    this.tellCopies?.({ k: 'all' });
  }
  private clearKept() {
    this.cache.clear();
    this.settingsCache = null;
    this.sys.clear();
    this.authEpoch++;
  }

  /** The sessions kept are read again at once, here and in the other copies (call it once the change is saved). */
  sessionsChanged() {
    this.authEpoch++;
    this.tellCopies?.({ k: 'sessions' });
  }

  /** A clear made in another copy, done here too — never told again (no loop). */
  clearFromCopy(c: CacheClear) {
    if (c.k === 'all') this.clearKept();
    else if (c.k === 'sessions') this.authEpoch++;
    else if (c.k === 'revoked') this.revoked.set(c.jti, c.exp);
    else if (c.k === 'rights') core.forgetAllRights();
  }

  /** A shop by id, address (slug) or the owner's own shop; kept 15 s. */
  shop(by: { id: number } | { slug: string } | { primary: true }): Promise<ShopRef | null> {
    const key = 'id' in by ? `i${by.id}` : 'slug' in by ? `s${by.slug}` : 'primary';
    const hit = this.cache.get(key);
    const fresh = !!hit && Date.now() - hit.at < core.CACHE_MS.shops;
    core.noteCache('shops', fresh);
    if (hit && fresh) return hit.p;
    const p = (async () => {
      const s = await core.loadShop(this.t, by);
      if (!s) return null;
      const set = await this.settings();
      const status = core.shopStatus(s, Date.now(), set.trial.graceDays);
      return { shop: s, status, db: this.t.shop(s.schema), rules: core.shopCtx(s, status, set.soon.features), hooks: this.hooksFor(s) };
    })();
    this.cache.set(key, { at: Date.now(), p });
    p.catch(() => this.cache.delete(key));
    return p;
  }

  async primary(): Promise<ShopRef> {
    const r = await this.shop({ primary: true });
    if (!r) throw new Error('No primary shop: run the migrations first');
    return r;
  }

  /** The same shop, its queries on the customers' connections (a landing page, an order). */
  forPublic(ref: ShopRef): ShopRef {
    return this.tPublic ? { ...ref, db: this.tPublic.shop(ref.shop.schema) } : ref;
  }

  /** The shop of a public link: /api/s/<slug>/… (none = the owner's shop, as all the old links); a former link of a shop leads to it. */
  async fromParam(slug: string | undefined): Promise<ShopRef | null> {
    if (slug === undefined || slug === '') return this.primary();
    if (!core.SLUG_RE.test(slug)) return null;
    return (await this.shop({ slug })) ?? this.movedShop(slug);
  }

  /** The shop whose former link this is (« Mes boutiques »: its link changed), null: none. */
  async movedShop(slug: string): Promise<ShopRef | null> {
    if (!core.SLUG_RE.test(slug)) return null;
    const id = await core.shopIdByOldSlug(this.t, slug);
    return id ? this.shop({ id }) : null;
  }

  private hooksFor(s: Shop): ServerHooks | undefined {
    if (s.demo) return undefined; // the demo shop simulates couriers, messages and AI (nothing leaves the server)
    const publicApi = config.publicUrl ? `${config.publicUrl}/api${s.primary ? '' : `/s/${s.slug}`}` : undefined;
    // shop #1 choosing the store's part of its links: no other shop may have that name
    const storeTaken = (store: string) => core.slugTakenByOther(this.t, store, s.id);
    // the shop's videos on the server's disk (CM AI agent › Planner; AI Spy's copies of competitors' videos)
    return { ...this.baseHooks, publicApi, storeTaken, media: mediaHooks(s.schema), spyVideo: spyVideoHooks(s.schema) };
  }

  ctx(ref: ShopRef, session: Session, seller?: number | 'all'): Ctx {
    // t: what joins two shops (a partner and the stores it works for); seller: the partner's chosen seller
    return {
      db: ref.db,
      session,
      shop: ref.rules,
      now: () => Date.now(),
      emit: (e) => {
        if (e.type === 'inbox' && (e.privateInbox || ref.shop.kind === 'agency')) {
          this.emitLive(e.privateInbox ? e.shop ?? ref.shop.id : ref.shop.id, { ...e, privateInbox: true });
        } else {
          const { orderIds, ...event } = e;
          this.emitLive(ref.shop.id, event);
          const affected = orderIds ?? (e.id !== undefined && (e.type === 'order' || e.type === 'orderNote') ? [e.id] : []);
          if (affected.length && ref.shop.kind === 'store') {
            void this.refreshAgencyOrders(ref, affected).catch(() => {});
          }
        }
      },
      server: ref.hooks,
      t: this.t,
      // a store: « Toutes les boutiques » of someone with several boutiques, or an order of another of their boutiques
      ...(ref.shop.kind !== 'store'
        ? { seller, otherShop: (id: number, profileId: number) => this.otherShop(id, profileId) }
        : seller !== undefined
          ? { boutique: seller, otherShop: (id: number, profileId: number) => this.otherShop(id, profileId) }
          : {}),
    };
  }

  private async refreshAgencyOrders(ref: ShopRef, orderIds: number[]) {
    const delegated = await ref.db.query(
      `SELECT conf_agency_id AS agency FROM orders WHERE id = ANY($1)
       UNION SELECT follow_agency_id FROM orders WHERE id = ANY($1)
       UNION SELECT sav_agency_id FROM complaints WHERE order_id = ANY($1)`,
      [orderIds],
    );
    const candidates = delegated.map((row) => Number(row.agency)).filter((id) => id > 0);
    if (!candidates.length) return;
    const agencies = await this.t.platform.query(
      `SELECT DISTINCT l.agency_id FROM platform.agency_links l JOIN platform.shops a ON a.id = l.agency_id
       WHERE l.store_id = $1 AND l.status = 'active' AND l.agency_id = ANY($2::int[])
         AND a.kind = 'agency' AND a.status = 'active' AND a.agency_verified_at IS NOT NULL`,
      [ref.shop.id, candidates],
    );
    for (const { agency_id } of agencies) this.emitLive(Number(agency_id), { type: 'orders' });
  }

  /**
   * Another shop, as one of the person's accounts there (its live updates, its couriers): a store a partner works for,
   * or another of a seller's boutiques (« Toutes les boutiques »).
   */
  private async otherShop(shopId: number, profileId: number): Promise<Ctx> {
    const ref = await this.shop({ id: shopId });
    if (!ref || ref.shop.status === 'archived' || ref.shop.status === 'deleted') throw new core.AppError('not_found', 'Boutique introuvable');
    const p = await core.profileById(ref.db, profileId);
    if (!p?.active) throw new core.AppError('forbidden', 'Votre compte n’est plus actif là-bas');
    return this.ctx(ref, core.makeSession(p));
  }

  call(ref: ShopRef, name: string, session: Session, input: unknown, seller?: number | 'all') {
    return core.call(name, this.ctx(ref, session, seller), input);
  }

  /** What the app shows of a shop (plan, state, how to pay, Pilotix's message, its limits). */
  async info(ref: ShopRef, extra: core.ShopInfoExtra = core.NO_EXTRA) {
    return core.shopInfo(ref.shop, ref.status, await this.settings(), Date.now(), extra);
  }

  /**
   * A session with its shop: the plan and its limits, and what this person has there (owner, other stores, unread
   * answers from Pilotix) — `full` at login and when the app loads; the per-request check only needs the rules.
   */
  async withShop(session: Session, ref: ShopRef, full = true): Promise<Session> {
    // what the app shows follows the person's rights in this boutique (Utilisateurs › Rôles): at login too
    if (full && session.rights === undefined) session = await core.sessionWithRights(ref.db, session, ref.rules);
    const set = await this.settings();
    const extra = full && !ref.shop.demo ? await core.shopInfoExtra(this.t, ref.shop, session.profile.email, set).catch(() => core.NO_EXTRA) : core.NO_EXTRA;
    const platformStaff = full && ref.shop.primary && session.isAdmin ? await core.isStaffEmail(this.t, session.profile.email).catch(() => false) : false;
    return { ...session, shop: core.shopInfo(ref.shop, ref.status, set, Date.now(), extra), ...(platformStaff ? { platformStaff } : {}) };
  }

  private sys = new Map<number, { at: number; s: Promise<Session> }>();
  /**
   * A session acting as the system for a shop (webhooks, scheduled jobs, public landing pages): its first active admin.
   * Kept 30 s: every page view and every photo of a landing page needs it.
   */
  systemSession(ref: ShopRef): Promise<Session> {
    const hit = this.sys.get(ref.shop.id);
    const fresh = !!hit && Date.now() - hit.at < core.CACHE_MS.system;
    core.noteCache('system', fresh);
    if (hit && fresh) return hit.s;
    const s = (async () => {
      const r = (await ref.db.query(`SELECT id FROM profiles WHERE 'admin' = ANY(roles) AND active ORDER BY id LIMIT 1`))[0];
      if (!r) throw new Error(`No admin account in shop ${ref.shop.slug}`);
      const p = await core.profileById(ref.db, Number(r.id));
      return core.makeSession(p!);
    })();
    this.sys.set(ref.shop.id, { at: Date.now(), s });
    s.catch(() => this.sys.delete(ref.shop.id));
    return s;
  }

  /** Shops whose scheduled work runs: not archived, not suspended (and not locked unless `evenLocked`). */
  async jobShops(evenLocked = false, includeAgencies = false, evenArchived = false): Promise<ShopRef[]> {
    const out: ShopRef[] = [];
    for (const s of await core.loadShops(this.t)) {
      // an archived shop: only the jobs that must still clean it (the call recordings' 30 days)
      if (s.status === 'archived' && !evenArchived) continue;
      if (s.kind !== 'store' && !(includeAgencies && s.kind === 'agency')) continue;
      const ref = await this.shop({ id: s.id });
      if (!ref) continue;
      if (!evenLocked && ref.status.locked) continue;
      out.push(ref);
    }
    return out;
  }

  private touched = new Map<number, number>();
  /** Marks the shop as used now (at most every 5 minutes): the control room shows the last activity. */
  touch(ref: ShopRef) {
    const last = this.touched.get(ref.shop.id) ?? 0;
    if (Date.now() - last < 5 * 60_000) return;
    this.touched.set(ref.shop.id, Date.now());
    this.t.platform.query('UPDATE platform.shops SET last_active_at = now() WHERE id = $1', [ref.shop.id]).catch(() => {});
  }

  platformCtx(staff: StaffSession): PCtx {
    return {
      t: this.t,
      staff,
      now: () => Date.now(),
      // the addresses Pilotix's Meta and TikTok apps are given (Pilot AI › Réglages & coûts)
      publicUrl: config.publicUrl || undefined,
      // « Tester l’app Meta » (Pilot AI › Réglages & coûts › Comptes Meta et TikTok): Pilotix's own Meta app, tried here
      metaAppTest: async () => {
        const m = optional('@pilotix/core/dist/social-server');
        if (!m?.testMetaApp) throw new core.AppError('bad_request', 'Comptes liés indisponibles sur ce serveur');
        return m.testMetaApp(this.t, config.publicUrl || '');
      },
      // Pilot AI › Test & lessons: Dellal answers in a shop as for a customer (the shop's system), and Pilot AI's own
      // questions go to Claude on Pilotix's key
      shop: (id) => this.platformShop(id),
      ai: async (req) => {
        const m = optional('@pilotix/core/dist/dellal-server');
        if (!m?.pilotComplete) throw new core.AppError('bad_request', 'Pilot AI indisponible sur ce serveur');
        return m.pilotComplete(this.t, req);
      },
    };
  }

  /** A store as its own system, for the control room (Pilot AI's test chat): live, not archived or deleted. */
  private async platformShop(id: number): Promise<Ctx> {
    const ref = await this.shop({ id });
    if (!ref || ref.shop.kind !== 'store' || ref.shop.status === 'archived' || ref.shop.status === 'deleted') throw new core.AppError('not_found', 'Boutique introuvable');
    return this.ctx(ref, await this.systemSession(ref));
  }

  // ---------------------------------------------------------------- live updates (per shop)
  onLive(fn: (shopId: number, e: LiveEvent) => void) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }
  emitLive(shopId: number, e: LiveEvent) {
    for (const l of this.listeners) {
      try {
        l(shopId, e);
      } catch (err) {
        this.log.warn(`live listener failed: ${(err as Error).message}`);
      }
    }
  }

  async onModuleDestroy() {
    if (this.pilotRestLater) clearTimeout(this.pilotRestLater);
    this.landingStopped = true;
    if (this.landingTimer) clearTimeout(this.landingTimer);
    this.landingTimer = null;
    if (this.domainTimer) clearTimeout(this.domainTimer);
    this.domainTimer = null;
    await this.pool.end();
    await this.publicPool?.end();
  }
}

@Global()
@Module({ providers: [CoreService], exports: [CoreService] })
export class CoreModule {}
