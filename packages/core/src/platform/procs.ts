// The control room's actions (Pilotix staff only): shops, trials, payments, plans and their menus, staff, settings,
// the journal, sign-ups and messages from stores. Same shape as the shops' actions (input checked, roles
// checked), own registry. Pilotix never sees what is inside a store: only its numbers (accounts, livreurs, orders).
import { ACCOUNT_LIMITS, BILL_CURRENCIES, BILL_LINES, BILL_MAX_CENTS, cleanSoon, FEATURE_KEYS, normalizeAccountPhone, passwordProblem, PLATFORM_SETTINGS_LIMITS as SL, PLATFORM_SHOP_LIMITS, PLATFORM_TOOLS_LIMITS as TL } from '@pilotix/shared';
import bcrypt from 'bcryptjs';
import { z, ZodTypeAny } from 'zod';
import { Db, isoOrNull, num, numOrNull } from '../db';
import { AppError, bad, Ctx, forbidden, inputTooBig, notFound } from '../rpc';
import { staffTotpOn, totpConfirm, totpOff, totpReset, totpStart } from './totp';
import { hashPassword } from '../modules/users';
import { courierCatalog } from '../couriers/catalog';
import { clearCourierTestKeys, courierTestState, saveCourierTestKeys } from './courierTests';
import { addWatchItems, courierUsage, removeCourier, removedCouriers, removeWatchItem, restoreCourier, setWatchStatus, watchState } from './courierWatch';
import { protectionStats } from './reputation';
import { latestApp } from './appUpdate';
import { activeShields, cleanShieldPath, listShields, SHIELD_LIMITS as SHL, SHIELD_METHODS, shieldRow } from './shields';
import { syncAgency } from '../modules/agencies';
import { SLUG_LOCKED } from '../modules/boutiques';
import { moveOwner } from './owner';
import { accountByEmail, accountById, dropForeignPassword, foreignPassword, makeAccountToken, NO_ACCOUNT, sha256Hex } from './accounts';
import { twoStepReset } from './twostep';
import { rewardReferrer, ReferralReward } from './reminders';
import { staffReply, staffSetStatus, staffThread, staffThreads, staffUnread } from './support';
import { CLAIM_COLUMNS, claimRow } from './claims';
import { addCredits, cleanCredits, creditLog, creditsConfig, saveCreditsConfig, wallet } from './credits';
import {
  cleanFeatures,
  cleanPayAlert,
  PAY_ALERT_LANG_RE,
  PAY_ALERT_TEMPLATE_RE,
  keepSellerBilling,
  mainShopOf,
  sellerShops,
  sellerUsage,
  loadPlans,
  loadShop,
  loadShops,
  platformSettings,
  PlatformSettings,
  provisionShop,
  setPlatformSetting,
  Shop,
  shopFeatures,
  planBaseFeatures,
  shopMaxDrivers,
  shopMaxOrders,
  shopMaxUsers,
  shopStatus,
  shopUsage,
  ShopUsage,
  slugify,
  slugOk,
  NAME_RESERVED,
  toPlan,
} from './shops';
import type { Tenancy } from './tenancy';
import { healthDb } from './dbsize';
import * as pilot from '../modules/pilotlearn';
import * as exam from '../modules/pilotexam';
import * as cases from '../modules/pilotcases';
import { pilotixLessons } from '../modules/pilotexamdata';
import { atelierToday, GOOGLE_KEY_RE, HIGGSFIELD_PART_RE, higgsfieldState, saveAtelierConfig, OPENAI_KEY_RE, openaiState, pilotConfig, pilotToday, saveHiggsfieldKey, saveOpenaiKey, savePilotConfig, saveVoiceConfig, voiceConfig, voiceToday, VOICE_MODEL } from './pilotai';
import { saveStore, storeStatus, testStore } from '../photostore';
import { AI_FEATURES, aiBill, aiLabOfMonth, aiProviderSpend, aiUsageOfMonth, aiUsageSince, monthOf, saveAiBill } from './aiusage';
import { readBill, setBillCost, setBillLimit } from './bill';
import { pilotTry, TestPhoto } from '../modules/dellal';
import { addCoachLahja, decideLahja, decideManyLahja, LAHJA_NO_CHANGE, lahjaAccepted, lahjaErr, lahjaState, lahjaWaiting, LahjaWord } from '../modules/lahja';
import { copyVocab, forgetVocab, importVocab, learnVocab, readCentimes, removeVocab, saveVocab, vocabBlock, vocabChanges, vocabCounts, vocabFor, vocabList, VOCAB } from '../modules/vocab';
import { darijaBookFile, darijaBookLive, darijaDraft, darijaErr, darijaVersions, discardDarijaDraft, restoreDarijaBook, saveDarijaBook, snapshotDarijaLessons } from '../modules/darijabook';
import { cmBoard, dellalBoard, dellalBooks, dellalBookText, dellalMore, spyBoard } from './aiboard';
import { saveSpyPlatformConfig, SPY_PER_SHOP_MAX, SPY_TOOLS, spyPlatformConfig, spyPlatformKey, spySearchesToday, type SpyTool } from './spykey';
import { spyTryKey } from '../modules/spy';
import { appReady, rotateSocialVerifyToken, saveSocialApps, socialApps, SocialAppsInput, socialCounts, SocialTest, socialUrls } from '../modules/social';

export const STAFF_ROLES = ['owner', 'manager', 'support'] as const;
export type StaffRole = (typeof STAFF_ROLES)[number];
export interface StaffSession {
  id: number;
  name: string;
  email: string;
  role: StaffRole;
}

export interface PCtx {
  t: Tenancy;
  staff: StaffSession;
  now: () => number;
  /** the server only: a shop as its own system (Pilot AI › Test & lessons: Dellal answers there as for a customer) */
  shop?: (shopId: number) => Promise<Ctx>;
  /** the server only: Pilot AI's own question to Claude, on Pilotix's key (the lessons chat) */
  ai?: pilot.TeachAsk;
  /** the server's public address (PUBLIC_URL): the addresses Pilotix's Meta and TikTok apps are given */
  publicUrl?: string;
  /** the server only: Pilotix's own Meta app tried (its webhook's fields, refused signatures, its address from the Internet) */
  metaAppTest?: () => Promise<SocialTest>;
}

export interface PProcedure<S extends ZodTypeAny = ZodTypeAny, R = unknown> {
  /** who may run it (the owner always may) */
  roles: StaffRole[];
  input: S;
  run: (ctx: PCtx, input: z.infer<S>) => Promise<R>;
}
const pproc = <S extends ZodTypeAny, R>(roles: StaffRole[], input: S, run: (ctx: PCtx, input: z.infer<S>) => Promise<R>): PProcedure<S, R> => ({ roles, input, run });

const ALL: StaffRole[] = ['owner', 'manager', 'support'];
const MANAGERS: StaffRole[] = ['owner', 'manager'];
const OWNER: StaffRole[] = ['owner'];

export const PAYMENT_METHODS = ['baridimob', 'ccp', 'cash', 'virement', 'autre'] as const;

// ---------------------------------------------------------------- staff login
const toStaff = (r: any): StaffSession => ({ id: num(r.id), name: r.name, email: r.email, role: r.role });
let dummy: Promise<string> | null = null;

/** Pilotix staff login: e-mail + password → the staff session and its token version. */
export async function staffLogin(t: Tenancy, email: string, password: string): Promise<{ staff: StaffSession; tv: number }> {
  const r = (await t.platform.query('SELECT * FROM platform.staff WHERE email = $1', [email.trim().toLowerCase()]))[0];
  const ok = r ? await bcrypt.compare(password, r.password_hash) : await bcrypt.compare(password, await (dummy ??= bcrypt.hash('not-a-real-password', 12)));
  if (!r || !ok) throw new AppError('unauthorized', 'Email ou mot de passe incorrect');
  if (!r.active) throw new AppError('unauthorized', 'Votre compte est désactivé');
  await t.platform.query('UPDATE platform.staff SET last_login_at = now() WHERE id = $1', [r.id]);
  return { staff: toStaff(r), tv: num(r.token_version) };
}

/** The control room's two-step login: a 6-digit code e-mailed at each login (10 minutes, 5 tries, once). */
export async function makeStaffCode(t: Tenancy, staffId: number, now = Date.now()): Promise<string> {
  const r = globalThis.crypto.getRandomValues(new Uint32Array(1))[0] % 1_000_000;
  const code = String(r).padStart(6, '0');
  await t.platform.query('UPDATE platform.staff_codes SET used_at = $2::timestamptz WHERE staff_id = $1 AND used_at IS NULL', [staffId, new Date(now).toISOString()]);
  await t.platform.query('INSERT INTO platform.staff_codes (staff_id, code_hash, created_at, expires_at) VALUES ($1, $2, $3::timestamptz, $4::timestamptz)', [
    staffId,
    await sha256Hex(`${staffId}:${code}`),
    new Date(now).toISOString(),
    new Date(now + 10 * 60_000).toISOString(),
  ]);
  return code;
}
export async function checkStaffCode(t: Tenancy, staffId: number, code: string, now = Date.now()): Promise<boolean> {
  const r = (
    await t.platform.query('SELECT id, code_hash, attempts FROM platform.staff_codes WHERE staff_id = $1 AND used_at IS NULL AND expires_at > $2::timestamptz ORDER BY id DESC LIMIT 1', [
      staffId,
      new Date(now).toISOString(),
    ])
  )[0];
  if (!r) return false;
  if (num(r.attempts) >= 5) return false;
  if (r.code_hash !== (await sha256Hex(`${staffId}:${String(code).trim()}`))) {
    await t.platform.query('UPDATE platform.staff_codes SET attempts = attempts + 1 WHERE id = $1', [r.id]);
    return false;
  }
  await t.platform.query('UPDATE platform.staff_codes SET used_at = $2::timestamptz WHERE id = $1', [r.id, new Date(now).toISOString()]);
  return true;
}

/** The staff member of a token, if still active with the same token version. */
export async function staffById(t: Tenancy, id: number, tv: number): Promise<StaffSession | null> {
  const r = (await t.platform.query('SELECT * FROM platform.staff WHERE id = $1', [id]))[0];
  return r && r.active && num(r.token_version) === tv ? toStaff(r) : null;
}

/** Is this e-mail also a Pilotix staff account? (the shop menu then shows the way to the control room) */
export async function isStaffEmail(t: Tenancy, email: string): Promise<boolean> {
  return (await t.platform.query('SELECT 1 FROM platform.staff WHERE email = $1 AND active', [email.trim().toLowerCase()])).length > 0;
}

// ---------------------------------------------------------------- helpers
/** Writes one line of the control room's journal. */
export async function recordAudit(t: Tenancy, staff: StaffSession, action: string, shopId: number | null, details: Record<string, unknown> = {}) {
  await t.platform.query('INSERT INTO platform.audit (staff_id, staff_name, shop_id, action, details) VALUES ($1,$2,$3,$4,$5)', [staff.id, staff.name, shopId, action, JSON.stringify(details)]);
}
const audit = (ctx: PCtx, action: string, shopId: number | null, details: Record<string, unknown> = {}) => recordAudit(ctx.t, ctx.staff, action, shopId, details);

async function needShop(ctx: PCtx, id: number): Promise<Shop> {
  const s = await loadShop(ctx.t, { id });
  if (!s) throw notFound('Boutique introuvable');
  return s;
}

export interface PaymentIn {
  amount: number;
  method: (typeof PAYMENT_METHODS)[number];
  months: number;
  reference?: string;
  note?: string;
  paidAt?: string;
  planId?: number;
}

/**
 * Records a payment received on a shop holding its plan (the seller's first boutique): the receipt's number, the paid
 * period grown by `months` (from today, or the end of the trial / of the period already paid when still ahead), a
 * suspended shop back on, the referrer's reward; audited. Used by « Enregistrer un paiement » and by « Valider » of a
 * store's « J'ai payé ». `inTx` runs in the same transaction, with the payment's id (the claim marked accepted).
 */
async function recordPayment(ctx: PCtx, s: Shop, i: PaymentIn, inTx?: (db: Db, paymentId: number) => Promise<void>) {
  if (s.primary || s.demo) throw bad('Pas de paiement pour cette boutique');
  if (i.planId !== undefined && !(await loadPlans(ctx.t)).some((p) => p.id === i.planId)) throw bad('Formule introuvable');
  const set = await platformSettings(ctx.t);
  const out = await ctx.t.platform.tx(async (db) => {
    const cur = (await db.query('SELECT status FROM platform.shops WHERE id = $1 FOR UPDATE', [s.id]))[0];
    // receipts are numbered per year, one after the other (one payment at a time takes its number)
    await db.query('SELECT pg_advisory_xact_lock(7340211)');
    const year = new Date(i.paidAt ? Date.parse(i.paidAt) : ctx.now()).getUTCFullYear();
    const seq = num((await db.query(`SELECT COALESCE(max(substring(receipt_no from 9)::int), 0) AS n FROM platform.payments WHERE receipt_no LIKE $1`, [`PX-${year}-%`]))[0]?.n) + 1;
    const receiptNo = `PX-${year}-${String(seq).padStart(4, '0')}`;
    // from today, or from the end of the trial / of the period already paid when it is still ahead
    const p = (
      await db.query(
        `INSERT INTO platform.payments (shop_id, amount, method, reference, months, plan_id, period_from, period_to, paid_at, note, created_by, receipt_no)
         SELECT $1, $2, $3, $4, $5, $6, x.f, x.f + make_interval(months => $5), COALESCE($7::timestamptz, now()), $8, $9, $10
           FROM (SELECT GREATEST(now(), paid_until, trial_ends_at) AS f FROM platform.shops WHERE id = $1) x
         RETURNING id, period_to`,
        [s.id, i.amount, i.method, i.reference || null, i.months, i.planId ?? s.planId, i.paidAt ? new Date(i.paidAt).toISOString() : null, i.note || null, ctx.staff.id, receiptNo],
      )
    )[0];
    await db.query(
      `UPDATE platform.shops sh SET paid_until = p.period_to, plan_id = COALESCE($3, sh.plan_id),
         status = CASE WHEN sh.status = 'suspended' THEN 'active' ELSE sh.status END,
         status_reason = CASE WHEN sh.status = 'suspended' THEN NULL ELSE sh.status_reason END
         FROM platform.payments p WHERE sh.id = $1 AND p.id = $2`,
      [s.id, p.id, i.planId ?? null],
    );
    // the first payment of a store another one brought: that one gets its free months
    // (a payment of 0 DA — a gift, a correction — is not the store's first real payment)
    const reward = i.amount > 0 ? await rewardReferrer(db, set, s.id, num(p.id)) : null;
    if (inTx) await inTx(db, num(p.id));
    return { id: num(p.id), paidUntil: isoOrNull(p.period_to), reactivated: cur.status === 'suspended', receiptNo, reward };
  });
  await audit(ctx, 'payment.add', s.id, { amount: i.amount, method: i.method, months: i.months, paidUntil: out.paidUntil, reference: i.reference ?? null, reactivated: out.reactivated, receipt: out.receiptNo });
  if (out.reward) await audit(ctx, 'referral.reward', out.reward.referrerShopId, { months: out.reward.months, from: s.name, paidUntil: out.reward.paidUntil });
  const mails: OwnerMail[] = [];
  if (out.reward?.to) mails.push({ kind: 'reward', to: out.reward.to, name: out.reward.name, language: out.reward.language, reward: out.reward });
  return {
    id: out.id,
    paidUntil: out.paidUntil,
    reactivated: out.reactivated,
    receiptNo: out.receiptNo,
    rewarded: out.reward ? { shop: out.reward.shop, months: out.reward.months } : null,
    mails,
  };
}

const usageCache = new WeakMap<Tenancy, Map<number, { at: number; v: ShopUsage }>>();
/** A store's numbers (kept a minute: the list asks for every store). */
async function usage(ctx: PCtx, s: Shop, fresh = false): Promise<ShopUsage> {
  let m = usageCache.get(ctx.t);
  if (!m) usageCache.set(ctx.t, (m = new Map()));
  const hit = m.get(s.id);
  if (!fresh && hit && ctx.now() - hit.at < 60_000) return hit.v;
  // one plan per seller: the boutique that holds it counts all the seller's boutiques; another one, its own numbers
  const v = await (s.mainShopId ? shopUsage(ctx.t, s) : sellerUsage(ctx.t, s)).catch(() => ({ users: 0, drivers: 0, ordersMonth: 0, ordersLastMonth: 0, ordersTotal: 0, ownerStores: 0 }));
  m.set(s.id, { at: ctx.now(), v });
  return v;
}

/** The store's limits and whether it is over one (its numbers against its plan). */
function limitsOf(s: Shop, u: ShopUsage) {
  const maxUsers = shopMaxUsers(s);
  const maxDrivers = shopMaxDrivers(s);
  const maxOrders = shopMaxOrders(s);
  // another boutique of a seller: its limits are counted with the seller's first boutique (over there, not here)
  const own = !s.mainShopId;
  return {
    maxUsers,
    maxDrivers,
    maxOrdersMonth: maxOrders,
    over: {
      users: own && maxUsers !== null && u.users > maxUsers,
      drivers: own && maxDrivers !== null && u.drivers > maxDrivers,
      orders: own && maxOrders !== null && u.ordersMonth > maxOrders,
    },
  };
}

const stateOf = (s: Shop, set: PlatformSettings, now: number) => shopStatus(s, now, set.trial.graceDays);

function shopRow(s: Shop, set: PlatformSettings, now: number) {
  const st = stateOf(s, set, now);
  return {
    id: s.id,
    slug: s.slug,
    name: s.name,
    /** a store, or a partner's space (an agency, a marketer) */
    kind: s.kind,
    primary: s.primary,
    demo: s.demo,
    status: s.status,
    statusReason: s.statusReason,
    state: st.state,
    daysLeft: st.daysLeft,
    locked: st.locked,
    plan: s.plan ? { id: s.plan.id, name: s.plan.name, code: s.plan.code, priceMonth: s.plan.priceMonth, system: s.plan.system } : null,
    trialEndsAt: s.trialEndsAt,
    paidUntil: s.paidUntil,
    neverExpires: s.neverExpires,
    createdAt: s.createdAt,
    lastActiveAt: s.lastActiveAt,
    owner: { name: s.ownerName, email: s.ownerEmail, phone: s.ownerPhone },
    city: s.city,
    changes: s.featuresOn.length + s.featuresOff.length,
    selfSignup: s.selfSignup,
    deletedAt: s.deletedAt,
    /** its own domain for its landing pages */
    domain: s.domain ? { name: s.domain, status: s.domainStatus } : null,
    /** one plan per seller: the seller's first boutique, when this one follows it (its plan, period and payments) */
    main: s.mainShopId ? { id: s.mainShopId, name: s.mainShopName ?? '' } : null,
  };
}

const IsoDate = z.string().refine((v) => !Number.isNaN(Date.parse(v)), 'date invalide');

/**
 * An e-mail the server sends after an action (the control room never sees its link): the owner's invitation (choose a
 * password), « a store was added to your account », a payment receipt, an answer to a message, a referral reward.
 */
export type OwnerMail =
  | { kind: 'invite'; to: string; name: string; language: string; store: string; token: string }
  | { kind: 'added'; to: string; name: string; language: string; store: string }
  | { kind: 'receipt'; to: string; name: string; language: string; paymentId: number }
  | { kind: 'twostep'; to: string; name: string; language: string }
  | { kind: 'stafftotp'; to: string; name: string; language: string }
  | { kind: 'reward'; to: string; name: string; language: string; reward: ReferralReward }
  | { kind: 'answer'; to: string; name: string; language: string; shop: string; subject: string; body: string; slug?: string; thread?: number };
const Id = z.number().int().positive();
/** a dashboard of the AI agents: its period and, optionally, one shop */
const BoardInput = z.object({ days: z.union([z.literal(7), z.literal(30), z.literal(90)]).default(30), shopId: Id.optional() });
const Features = z.array(z.string().max(60)).max(200);

const SLUG_HELP = 'Nom dans les liens invalide : 2 à 40 lettres minuscules, chiffres et tirets (ex. ma-boutique)';
/** the shop's name in its links: the format, and not a word of the app (api, live, assets…) */
function checkSlug(slug: string) {
  if (NAME_RESERVED.includes(slug)) throw bad('Ce nom est réservé par Pilotix, choisissez-en un autre');
  if (!slugOk(slug)) throw bad(SLUG_HELP);
}

function shopError(e: any): never {
  const m = String(e?.message ?? '');
  if (String(e?.code) === '23505') throw bad('Ce nom est déjà pris par une autre boutique');
  if (m === 'SLUG_TAKEN') throw bad('Ce nom est déjà pris par une autre boutique');
  if (m === 'BAD_SLUG') throw bad(SLUG_HELP);
  throw e;
}

// ---------------------------------------------------------------- the actions
export const PLATFORM_REGISTRY = {
  'p.me': pproc(ALL, z.object({}), async (ctx) => ctx.staff),

  /** Delivery companies: what Pilotix does through each one's API (Done) and what is still missing (To do). */
  'p.couriers': pproc(ALL, z.object({}), async () => courierCatalog()),

  /** The team's test keys of each company (which ones are set, never their values) and each one's last test. */
  'p.couriers.tests': pproc(ALL, z.object({}), async (ctx) => courierTestState(ctx.t)),

  /**
   * « Pilotix Protection System »: the protection of every store, as it grows — the network's size (numbers and devices
   * the stores ended badly with, those 2 different businesses agree on), the landing orders of all stores day by day
   * (blocked, to check, caught by the network), each store's last 30 days. Numbers only: no customer, no number.
   */
  'p.protection': pproc(MANAGERS, z.object({ days: z.union([z.literal(7), z.literal(30), z.literal(90)]).default(30) }), async (ctx, i) => protectionStats(ctx.t, ctx.now(), i.days)),

  /** Saves a company's test keys (an empty key keeps the saved one) and its settings (API address…). */
  'p.couriers.saveKeys': pproc(
    MANAGERS,
    z.object({ company: z.string().max(40), secret: z.record(z.string(), z.string().max(500)).default({}), settings: z.record(z.string(), z.union([z.string().max(500), z.boolean()])).default({}) }),
    async (ctx, i) => {
      const co = courierCatalog().find((c) => c.key === i.company);
      if (!co?.kind) throw bad('Société inconnue');
      const secretKeys = new Set(co.fields.filter((f) => f.type === 'secret').map((f) => f.key));
      const otherKeys = new Set(co.fields.filter((f) => f.type !== 'secret').map((f) => f.key));
      const secret = Object.fromEntries(Object.entries(i.secret).filter(([k]) => secretKeys.has(k)));
      const settings = Object.fromEntries(Object.entries(i.settings).filter(([k]) => otherKeys.has(k)));
      await saveCourierTestKeys(ctx.t, co.key, secret, settings, ctx.staff.name ?? null);
      await audit(ctx, 'couriers.keys', null, { company: co.key });
      return { ok: true };
    },
  ),

  'p.couriers.clearKeys': pproc(MANAGERS, z.object({ company: z.string().max(40) }), async (ctx, i) => {
    await clearCourierTestKeys(ctx.t, i.company);
    await audit(ctx, 'couriers.keysCleared', null, { company: i.company });
    return { ok: true };
  }),

  /** Companies removed from Pilotix, and « Changements API » (the to-do list of what changed at each company's API). */
  'p.couriers.state': pproc(ALL, z.object({}), async (ctx) => {
    const [removed, watch] = await Promise.all([removedCouriers(ctx.t), watchState(ctx.t)]);
    return { removed, watch: { items: watch.items, last: watch.last, running: watch.running } };
  }),

  /** How many stores use a company now (before removing it): a number, never which ones. */
  'p.couriers.usage': pproc(MANAGERS, z.object({ company: z.string().max(40) }), async (ctx, i) => {
    const co = courierCatalog().find((c) => c.key === i.company);
    if (!co) throw bad('Société inconnue');
    return { stores: await courierUsage(ctx.t, co) };
  }),

  /**
   * Removes a company from Pilotix: the shops can no longer add it (those that use it keep it: their parcels keep
   * moving). Asked twice on the page; `confirm` must be sent too. It can be put back (« Restaurer »).
   */
  'p.couriers.remove': pproc(MANAGERS, z.object({ company: z.string().max(40), confirm: z.literal(true) }), async (ctx, i) => {
    const co = courierCatalog().find((c) => c.key === i.company);
    if (!co) throw bad('Société inconnue');
    await removeCourier(ctx.t, co.key, ctx.staff.name ?? null);
    await audit(ctx, 'couriers.removed', null, { company: co.key, name: co.name });
    return { ok: true };
  }),

  'p.couriers.restore': pproc(MANAGERS, z.object({ company: z.string().max(40) }), async (ctx, i) => {
    const co = courierCatalog().find((c) => c.key === i.company);
    if (!co) throw bad('Société inconnue');
    await restoreCourier(ctx.t, co.key);
    await audit(ctx, 'couriers.restored', null, { company: co.key, name: co.name });
    return { ok: true };
  }),

  /** A line of « Changements API »: « Résolu », or « À faire » again. */
  'p.couriers.todo.set': pproc(MANAGERS, z.object({ id: Id, status: z.enum(['open', 'resolved']) }), async (ctx, i) => {
    const it = await setWatchStatus(ctx.t, i.id, i.status, ctx.staff.name ?? null);
    if (!it) throw notFound('Ligne introuvable');
    await audit(ctx, i.status === 'resolved' ? 'couriers.todoResolved' : 'couriers.todoReopened', null, { id: it.id, company: it.company, title: it.title });
    return it;
  }),

  /** A line added by hand (a call to make, a question asked to a company…). */
  'p.couriers.todo.add': pproc(
    MANAGERS,
    z.object({ company: z.string().max(40), title: z.string().trim().min(TL.courierTodoTitleMin).max(TL.courierTodoTitleMax), detail: z.string().trim().max(TL.courierTodoDetailMax).default('') }),
    async (ctx, i) => {
      const co = courierCatalog().find((c) => c.key === i.company);
      if (!co) throw bad('Société inconnue');
      const key = `manual:${co.key}:${Date.now().toString(36)}`;
      const [it] = await addWatchItems(ctx.t, [{ company: co.key, kind: 'manual', key, title: i.title, detail: i.detail, link: null, by: ctx.staff.name ?? null }]);
      await audit(ctx, 'couriers.todoAdded', null, { id: it?.id, company: co.key, title: i.title });
      return it;
    },
  ),

  /** Removes a line added by hand (the lines Pilotix found are marked « Résolu », never removed). */
  'p.couriers.todo.remove': pproc(MANAGERS, z.object({ id: Id }), async (ctx, i) => {
    const st = await watchState(ctx.t);
    const it = st.items.find((x) => x.id === i.id);
    if (!it) throw notFound('Ligne introuvable');
    if (it.kind !== 'manual') throw bad('Seules les lignes ajoutées à la main se suppriment : marquez celle-ci « Résolu »');
    await removeWatchItem(ctx.t, i.id);
    await audit(ctx, 'couriers.todoRemoved', null, { id: it.id, company: it.company, title: it.title });
    return { ok: true };
  }),

  'p.me.password': pproc(ALL, z.object({ current: z.string().min(1).max(200), next: z.string().min(10).max(200) }), async (ctx, i) => {
    const r = (await ctx.t.platform.query('SELECT password_hash FROM platform.staff WHERE id = $1', [ctx.staff.id]))[0];
    if (!r || !(await bcrypt.compare(i.current, r.password_hash))) throw bad('Mot de passe actuel incorrect');
    const weak = passwordProblem(i.next, 10);
    if (weak) throw bad(weak);
    await ctx.t.platform.query('UPDATE platform.staff SET password_hash = $2, token_version = token_version + 1 WHERE id = $1', [ctx.staff.id, await hashPassword(i.next)]);
    await audit(ctx, 'staff.password', null, {});
    return { ok: true };
  }),

  /** « Application d'authentification » (platform/totp.ts): on or not; add it (its QR code, then its first code); remove it (with a code). */
  'p.me.totp': pproc(ALL, z.object({}), async (ctx) => ({ on: await staffTotpOn(ctx.t, ctx.staff.id) })),
  'p.me.totp.start': pproc(ALL, z.object({}), async (ctx) => totpStart(ctx.t, ctx.staff.id)),
  'p.me.totp.confirm': pproc(ALL, z.object({ code: z.string().trim().max(12) }), async (ctx, i) => {
    await totpConfirm(ctx.t, ctx.staff.id, i.code, ctx.now());
    await audit(ctx, 'staff.totpOn', null, {});
    return { on: true };
  }),
  'p.me.totp.off': pproc(ALL, z.object({ code: z.string().trim().max(12) }), async (ctx, i) => {
    await totpOff(ctx.t, ctx.staff.id, i.code, ctx.now());
    await audit(ctx, 'staff.totpOff', null, {});
    return { on: false };
  }),

  /** The control room's first page: shops by state, who needs attention, money in. */
  'p.dashboard': pproc(ALL, z.object({}), async (ctx) => {
    const now = ctx.now();
    const set = await platformSettings(ctx.t);
    // partners (confirmation agencies, marketers) are not stores (free, their own page)
    const shops = (await loadShops(ctx.t)).filter((s) => s.kind === 'store').map((s) => shopRow(s, set, now));
    // one plan per seller: a seller's other boutiques follow their first one (counted, paid and late once)
    const all = shops.filter((s) => !s.primary && !s.demo);
    const real = all.filter((s) => !s.main);
    const count = (st: string) => real.filter((s) => s.state === st).length;
    const pay = await ctx.t.platform.query(
      `SELECT to_char(date_trunc('month', paid_at), 'YYYY-MM') AS m, sum(amount)::bigint AS amount, count(*)::int AS n
         FROM platform.payments WHERE void_at IS NULL AND paid_at >= date_trunc('month', now()) - interval '11 months' GROUP BY 1 ORDER BY 1`,
    );
    const month = new Date(now).toISOString().slice(0, 7);
    const prev = new Date(Date.UTC(new Date(now).getUTCFullYear(), new Date(now).getUTCMonth() - 1, 1)).toISOString().slice(0, 7);
    const byMonth = pay.map((r: any) => ({ month: r.m as string, amount: num(r.amount), count: num(r.n) }));
    const recent = await ctx.t.platform.query(`SELECT a.*, s.name AS shop_name FROM platform.audit a LEFT JOIN platform.shops s ON s.id = a.shop_id ORDER BY a.id DESC LIMIT 8`);
    const createdThisMonth = real.filter((s) => s.createdAt.slice(0, 7) === month).length;
    // sign-ups: stores made by their owners, sign-ups waiting for their e-mail, trials that became paying stores
    const week = now - 7 * 86_400_000;
    const pending = num(
      (await ctx.t.platform.query(`SELECT count(*)::int AS n FROM platform.signup_requests WHERE used_at IS NULL AND expires_at > now() AND password_hash <> '-'`))[0]?.n,
    );
    const since = now - 90 * 86_400_000;
    const recentStores = real.filter((s) => Date.parse(s.createdAt) >= since);
    const paidIds = new Set((await ctx.t.platform.query('SELECT DISTINCT shop_id FROM platform.payments WHERE void_at IS NULL')).map((r: any) => num(r.shop_id)));
    const converted = recentStores.filter((s) => paidIds.has(s.id)).length;
    return {
      signups: {
        week: real.filter((s) => s.selfSignup && Date.parse(s.createdAt) >= week).length,
        month: real.filter((s) => s.selfSignup && s.createdAt.slice(0, 7) === month).length,
        pending,
        made90: recentStores.length,
        paid90: converted,
        rate: recentStores.length ? Math.round((converted / recentStores.length) * 100) : null,
      },
      messages: await staffUnread(ctx.t),
      // Pilot AI › lessons waiting for the coach (the menu shows the number)
      pilot: num((await ctx.t.platform.query(`SELECT count(*)::int AS n FROM platform.pilot_lessons WHERE status = 'candidate'`).catch(() => [{ n: 0 }]))[0]?.n),
      // Sociétés de livraison › « Changements API » not resolved yet (companies still in Pilotix)
      couriers: await (async () => {
        const [w, gone] = await Promise.all([watchState(ctx.t), removedCouriers(ctx.t)]);
        return w.items.filter((i) => i.status === 'open' && !gone[i.company]).length;
      })(),
      overLimit: await (async () => {
        let n = 0;
        for (const s of await loadShops(ctx.t)) {
          if (s.primary || s.demo || s.kind !== 'store' || s.status === 'deleted' || s.status === 'archived' || s.mainShopId) continue;
          const l = limitsOf(s, await usage(ctx, s));
          if (l.over.users || l.over.drivers || l.over.orders) n++;
        }
        return n;
      })(),
      counts: { total: real.length, trial: count('trial'), active: count('active'), grace: count('grace'), expired: count('expired'), suspended: count('suspended'), archived: count('archived'), newThisMonth: createdThisMonth, linked: all.length - real.length },
      mrr: real.filter((s) => s.state === 'active').reduce((a, s) => a + (s.plan?.priceMonth ?? 0), 0),
      revenue: { thisMonth: byMonth.find((b) => b.month === month)?.amount ?? 0, lastMonth: byMonth.find((b) => b.month === prev)?.amount ?? 0, byMonth },
      trialsEnding: real.filter((s) => s.state === 'trial' && (s.daysLeft ?? 99) <= 3).sort((a, b) => (a.daysLeft ?? 0) - (b.daysLeft ?? 0)),
      renewSoon: real.filter((s) => s.state === 'active' && (s.daysLeft ?? 99) <= 7).sort((a, b) => (a.daysLeft ?? 0) - (b.daysLeft ?? 0)),
      late: real.filter((s) => s.state === 'grace' || s.state === 'expired').sort((a, b) => (a.daysLeft ?? 0) - (b.daysLeft ?? 0)),
      recent: recent.map(auditRow),
    };
  }),

  /** Stores by state (or « over »: over one of their plan's limits), with their numbers — never what is inside. */
  'p.shops.list': pproc(ALL, z.object({ q: z.string().max(100).optional(), state: z.string().max(20).optional() }), async (ctx, i) => {
    const now = ctx.now();
    const set = await platformSettings(ctx.t);
    const all = await loadShops(ctx.t);
    const q = (i.q ?? '').trim().toLowerCase();
    const st = i.state && i.state !== 'all' ? i.state : null;
    const rows = [];
    for (const s of all) {
      if (s.kind !== 'store') continue; // « Partenaires » lists the agencies and marketers
      const r = shopRow(s, set, now);
      // deleted stores only when asked for
      if (s.status === 'deleted' && st !== 'deleted') continue;
      if (st && st !== 'over' && r.state !== st && !(st === 'late' && (r.state === 'grace' || r.state === 'expired'))) continue;
      if (q && ![s.name, s.slug, s.ownerName, s.ownerEmail, s.ownerPhone, s.city].some((v) => v?.toLowerCase().includes(q))) continue;
      const u = await usage(ctx, s);
      const limits = limitsOf(s, u);
      if (st === 'over' && !(limits.over.users || limits.over.drivers || limits.over.orders)) continue;
      rows.push({ ...r, usage: u, limits });
    }
    const last = await ctx.t.platform.query(`SELECT shop_id, max(paid_at) AS at FROM platform.payments WHERE void_at IS NULL GROUP BY shop_id`);
    const lastPay = new Map(last.map((r: any) => [num(r.shop_id), isoOrNull(r.at)]));
    return rows.map((r) => ({ ...r, lastPaymentAt: lastPay.get(r.id) ?? null }));
  }),

  'p.shops.get': pproc(ALL, z.object({ id: Id }), async (ctx, i) => {
    const now = ctx.now();
    const s = await needShop(ctx, i.id);
    const set = await platformSettings(ctx.t);
    const payments = await ctx.t.platform.query('SELECT p.*, st.name AS by_name FROM platform.payments p LEFT JOIN platform.staff st ON st.id = p.created_by WHERE p.shop_id = $1 ORDER BY p.paid_at DESC, p.id DESC', [s.id]);
    const log = await ctx.t.platform.query('SELECT a.*, NULL AS shop_name FROM platform.audit a WHERE a.shop_id = $1 ORDER BY a.id DESC LIMIT 40', [s.id]);
    const u = await usage(ctx, s, true);
    // the owner: the account that made the store (its e-mail, whether it chose its password, how many stores it has)
    const acc = s.ownerAccountId ? await accountById(ctx.t, s.ownerAccountId) : null;
    const brought = await ctx.t.platform.query('SELECT r.*, s.name FROM platform.referrals r JOIN platform.shops s ON s.id = r.referred_shop_id WHERE r.referrer_shop_id = $1 ORDER BY r.id DESC', [s.id]);
    const by = s.referredBy ? await loadShop(ctx.t, { id: s.referredBy }) : null;
    // one plan per seller: all their boutiques (the first one holds the plan and the payments)
    const seller = s.kind === 'store' && s.ownerAccountId ? await sellerShops(ctx.t, s) : [s];
    return {
      ...shopRow(s, set, now),
      sellerShops: seller.map((x) => ({ id: x.id, name: x.name, slug: x.slug, state: stateOf(x, set, now).state, main: !x.mainShopId, current: x.id === s.id })),
      notes: s.notes,
      featuresOn: s.featuresOn,
      featuresOff: s.featuresOff,
      planFeatures: planBaseFeatures(s),
      features: shopFeatures(s),
      maxUsers: s.maxUsers,
      maxUsersEffective: shopMaxUsers(s),
      maxDrivers: s.maxDrivers,
      maxDriversEffective: shopMaxDrivers(s),
      maxOrdersMonth: shopMaxOrders(s),
      resetAt: s.resetAt,
      usage: u,
      limits: limitsOf(s, u),
      ownerAccount: acc
        ? { email: acc.email, name: acc.name, invited: !acc.hasPassword, verified: acc.verified, stores: u.ownerStores, maxStores: acc.maxStores, maxStoresDefault: s.plan?.maxStores ?? set.signup.maxStores, lastLoginAt: acc.lastLoginAt, twoStep: acc.twoStep }
        : null,
      referralCode: s.referralCode,
      referredBy: by ? { id: by.id, name: by.name } : null,
      referrals: brought.map((r: any) => ({ shopId: num(r.referred_shop_id), name: r.name as string, at: isoOrNull(r.created_at), rewardedAt: isoOrNull(r.rewarded_at), months: num(r.reward_months) })),
      payments: payments.map(paymentRow),
      log: log.map(auditRow),
    };
  }),

  /**
   * A store made for a client. Pilotix never knows its password: the owner gets an e-mail to choose it (an e-mail that
   * already has a Pilotix account gets « a new store was added to your account » and keeps its password). The
   * e-mail to send comes back in `mail` (the server sends it and never returns its link).
   */
  'p.shops.create': pproc(
    MANAGERS,
    z.object({
      name: z.string().trim().min(ACCOUNT_LIMITS.storeNameMin).max(ACCOUNT_LIMITS.storeNameMax),
      slug: z.string().trim().toLowerCase().max(ACCOUNT_LIMITS.slugMax).optional(),
      ownerName: z.string().trim().min(ACCOUNT_LIMITS.nameMin).max(ACCOUNT_LIMITS.nameMax),
      ownerEmail: z.string().trim().email().max(ACCOUNT_LIMITS.emailMax),
      ownerPhone: z.string().trim().max(ACCOUNT_LIMITS.phoneMax).nullable().optional(),
      city: z.string().trim().max(PLATFORM_SHOP_LIMITS.cityMax).nullable().optional(),
      planId: Id,
      trialDays: z.number().int().min(0).max(PLATFORM_SHOP_LIMITS.trialDaysMax),
      language: z.enum(['fr', 'en', 'ar']).default('fr'),
      notes: z.string().max(PLATFORM_SHOP_LIMITS.createNotesMax).optional(),
    }),
    async (ctx, i) => {
      const plan = (await loadPlans(ctx.t)).find((p) => p.id === i.planId);
      if (!plan) throw bad('Formule introuvable');
      if (i.slug) checkSlug(i.slug);
      const email = i.ownerEmail.trim().toLowerCase();
      if (/@(pilotix\.invalid|demo\.pilotix\.dz)$/.test(email)) throw bad('E-mail invalide');
      // an account whose password someone else may know (a store's admin chose it, the e-mail never proven): it goes,
      // and the owner chooses their own from the invitation
      const known = await accountByEmail(ctx.t, email);
      if (known && foreignPassword(known)) await dropForeignPassword(ctx.t, known.id);
      let shop: Shop;
      try {
        shop = await provisionShop(ctx.t, {
          name: i.name,
          slug: i.slug || undefined,
          planId: plan.id,
          trialDays: i.trialDays,
          owner: { name: i.ownerName, email, phone: i.ownerPhone ?? null, language: i.language },
          city: i.city ?? null,
          notes: i.notes ?? '',
          createdBy: ctx.staff.id,
          now: ctx.now(),
        });
      } catch (e) {
        shopError(e);
      }
      const acc = (await accountById(ctx.t, shop.ownerAccountId!))!;
      const mail: OwnerMail = acc.hasPassword
        ? { kind: 'added', to: acc.email, name: acc.name || i.ownerName, language: acc.language, store: shop.name }
        : { kind: 'invite', to: acc.email, name: acc.name || i.ownerName, language: acc.language, store: shop.name, token: await makeAccountToken(ctx.t, acc.id, 'invite', ctx.now()) };
      await audit(ctx, 'shop.create', shop.id, { name: shop.name, plan: plan.name, trialDays: i.trialDays, email, invited: mail.kind === 'invite' });
      return { id: shop.id, slug: shop.slug, name: shop.name, email, invited: mail.kind === 'invite', mail };
    },
  ),

  /** The owner never chose a password (the e-mail got lost): a new invitation link, by e-mail only. */
  'p.shops.resendInvite': pproc(MANAGERS, z.object({ id: Id }), async (ctx, i) => {
    const s = await needShop(ctx, i.id);
    const acc = s.ownerAccountId ? await accountById(ctx.t, s.ownerAccountId) : null;
    if (!acc) throw bad('Cette boutique n’a pas de propriétaire connu');
    if (acc.hasPassword) throw bad('Le propriétaire a déjà choisi son mot de passe : il se connecte, ou utilise « Mot de passe oublié »');
    const mail: OwnerMail = { kind: 'invite', to: acc.email, name: acc.name, language: acc.language, store: s.name, token: await makeAccountToken(ctx.t, acc.id, 'invite', ctx.now()) };
    await audit(ctx, 'shop.invite', s.id, { email: acc.email });
    return { ok: true, email: acc.email, mail };
  }),

  'p.shops.update': pproc(
    MANAGERS,
    z.object({
      id: Id,
      name: z.string().trim().min(ACCOUNT_LIMITS.storeNameMin).max(ACCOUNT_LIMITS.storeNameMax).optional(),
      slug: z.string().trim().toLowerCase().max(ACCOUNT_LIMITS.slugMax).optional(),
      ownerName: z.string().trim().max(ACCOUNT_LIMITS.nameMax).nullable().optional(),
      ownerEmail: z.string().trim().max(ACCOUNT_LIMITS.emailMax).nullable().optional(),
      ownerPhone: z.string().trim().max(ACCOUNT_LIMITS.phoneMax).nullable().optional(),
      city: z.string().trim().max(PLATFORM_SHOP_LIMITS.cityMax).nullable().optional(),
      planId: Id.optional(),
      trialEndsAt: IsoDate.nullable().optional(),
      paidUntil: IsoDate.nullable().optional(),
      maxUsers: z.number().int().min(1).max(10_000).nullable().optional(),
      maxDrivers: z.number().int().min(0).max(10_000).nullable().optional(),
      /** stores its owner may have (null = the platform's setting) */
      ownerMaxStores: z.number().int().min(PLATFORM_SHOP_LIMITS.maxStoresMin).max(PLATFORM_SHOP_LIMITS.maxStoresMax).nullable().optional(),
    }),
    async (ctx, i) => {
      const s = await needShop(ctx, i.id);
      if (s.status === 'deleted') throw bad('Boutique supprimée par son propriétaire');
      if (s.primary && (i.planId !== undefined || i.trialEndsAt !== undefined || i.paidUntil !== undefined)) throw bad('Votre propre boutique n’a ni formule ni échéance : elle ne s’arrête jamais');
      // one plan per seller: the formula, the period and the limits are changed on the seller's first boutique
      if (s.mainShopId && [i.planId, i.trialEndsAt, i.paidUntil, i.maxUsers, i.maxDrivers].some((v) => v !== undefined))
        throw bad(`« ${s.name} » suit l’abonnement de « ${s.mainShopName} » (sa boutique principale) : changez la formule et les dates là-bas`);
      if (i.ownerMaxStores !== undefined && s.ownerAccountId) {
        await ctx.t.platform.query('UPDATE platform.accounts SET max_stores = $2 WHERE id = $1', [s.ownerAccountId, i.ownerMaxStores]);
        await audit(ctx, 'shop.ownerStores', s.id, { maxStores: i.ownerMaxStores });
      }
      // its link (the store's part of its addresses) was chosen when the shop was made: it never changes
      if (i.slug !== undefined && i.slug !== s.slug) throw bad(SLUG_LOCKED);
      if (i.planId !== undefined && !(await loadPlans(ctx.t)).some((p) => p.id === i.planId)) throw bad('Formule introuvable');
      const sets: string[] = [];
      const vals: unknown[] = [s.id];
      const changes: Record<string, unknown> = {};
      const put = (col: string, v: unknown, label: string, old: unknown) => {
        if (v === undefined || v === old) return;
        vals.push(v);
        sets.push(`${col} = $${vals.length}`);
        changes[label] = { from: old ?? null, to: v };
      };
      put('name', i.name, 'name', s.name);
      put('owner_name', i.ownerName === undefined ? undefined : i.ownerName || null, 'ownerName', s.ownerName);
      put('owner_email', i.ownerEmail === undefined ? undefined : i.ownerEmail?.toLowerCase() || null, 'ownerEmail', s.ownerEmail);
      put('owner_phone', i.ownerPhone === undefined ? undefined : i.ownerPhone || null, 'ownerPhone', s.ownerPhone);
      put('city', i.city === undefined ? undefined : i.city || null, 'city', s.city);
      put('plan_id', i.planId, 'plan', s.planId);
      put('trial_ends_at', i.trialEndsAt === undefined ? undefined : i.trialEndsAt && new Date(i.trialEndsAt).toISOString(), 'trialEndsAt', s.trialEndsAt);
      put('paid_until', i.paidUntil === undefined ? undefined : i.paidUntil && new Date(i.paidUntil).toISOString(), 'paidUntil', s.paidUntil);
      put('max_users', i.maxUsers, 'maxUsers', s.maxUsers);
      put('max_drivers', i.maxDrivers, 'maxDrivers', s.maxDrivers);
      if (!sets.length) return { ok: true };
      await ctx.t.platform.query(`UPDATE platform.shops SET ${sets.join(', ')} WHERE id = $1`, vals);
      await audit(ctx, 'shop.update', s.id, changes);
      return { ok: true };
    },
  ),

  /**
   * « Changer le propriétaire »: a store, an agency or a marketer's space moves to another e-mail, and the owner before
   * loses every access to it at once (platform/owner.ts). Nothing is sent: the new owner enters with Google.
   */
  'p.shops.setOwner': pproc(
    MANAGERS,
    z.object({
      id: Id,
      email: z.string().trim().max(ACCOUNT_LIMITS.emailMax),
      name: z.string().trim().max(ACCOUNT_LIMITS.nameMax).nullable().optional(),
      phone: z.string().trim().max(ACCOUNT_LIMITS.phoneMax).nullable().optional(),
    }),
    async (ctx, i) => {
      const s = await needShop(ctx, i.id);
      const r = await moveOwner(ctx.t, s, i);
      await audit(ctx, 'shop.owner', s.id, { from: r.from, to: r.to, name: r.name, created: r.created, promoted: r.promoted, passwordDropped: r.passwordDropped });
      return { ok: true as const, ...r };
    },
  ),

  /**
   * Someone of this shop lost their phone and their backup codes, and no administrator may take their second login step
   * off (the owner, or a person of several boutiques): Pilotix's team does, once sure who is asking (`reason`: how, kept
   * in the journal). Every session of the person ends and an e-mail tells them. Their password stays: it is still asked.
   */
  'p.shops.twoStepReset': pproc(
    MANAGERS,
    z.object({ id: Id, email: z.string().trim().min(1).max(ACCOUNT_LIMITS.emailMax), reason: z.string().trim().min(3).max(PLATFORM_SHOP_LIMITS.statusReasonMax) }),
    async (ctx, i) => {
      const s = await needShop(ctx, i.id);
      const acc = s.demo || NO_ACCOUNT.test(i.email) ? null : await accountByEmail(ctx.t, i.email);
      const here = !!acc && (acc.id === s.ownerAccountId || (await ctx.t.platform.query('SELECT 1 FROM platform.logins WHERE email = $1 AND shop_id = $2', [acc.email, s.id])).length > 0);
      if (!acc || !here) throw bad('Cette personne n’a pas de compte dans cette boutique');
      if (!(await twoStepReset(ctx.t, acc.id))) throw bad('La connexion en deux étapes n’est pas active pour cette personne');
      await audit(ctx, 'twostep.staffReset', s.id, { email: acc.email, reason: i.reason });
      const mail: OwnerMail = { kind: 'twostep', to: acc.email, name: acc.name, language: acc.language };
      return { ok: true as const, accountId: acc.id, email: acc.email, mail };
    },
  ),

  'p.shops.notes': pproc(ALL, z.object({ id: Id, notes: z.string().max(PLATFORM_SHOP_LIMITS.shopNotesMax) }), async (ctx, i) => {
    await needShop(ctx, i.id);
    await ctx.t.platform.query('UPDATE platform.shops SET notes = $2 WHERE id = $1', [i.id, i.notes]);
    return { ok: true };
  }),

  /** Suspend (locked at once), reactivate, or archive (closed, its data kept). Never the owner's own shop. */
  'p.shops.setStatus': pproc(MANAGERS, z.object({ id: Id, status: z.enum(['active', 'suspended', 'archived']), reason: z.string().trim().max(PLATFORM_SHOP_LIMITS.statusReasonMax).optional() }), async (ctx, i) => {
    const s = await needShop(ctx, i.id);
    if (s.status === 'deleted') throw bad('Boutique supprimée par son propriétaire');
    if (s.primary && i.status !== 'active') throw bad('Votre propre boutique ne peut pas être suspendue');
    if (s.status === i.status) return { ok: true };
    const mainBefore = s.kind === 'store' && s.ownerAccountId ? await mainShopOf(ctx.t, s.ownerAccountId) : null;
    await ctx.t.platform.query('UPDATE platform.shops SET status = $2, status_reason = $3 WHERE id = $1', [s.id, i.status, i.status === 'active' ? null : i.reason || null]);
    // the seller's first boutique closed (archived) or came back: the one that holds their plan takes it on
    await keepSellerBilling(ctx.t, s.ownerAccountId, mainBefore);
    await audit(ctx, `shop.${i.status === 'active' ? 'reactivate' : i.status === 'suspended' ? 'suspend' : 'archive'}`, s.id, { from: s.status, reason: i.reason ?? null });
    // a suspended partner's people stop in every store at once (and start again when it is reactivated)
    if (s.kind !== 'store') await syncAgency(ctx.t, s.id);
    return { ok: true };
  }),

  /** Partners (confirmation agencies, marketers): checked by Pilotix or not, their sellers (contracts, requests), their owner. */
  'p.agencies.list': pproc(ALL, z.object({ q: z.string().max(100).optional(), kind: z.enum(['agency', 'marketer']).optional() }), async (ctx, i) => {
    const q = (i.q ?? '').trim().toLowerCase();
    const rows = await ctx.t.platform.query(
      `SELECT s.*, (SELECT count(*) FROM platform.agency_links l WHERE l.agency_id = s.id AND l.status = 'active')::int AS active_links,
              (SELECT count(*) FROM platform.agency_links l WHERE l.agency_id = s.id AND l.status = 'pending')::int AS pending_links
         FROM platform.shops s WHERE s.kind IN ('agency', 'marketer') AND ($1::text IS NULL OR s.kind = $1) AND s.status <> 'deleted' ORDER BY (s.agency_verified_at IS NULL) DESC, s.created_at DESC`,
      [i.kind ?? null],
    );
    return rows
      .filter((r: any) => !q || [r.name, r.public_code, r.owner_name, r.owner_email, r.owner_phone].some((v) => String(v ?? '').toLowerCase().includes(q)))
      .map((r: any) => ({
        id: num(r.id),
        kind: (r.kind === 'marketer' ? 'marketer' : 'agency') as 'agency' | 'marketer',
        name: r.name as string,
        code: (r.public_code as string | null) ?? null,
        status: r.status as string,
        statusReason: (r.status_reason as string | null) ?? null,
        verifiedAt: isoOrNull(r.agency_verified_at),
        owner: { name: (r.owner_name as string) ?? '', email: (r.owner_email as string) ?? '', phone: (r.owner_phone as string | null) ?? null },
        createdAt: new Date(r.created_at).toISOString(),
        lastActiveAt: isoOrNull(r.last_active_at),
        activeLinks: num(r.active_links),
        pendingLinks: num(r.pending_links),
        // Pro marketers: paid until (null: never), asked « Passer Pro » (waiting for staff), shown on the list
        pro: r.kind === 'marketer' ? { until: isoOrNull(r.pro_until), askedAt: isoOrNull(r.pro_asked_at), active: !!r.pro_until && new Date(r.pro_until).getTime() > ctx.now() } : null,
      }));
  }),

  /** Pro marketers: a payment received turns Pro on (or prolongs it) for `months`, from today or the end of the paid months. */
  'p.pro.activate': pproc(
    MANAGERS,
    z.object({
      id: Id,
      months: z.number().int().min(PLATFORM_SHOP_LIMITS.payMonthsMin).max(PLATFORM_SHOP_LIMITS.payMonthsMax),
      amount: z.number().int().min(0).max(100_000_000),
      method: z.enum(PAYMENT_METHODS),
      note: z.string().trim().max(PLATFORM_SHOP_LIMITS.payNoteMax).optional(),
    }),
    async (ctx, i) => {
      const s = await needShop(ctx, i.id);
      if (s.kind !== 'marketer') throw bad('Le compte Pro est réservé aux espaces marketer');
      const v = (await ctx.t.platform.query('SELECT agency_verified_at FROM platform.shops WHERE id = $1', [s.id]))[0];
      if (!v?.agency_verified_at) throw bad('Vérifiez d’abord ce marketer');
      const out = await ctx.t.platform.tx(async (db) => {
        const p = (
          await db.query(
            `INSERT INTO platform.pro_payments (shop_id, amount, method, months, period_from, period_to, note, created_by)
             SELECT $1, $2, $3, $4, x.f, x.f + make_interval(months => $4), $5, $6
               FROM (SELECT GREATEST(now(), COALESCE(pro_until, now())) AS f FROM platform.shops WHERE id = $1 FOR UPDATE) x
             RETURNING id, period_to`,
            [s.id, i.amount, i.method, i.months, i.note || null, ctx.staff.id],
          )
        )[0];
        await db.query('UPDATE platform.shops SET pro_until = $2, pro_asked_at = NULL WHERE id = $1', [s.id, p.period_to]);
        return { id: num(p.id), until: isoOrNull(p.period_to) };
      });
      await audit(ctx, 'pro.activate', s.id, { months: i.months, amount: i.amount, method: i.method, until: out.until });
      return out;
    },
  ),

  /** Stops a marketer's Pro now (it leaves the list at once), or refuses its request. */
  'p.pro.stop': pproc(MANAGERS, z.object({ id: Id }), async (ctx, i) => {
    const s = await needShop(ctx, i.id);
    if (s.kind !== 'marketer') throw bad('Le compte Pro est réservé aux espaces marketer');
    await ctx.t.platform.query('UPDATE platform.shops SET pro_until = CASE WHEN pro_until > now() THEN now() ELSE pro_until END, pro_asked_at = NULL WHERE id = $1', [s.id]);
    await audit(ctx, 'pro.stop', s.id, {});
    return { ok: true };
  }),

  /** A marketer's Pro payments, the newest first. */
  'p.pro.payments': pproc(MANAGERS, z.object({ id: Id }), async (ctx, i) =>
    (await ctx.t.platform.query('SELECT * FROM platform.pro_payments WHERE shop_id = $1 ORDER BY id DESC LIMIT 50', [i.id])).map((r: any) => ({
      id: num(r.id),
      amount: num(r.amount),
      method: r.method as string,
      months: num(r.months),
      from: new Date(r.period_from).toISOString(),
      to: new Date(r.period_to).toISOString(),
      note: (r.note as string | null) ?? null,
      at: new Date(r.created_at).toISOString(),
    })),
  ),

  /** « Vérifier » a partner (it may then work with stores), or take the check back (its people stop at once). */
  'p.agencies.verify': pproc(MANAGERS, z.object({ id: Id, verified: z.boolean() }), async (ctx, i) => {
    const s = await needShop(ctx, i.id);
    if (s.kind === 'store') throw bad('Ce n’est pas une agence de confirmation ni un marketer');
    await ctx.t.platform.query('UPDATE platform.shops SET agency_verified_at = CASE WHEN $2 THEN COALESCE(agency_verified_at, now()) END WHERE id = $1', [s.id, i.verified]);
    await audit(ctx, `${s.kind}.${i.verified ? 'verify' : 'unverify'}`, s.id, {});
    await syncAgency(ctx.t, s.id);
    return { ok: true };
  }),

  /** This shop's own menus: turned on or off on top of its plan. */
  'p.shops.features': pproc(MANAGERS, z.object({ id: Id, on: Features, off: Features }), async (ctx, i) => {
    const s = await needShop(ctx, i.id);
    const on = cleanFeatures(i.on, false);
    const off = cleanFeatures(i.off, false).filter((k) => !on.includes(k));
    await ctx.t.platform.query('UPDATE platform.shops SET features_on = $2, features_off = $3 WHERE id = $1', [s.id, JSON.stringify(on), JSON.stringify(off)]);
    await audit(ctx, 'shop.features', s.id, { on, off, before: { on: s.featuresOn, off: s.featuresOff } });
    return { ok: true };
  }),

  'p.shops.extendTrial': pproc(MANAGERS, z.object({ id: Id, days: z.number().int().min(1).max(90) }), async (ctx, i) => {
    // one plan per seller: the trial is the seller's first boutique's
    const asked = await needShop(ctx, i.id);
    const s = asked.mainShopId ? await needShop(ctx, asked.mainShopId) : asked;
    if (s.primary) throw bad('Votre propre boutique ne s’arrête jamais');
    const r = (await ctx.t.platform.query(`UPDATE platform.shops SET trial_ends_at = GREATEST(now(), COALESCE(trial_ends_at, now())) + make_interval(days => $2) WHERE id = $1 RETURNING trial_ends_at`, [s.id, i.days]))[0];
    await audit(ctx, 'shop.trial', s.id, { days: i.days, from: s.trialEndsAt, to: isoOrNull(r?.trial_ends_at) });
    return { trialEndsAt: isoOrNull(r?.trial_ends_at) };
  }),

  // ---------------------------------------------------------------- payments
  /** A payment received (BaridiMob, CCP, cash…): the paid period grows by `months`, from today or the end of the trial / the current period. */
  'p.payments.add': pproc(
    MANAGERS,
    z.object({
      shopId: Id,
      amount: z.number().int().min(0).max(100_000_000),
      method: z.enum(PAYMENT_METHODS),
      months: z.number().int().min(PLATFORM_SHOP_LIMITS.payMonthsMin).max(PLATFORM_SHOP_LIMITS.payMonthsMax),
      reference: z.string().trim().max(PLATFORM_SHOP_LIMITS.payReferenceMax).optional(),
      note: z.string().trim().max(PLATFORM_SHOP_LIMITS.payNoteMax).optional(),
      paidAt: IsoDate.optional(),
      planId: Id.optional(),
    }),
    async (ctx, i) => {
      // one plan per seller: one payment for all their boutiques, recorded on their first one
      const asked = await needShop(ctx, i.shopId);
      const s = asked.mainShopId ? await needShop(ctx, asked.mainShopId) : asked;
      const out = await recordPayment(ctx, s, i);
      return {
        ...out,
        // asked on another boutique of the seller: recorded on their first one
        ...(asked.id !== s.id ? { main: { id: s.id, name: s.name } } : {}),
      };
    },
  ),

  'p.payments.list': pproc(MANAGERS, z.object({ shopId: Id.optional(), month: z.string().regex(/^\d{4}-\d{2}$/).optional(), method: z.enum(PAYMENT_METHODS).optional(), withVoid: z.boolean().default(false) }), async (ctx, i) => {
    const rows = await ctx.t.platform.query(
      `SELECT p.*, s.name AS shop_name, s.slug AS shop_slug, st.name AS by_name FROM platform.payments p
         JOIN platform.shops s ON s.id = p.shop_id LEFT JOIN platform.staff st ON st.id = p.created_by
        WHERE ($1::int IS NULL OR p.shop_id = $1) AND ($2::text IS NULL OR to_char(p.paid_at, 'YYYY-MM') = $2)
          AND ($3::text IS NULL OR p.method = $3) AND ($4 OR p.void_at IS NULL)
        ORDER BY p.paid_at DESC, p.id DESC LIMIT 500`,
      [i.shopId ?? null, i.month ?? null, i.method ?? null, i.withVoid],
    );
    const list = rows.map((r: any) => ({ ...paymentRow(r), shop: { id: num(r.shop_id), name: r.shop_name as string, slug: r.shop_slug as string } }));
    const live = list.filter((p) => !p.voidAt);
    return { rows: list, total: live.reduce((a, p) => a + p.amount, 0), count: live.length, byMethod: PAYMENT_METHODS.map((m) => ({ method: m, amount: live.filter((p) => p.method === m).reduce((a, p) => a + p.amount, 0) })) };
  }),

  /** A payment's receipt (printed, or saved as PDF from the browser): who paid, what, for which period. */
  'p.payments.receipt': pproc(MANAGERS, z.object({ id: Id }), async (ctx, i) => receiptOf(ctx.t, i.id)),

  /** E-mails the receipt to the store's owner. */
  'p.payments.mailReceipt': pproc(MANAGERS, z.object({ id: Id }), async (ctx, i) => {
    const r = await receiptOf(ctx.t, i.id);
    if (!r.shop.ownerEmail) throw bad('Pas d’e-mail pour le propriétaire de cette boutique');
    await audit(ctx, 'payment.receipt', r.shop.id, { receipt: r.receiptNo, to: r.shop.ownerEmail });
    const mail: OwnerMail = { kind: 'receipt', to: r.shop.ownerEmail, name: r.shop.ownerName ?? '', language: r.language, paymentId: r.id };
    return { ok: true, email: r.shop.ownerEmail, mail };
  }),

  /** A payment typed by mistake: cancelled (kept in the history). The paid period goes back if it was the last one. */
  'p.payments.void': pproc(OWNER, z.object({ id: Id, reason: z.string().trim().min(2).max(PLATFORM_SHOP_LIMITS.voidReasonMax) }), async (ctx, i) => {
    const r = await ctx.t.platform.tx(async (db) => {
      const p = (await db.query('SELECT * FROM platform.payments WHERE id = $1 FOR UPDATE', [i.id]))[0];
      if (!p) throw notFound('Paiement introuvable');
      if (p.void_at) throw bad('Paiement déjà annulé');
      await db.query('UPDATE platform.payments SET void_at = now(), void_by = $2, void_reason = $3 WHERE id = $1', [i.id, ctx.staff.id, i.reason]);
      const back = await db.query(
        'UPDATE platform.shops sh SET paid_until = p.period_from FROM platform.payments p WHERE p.id = $1 AND sh.id = p.shop_id AND sh.paid_until = p.period_to RETURNING sh.id',
        [i.id],
      );
      return { shopId: num(p.shop_id), amount: num(p.amount), periodBack: back.length > 0 };
    });
    await audit(ctx, 'payment.void', r.shopId, { payment: i.id, amount: r.amount, reason: i.reason, periodBack: r.periodBack });
    return { ok: true, periodBack: r.periodBack };
  }),

  // ---------------------------------------------------------------- « J'ai payé » (a store's receipt, to check)
  /** The stores' claims: pending ones (« À vérifier », the oldest first), or the ones decided (the newest first). Never the photos. */
  'p.claims.list': pproc(MANAGERS, z.object({ status: z.enum(['pending', 'decided']).default('pending') }), async (ctx, i) => {
    const rows = await ctx.t.platform.query(
      `SELECT ${CLAIM_COLUMNS}, s.name AS shop_name, s.slug AS shop_slug, st.name AS decided_name
         FROM platform.payment_claims c JOIN platform.shops s ON s.id = c.shop_id
         LEFT JOIN platform.plans pl ON pl.id = c.plan_id LEFT JOIN platform.staff st ON st.id = c.decided_by
        WHERE ${i.status === 'pending' ? `c.status = 'pending'` : `c.status <> 'pending'`}
        ORDER BY ${i.status === 'pending' ? 'c.created_at, c.id' : 'c.decided_at DESC NULLS LAST, c.id DESC'} LIMIT 100`,
    );
    return rows.map((r: any) => ({ ...claimRow(r), shop: { id: num(r.shop_id), name: r.shop_name as string, slug: r.shop_slug as string }, decidedBy: (r.decided_name as string | null) ?? null }));
  }),

  /** A claim's receipt photo (a JPEG data URL), shown big. */
  'p.claims.photo': pproc(MANAGERS, z.object({ id: Id }), async (ctx, i) => {
    const r = (await ctx.t.platform.query('SELECT photo FROM platform.payment_claims WHERE id = $1', [i.id]))[0];
    if (!r) throw notFound('Paiement introuvable');
    return { photo: (r.photo as string | null) ?? null };
  }),

  /** « Valider »: the payment is recorded exactly like « Enregistrer un paiement » (1 or 12 months, the claim's amount). */
  'p.claims.accept': pproc(MANAGERS, z.object({ id: Id, note: z.string().trim().max(500).optional() }), async (ctx, i) => {
    const c = (await ctx.t.platform.query('SELECT * FROM platform.payment_claims WHERE id = $1', [i.id]))[0];
    if (!c) throw notFound('Paiement introuvable');
    if (c.status !== 'pending') throw bad('Ce paiement a déjà été vérifié');
    // the claim's shop held the plan when it was sent; if the seller's first boutique changed since, theirs now
    const asked = await needShop(ctx, num(c.shop_id));
    const s = asked.mainShopId ? await needShop(ctx, asked.mainShopId) : asked;
    // a pack of AI credits: the credits go to the shop (no plan period changes)
    if (c.credits != null) {
      const ok = await ctx.t.platform.query(`UPDATE platform.payment_claims SET status = 'accepted', decided_at = now(), decided_by = $2 WHERE id = $1 AND status = 'pending' RETURNING id`, [i.id, ctx.staff.id]);
      if (!ok.length) throw bad('Ce paiement a déjà été vérifié');
      await addCredits(ctx.t, num(c.shop_id), num(c.credits), 'pack', ctx.now(), `Pack ${c.pack_key ?? ''} · ${num(c.amount)} DA · paiement ${i.id}`.trim());
      await audit(ctx, 'claim.accept', s.id, { claim: i.id, credits: num(c.credits), amount: num(c.amount), method: c.method });
      return { id: null, receiptNo: null, claimId: i.id, credits: num(c.credits) };
    }
    const months = num(c.months);
    const out = await recordPayment(
      ctx,
      s,
      { amount: num(c.amount), method: c.method, months, reference: c.reference || undefined, note: i.note, planId: numOrNull(c.plan_id) ?? undefined },
      async (db, paymentId) => {
        // one decision: a claim decided meanwhile by someone else undoes this payment (the transaction)
        const ok = await db.query(`UPDATE platform.payment_claims SET status = 'accepted', decided_at = now(), decided_by = $2, payment_id = $3 WHERE id = $1 AND status = 'pending' RETURNING id`, [
          i.id,
          ctx.staff.id,
          paymentId,
        ]);
        if (!ok.length) throw bad('Ce paiement a déjà été vérifié');
      },
    );
    await audit(ctx, 'claim.accept', s.id, { claim: i.id, payment: out.id, amount: num(c.amount), months, method: c.method, receipt: out.receiptNo });
    return { ...out, claimId: i.id };
  }),

  /** « Refuser »: the store sees the reason and may send again. */
  'p.claims.refuse': pproc(MANAGERS, z.object({ id: Id, reason: z.string().trim().min(2, 'Écrivez la raison').max(PLATFORM_SHOP_LIMITS.claimRefuseMax) }), async (ctx, i) => {
    const r = (
      await ctx.t.platform.query(`UPDATE platform.payment_claims SET status = 'refused', reason = $3, decided_at = now(), decided_by = $2 WHERE id = $1 AND status = 'pending' RETURNING shop_id, amount, months`, [
        i.id,
        ctx.staff.id,
        i.reason,
      ])
    )[0];
    if (!r) {
      if (!(await ctx.t.platform.query('SELECT 1 FROM platform.payment_claims WHERE id = $1', [i.id])).length) throw notFound('Paiement introuvable');
      throw bad('Ce paiement a déjà été vérifié');
    }
    await audit(ctx, 'claim.refuse', num(r.shop_id), { claim: i.id, amount: num(r.amount), months: num(r.months), reason: i.reason });
    return { ok: true };
  }),

  // ---------------------------------------------------------------- AI credits (Espace créateur)
  /** The tools, the ad strategies, the packs and each plan's credits per month, with the plans to set them on. */
  'p.credits.get': pproc(ALL, z.object({}), async (ctx) => {
    const plans = (await loadPlans(ctx.t)).filter((p) => !p.system).map((p) => ({ id: p.id, name: p.name }));
    const sold = await ctx.t.platform.query(
      `SELECT coalesce(sum(credits), 0) AS credits, coalesce(sum(amount), 0) AS amount, count(*) AS n FROM platform.payment_claims WHERE credits IS NOT NULL AND status = 'accepted' AND decided_at >= date_trunc('month', now())`,
    );
    const used = await ctx.t.platform.query(`SELECT coalesce(-sum(delta), 0) AS n FROM platform.ai_credit_log WHERE kind IN ('use', 'refund') AND at >= date_trunc('month', now())`);
    return { config: await creditsConfig(ctx.t), plans, month: { packs: num(sold[0]?.n), credits: num(sold[0]?.credits), amount: num(sold[0]?.amount), used: num(used[0]?.n) } };
  }),

  /** « Enregistrer »: everything at once (the shops see it at their next look). */
  'p.credits.save': pproc(MANAGERS, z.object({ config: z.any().optional() }), async (ctx, i) => {
    const c = await saveCreditsConfig(ctx.t, cleanCredits(i.config));
    await audit(ctx, 'credits.save', null, { tools: c.tools.length, strategies: c.strategies.length, packs: c.packs.length, on: c.on });
    return c;
  }),

  /** A shop's credits (its wallet and its last moves). */
  'p.credits.shop': pproc(ALL, z.object({ shopId: Id }), async (ctx, i) => {
    const asked = await needShop(ctx, i.shopId);
    const s = asked.mainShopId ? await needShop(ctx, asked.mainShopId) : asked;
    return { shop: { id: s.id, name: s.name }, wallet: await wallet(ctx.t, { id: s.id, planId: s.planId }, ctx.now()), log: await creditLog(ctx.t, s.id) };
  }),

  /** « Offrir des crédits » (or take some back with a minus): they stay, like a pack. */
  'p.credits.gift': pproc(MANAGERS, z.object({ shopId: Id, credits: z.number().int().min(-100_000).max(100_000).refine((n) => n !== 0, 'Un nombre de crédits'), note: z.string().trim().max(200).optional() }), async (ctx, i) => {
    const asked = await needShop(ctx, i.shopId);
    const s = asked.mainShopId ? await needShop(ctx, asked.mainShopId) : asked;
    await addCredits(ctx.t, s.id, i.credits, 'gift', ctx.now(), i.note || `Par ${ctx.staff.name}`);
    await audit(ctx, 'credits.gift', s.id, { credits: i.credits, note: i.note ?? null });
    return { wallet: await wallet(ctx.t, { id: s.id, planId: s.planId }, ctx.now()) };
  }),

  // ---------------------------------------------------------------- plans
  'p.plans.list': pproc(ALL, z.object({}), async (ctx) => {
    const plans = await loadPlans(ctx.t);
    // sellers on each plan (one plan per seller: their other boutiques follow their first one)
    const n = new Map<number, number>();
    for (const x of await loadShops(ctx.t))
      if (x.kind === 'store' && !x.primary && !x.demo && x.status !== 'archived' && x.status !== 'deleted' && !x.mainShopId && x.planId) n.set(x.planId, (n.get(x.planId) ?? 0) + 1);
    return plans.map((p) => ({ ...p, shops: n.get(p.id) ?? 0 }));
  }),

  'p.plans.save': pproc(
    OWNER,
    z.object({
      id: Id.optional(),
      name: z.string().trim().min(PLATFORM_SHOP_LIMITS.planNameMin).max(PLATFORM_SHOP_LIMITS.planNameMax),
      priceMonth: z.number().int().min(0).max(10_000_000),
      priceYear: z.number().int().min(0).max(100_000_000).nullable().optional(),
      features: Features,
      maxUsers: z.number().int().min(1).max(10_000).nullable().optional(),
      maxDrivers: z.number().int().min(0).max(10_000).nullable().optional(),
      maxOrdersMonth: z.number().int().min(1).max(10_000_000).nullable().optional(),
      /** boutiques a seller on this plan may have (null: the platform's general number) */
      maxStores: z.number().int().min(PLATFORM_SHOP_LIMITS.maxStoresMin).max(PLATFORM_SHOP_LIMITS.maxStoresMax).nullable().optional(),
      description: z.string().max(PLATFORM_SHOP_LIMITS.planDescriptionMax).optional(),
      public: z.boolean(),
      active: z.boolean(),
    }),
    async (ctx, i) => {
      const old = i.id ? (await loadPlans(ctx.t)).find((p) => p.id === i.id) : null;
      if (i.id && !old) throw notFound('Formule introuvable');
      const features = old?.system ? ['*'] : cleanFeatures(i.features, true);
      const vals = [i.name, i.priceMonth, i.priceYear ?? null, JSON.stringify(features), i.maxUsers ?? null, i.maxOrdersMonth ?? null, i.description ?? '', old?.system ? false : i.public, old?.system ? true : i.active, i.maxDrivers ?? null, i.maxStores === undefined ? (old?.maxStores ?? null) : i.maxStores];
      let id = i.id ?? 0;
      if (old) {
        await ctx.t.platform.query(
          `UPDATE platform.plans SET name=$2, price_month=$3, price_year=$4, features=$5, max_users=$6, max_orders_month=$7, description=$8, public=$9, active=$10, max_drivers=$11, max_stores=$12 WHERE id=$1`,
          [old.id, ...vals],
        );
      } else {
        let code = slugify(i.name);
        for (let k = 2; (await ctx.t.platform.query('SELECT 1 FROM platform.plans WHERE code = $1', [code])).length; k++) code = `${slugify(i.name)}-${k}`;
        const sort = num((await ctx.t.platform.query('SELECT COALESCE(max(sort), 0) + 1 AS s FROM platform.plans'))[0]?.s);
        id = num(
          (
            await ctx.t.platform.query(
              `INSERT INTO platform.plans (code, name, price_month, price_year, features, max_users, max_orders_month, description, public, active, max_drivers, max_stores, sort) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING id`,
              [code, ...vals, sort],
            )
          )[0].id,
        );
      }
      await audit(ctx, old ? 'plan.update' : 'plan.create', null, { plan: i.name, priceMonth: i.priceMonth, features: features.length });
      return { id };
    },
  ),

  // ---------------------------------------------------------------- staff
  'p.staff.list': pproc(OWNER, z.object({}), async (ctx) =>
    (await ctx.t.platform.query('SELECT * FROM platform.staff ORDER BY id')).map((r: any) => ({ ...toStaff(r), active: !!r.active, totpOn: !!r.totp_on, lastLoginAt: isoOrNull(r.last_login_at), createdAt: isoOrNull(r.created_at) })),
  ),

  'p.staff.save': pproc(
    OWNER,
    z.object({
      id: Id.optional(),
      name: z.string().trim().min(ACCOUNT_LIMITS.nameMin).max(ACCOUNT_LIMITS.nameMax),
      email: z.string().trim().email().max(ACCOUNT_LIMITS.emailMax),
      role: z.enum(STAFF_ROLES),
      active: z.boolean(),
      password: z.string().min(10).max(200).optional(),
    }),
    async (ctx, i) => {
      const email = i.email.toLowerCase();
      const weak = i.password ? passwordProblem(i.password, 10) : null;
      if (weak) throw bad(weak);
      const taken = (await ctx.t.platform.query('SELECT id FROM platform.staff WHERE email = $1', [email]))[0];
      if (taken && num(taken.id) !== i.id) throw bad('Cet email est déjà un compte de l’équipe');
      if (i.id) {
        const cur = (await ctx.t.platform.query('SELECT * FROM platform.staff WHERE id = $1', [i.id]))[0];
        if (!cur) throw notFound();
        const owners = num((await ctx.t.platform.query(`SELECT count(*)::int AS n FROM platform.staff WHERE role = 'owner' AND active AND id <> $1`, [i.id]))[0]?.n);
        if (cur.role === 'owner' && cur.active && (!i.active || i.role !== 'owner') && owners === 0) throw bad('Il faut au moins un propriétaire actif');
        await ctx.t.platform.query(
          `UPDATE platform.staff SET name=$2, email=$3, role=$4, active=$5, password_hash=COALESCE($6, password_hash),
             token_version = token_version + CASE WHEN $6::text IS NOT NULL OR NOT $5 OR role <> $4 THEN 1 ELSE 0 END WHERE id=$1`,
          [i.id, i.name, email, i.role, i.active, i.password ? await hashPassword(i.password) : null],
        );
        await audit(ctx, 'staff.update', null, { email, role: i.role, active: i.active, password: !!i.password });
        return { id: i.id };
      }
      if (!i.password) throw bad('Mot de passe obligatoire (10 caractères au moins)');
      const id = num((await ctx.t.platform.query('INSERT INTO platform.staff (name, email, password_hash, role, active) VALUES ($1,$2,$3,$4,$5) RETURNING id', [i.name, email, await hashPassword(i.password), i.role, i.active]))[0].id);
      await audit(ctx, 'staff.create', null, { email, role: i.role });
      return { id };
    },
  ),

  /**
   * Someone of the team lost the phone that makes their codes (ledger R-11e): the owner takes their authenticator app off,
   * once sure who is asking (`reason`: how, kept in the journal). Never one's own: a stolen session must not remove it
   * (with a code: `p.me.totp.off`; an owner alone who lost the phone: on the server, docs/secrets.md §3).
   */
  'p.staff.totpReset': pproc(OWNER, z.object({ id: Id, reason: z.string().trim().min(3).max(PLATFORM_SHOP_LIMITS.statusReasonMax) }), async (ctx, i) => {
    if (i.id === ctx.staff.id) throw bad('Pour votre propre compte : menu › « Application d’authentification », avec un code. Téléphone perdu : un autre propriétaire le fait pour vous.');
    const r = await totpReset(ctx.t, i.id);
    if (!r) throw bad('L’application d’authentification n’est pas active pour cette personne');
    await audit(ctx, 'staff.totpReset', null, { email: r.email, reason: i.reason });
    const mail: OwnerMail = { kind: 'stafftotp', to: r.email, name: r.name, language: 'fr' };
    return { ok: true as const, id: i.id, email: r.email, mail };
  }),

  // ---------------------------------------------------------------- the phone app (mobile/)
  /** Control room › Réglages › App Android: the latest app GitHub made (null: GitHub out of reach) and the oldest build still allowed. */
  'p.app.get': pproc(ALL, z.object({}), async (ctx) => ({ latest: await latestApp(), minBuild: (await platformSettings(ctx.t)).app.minBuild })),

  /** « Mise à jour obligatoire »: phones with an older app must update before anything else (0: none required). */
  'p.app.require': pproc(OWNER, z.object({ build: z.number().int().min(0).max(1_000_000_000) }), async (ctx, i) => {
    await setPlatformSetting(ctx.t, 'app', { minBuild: i.build });
    await audit(ctx, 'app.require', null, { build: i.build });
    return { latest: await latestApp(), minBuild: i.build };
  }),

  // ---------------------------------------------------------------- settings, journal
  'p.settings.get': pproc(ALL, z.object({}), async (ctx) => platformSettings(ctx.t)),

  'p.settings.save': pproc(
    OWNER,
    z.object({
      trial: z.object({ days: z.number().int().min(0).max(SL.trialDaysMax), graceDays: z.number().int().min(0).max(SL.graceDaysMax), planCode: z.string().max(SL.trialPlanCodeMax) }).optional(),
      payment: z
        .object({
          text: z.string().max(SL.payTextMax),
          phone: z.string().max(SL.payPhoneMax),
          whatsapp: z.string().max(SL.payPhoneMax),
          // « Prévenir sur WhatsApp quand une boutique paie » (missing: the one saved stays)
          alert: z
            .object({
              numbers: z.array(z.string().trim().max(SL.alertNumberMax)).max(SL.alertNumbersMax, `${SL.alertNumbersMax} numéros au plus`),
              template: z.string().trim().regex(PAY_ALERT_TEMPLATE_RE, 'Nom du modèle : lettres minuscules, chiffres et _ (comme dans Meta)'),
              lang: z.string().trim().regex(PAY_ALERT_LANG_RE, 'Langue du modèle : fr, en, ar…'),
            })
            .optional(),
        })
        .optional(),
      notice: z.object({ text: z.string().max(SL.noticeMax), tone: z.enum(['info', 'warn']), until: IsoDate.nullable() }).optional(),
      signup: z.object({ open: z.boolean(), maxStores: z.number().int().min(PLATFORM_SHOP_LIMITS.maxStoresMin).max(PLATFORM_SHOP_LIMITS.maxStoresMax) }).optional(),
      reminders: z.object({ on: z.boolean(), daysBefore: z.number().int().min(SL.reminderDaysMin).max(SL.reminderDaysMax) }).optional(),
      referral: z.object({ on: z.boolean(), months: z.number().int().min(0).max(SL.referralMonthsMax) }).optional(),
      security: z.object({ twoStep: z.boolean() }).optional(),
      company: z.object({ name: z.string().trim().max(SL.companyNameMax), nameAr: z.string().trim().max(SL.companyNameMax).default(''), address: z.string().trim().max(SL.companyAddressMax), phone: z.string().trim().max(SL.companyPhoneMax), email: z.string().trim().max(SL.companyEmailMax), taxId: z.string().trim().max(SL.companyTaxIdMax) }).optional(),
      legal: z.object({ text: z.string().max(SL.legalMax) }).optional(),
      login: z.object({ designs: z.array(z.number().int().min(1).max(20)).min(1, 'Gardez au moins un design').max(20) }).optional(),
      social: z
        .object({
          googleClientId: z.string().trim().max(SL.googleClientIdMax).regex(/^$|^[\w.-]+\.apps\.googleusercontent\.com$/, 'ID client Google : il finit par .apps.googleusercontent.com'),
          facebookAppId: z.string().trim().max(SL.facebookAppIdMax).regex(/^\d*$/, 'ID de l’app Facebook : des chiffres seulement'),
        })
        .optional(),
      pro: z.object({ on: z.boolean(), price: z.number().int().min(0).max(SL.proPriceMax) }).optional(),
      // « Bientôt »: menu items and sub-menus closed in every boutique for now (unknown keys and the always-on ones are dropped)
      soon: z.object({ features: z.array(z.string().max(60)).max(80) }).optional(),
      // « Porte de secours automatique »: browsers move to the backup door by themselves when the main address is cut
      door: z.object({ on: z.boolean() }).optional(),
    }),
    async (ctx, i) => {
      if (i.soon) i.soon = { features: cleanSoon(i.soon.features) };
      if (i.payment) {
        const before = (await platformSettings(ctx.t)).payment.alert;
        const a = i.payment.alert;
        const numbers: string[] = [];
        for (const raw of a?.numbers ?? before.numbers) {
          if (!raw.trim()) continue;
          const n = normalizeAccountPhone(raw);
          if (!n) throw bad(`Numéro WhatsApp faux : ${raw.slice(0, 30)}`);
          if (!numbers.includes(n)) numbers.push(n);
        }
        i.payment = { ...i.payment, alert: cleanPayAlert({ numbers, template: a?.template ?? before.template, lang: a?.lang ?? before.lang }) };
      }
      for (const k of ['trial', 'payment', 'notice', 'signup', 'reminders', 'referral', 'security', 'company', 'legal', 'login', 'social', 'pro', 'soon', 'door'] as const) if (i[k]) await setPlatformSetting(ctx.t, k, i[k] as any);
      await audit(ctx, 'settings.save', null, { keys: Object.keys(i) });
      return platformSettings(ctx.t);
    },
  ),

  'p.audit.list': pproc(MANAGERS, z.object({ shopId: Id.optional(), before: Id.optional(), limit: z.number().int().min(1).max(200).default(60) }), async (ctx, i) => {
    const rows = await ctx.t.platform.query(
      `SELECT a.*, s.name AS shop_name FROM platform.audit a LEFT JOIN platform.shops s ON s.id = a.shop_id
        WHERE ($1::int IS NULL OR a.shop_id = $1) AND ($2::bigint IS NULL OR a.id < $2) ORDER BY a.id DESC LIMIT $3`,
      [i.shopId ?? null, i.before ?? null, i.limit],
    );
    return rows.map(auditRow);
  }),

  // ---------------------------------------------------------------- sign-ups (#4)
  /** Sign-ups waiting for their e-mail, and the stores their owners made lately. */
  'p.signups.list': pproc(ALL, z.object({}), async (ctx) => {
    const pending = await ctx.t.platform.query(
      `SELECT id, email, name, store_name, created_at, expires_at FROM platform.signup_requests
        WHERE used_at IS NULL AND expires_at > now() AND password_hash <> '-' ORDER BY created_at DESC LIMIT 100`,
    );
    const made = await ctx.t.platform.query(
      `SELECT s.id, s.name, s.slug, s.created_at, s.status, s.trial_ends_at, s.paid_until, a.email,
              EXISTS (SELECT 1 FROM platform.payments p WHERE p.shop_id = s.id AND p.void_at IS NULL) AS paid
         FROM platform.shops s LEFT JOIN platform.accounts a ON a.id = s.owner_account_id
        WHERE s.self_signup ORDER BY s.created_at DESC LIMIT 100`,
    );
    return {
      pending: pending.map((r: any) => ({ id: num(r.id), email: r.email as string, name: r.name as string, store: r.store_name as string, at: isoOrNull(r.created_at)!, expiresAt: isoOrNull(r.expires_at)! })),
      made: made.map((r: any) => ({ id: num(r.id), name: r.name as string, slug: r.slug as string, email: (r.email as string | null) ?? null, at: isoOrNull(r.created_at)!, status: r.status as string, paid: !!r.paid })),
    };
  }),

  // ---------------------------------------------------------------- messages from stores (#5)
  'p.support.list': pproc(ALL, z.object({ status: z.enum(['open', 'closed', 'all']).default('open'), shopId: Id.optional() }), async (ctx, i) => staffThreads(ctx.t, i)),
  'p.support.get': pproc(ALL, z.object({ id: Id }), async (ctx, i) => staffThread(ctx.t, i.id)),
  /** Pilotix answers: the store sees it in « Contacter Pilotix », its author gets an e-mail. */
  'p.support.reply': pproc(ALL, z.object({ id: Id, body: z.string().max(TL.supportBodyMax) }), async (ctx, i) => {
    const r = await staffReply(ctx.t, i.id, ctx.staff.name, { body: i.body });
    await audit(ctx, 'support.reply', r.shopId, { subject: r.subject });
    const mail: OwnerMail = { kind: 'answer', to: r.to, name: r.name, language: 'fr', shop: r.shop, subject: r.subject, body: r.body, slug: r.slug, thread: i.id };
    return { ok: true, mail };
  }),
  'p.support.setStatus': pproc(ALL, z.object({ id: Id, status: z.enum(['open', 'closed']) }), async (ctx, i) => {
    await staffSetStatus(ctx.t, i.id, i.status);
    return { ok: true };
  }),

  // ---------------------------------------------------------------- the server (#6): sizes only
  /** The database's size, and each store's (numbers only; S-08a: rows and bytes by shop_id in shared tables). */
  'p.health.db': pproc(MANAGERS, z.object({}), async (ctx) => healthDb(ctx.t)),

  // ---------------------------------------------------------------- Pilot AI (Dellal's learning): settings, the coach, books
  /** Everything the Pilot AI page shows: settings (never the key), last night, lessons waiting, books and the test. */
  'p.pilot.state': pproc(ALL, z.object({}), async (ctx) => {
    const pdb = ctx.t.platform;
    const config = await pilotConfig(ctx.t);
    const [today, night, candidates, approved, books, next, sharing, shops, lahja] = await Promise.all([
      pilotToday(ctx.t, config),
      pilot.lastNight(pdb),
      pilot.listCandidates(pdb, { status: 'candidate', limit: 50 }),
      pilot.listCandidates(pdb, { status: 'approved', limit: 50 }),
      pilot.listBooks(pdb),
      pilot.nextBook(pdb),
      pdb.query(`SELECT count(DISTINCT shop_id)::int AS shops, count(*)::int AS cases FROM platform.pilot_cases`),
      loadShops(ctx.t),
      lahjaWaiting(pdb).catch(() => 0),
    ]);
    const per = new Map((await pdb.query(`SELECT shop_id, count(*)::int AS n FROM platform.pilot_cases GROUP BY shop_id`)).map((r: any) => [num(r.shop_id), num(r.n)]));
    const stores = shops
      .filter((s) => s.kind === 'store' && s.status !== 'archived' && s.status !== 'deleted' && !s.demo)
      .map((s) => ({ id: s.id, name: s.name, slug: s.slug, share: config.shops.includes(s.id), cases: per.get(s.id) ?? 0 }));
    // the learning's rules, for the page that explains them in simple words (always the engine's own numbers)
    const rules = { score: pilot.SCORE, gold: pilot.GOLD_WEIGHT, minPass: pilot.PILOT.minPass, matureDays: pilot.PILOT.matureDays, maxTestDays: pilot.PILOT.maxTestDays, maxOpen: pilot.PILOT.maxOpen };
    const release = await pilot.releaseState(pdb, new Date(ctx.now()));
    // the 10-question exam: the latest mark of each version (the push card shows the one in test and the one in service)
    const marks = await exam.examsByBook(pdb).catch(() => []);
    const mark = (book: string, version: number | undefined) => (version === undefined ? null : marks.find((m) => m.book === book && m.version === version) ?? null);
    const exams = { trial: mark('trial', release.trial?.version), live: mark('live', release.live?.version ?? 0), running: await exam.runningExam(pdb).catch(() => null) };
    // Pilotix's own lessons (no mistakes, a chat in order, the photos): the ones not added yet, one click in Leçons › Vente
    const pilotix = (await pilotixLessons(pdb).catch(() => [])).filter((l) => !l.added).map(({ topic, text, meaning }) => ({ topic, text, meaning }));
    // the lesson test: the latest one (its cases are read apart) and the lessons of the version in test, the new ones first
    const lastTest = await cases.lastCases(pdb).catch(() => null);
    const caseTest = {
      last: lastTest ? { id: lastTest.id, version: lastTest.version, round: lastTest.round, status: lastTest.status, passed: lastTest.passed, total: lastTest.total } : null,
      lessons: release.trial ? await pilot.trialLessons(pdb).catch(() => []) : [],
    };
    return { config, today, night, candidates, approved, books, next, release, exams, caseTest, pilotix, lahjaWaiting: lahja, sharing: { shops: num(sharing[0]?.shops), cases: num(sharing[0]?.cases) }, shops: stores, rules };
  }),
  'p.pilot.save': pproc(
    MANAGERS,
    z.object({
      enabled: z.boolean(),
      maxUsd: z.number().min(0).max(TL.pilotMaxUsdMax),
      share: z.number().min(TL.pilotShareMin).max(TL.pilotShareMax),
      /** the daily limit of the live answers, every shop together (0 = none); not sent: kept */
      dayUsd: z.number().min(0).max(TL.pilotDayUsdMax).optional(),
      key: z.string().max(300).nullable().optional(),
    }),
    async (ctx, i) => {
      const key = i.key === undefined ? undefined : i.key === null ? null : i.key.trim() || undefined;
      if (typeof key === 'string' && !/^sk-ant-[A-Za-z0-9_-]{20,}$/.test(key)) throw bad('Clé Anthropic invalide (elle commence par sk-ant-)');
      await savePilotConfig(ctx.t, { enabled: i.enabled, maxUsd: i.maxUsd, share: i.share, dayUsd: i.dayUsd }, key);
      await audit(ctx, 'pilot.settings', null, { enabled: i.enabled, maxUsd: i.maxUsd, share: i.share, dayUsd: i.dayUsd, key: key === undefined ? 'kept' : key === null ? 'removed' : 'new' });
      return pilotConfig(ctx.t);
    },
  ),
  /** Voice notes (Google Gemini writes them as text before Dellal reads them): on or off, the model, the key; today's count. */
  'p.pilot.voice': pproc(ALL, z.object({}), async (ctx) => ({ ...(await voiceConfig(ctx.t)), today: await voiceToday(ctx.t) })),
  'p.pilot.voiceSave': pproc(
    MANAGERS,
    z.object({ enabled: z.boolean(), model: z.string().trim().max(TL.voiceModelMax), key: z.string().max(300).nullable().optional() }),
    async (ctx, i) => {
      const key = i.key === undefined ? undefined : i.key === null ? null : i.key.trim() || undefined;
      if (typeof key === 'string' && !GOOGLE_KEY_RE.test(key)) throw bad('Clé Google invalide (elle commence par AIza ou AQ., sur aistudio.google.com)');
      if (!VOICE_MODEL.test(i.model)) throw bad('Nom de modèle Gemini invalide (exemple : gemini-flash-latest)');
      await saveVoiceConfig(ctx.t, { enabled: i.enabled, model: i.model }, key);
      await audit(ctx, 'pilot.voice', null, { enabled: i.enabled, model: i.model, key: key === undefined ? 'kept' : key === null ? 'removed' : 'new' });
      return { ...(await voiceConfig(ctx.t)), today: await voiceToday(ctx.t) };
    },
  ),
  /**
   * Where the shops' HD product photos live (Dellal sends them): Pilotix's Cloudflare R2 bucket. The secret is typed once
   * and never shown again; « Tester » puts a small file in the bucket, reads it back and removes it.
   */
  'p.photos.store': pproc(ALL, z.object({}), async (ctx) => storeStatus(ctx.t.platform)),
  'p.photos.storeSave': pproc(
    MANAGERS,
    z.object({
      account: z.string().trim().max(64).optional(),
      bucket: z.string().trim().max(64).optional(),
      keyId: z.string().trim().max(TL.photoKeyIdMax).optional(),
      secret: z.string().trim().max(TL.photoSecretMax).optional(),
      clear: z.boolean().optional(),
    }),
    async (ctx, i) => {
      let r;
      try {
        r = await saveStore(ctx.t.platform, i);
      } catch (e: any) {
        throw bad(String(e?.message ?? e));
      }
      await audit(ctx, 'photos.store', null, { bucket: r.bucket, on: r.configured, keyId: i.keyId ? 'new' : 'kept', secret: i.secret ? 'new' : 'kept', clear: !!i.clear });
      return r;
    },
  ),
  'p.photos.storeTest': pproc(MANAGERS, z.object({}), async (ctx) => {
    try {
      return await testStore(ctx.t.platform);
    } catch (e: any) {
      throw bad(String(e?.message ?? e));
    }
  }),
  /** Which shops teach Dellal: chosen here only. Turning a shop off deletes what Pilot AI kept of its chats at once. */
  'p.pilot.share': pproc(MANAGERS, z.object({ shopId: z.number().int().positive(), share: z.boolean() }), async (ctx, i) => {
    const c = await pilotConfig(ctx.t);
    const shops = i.share ? [...new Set([...c.shops, i.shopId])] : c.shops.filter((x) => x !== i.shopId);
    await savePilotConfig(ctx.t, { ...c, shops });
    const forgot = i.share ? null : await pilot.forgetShop(ctx.t.platform, i.shopId);
    await audit(ctx, 'pilot.share', i.shopId, { share: i.share });
    return { shops, forgot };
  }),
  /** The coach: approve (optionally with a new text), edit, or reject a lesson. Every text is checked again. */
  'p.pilot.lesson': pproc(
    ALL,
    z.object({ id: z.number().int().positive(), action: z.enum(['approve', 'edit', 'reject']), text: z.string().max(TL.lessonTextMax).optional(), note: z.string().max(TL.noteMax).optional() }),
    async (ctx, i) => {
      const by = ctx.staff.name || ctx.staff.email;
      const pdb = ctx.t.platform;
      const r =
        i.action === 'reject'
          ? await pilot.rejectLesson(pdb, i.id, by, i.note)
          : i.action === 'edit'
            ? await pilot.editLesson(pdb, i.id, by, i.text ?? '')
            : await pilot.approveLesson(pdb, i.id, by, i.text);
      if (!r.ok) throw bad(lessonErr(r));
      return r;
    },
  ),
  /** One anonymized chat behind a lesson (the coach checks the evidence). */
  'p.pilot.case': pproc(ALL, z.object({ shopId: z.number().int().positive(), convId: z.number().int().positive() }), async (ctx, i) => {
    const c = await pilot.caseText(ctx.t.platform, i.shopId, i.convId);
    if (!c) throw notFound('Conversation introuvable');
    return c;
  }),
  /** A new book from the approved lessons: tried on a share of new chats against the current one. */
  'p.pilot.publish': pproc(MANAGERS, z.object({ note: z.string().max(300).optional() }), async (ctx, i) => {
    const c = await pilotConfig(ctx.t);
    const r = await pilot.publishBook(ctx.t.platform, { by: ctx.staff.name || ctx.staff.email, share: c.share, note: i.note, now: new Date(ctx.now()) });
    if (!r.ok) throw bad(lessonErr(r));
    await audit(ctx, 'pilot.publish', null, { book: (r as any).bookId ?? null });
    return r;
  }),
  /**
   * « Push en test »: everything waiting (the sales lessons, with the nights' lessons approved by the person who pushes; the
   * Darija lessons Pilotix accepted and, with `darija`, the shops' ones waiting; the Darija rules' draft; the vocabulary's
   * working copy) becomes one version that only the control room's test chat uses. The shops get nothing yet.
   */
  'p.pilot.stage': pproc(MANAGERS, z.object({ darija: z.boolean().default(true) }), async (ctx, i) => {
    const r = await pilot.stageRelease(ctx.t.platform, { by: ctx.staff.name || ctx.staff.email, darija: i.darija, now: new Date(ctx.now()) });
    if (!r.ok) throw bad(r.error === 'same_as_trial' ? `La v${num(r.version)} en test a déjà tout ce qui attend : testez-la, puis « Push sur le serveur ».` : lessonErr(r));
    await audit(ctx, 'pilot.stage', null, { release: num(r.id), version: num(r.version) });
    return {
      id: num(r.id),
      version: num(r.version),
      /** the nights' lessons approved with the push; `skipped`: those that failed the checks (they still wait for the coach) */
      approved: num(r.approved),
      skipped: Array.isArray(r.skipped) ? r.skipped.length : 0,
      /** the shops' Darija lessons accepted with the push; `refusedByCheck`: those that failed the checks (still waiting) */
      accepted: num(r.accepted),
      refusedByCheck: num(r.refusedByCheck),
    };
  }),
  /**
   * « Push sur le serveur »: the version in test (`id`: the one the person saw) goes out to every shop at once — sales book,
   * Darija rules and lessons, vocabulary. « Revenir au livre précédent » brings the sales book back.
   */
  'p.pilot.release': pproc(MANAGERS, z.object({ id: Id }), async (ctx, i) => {
    const r = await pilot.pushRelease(ctx.t.platform, { id: i.id, by: ctx.staff.name || ctx.staff.email, now: new Date(ctx.now()) });
    if (!r.ok) throw bad(lessonErr(r));
    await audit(ctx, 'pilot.release', null, { release: i.id, version: num(r.version) });
    return { version: num(r.version), previous: numOrNull(r.previous), darijaVersion: numOrNull(r.darijaVersion), stoppedTest: numOrNull(r.stoppedTest) };
  }),
  'p.pilot.promote': pproc(MANAGERS, z.object({ testId: z.number().int().positive() }), async (ctx, i) => {
    const r = await pilot.promote(ctx.t.platform, i.testId, ctx.staff.name || ctx.staff.email, { now: new Date(ctx.now()) });
    if (!r.ok) throw bad(lessonErr(r));
    await audit(ctx, 'pilot.promote', null, { test: i.testId });
    return r;
  }),
  'p.pilot.stop': pproc(MANAGERS, z.object({ testId: z.number().int().positive(), reason: z.string().max(300).optional() }), async (ctx, i) => {
    const r = await pilot.stopTest(ctx.t.platform, i.testId, ctx.staff.name || ctx.staff.email, i.reason, { now: new Date(ctx.now()) });
    if (!r.ok) throw bad(lessonErr(r));
    await audit(ctx, 'pilot.stop', null, { test: i.testId });
    return r;
  }),
  'p.pilot.rollback': pproc(MANAGERS, z.object({}), async (ctx) => {
    const r = await pilot.rollback(ctx.t.platform, ctx.staff.name || ctx.staff.email, { now: new Date(ctx.now()) });
    if (!r.ok) throw bad(lessonErr(r));
    await audit(ctx, 'pilot.rollback', null, {});
    return r;
  }),

  // ---------------------------------------------------------------- Pilot AI › Test & lessons › Darija (modules/lahja.ts)
  /** The Darija lessons waiting for Pilotix (the shops' corrections, what Dellal learned) and the ones every shop uses. */
  'p.lahja.state': pproc(ALL, z.object({}), async (ctx) => {
    const names = new Map((await loadShops(ctx.t)).map((s) => [s.id, s.name]));
    return lahjaState(ctx.t.platform, names);
  }),
  /**
   * Accept (as it is, or with the words modified): it goes out with the next push. Refuse (one waiting, or one accepted that
   * has not gone out): the other shops never see it. Remove one every shop uses: off every shop at once.
   */
  'p.lahja.decide': pproc(
    ALL,
    z.object({
      id: Id,
      action: z.enum(['approve', 'refuse', 'remove']),
      words: z.array(z.object({ use: z.string().max(80), not: z.string().max(80).optional() })).min(1).max(6).optional(),
      note: z.string().max(300).optional(),
    }),
    async (ctx, i) => {
      const pdb = ctx.t.platform;
      const words = await lessonWords(ctx, i.id);
      const r = await decideLahja(pdb, { ...i, by: ctx.staff.name || ctx.staff.email, now: new Date(ctx.now()) });
      if (!r.ok) throw bad(r.problems?.length ? lahjaErr(r.problems) : LAHJA_ERR[r.error ?? ''] ?? 'Impossible');
      // the vocabulary book: an accepted lesson writes its words in the working copy (out with the next push), a refused
      // accepted one takes them back from it; a removed one leaves every copy, the live one at once
      if (r.was === 'accepted') await forgetVocab(pdb, i.id, 'work');
      if (i.action === 'approve') await learnVocab(pdb, { lahjaId: i.id, words: r.words ?? words, source: 'learned', by: ctx.staff.name || ctx.staff.email }, 'work');
      if (i.action === 'remove') for (const copy of ['live', 'work', 'trial'] as const) await forgetVocab(pdb, i.id, copy);
      await audit(ctx, `pilot.lahja.${i.action}`, null, { id: i.id });
      if (i.action === 'remove') await bookAfter(ctx, `Leçon retirée : ${wordsNote(words)}`);
      return r;
    },
  ),
  /**
   * Several waiting lessons at once (the review's tick boxes), as they are: accepted (out with the next push), or refused.
   * Each one is decided on its own; one that does not pass the checks stays waiting and comes back with the reason.
   */
  'p.lahja.decideMany': pproc(ALL, z.object({ ids: z.array(Id).min(1).max(200), action: z.enum(['approve', 'refuse']) }), async (ctx, i) => {
    const r = await decideManyLahja(ctx.t.platform, { ids: i.ids, action: i.action, by: ctx.staff.name || ctx.staff.email, now: new Date(ctx.now()) });
    for (const id of r.done) {
      if (i.action === 'approve') await learnVocab(ctx.t.platform, { lahjaId: id, words: await lessonWords(ctx, id), source: 'learned', by: ctx.staff.name || ctx.staff.email }, 'work');
      await audit(ctx, `pilot.lahja.${i.action}`, null, { id, many: true });
    }
    return {
      done: r.done,
      failed: r.failed.map((f) => ({ id: f.id, error: f.problems?.length ? lahjaErr(f.problems) : LAHJA_ERR[f.error] ?? 'Impossible' })),
    };
  }),
  /** Pilotix's own Darija lesson: a correction of Dellal's message in the control room's test chat (or words): out with the next push. */
  'p.lahja.add': pproc(
    ALL,
    z.object({
      before: z.string().max(2000).optional(),
      after: z.string().max(TL.lahjaFixMax).optional(),
      words: z.array(z.object({ use: z.string().max(80), not: z.string().max(80).optional() })).max(6).optional(),
    }),
    async (ctx, i) => {
      const r = await addCoachLahja(ctx.t.platform, { ...i, by: ctx.staff.name || ctx.staff.email, now: new Date(ctx.now()) });
      if (!r.ok) throw bad(r.problems?.length ? lahjaErr(r.problems) : LAHJA_ERR[r.error ?? ''] ?? 'Impossible');
      if (r.id) await learnVocab(ctx.t.platform, { lahjaId: r.id, words: r.words ?? [], source: 'coach', by: ctx.staff.name || ctx.staff.email }, 'work');
      await audit(ctx, 'pilot.lahja.add', null, { id: r.id });
      return r;
    },
  ),

  // ---------------------------------------------------------------- Pilot AI › Tester & leçons › Leçons › Darija: the Darija book (modules/darijabook.ts)
  /**
   * The book in service (its rules, in chapters, and the lessons for every shop), the draft of its rules (out with the next
   * push), whether the version in test changes the rules, and its versions.
   */
  'p.darija.book': pproc(ALL, z.object({}), async (ctx) => {
    const pdb = ctx.t.platform;
    const book = await darijaBookLive(pdb, new Date(ctx.now()));
    const draft = await darijaDraft(pdb);
    const tr = (await pdb.query(`SELECT version, darija FROM platform.pilot_releases WHERE status = 'trial' LIMIT 1`))[0];
    return { book, draft, trial: tr ? { version: num(tr.version), rules: !!tr.darija?.rulesChanged } : null, versions: await darijaVersions(pdb) };
  }),
  /** Pilotix edits the rules: the draft, out with the next push (« Push en test », then « Push sur le serveur »). */
  'p.darija.save': pproc(
    MANAGERS,
    z.object({
      title: z.string().max(400).optional(),
      chapters: z.array(z.object({ title: z.string().max(400), text: z.string().max(12000) })).min(1).max(40),
      note: z.string().max(TL.noteMax).optional(),
    }),
    async (ctx, i) => {
      const r = await saveDarijaBook(ctx.t.platform, { ...i, by: ctx.staff.name || ctx.staff.email, now: new Date(ctx.now()) });
      if (!r.ok) throw bad(r.problems?.length ? darijaErr(r.problems) : r.error === 'who' ? 'Personne connectée inconnue' : 'Impossible');
      await audit(ctx, 'pilot.darija.save', null, { draft: !!r.draft });
      /** draft: false when the rules were edited back to the ones in service (no draft any more) */
      return { draft: !!r.draft };
    },
  ),
  /** The draft thrown away: the next push takes the rules in service. */
  'p.darija.discard': pproc(MANAGERS, z.object({}), async (ctx) => {
    if (!(await discardDarijaDraft(ctx.t.platform))) throw notFound('Pas de brouillon');
    await audit(ctx, 'pilot.darija.discard', null, {});
    return { ok: true };
  }),
  /** Back to an older version (its rules and its lessons): a new version, used at once. */
  'p.darija.restore': pproc(MANAGERS, z.object({ version: z.number().int().positive() }), async (ctx, i) => {
    const r = await restoreDarijaBook(ctx.t.platform, { version: i.version, by: ctx.staff.name || ctx.staff.email, now: new Date(ctx.now()) });
    if (!r.ok) throw bad(r.error === 'not_found' ? 'Version introuvable' : r.error === 'already_live' ? 'Cette version est déjà en service' : 'Impossible');
    await audit(ctx, 'pilot.darija.restore', null, { from: i.version, version: r.book!.version });
    return { version: r.book!.version };
  }),
  /** The book as a file: the one in service, or an older version. */
  'p.darija.file': pproc(ALL, z.object({ version: z.number().int().positive().optional() }), async (ctx, i) => {
    const f = await darijaBookFile(ctx.t.platform, { version: i.version, now: new Date(ctx.now()) });
    if (!f) throw notFound('Version introuvable');
    return f;
  }),

  // ---------------------------------------------------------------- Pilot AI › Tester & leçons › Leçons › Vocabulaire (modules/vocab.ts)
  /**
   * A page of the vocabulary book (its working copy: a search, a chapter, a source), its counts and its chapters, and what
   * it changes in the live book (out with the next push) and in the version in test.
   */
  'p.vocab.list': pproc(
    ALL,
    z.object({ q: z.string().max(100).optional(), topic: z.string().max(200).optional(), source: z.enum(['book', 'learned', 'coach']).optional(), offset: z.number().int().min(0).default(0), limit: z.number().int().min(1).max(VOCAB.pageMax).default(100) }),
    async (ctx, i) => {
      const pdb = ctx.t.platform;
      const trial = (await pdb.query(`SELECT version FROM platform.pilot_releases WHERE status = 'trial' LIMIT 1`))[0];
      return {
        ...(await vocabList(pdb, i)),
        counts: await vocabCounts(pdb),
        /** the working copy against the live book: what the next « Push sur le serveur » would change */
        changes: await vocabChanges(pdb, 'work', 'live'),
        /** against the version in test (null: none): what is not in it yet */
        notInTrial: trial ? { version: num(trial.version), ...(await vocabChanges(pdb, 'work', 'trial')) } : null,
      };
    },
  ),
  /** Pilotix's book in (a Markdown file: its tables): its words added to the book, or the book's own words replaced. */
  'p.vocab.import': pproc(MANAGERS, z.object({ text: z.string().min(1).max(VOCAB.maxImport), replace: z.boolean().default(false) }), async (ctx, i) => {
    const r = await importVocab(ctx.t.platform, { ...i, by: ctx.staff.name || ctx.staff.email });
    if (!r.added && !r.skipped) throw bad('Aucun mot trouvé : le livre doit avoir des tableaux (lettres arabes, lettres latines, sens).');
    await audit(ctx, 'pilot.vocab.import', null, { added: r.added, replace: i.replace });
    return r;
  }),
  /** One word added or corrected by Pilotix (the working copy): out with the next push. */
  'p.vocab.save': pproc(
    MANAGERS,
    z.object({ id: Id.optional(), ar: z.string().max(TL.vocabFieldMax).default(''), lat: z.string().max(TL.vocabFieldMax).default(''), meaning: z.string().max(TL.vocabFieldMax).default(''), topic: z.string().max(TL.vocabFieldMax).default(''), avoid: z.string().max(TL.vocabFieldMax).default('') }),
    async (ctx, i) => {
      const r = await saveVocab(ctx.t.platform, { ...i, by: ctx.staff.name || ctx.staff.email });
      if (!r.ok) throw r.error === 'not_found' ? notFound('Mot introuvable') : bad(r.error === 'same' ? 'Ce mot est déjà dans le livre.' : 'Écrivez le mot en lettres arabes ou en lettres latines.');
      await audit(ctx, 'pilot.vocab.save', null, { id: r.id });
      return { id: r.id! };
    },
  ),
  'p.vocab.remove': pproc(MANAGERS, z.object({ id: Id }), async (ctx, i) => {
    if (!(await removeVocab(ctx.t.platform, i.id))) throw notFound('Mot introuvable');
    await audit(ctx, 'pilot.vocab.remove', null, { id: i.id });
    return { ok: true };
  }),
  /**
   * « Annuler les changements »: the working copy becomes the live book again (with the words of the Darija lessons Pilotix
   * accepted, which still go out with the next push).
   */
  'p.vocab.reset': pproc(MANAGERS, z.object({}), async (ctx) => {
    const pdb = ctx.t.platform;
    const by = ctx.staff.name || ctx.staff.email;
    await copyVocab(pdb, 'live', 'work');
    for (const l of await lahjaAccepted(pdb)) await learnVocab(pdb, { lahjaId: l.id, words: l.words, source: 'learned', by }, 'work');
    await audit(ctx, 'pilot.vocab.reset', null, {});
    return vocabChanges(pdb, 'work', 'live');
  }),
  /** Try it: the words of the book a customer's message would bring into Dellal's instructions. */
  'p.vocab.try': pproc(ALL, z.object({ text: z.string().max(2000) }), async (ctx, i) => {
    const t0 = Date.now();
    // the working copy: the words as the control room is writing them
    const words = await vocabFor(ctx.t.platform, [i.text], undefined, 'work');
    const prices = readCentimes([i.text]);
    const block = vocabBlock(words, [i.text]);
    // what it costs Dellal: the time to find the words, and about how many tokens they add to its instructions
    return { words, prices, block, ms: Date.now() - t0, tokens: Math.ceil(block.length / 3.5) };
  }),

  // ---------------------------------------------------------------- linked accounts: Pilotix's Meta and TikTok apps
  /**
   * Pilotix's own Meta and TikTok apps, which let a boutique link its accounts in one login (Pilot AI › Comptes): their
   * ids, whether their secrets are in (never the secrets), the addresses to give them, how many accounts are linked.
   */
  'p.social.apps': pproc(ALL, z.object({}), async (ctx) => socialAppsView(ctx)),
  'p.social.apps.save': pproc(MANAGERS, SocialAppsInput, async (ctx, i) => {
    await saveSocialApps(ctx.t, i);
    await audit(ctx, 'social.apps', null, { meta: i.meta.appId || null, tiktok: i.tiktok.appId || null, secretChanged: !!(i.meta.secret || i.tiktok.secret), secretRemoved: i.meta.secret === null || i.tiktok.secret === null });
    return socialAppsView(ctx);
  }),
  /** « Changer le jeton » of the Meta app's webhook (ledger R-11e): Meta's messages go on, only its next check of the address asks the new one. */
  'p.social.rotateVerifyToken': pproc(MANAGERS, z.object({}), async (ctx) => {
    await rotateSocialVerifyToken(ctx.t);
    await audit(ctx, 'social.verifyToken', null, {});
    return socialAppsView(ctx);
  }),
  /**
   * « Tester l’app Meta »: Pilotix's own Meta app, line by line (what its webhook gets, a refused signature, its address
   * from the Internet). The Pilotix team's part of the test: the boutiques' « Tester » no longer shows it.
   */
  'p.social.appTest': pproc(ALL, z.object({}), async (ctx) => {
    if (!ctx.metaAppTest) throw bad('Le test de l’app Meta se fait sur le serveur de Pilotix.');
    return ctx.metaAppTest();
  }),

  // ---------------------------------------------------------------- Pilot AI › Test & lessons
  /**
   * Talk to Dellal as a customer of one shop, with the lesson book in service, in test, the next one (every approved
   * lesson, before « Publish ») or none. The person's own test chat in that shop: never sent, never counted, Pilotix's key.
   */
  'p.pilot.try': pproc(
    ALL,
    z.object({
      shopId: Id,
      book: z.enum(pilot.BOOK_CHOICES).default('live'),
      body: z.string().trim().max(2000).default(''),
      reset: z.boolean().default(false),
      /** a photo as the customer (a JPEG the browser made, at most 1280 px) and its small copy */
      photo: TestPhoto.nullable().optional(),
    }),
    async (ctx, i) => {
      if (!ctx.shop) throw bad('Le test de Dellal n’est disponible que sur le serveur');
      const s = (await loadShops(ctx.t)).find((x) => x.id === i.shopId);
      if (!s || s.kind !== 'store' || s.status === 'archived' || s.status === 'deleted') throw notFound('Boutique introuvable');
      // the version of « Push en test »: its sales book, its Darija rules and lessons, its vocabulary (the copy in test)
      const trial = i.book === 'trial' ? await pilot.trialFor(ctx.t.platform) : null;
      const book = trial ? trial.book : i.book === 'trial' ? null : await pilot.bookChoice(ctx.t.platform, i.book);
      if (!book) throw bad(i.book === 'trial' ? 'Aucune version en test : cliquez d’abord sur « Push en test »' : 'Aucun livre en test en ce moment');
      const r = await pilotTry(await ctx.shop(i.shopId), { staffId: ctx.staff.id, name: ctx.staff.name || 'Pilotix', body: i.body, reset: i.reset, book, lab: i.book, trial: trial ? { darija: trial.darija, lahja: trial.lahja } : null, photo: i.photo ?? null });
      return { ...r, book: { kind: i.book, version: book.version, empty: !book.text } };
    },
  ),
  /**
   * The 10-question exam: ten simulated customers of this shop on the version chosen, each chat marked out of 10 by Pilot
   * AI. It runs in the background (a few minutes): the page asks how it goes (p.pilot.exam.get). One at a time.
   */
  'p.pilot.exam.start': pproc(MANAGERS, z.object({ shopId: Id, book: z.enum(pilot.BOOK_CHOICES).default('live') }), async (ctx, i) => {
    if (!ctx.shop || !ctx.ai) throw bad('L’examen de Dellal n’est disponible que sur le serveur');
    const s = (await loadShops(ctx.t)).find((x) => x.id === i.shopId);
    if (!s || s.kind !== 'store' || s.status === 'archived' || s.status === 'deleted') throw notFound('Boutique introuvable');
    if (await exam.runningExam(ctx.t.platform)) throw bad('Un examen est déjà en cours : attendez qu’il finisse.');
    const trial = i.book === 'trial' ? await pilot.trialFor(ctx.t.platform) : null;
    const book = trial ? trial.book : i.book === 'trial' ? null : await pilot.bookChoice(ctx.t.platform, i.book);
    if (!book) throw bad(i.book === 'trial' ? 'Aucune version en test : cliquez d’abord sur « Push en test »' : 'Aucun livre en test en ce moment');
    const shop = await ctx.shop(i.shopId);
    const facts = await exam.examFacts(shop.db);
    if (!facts) throw bad('Cette boutique n’a aucun produit actif : l’examen parle d’un de ses produits.');
    // the ten situations, one per stage of the sale: the ones missed last time first, then the ones never asked
    const plan = exam.pickExam(facts, await exam.examHistory(ctx.t.platform), ctx.now());
    const id = await exam.startExam(ctx.t.platform, { shopId: s.id, shopName: s.name, book: i.book, version: book.version, by: ctx.staff.name || ctx.staff.email, plan });
    await audit(ctx, 'pilot.exam.start', null, { id, shopId: s.id, book: i.book, version: book.version, again: plan.filter((x) => x.why === 'again').length });
    const ask = ctx.ai;
    // the exam goes on after this answer; a failure is written on it (never lost)
    void exam
      .runExam({ pdb: ctx.t.platform, shop, ask, examId: id, book, lab: i.book, trial: trial ? { darija: trial.darija, lahja: trial.lahja } : null, facts })
      .catch((e) => ctx.t.platform.query(`UPDATE platform.pilot_exams SET status = 'failed', error = $2, finished_at = now() WHERE id = $1`, [id, String(e?.message ?? e).slice(0, 300)]).catch(() => undefined));
    return { id };
  }),
  /**
   * The lesson test: after « Push en test », Pilot AI writes ten cases on the version's new sales lessons (or the ones
   * picked) with the shop's catalogue, and Dellal answers each on the version in test. In the background; one at a time.
   */
  'p.pilot.cases.start': pproc(MANAGERS, z.object({ shopId: Id, lessonIds: z.array(Id).max(20).optional() }), async (ctx, i) => {
    if (!ctx.shop || !ctx.ai) throw bad('Le test des leçons n’est disponible que sur le serveur');
    const s = (await loadShops(ctx.t)).find((x) => x.id === i.shopId);
    if (!s || s.kind !== 'store' || s.status === 'archived' || s.status === 'deleted') throw notFound('Boutique introuvable');
    const pdb = ctx.t.platform;
    if (await cases.runningCases(pdb)) throw bad('Un test des leçons est déjà en cours : attendez qu’il finisse.');
    const trial = await pilot.trialFor(pdb);
    if (!trial) throw bad('Aucune version en test : cliquez d’abord sur « Push en test »');
    const all = await pilot.trialLessons(pdb);
    const picked = i.lessonIds?.length ? all.filter((l) => i.lessonIds!.includes(l.id)) : all.filter((l) => l.fresh);
    if (!picked.length) throw bad(i.lessonIds?.length ? 'Ces leçons ne sont pas dans la version en test.' : 'La version en test n’a pas de nouvelle leçon de vente : ajoutez-en une, puis « Push en test ».');
    const shop = await ctx.shop(i.shopId);
    const facts = await exam.examFacts(shop.db);
    if (!facts) throw bad('Cette boutique n’a aucun produit actif : les cas parlent d’un de ses produits.');
    const lessons = picked.slice(0, 12).map(({ id, topic, text, meaning }) => ({ id, topic, text, meaning }));
    const id = await cases.startCases(pdb, { shopId: s.id, shopName: s.name, version: trial.book.version, lessons, by: ctx.staff.name || ctx.staff.email });
    await audit(ctx, 'pilot.cases.start', null, { id, shopId: s.id, version: trial.book.version, lessons: lessons.map((l) => l.id) });
    void cases
      .runCases({ pdb, shop, ask: ctx.ai, testId: id, book: trial.book, trial: { darija: trial.darija, lahja: trial.lahja }, facts, avoid: await cases.writtenCases(pdb, trial.book.version) })
      .catch((e) => pdb.query(`UPDATE platform.pilot_case_tests SET status = 'failed', error = $2, finished_at = now() WHERE id = $1`, [id, String(e?.message ?? e).slice(0, 300)]).catch(() => undefined));
    return { id };
  }),
  'p.pilot.cases.get': pproc(ALL, z.object({ id: Id }), async (ctx, i) => {
    const r = (await ctx.t.platform.query('SELECT * FROM platform.pilot_case_tests WHERE id = $1', [i.id]))[0];
    if (!r) throw notFound('Test introuvable');
    return cases.caseView(r);
  }),
  /** « Réussi » keeps the lesson tried for the case (it waits for « Push en test »); « Pas encore » takes it back. */
  'p.pilot.cases.verdict': pproc(ALL, z.object({ id: Id, caseId: z.string().max(20), pass: z.boolean() }), async (ctx, i) => {
    try {
      const v = await cases.caseVerdict(ctx.t.platform, { testId: i.id, caseId: i.caseId, pass: i.pass, by: ctx.staff.name || ctx.staff.email });
      await audit(ctx, 'pilot.cases.verdict', null, { id: i.id, caseId: i.caseId, pass: i.pass });
      return v;
    } catch (e: any) {
      throw e?.message === 'not_found' || e?.message === 'case_not_found' ? notFound('Cas introuvable') : e;
    }
  }),
  /** « Refaire »: the coach's words for the case become a lesson, and the case is played again with it. */
  'p.pilot.cases.redo': pproc(
    ALL,
    z.object({ id: Id, caseId: z.string().max(20), note: z.string().trim().min(TL.caseFixMin).max(TL.caseFixMax), lang: z.enum(['fr', 'en', 'ar']).default('fr') }),
    async (ctx, i) => {
      if (!ctx.shop || !ctx.ai) throw bad('Le test des leçons n’est disponible que sur le serveur');
      const pdb = ctx.t.platform;
      const r = (await pdb.query('SELECT shop_id, version FROM platform.pilot_case_tests WHERE id = $1', [i.id]))[0];
      if (!r) throw notFound('Test introuvable');
      const trial = await pilot.trialFor(pdb);
      if (!trial || trial.book.version !== num(r.version)) throw bad('La version en test a changé : lancez un nouveau test des leçons.');
      const shop = await ctx.shop(num(r.shop_id));
      try {
        const out = await cases.redoCase({ pdb, shop, ask: ctx.ai, testId: i.id, caseId: i.caseId, note: i.note, lang: i.lang, book: trial.book, trial: { darija: trial.darija, lahja: trial.lahja } });
        await audit(ctx, 'pilot.cases.redo', null, { id: i.id, caseId: i.caseId, played: !out.reply || !out.problems.length });
        return out;
      } catch (e: any) {
        if (e?.message === 'running') throw bad('Attendez la fin du test.');
        if (e?.message === 'not_found' || e?.message === 'case_not_found') throw notFound('Cas introuvable');
        if (e?.message === 'no_product') throw bad('Cette boutique n’a plus de produit actif.');
        throw e;
      }
    },
  ),
  /** « D'autres cas »: ten new cases on the same lessons, completely different from the ones written for this version. */
  'p.pilot.cases.more': pproc(MANAGERS, z.object({ id: Id }), async (ctx, i) => {
    if (!ctx.shop || !ctx.ai) throw bad('Le test des leçons n’est disponible que sur le serveur');
    const pdb = ctx.t.platform;
    const r = (await pdb.query('SELECT * FROM platform.pilot_case_tests WHERE id = $1', [i.id]))[0];
    if (!r) throw notFound('Test introuvable');
    if (await cases.runningCases(pdb)) throw bad('Un test des leçons est déjà en cours : attendez qu’il finisse.');
    const trial = await pilot.trialFor(pdb);
    if (!trial || trial.book.version !== num(r.version)) throw bad('La version en test a changé : lancez un nouveau test des leçons.');
    const shop = await ctx.shop(num(r.shop_id));
    const round = num((await pdb.query('SELECT coalesce(max(round), 0) + 1 AS n FROM platform.pilot_case_tests WHERE version = $1', [num(r.version)]))[0]?.n);
    const lessons = (typeof r.lessons === 'string' ? JSON.parse(r.lessons) : r.lessons) ?? [];
    const id = await cases.startCases(pdb, { shopId: num(r.shop_id), shopName: String(r.shop_name ?? ''), version: num(r.version), round, lessons, by: ctx.staff.name || ctx.staff.email });
    await audit(ctx, 'pilot.cases.more', null, { id, from: i.id, round });
    void cases
      .runCases({ pdb, shop, ask: ctx.ai, testId: id, book: trial.book, trial: { darija: trial.darija, lahja: trial.lahja }, avoid: await cases.writtenCases(pdb, num(r.version)) })
      .catch((e) => pdb.query(`UPDATE platform.pilot_case_tests SET status = 'failed', error = $2, finished_at = now() WHERE id = $1`, [id, String(e?.message ?? e).slice(0, 300)]).catch(() => undefined));
    return { id };
  }),
  'p.pilot.exam.get': pproc(ALL, z.object({ id: Id }), async (ctx, i) => {
    const r = (await ctx.t.platform.query('SELECT * FROM platform.pilot_exams WHERE id = $1', [i.id]))[0];
    if (!r) throw notFound('Examen introuvable');
    return exam.examView(r);
  }),
  /** The latest exams (their marks, without the chats). */
  'p.pilot.exam.list': pproc(ALL, z.object({}), async (ctx) => {
    const rows = await ctx.t.platform.query(`SELECT * FROM platform.pilot_exams ORDER BY id DESC LIMIT 12`);
    return rows.map((r: any) => {
      const v = exam.examView(r);
      return { ...v, items: v.items.map(({ transcript: _t, ...x }) => x) };
    });
  }),

  /** The lessons chat: Pilot AI turns the coach's own words into one lesson and checks it (nothing is saved here). */
  'p.pilot.teach': pproc(
    ALL,
    z.object({
      messages: z.array(z.object({ from: z.enum(['coach', 'pilot']), text: z.string().max(2000) })).min(1).max(40),
      lang: z.enum(['fr', 'en', 'ar']).default('fr'),
    }),
    async (ctx, i) => {
      if (!ctx.ai) throw bad('Pilot AI n’est disponible que sur le serveur');
      return pilot.teachTurn(ctx.ai, ctx.t.platform, i);
    },
  ),
  /** « Ajouter les leçons de Pilotix »: each one checked and approved like the coach's own, for the next « Push en test ». */
  'p.pilot.addPilotixLessons': pproc(ALL, z.object({}), async (ctx) => {
    const by = ctx.staff.name || ctx.staff.email;
    let added = 0;
    let skipped = 0;
    for (const l of await pilotixLessons(ctx.t.platform)) {
      if (l.added) continue;
      const r = await pilot.addCoachLesson(ctx.t.platform, { by, topic: l.topic, text: l.text, meaning: l.meaning, now: new Date(ctx.now()) });
      if (r.ok) added++;
      else skipped++;
    }
    if (added) await audit(ctx, 'pilot.lesson.pilotix', null, { added });
    return { added, skipped };
  }),
  /** « Add »: the coach's lesson, checked again, approved by its author; it goes into the next book (tested like any book). */
  'p.pilot.addLesson': pproc(
    ALL,
    z.object({ topic: z.string().max(20), text: z.string().max(400), meaning: z.string().max(500).optional() }),
    async (ctx, i) => {
      const r = await pilot.addCoachLesson(ctx.t.platform, { by: ctx.staff.name || ctx.staff.email, topic: i.topic, text: i.text, meaning: i.meaning ?? null, now: new Date(ctx.now()) });
      if (!r.ok) throw bad(lessonErr(r));
      await audit(ctx, 'pilot.lesson.add', null, { id: r.id });
      return r;
    },
  ),

  /**
   * What each shop's AI cost Pilotix in a month (Algeria's days), to bill it: Dellal, Pilot Comments and AI Spy, in USD
   * at Anthropic's list price, and in DA at the owner's rate. Only answers paid with Pilotix's key count in « to bill »;
   * answers a shop paid with its own key are shown apart. The night learning (Pilot AI) is Pilotix's own cost.
   */
  /**
   * The 3 AI companies in one place: whether Pilotix has each one's key, and what each cost (today, this month, the last
   * 30 days day by day). Claude: the live answers and the texts; Gemini: voice notes and Studio photo; OpenAI: Studio photo
   * when its model is an OpenAI one; Higgsfield: Studio photo › Atelier (22 Dec 2026). The keys never come back.
   */
  'p.ai.providers': pproc(MANAGERS, z.object({}), async (ctx) => {
    const [claude, gemini, openai, higgsfield, atelier, spend, bill] = await Promise.all([
      pilotConfig(ctx.t),
      voiceConfig(ctx.t),
      openaiState(ctx.t),
      higgsfieldState(ctx.t),
      atelierToday(ctx.t),
      aiProviderSpend(ctx.t, 30),
      aiBill(ctx.t),
    ]);
    return {
      keys: { claude: { hasKey: claude.hasKey, on: claude.enabled }, gemini: { hasKey: gemini.hasKey, on: true }, openai: { hasKey: openai.hasKey, on: true }, higgsfield: { hasKey: higgsfield.hasKey, on: true } },
      // the Atelier's own daily limit on Pilotix's Higgsfield key (the owner, 24 Dec 2026: 100 $ a day, apart from Pilot AI's)
      atelier,
      ...spend,
      rate: bill.rate,
    };
  }),
  /** Pilotix's Higgsfield key: its ID and its secret (console.higgsfield.ai › API keys), or null to remove it. */
  'p.ai.higgsfieldKey': pproc(MANAGERS, z.object({ key: z.object({ id: z.string().max(300), secret: z.string().max(300) }).nullable() }), async (ctx, i) => {
    const key = i.key === null ? null : { id: i.key.id.trim(), secret: i.key.secret.trim() };
    if (key !== null && (!HIGGSFIELD_PART_RE.test(key.id) || !HIGGSFIELD_PART_RE.test(key.secret))) throw bad('Clé Higgsfield invalide : collez son ID et son secret (console.higgsfield.ai › API keys)');
    await saveHiggsfieldKey(ctx.t, key);
    await audit(ctx, 'ai.higgsfield', null, { key: key === null ? 'removed' : 'new' });
    return higgsfieldState(ctx.t);
  }),
  /** Studio photo › Atelier: the most Pilotix's Higgsfield key may spend in a day, every shop together (0 = no limit). */
  'p.ai.atelierLimit': pproc(MANAGERS, z.object({ dayUsd: z.number().min(0).max(1000) }), async (ctx, i) => {
    const c = await saveAtelierConfig(ctx.t, { dayUsd: i.dayUsd });
    await audit(ctx, 'ai.atelierLimit', null, { dayUsd: c.dayUsd });
    return atelierToday(ctx.t);
  }),
  'p.ai.openaiKey': pproc(MANAGERS, z.object({ key: z.string().max(300).nullable() }), async (ctx, i) => {
    const key = i.key === null ? null : i.key.trim();
    if (key !== null && !OPENAI_KEY_RE.test(key)) throw bad('Clé OpenAI invalide (elle commence par sk-, sur platform.openai.com › API keys)');
    await saveOpenaiKey(ctx.t, key);
    await audit(ctx, 'ai.openai', null, { key: key === null ? 'removed' : 'new' });
    return openaiState(ctx.t);
  }),
  'p.ai.costs': pproc(MANAGERS, z.object({ month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/).optional() }), async (ctx, i) => {
    const month = i.month ?? monthOf(ctx.now());
    const [rows, since, bill, shops, nights, lab] = await Promise.all([
      aiUsageOfMonth(ctx.t, month),
      aiUsageSince(ctx.t),
      aiBill(ctx.t),
      loadShops(ctx.t),
      ctx.t.platform
        .query(
          `SELECT coalesce(sum(spend_usd), 0) AS usd FROM platform.pilot_nights
            WHERE night >= ($1 || '-01')::date AND night < (($1 || '-01')::date + interval '1 month')`,
          [month],
        )
        .catch(() => [{ usd: 0 }]),
      aiLabOfMonth(ctx.t, month),
    ]);
    const names = new Map(shops.map((s) => [s.id, s]));
    type Line = { calls: number; usd: number };
    const zero = (): Line => ({ calls: 0, usd: 0 });
    const per = new Map<number, { dellal: Line; cm: Line; spy: Line; other: Line; pilotixUsd: number; shopUsd: number }>();
    for (const r of rows) {
      const p = per.get(r.shopId) ?? { dellal: zero(), cm: zero(), spy: zero(), other: zero(), pilotixUsd: 0, shopUsd: 0 };
      if (r.payer === 'pilotix') {
        p[r.feature].calls += r.calls;
        p[r.feature].usd += r.usd;
        p.pilotixUsd += r.usd;
      } else p.shopUsd += r.usd;
      per.set(r.shopId, p);
    }
    const list = [...per.entries()]
      .map(([id, p]) => {
        const s = names.get(id);
        return { id, name: s?.name ?? `#${id}`, slug: s?.slug ?? '', ...p, da: bill.rate ? Math.round(p.pilotixUsd * bill.rate) : null };
      })
      .sort((a, b) => b.pilotixUsd - a.pilotixUsd || a.name.localeCompare(b.name));
    const sum = (k: 'pilotixUsd' | 'shopUsd') => list.reduce((a, x) => a + x[k], 0);
    const total = sum('pilotixUsd');
    return {
      month,
      since,
      rate: bill.rate,
      features: AI_FEATURES,
      shops: list,
      total: { usd: total, da: bill.rate ? Math.round(total * bill.rate) : null, shopUsd: sum('shopUsd') },
      nightUsd: num(nights[0]?.usd),
      /** Pilot AI › Test & lessons: Pilotix's own cost, in no shop's bill */
      labUsd: lab.usd,
    };
  }),
  // ---------------------------------------------------------------- Pilot AI › Dellal AI, CM AI, Spy AI: the dashboards
  /**
   * Dellal over the last 7, 30 or 90 days, every shop or one shop (and then one of its products): the chats that started
   * in the period, the share that ended with an order and with a parcel delivered, day by day, against the period before;
   * each shop / product / channel; why chats ended without a sale (the chats Pilot AI read). The AI cost: managers only.
   */
  'p.dellal.board': pproc(ALL, BoardInput.extend({ productId: z.number().int().positive().optional() }), async (ctx, i) =>
    dellalBoard(ctx.t, { ...i, now: ctx.now(), costs: ctx.staff.role !== 'support' }),
  ),
  /** Dellal, more: how fast it answers, the hours the chats buy, each ad that started chats (its spend: managers only). */
  'p.dellal.more': pproc(ALL, BoardInput.extend({ productId: z.number().int().positive().optional() }), async (ctx, i) => {
    const r = await dellalMore(ctx.t, { ...i, now: ctx.now() });
    if (ctx.staff.role !== 'support') return r;
    return { ...r, ads: r.ads.map((a) => ({ ...a, spendUsd: null, costPerSale: null })) };
  }),
  /** Is Dellal getting better: each lesson book's chats (last 180 days), their conversion and real sales. */
  'p.dellal.books': pproc(ALL, z.object({ shopId: Id.optional() }), async (ctx, i) => dellalBooks(ctx.t, { ...i, now: ctx.now() })),
  'p.cm.board': pproc(ALL, BoardInput, async (ctx, i) => cmBoard(ctx.t, { ...i, now: ctx.now(), costs: ctx.staff.role !== 'support' })),
  'p.spy.board': pproc(ALL, BoardInput, async (ctx, i) => spyBoard(ctx.t, { ...i, now: ctx.now(), costs: ctx.staff.role !== 'support' })),
  /**
   * AI Spy's search key (Pilot AI › Spy AI): Pilotix's own, shops never bring one. The main tool, the backup (the other
   * tool, when it has a key), how many searches one shop may make per day; today's searches. Keys never come back.
   */
  'p.spy.key': pproc(ALL, z.object({}), async (ctx) => ({ ...(await spyPlatformConfig(ctx.t)), today: await spySearchesToday(ctx.t, ctx.now()) })),
  'p.spy.keySave': pproc(
    MANAGERS,
    z.object({
      enabled: z.boolean(),
      main: z.enum(SPY_TOOLS),
      perShopDay: z.number().int().min(TL.spyPerShopMin).max(SPY_PER_SHOP_MAX),
      /** a new key; null removes it; not sent: kept */
      keys: z.object({ scrapecreators: z.string().max(400).nullable().optional(), searchapi: z.string().max(400).nullable().optional() }).default({}),
    }),
    async (ctx, i) => {
      const keys: Partial<Record<SpyTool, string | null>> = {};
      for (const tool of SPY_TOOLS) {
        const v = i.keys[tool];
        if (v === null) keys[tool] = null;
        else if (typeof v === 'string' && v.trim()) {
          if (!/^[A-Za-z0-9._\-+/=]{10,300}$/.test(v.trim())) throw bad('Clé invalide : copiez-la telle quelle, sans espace.');
          keys[tool] = v.trim();
        }
      }
      await saveSpyPlatformConfig(ctx.t, { enabled: i.enabled, main: i.main, perShopDay: i.perShopDay }, keys);
      const said = (x: string | null | undefined) => (x === undefined ? 'kept' : x === null ? 'removed' : 'new');
      await audit(ctx, 'spy.key', null, { enabled: i.enabled, main: i.main, perShopDay: i.perShopDay, scrapecreators: said(keys.scrapecreators), searchapi: said(keys.searchapi) });
      return { ...(await spyPlatformConfig(ctx.t)), today: await spySearchesToday(ctx.t, ctx.now()) };
    },
  ),
  /** « Tester »: one real search in Algeria with a saved key, through Pilotix's own shop (counted for no shop). */
  'p.spy.keyTest': pproc(MANAGERS, z.object({ tool: z.enum(SPY_TOOLS), query: z.string().trim().min(2).max(60).default('poussette') }), async (ctx, i) => {
    const key = await spyPlatformKey(ctx.t, i.tool);
    if (!key) throw bad('Ajoutez d’abord la clé, puis enregistrez.');
    const home = await loadShop(ctx.t, { primary: true });
    if (!ctx.shop || !home) return { ok: false, count: 0, sample: [] as { page: string; text: string }[], message: 'Le test se fait sur le serveur Pilotix.' };
    try {
      return await spyTryKey(await ctx.shop(home.id), i.tool, key, i.query);
    } catch (e) {
      return { ok: false, count: 0, sample: [] as { page: string; text: string }[], message: e instanceof Error ? e.message : String(e) };
    }
  }),
  /** Dellal's instruction book as one text file, put together now: a download is always the latest version. */
  'p.pilot.bookText': pproc(ALL, z.object({}), async (ctx) => dellalBookText(ctx.t, ctx.now())),

  /** The owner's billing rate: how many DA for 1 $ (0 = shown in USD only). */
  'p.ai.rate': pproc(MANAGERS, z.object({ rate: z.number().min(0).max(TL.aiRateMax) }), async (ctx, i) => {
    const r = await saveAiBill(ctx.t, { rate: i.rate });
    await audit(ctx, 'ai.rate', null, { rate: r.rate });
    return r;
  }),

  // ---------------------------------------------------------------- « La facture du mois » (R-12, bill.ts)
  /** What Pilotix costs this month (or another): the AI lines read, the others typed, the limits, the active shops. */
  'p.bill.get': pproc(MANAGERS, z.object({ month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/).optional() }), async (ctx, i) => readBill(ctx.t, ctx.now(), i.month)),
  /** « Enregistrer » one line typed by hand for a month (null = remove it). */
  'p.bill.setCost': pproc(
    MANAGERS,
    z.object({
      month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/),
      line: z.enum(BILL_LINES),
      currency: z.enum(BILL_CURRENCIES),
      cents: z.number().int().min(0).max(BILL_MAX_CENTS).nullable(),
      note: z.string().trim().max(200).optional(),
    }),
    async (ctx, i) => {
      await setBillCost(ctx.t, { ...i, by: ctx.staff.name ?? String(ctx.staff.id) });
      await audit(ctx, 'bill.cost', null, { month: i.month, line: i.line, currency: i.currency, cents: i.cents });
      return readBill(ctx.t, ctx.now(), i.month);
    },
  ),
  /** A line's limit for one month (null = no limit). */
  'p.bill.setLimit': pproc(
    MANAGERS,
    z.object({ month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/).optional(), line: z.enum(BILL_LINES), currency: z.enum(BILL_CURRENCIES), cents: z.number().int().min(0).max(BILL_MAX_CENTS).nullable() }),
    async (ctx, i) => {
      await setBillLimit(ctx.t, { line: i.line, currency: i.currency, cents: i.cents, by: ctx.staff.name ?? String(ctx.staff.id) });
      await audit(ctx, 'bill.limit', null, { line: i.line, currency: i.currency, cents: i.cents });
      return readBill(ctx.t, ctx.now(), i.month);
    },
  ),

  // ---------------------------------------------------------------- Pilotix shield (P1-00, shields.ts)
  /** Boucliers: the live shields and the last ones that ended (owner and managers). */
  'p.shields.list': pproc(MANAGERS, z.object({}), async (ctx) => listShields(ctx.t, ctx.now())),

  /** A new shield: a door closed (« Bloquer ») or only watched (« Surveiller ») until its end time, 24 h at most. */
  'p.shields.add': pproc(
    MANAGERS,
    z.object({
      method: z.enum(SHIELD_METHODS),
      path: z.string().max(SHL.pathMax),
      mode: z.enum(['watch', 'block']),
      reason: z.string().trim().min(SHL.reasonMin, 'Écrivez la raison (quelques mots)').max(SHL.reasonMax),
      minutes: z.number().int().min(SHL.minutesMin).max(SHL.minutesMax, '24 h au plus : il se lève tout seul'),
    }),
    async (ctx, i) => {
      let path: string;
      try {
        path = cleanShieldPath(i.path);
      } catch (e) {
        throw bad((e as Error).message);
      }
      const now = ctx.now();
      if ((await activeShields(ctx.t, now)).length >= SHL.activeMax) throw bad(`${SHL.activeMax} boucliers actifs au plus : levez-en un d’abord`);
      const endsAt = new Date(now + i.minutes * 60_000).toISOString();
      const r = (
        await ctx.t.platform.query(
          'INSERT INTO platform.shields (method, path, mode, reason, ends_at, created_at, created_by) VALUES ($1,$2,$3,$4,$5::timestamptz,$6::timestamptz,$7) RETURNING *',
          [i.method, path, i.mode, i.reason, endsAt, new Date(now).toISOString(), ctx.staff.name],
        )
      )[0];
      await audit(ctx, 'shields.add', null, { id: Number(r.id), method: i.method, path, mode: i.mode, reason: i.reason, endsAt });
      return shieldRow(r);
    },
  ),

  /** « Surveiller » ↔ « Bloquer » for a live shield. */
  'p.shields.mode': pproc(MANAGERS, z.object({ id: Id, mode: z.enum(['watch', 'block']) }), async (ctx, i) => {
    const r = (
      await ctx.t.platform.query('UPDATE platform.shields SET mode = $2 WHERE id = $1 AND lifted_at IS NULL AND ends_at > $3::timestamptz RETURNING *', [i.id, i.mode, new Date(ctx.now()).toISOString()])
    )[0];
    if (!r) throw notFound('Ce bouclier est déjà levé ou terminé');
    await audit(ctx, 'shields.mode', null, { id: i.id, method: r.method, path: r.path, mode: i.mode });
    return shieldRow(r);
  }),

  /** « Lever »: the door opens again at once (every server process within 10 s). */
  'p.shields.lift': pproc(MANAGERS, z.object({ id: Id }), async (ctx, i) => {
    const r = (
      await ctx.t.platform.query('UPDATE platform.shields SET lifted_at = $2::timestamptz, lifted_by = $3 WHERE id = $1 AND lifted_at IS NULL AND ends_at > $2::timestamptz RETURNING *', [i.id, new Date(ctx.now()).toISOString(), ctx.staff.name])
    )[0];
    if (!r) throw notFound('Ce bouclier est déjà levé ou terminé');
    await audit(ctx, 'shields.lift', null, { id: i.id, method: r.method, path: r.path });
    return shieldRow(r);
  }),
};

/** The engine's refusals, in the control room's words. */
const LESSON_ERR: Record<string, string> = {
  who: 'Personne connectée inconnue',
  not_found: 'Introuvable',
  empty: 'Le texte est vide',
  lint: 'Cette leçon n’est pas sûre',
  duplicate: 'Cette leçon existe déjà',
  no_change: 'Rien à changer : aucune leçon approuvée de plus que le livre actuel',
  no_lessons: 'Aucune leçon approuvée à mettre en service',
  not_approved: 'Seules les leçons approuvées entrent dans un livre',
  test_running: 'Un test est déjà en cours : arrêtez-le ou attendez son résultat',
  not_running: 'Aucun test en cours',
  not_proven: 'Le test n’a pas encore prouvé que le nouveau livre vend au moins aussi bien',
  nothing_to_roll_back: 'Pas de livre précédent',
  nothing_new: 'Rien de nouveau : aucune leçon, aucune règle ni aucun mot n’attend le push',
  replaced: 'Cette version d’essai a été remplacée par un autre « Push en test » : rechargez la page',
  already_live: 'Cette version est déjà sur le serveur',
  trial_changed: 'La version d’essai a changé (une de ses leçons a été refusée ou retirée) : refaites « Push en test », testez, puis poussez',
};
/** « wakha » → « saha », never « habibi »: a lesson's words in one line, for the book's version note. */
const wordsNote = (ws: LahjaWord[]) =>
  ws.map((w) => (w.not ? (w.use ? `« ${w.not} » → « ${w.use} »` : `jamais « ${w.not} »`) : `« ${w.use} »`)).join(', ').slice(0, 250) || '—';
const lessonWords = async (ctx: PCtx, id: number): Promise<LahjaWord[]> => {
  const r = (await ctx.t.platform.query('SELECT words FROM platform.lahja WHERE id = $1', [id]))[0];
  return Array.isArray(r?.words) ? (r.words as LahjaWord[]) : [];
};
/** The lessons for every shop changed: the Darija book gets a new version (a failure never undoes the decision). */
async function bookAfter(ctx: PCtx, note: string) {
  await snapshotDarijaLessons(ctx.t.platform, { by: ctx.staff.name || ctx.staff.email, note, now: new Date(ctx.now()) }).catch(() => null);
}
const LAHJA_ERR: Record<string, string> = {
  who: 'Personne connectée inconnue',
  not_found: 'Leçon introuvable',
  not_waiting: 'Cette leçon n’attend plus de décision',
  not_approved: 'Seule une leçon acceptée pour toutes les boutiques peut être retirée',
  no_change: LAHJA_NO_CHANGE,
  duplicate: 'Ces mots sont déjà une leçon pour toutes les boutiques',
};
const lessonErr = (r: { error?: string; problems?: string[] }) =>
  (LESSON_ERR[r.error ?? ''] ?? 'Impossible') + (r.problems?.length ? ` (${r.problems.join(', ')})` : '');

/** Everything a payment's receipt shows. */
async function receiptOf(t: Tenancy, id: number) {
  const r = (
    await t.platform.query(
      `SELECT p.*, s.name AS shop_name, s.slug AS shop_slug, s.owner_name, s.owner_email, s.owner_phone, s.city, pl.name AS plan_name,
              a.email AS acc_email, a.name AS acc_name, a.language AS acc_lang
         FROM platform.payments p JOIN platform.shops s ON s.id = p.shop_id LEFT JOIN platform.plans pl ON pl.id = p.plan_id
         LEFT JOIN platform.accounts a ON a.id = s.owner_account_id WHERE p.id = $1`,
      [id],
    )
  )[0];
  if (!r) throw notFound('Paiement introuvable');
  const set = await platformSettings(t);
  return {
    ...paymentRow(r),
    plan: (r.plan_name as string | null) ?? null,
    language: (r.acc_lang as string | null) ?? 'fr',
    shop: {
      id: num(r.shop_id),
      name: r.shop_name as string,
      slug: r.shop_slug as string,
      ownerName: ((r.acc_name as string | null) || (r.owner_name as string | null)) ?? null,
      ownerEmail: ((r.acc_email as string | null) || (r.owner_email as string | null)) ?? null,
      ownerPhone: (r.owner_phone as string | null) ?? null,
      city: (r.city as string | null) ?? null,
    },
    company: set.company,
  };
}

function paymentRow(r: any) {
  return {
    id: num(r.id),
    receiptNo: (r.receipt_no as string | null) ?? null,
    shopId: num(r.shop_id),
    amount: num(r.amount),
    method: r.method as (typeof PAYMENT_METHODS)[number],
    reference: (r.reference as string | null) ?? null,
    months: num(r.months),
    periodFrom: isoOrNull(r.period_from),
    periodTo: isoOrNull(r.period_to),
    paidAt: isoOrNull(r.paid_at),
    note: (r.note as string | null) ?? null,
    by: (r.by_name as string | null) ?? null,
    voidAt: isoOrNull(r.void_at),
    voidReason: (r.void_reason as string | null) ?? null,
  };
}

function auditRow(r: any) {
  return {
    id: num(r.id),
    at: isoOrNull(r.at),
    staff: (r.staff_name as string | null) ?? null,
    shopId: numOrNull(r.shop_id),
    shop: (r.shop_name as string | null) ?? null,
    action: r.action as string,
    details: (typeof r.details === 'string' ? JSON.parse(r.details) : r.details ?? {}) as Record<string, unknown>,
  };
}

export type PlatformRegistry = typeof PLATFORM_REGISTRY;
export type PlatformProcName = keyof PlatformRegistry;

/** Runs one control-room action for a staff member (role and input checked). */
export async function platformCall(name: string, ctx: PCtx, raw: unknown): Promise<unknown> {
  const p = (PLATFORM_REGISTRY as unknown as Record<string, PProcedure>)[name];
  if (!p) throw notFound(`Action inconnue : ${name}`);
  if (ctx.staff.role !== 'owner' && !p.roles.includes(ctx.staff.role)) throw forbidden('Réservé au propriétaire de Pilotix');
  const big = inputTooBig(raw);
  if (big) throw bad(big);
  const parsed = p.input.safeParse(raw ?? {});
  if (!parsed.success) {
    const iss = parsed.error.issues[0];
    throw bad(`Champ invalide : ${iss.path.join('.') || 'entrée'} (${iss.message})`);
  }
  return p.run(ctx, parsed.data);
}

export { FEATURE_KEYS, toPlan };

/** Pilotix's Meta and TikTok apps as the control room shows them (never their secrets). */
async function socialAppsView(ctx: PCtx) {
  const apps = await socialApps(ctx.t);
  return { ...apps, ready: { meta: appReady(apps, 'meta'), tiktok: appReady(apps, 'tiktok') }, urls: ctx.publicUrl ? socialUrls(ctx.publicUrl) : null, counts: await socialCounts(ctx.t) };
}
