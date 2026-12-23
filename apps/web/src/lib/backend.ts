import { noteCall, noteNetFail, noteNetOk, type ClientReport } from './watch';
import type { BoutiqueAllOut, REGISTRY } from '@pilotix/core';
import { withRobotCheck } from './robot';
import { appBuildHeader, noteAppRefused } from './appBuild';
import { appProofHeader } from './appProof';
import type { Business, Session, AppInfo } from '@pilotix/shared';
import { TRAP_WEB_KEY, TRAP_WEB_PATH } from '@pilotix/shared';
import type { z } from 'zod';
import { pageAi } from './dellal-page-ai';
import { currentShop, setSoonAll } from './features';
import { ambientSeller, Seller } from './seller';
import { store } from './store';

// ---------------------------------------------------------------- typed actions
type Reg = typeof REGISTRY;
export type ProcName = keyof Reg;
export type In<N extends ProcName> = z.input<Reg[N]['input']>;
export type Out<N extends ProcName> = Awaited<ReturnType<Reg[N]['run']>>;
/**
 * « Toutes les boutiques » (seller 'all'): the actions whose answer is not one boutique's shape but every boutique's
 * put together (core: boutiquework.ts › BoutiqueAllOut, next to BOUTIQUE_FANOUT). Read them with `rpcAll` / `useRpcAll`.
 */
export type AllName = keyof BoutiqueAllOut & ProcName;
export type AllOut<N extends AllName> = BoutiqueAllOut[N];
/** their input: the action's own, and the « Boutique » filter (boutiquework.ts › Scope) */
/** zod 4 types an empty `z.object({})` as { [key: string]: never }: read it as {} so the filter below can join it */
type NoIndex<T> = string extends keyof T ? {} : T;
export type AllIn<N extends AllName> = NoIndex<In<N>> & { shops?: number[]; byShop?: Record<string, Record<string, unknown> | null> };

export interface LiveEvent {
  type: string;
  id?: number;
  data?: unknown;
  /** the boutique it happened in (a person with several boutiques hears of all of them) */
  shop?: number;
}

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
    /** the server's whole answer (a login's robot check: { challenge: site key }) */
    public data?: unknown,
  ) {
    super(message);
  }
}

/** One of the person's stores, as the picker shows it. */
export interface StoreChoice {
  id: number;
  name: string;
  slug: string;
  state: string;
  locked: boolean;
  owner: boolean;
  primary: boolean;
  /** a store, or a partner's own space (a confirmation agency, a marketer) */
  kind?: 'store' | 'agency' | 'marketer';
}
/** After the password: several stores (or none) → the picker, with a ticket to choose without the password again. */
export interface PickInfo {
  pick: true;
  ticket: string;
  account: { name: string; email: string; verified: boolean };
  stores: StoreChoice[];
  canAddStore: boolean;
  /** « Créer mon agence » (the person has no confirmation agency yet) */
  canAddAgency?: boolean;
  /** « Créer mon espace marketer » (the person has no marketer space yet) */
  canAddMarketer?: boolean;
  /**
   * The kind of business the person's next boutique gets (shared business.ts): their first boutique's (`businessFixed`:
   * a seller never mixes two kinds), else the one chosen at the sign-up; null: none chosen yet.
   */
  business?: Business | null;
  businessFixed?: boolean;
}
/**
 * After the password: the account has no number of its own yet (or it is not proven while the WhatsApp code is on) →
 * « Vérifiez votre numéro », with the same ticket; then the store (`shop`), the picker or the only store.
 */
export interface PhoneInfo {
  phone: true;
  ticket: string;
  account: { name: string; email: string };
  /** the number already known (to prove), or null (the person types it) */
  current: string | null;
  /** a code is sent by WhatsApp */
  otp: boolean;
  shop: number | null;
}
/**
 * After the password (or Google, or the sign-up link) of a person with the second login step on: the 6-digit code of
 * their phone, or a backup code, with this ticket (10 minutes) — no store is named before it.
 */
export interface CodeInfo {
  twoStep: true;
  ticket: string;
  account: { name: string; email: string };
  shop: number | null;
}
/** Mon profil › Sécurité: the person's own second step. */
export interface TwoStepState {
  on: boolean;
  since: string | null;
  backupLeft: number;
}
/** The WhatsApp code left: where, when the next one can be asked, how long it lives (seconds). */
export interface PhoneSent {
  sent: true;
  phone: string;
  masked: string;
  wait: number;
  ttl: number;
}
export type LoginResult = Session | PickInfo | PhoneInfo | CodeInfo;
type Entered = { token: string; session: Session };
export const isPick = (r: LoginResult): r is PickInfo => (r as PickInfo).pick === true;
export const isCode = (r: unknown): r is CodeInfo => (r as CodeInfo)?.twoStep === true;
export const isPhone = (r: unknown): r is PhoneInfo => (r as PhoneInfo)?.phone === true;

export interface Backend {
  kind: 'remote' | 'demo';
  login(email: string, password: string): Promise<LoginResult>;
  resume(): Promise<Session | null>;
  logout(): void;
  /** `seller`: in a confirmation agency's space, the seller (store) whose orders the action works on */
  call<N extends ProcName>(name: N, input: In<N>, seller?: Seller): Promise<Out<N>>;
  onEvent(fn: (e: LiveEvent) => void): () => void;
  /** Another boutique of the same person (the boutique at the bottom of the menu), without the password again. */
  switchStore(shop: number): Promise<Session>;
  /** Bytes to the server (a planned post's video, piece by piece: PUT /api/cm/video/…). Missing in the preview. */
  upload?(path: string, body: Blob): Promise<unknown>;
}

// ---------------------------------------------------------------- real server
/**
 * The website of a shop (built with its server's address, opened at that address) always talks to that server: nobody
 * can talk an employee into typing another « server » that would receive their password. Only the phone apps (served
 * from localhost) and development ask for it.
 */
export const FIXED_SERVER = !!import.meta.env.VITE_API_URL && /^https?:$/.test(location.protocol) && !['localhost', '127.0.0.1'].includes(location.hostname);

export function serverUrl(): string {
  return ((FIXED_SERVER ? '' : store.get('server')) || import.meta.env.VITE_API_URL || '').replace(/\/+$/, '');
}

/**
 * The backup door: the same app and server at direct.<platform> (pilotix.online → direct.pilotix.online), reached
 * WITHOUT Cloudflare, for when Cloudflare's road from a country is cut. Opened there, the app talks to the address it
 * was opened from (the platform's own address may be the one that does not answer); the links it shows keep the
 * platform's address (serverUrl).
 */
export const BACKUP_DOOR =
  FIXED_SERVER &&
  (() => {
    try {
      return location.hostname === `direct.${new URL(import.meta.env.VITE_API_URL).hostname}`;
    } catch {
      return false;
    }
  })();
/** Where the app sends its requests and opens its live updates: the server's address, or the backup door it was opened from. */
export function apiUrl(): string {
  return BACKUP_DOOR ? location.origin : serverUrl();
}
export function setServerUrl(url: string) {
  store.set('server', url.trim().replace(/\/+$/, '') || null);
}

/** "Mot de passe oublié" (no login): asks the server, at its own address, without a session. */
async function authRequest<T>(path: string, body?: unknown): Promise<T> {
  const base = apiUrl();
  if (!base) throw new ApiError(0, 'Adresse du serveur manquante');
  let res: Response;
  try {
    res = await fetch(`${base}/api${path}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new ApiError(0, 'Serveur injoignable. Vérifiez votre connexion.');
  }
  const data = await res.json().catch(() => undefined);
  if (!res.ok) throw new ApiError(res.status, (data as any)?.message || res.statusText, data);
  return data as T;
}
/** Does this server send reset e-mails? (false when unknown: the link is then not shown) */
export const forgotAvailable = () =>
  authRequest<{ available: boolean }>('/auth/forgot')
    .then((r) => !!r.available)
    .catch(() => false);
export const requestPasswordReset = (email: string) => authRequest<{ ok: true }>('/auth/forgot', { email });
export const resetPasswordWithLink = (token: string, password: string) => authRequest<{ ok: true }>('/auth/reset', { token, password });
/** What a link of an e-mail is: null = used or too old; « unknown » = the server could not be asked (the form shows). */
export const linkKind = (token: string) =>
  authRequest<{ kind: 'reset' | 'invite' | null }>(`/auth/link/${encodeURIComponent(token)}`).catch(() => ({ kind: 'unknown' as const }));
/** The e-mail check link. */
export const verifyEmail = (token: string) => authRequest<{ ok: true }>('/auth/verify', { token });

// ---------------------------------------------------------------- « Créer ma boutique »
export interface SignupInfo {
  open: boolean;
  trialDays: number;
  site: string;
  /** the WhatsApp of the « Besoin d'aide ? » link */
  whatsapp?: string;
  /** the sign-in page designs turned on in the control room (missing: an older server, all of them) */
  designs?: number[];
  /** the Google client id (control room); empty: no button */
  googleClientId?: string;
  /** the form proves the phone with a WhatsApp code before the account is opened */
  phoneCode?: boolean;
}
export const signupInfo = () => authRequest<SignupInfo>('/auth/signup').catch((): SignupInfo => ({ open: false, trialDays: 0, site: '', whatsapp: '' }));
export const storeNameCheck = (name: string, slug?: string) =>
  authRequest<{ slug: string; free: boolean; reason: string | null }>(`/auth/store-name?name=${encodeURIComponent(name)}${slug ? `&slug=${encodeURIComponent(slug)}` : ''}`);
export interface SignupForm {
  name: string;
  email: string;
  password: string;
  phone?: string | null;
  /** the WhatsApp code sent to the phone (when the server asks it) */
  phoneCode?: string;
  storeName: string;
  slug?: string;
  language: 'fr' | 'en' | 'ar';
  referral?: string;
  terms: true;
  /** « Créer mon agence » / « Créer mon espace marketer »: a partner's space (storeName is its name) */
  kind?: 'store' | 'agency' | 'marketer';
  /** a seller's kind of business (products, or the service sold): chosen once, every boutique of theirs has it */
  business?: Business;
}
export const signup = (f: SignupForm) => authRequest<{ ok: true }>('/auth/signup', f);
/** While a phone is typed: not a mobile (« invalid »), another account's (« taken »), or free (null). */
export const phoneCheck = (phone: string, ticket?: string) =>
  authRequest<{ phone: string | null; problem: 'invalid' | 'taken' | null }>('/auth/phone-check', { phone, ...(ticket ? { ticket } : {}) });
/** « Recevoir le code »: a WhatsApp code to the phone typed in the sign-up form. */
export const signupCode = (phone: string) => authRequest<PhoneSent>('/auth/signup/code', { phone });
/** The terms of use and privacy page (Pilotix's own text, else the app's standard one). */
export type LegalInfo = { text: string; company: string; companyAr?: string; email: string; address?: string; phone?: string; taxId?: string };
/** The phone app's latest version and the oldest one still allowed (lib/appUpdate). */
export const appInfo = () => authRequest<AppInfo>('/app');
export const legalText = () => authRequest<LegalInfo>('/legal').catch((): LegalInfo => ({ text: '', company: 'Pilotix', email: '' }));
/** The company that publishes Pilotix, when the control room names one (« Pilotix » alone is the product, not a company). */
export const publisherOf = (d: LegalInfo | null) => (d && d.company.trim() && d.company.trim() !== 'Pilotix' ? d : null);
/** The publisher's name in the page's language: its Arabic name on the pages in Arabic (when written), else its name. */
export const publisherName = (d: LegalInfo, lang: string) => (lang.startsWith('ar') && d.companyAr?.trim()) || d.company.trim();

/** Pilotix's list of Pro marketers (the public page #/pro), or one of them by its code. */
export const publicPros = () => authRequest<{ pros: import('@pilotix/shared').ProCard[] }>('/pro');
export const publicPro = (code: string) => authRequest<import('@pilotix/shared').ProCard>(`/pro/${encodeURIComponent(code)}`);

/**
 * The address of the shop's public links (webhooks, landing pages, given to customers and other services):
 * <server>/api, plus /s/<shop> for every shop but the server owner's.
 */
export function shopApi(base: string): string {
  const s = currentShop();
  return `${base.replace(/\/+$/, '')}/api${s && !s.primary ? `/s/${s.slug}` : ''}`;
}

class RemoteBackend implements Backend {
  kind = 'remote' as const;
  // Trap alarm (ledger P1-01): a fake address and a fake key, left in the built files on purpose and read by nothing.
  // Pilotix never sends them; whoever reads the downloaded code and tries them raises the Doctor's alarm (server
  // trap.ts). Keep it a plain field: the build drops what nothing uses, never a field of a class it keeps.
  readonly exportService = { url: TRAP_WEB_PATH, key: TRAP_WEB_KEY };
  private token = store.get('token');
  private listeners = new Set<(e: LiveEvent) => void>();
  private socket: { disconnect(): void } | null = null;
  onUnauthorized: () => void = () => {};
  /** the shop's subscription stopped (unpaid, suspended): the app reloads the session and shows the lock screen */
  onLocked: () => void = () => {};

  private keep(token: string | null) {
    this.token = token;
    store.set('token', token);
  }

  /**
   * The phone app's session moves on at each use (P1-07c): the server sends a fresh token of the same session in this
   * header (core appsession.ts › APP_SESSION.header). Kept only if this page still uses the token the request carried.
   */
  private renewed(res: Response, sent: string | null) {
    const next = res.ok ? res.headers.get('x-pilotix-token') : null;
    if (next && sent && this.token === sent) this.keep(next);
  }

  private checkingToken: string | null = null;
  private unauthorized(sent: string | null, sessionProbe: boolean) {
    if (!sent || this.token !== sent) return;
    if (sessionProbe) { this.onUnauthorized(); return; }
    // Some actions reject their own password or ticket. Only me.get can reject the device session.
    if (this.checkingToken === sent) return;
    this.checkingToken = sent;
    void this.req('/rpc/me.get', {}).catch(() => {}).finally(() => {
      if (this.checkingToken === sent) this.checkingToken = null;
    });
  }

  private async req<T>(path: string, body?: unknown, extra?: Record<string, string>): Promise<T> {
    const base = apiUrl();
    if (!base) throw new ApiError(0, 'Adresse du serveur manquante');
    // the token this request carries: an answer to an older one (a store just left or deleted) does not log out
    const sent = this.token;
    // inside the phone app, a login carries the app's Play Integrity proof (P1-07c2a, lib/appProof)
    const proof = await appProofHeader(path, () => fetch(`${base}/api/auth/app-nonce`, { method: 'POST' }).then((r) => r.json()));
    let res: Response;
    try {
      res = await fetch(`${base}/api${path}`, {
        method: body === undefined ? 'GET' : 'POST',
        headers: { 'Content-Type': 'application/json', ...appBuildHeader(), ...(this.token ? { Authorization: `Bearer ${this.token}` } : {}), ...proof, ...extra },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    } catch {
      noteNetFail('rien ne répondait', `${base}/api/health`);
      throw new ApiError(0, 'Serveur injoignable. Vérifiez votre connexion.');
    }
    // Cloudflare answered but could not reach the server (520-526): a cut too; any other answer means it is back
    if (res.status >= 520 && res.status <= 526) noteNetFail(`Cloudflare ne joignait pas le serveur (${res.status})`, `${base}/api/health`);
    else noteNetOk();
    const data = await res.json().catch(() => undefined);
    this.renewed(res, sent);
    // after a password change, or the second login step turned on, the server hands this session a fresh token (the old
    // ones stop working in every store)
    if (res.ok && (path === '/rpc/me.password' || path === '/auth/twostep/confirm') && typeof (data as any)?.token === 'string') this.keep((data as any).token);
    if (res.status === 401) this.unauthorized(sent, path === '/rpc/me.get');
    if (res.status === 402 && this.token && this.token === sent) this.onLocked();
    noteAppRefused(res.status);
    if (!res.ok) throw new ApiError(res.status, (data as any)?.message || res.statusText, data);
    return data as T;
  }

  async upload(path: string, body: Blob): Promise<unknown> {
    const base = apiUrl();
    if (!base) throw new ApiError(0, 'Adresse du serveur manquante');
    const sent = this.token;
    let res: Response;
    try {
      res = await fetch(`${base}/api${path}`, { method: 'PUT', headers: { 'Content-Type': 'application/octet-stream', ...appBuildHeader(), ...(this.token ? { Authorization: `Bearer ${this.token}` } : {}) }, body });
    } catch {
      throw new ApiError(0, 'Serveur injoignable. Vérifiez votre connexion.');
    }
    const data = await res.json().catch(() => undefined);
    this.renewed(res, sent);
    if (res.status === 401) this.unauthorized(sent, false);
    noteAppRefused(res.status);
    if (!res.ok) throw new ApiError(res.status, (data as any)?.message || res.statusText, data);
    return data;
  }

  /** A token and a session from the server: kept, live updates connected. */
  private enterWith(r: { token: string; session: Session }) {
    this.keep(r.token);
    this.connect();
    return r.session;
  }
  /** What a login answers: a store entered, or what comes before it (the code, the number, the picker). */
  private entered(r: Entered | PickInfo | PhoneInfo | CodeInfo): LoginResult {
    return 'session' in r ? this.enterWith(r) : r;
  }
  async login(email: string, password: string): Promise<LoginResult> {
    // after a few wrong passwords the server asks Cloudflare's robot check too: done here, then the same login again
    const r = await withRobotCheck((turnstile) => this.req<Entered | PickInfo | PhoneInfo | CodeInfo>('/auth/login', { email, password, ...(turnstile ? { turnstile } : {}) }));
    return this.entered(r);
  }
  /** The second login step: the phone's code or a backup code, with the login's ticket. */
  async twoStep(input: { ticket: string; code: string; shop?: number | null }): Promise<LoginResult> {
    return this.entered(await this.req<Entered | PickInfo | PhoneInfo>('/auth/twostep', { ticket: input.ticket, code: input.code, ...(input.shop ? { shop: input.shop } : {}) }));
  }
  /** Utilisateurs (administrators): is this person's second step on? */
  twoStepOf(id: number) {
    return this.req<{ on: boolean }>(`/auth/twostep/of?id=${id}`);
  }
  twoStepState() {
    return this.req<TwoStepState>('/auth/twostep/state');
  }
  /** « Vérifiez votre numéro »: the number (code off: saved, then on), or the WhatsApp code asked / checked. */
  async phone(input: { ticket: string; phone: string; code?: string; shop?: number | null }): Promise<LoginResult | PhoneSent> {
    const r = await this.req<{ token: string; session: Session } | PickInfo | PhoneInfo | PhoneSent>('/auth/phone', { ticket: input.ticket, phone: input.phone, ...(input.code ? { code: input.code } : {}), ...(input.shop ? { shop: input.shop } : {}) });
    if ('session' in r && 'token' in r && !('pick' in r)) return this.enterWith(r as { token: string; session: Session });
    return r as PickInfo | PhoneInfo | PhoneSent;
  }
  /** Google: its proof, checked by the server ('access': the plain button's window); a new person gets an account. */
  async socialLogin(provider: 'google', token: string, language?: string, kind: 'id' | 'access' = 'id'): Promise<LoginResult> {
    const r = await this.req<Entered | PickInfo | PhoneInfo | CodeInfo>('/auth/social', { provider, token, kind, language });
    return this.entered(r);
  }
  /** The store chosen in the picker. */
  async pick(ticket: string, shop: number) {
    return this.enterWith(await this.req<{ token: string; session: Session }>('/auth/pick', { ticket, shop }));
  }
  /** Another store of the same person (account menu). */
  async switchStore(shop: number) {
    return this.enterWith(await this.req<{ token: string; session: Session }>('/auth/switch', { shop }));
  }
  stores() {
    return this.req<StoreChoice[]>('/auth/stores');
  }
  /**
   * « Ajouter une boutique »: made, then entered (from the picker: with its ticket). `copyFrom`: one of the person's own
   * boutiques whose settings the new one starts with (`copied`: false when that copy failed, null when none was asked).
   */
  async addStore(input: { name: string; slug?: string; kind?: 'store' | 'agency' | 'marketer'; copyFrom?: number; business?: Business }, ticket?: string): Promise<{ session: Session; copied: boolean | null }> {
    const r = await this.req<{ token: string; session: Session; copied?: boolean | null }>(ticket ? '/auth/add-store/ticket' : '/auth/add-store', { ...input, ...(ticket ? { ticket } : {}) });
    return { session: this.enterWith(r), copied: r.copied ?? null };
  }
  /** The sign-up e-mail's link: the store is made and entered (or « you already have an account »). */
  /** The sign-up e-mail's link: the store is made and entered, or (account-only sign-up) the picker to create it, or « you already have an account ». */
  async confirmSignup(token: string): Promise<LoginResult | { exists: true; email: string }> {
    const r = await this.req<Entered | PickInfo | PhoneInfo | CodeInfo | { exists: true; email: string }>('/auth/signup/confirm', { token });
    return 'exists' in r ? r : this.entered(r);
  }
  /** The e-mail check link (from the store picker: with its ticket). */
  verifySend(ticket?: string) {
    return this.req<{ ok: true; already?: boolean; email?: string }>(ticket ? '/auth/verify/send/ticket' : '/auth/verify/send', ticket ? { ticket } : {});
  }
  /** Only the owner: the store and all its data are deleted; the person goes on in another store of theirs (if any). */
  async deleteStore(password: string, name: string): Promise<{ stores: StoreChoice[]; next: Session | null }> {
    const r = await this.req<{ ok: true; stores: StoreChoice[]; next: { token: string; session: Session } | null }>('/auth/delete-store', { password, name });
    return { stores: r.stores, next: r.next ? this.enterWith(r.next) : null };
  }
  /** « Contacter Pilotix » */
  /** A request with this app's token outside /rpc (a shop's own domain…). */
  request<T>(path: string, body?: unknown) {
    return this.req<T>(path, body ?? {});
  }
  support<T>(path: string, body?: unknown) {
    return this.req<T>(`/support${path}`, body);
  }
  /**
   * The backup door (lib/door): a ticket that carries this session to the other address of the same server (its
   * `base`: pilotix.online ↔ direct.pilotix.online keep their logins apart). 2 minutes, once; null: none (not logged in,
   * no answer).
   */
  async doorTicket(base: string): Promise<string | null> {
    if (!this.token || !base) return null;
    try {
      const res = await fetch(`${base}/api/auth/door/ticket`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${this.token}` },
        body: '{}',
        cache: 'no-store',
        credentials: 'omit',
      });
      const j = res.ok ? ((await res.json().catch(() => null)) as { ticket?: unknown } | null) : null;
      return typeof j?.ticket === 'string' ? j.ticket : null;
    } catch {
      return null;
    }
  }
  /** The other side of the backup door: the ticket gives this address its own session (the app then resumes it). */
  async enterThroughDoor(ticket: string): Promise<boolean> {
    try {
      const r = await this.req<{ token: string; session: Session }>('/auth/door', { ticket });
      this.keep(r.token);
      return true;
    } catch {
      return false;
    }
  }
  async resume() {
    if (!this.token) return null;
    try {
      const s = await this.call('me.get', {});
      this.connect();
      return s as Session;
    } catch (e) {
      if (e instanceof ApiError && (e.status === 0 || e.status >= 500 || e.status === 429)) {
        const saved = store.get('session');
        return saved ? (JSON.parse(saved) as Session) : null;
      }
      return null;
    }
  }
  logout() {
    // the session ends on the server too (this device only): its token is refused from now on
    const token = this.token;
    const base = apiUrl();
    if (token && base)
      fetch(`${base}/api/auth/logout`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: '{}', keepalive: true }).catch(() => {});
    this.keep(null);
    this.socket?.disconnect();
  }
  call<N extends ProcName>(name: N, input: In<N>, seller?: Seller): Promise<Out<N>> {
    return this.req(`/rpc/${name}`, input ?? {}, seller === undefined ? undefined : { 'X-Seller': String(seller) });
  }
  onEvent(fn: (e: LiveEvent) => void) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }
  private async connect() {
    this.socket?.disconnect();
    const { io } = await import('socket.io-client');
    // the token is read again at each reconnection: the phone app's session moves on at each use (P1-07c)
    const s = io(apiUrl(), { path: '/live', auth: (cb) => cb({ token: this.token }), transports: ['websocket', 'polling'], reconnectionDelayMax: 10_000 });
    s.on('event', (e: LiveEvent) => this.listeners.forEach((l) => l(e)));
    this.socket = s;
  }
}

// ---------------------------------------------------------------- demo (PostgreSQL in the browser, same rules)
/** Actions whose result the demo keeps in this browser across reloads (its database is rebuilt each time). */
const DEMO_KEEP = new Set(['confirmation.addColPreset', 'confirmation.deleteColPreset', 'me.setUi']);
/** Actions that need the demo's partners (a confirmation agency, a marketer): they are made the first time. */
const NEEDS_PARTNERS = /^(partners|agency|mk)\./;
type Core = typeof import('@pilotix/core');
type ShopCtx = NonNullable<import('@pilotix/core').Ctx['shop']>;
class DemoBackend implements Backend {
  kind = 'demo' as const;
  private session: Session | null = null;
  /** the partner's space opened (its schema and rules); null: the demo store */
  private space: { schema: string; shop: ShopCtx } | null = null;
  /** the demo store's rules, once the platform's tables exist (with the partners) */
  private storeShop: ShopCtx | null = null;
  private listeners = new Set<(e: LiveEvent) => void>();
  private ready: Promise<{ core: Core; db: import('@pilotix/core').Db; t: import('@pilotix/core').Tenancy }> | null = null;
  private partners: Promise<void> | null = null;
  /** the demo owner's two other boutiques (« Mes boutiques »), made once, a few seconds after the app opens */
  private boutiques: Promise<void> | null = null;
  /** the demo's service seller (« Centre Nour », a training centre): its own boutique, made the first time it logs in */
  private services: Promise<void> | null = null;
  private boutiquesSoon = false;
  /** the demo's agency is being made in the background (the seller's « Assigner un agent », its orders' chips) */
  private partnersSoon = false;
  progress: (msg: string) => void = () => {};

  private boot() {
    void pageAi(); // start talking to Claude early when the preview is opened in Claude
    if (!this.ready)
      this.ready = (async () => {
        this.progress('Démarrage de la base de démonstration…');
        const [{ PGlite }, core] = await Promise.all([import('@electric-sql/pglite'), import('@pilotix/core')]);
        const pg = new PGlite();
        // several shops in one database (the store, and the partners made when first needed), as on a server
        const t = core.pgliteTenancy(pg as any);
        const db = t.shop('public');
        await core.migrate(db, (sql) => t.exec('public', sql));
        this.progress('Création des commandes d’exemple…');
        // (the bell's demo lines in the viewer's language; the demo team reads Pilotix in it too)
        const lang = (['fr', 'en', 'ar'] as const).find((l) => l === store.get('lang')) ?? 'fr';
        await core.seedDemo(db, { orders: Number(import.meta.env.VITE_DEMO_ORDERS) || 2400, expanded: true, lang });
        if (lang !== 'fr') await db.query('UPDATE profiles SET language = $1', [lang]);
        await core.seedPilotDemo(db);
        // Pilot AI › Comptes: the sample linked account's Page and ad account, used by this boutique
        await core.seedSocialPreview(db);
        // the preview opened in Claude: its counter turned on, with a day of sales (Point de vente; off in a shop until an
        // administrator turns it on)
        if (import.meta.env.VITE_DEMO_ONLY === '1') await core.seedPos(db);
        // and Rendez-vous turned on: a training's three sessions and their bookings (the designs of 24 Nov 2026)
        if (import.meta.env.VITE_DEMO_ONLY === '1') await core.seedRdv(db);
        // the demo database is rebuilt on every reload: put back the column presets and screen choices kept in this browser
        await core.demoRestore(db, store.json<import('@pilotix/core').DemoKeep | null>('demo-keep', null)).catch(() => {});
        return { core, db, t };
      })();
    return this.ready;
  }
  /** The demo's confirmation agency and marketer, with their teams, contracts, orders, ad sets and bills (once). */
  private withPartners() {
    if (!this.partners)
      this.partners = (async () => {
        const { core, t } = await this.boot();
        // the agency's second seller is one of the demo owner's boutiques (core demoPartners.ts): made first, once
        await this.withBoutiques();
        this.progress('Création de l’agence et du marketer d’exemple…');
        await core.seedDemoPartners(t);
        const s = (await core.loadShop(t, { primary: true }))!;
        const set = await core.platformSettings(t);
        this.storeShop = core.shopCtx(s, core.shopStatus(s, Date.now(), set.trial.graceDays), set.soon.features);
      })();
    return this.partners;
  }
  /** The demo's service seller's boutique (« Leads » instead of « Commandes »: shared business.ts), once. */
  private withServices() {
    if (!this.services)
      this.services = (async () => {
        const { core, t } = await this.boot();
        this.progress('Création du centre de formation d’exemple…');
        await core.seedDemoServices(t);
      })();
    return this.services;
  }
  /** The demo owner's other boutiques, with the platform's tables (as on a server); the lists on screen ask again. */
  private withBoutiques() {
    if (!this.boutiques)
      this.boutiques = (async () => {
        const { core, t } = await this.boot();
        await core.seedDemoBoutiques(t);
        const s = (await core.loadShop(t, { primary: true }))!;
        const set = await core.platformSettings(t);
        this.storeShop = core.shopCtx(s, core.shopStatus(s, Date.now(), set.trial.graceDays), set.soon.features);
        setTimeout(() => this.listeners.forEach((l) => l({ type: 'settings' })), 0);
      })();
    return this.boutiques;
  }
  /** Another of the demo owner's boutiques: the same account there (the demo password), its rules, what the app shows of it. */
  async switchStore(id: number): Promise<Session> {
    const { core, db, t } = await this.boot();
    await this.withBoutiques();
    const email = this.session?.profile.email;
    if (!email) throw new ApiError(401, 'Session expirée');
    const { DEMO_PASSWORD } = await import('@pilotix/shared');
    const s = await core.loadShop(t, { id });
    if (!s || s.kind !== 'store') throw new ApiError(404, 'Boutique introuvable');
    try {
      if (s.primary) {
        this.session = await core.login(db, email, DEMO_PASSWORD);
        this.space = null;
        setSoonAll(core.PLATFORM_DEFAULTS.soon.features);
      } else {
        const set = await core.platformSettings(t);
        const st = core.shopStatus(s, Date.now(), set.trial.graceDays);
        const session = await core.login(t.shop(s.schema), email, DEMO_PASSWORD);
        this.session = { ...session, shop: core.shopInfo(s, st, set, Date.now()) };
        this.space = { schema: s.schema, shop: core.shopCtx(s, st, set.soon.features) };
      }
    } catch (e: any) {
      throw new ApiError(403, e?.message ?? 'Vous n’avez pas de compte dans cette boutique');
    }
    return this.session;
  }
  async login(email: string, password: string): Promise<LoginResult> {
    const { core, db, t } = await this.boot();
    const { DEMO_ACCOUNTS, DEMO_PARTNER_ACCOUNTS, DEMO_SERVICE_ACCOUNTS, DEMO_SERVICE_TEAM } = await import('@pilotix/shared');
    const mail = email.trim().toLowerCase();
    // the demo's service seller and its team: its own boutique (a store selling a service)
    const service: { slug: string } | undefined = DEMO_SERVICE_ACCOUNTS.find((a) => a.email === mail) ?? DEMO_SERVICE_TEAM.find((a) => a.email === mail);
    if (service) {
      await this.withServices();
      const s = (await core.loadShop(t, { slug: service.slug }))!;
      const set = await core.platformSettings(t);
      const st = core.shopStatus(s, Date.now(), set.trial.graceDays);
      try {
        const session = await core.login(t.shop(s.schema), email, password);
        this.session = { ...session, shop: core.shopInfo(s, st, set, Date.now()) };
      } catch (e: any) {
        throw new ApiError(401, e.message);
      }
      this.space = { schema: s.schema, shop: core.shopCtx(s, st, set.soon.features) };
      setSoonAll(core.PLATFORM_DEFAULTS.soon.features);
      store.set('demo-user', email);
      return this.session;
    }
    let partner: { kind: string } | undefined = DEMO_PARTNER_ACCOUNTS.find((a) => a.email === mail);
    // someone of a partner's team (an agency's agent, a marketer's teammate): in that partner's space
    if (!partner && !DEMO_ACCOUNTS.some((a) => a.email === mail)) {
      await this.withPartners();
      for (const s of await core.loadShops(t))
        if (s.kind !== 'store' && (await t.shop(s.schema).query('SELECT 1 FROM profiles WHERE lower(email) = $1 AND active', [mail]))[0]) {
          partner = { kind: s.kind };
          break;
        }
    }
    try {
      if (partner) {
        // the partner's own space: its shop, its rules, what the app shows of it
        await this.withPartners();
        const s = (await core.loadShops(t)).find((x) => x.kind === partner.kind)!;
        const set = await core.platformSettings(t);
        const st = core.shopStatus(s, Date.now(), set.trial.graceDays);
        const session = await core.login(t.shop(s.schema), email, password);
        this.session = { ...session, shop: core.shopInfo(s, st, set, Date.now()) };
        this.space = { schema: s.schema, shop: core.shopCtx(s, st, set.soon.features) };
      } else {
        this.session = await core.login(db, email, password);
        this.space = null;
        // the demo's own store carries no shop info: the menu takes the « Bientôt » list from here (the platform's
        // tables are not made yet at this point, and the demo has no control room: its list is Pilotix's own)
        setSoonAll(core.PLATFORM_DEFAULTS.soon.features);
      }
    } catch (e: any) {
      throw new ApiError(401, e.message);
    }
    store.set('demo-user', email);
    return this.session;
  }
  async resume() {
    const email = store.get('demo-user');
    if (!email) return null;
    try {
      const { DEMO_PASSWORD } = await import('@pilotix/shared');
      const r = await this.login(email, DEMO_PASSWORD);
      return isPick(r) || isPhone(r) || isCode(r) ? null : r;
    } catch {
      return null;
    }
  }
  logout() {
    this.session = null;
    this.space = null;
    store.set('demo-user', null);
  }
  async call<N extends ProcName>(name: N, input: In<N>, seller?: Seller): Promise<Out<N>> {
    const { core, db, t } = await this.boot();
    if (!this.session) throw new ApiError(401, 'Session expirée');
    const s = this.session;
    if ((this.space && this.space.shop.kind !== 'store') || NEEDS_PARTNERS.test(String(name))) await this.withPartners();
    // the seller's agency on his orders and in « Assigner un agent » (owner's rule, 26 Nov 2026): the first time a screen
    // asks, the demo makes its agency a few seconds later, then the screens read again — the page is not slowed down
    else if (!this.partners && !this.partnersSoon && /^(orders\.agencyNames|confirmation\.meta)$/.test(String(name))) {
      this.partnersSoon = true;
      window.setTimeout(() => void this.withPartners().then(() => this.listeners.forEach((l) => l({ type: 'orders' }))), 1500);
    }
    // « Mes boutiques »: the demo owner's other boutiques. The first list (the menu, as the app opens) shows this boutique
    // alone and has them made a few seconds later, so the first page is not slowed down.
    if (String(name).startsWith('boutiques.')) {
      if (this.boutiques || name !== 'boutiques.list') await this.withBoutiques();
      else if (!this.boutiquesSoon) {
        this.boutiquesSoon = true;
        window.setTimeout(() => void this.withBoutiques(), 4000);
      }
    }
    // Dellal, Pilot Comments, AI Spy and the landing pages' AI title answer with Claude when the preview is opened in
    // Claude (see dellal-page-ai.ts)
    const dellalAi = /^(dellal|cm|spy)\.|^landing\.aiTitle$/.test(String(name)) ? await pageAi() : null;
    const base = { session: s, now: () => Date.now(), emit: (e: LiveEvent) => setTimeout(() => this.listeners.forEach((l) => l(e)), 0), ...(dellalAi ? { dellalAi } : {}) };
    // a partner's space: its own shop, and the seller chosen at the top of the page (its work runs in that store); a
    // store: « Toutes les boutiques », or an order of another of the owner's boutiques (boutiquework.ts)
    const inStore = !this.space || this.space.shop.kind === 'store';
    if (inStore && seller !== undefined) await this.withBoutiques();
    const scope = seller === undefined ? {} : inStore ? { boutique: seller } : { seller };
    const ctx = this.space
      ? { ...base, db: t.shop(this.space.schema), t, shop: this.space.shop, ...scope }
      : { ...base, db, ...(this.storeShop ? { t, shop: this.storeShop, ...scope } : {}) };
    try {
      const out = (await core.call(name as string, ctx as import('@pilotix/core').Ctx, input)) as Out<N>;
      if (DEMO_KEEP.has(name as string) && !this.space) await core.demoSnapshot(db).then((k) => store.set('demo-keep', JSON.stringify(k))).catch(() => {});
      // as the server does (api.ts: withShop): the session asked again keeps its shop — an agency's or a marketer's own
      // space stays theirs (without it, the app opened them as a store)
      if (name === 'me.get' && s.shop) return { ...(out as Session), shop: s.shop } as Out<N>;
      return out;
    } catch (e: any) {
      const status = { forbidden: 403, not_found: 404, bad_request: 400, conflict: 409, unauthorized: 401, payment_required: 402 }[e?.code as string] ?? 500;
      throw new ApiError(status, e?.message ?? 'Erreur');
    }
  }
  onEvent(fn: (e: LiveEvent) => void) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }
}

export const DEMO_AVAILABLE = import.meta.env.VITE_DEMO === '1';
/** In the preview build (no server) the demo is the only backend. */
export const DEMO_ONLY = import.meta.env.VITE_DEMO_ONLY === '1';
/**
 * The in-browser demo exists only in the demo builds: the Pilotix artifact in Claude (and GitHub Pages' preview). The
 * live site (pilotix.online) carries none of it — no demo engine, no made-up data, no demo accounts (25 Nov 2026): every
 * use of DemoBackend sits behind this constant, so the live build leaves it out.
 */
export const DEMO_BUILD = DEMO_ONLY || DEMO_AVAILABLE;

const remote = new RemoteBackend();
let demo: DemoBackend | null = null;
export let backend: Backend = DEMO_BUILD && (DEMO_ONLY || store.get('mode') === 'demo') ? (demo = new DemoBackend()) : remote;

export function switchDemo(on: boolean) {
  if (!DEMO_BUILD) return backend;
  store.set('mode', on ? 'demo' : null);
  backend = on ? (demo ??= new DemoBackend()) : remote;
  return backend;
}
/** The demo running in this browser: no server, so nothing leaves it (no notification rings). */
export const inBrowserDemo = () => DEMO_BUILD && backend.kind === 'demo';
export const onDemoProgress = (fn: (m: string) => void) => {
  if (DEMO_BUILD && backend instanceof DemoBackend) backend.progress = fn;
};
export const setOnUnauthorized = (fn: () => void) => (remote.onUnauthorized = fn);
export const setOnLocked = (fn: () => void) => (remote.onLocked = fn);
/** The server (several stores, sign-up, « Contacter Pilotix »): its own calls. */
export const server = remote;

// ---------------------------------------------------------------- a shop's own domain name (server only)
export interface DomainState {
  domain: string | null;
  status: 'none' | 'pending' | 'ok';
  ips?: string[];
  /** the TXT record proving the domain is this shop's */
  proof?: { name: string; value: string } | null;
  host?: string;
}
const onServer = () => {
  if (backend !== remote) throw new ApiError(400, 'Pas dans la démo');
  return remote;
};
/** the demo: a sample domain, ready, kept in this browser only (nothing is checked or sent) */
const DEMO_IP = '203.0.113.10';
const demoProof = (d: string) => ({ name: `_pilotix.${d}`, value: 'pilotix-demo-0000' });
let demoDomain: DomainState = { domain: 'ma-boutique.dz', status: 'ok', ips: [DEMO_IP], proof: demoProof('ma-boutique.dz'), host: 'pilotix.online' };
export const domainGet = (): Promise<DomainState> => (!DEMO_BUILD || backend === remote ? remote.request<DomainState>('/shop/domain/get') : Promise.resolve({ ...demoDomain }));
export const domainSet = (domain: string | null): Promise<DomainState> => {
  if (!DEMO_BUILD || backend === remote) return remote.request<DomainState>('/shop/domain', { domain });
  demoDomain = domain ? { ...demoDomain, domain, status: domain === demoDomain.domain ? demoDomain.status : 'pending', proof: demoProof(domain) } : { ...demoDomain, domain: null, status: 'none', proof: null };
  return Promise.resolve({ ...demoDomain });
};
/** « Vérifier »: the TXT proof, then the site opened in HTTPS through the domain (Cloudflare or not); `why` = what failed */
export const domainCheck = () =>
  !DEMO_BUILD || backend === remote
    ? remote.request<{ ok: boolean; found: string[]; proof?: boolean; https?: boolean; why?: string }>('/shop/domain/check')
    : Promise.resolve({ ok: demoDomain.status === 'ok', found: [] as string[], proof: demoDomain.status === 'ok', https: demoDomain.status === 'ok', why: undefined as string | undefined });

/**
 * Call an action on the current backend (server or demo). `seller` (a confirmation agency's space): the seller whose
 * orders it works on — null: none (the agency itself); not given: the seller of what is open on screen, if any.
 */
export function rpc<N extends ProcName>(name: N, input: In<N>, seller?: Seller | null): Promise<Out<N>> {
  const s = seller === undefined ? ambientSeller() : seller === null ? undefined : seller;
  // the browser watcher (lib/watch): an action asked again and again (a loop), or slow
  const t0 = performance.now();
  const p = backend.call(name, input, s);
  void p.then(
    () => noteCall(name, performance.now() - t0),
    () => noteCall(name, 0),
  );
  return p;
}

/** The same over every boutique (seller 'all'): the server puts the boutiques' answers together (AllOut). */
export function rpcAll<N extends AllName>(name: N, input: AllIn<N>): Promise<AllOut<N>> {
  return rpc(name, input as In<N>, 'all') as Promise<unknown> as Promise<AllOut<N>>;
}

/** The browser watcher's door on the server (Control room › Doctor). Never in the demo. */
export const sendClientReport = (items: ClientReport[]) => onServer().request('/client-report', { items });

// The browser demo only (data made up, in this page): its actions reachable from the console, to try a scenario fast
// (e.g. change an order as the owner, then open the depot). Never on a real server (not even in its build).
if (DEMO_BUILD && typeof window !== 'undefined')
  (window as unknown as { pxDemo?: unknown }).pxDemo = (name: ProcName, input: unknown) => {
    if (backend.kind !== 'demo') throw new Error('demo only');
    return backend.call(name, input as never);
  };
