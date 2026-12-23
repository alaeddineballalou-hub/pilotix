// Who works on which orders, once a store works with confirmation agencies (and marketers).
// - An agency's agent works inside the store only on the orders the store gives the agency (its products, for its
//   tasks: confirmation, suivi), with the confirmation and suivi screens — nothing else of the store.
// - A marketer partner's person works inside the store only on the ads: the ad sets the store gave them, the products
//   the store gave the marketer — never an order, a customer, the team or the money of the store.
// - The store's own team works on the orders no agency handles; its administrators see every order, its managers too —
//   but their order lists (Commandes › Toutes les commandes, Livré, Annulé) show their team's orders (teamListSql).
// - A partner's own space (its team, prices, sellers, payments) answers only the partner's own actions.
import { isShopManager, isShopOwner } from '@pilotix/shared';
import { AgencySellerWork, normalizePhone, type Role } from '@pilotix/shared';
import { num } from '../db';
import { bad, Ctx, forbidden, hasRole } from '../rpc';
import { getSetting } from '../settings';
import { treeOf, underSql } from './teamtree';

/** A list of ids from the database (bigint[]: numbers or strings), null kept. */
export function idsOrNull(v: unknown): number[] | null {
  if (v === null || v === undefined) return null;
  const a = Array.isArray(v) ? v : String(v).replace(/[{}]/g, '').split(',').filter(Boolean);
  return a.map(Number).filter((x) => Number.isSafeInteger(x) && x > 0);
}
/** An agency person's sellers (jsonb), null kept: every seller. */
export function sellersOrNull(v: unknown): AgencySellerWork[] | null {
  if (v === null || v === undefined) return null;
  const a = typeof v === 'string' ? JSON.parse(v) : v;
  if (!Array.isArray(a)) return null;
  return a
    .map((x: any) => ({ store: Number(x?.store), products: Array.isArray(x?.products) ? x.products.map(Number).filter((n: number) => Number.isSafeInteger(n) && n > 0) : null }))
    .filter((x) => Number.isSafeInteger(x.store) && x.store > 0);
}

/** The agency of this person in this store (null: the store's own team). */
export function agencyOf(ctx: Ctx): number | null {
  const a = ctx.session.profile.agencyId;
  if (a === null || a === undefined) return null;
  const n = Number(a);
  // built into SQL below: only a whole positive number ever goes there
  if (!Number.isSafeInteger(n) || n <= 0) throw forbidden();
  return n;
}

const COL = { conf: 'conf_agency_id', follow: 'follow_agency_id' } as const;
const ROLE = { conf: 'confirmation', follow: 'suivi' } as const;

/**
 * The chief of a confirmation agency (its administrator) or one of its chefs d'équipe, working in a store: for the
 * agency's orders there, like a store's agent manager — sees every one (the free ones too) and gives them to the
 * agency's agents (« Attribuer »). Who leads comes from the person's roles in the agency (agencywork.ts: storeCtx).
 */
export function agencyLead(ctx: Ctx): boolean {
  return agencyOf(ctx) !== null && !!ctx.session.profile.agencyLead && !ctx.session.roles.includes('marketer');
}

/**
 * A plain agent of an agency (not its chief, not a chef d'équipe), in Confirmation: only the orders given to him — by
 * a chief of the agency or the agency's Répartition. Like a store's own agent, he never takes a free one.
 * A chef d'équipe (not the agency's chief): his tree's orders; in Confirmation never the free ones (the owner, 8 Dec
 * 2026), in Suivi (`suivi`: the alerts of the orders he confirms) the free ones too, as before (Suivi is locked).
 */
function agencyMineSql(ctx: Ctx, alias: string, task: 'conf' | 'follow', free = false, suivi = false): string {
  if (agencyLead(ctx)) {
    const team = ctx.session.profile.agencyTeam;
    if (!team) return '';
    const ids = team.filter((x) => Number.isSafeInteger(x) && x > 0);
    const col = `${alias}.${task === 'conf' ? 'agent_id' : 'follow_agent_id'}`;
    // (or in the box of one of its agent managers — the owner, 10 Dec 2026: two assignments)
    const box = `${alias}.${task === 'conf' ? 'conf_manager_id' : 'follow_manager_id'}`;
    if (task === 'conf' && !suivi) return ids.length ? ` AND (${col} IN (${ids.join(',')}) OR ${box} IN (${ids.join(',')}))` : ' AND false';
    // (Suivi read through Confirmation: an alert in the Suivi box of one of its agent managers too)
    const followBox = suivi && task === 'conf' && ids.length ? ` OR ${alias}.follow_manager_id IN (${ids.join(',')})` : '';
    return ` AND (${col} IS NULL${ids.length ? ` OR ${col} IN (${ids.join(',')}) OR ${box} IN (${ids.join(',')})` : ''}${followBox})`;
  }
  const me = Number(ctx.session.profile.id);
  if (!Number.isSafeInteger(me) || me <= 0) throw forbidden();
  return ` AND ${task === 'conf' ? `${alias}.agent_id = ${me}` : followMineSql(ctx, alias, free)}`;
}

/**
 * SQL on an orders row (alias `o`) of the orders an agency's agent may open: its confirmation agents the orders the
 * agency confirms (a plain agent: those given to him), its suivi agents the ones it follows. '' for everyone else
 * (no limit from agencies).
 */
export function agencyRowSql(ctx: Ctx, alias = 'o'): string {
  const a = agencyOf(ctx);
  if (a === null) return '';
  const parts = (['conf', 'follow'] as const)
    .filter((k) => ctx.session.roles.includes(ROLE[k]))
    .map((k) => `(${alias}.${COL[k]} = ${a}${agencyMineSql(ctx, alias, k)})`);
  return parts.length ? `(${parts.join(' OR ')})${productSql(ctx, alias)}` : 'false';
}

/** An agency's agent given some products only (Utilisateurs, in the agency): the orders that came for them. */
function productSql(ctx: Ctx, alias: string): string {
  const p = ctx.session.profile.agencyProducts;
  if (!p) return '';
  // built into SQL: only whole positive numbers go there
  const ids = p.filter((x) => Number.isSafeInteger(x) && x > 0);
  return ids.length ? ` AND ${alias}.route_product_id IN (${ids.join(',')})` : ' AND false';
}

/**
 * SQL of one work queue (confirmation or suivi): an agency's people get its agency's orders (in Confirmation, a plain
 * agent those given to him), the store's own agents the orders no agency handles, managers and administrators every
 * order ('').
 */
export type Queue = 'conf' | 'follow' | 'suivi_conf';
export function queueSql(ctx: Ctx, queue: Queue, alias = 'o', opts: { free?: boolean } = {}): string {
  // Suivi read through the orders one confirms: Confirmation's people, with the free orders' alerts for a chef (as before)
  const suivi = queue === 'suivi_conf';
  const task = suivi ? 'conf' : queue;
  const a = agencyOf(ctx);
  // an agency's people: the agency shares its orders out itself (its chiefs by hand, or its Répartition)
  if (a !== null) return ctx.session.roles.includes(ROLE[task]) ? `${alias}.${COL[task]} = ${a}${agencyMineSql(ctx, alias, task, !!opts.free, suivi)}${productSql(ctx, alias)}` : 'false';
  const who = task === 'conf' ? confSeeSql(ctx, alias, suivi) : followMineSql(ctx, alias, !!opts.free);
  const join = (x: string) => [x, who].filter(Boolean).join(' AND ');
  if (isShopManager(ctx.session)) return who;
  return join(`${alias}.${COL[task]} IS NULL`);
}

/**
 * The queue the Suivi page reads: a suivi agent the alerts given to him, anyone else the alerts of the orders he
 * confirms (an agent manager his team's and the free ones, the owner every one). The menu's Suivi number uses it too.
 */
export const suiviQueue = (ctx: Ctx) => (hasRole(ctx.session, 'suivi') ? ('follow' as const) : ('suivi_conf' as const));

/**
 * An agent manager works an alert himself only when it is given to him (the owner, 10 Dec 2026, « Only his own alerts »:
 * he calls the client, « Relivrer », « Annuler », « Modifier » on it — never the courier's other actions, never someone
 * else's alert): for that alert alone he acts as its suivi agent would. Anyone with one of `roles` (the Suivi; the
 * shop's owner) keeps the old rule. In a store only: an agency's people keep their own rules.
 */
export async function ownAlertCtx(ctx: Ctx, orderId: number, roles: readonly Role[] = ['suivi']): Promise<Ctx> {
  if (hasRole(ctx.session, ...roles)) return ctx;
  if (agencyOf(ctx) !== null || !ctx.session.roles.includes('agent_manager')) throw forbidden('Réservé au suivi');
  const me = Number(ctx.session.profile.id);
  const o = (await ctx.db.query('SELECT follow_agent_id, follow_status, follow_agency_id FROM orders WHERE id = $1', [orderId]))[0];
  if (!o || o.follow_status !== 'alert' || o.follow_agency_id !== null || Number(o.follow_agent_id) !== me)
    throw forbidden('Un agent manager traite seulement les alertes qui lui sont données : donnez-la-vous d’abord (« Assigner un agent »)');
  return { ...ctx, session: { ...ctx.session, roles: [...ctx.session.roles, 'suivi'] } };
}

/**
 * Who sees which orders in Confirmation:
 * - the owner (Vendeur) and the administrators: every order of the shop ('');
 * - a chef d'équipe (agent manager): the orders the administrator gave him and his tree's, never another team's and
 *   never the free ones (the owner, 8 Dec 2026); in Suivi (`suivi`, Suivi is locked) the free ones too, as before;
 * - an agent: only the orders given to him — by his chef or the automatic assignment. He never takes a free order.
 */
export function confSeeSql(ctx: Ctx, alias = 'o', suivi = false): string {
  if (isShopOwner(ctx.session)) return '';
  const me = Number(ctx.session.profile.id);
  // built into SQL: only a whole positive number goes there
  if (!Number.isSafeInteger(me) || me <= 0) throw forbidden();
  // a chef d'équipe: only the orders the administrator gave him and his tree's, never the free ones (the owner, 8 Dec
  // 2026: « admin gives to the chef, the chef gives to his team »)
  // (its agent, or its agent manager's box: an order waiting « à donner » with him or a chef under him — the owner,
  // 10 Dec 2026: two assignments)
  // (Suivi: an alert waiting in his Suivi box, or a chef's under him, too — whoever confirmed it; and an alert given to
  // him to work himself — the owner, 10 Dec 2026: « so he cann assign order to himself »)
  if (ctx.session.roles.includes('agent_manager'))
    return `(${suivi ? `${alias}.agent_id IS NULL OR ${alias}.follow_manager_id = ${me} OR ${alias}.follow_manager_id IN ${underSql(me)} OR ${alias}.follow_agent_id = ${me} OR ` : ''}${alias}.agent_id = ${me} OR ${alias}.agent_id IN ${underSql(me)} OR ${alias}.conf_manager_id = ${me} OR ${alias}.conf_manager_id IN ${underSql(me)})`;
  return `${alias}.agent_id = ${me}`;
}

/**
 * A chef d'équipe's people in Confirmation (himself and everyone under him), in this store's ids; null for whoever
 * is not limited to a tree (the owner, the agency's chief) and for plain agents. He gives orders only inside it.
 */
export async function chefTree(ctx: Ctx): Promise<number[] | null> {
  if (isShopOwner(ctx.session)) return null;
  if (agencyOf(ctx) !== null) {
    if (!agencyLead(ctx)) return null;
    const t = ctx.session.profile.agencyTeam;
    return t ? t.map(Number) : null;
  }
  if (!ctx.session.roles.includes('agent_manager')) return null;
  return treeOf(await getSetting(ctx.db, 'teams'), Number(ctx.session.profile.id));
}

/**
 * A chef d'équipe reaches, by its number, only his tree's orders while they are in Confirmation (not shipped, no
 * Suivi yet): opening, changing the status, holding, editing (the owner, 8 Dec 2026: a chef sees only his tree). An
 * order already on the road follows Suivi's own rules (locked), untouched here.
 */
export async function guardTree(ctx: Ctx, ids: number[], db = ctx.db): Promise<void> {
  const tree = await chefTree(ctx);
  if (!tree || !ids.length) return;
  const out = (await db.query(
    `SELECT ref FROM orders WHERE id = ANY($1::bigint[]) AND shipped_at IS NULL AND follow_status IS NULL
        AND NOT (COALESCE(agent_id = ANY($2::bigint[]), false) OR COALESCE(conf_manager_id = ANY($2::bigint[]), false)) LIMIT 1`,
    [ids, tree],
  ))[0];
  if (out) throw forbidden(`${out.ref} n’est pas à votre équipe`);
}

/** Who takes the free orders (no agent yet) in Confirmation: the owner and an agency's chief, never a chef d'équipe. */
export function takesFree(ctx: Ctx): boolean {
  if (isShopOwner(ctx.session)) return true;
  if (agencyOf(ctx) !== null) return agencyLead(ctx) && !ctx.session.profile.agencyTeam;
  return false;
}

function followMineSql(ctx: Ctx, alias: string, free = false): string {
  if (isShopOwner(ctx.session)) return '';
  const me = Number(ctx.session.profile.id);
  if (!Number.isSafeInteger(me) || me <= 0) throw forbidden();
  const assigned = `${alias}.follow_agent_id`;
  if (ctx.session.roles.includes('agent_manager'))
    return `(${assigned} IS NULL OR ${assigned} = ${me} OR ${assigned} IN ${underSql(me)})`;
  return `(${assigned} = ${me}${free ? ` OR ${assigned} IS NULL` : ''} OR (${alias}.locked_by = ${me} AND ${alias}.locked_until > now()))`;
}

/** Roles that need to open orders across the store. */
const WIDE_WORK = ['depot', 'livreur', 'agent_manager', 'vendeur'];

/** A store's own agent (confirmation, suivi, SAV, or the Community manager — her orders are the ones she typed). */
function storeAgentOnly(ctx: Ctx): boolean {
  const s = ctx.session;
  return !s.isAdmin && agencyOf(ctx) === null && !s.roles.some((r) => WIDE_WORK.includes(r))
    && s.roles.some((r) => r === 'confirmation' || r === 'suivi' || r === 'sav' || r === 'cm');
}

/**
 * SQL on an orders row (alias `o`) of the orders such an agent may open: given to him or handled by him (agent_id),
 * typed by him (created_by), the one he holds now (« Commande suivante », nobody's yet), and the orders of the SAV
 * tickets given to him or made by him. '' for everyone else (no limit).
 */
export function ownRowSql(ctx: Ctx, alias = 'o'): string {
  const s = ctx.session;
  if (!storeAgentOnly(ctx)) return '';
  const me = Number(ctx.session.profile.id);
  // built into SQL: only a whole positive number goes there
  if (!Number.isSafeInteger(me) || me <= 0) throw forbidden();
  return `(${alias}.agent_id = ${me} OR ${alias}.follow_agent_id = ${me} OR ${alias}.created_by = ${me} OR ((${alias}.agent_id IS NULL OR ${s.roles.includes('suivi')}) AND ${alias}.locked_by = ${me} AND ${alias}.locked_until > now()) OR ${alias}.id IN (SELECT c.order_id FROM complaints c WHERE (c.assigned_to = ${me} OR c.created_by = ${me}) AND c.order_id IS NOT NULL))`;
}

/** The orders an agency's agent or a store's confirmation agent may open ('' for everyone else). */
export const rowScopeSql = (ctx: Ctx, alias = 'o') => agencyRowSql(ctx, alias) || ownRowSql(ctx, alias);

/**
 * A store's agent manager in the order lists (Commandes › Toutes les commandes, Livré, Annulé, their numbers and their
 * reports): only his team's orders (the owner's choice, 24 Nov 2026: « only their team ») — the ones he or an agent of
 * his team (Dashboard › Composer les équipes) confirms or follows, and the ones he or one of them typed (a Community
 * manager of his team: the orders of her chats and calls, owner's choice, 25 Nov 2026). He still gives out the free orders in
 * Confirmation and opens any order he is sent to. '' for everyone else: the owner, the administrators and the dépôt keep
 * every order, an agency's people and the store's own agents keep their own rule (rowScopeSql).
 */
export function teamListSql(ctx: Ctx, alias = 'o'): string {
  const s = ctx.session;
  if (s.isAdmin || agencyOf(ctx) !== null || !s.roles.includes('agent_manager') || s.roles.includes('vendeur') || s.roles.includes('depot')) return '';
  const me = Number(s.profile.id);
  // built into SQL: only a whole positive number goes there
  if (!Number.isSafeInteger(me) || me <= 0) throw forbidden();
  const team = underSql(me);
  return `(${alias}.agent_id = ${me} OR ${alias}.follow_agent_id = ${me} OR ${alias}.created_by = ${me} OR ${alias}.agent_id IN ${team} OR ${alias}.follow_agent_id IN ${team} OR ${alias}.created_by IN ${team})`;
}

/** The orders a person's order lists show: each one only his own (rowScopeSql), an agent manager his team's. */
export const listScopeSql = (ctx: Ctx, alias = 'o') => rowScopeSql(ctx, alias) || teamListSql(ctx, alias);

/** `sql` with one more condition (WHERE … AND cond), for queries written with a WHERE already or none. */
export const andSql = (cond: string) => (cond ? ` AND ${cond}` : '');

// ---------------------------------------------------------------- what an agency's agent may call inside a store
type Gate = (ctx: Ctx, input: any) => Promise<void> | void;

const nums = (v: unknown): number[] => (Array.isArray(v) ? v : [v]).filter((x): x is number => typeof x === 'number' && Number.isSafeInteger(x) && x > 0);

const NOT_AGENCY = 'Cette commande n’est pas confiée à votre agence';
const NOT_MINE = 'Cette commande est donnée à un autre agent';
/** a plain confirmation agent of an agency: the order is another agent's, nobody's yet, or not the agency's */
const NOT_GIVEN = 'Cette commande ne vous est pas donnée, ou elle n’est pas confiée à votre agence';
const notOursText = (ctx: Ctx) => (agencyOf(ctx) === null ? NOT_MINE : !agencyLead(ctx) && ctx.session.roles.includes('confirmation') ? NOT_GIVEN : NOT_AGENCY);

/** These orders must all be the agency's, or the store's confirmation agent's own (an unknown id counts as not theirs). */
async function ownOrders(ctx: Ctx, ids: number[]) {
  const want = [...new Set(ids)];
  const scope = rowScopeSql(ctx);
  if (!want.length || !scope) return;
  const n = num((await ctx.db.query(`SELECT count(*)::int AS n FROM orders o WHERE o.id = ANY($1) AND ${scope}`, [want]))[0]?.n);
  if (n !== want.length) throw forbidden(notOursText(ctx));
}

const free: Gate = () => {};
const order =
  (key: string): Gate =>
  (ctx, i) =>
    ownOrders(ctx, nums(i?.[key]));

/** A claim (Réclamations) on one of the agency's orders. */
const claim =
  (key: string): Gate =>
  async (ctx, i) => {
    const ids = nums(i?.[key]);
    if (!ids.length) return;
    if (!rowScopeSql(ctx)) return;
    const rows = await ctx.db.query('SELECT order_id FROM claims WHERE id = ANY($1)', [ids]);
    if (rows.length !== new Set(ids).size || rows.some((r: any) => !r.order_id)) throw forbidden(agencyOf(ctx) !== null ? 'Cette réclamation n’est pas sur une commande de votre agence' : 'Cette réclamation n’est pas sur une de vos commandes');
    await ownOrders(ctx, rows.map((r: any) => num(r.order_id)));
  };

/** A modification request (Suivi › « Modifier ») on one of the agency's parcels (an unknown id counts as not theirs). */
const change =
  (key: string): Gate =>
  async (ctx, i) => {
    const ids = [...new Set(nums(i?.[key]))];
    if (!ids.length || !rowScopeSql(ctx)) return;
    const rows = await ctx.db.query('SELECT order_id FROM parcel_changes WHERE id = ANY($1)', [ids]);
    if (rows.length !== ids.length) throw forbidden(notOursText(ctx));
    await ownOrders(ctx, rows.map((r: any) => num(r.order_id)));
  };

/** The SAV tickets of a store's confirmation agent: on one of his orders, given to him, or made by him ('' for others). */
export function ownTicketSql(ctx: Ctx, alias = 'c'): string {
  const own = ownRowSql(ctx);
  if (!own) return '';
  const me = Number(ctx.session.profile.id);
  return `(${alias}.assigned_to = ${me} OR ${alias}.created_by = ${me} OR ${alias}.order_id IN (SELECT o.id FROM orders o WHERE ${own}))`;
}
const ticket =
  (key: string): Gate =>
  async (ctx, i) => {
    const scope = ownTicketSql(ctx);
    const ids = [...new Set(nums(i?.[key]))];
    if (!scope || !ids.length) return;
    const n = num((await ctx.db.query(`SELECT count(*)::int AS n FROM complaints c WHERE c.id = ANY($1) AND ${scope}`, [ids]))[0]?.n);
    if (n !== ids.length) throw forbidden('Ce ticket SAV est donné à un autre agent');
  };
/** A delivery message (Pilot Automations) about one of the store's confirmation agent's own orders. */
const message =
  (key: string): Gate =>
  async (ctx, i) => {
    const own = ownRowSql(ctx);
    const ids = [...new Set(nums(i?.[key]))];
    if (!own || !ids.length) return;
    const n = num((await ctx.db.query(`SELECT count(*)::int AS n FROM notifications n JOIN orders o ON o.id = n.order_id WHERE n.id = ANY($1) AND ${own}`, [ids]))[0]?.n);
    if (n !== ids.length) throw forbidden(NOT_MINE);
  };
/** Both orders of a swap (the parcel coming back, the order that gets it) are the agency's. */
const swapPair: Gate = (ctx, i) => ownOrders(ctx, [...nums(i?.fromId), ...nums(i?.toId)]);

/**
 * « Attribuer »: the agency's chief and its chefs d'équipe give the agency's orders to one of its own confirmation
 * agents here (Confirmation), or its alerts to one of its own suivi agents (Suivi, the owner, 30 Nov 2026) — one given
 * the products of those orders — or take them back (nobody's). Never to the store's team.
 */
const giveTo =
  (role: 'confirmation' | 'suivi', key: 'agentId' | 'managerId' = 'agentId'): Gate =>
  async (ctx, i) => {
    const what = role === 'suivi' ? { them: 'les alertes', who: 'un agent de suivi' } : { them: 'les commandes', who: 'un agent de confirmation' };
    if (!agencyLead(ctx)) throw forbidden(`Seul le chef de l’agence ou un chef d’équipe donne ${what.them}`);
    const ids = [...new Set(nums(i?.ids))];
    await ownOrders(ctx, ids);
    if (i?.[key] === null || i?.[key] === undefined) return;
    const p = (await ctx.db.query(`SELECT name, agency_products FROM profiles WHERE id = $1 AND active AND agency_id = $2 AND $3 = ANY(roles)`, [i[key], agencyOf(ctx), role]))[0];
    if (!p) throw forbidden(`Cette personne n’est pas ${what.who} de votre agence chez ce vendeur`);
    const products = idsOrNull(p.agency_products);
    if (!products) return;
    const out = (await ctx.db.query('SELECT ref FROM orders WHERE id = ANY($1) AND (route_product_id IS NULL OR NOT (route_product_id = ANY($2))) LIMIT 1', [ids, products]))[0];
    if (out) throw bad(`${p.name} ne travaille pas sur le produit de ${out.ref}`);
  };
const give = giveTo('confirmation');
const giveFollow = giveTo('suivi');
// « Assigner un manager » (the owner, 9–10 Dec 2026): to one of the agency's agent managers here
const giveManager = giveTo('confirmation', 'managerId');
const giveManagerFollow = giveTo('suivi', 'managerId');

/**
 * A customer the agency calls (one of its orders), or one of the store's confirmation agent's own customers. The id and
 * the phone are each checked: the action reads the id first, so a phone of one's own never opens another customer.
 */
const customer: Gate = async (ctx, i) => {
  const scope = rowScopeSql(ctx);
  if (!scope) return;
  const phone = typeof i?.phone === 'string' && i.phone.trim() ? normalizePhone(i.phone) : null;
  const id = i?.id === undefined || i?.id === null ? null : (nums(i.id)[0] ?? 0);
  const text = agencyOf(ctx) !== null ? 'Ce client n’est pas un client de votre agence' : 'Ce client n’est pas un de vos clients';
  if (typeof i?.phone === 'string' && i.phone.trim() && !phone) throw forbidden(text);
  if (id === null && !phone) return;
  if (id !== null && !(await ctx.db.query(`SELECT 1 FROM orders o WHERE o.customer_id = $1 AND ${scope} LIMIT 1`, [id])).length) throw forbidden(text);
  if (phone && !(await ctx.db.query(`SELECT 1 FROM orders o WHERE (o.phone = $1 OR o.customer_id IN (SELECT c.id FROM customers c WHERE c.phone = $1)) AND ${scope} LIMIT 1`, [phone])).length) throw forbidden(text);
};

/** The confirmation and suivi work, and the agent's own account. */
const savRole: Gate = async (ctx) => {
  if (!ctx.session.roles.includes('sav')) throw forbidden('Le SAV n’est pas confié à votre rôle');
};

/** The agency's chief and its chefs d'équipe only (a plain agent never sees the team's numbers). */
const lead: Gate = (ctx) => {
  if (!agencyLead(ctx)) throw forbidden('Réservé au chef de l’agence et à ses chefs d’équipe');
};

export const AGENCY_AGENT_PROCS: Record<string, Gate> = {
  'me.get': free,
  // his own phone's check for call recording (Mon profil › Appels): saved in his agency's space too (callrec.ts)
  'callrec.report': free,
  'callrec.mine': free,
  'me.language': free,
  'me.password': free,
  'me.ui': free,
  'me.setUi': free,
  'me.update': free,
  'me.seen': free,
  'users.list': free,
  // the lists of the filter bars (the agency's own people and products only)
  'filters.options': free,
  'orders.uiMeta': free,
  'orders.lookups': free,
  'orders.formData': free,
  'orders.quote': free,
  'orders.list': free,
  'orders.counts': free,
  'orders.next': free,
  'orders.get': order('id'),
  'orders.events': order('id'),
  'orders.origin': order('id'),
  // « Doublon » window (3 Dec 2026): the client's other orders, read on one of the agency's own orders
  'orders.twins': order('id'),
  'orders.update': order('id'),
  'orders.note': order('id'),
  'orders.logCall': order('id'),
  'orders.setSub': order('id'),
  'orders.setConf': order('ids'),
  'orders.reorderLink': order('id'),
  'orders.customerMessage': order('id'),
  'orders.setFollow': order('ids'),
  // « Attribuer »: the agency's chiefs give its orders to its agents
  'orders.assignAgent': give,
  'orders.assignManager': giveManager,
  // « ↶ Annuler »: the last change of one of the agency's orders
  'orders.lastChange': order('id'),
  'orders.undo': order('id'),
  'orders.undoMany': order('ids'),
  'orders.reasons': order('ids'),
  'orders.lostWhy': order('ids'),
  'orders.swapsOut': order('ids'),
  'orders.companyFees': order('ids'),
  // Terminé › Annulé's « Raisons des annulations » on the agency's own orders (the report keeps to them; no money)
  'orders.cancelReport': free,
  'orders.sync': (ctx, i) => ownOrders(ctx, nums(Array.isArray(i?.actions) ? i.actions.map((a: any) => a?.id) : [])),
  'confirmation.meta': free,
  // (the column presets are the agency's own, never the store's: AGENCY_COL_PRESETS, in the agency's space)
  'confirmation.counts': free,
  'confirmation.list': free,
  // Confirmation › Statistiques (Nouvelles, En cours, Confirmées): the agency's chief and its chefs d'équipe, on the
  // agency's orders and people — one seller, or every seller together (owner's choice, 28 Nov 2026: every view)
  'confirmation.nouvelles': lead,
  'confirmation.enCours': lead,
  'confirmation.enCoursDays': lead,
  // the orders behind its numbers (his mix, 19 Dec 2026): the same people
  'confirmation.enCoursOrders': lead,
  // the red box over En cours (18 Dec 2026): the agency's orders there for more than 36 h, person by person
  'confirmation.old': lead,
  'confirmation.confirmees': lead,
  // the orders behind its numbers (the bubble and the window, 2 Dec 2026): the same people
  'confirmation.confirmeesOrders': lead,
  // « Changer le motif » of a lost order there (2 Dec 2026): the chief and chefs d'équipe, on the agency's orders only
  // (fixLost reads the order through the same scope as the window), never its agents
  'confirmation.lostFix': lead,
  'confirmation.catalog': free,
  // « + Montage » on an order: the shop's montage wilayas and its Montage service, read only (saveMontage stays the shop's)
  'catalog.montage': free,
  'catalog.assigned': free,
  // a product's sales guide during the call (the proc keeps to the agency's products)
  'catalog.guide': free,
  // Produits & stock › Guide de vente: the agency's people read and write the guides of the agency's products (the procs
  // keep to them)
  'catalog.guides': free,
  'catalog.saveGuide': free,
  'catalog.guidePhotoAdd': free,
  'catalog.guidePhoto': free,
  'catalog.guideFacts': free,
  'catalog.translateGuide': free,
  'catalog.guideDraft': free,
  'confirmation.deskOptions': free,
  'confirmation.mine': free,
  'confirmation.banner': free,
  // the best hours to call, over an agent's En cours (23 Dec 2026): from the calls on the agency's orders only
  'confirmation.callHours': free,
  'confirmation.gridFee': order('id'),
  'confirmation.release': order('id'),
  // « Envoyer des photos »: the catalogue's photos (its products only), the page for one of its orders
  'confirmation.photoThumbs': free,
  // the small pictures of the cart's lines and « Ajouter un produit » (the proc keeps to the agency's products)
  'confirmation.thumbs': free,
  'confirmation.photoShare': order('orderId'),
  'confirmation.setTry': order('ids'),
  'confirmation.block': order('ids'),
  'customers.history': customer,
  // the Pilotix extension's card on WhatsApp Web: it shows only the agency's customers itself (others: as a new number)
  'customers.waCard': free,
  'customers.setBlacklist': customer,
  'delivery.stopdesks': free,
  // the logo name of each delivery company (its badge's own icon): no order, no customer, no key in it
  'delivery.icons': free,
  'sav.list': savRole,
  'sav.kpis': savRole,
  'sav.get': savRole,
  'sav.orderNote': savRole,
  'sav.catalog': savRole,
  'sav.create': savRole,
  'sav.update': savRole,
  'sav.exchange': savRole,
  'sav.settle': savRole,
  'sav.rate': savRole,
  'sav.findOrder': savRole,
  'sav.orderInfo': savRole,
  'suivi.counts': free,
  'suivi.statsOn': free,
  'suivi.stats': lead,
  // each Suivi tab's own statistics (1 Dec 2026): everyone sees his own numbers, the chiefs their agency's
  'suivi.tabStats': free,
  'suivi.list': free,
  'suivi.treat': order('id'),
  'suivi.callResult': order('id'),
  'suivi.customerMessage': order('id'),
  'suivi.unassign': order('id'),
  // Suivi › « Assigner un agent »: the agency's chiefs give its alerts to its suivi agents (its list: its own people)
  'suivi.giveTo': lead,
  'suivi.assign': giveFollow,
  'suivi.assignManager': giveManagerFollow,
  'suivi.act': order('id'),
  'suivi.reorder': order('id'),
  'suivi.reorderInfo': order('id'),
  'suivi.reorderFault': order('id'),
  'suivi.reorderCatalog': free,
  'suivi.resolve': order('id'),
  'suivi.stuckDone': order('id'),
  'suivi.motifs': free,
  'suivi.motifStats': free,
  'suivi.claimsLate': free,
  'suivi.next': free,
  'suivi.release': order('id'),
  // Swap: a parcel coming back given to another of the agency's orders
  'suivi.swapCandidates': order('fromId'),
  // a tracking number, not an order: the action itself looks for it among the person's own parcels (queueSql), and its
  // orders to swap with are the agency's own (swapCandidates)
  'suivi.zrSwapCard': free,
  // the lines of ZR's « Swaps » list: tracking numbers too, looked for among the person's own parcels (queueSql)
  'suivi.zrSwapRows': free,
  // the bubble's « Relire chez ZR », and a swap just made in ZR's « Swaps » put on its new order at once — paid to who
  // made it (catchSwapSeen): one of the agency's parcels read again from its company
  'delivery.syncOne': order('orderId'),
  'suivi.swap': swapPair,
  'suivi.swapTarget': order('id'),
  'suivi.unswap': order('id'),
  // Réclamations with the delivery companies, on the agency's orders
  'suivi.contacts': free,
  'suivi.findOrders': free,
  'suivi.claims': free,
  'suivi.claimCreate': order('orderId'),
  'suivi.claimPush': claim('id'),
  'suivi.claimCategories': free,
  'suivi.claimRemind': claim('id'),
  'suivi.claimSync': claim('id'),
  'suivi.claimUpdate': claim('id'),
  'parcel.info': order('orderId'),
  'parcel.changeSync': order('orderId'),
  // Suivi › an opened alert's « Modifier » (address, home ↔ bureau, price, phone, « Mauvaise quantité »), on the agency's
  // parcels: the same as the store's admin (the owner, 1 Dec 2026: « same as admin »); the actions keep their roles
  'parcel.change': order('orderId'),
  'parcel.wrongQty': order('orderId'),
  'parcel.changeCancel': change('id'),
  // the problems report (modules/faults.ts): each one sees what his place lets him see (the procedure decides)
  'faults.summary': free,
  'faults.forOrders': order('ids'),
  'faults.mine': free,
  'faults.contest': free,
  'faults.order': async (ctx, i) => {
    await order('orderId')(ctx, i);
    await ticket('ticketId')(ctx, i);
  },
  'faults.report': async (ctx, i) => {
    await order('orderId')(ctx, i);
    await ticket('ticketId')(ctx, i);
  },
};

/**
 * What a store's own confirmation agent opens or changes by its id (orders, customers, claims, SAV tickets, delivery
 * messages): only his own (ownRowSql). The lists keep to them too (orders, customers, search, SAV, messages).
 */
const OWN_AGENT_GATES: Record<string, Gate> = {
  'orders.get': order('id'),
  'orders.events': order('id'),
  'orders.origin': order('id'),
  'orders.update': order('id'),
  'orders.note': order('id'),
  'orders.logCall': order('id'),
  'orders.setConf': order('ids'),
  'orders.reasons': order('ids'),
  'orders.lostWhy': order('ids'),
  'orders.swapsOut': order('ids'),
  'orders.companyFees': order('ids'),
  'orders.duplicate': order('ids'),
  'orders.confirmCheck': order('id'),
  'orders.lastChange': order('id'),
  'orders.undo': order('id'),
  'orders.undoMany': order('ids'),
  'orders.sync': (ctx, i) => ownOrders(ctx, nums(Array.isArray(i?.actions) ? i.actions.map((a: any) => a?.id) : [])),
  'orders.assignAgent': order('ids'),
  'orders.assignCompany': order('ids'),
  'confirmation.gridFee': order('id'),
  'confirmation.setTry': order('ids'),
  'confirmation.block': order('ids'),
  'confirmation.hold': order('id'),
  'customers.history': customer,
  'customers.setBlacklist': customer,
  'parcel.info': order('orderId'),
  'parcel.changeSync': order('orderId'),
  // « Mauvaise quantité »: only on his own parcels (the server decides, not the hidden button)
  'parcel.wrongQty': order('orderId'),
  'suivi.act': order('id'),
  'suivi.reorder': order('id'),
  'suivi.reorderInfo': order('id'),
  'suivi.reorderFault': order('id'),
  'suivi.reorderCatalog': free,
  'suivi.treat': order('id'),
  'suivi.callResult': order('id'),
  'suivi.customerMessage': order('id'),
  'suivi.unassign': order('id'),
  'suivi.resolve': order('id'),
  'suivi.stuckDone': order('id'),
  'suivi.claimCreate': order('orderId'),
  'suivi.claimPush': claim('id'),
  'suivi.claimRemind': claim('id'),
  'suivi.claimSync': claim('id'),
  'suivi.claimUpdate': claim('id'),
  'sav.create': order('orderId'),
  'sav.orderInfo': order('orderId'),
  'sav.get': ticket('id'),
  'sav.update': ticket('id'),
  'sav.exchange': ticket('id'),
  'sav.settle': ticket('id'),
  'sav.rate': ticket('id'),
  'notify.markSent': message('id'),
  'notify.sendNow': message('id'),
  'notify.skip': message('id'),
};

/**
 * The work on a seller's orders, asked from the agency's own space (with the seller chosen at the top of the page):
 * it runs inside that store (agencywork.ts). The person's own account stays in the agency.
 */
export const SELLER_PROCS = new Set(Object.keys(AGENCY_AGENT_PROCS).filter((n) => !n.startsWith('me.')));

/**
 * A marketer partner's person inside a store: the ads of the ad sets the store gave them (Publicité, Marketer), the
 * products the store gave the marketer (ads.ts checks them), and their own account.
 */
export const MARKETER_AGENT_PROCS: Record<string, Gate> = {
  'me.get': free,
  'me.language': free,
  'me.password': free,
  'me.ui': free,
  'me.setUi': free,
  'me.update': free,
  'me.seen': free,
  'inbox.list': free,
  'inbox.read': free,
  'inbox.readAll': free,
  'ads.overview': free,
  'ads.months': free,
  'ads.closeMonth': free,
  'ads.adset': free,
  'ads.productAds': free,
  'ads.chart': free,
  'ads.productOrders': free,
  'ads.link': free,
  'ads.sync': free,
  // Pilot Ads: their ad sets' buttons, Pilote auto's suggestions, their launches (adsmgr.ts / adslaunch.ts check the scope)
  'ads.ctl.state': free,
  'ads.ctl.act': free,
  'ads.ctl.actions': free,
  'ads.ctl.undo': free,
  'ads.pilot.state': free,
  'ads.pilot.decide': free,
  'ads.report.where': free,
  'ads.aud.list': free,
  'ads.launch.options': free,
  'ads.launch.copy': free,
  'ads.launch.save': free,
  'ads.launch.list': free,
  'ads.launch.get': free,
  'ads.launch.check': free,
  'ads.launch.go': free,
  'ads.launch.remove': free,
  'ads.media.list': free,
  'ads.media.photo': free,
  // « Photo du produit »: a product they are given only (adslaunch.ts checks it)
  'ads.media.productPhoto': free,
  'ads.media.videoStart': free,
  'ads.media.videoDone': free,
  // the Pilotix extension in Ads Manager: the numbers of their own ads (adsext.ts keeps to their ad sets)
  'ads.extNumbers': free,
  'mk.overview': free,
  'mk.adset': free,
};
/** The work on a seller's ads, asked from the marketer's own space: it runs inside that store (agencywork.ts). */
export const MARKETER_SELLER_PROCS = new Set(Object.keys(MARKETER_AGENT_PROCS).filter((n) => !n.startsWith('me.')));
/** The actions a partner's space runs inside its sellers' stores. */
export const sellerProcsOf = (kind: 'agency' | 'marketer') => (kind === 'marketer' ? MARKETER_SELLER_PROCS : SELLER_PROCS);

const MANAGEMENT_PROCS = new Set(['management.plans', 'management.rolePlans', 'management.netProfit', 'management.chargeAdd', 'management.chargeDelete', 'management.planSave', 'management.planPreview', 'management.planClone', 'management.planAssign', 'management.planArchive', 'management.planDelete', 'management.bonuses', 'management.bonusSave', 'management.bonusClone', 'management.bonusDelete', 'management.bonusAssign', 'management.bonusRespond', 'management.bonusOfferAgent', 'management.billingTargets', 'management.billingPropose', 'management.payroll', 'management.payrollClose', 'management.agentScores']);

/** A marketing agency's « Paie et tarifs » (the owner's choices « 1 and two », 17 Dec 2026): its plans and its profit. */
const MARKETER_MANAGEMENT = new Set(['management.plans', 'management.rolePlans', 'management.netProfit', 'management.chargeAdd', 'management.chargeDelete', 'management.planSave', 'management.planPreview', 'management.planClone', 'management.planArchive', 'management.planDelete']);

const AGENCY_INBOX = new Set(['inbox.list', 'inbox.read', 'inbox.readAll', 'inbox.run', 'push.key', 'push.subscribe', 'push.unsubscribe', 'push.test']);
/** What a partner's own space answers (its own team and account; the rest are the agency.* actions). */
const AGENCY_SPACE = new Set(['me.get', 'me.language', 'me.password', 'me.ui', 'me.setUi', 'me.update', 'me.seen', 'me.delete', 'management.myBonuses', 'users.list', 'users.create', 'users.update', 'users.phoneCheck', 'admin.users.resetPassword', 'boutiques.list', 'boutiques.slugCheck', 'boutiques.save', 'boutiques.logo']);
/**
 * A confirmation agency's own column presets (owner's choice, 25 Nov 2026): kept in the agency's space, whatever seller
 * is picked at the top of the page (« Tous les vendeurs » too). Its chief and its chefs d'équipe save them and put one in
 * use for the agency's team (confirmation.ts: presetLead); a seller's own team never sees them, and the agency's people
 * never see the seller's.
 */
const AGENCY_COL_PRESETS = new Set(['confirmation.colPresets', 'confirmation.addColPreset', 'confirmation.deleteColPreset', 'confirmation.colActive', 'confirmation.setColActive']);

/**
 * Checked before every action: a partner's space (agency, marketer) runs only its own actions; an agency's agent inside
 * a store only the confirmation and suivi work on the agency's orders, a marketer's person only the ads of their ad
 * sets; agency.* never runs in a store, partners.* never in a partner's space.
 */
export async function agencyGate(name: string, ctx: Ctx, input: unknown): Promise<void> {
  const kind = ctx.shop?.kind;
  if (kind === 'agency' || kind === 'marketer') {
    if (kind === 'agency' && AGENCY_INBOX.has(name)) return;
    if (name.startsWith('agency.') || AGENCY_SPACE.has(name)) return;
    // Only these plan actions belong to the agency itself; role checks still run before this gate.
    if (kind === 'agency' && MANAGEMENT_PROCS.has(name)) return;
    // an agency pays its people with the agent pay (Facturation › Paie, « Mes gains »); a marketing agency too, on their
    // ad sets (Paie et tarifs, « Mes gains »: pay.ts, mkpay.ts)
    if (name.startsWith('pay.')) return;
    if (kind === 'marketer' && MARKETER_MANAGEMENT.has(name)) return;
    if (kind === 'agency' && AGENCY_COL_PRESETS.has(name)) return;
    // team levels: each person's boss and the people under a chef (teamtree.ts checks who may) — a marketing agency's
    // pyramid too (the owner's choice 1, 17 Dec 2026)
    if (name === 'teams.of' || name === 'teams.place') return;
    // a chef d'équipe's own split, « Affectation de mon équipe » (assign.ts): the agency's tree and settings, kept in its
    // space — its Affectation reads them there (assign.ts › agencyPlan). Refused here before: the owner's picture of Moh's
    // Confirmation › Réglages, 10 Dec 2026, « Pas dans l'espace d'une agence »
    if (kind === 'agency' && (name === 'assign.chef.get' || name === 'assign.chef.set')) return;
    // call recording, step 1 (11 Dec 2026): the agency's own people check their phones there, its chief and chefs see
    // their team's phones (callrec.ts keeps each to the people he may see)
    if (kind === 'agency' && name.startsWith('callrec.')) return;
    if (sellerProcsOf(kind).has(name)) throw bad('Choisissez un vendeur en haut de la page');
    throw forbidden(kind === 'agency' ? 'Pas dans l’espace d’une agence' : 'Pas dans l’espace d’un marketer');
  }
  if (name.startsWith('agency.')) throw forbidden('Réservé aux agences de confirmation et aux marketers');
  if (agencyOf(ctx) === null) {
    // the store's own confirmation agent: only his orders, customers, tickets and messages
    if (storeAgentOnly(ctx)) await OWN_AGENT_GATES[name]?.(ctx, input);
    return;
  }
  // a marketer partner's person has the marketer role only (an agency's agents never have it)
  const g = (ctx.session.roles.includes('marketer') ? MARKETER_AGENT_PROCS : AGENCY_AGENT_PROCS)[name];
  if (!g) throw forbidden('Réservé à l’équipe de la boutique');
  await g(ctx, input);
}
