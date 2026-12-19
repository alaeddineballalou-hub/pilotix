import { ACCOUNT_LIMITS, ADMIN_LIMITS, ALL_JOBS, SHOP_PAGES_LIMITS, CONF_TODO, CUSTOM_ID, expandRoles, LANGUAGES, normalizeAccountPhone, PAID_STAFF, passwordProblem, PAY_TASKS, payIsOn, Profile, ROLES, type Role, SQL_FOLLOW_ON_ROAD } from '@pilotix/shared';
import { payManagers } from './paymanagers';
import bcrypt from 'bcryptjs';
import { z } from 'zod';
import { isoDateTime, partial3 } from '../zodkit';
import { Db, isoOrNull, num, numOrNull } from '../db';
import { AppError, bad, Ctx, forbidden, makeSession, notFound, proc } from '../rpc';
import { can, giveCustomRole, personHas, rightsApply, ROLE_FR, sessionWithRights, setPersonTicks } from './rights';
import { idsOrNull, sellersOrNull } from './agencyscope';
import { keepOneClient, needOpenJob, needOpenToReopen, rolesForJob, writeJob } from './agencyjobs';
import { personMail } from './ownerplace';

export const toProfile = (r: any): Profile => ({
  id: num(r.id),
  name: r.name,
  email: r.email,
  phone: r.phone,
  roles: r.roles,
  language: r.language,
  active: r.active,
  lastSeenAt: isoOrNull(r.last_seen_at),
  livreurCompanyId: numOrNull(r.livreur_company_id),
  avatar: r.avatar ?? null,
  referralCode: r.referral_code ?? null,
  canManageUsers: !!r.can_manage_users,
  canAssign: !!r.can_assign,
  canAffect: !!r.can_affect,
  archived: !!r.archived_at,
  agencyId: numOrNull(r.agency_id),
  agencyProducts: idsOrNull(r.agency_products),
  agencySellers: sellersOrNull(r.agency_sellers),
  agencyLead: !!r.agency_lead,
});

/**
 * Team accounts: the administrator, or someone the administrator allowed (a manager, a supervisor). Such a person never
 * touches administrators, nor other people who have this right, nor gives either right: nobody can raise themselves.
 */
async function needUserManager(ctx: Ctx) {
  if (!(await can(ctx, 'x:users'))) throw forbidden();
}
export async function needCanEdit(ctx: Ctx, id: number) {
  await needUserManager(ctx);
  if (ctx.session.isAdmin) return;
  if (id === ctx.session.profile.id) throw forbidden('Changez vos propres informations dans Mon profil');
  const t = (await ctx.db.query('SELECT * FROM profiles WHERE id = $1', [id]))[0];
  if (!t) throw notFound();
  if ((t.roles as string[]).includes('admin') || (await personHas(ctx, toProfile(t), 'x:users'))) throw forbidden('Seul l’administrateur peut modifier ce compte');
}
/**
 * What someone who is not an administrator may give. In a boutique, never a role with more than they have (the owner's
 * rule, 22 Nov 2026): a role they do not have themselves is refused — `had`: the roles the person already has (they keep
 * them).
 */
function needGrantable(ctx: Ctx, b: { roles?: string[]; canManageUsers?: boolean; canAssign?: boolean; canAffect?: boolean }, had: readonly string[] = []) {
  if (ctx.session.isAdmin) return;
  if (b.roles?.includes('admin')) throw forbidden('Seul l’administrateur peut donner le rôle Administrateur');
  if (b.canManageUsers !== undefined || b.canAssign !== undefined || b.canAffect !== undefined) throw forbidden('Seul l’administrateur peut donner ce droit');
  if (!rightsApply(ctx)) return;
  const mine = expandRoles(ctx.session.profile.roles);
  const more = (b.roles ?? []).filter((r) => !had.includes(r) && !mine.includes(r as Role));
  if (more.length) throw forbidden(`Vous ne pouvez donner que les rôles que vous avez vous-même : pas « ${more.map((r) => ROLE_FR[r] ?? r).join(', ')} »`);
}

/**
 * One plan per seller: when this boutique is one of several of its owner, the places of the plan are counted over all
 * of them, each person once (the same e-mail in two boutiques is one place). null: this boutique alone.
 */
async function planSeats(ctx: Ctx, kind: 'users' | 'drivers'): Promise<Set<string> | null> {
  if (!ctx.t || !ctx.shop || (ctx.shop.kind && ctx.shop.kind !== 'store')) return null;
  const { loadShop, sellerSeats, sellerShops } = await import('../platform/shops');
  const s = await loadShop(ctx.t, { id: ctx.shop.id });
  if (!s) return null;
  const shops = await sellerShops(ctx.t, s);
  return shops.length > 1 ? sellerSeats(ctx.t, shops, kind) : null;
}

/** The shop's plan allows N active accounts (a multi-shop server): one more is refused beyond that. */
async function needSeat(ctx: Ctx, email: string | null = null) {
  const max = ctx.shop?.maxUsers;
  if (!max) return;
  const all = await planSeats(ctx, 'users');
  if (all) {
    // already working in another of the seller's boutiques: no new place
    if (email && all.has(email.trim().toLowerCase())) return;
    if (all.size >= max) throw bad(`Votre formule Pilotix permet ${max} comptes actifs pour toutes vos boutiques. Désactivez un compte, ou demandez à Pilotix une formule plus grande.`);
    return;
  }
  // a confirmation agency's agents take no place: the agency brings them
  const n = num((await ctx.db.query(`SELECT count(*)::int AS n FROM profiles WHERE active AND agency_id IS NULL AND email NOT LIKE '%@pilotix.invalid'`))[0]?.n);
  if (n >= max) throw bad(`Votre formule Pilotix permet ${max} comptes actifs. Désactivez un compte, ou demandez à Pilotix une formule plus grande.`);
}

/** The shop's plan allows N active livreurs (a multi-shop server): one more is refused beyond that. */
async function needDriverSeat(ctx: Ctx, exceptId: number | null = null, email: string | null = null) {
  const max = ctx.shop?.maxDrivers;
  if (max === null || max === undefined) return;
  const full = () =>
    bad(
      max === 0
        ? 'Votre formule Pilotix ne comprend pas de livreurs. Demandez à Pilotix une formule plus grande.'
        : `Votre formule Pilotix permet ${max} livreur${max > 1 ? 's' : ''} actif${max > 1 ? 's' : ''}${(all?.size ?? 0) > 0 ? ' pour toutes vos boutiques' : ''}. Désactivez un livreur, ou demandez à Pilotix une formule plus grande.`,
    );
  const all = await planSeats(ctx, 'drivers');
  if (all) {
    if (email && all.has(email.trim().toLowerCase())) return;
    if (all.size >= max) throw full();
    return;
  }
  const n = num(
    (await ctx.db.query(`SELECT count(*)::int AS n FROM profiles WHERE active AND 'livreur' = ANY(roles) AND email NOT LIKE '%@pilotix.invalid' AND ($1::bigint IS NULL OR id <> $1)`, [exceptId]))[0]?.n,
  );
  if (n >= max) throw full();
}

export async function profileById(db: Db, id: number): Promise<Profile | null> {
  const r = (await db.query('SELECT * FROM profiles WHERE id = $1', [id]))[0];
  return r ? toProfile(r) : null;
}

let dummy: Promise<string> | null = null;
const dummyHash = () => (dummy ??= bcrypt.hash('not-a-real-password', 12));

/** Checks email + password; returns the session or throws one generic message. */
export async function login(db: Db, email: string, password: string) {
  const r = (await db.query('SELECT * FROM profiles WHERE email = $1', [email.trim().toLowerCase()]))[0];
  // an unknown email takes as long as a known one (a real hash of the same cost): nobody learns which emails have an account
  const ok = r ? await bcrypt.compare(password, r.password_hash) : await bcrypt.compare(password, await dummyHash());
  if (!r || !ok) throw new AppError('unauthorized', 'Email ou mot de passe incorrect');
  if (!r.active) throw new AppError('unauthorized', 'Votre compte est désactivé');
  await db.query("UPDATE profiles SET last_seen_at = now(), presence = 'online' WHERE id = $1", [r.id]);
  return makeSession(toProfile(r));
}

export const hashPassword = (pw: string) => bcrypt.hash(pw, 12);

/**
 * A team member's phone: required, a mobile (or a number from abroad with its +), and not another person's of this
 * team. Whether it is another Pilotix account's is not said here (any store's admin could test numbers with it): the
 * person's account gets it only when it is free (setAccountPhone), else it is asked at their first login.
 */
async function teamPhone(ctx: Ctx, raw: unknown, who: { id: number | null; email: string }): Promise<string> {
  const p = normalizeAccountPhone(String(raw ?? ''));
  if (!p) throw bad('Téléphone obligatoire : un mobile algérien (05, 06 ou 07) ou un numéro étranger avec son + (ex. +33 6…)');
  const email = who.email.toLowerCase();
  if ((await ctx.db.query('SELECT 1 FROM profiles WHERE phone = $1 AND id IS DISTINCT FROM $2 AND lower(email) <> $3 AND active', [p, who.id, email])).length)
    throw bad('Ce numéro est déjà utilisé par une autre personne de l’équipe');
  return p;
}

/**
 * The password kept for a new team member: the one the admin typed for a new person; someone who already has a Pilotix
 * account keeps their own (and with none yet — Google, an invitation not opened — nothing the admin typed opens it).
 */
async function teamPasswordHash(ctx: Ctx, email: string, password: string): Promise<string> {
  if (ctx.t) {
    const { accountByEmail, accountHash, unusableHash } = await import('../platform/accounts');
    const acc = await accountByEmail(ctx.t, email);
    if (acc) return (await accountHash(ctx.t, acc.id)) ?? unusableHash();
  }
  return hashPassword(password);
}

/** A team member's new e-mail must be nobody's Pilotix account yet. */
async function freshEmail(ctx: Ctx, email: string): Promise<void> {
  if (!ctx.t) return;
  const { accountByEmail } = await import('../platform/accounts');
  if (await accountByEmail(ctx.t, email))
    throw bad('Cette adresse e-mail a déjà un compte Pilotix : ajoutez cette personne avec « Ajouter une personne » (elle garde son propre mot de passe).');
}

/** The pay plans a person's form sends, one for each job. */
export const PlanPicks = z.array(z.object({ task: z.enum(PAY_TASKS), planId: z.number().int().positive() })).max(4);

const NewUser = z.object({
  name: z.string().trim().min(ADMIN_LIMITS.teamNameMin).max(ADMIN_LIMITS.teamNameMax),
  email: z.string().email().max(200),
  /** required (checked by teamPhone, after the rights): one number = one person */
  phone: z.string().trim().max(ACCOUNT_LIMITS.phoneMax).nullable().optional(),
  password: z.string().min(8).max(200),
  roles: z.array(z.enum(ROLES)).min(1).max(20),
  language: z.enum(LANGUAGES).default('fr'),
  livreurCompanyId: z.number().int().positive().nullable().optional(),
  canManageUsers: z.boolean().optional(),
  /** gives orders a company or a livreur in the depot's « À attribuer » (admins always can) */
  canAssign: z.boolean().optional(),
  canAffect: z.boolean().optional(),
  /** in a partner's space (agency, marketer): the sellers this person works for, and the products (null: every seller) */
  sellers: z
    .array(z.object({ store: z.number().int().positive(), products: z.array(z.number().int().positive()).max(2000).nullable() }))
    .max(500)
    .nullable()
    .optional(),
  /** the pay plan of each job ticked (Confirmation, Suivi…): required when the shop has a plan for that job */
  plans: PlanPicks.optional(),
  /** in a boutique: a role made in Utilisateurs › Rôles ('c3'), null: none, left out: as it is */
  customRole: z.string().regex(CUSTOM_ID).nullable().optional(),
  /** in a partner's space (a confirmation or a marketing agency): the person's job (agencyjobs.ts); it sets the roles,
   *  whatever `roles` says — a job of the other kind of agency is refused there */
  job: z.enum(ALL_JOBS).optional(),
});

/**
 * A seller never adds another seller: each seller opens his own Pilotix account, with his boutiques. The « Vendeur »
 * role is never given to anyone new; the people who already have it keep it (and it can be taken away).
 */
function noNewSeller(roles: readonly string[] | undefined, had: readonly string[] = []) {
  if (roles?.includes('vendeur') && !had.includes('vendeur'))
    throw bad('Un vendeur ne peut pas ajouter un autre vendeur : chaque vendeur ouvre son propre compte Pilotix, avec ses boutiques');
}

/**
 * A store never adds a marketer to its own team: a marketer opens his own Pilotix account and works with the store
 * from Partenaires › Marketers. The « Marketeur » role is never given to anyone new in a store; the people who already
 * have it keep it (and it can be taken away). A marketer's own space still gives it to its media buyers.
 */
function noNewMarketer(ctx: Ctx, roles: readonly string[] | undefined, had: readonly string[] = []) {
  const kind = ctx.shop?.kind;
  if (kind === 'agency' || kind === 'marketer') return;
  if (roles?.includes('marketer') && !had.includes('marketer'))
    throw bad('On n’ajoute plus de marketeur dans l’équipe : un marketer ouvre son propre compte Pilotix, puis vous travaillez ensemble dans Partenaires › Marketers');
}

/**
 * The roles of a partner's people: an agency's chief, supervisors and agents; a marketer's chief, its chefs (the
 * pyramid's Directeur, Client managers and Superviseurs lead as Chef d'équipe, the owner's choice 1 of 17 Dec 2026) and
 * its media buyers.
 */
export const PARTNER_ROLES: Record<'agency' | 'marketer', string[]> = { agency: ['admin', 'agent_manager', 'confirmation', 'suivi', 'sav'], marketer: ['admin', 'agent_manager', 'marketer'] };
/** In a partner's space: only its own roles, and the sellers the person works for (checked against its contracts). */
async function agencyFields(ctx: Ctx, b: { roles?: string[]; sellers?: z.infer<typeof NewUser>['sellers'] }) {
  const kind = ctx.shop?.kind;
  if (kind !== 'agency' && kind !== 'marketer') {
    if (b.sellers !== undefined) throw bad('Réservé aux agences de confirmation et aux marketers');
    return undefined;
  }
  if (b.roles?.some((r) => !PARTNER_ROLES[kind].includes(r))) throw bad(kind === 'agency' ? 'Rôle hors d’une agence de confirmation' : 'Rôle hors d’un espace marketer');
  if (b.sellers === undefined) return undefined;
  // loaded here: agencies.ts reads the platform's shops, which need this file
  const { checkSellers } = await import('./agencies');
  return checkSellers(ctx, b.sellers);
}

export const usersProcs = {
  /**
   * « Is this number free? » while a team member's phone is typed (Utilisateurs): invalid, another person of the team,
   * another Pilotix account — or free.
   */
  'users.phoneCheck': proc(null, z.object({ phone: z.string().max(30), id: z.number().int().positive().nullable().optional(), email: z.string().max(200).optional() }), async (ctx, i) => {
    await needUserManager(ctx);
    try {
      const phone = await teamPhone(ctx, i.phone, { id: i.id ?? null, email: i.email ?? '' });
      return { phone, problem: null as null | 'invalid' | 'team' | 'taken' };
    } catch (e: any) {
      const m = String(e?.message ?? '');
      return { phone: null, problem: /équipe/.test(m) ? ('team' as const) : /Pilotix/.test(m) ? ('taken' as const) : ('invalid' as const) };
    }
  }),
  'me.get': proc(null, z.object({}), async (ctx) => {
    const p = await profileById(ctx.db, ctx.session.profile.id);
    if (!p || !p.active) throw new AppError('unauthorized', 'Votre compte est désactivé');
    // with the person's rights in this boutique (Utilisateurs › Rôles): the menu, the tabs and the buttons follow them
    const s = await sessionWithRights(ctx.db, makeSession(p), ctx.shop);
    return { ...s, canPay: s.isAdmin || (await payManagers(ctx.db)).includes(p.id) };
  }),
  'me.language': proc(null, z.object({ language: z.enum(LANGUAGES) }), async (ctx, i) => {
    await ctx.db.query('UPDATE profiles SET language=$2 WHERE id=$1', [ctx.session.profile.id, i.language]);
    return { ok: true };
  }),
  'me.password': proc(null, z.object({ current: z.string().min(1), next: z.string().min(ACCOUNT_LIMITS.passwordMin).max(ACCOUNT_LIMITS.passwordMax) }), async (ctx, i) => {
    const r = (await ctx.db.query('SELECT password_hash FROM profiles WHERE id=$1', [ctx.session.profile.id]))[0];
    if (!r || !(await bcrypt.compare(i.current, r.password_hash))) throw bad('Mot de passe actuel incorrect');
    const weak = passwordProblem(i.next);
    if (weak) throw bad(weak);
    // every other session (another phone, a stolen token) is logged out
    await ctx.db.query('UPDATE profiles SET password_hash=$2, token_version = token_version + 1 WHERE id=$1', [ctx.session.profile.id, await hashPassword(i.next)]);
    return { ok: true };
  }),
  /** What I chose on screen (columns, the column preset in use…), saved with my account. */
  'me.ui': proc(null, z.object({}), async (ctx) => {
    const r = await ctx.db.query('SELECT ui FROM profiles WHERE id=$1', [ctx.session.profile.id]);
    const ui = r[0]?.ui;
    return (ui && typeof ui === 'object' ? ui : typeof ui === 'string' ? JSON.parse(ui) : {}) as Record<string, unknown>;
  }),
  /** Saves one of my screen choices (null removes it). Small values only. */
  'me.setUi': proc(null, z.object({ key: z.string().regex(/^[A-Za-z0-9._-]{1,80}$/), value: z.unknown().optional() }), async (ctx, i) => {
    const me = ctx.session.profile.id;
    if (i.value === null || i.value === undefined) {
      await ctx.db.query('UPDATE profiles SET ui = ui - $2 WHERE id=$1', [me, i.key]);
      return { ok: true };
    }
    const json = JSON.stringify(i.value);
    if (json.length > 20_000) throw bad('Choix trop volumineux');
    const r = await ctx.db.query('SELECT (SELECT count(*) FROM jsonb_object_keys(ui))::int AS n, jsonb_exists(ui, $2) AS has FROM profiles WHERE id=$1', [me, i.key]);
    if ((r[0]?.n ?? 0) >= 300 && !r[0]?.has) throw bad('Trop de choix enregistrés');
    await ctx.db.query('UPDATE profiles SET ui = jsonb_set(ui, ARRAY[$2::text], $3::jsonb, true) WHERE id=$1', [me, i.key, json]);
    return { ok: true };
  }),
  /** My profile: name, phone and picture (the email is the login and never changes). */
  'me.update': proc(null, z.object({ name: z.string().trim().min(ACCOUNT_LIMITS.nameMin).max(ACCOUNT_LIMITS.nameMax), phone: z.string().trim().max(ACCOUNT_LIMITS.phoneMax).nullable().optional(), avatar: z.string().max(400_000).nullable().optional() }), async (ctx, i) => {
    if (i.avatar && !/^data:image\/(png|jpe?g|webp);base64,/.test(i.avatar)) throw bad('Image invalide');
    const me = ctx.session.profile.id;
    // the phone is the account's (one number = one account, proven by a WhatsApp code on a server): it is not changed
    // here on a server; in the preview it can be, but never emptied and never someone else's
    const cur = (await ctx.db.query('SELECT phone, email FROM profiles WHERE id = $1', [me]))[0];
    const phone = ctx.t || !i.phone ? (cur?.phone ?? null) : await teamPhone(ctx, i.phone, { id: me, email: String(cur?.email ?? '') });
    if (i.avatar !== undefined) await ctx.db.query('UPDATE profiles SET name=$2, phone=$3, avatar=$4 WHERE id=$1', [me, i.name, phone, i.avatar]);
    else await ctx.db.query('UPDATE profiles SET name=$2, phone=$3 WHERE id=$1', [me, i.name, phone]);
    return { ok: true };
  }),
  /** Delete my own account (password asked again). The last admin cannot leave. My name, email, phone and picture are erased. */
  'me.delete': proc(null, z.object({ password: z.string().min(1) }), async (ctx, i) => {
    const me = ctx.session.profile.id;
    const r = (await ctx.db.query('SELECT password_hash, roles FROM profiles WHERE id=$1', [me]))[0];
    if (!r || !(await bcrypt.compare(i.password, r.password_hash))) throw bad('Mot de passe incorrect');
    if ((r.roles ?? []).includes('admin')) {
      const n = num((await ctx.db.query("SELECT count(*)::int AS n FROM profiles WHERE active AND 'admin' = ANY(roles) AND id <> $1", [me]))[0]?.n);
      if (!n) throw bad('Vous êtes le seul administrateur : nommez un autre administrateur avant de supprimer votre compte');
    }
    // a livreur cannot leave with parcels or cash in his hands: it would vanish from « Doit verser »
    const open = (
      await ctx.db.query(
        `SELECT count(*) FILTER (WHERE follow_status = ANY($2))::int AS road, count(*) FILTER (WHERE follow_status = 'delivered' AND NOT cashed)::int AS cash
           FROM orders WHERE livreur_id = $1`,
        [me, ['shipped', 'out_for_delivery', 'failed', 'alert', 'in_exchange', 'returning']],
      )
    )[0];
    if (num(open?.road) || num(open?.cash)) throw bad('Vous avez encore des colis ou de l’argent à verser : réglez-les avec le dépôt avant de supprimer votre compte');
    // my phone's check for call recording (modules/callrec.ts) is my phone's state, not work: it leaves with me
    await ctx.db.query('DELETE FROM phone_checks WHERE profile_id = $1', [me]);
    // Anyone who did any work (an order confirmed, a status changed, a payment, a stock move…) keeps their place in
    // that history: the account is emptied (name, email, phone, picture, password) and closed, never deleted, so
    // nobody can erase their own trail. Only an account that never did anything is really removed.
    const cols = await ctx.db.query(
      `SELECT c.table_name AS tb, c.column_name AS col FROM information_schema.columns c
        WHERE c.table_schema = current_schema() AND c.table_name <> 'profiles'
          AND c.column_name IN ('user_id','agent_id','created_by','follow_agent_id','livreur_id','locked_by','assigned_to','updated_by','marketer_id','closed_by','profile_id','manager_id','handled_by')
          AND c.data_type IN ('bigint','integer')`,
    );
    let trail = false;
    for (const c of cols) if (!trail) trail = (await ctx.db.query(`SELECT 1 FROM ${c.tb} WHERE ${c.col} = $1 LIMIT 1`, [me])).length > 0;
    if (trail) {
      const scrap = await hashPassword(globalThis.crypto.randomUUID() + globalThis.crypto.randomUUID());
      await ctx.db.query(
        `UPDATE profiles SET name = 'Compte supprimé', email = 'deleted-' || id || '@pilotix.invalid', phone = NULL, avatar = NULL,
           password_hash = $2, active = false, token_version = token_version + 1 WHERE id = $1`,
        [me, scrap],
      );
      // gone: no salary for a month that starts after today (Paie step 1)
      await (await import('./pay')).markAway(ctx.db, me, false, ctx.now());
      return { ok: true };
    }
    await ctx.db.tx(async (tx) => {
      await tx.query('DELETE FROM referrals WHERE referrer_id=$1', [me]);
      await tx.query('DELETE FROM profiles WHERE id=$1', [me]);
    });
    return { ok: true };
  }),
  /** My referral code, the rules, my invited friends and what I earned (demo: a few sample friends the first time). */
  'me.referrals': proc(null, z.object({}), async (ctx) => {
    const me = ctx.session.profile.id;
    let code = (await ctx.db.query('SELECT referral_code FROM profiles WHERE id=$1', [me]))[0]?.referral_code as string | null;
    if (!code) {
      await ctx.db.query('UPDATE profiles SET referral_code = upper(substr(md5(id::text || email || now()::text), 1, 6)) WHERE id=$1', [me]);
      code = (await ctx.db.query('SELECT referral_code FROM profiles WHERE id=$1', [me]))[0]?.referral_code ?? null;
    }
    const rv = (await ctx.db.query("SELECT value FROM settings WHERE key = 'referral'"))[0]?.value ?? {};
    const rules = { cash: num(rv.cash ?? 2000), months: num(rv.months ?? 1) };
    if (!ctx.server) {
      const seededKey = `referral_demo:${me}`;
      if (!(await ctx.db.query('SELECT 1 FROM settings WHERE key=$1', [seededKey])).length) {
        if (!num((await ctx.db.query('SELECT count(*)::int AS n FROM referrals WHERE referrer_id=$1', [me]))[0]?.n)) {
          const demo: [string, string, string | null, string, boolean, number][] = [
            ['Yasmine B.', 'yasmine.b@example.com', 'Yasmine Shop', 'subscribed', true, 41],
            ['Karim T.', 'karim.t@example.com', 'Tech Oran', 'subscribed', false, 12],
            ['Nesrine A.', 'nesrine.a@example.com', 'Nes Beauty', 'signed_up', false, 6],
            ['Mehdi K.', 'mehdi.k@example.com', null, 'invited', false, 3],
            ['Lina S.', 'lina.s@example.com', null, 'invited', false, 1],
          ];
          for (const [n, em, sh, st, pd, ago] of demo)
            await ctx.db.query(
              `INSERT INTO referrals (referrer_id, friend_name, friend_email, shop_name, status, cash_amount, free_months, paid, created_at, subscribed_at)
               VALUES ($1,$2,$3,$4,$5,$6,$7,$8, now() - ($9 || ' days')::interval, CASE WHEN $5 = 'subscribed' THEN now() - (($9::int - 2) || ' days')::interval END)`,
              [me, n, em, sh, st, st === 'subscribed' ? rules.cash : 0, st === 'subscribed' ? rules.months : 0, pd, String(ago)],
            );
        }
        await ctx.db.query("INSERT INTO settings (key, value) VALUES ($1, 'true') ON CONFLICT (key) DO NOTHING", [seededKey]);
      }
    }
    const friends = (await ctx.db.query('SELECT * FROM referrals WHERE referrer_id=$1 ORDER BY created_at DESC', [me])).map((x: any) => ({
      id: num(x.id),
      name: x.friend_name as string,
      email: (x.friend_email as string | null) ?? null,
      shop: (x.shop_name as string | null) ?? null,
      status: x.status as 'invited' | 'signed_up' | 'subscribed',
      cash: num(x.cash_amount),
      months: num(x.free_months),
      paid: !!x.paid,
      createdAt: isoOrNull(x.created_at)!,
      subscribedAt: isoOrNull(x.subscribed_at),
    }));
    const sub = friends.filter((f) => f.status === 'subscribed');
    const used = Math.round(sub.reduce((s, f) => s + Math.min(f.months, f.subscribedAt ? Math.max(0, (ctx.now() - Date.parse(f.subscribedAt)) / (30 * 86_400_000)) : 0), 0) * 10) / 10;
    return {
      code,
      rules,
      friends,
      totals: {
        invited: friends.length,
        signedUp: friends.filter((f) => f.status !== 'invited').length,
        subscribed: sub.length,
        cashEarned: sub.reduce((s, f) => s + f.cash, 0),
        cashPaid: sub.filter((f) => f.paid).reduce((s, f) => s + f.cash, 0),
        cashPending: sub.filter((f) => !f.paid).reduce((s, f) => s + f.cash, 0),
        months: sub.reduce((s, f) => s + f.months, 0),
        // the free months already gone by (one a month from the friend's subscription), and those left
        monthsUsed: used,
        monthsLeft: Math.max(0, Math.round((sub.reduce((s, f) => s + f.months, 0) - used) * 10) / 10),
      },
      on: rules.months > 0 || rules.cash > 0,
      /** On a server with several stores, Pilotix's own programme answers instead (the store's link, free months). */
      platform: false,
      link: null as string | null,
    };
  }),
  'me.invite': proc(null, z.object({ name: z.string().trim().min(ACCOUNT_LIMITS.nameMin).max(ACCOUNT_LIMITS.nameMax), email: z.string().trim().email().max(120) }), async (ctx, i) => {
    const me = ctx.session.profile.id;
    const em = i.email.toLowerCase();
    if ((await ctx.db.query('SELECT 1 FROM profiles WHERE email=$1', [em])).length) throw bad('Cette personne utilise déjà Pilotix');
    if ((await ctx.db.query('SELECT 1 FROM referrals WHERE referrer_id=$1 AND lower(friend_email)=$2', [me, em])).length) throw bad('Vous avez déjà invité cette personne');
    await ctx.db.query('INSERT INTO referrals (referrer_id, friend_name, friend_email) VALUES ($1,$2,$3)', [me, i.name, em]);
    return { ok: true };
  }),
  /** Admin: what a friend who subscribes brings (cash and free months). */
  'referral.rules': proc([], z.object({ cash: z.number().int().min(0).max(1_000_000), months: z.number().int().min(0).max(SHOP_PAGES_LIMITS.referralMonthsMax) }), async (ctx, i) => {
    await ctx.db.query(
      "INSERT INTO settings (key, value, updated_by) VALUES ('referral', $1, $2) ON CONFLICT (key) DO UPDATE SET value = $1, updated_at = now(), updated_by = $2",
      [JSON.stringify({ cash: i.cash, months: i.months }), ctx.session.profile.id],
    );
    return { ok: true };
  }),
  /** Heartbeat every minute: online / in a call / idle. */
  'me.seen': proc(null, z.object({ presence: z.enum(['online', 'call', 'idle']).default('online') }), async (ctx, i) => {
    await ctx.db.query('UPDATE profiles SET last_seen_at = now(), presence = $2 WHERE id = $1', [ctx.session.profile.id, i.presence]);
    ctx.emit({ type: 'presence', id: ctx.session.profile.id, data: i.presence });
    return { ok: true };
  }),

  /** Everyone sees the team list (names, roles, presence) — needed for agent / livreur pickers. Emails (the logins) and
   *  phone numbers only for the administrator. */
  'users.list': proc(null, z.object({ role: z.enum(ROLES).optional(), activeOnly: z.boolean().default(false), agencies: z.boolean().default(false) }), async (ctx, i) => {
    // the store's own team; a confirmation agency's agents only when asked (« Agences »). An agency's agent sees the
    // people of their own agency only.
    const agency = ctx.session.profile.agencyId ?? null;
    const rows = await ctx.db.query(
      `SELECT *, CASE WHEN last_seen_at > now() - interval '3 minutes' THEN presence ELSE 'offline' END AS live
       FROM profiles WHERE ($1::text IS NULL OR $1 = ANY(roles)) AND (NOT $2 OR active)
        AND CASE WHEN $3::int IS NOT NULL THEN agency_id = $3 WHEN $4 THEN true ELSE agency_id IS NULL END ORDER BY name`,
      [i.role ?? null, i.activeOnly, agency, i.agencies],
    );
    const admin = await can(ctx, 'x:users');
    return rows.map((r: any) => ({ ...toProfile(r), ...(admin ? { email: personMail(String(r.email ?? '')) } : { email: '', phone: null }), presence: r.live as 'online' | 'call' | 'idle' | 'offline' }));
  }),
  'users.create': proc(null, NewUser, async (ctx, b) => {
    await needUserManager(ctx);
    // an agency's job sets the one role the server checks for this person
    if (b.job) b = { ...b, roles: await rolesForJob(ctx, b.job, b.sellers, null, undefined, b.roles) };
    else await needOpenJob(ctx, b.roles);
    // never a password guessed in a few tries (shared/passwords.ts)
    const weak = passwordProblem(b.password);
    if (weak) throw bad(weak);
    needGrantable(ctx, b);
    noNewSeller(b.roles);
    noNewMarketer(ctx, b.roles);
    await needSeat(ctx, b.email);
    if (b.roles.includes('livreur')) await needDriverSeat(ctx, null, b.email);
    // an agency's person: every seller unless the chief chose some
    const sellers = await agencyFields(ctx, b);
    const { payPlansOnSave } = await import('./pay');
    await payPlansOnSave(ctx, { personId: null, roles: b.roles, active: true, plans: b.plans, write: false, job: b.job });
    const phone = await teamPhone(ctx, b.phone, { id: null, email: b.email });
    const hash = await teamPasswordHash(ctx, b.email, b.password);
    try {
      const r = (
        await ctx.db.query(
          'INSERT INTO profiles (name, email, phone, password_hash, roles, language, livreur_company_id, can_manage_users, agency_sellers, can_assign, can_affect, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING *',
          [b.name, b.email.toLowerCase(), phone, hash, b.roles, b.language, b.livreurCompanyId ?? null, !!b.canManageUsers && !b.roles.includes('admin'), sellers ? JSON.stringify(sellers) : null, !!b.canAssign && !b.roles.includes('admin'), !!b.canAffect && !b.roles.includes('admin'), ctx.session.profile.id || null],
        )
      )[0];
      await payPlansOnSave(ctx, { personId: num(r.id), roles: b.roles, active: true, plans: b.plans, write: true, job: b.job });
      // a store: the ticks are the person's own « en plus » of Utilisateurs › Rôles
      if (!b.roles.includes('admin')) await setPersonTicks(ctx, num(r.id), { canManageUsers: b.canManageUsers, canAssign: b.canAssign, canAffect: b.canAffect });
      // An Administrator template records the role name while the administrator keeps full access.
      if (b.customRole) await giveCustomRole(ctx, num(r.id), b.customRole, b.roles);
      if (b.job) await writeJob(ctx, num(r.id), b.job);
      return toProfile(r);
    } catch (e: any) {
      if (String(e?.code) === '23505' || /unique|duplicate/i.test(e?.message)) throw bad('Cet email est déjà utilisé');
      throw e;
    }
  }),
  'users.update': proc(null, partial3(NewUser).extend({ id: z.number().int().positive(), active: z.boolean().optional(), plansFrom: isoDateTime().optional() }), async (ctx, b) => {
    await needCanEdit(ctx, b.id);
    // an agency's job sets the one role the server checks for this person (a Client manager: one client)
    const was = (await ctx.db.query('SELECT agency_sellers, roles, active FROM profiles WHERE id = $1', [b.id]))[0];
    const person = { id: b.id, roles: (was?.roles ?? []) as string[] };
    if (b.job) b = { ...b, roles: await rolesForJob(ctx, b.job, b.sellers, sellersOrNull(was?.agency_sellers), person, b.roles) };
    else if (b.roles !== undefined) await needOpenJob(ctx, b.roles, person);
    // opened again: only with a job still open here
    if (!b.job && b.active === true && was && !was.active) await needOpenToReopen(ctx, b.id, b.roles ?? person.roles);
    const weak = b.password ? passwordProblem(b.password) : null;
    if (weak) throw bad(weak);
    if ((await ctx.db.query('SELECT 1 FROM profiles WHERE id = $1 AND agency_id IS NOT NULL', [b.id])).length)
      throw forbidden('Ce compte appartient à une agence de confirmation (ou à un marketer) : seule elle le gère');
    needGrantable(ctx, b, ((await ctx.db.query('SELECT roles FROM profiles WHERE id = $1', [b.id]))[0]?.roles ?? []) as string[]);
    const sellers = await agencyFields(ctx, b);
    if (!b.job && b.sellers !== undefined && b.roles === undefined)
      await keepOneClient(ctx, b.id, ((await ctx.db.query('SELECT roles FROM profiles WHERE id = $1', [b.id]))[0]?.roles ?? []) as string[], sellers ?? null);
    if (b.id === ctx.session.profile.id && (b.active === false || (b.roles && !b.roles.includes('admin')))) throw forbidden('Vous ne pouvez pas retirer votre propre accès administrateur');
    // an account closed earlier and opened again takes a place of the plan; so does a new livreur
    const before = (await ctx.db.query('SELECT active, roles, archived_at, email FROM profiles WHERE id = $1', [b.id]))[0];
    noNewSeller(b.roles, (before?.roles as string[] | undefined) ?? []);
    noNewMarketer(ctx, b.roles, (before?.roles as string[] | undefined) ?? []);
    if (before?.archived_at && b.active === true) throw bad('Ce compte est archivé : sortez-le d’abord des archives (Management › Archives)');
    if (b.active === true && !before?.active) await needSeat(ctx, before?.email ?? null);
    // another e-mail: never one that already has a Pilotix account (it would take that person's place, and with it their
    // stores): such a person is added with « Ajouter une personne », keeping their own password
    if (b.email && b.email.trim().toLowerCase() !== String(before?.email ?? '').toLowerCase()) await freshEmail(ctx, b.email);
    // a new phone: required form, nobody else's (empty: unchanged)
    const phone = b.phone ? await teamPhone(ctx, b.phone, { id: b.id, email: b.email ?? String((await ctx.db.query('SELECT email FROM profiles WHERE id = $1', [b.id]))[0]?.email ?? '') }) : null;
    const willBeActive = b.active ?? !!before?.active;
    const wasDriver = !!before?.active && (before?.roles as string[] | undefined)?.includes('livreur');
    // money still in his caisse: it would leave every caisse screen — moved to another caisse first
    const staffRoles: readonly string[] = PAID_STAFF;
    const nextRoles = (b.roles ?? (before?.roles as string[] | undefined) ?? []) as string[];
    const keepsCaisse = willBeActive && !nextRoles.includes('admin') && !nextRoles.includes('vendeur') && nextRoles.some((x) => staffRoles.includes(x));
    if (before?.active && !keepsCaisse) {
      const key = `u${b.id}`;
      const left = num(
        (await ctx.db.query(
          `SELECT COALESCE((SELECT sum(net) FROM cash_handovers WHERE cancelled_at IS NULL AND received_into = $1), 0) + COALESCE((SELECT sum(amount) FROM cash_moves WHERE cancelled_at IS NULL AND caisse = $1), 0) AS v`,
          [key],
        ))[0]?.v,
      );
      if (left !== 0) throw bad(`Il reste ${left} DA dans la caisse de cette personne : transférez-les d’abord vers une autre caisse (Caisse › Transférer).`);
    }
    if (willBeActive && (b.roles ?? (before?.roles as string[] | undefined) ?? []).includes('livreur') && !wasDriver) await needDriverSeat(ctx, b.id, before?.email ?? null);
    // a job ticked now (or plans sent by the form): its pay plan
    const { payPlansOnSave } = await import('./pay');
    const payCheck = b.roles !== undefined || b.plans !== undefined;
    if (payCheck) await payPlansOnSave(ctx, { personId: b.id, roles: nextRoles, active: willBeActive, plans: b.plans, write: false, job: b.job });
    let r: any;
    const passwordHash = b.password ? await hashPassword(b.password) : null;
    const save = async (db: Db) => {
      try {
        r = (
          await db.query(
            `UPDATE profiles SET name=COALESCE($2,name), email=COALESCE($3,email), phone=COALESCE($4,phone), password_hash=COALESCE($5,password_hash),
               roles=COALESCE($6,roles), language=COALESCE($7,language), active=COALESCE($8,active), livreur_company_id=COALESCE($9,livreur_company_id),
               can_manage_users = CASE WHEN 'admin' = ANY(COALESCE($6,roles)) THEN false ELSE COALESCE($10,can_manage_users) END,
               can_assign = CASE WHEN 'admin' = ANY(COALESCE($6,roles)) THEN false ELSE COALESCE($11,can_assign) END,
               can_affect = CASE WHEN 'admin' = ANY(COALESCE($6,roles)) THEN false ELSE COALESCE($12,can_affect) END,
               token_version = token_version + CASE WHEN $5::text IS NOT NULL OR $8 = false THEN 1 ELSE 0 END WHERE id=$1 RETURNING *`,
            [b.id, b.name ?? null, b.email?.toLowerCase() ?? null, phone, passwordHash, b.roles ?? null, b.language ?? null, b.active ?? null, b.livreurCompanyId ?? null, b.canManageUsers ?? null, b.canAssign ?? null, b.canAffect ?? null],
          )
        )[0];
      } catch (e: any) {
        if (String(e?.code) === '23505' || /unique|duplicate|déjà utilisé/i.test(e?.message)) throw bad('Cet email est déjà utilisé');
        throw e;
      }
    };
    // turned off with his pay plans stopped from the day chosen (the owner, 11 Dec 2026, his choice 1): in one step with
    // turning him off, so a day already paid refuses both; only those who manage the pay stop someone's plans
    if (b.plansFrom && before?.active && b.active === false && payIsOn(ctx.shop)) {
      await (await import('./paymanagers')).payBoss(ctx);
      await (await import('./pay')).stopAllPlans(ctx, [b.id], Date.parse(b.plansFrom), save);
    } else await save(ctx.db);
    if (!r) throw notFound();
    // turned off or back at work: the time he is away counts no salary (Paie step 1, pay.ts › markAway)
    if (before && !!before.active !== !!r.active) await (await import('./pay')).markAway(ctx.db, b.id, !!r.active, ctx.now());
    if (b.sellers !== undefined) r = (await ctx.db.query('UPDATE profiles SET agency_sellers = $2 WHERE id = $1 RETURNING *', [b.id, sellers ? JSON.stringify(sellers) : null]))[0];
    if (payCheck) await payPlansOnSave(ctx, { personId: b.id, roles: (r.roles ?? []) as string[], active: !!r.active, plans: b.plans, write: true, job: b.job });
    if (!((r.roles ?? []) as string[]).includes('admin')) await setPersonTicks(ctx, b.id, { canManageUsers: b.canManageUsers, canAssign: b.canAssign, canAffect: b.canAffect });
    // a role made in Utilisateurs › Rôles: given, taken back, or gone with the role it starts from
    if (b.customRole !== undefined || b.roles !== undefined) {
      const now = (r.roles ?? []) as string[];
      await giveCustomRole(ctx, b.id, b.customRole, now);
    }
    // an agency's job: the one given, or (roles changed without one) the job the new role reads as
    if (b.job) await writeJob(ctx, b.id, b.job);
    else if (b.roles !== undefined) await writeJob(ctx, b.id, null);
    // no longer working here (closed, or without the role): his work still to do goes back to the team
    if (before?.active) await releaseWork(ctx, b.id, !!r.active, (r.roles ?? []) as Role[], (before.roles ?? []) as Role[]);
    return toProfile(r);
  }),
};

/**
 * A person closed, or without the confirmation / Suivi role any more: the orders still to call and the parcels he
 * followed go back to the queues (else nobody would ever see them — the others only see their own and the free ones).
 */
export async function releaseWork(ctx: Ctx, profileId: number, active: boolean, roles: Role[], had: Role[]) {
  await releaseWorkIn(ctx.db, ctx.session.profile.id, profileId, active, roles, had);
}

/** releaseWork in a shop's database; `me`: who did it (null: Pilotix's team, from the control room). */
export async function releaseWorkIn(db: Db, me: number | null, profileId: number, active: boolean, roles: Role[], had: Role[]) {
  const r = expandRoles(roles);
  const h = expandRoles(had);
  // (only what changed: a manager edited keeps the orders he holds)
  if (h.includes('confirmation') && (!active || !r.includes('confirmation'))) {
    const rows = await db.query(
      `UPDATE orders SET agent_id = NULL, assigned_at = NULL, locked_by = NULL, locked_until = NULL, updated_at = now()
        WHERE agent_id = $1 AND conf_status = ANY($2) AND shipped_at IS NULL RETURNING id`,
      [profileId, CONF_TODO],
    );
    for (const o of rows) await db.query(`INSERT INTO order_events (order_id, user_id, kind, from_value, to_value, note) VALUES ($1, $2, 'note', NULL, 'event', 'Rendue à la file : son agent ne travaille plus ici')`, [o.id, me]);
  }
  if (h.includes('suivi') && (!active || !r.includes('suivi'))) {
    const rows = await db.query(
      `UPDATE orders SET follow_agent_id = NULL, locked_by = CASE WHEN locked_by = $1 THEN NULL ELSE locked_by END,
          locked_until = CASE WHEN locked_by = $1 THEN NULL ELSE locked_until END, updated_at = now()
        WHERE follow_agent_id = $1 AND follow_status IN (${SQL_FOLLOW_ON_ROAD}) RETURNING id`,
      [profileId],
    );
    for (const o of rows) await db.query(`INSERT INTO order_events (order_id, user_id, kind, from_value, to_value, note) VALUES ($1, $2, 'note', NULL, 'event', 'Rendue à la file : son agent de suivi ne travaille plus ici')`, [o.id, me]);
  }
  if (!active) await db.query('UPDATE orders SET locked_by = NULL, locked_until = NULL WHERE locked_by = $1', [profileId]);
}
