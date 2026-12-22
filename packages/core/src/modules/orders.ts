import { CONF_MANAGERS, orderDiscount, DELIVERY_TEAM, isLivreurOnly, isShopManager, isShopOwner, ORDER_LIMITS, ORDER_STAFF, ORDER_TEAM, PARCEL_TEAM, type SwapOut } from '@pilotix/shared';
import {
  API_COURIER_KINDS,
  canSetConf,
  canSetFollow,
  CHAT_ORDER_CHANNEL,
  CM_CHANNELS,
  cmOnly,
  CONF_CONFIRMED,
  CONF_DONE_BAD,
  CONF_MOVES,
  CONF_STATUSES,
  LOST_TYPES,
  WHY_MIN_WORDS,
  whyOk,
  CONF_NEEDS_WHY,
  CONF_TODO,
  ConfStatus,
  isAbandonedCheckout,
  isLookupCode,
  cameOf,
  FOLLOW_FINAL,
  FOLLOW_LOCKED,
  FOLLOW_MOVES,
  FOLLOW_STATUSES,
  FollowStatus,
  messageTry,
  normalizePhone,
  Order,
  OrderCame,
  OrderEvent,
  OrderItem,
  OrderPay,
  OrigLine,
  origOf,
  upsellOf,
  Page,
  SALES_CHANNELS,
  slotStartOf,
  swapWayOf,
  WILAYAS, FOLLOW_DELIVERED, FOLLOW_TO_PREPARE, SQL_CONF_CONFIRMED, SQL_CONF_DONE_BAD, SQL_FOLLOW_BACK, SQL_FOLLOW_ON_ROAD, SQL_FOLLOW_TO_PREPARE, SQL_CONF_OPEN_FOLLOW,
} from '@pilotix/shared';
import { officialCommune } from './coverage';
import { setCommuneCode } from './communelinks';
import { z } from 'zod';
import { anyUuid, partial3 } from '../zodkit';
import { Db, iso, isoOrNull, num, numOrNull, Where } from '../db';
import { CLIENT_FACT_COLS, ClientScore, orderIdsByScore, recordRiskConfirms, scoresOf } from './clientscore';
import { bad, Ctx, forbidden, hasRole, notFound, proc } from '../rpc';
import { needRight } from './rights';
import { clientFee, getSetting } from '../settings';
import { feeRowOf, feeWilayaSql, withNewWilayas } from '../newwilayas';
import { getPrefs } from './prefs';
import { channelGuard, guardNote, type GuardMode } from './guard';
import { activeDuplicate, activeDuplicateSql, duplicateMessage, notKeptBothSql, precedingDuplicate } from './orderduplicates';
import { assignNow, getAssign } from './assign';
import { boxAtLock, boxesFor, confLocked, fixesLocked, managerPicks, managerTeam } from './ordermanagers';
import { tellAgencyOrderStatus, tellDelegated } from './agencybell';
import { type FollowMove, tellFollow, tellGiven, tellTaken } from './inbox';
import { notifyContext, onConfChange, onFollowChange, onOrderCreated, sendInPreview } from './notify';
import { landingCounts, landingSettings, onLandingConf, onLandingFollow, queueChatEvent, queueChatPurchase } from './landingquery';
import { rdvMenuCount } from './rdv';
import { leadsMenuCounts } from './pipeline';
import { lowStockCount, RESERVED } from './stockquery';
import { type Queue, agencyLead, agencyOf, agencyRowSql, chefTree, guardTree, takesFree, andSql, listScopeSql, ownRowSql, queueSql, rowScopeSql, suiviQueue } from './agencyscope';
import { nothingBackSql, settleTickets } from './tickets';
import { addDepotAlert, alertsDepot, DepotChange, itemsText, mayHaveLabel } from './depotalerts';
import { blockerText, checkLines, checkOrder, deliverCheck } from './confirmcheck';
import { releaseNoStock } from './nostock';
import { parcelContentOf } from './parcelcontent';
import { checkPromo, normCode, PROMO_REASON, takePromo } from './promo';
import { applyTrust, lookAlikeNote, lookAlikeOf } from './trust';
import { companyLock, pilotMayRun, pilotPick, setPick, type Pick } from './pilot';
import { apiFees, courierFeesOf, declaredKg, feesByApi, knownKg, parcelWeightOf, ruleFee, swapAtSql, swapFeeSql, weightRuleOf, weightRuleSet, wholeKg } from './courierfees';
import { assignedProductIds, seesPurchaseCosts } from './productscope';
import { followConfSide, LANDING_CAME, newOrderWork } from './routing';
import { checkMontageLines, MONTAGE_SKU, montageProductId, readMontage, shopMontageWilayas } from './montage';
import { daysAgo, isLookup, LIST_DAYS, phoneHiddenFor, recentSql, seesEverything } from './oldphones';
import { cancelDaySql, confChangedHintSql, confDaySql, deliveryDoneSql, deliveryOutcomeSql, followChangedHintSql } from './statusday';
import { AUTO_NO_ANSWER, lostKind, teamNote } from './leadkind';

export const STOPDESK_NOTE = '🏬 Ce client a refusé 2 colis : livraison au bureau (stop-desk) uniquement. Proposez-lui le stop-desk le plus proche.';

// ---------------------------------------------------------------- reading
/**
 * `d` is a twin of `o` (« Doublon ») — besides the same phone and a status still alive: still active, or not yet at the
 * depot and made in the 15 days before; never a pair the agent kept (« Garder les deux »).
 */
const TWIN_SQL = `((${activeDuplicateSql('d')}) OR ((d.follow_status IS NULL OR d.follow_status IN (${SQL_FOLLOW_TO_PREPARE})) AND d.created_at > o.created_at - interval '15 days'))
          AND ${notKeptBothSql('d', 'o.id')}`;
const TWIN_STATUSES = `'{to_check,new,no_answer,busy,callback,postponed,confirmed,no_stock}'`;
/** a twin still being confirmed: « C'est un doublon » turns it into « Doublon » */
const DUP_PENDING = ['to_check', 'new', 'no_answer', 'busy', 'callback', 'postponed'];

/** The other orders of the same client shown in the « Doublon » window (the same rule as the badge). */
export async function twinsOf(db: Db, oid: number): Promise<{ id: number; ref: string; conf_status: string }[]> {
  return (await db.query(
    `SELECT d.id, d.ref, d.conf_status FROM orders o JOIN sales d ON d.phone = o.phone AND d.id <> o.id
      WHERE o.id = $1 AND d.conf_status = ANY(${TWIN_STATUSES}) AND ${TWIN_SQL} ORDER BY d.id`,
    [oid],
  )).map((r: any) => ({ id: num(r.id), ref: String(r.ref), conf_status: String(r.conf_status) }));
}

const ORDER_COLS = `o.*,
  GREATEST(o.last_call_at, (SELECT e.at FROM order_events e
    WHERE e.order_id = o.id AND e.kind = 'call' ORDER BY e.at DESC LIMIT 1)) AS last_recorded_call_at,
  (SELECT coalesce(json_agg(json_build_object('id', i.id, 'productId', i.product_id, 'variantId', i.variant_id, 'name', i.name,
     'variantTitle', i.variant_title, 'qty', i.qty, 'unitPrice', i.unit_price, 'purchasePrice', i.purchase_price, 'isUpsell', i.is_upsell, 'forProductId', i.for_product_id) ORDER BY i.id), '[]')
   FROM order_items i WHERE i.order_id = o.id) AS items_json,
  ag.name AS agent_name, fa.name AS follow_agent_name,
  (SELECT pm.name FROM profiles pm WHERE pm.id = o.conf_manager_id) AS conf_manager_name,
  (SELECT pm.name FROM profiles pm WHERE pm.id = o.follow_manager_id) AS follow_manager_name, co.name AS company_name, co.kind AS company_kind, lv.name AS livreur_name, cr.name AS creator_name,
  CASE WHEN o.is_exchange THEN COALESCE((SELECT k.ref FROM complaints k WHERE k.id = o.sav_ticket_id), (SELECT k.ref FROM complaints k WHERE k.exchange_order_id = o.id ORDER BY k.id DESC LIMIT 1)) END AS sav_ref,
  CASE WHEN o.is_exchange THEN NOT ${nothingBackSql('o')} END AS sav_back,
  c.blacklisted AS c_blacklisted, c.delivered AS c_delivered, c.returned AS c_returned, c.stopdesk_only AS c_stopdesk, c.refusals AS c_refusals,
  (SELECT lk.phone FROM customers lk WHERE lk.id = o.looks_like_customer_id) AS looks_like_phone,
  CASE WHEN o.utm->>'ad_id' IS NOT NULL THEN (SELECT ad.name FROM ads ad WHERE ad.id = o.utm->>'ad_id') END AS ad_name,
  EXISTS (SELECT 1 FROM sales d WHERE d.phone = o.phone AND d.id <> o.id AND d.conf_status = ANY(${TWIN_STATUSES})
          AND ${TWIN_SQL}) AS possible_dup,
  CASE WHEN o.locked_until > now() THEN o.locked_by END AS lock_id,
  CASE WHEN o.locked_until > now() THEN (SELECT lp.name FROM profiles lp WHERE lp.id = o.locked_by) END AS lock_name`;

const ORDER_FROM = `FROM orders o
  JOIN customers c ON c.id = o.customer_id
  LEFT JOIN profiles ag ON ag.id = o.agent_id
  LEFT JOIN profiles fa ON fa.id = o.follow_agent_id
  LEFT JOIN profiles lv ON lv.id = o.livreur_id
  LEFT JOIN profiles cr ON cr.id = o.created_by
  LEFT JOIN delivery_companies co ON co.id = o.company_id`;

export function toOrder(r: any): Order {
  const items = typeof r.items_json === 'string' ? JSON.parse(r.items_json) : r.items_json ?? [];
  return {
    id: num(r.id),
    ref: r.ref,
    createdAt: iso(r.created_at),
    createdBy: numOrNull(r.created_by),
    customerId: num(r.customer_id),
    customerName: r.customer_name,
    phone: r.phone,
    phone2: r.phone2,
    wilayaId: num(r.wilaya_id),
    commune: r.commune,
    address: r.address,
    isStopdesk: r.is_stopdesk,
    stopdeskId: numOrNull(r.stopdesk_id),
    channel: r.channel,
    source: r.source,
    utm: r.utm,
    landingId: numOrNull(r.landing_id),
    came: cameOf({ came: r.came, channel: r.channel, source: r.source, isExchange: !!r.is_exchange, landingId: numOrNull(r.landing_id) }),
    creatorName: r.creator_name ?? null,
    confStatus: r.conf_status,
    agentId: numOrNull(r.agent_id),
    attempts: num(r.attempts),
    nextCallAt: isoOrNull(r.next_call_at),
    confirmedAt: isoOrNull(r.confirmed_at),
    followStatus: r.follow_status,
    followAgentId: numOrNull(r.follow_agent_id),
    companyId: numOrNull(r.company_id),
    warehouseId: numOrNull(r.warehouse_id),
    livreurId: numOrNull(r.livreur_id),
    tracking: r.tracking,
    ownTracking: r.own_tracking,
    extStatus: r.ext_status,
    extSwapOk: typeof r.ext_swap_ok === 'boolean' ? r.ext_swap_ok : null,
    deliveryAttempts: num(r.delivery_attempts),
    subtotal: num(r.subtotal),
    deliveryFee: num(r.delivery_fee),
    discount: num(r.discount),
    promoCode: (r.promo_code as string | null) ?? null,
    promoDiscount: num(r.promo_discount),
    awareness: !!r.awareness,
    total: num(r.total),
    deliveryCost: num(r.delivery_cost),
    cashed: r.cashed,
    cashedAt: isoOrNull(r.cashed_at),
    customerNote: r.customer_note,
    deliveryNote: r.delivery_note,
    internalNote: r.internal_note,
    isExchange: r.is_exchange,
    savRef: r.sav_ref ?? null,
    savBack: r.sav_back ?? null,
    originalOrderId: numOrNull(r.original_order_id),
    hasUpsell: r.has_upsell,
    upsellValue: num(r.upsell_value),
    origItems: readOrig(r.orig_items),
    origDiscount: num(r.orig_discount),
    preparedAt: isoOrNull(r.prepared_at),
    shippedAt: isoOrNull(r.shipped_at),
    deliveredAt: isoOrNull(r.delivered_at),
    returnedAt: isoOrNull(r.returned_at),
    updatedAt: iso(r.updated_at),
    items: items.map((i: any) => ({ ...i, id: num(i.id), productId: num(i.productId), variantId: numOrNull(i.variantId) })),
    possibleDuplicate: r.possible_dup ?? undefined,
    blacklisted: r.c_blacklisted ?? undefined,
    customerDelivered: r.c_delivered ?? undefined,
    customerReturned: r.c_returned ?? undefined,
    customerStopdeskOnly: r.c_stopdesk ?? undefined,
    customerRefusals: r.c_refusals ?? undefined,
    looksLikePhone: r.looks_like_phone ?? null,
    adName: r.ad_name ?? null,
    agentName: r.agent_name ?? null,
    lockedBy: r.lock_id ? { id: num(r.lock_id), name: (r.lock_name as string | null) ?? '', until: iso(r.locked_until) } : null,
    followAgentName: r.follow_agent_name ?? null,
    companyName: r.company_name ?? null,
    livreurName: r.livreur_name ?? null,
    subStatus: r.sub_status ?? null,
    // « Swap »: through the company's API while it allows it (ZR), else by hand on a parcel coming back
    swapWay: r.company_kind === undefined ? undefined : swapWayOf({ followStatus: r.follow_status, extStatus: r.ext_status, shippedAt: isoOrNull(r.shipped_at), extSwapOk: r.ext_swap_ok }, r.company_kind),
    lastCallAt: isoOrNull(r.last_call_at),
    lastRecordedCallAt: isoOrNull(r.last_recorded_call_at),
    version: num(r.version),
    confAgencyId: numOrNull(r.conf_agency_id),
    followAgencyId: numOrNull(r.follow_agency_id),
    // « Agent manager » in its own box (the owner, 10 Dec 2026): never the agent's box
    confManagerId: numOrNull(r.conf_manager_id),
    confManagerName: (r.conf_manager_name as string | null) ?? null,
    followManagerId: numOrNull(r.follow_manager_id),
    followManagerName: (r.follow_manager_name as string | null) ?? null,
    sendError: (r.send_error as string | null) ?? null,
    cancelByHand: !!r.cancel_by_hand,
    pilotBy: (r.pilot_by as string | null) ?? null,
    pilotRule: (r.pilot_rule as string | null) ?? null,
    pilotWhy: (r.pilot_why as string | null) ?? null,
  };
}

const onlyOwnDeliveries = (ctx: Ctx) => isLivreurOnly(ctx.session);

/** Accounts with no order work at all (a marketer): they never read customers' names, phones or addresses. A Community
 *  manager opens the orders she typed (agencyscope.ts: ownRowSql keeps her to them). */
export const noOrderAccess = (ctx: Ctx) => {
  const s = ctx.session;
  return !s.isAdmin && !s.roles.some((r) => ['confirmation', 'suivi', 'depot', 'livreur', 'agent_manager', 'vendeur', 'cm'].includes(r));
};

/** A to-do order to call now ($n: the start of the current call slot): a callback whose time came, or — not called back
 *  at a time — one not tried yet in this slot (« pas de réponse », « occupé »: the next try is in the next slot). */
export const dueNowSql = (n: number) =>
  `(next_call_at IS NOT NULL AND next_call_at <= now() OR next_call_at IS NULL AND (attempts = 0 OR last_call_at IS NULL OR last_call_at < $${n}::timestamptz))`;
/** The start of the current call slot (see dueNowSql). */
export const triedSince = async (ctx: Ctx) => new Date(slotStartOf(ctx.now(), await getSetting(ctx.db, 'calls'))).toISOString();

/** The orders an agent may take now with « Commande suivante », the most urgent first ($1 to-do statuses, $2 the agent,
 *  $3 skipped, $4 the start of the current call slot): an agent only his own orders (his manager gives them — an
 *  agency's agent: his agency's chiefs or its Répartition); a manager, the owner or an admin also one nobody has yet —
 *  and so do a confirmation agency's chief and its chefs d'équipe. */
const nextFrom = (ctx: Ctx) => `FROM orders o WHERE conf_status = ANY($1) AND o.conf_agency_id IS NOT DISTINCT FROM ${agencyOf(ctx) ?? 'NULL'} AND (${takesFree(ctx) ? 'agent_id IS NULL OR ' : ''}agent_id = $2) AND NOT (id = ANY($3))
  AND ${dueNowSql(4)} AND (locked_until IS NULL OR locked_until < now() OR locked_by = $2)${andSql(queueSql(ctx, 'conf', 'o', { free: true }))}
  ORDER BY (next_call_at IS NOT NULL) DESC, next_call_at ASC, created_at ASC`;

/** What « Commande suivante » would give this agent (nothing taken): to choose between several stores. */
export async function peekNext(ctx: Ctx, skip: number[]): Promise<{ nextCallAt: string | null; createdAt: string } | null> {
  const r = (await ctx.db.query(`SELECT next_call_at, created_at ${nextFrom(ctx)} LIMIT 1`, [CONF_TODO, ctx.session.profile.id, skip, await triedSince(ctx)]))[0];
  return r ? { nextCallAt: isoOrNull(r.next_call_at), createdAt: iso(r.created_at) } : null;
}

/** Our own livreurs: parcels not in their hands yet (before their scan) show no customer — only the parcel. */
export const NOT_TAKEN = ['to_prepare', 'prepared', 'shipped'];
export const hideCustomer = (o: Order): Order => (NOT_TAKEN.includes(String(o.followStatus)) ? { ...o, customerName: '', phone: '', phone2: null, address: '' } : o);

/** Each order with its customer's score out of 100 (clientscore.ts): one query for all the customers of the page, the
 *  network asked once. Not for a livreur who only sees his own deliveries (no customer data there). */
export async function withClientScores<T extends Order>(ctx: Ctx, list: T[]): Promise<T[]> {
  if (onlyOwnDeliveries(ctx)) return list;
  const ids = [...new Set(list.map((o) => o.customerId).filter((x): x is number => !!x))];
  if (!ids.length) return list;
  const rows = await ctx.db.query(`SELECT c.id, c.phone, c.blacklisted, c.blacklist_auto, c.stopdesk_only, ${CLIENT_FACT_COLS} FROM customers c WHERE c.id = ANY($1::bigint[])`, [ids]);
  const scores = await scoresOf(ctx, rows);
  const by = new Map<number, ClientScore>(rows.map((r: any, k: number) => [num(r.id), scores[k]]));
  return list.map((o) => {
    const s = by.get(o.customerId);
    return s ? { ...o, clientScore: { score: s.score, level: s.level, reasons: s.reasons } } : o;
  });
}

/** A courier status saying the company holds the parcel's money (ZR « Encaissé », « Recouvert »), not « to cash ». */
const COLLECTED_RE = /encaiss[eé](?![a-zà-ÿ])|recouvr/i;

/**
 * The order card: where the money of a delivered parcel is — not paid yet → the company has it (its status) → the
 * company paid it (a ZR payment still to pick up, its parcels known) → received (cashed, with the payment it came in).
 */
export async function payOf(db: Db, o: Order): Promise<OrderPay | null> {
  const paymentOf = async () =>
    o.companyId && o.tracking
      ? ((await db.query(`SELECT ref, ext_id, done, at FROM courier_payments WHERE company_id = $1 AND lines @> $2::jsonb ORDER BY at DESC NULLS LAST, id DESC LIMIT 1`, [o.companyId, JSON.stringify([{ tracking: o.tracking }])]))[0] ?? null)
      : null;
  const refOf = (p: any) => (p ? String(p.ref ?? '').trim() || String(p.ext_id ?? '').slice(0, 8) || null : null);
  if (o.cashed) return { step: 'received', at: o.cashedAt, ref: refOf(await paymentOf()) };
  if (o.followStatus !== 'delivered') return null;
  const p = await paymentOf();
  if (p) return { step: 'ready', at: isoOrNull(p.at), ref: refOf(p) };
  if (o.extStatus && COLLECTED_RE.test(o.extStatus)) return { step: 'collected', at: null, ref: null };
  return { step: 'waiting', at: null, ref: null };
}

export async function getOrder(ctx: Ctx, id: number, db: Db = ctx.db, access?: 'sav' | 'swap'): Promise<Order> {
  const sav = access === 'sav' && agencyOf(ctx) !== null && ctx.session.roles.includes('sav');
  if (!sav && noOrderAccess(ctx)) throw forbidden();
  const r = (await db.query(`SELECT ${ORDER_COLS} ${ORDER_FROM} WHERE o.id = $1`, [id]))[0];
  if (!r) throw notFound('Commande introuvable');
  const o = toOrder(r);
  if (onlyOwnDeliveries(ctx) && o.livreurId !== ctx.session.profile.id) throw forbidden();
  // A store agent can open orders assigned to them, held by them or linked to their SAV work — and a suivi agent, for a
  // swap, any order of the shop that can take the parcel (the owner's choice, 25 Nov 2026; an agency's: its own only)
  const own = access === 'swap' && hasRole(ctx.session, 'suivi') ? '' : ownRowSql(ctx);
  if (own && !(await db.query(`SELECT 1 FROM orders o WHERE o.id = $1 AND ${own}`, [id])).length) throw forbidden('Cette commande est donnée à un autre agent');
  await guardTree(ctx, [id], db);
  // a confirmation agency's agent: only the orders the store gives the agency, for their tasks
  const ag = agencyOf(ctx);
  if (ag !== null && !sav) {
    const scope = agencyRowSql(ctx);
    if (!(await db.query(`SELECT 1 FROM orders o WHERE o.id = $1 AND ${scope}`, [id])).length)
      throw forbidden('Cette commande ne vous est pas donnée ou n’est pas confiée à votre agence');
  }
  return onlyOwnDeliveries(ctx) ? hideCustomer(o) : o;
}

export async function addEvent(db: Db, orderId: number, userId: number | null, kind: OrderEvent['kind'], from: string | null, to: string | null, note?: string | null, data?: unknown) {
  await db.query('INSERT INTO order_events (order_id, user_id, kind, from_value, to_value, note, data) VALUES ($1,$2,$3,$4,$5,$6,$7)', [
    orderId,
    userId,
    kind,
    from,
    to,
    note ?? null,
    data === undefined ? null : JSON.stringify(data),
  ]);
}

// ---------------------------------------------------------------- who made it, when no person did
// The server works with the shop's first administrator account (its courier sync, the landing pages, Dellal…): its name
// must never show on what these did. The history shows where it came from instead (the owner's rule, 24 Nov 2026).
const CHAT_NAMES: Record<string, string> = { messenger: 'Messenger', instagram: 'Instagram', whatsapp: 'WhatsApp', tiktok: 'TikTok', test: 'test' };
/** Where an order came from when no person typed it — what its history shows in place of a name: its landing page
 *  (« Page de vente « velo-star » »), the chat Dellal took it in, a Meta form, a Google Sheet, the shop's site, from
 *  the order's source words. Null: a person made it (the order form, a duplicate, an SAV exchange). */
export function autoSourceOf(o: { landing?: boolean; chat?: boolean; lead?: boolean; sheet?: boolean; site?: boolean; source?: string | null }): string | null {
  const src = String(o.source ?? '').trim();
  const parts = src.split(' · ').map((x) => x.trim()).filter(Boolean);
  if (o.landing) {
    // « Landing · velo-star » (« … · abandonnée »: a form the customer left, kept as an order by Pilotix)
    const slug = parts[0] === 'Landing' && parts[1] && parts[1] !== 'abandonnée' ? parts[1] : null;
    return `Page de vente${slug ? ` « ${slug} »` : ''}${parts.includes('abandonnée') ? ' (abandonnée)' : ''}`;
  }
  if (o.chat) {
    // « Dellal · messenger · pub 123 », « Dellal · instagram · commande auto »
    const chan = parts[1] ? (CHAT_NAMES[parts[1]] ?? parts[1]) : null;
    return `${parts[0] || 'Dellal'}${chan ? ` · ${chan}` : ''}${parts.includes('commande auto') ? ' · commande auto' : ''}`;
  }
  if (o.lead) return src.startsWith('Formulaire') ? src.replace(/^Formulaire/, 'Formulaire Meta') : 'Formulaire Meta';
  if (o.sheet) return `Google Sheets${src ? ` « ${src} »` : ''}`;
  if (o.site) return src && src.toLowerCase() !== 'site' ? `Site « ${src} »` : 'Site web';
  return null;
}
/** The delivery company that gave a delivery status (« ZR ») — its own line, or one written before the line said so
 *  (« Statut ZR », « Payé par la société »). Null: a person changed it. */
export function courierWho(kind: string, note: string | null, data: any, company: string | null): string | null {
  if (kind !== 'follow_status') return null;
  const old = /^Statut (.+)$/.exec(note ?? '');
  if (!data?.courier && !old && !/^Payé par la société/.test(note ?? '')) return null;
  return old?.[1]?.trim() || company || 'Société de livraison';
}

const id = z.number().int().positive();
const ids = z.array(id).min(1).max(500);
const dateStr = z.string().min(10).max(40);

/** The first words of the note of the status change that put the order where it is: the reason given (« Prix trop
 *  cher », « Refusé par le client »…), as it was typed or chosen. */
// an order's events never come before it (a week's margin): its older months are skipped
const noteOf = (kind: 'conf_status' | 'follow_status', to: string) =>
  `(SELECT e.note FROM order_events e WHERE e.order_id = o.id AND e.kind = '${kind}' AND e.to_value = ${to} AND e.at >= o.created_at - interval '7 days' ORDER BY e.at DESC, e.id DESC LIMIT 1)`;
const reasonOf = (kind: 'conf_status' | 'follow_status', to: string) => `nullif(split_part(coalesce(${noteOf(kind, to)}, ''), ' — ', 1), '')`;
/** why an order was cancelled at the confirmation (its current status) / why its parcel came back */
export const REASON_SQL = { conf: reasonOf('conf_status', 'o.conf_status'), back: reasonOf('follow_status', "'returning'") };
/** the whole note of the change that cancelled it at the confirmation: the reason picked, then what the team wrote */
const CONF_NOTE_SQL = noteOf('conf_status', 'o.conf_status');

/**
 * The orders lost at the confirmation (cancelled, fake, wrong number, duplicate) over a period, each with why
 * (leadkind.ts › lostKind: the owner's 4 types and their reasons): the report counts them, the list keeps one type.
 */
async function lostRows(ctx: Ctx, i: { from?: string; to?: string }) {
  const at = i.from && i.to ? ` AND ${confChangedHintSql('o', '$2', '$3')} AND ${confDaySql('o')} >= $2 AND ${confDaySql('o')} < $3` : '';
  const rows = await ctx.db.query(
    `SELECT o.id, o.conf_status AS s, o.came, ${CONF_NOTE_SQL} AS note FROM sales o WHERE o.conf_status = ANY($1)${at}`,
    at ? [CONF_DONE_BAD, i.from, i.to] : [CONF_DONE_BAD],
  );
  return rows.map((r: any) => ({ id: num(r.id), ...lostKind(String(r.s), r.note, r.came) }));
}

/** A parcel its delivery company has, or not handed over at all: not « handed over and not taken yet » (Dispatchées). */
export const PICKED_UP_SQL = (alias = 'o') => `NOT (COALESCE(${alias}.follow_status, '') = 'shipped' AND ${alias}.taken_at IS NULL)`;

export const ListInput = z.object({
  conf: z.array(z.enum(CONF_STATUSES)).max(50).optional(),
  follow: z.array(z.enum([...FOLLOW_STATUSES, 'none'] as const)).max(50).optional(),
  /** has its delivery company said it has the parcel (« Confirmé au bureau », « Vers wilaya »… anything after « Prêt à
   *  expédier »)? false: Dépôt › Dispatchées, handed over and not taken yet (the owner's rule, 22 Nov 2026) */
  taken: z.boolean().optional(),
  /** En livraison (the owner's rule, 25 Nov 2026): only the parcels their company has — one handed over and not taken
   *  yet is still in Dispatchées (Dépôt, Confirmation › Confirmées), not on the road */
  pickedUp: z.boolean().optional(),
  q: z.string().max(100).optional(),
  wilayaId: z.number().int().min(1).max(69).optional(),
  /** none: no confirmation agent yet · any: given to an agent, whoever it is (« Non affectées / Affectées ») */
  agentId: z.union([id, z.literal('none'), z.literal('any')]).optional(),
  /** orders handled by any of these agents (a team) */
  agentIds: z.array(id).max(500).optional(),
  /** orders of a team of Utilisateurs › Équipes (its manager and its agents) */
  teamId: z.string().max(40).optional(),
  /** the suivi agent of the order; none: nobody yet · any: someone has it */
  followAgentId: z.union([id, z.literal('none'), z.literal('any')]).optional(),
  /** « Agent manager » filter (ordermanagers.ts › managerTeam): orders whose manager is one of these people — or, with
   *  no manager in its box (before 10 Dec 2026), whose agent is */
  managerTeam: z.array(id).max(500).optional(),
  /** the same in Suivi */
  followManagerTeam: z.array(id).max(500).optional(),
  /** the orders given to this agency to confirm / to follow (the seller's agency line of the « Agent » filters) */
  confAgencyId: id.optional(),
  followAgencyId: id.optional(),
  /** orders that contain this product (and this variant of it) */
  productId: id.optional(),
  variantId: id.optional(),
  companyId: z.union([id, z.literal('none')]).optional(),
  livreurId: id.optional(),
  channel: z.enum(SALES_CHANNELS).optional(),
  cashed: z.boolean().optional(),
  isExchange: z.boolean().optional(),
  /** SAV ticket parcels: left out of order lists unless asked for (the depot and livreurs see both) */
  tickets: z.enum(['exclude', 'include', 'only']).optional(),
  subStatus: z.string().max(40).optional(),
  /** not with this sub-status (Suivi › En livraison: the treated alerts are in « Traités ») */
  subStatusNot: z.string().max(40).optional(),
  /** only these orders (selection export / print) */
  ids: z.array(id).max(3000).optional(),
  /** back_at: when the parcel came back, or its last change while it is on its way back · cancel_at: the day its delivery
   *  was cancelled · conf_at: the day its confirmation status last changed (statusday.ts, the owner's rule, 30 Nov 2026) */
  dateField: z.enum(['created_at', 'confirmed_at', 'shipped_at', 'delivered_at', 'returned_at', 'updated_at', 'back_at', 'cancel_at', 'conf_at']).default('created_at'),
  /** the reason given when it was cancelled at the confirmation (conf) or sent back (back); null: no reason given */
  reason: z.object({ of: z.enum(['conf', 'back']), text: z.string().max(200).nullable() }).optional(),
  /** Annulé › À la confirmation: one of the owner's 4 types (or the duplicates), and one of its reasons (leadkind.ts › lostKind) */
  lost: z.object({ type: z.enum([...LOST_TYPES, 'duplicate']), reason: z.string().max(40).optional() }).optional(),
  from: dateStr.optional(),
  to: dateStr.optional(),
  sort: z
    /** score: the customer's score (best first in desc; the newest first between equals) */
    .enum(['created_at', 'confirmed_at', 'next_call_at', 'updated_at', 'total', 'customer_name', 'wilaya_id', 'shipped_at', 'delivered_at', 'ref', 'conf_status', 'follow_status', 'last_recorded_call_at', 'score'])
    .default('created_at'),
  dir: z.enum(['asc', 'desc']).default('desc'),
  page: z.number().int().min(1).default(1),
  pageSize: z.number().int().min(1).max(3000).default(50),
});
export type ListInput = z.infer<typeof ListInput>;

/** The people of a team of Utilisateurs › Équipes (its manager and its agents); an unknown team matches nobody. */
export async function teamMembers(db: Db, teamId: string): Promise<number[]> {
  const t = (await getSetting(db, 'teams')).find((x) => x.id === teamId);
  return t ? [...new Set([...(t.managerId ? [t.managerId] : []), ...t.agentIds])] : [];
}

/**
 * `team`: the order lists people read (Commandes › Toutes les commandes, Livré, Annulé, the search): an agent manager
 * sees his team's orders there (listScopeSql). The work lists (Suivi, Confirmation) keep their queues.
 * `countOnly`: only how many orders the list shows (`total`), no row read — a menu's number counted by its list itself.
 */
export async function listOrders(ctx: Ctx, f: ListInput, opts: { queue?: Queue; team?: boolean; countOnly?: boolean } = {}): Promise<Page<Order>> {
  if (noOrderAccess(ctx)) return { rows: [], total: 0, page: f.page, pageSize: f.pageSize };
  const w = new Where();
  if (onlyOwnDeliveries(ctx)) w.add('o.livreur_id = ?', ctx.session.profile.id);
  // confirmation agencies: an agency's agent sees its agency's orders; a work list (confirmation, suivi) shows each
  // person the orders they work on (the store's own agents: those no agency handles)
  // the store's own confirmation agents: their own orders only (ownRowSql)
  const scope = opts.team ? listScopeSql(ctx) : rowScopeSql(ctx);
  if (scope) w.add(scope);
  const queue = opts.queue ? queueSql(ctx, opts.queue) : '';
  if (queue) w.add(queue);
  if (f.conf?.length) w.add('o.conf_status = ANY(?)', f.conf);
  if (f.follow?.length) {
    const real = f.follow.filter((x) => x !== 'none');
    const none = f.follow.includes('none');
    if (real.length && none) w.add('(o.follow_status IS NULL OR o.follow_status = ANY(?))', real);
    else if (real.length) w.add('o.follow_status = ANY(?)', real);
    else w.add('o.follow_status IS NULL');
  }
  if (f.taken === false) w.add('o.taken_at IS NULL');
  else if (f.taken === true) w.add('o.taken_at IS NOT NULL');
  if (f.pickedUp) w.add(PICKED_UP_SQL('o'));
  if (f.wilayaId) w.add('o.wilaya_id = ?', f.wilayaId);
  if (f.agentId === 'none') w.add('o.agent_id IS NULL');
  else if (f.agentId === 'any') w.add('o.agent_id IS NOT NULL');
  else if (f.agentId) w.add('o.agent_id = ?', f.agentId);
  if (f.agentIds) w.add('o.agent_id = ANY(?)', f.agentIds);
  if (f.teamId) w.add('o.agent_id = ANY(?)', await teamMembers(ctx.db, f.teamId));
  if (f.followAgentId === 'none') w.add('o.follow_agent_id IS NULL');
  else if (f.followAgentId === 'any') w.add('o.follow_agent_id IS NOT NULL');
  else if (f.followAgentId) w.add('o.follow_agent_id = ?', f.followAgentId);
  if (f.managerTeam) w.add('(o.conf_manager_id = ANY(?) OR (o.conf_manager_id IS NULL AND o.agent_id = ANY(?)))', f.managerTeam, f.managerTeam);
  if (f.followManagerTeam) w.add('(o.follow_manager_id = ANY(?) OR (o.follow_manager_id IS NULL AND o.follow_agent_id = ANY(?)))', f.followManagerTeam, f.followManagerTeam);
  if (f.confAgencyId) w.add('o.conf_agency_id = ?', f.confAgencyId);
  if (f.followAgencyId) w.add('o.follow_agency_id = ?', f.followAgencyId);
  if (f.variantId) w.add('EXISTS (SELECT 1 FROM order_items oi WHERE oi.order_id = o.id AND oi.variant_id = ?)', f.variantId);
  else if (f.productId) w.add('EXISTS (SELECT 1 FROM order_items oi WHERE oi.order_id = o.id AND oi.product_id = ?)', f.productId);
  if (f.companyId === 'none') w.add('o.company_id IS NULL');
  else if (f.companyId) w.add('o.company_id = ?', f.companyId);
  if (f.livreurId) w.add('o.livreur_id = ?', f.livreurId);
  if (f.channel) w.add('o.channel = ?', f.channel);
  if (f.cashed !== undefined) w.add('o.cashed = ?', f.cashed);
  if (f.isExchange !== undefined) w.add('o.is_exchange = ?', f.isExchange);
  else if ((f.tickets ?? 'exclude') === 'exclude' && !f.ids?.length) w.add('NOT o.is_exchange');
  else if (f.tickets === 'only') w.add('o.is_exchange');
  if (f.subStatus) w.add('o.sub_status = ?', f.subStatus);
  if (f.subStatusNot) w.add("COALESCE(o.sub_status, '') <> ?", f.subStatusNot);
  if (f.ids?.length) w.add('o.id = ANY(?)', f.ids);
  const dcol =
    f.dateField === 'back_at' ? 'coalesce(o.returned_at, o.returning_at, o.updated_at)'
    : f.dateField === 'cancel_at' ? cancelDaySql('o')
    : f.dateField === 'conf_at' ? confDaySql('o')
    : `o.${f.dateField}`;
  // a day read from the order's history: first the cheap hint, so the lookup only runs for orders with a step in the period
  if ((f.from || f.to) && (f.dateField === 'cancel_at' || f.dateField === 'conf_at')) {
    const a = f.from ? w.p(f.from) : undefined;
    const b = f.to ? w.p(f.to) : undefined;
    w.add(f.dateField === 'cancel_at' ? followChangedHintSql('o', a, b) : confChangedHintSql('o', a, b));
  }
  if (f.from) w.add(`${dcol} >= ?`, f.from);
  if (f.to) w.add(`${dcol} < ?`, f.to);
  if (f.reason) {
    if (f.reason.text === null) w.add(`${REASON_SQL[f.reason.of]} IS NULL`);
    else w.add(`${REASON_SQL[f.reason.of]} = ?`, f.reason.text);
  }
  if (f.lost) {
    // the same rule as the report's (lostKind, read in code): the lost orders of the period of that type and reason
    const lost = f.lost;
    const day = f.dateField === 'conf_at' && !f.q?.trim() ? { from: f.from, to: f.to } : {};
    const ids = (await lostRows(ctx, day)).filter((r) => r.type === lost.type && (!lost.reason || r.reason === lost.reason)).map((r) => r.id);
    w.add('o.id = ANY(?)', ids);
  }
  if (f.q?.trim()) {
    const q = f.q.trim();
    const phone = normalizePhone(q);
    const digits = q.replace(/\D/g, '');
    if (phone) w.add('(o.phone = ? OR o.phone2 = ?)', phone, phone);
    // a Meta id (ad, ad set, campaign: 12+ digits): the orders that came from it
    else if (/^\d{12,25}$/.test(q)) w.add("(o.utm->>'ad_id' = ? OR o.utm->>'adset_id' = ? OR o.utm->>'campaign_id' = ? OR o.adset_id = ?)", q, q, q, q);
    else if (digits.length >= 4 && digits.length === q.replace(/[\s+.-]/g, '').length) w.add("o.phone LIKE '%' || ? || '%'", digits.slice(-9));
    // everyone but the seller and the admins: a whole reference or tracking code reaches an order of any age (oldphones.ts
    // isLookup), so it is that code exactly, whatever its capitals, never a name (owner's choice « A », 25 Nov 2026)
    else if (!seesEverything(ctx) && isLookupCode(q)) w.add('(upper(o.ref) = upper(?) OR upper(o.tracking) = upper(?) OR upper(o.own_tracking) = upper(?))', q, q, q);
    else w.add("(upper(o.ref) = upper(?) OR o.tracking = ? OR upper(o.own_tracking) = upper(?) OR o.customer_name ILIKE '%' || ? || '%')", q, q, q, q);
  }
  const nulls = f.sort === 'last_recorded_call_at' ? 'NULLS LAST' : f.sort === 'next_call_at' ? (f.dir === 'asc' ? 'NULLS FIRST' : 'NULLS LAST') : f.dir === 'desc' ? 'NULLS LAST' : 'NULLS FIRST';
  // everyone but the seller and the admins: the finished orders (delivered, cancelled, back) of the last 30 days only
  // in the list; older ones by a search of 5 digits — a phone, a PX reference, a tracking number. Their numbers stay
  // whole: `totalAll` counts every order of the filter, whatever its age (owner's rules, 25 Nov 2026)
  const recent = !seesEverything(ctx) && !isLookup(f.q) && !f.ids?.length;
  const all = recent ? { sql: w.sql, params: [...w.params] } : null;
  if (recent) w.add(recentSql(), daysAgo(ctx, LIST_DAYS));
  const total = num((await ctx.db.query(`SELECT count(*)::int AS n FROM orders o ${w.sql}`, w.params))[0]?.n);
  if (opts.countOnly) return { rows: [], total, page: f.page, pageSize: f.pageSize };
  const whole = all ? { totalAll: num((await ctx.db.query(`SELECT count(*)::int AS n FROM orders o ${all.sql}`, all.params))[0]?.n) } : {};
  if (f.sort === 'score' && !onlyOwnDeliveries(ctx)) {
    // the score is not a column: the page's ids sorted by it in the database, then the orders read
    const pick = await orderIdsByScore(ctx, w.sql, w.params, f.dir, f.pageSize, (f.page - 1) * f.pageSize);
    const got = pick.length ? await ctx.db.query(`SELECT ${ORDER_COLS} ${ORDER_FROM} WHERE o.id = ANY($1::bigint[])`, [pick]) : [];
    const by = new Map(got.map((r: any) => [num(r.id), r]));
    return { rows: pick.filter((x) => by.has(x)).map((x) => toOrder(by.get(x))), total, ...whole, page: f.page, pageSize: f.pageSize };
  }
  const limit = w.p(f.pageSize);
  const offset = w.p((f.page - 1) * f.pageSize);
  const col = f.sort === 'score' ? 'created_at' : f.sort;
  // a column never empty sorts without « NULLS … », so its index gives the page without sorting the whole shop
  const never = col === 'created_at' || col === 'updated_at';
  const rows = await ctx.db.query(`SELECT ${ORDER_COLS} ${ORDER_FROM} ${w.sql} ORDER BY ${col === 'last_recorded_call_at' ? col : `o.${col}`} ${f.dir}${never ? '' : ` ${nulls}`}, o.id DESC LIMIT ${limit} OFFSET ${offset}`, w.params);
  const list = rows.map(toOrder);
  return { rows: onlyOwnDeliveries(ctx) ? list.map(hideCustomer) : list, total, ...whole, page: f.page, pageSize: f.pageSize };
}

// ---------------------------------------------------------------- writing
const ItemInput = z.object({
  productId: id,
  variantId: id.nullable().optional(),
  qty: z.number().int().min(1).max(999),
  unitPrice: z.number().int().min(0).max(10_000_000).optional(),
  isUpsell: z.boolean().optional(),
  /** a « Montage » line: the product it mounts (its price and cost are that product's montage ones) */
  forProductId: id.nullable().optional(),
});

export const OrderInput = z.object({
  customerName: z.string().trim().min(ORDER_LIMITS.customerNameMin).max(ORDER_LIMITS.customerNameMax),
  phone: z.string().min(ORDER_LIMITS.phoneMin).max(ORDER_LIMITS.phoneMax),
  phone2: z.string().max(ORDER_LIMITS.phoneMax).nullable().optional(),
  wilayaId: z.number().int().min(1).max(69),
  commune: z.string().trim().max(ORDER_LIMITS.communeMax).default(''),
  address: z.string().trim().max(ORDER_LIMITS.addressMax).default(''),
  isStopdesk: z.boolean().default(false),
  stopdeskId: id.nullable().optional(),
  companyId: id.nullable().optional(),
  channel: z.enum(SALES_CHANNELS).default('appel'),
  source: z.string().max(120).nullable().optional(),
  items: z.array(ItemInput).min(1).max(50),
  deliveryFee: z.number().int().min(0).max(100_000).optional(),
  discount: z.number().int().min(0).max(10_000_000).default(0),
  customerNote: z.string().max(1000).nullable().optional(),
  deliveryNote: z.string().max(1000).nullable().optional(),
  internalNote: z.string().max(1000).nullable().optional(),
  /** sent by the shop's site through its webhook (the order came by itself: the anti-fraud check can put it « À vérifier ») */
  via: z.enum(['api']).optional(),
  confirm: z.boolean().default(false),
  isExchange: z.boolean().default(false),
  originalOrderId: id.nullable().optional(),
  utm: z.record(z.string(), z.string()).nullable().optional(),
  /** Referral › Code promo: the welcome code (its discount is added to `discount`, and may go above the products' maximum) */
  promoCode: z.string().max(30).nullable().optional(),
});
export type OrderInput = z.infer<typeof OrderInput>;

/** `kept`: unit prices this order already had (product:variant → price), accepted as they are when the order is edited. */
async function priceItems(db: Db, items: z.infer<typeof ItemInput>[], freePrice = false, kept: Map<string, number> = new Map(), variantMode: 'strict' | 'optional' | 'abandoned' = 'strict') {
  const pids = [...new Set(items.map((i) => i.productId))];
  const mountFor = [...new Set(items.map((i) => (i as { forProductId?: number | null }).forProductId).filter((x): x is number => !!x))];
  const prods = await db.query('SELECT id, name, price, cost, fixed_price, max_discount, active, fee_grid, weight_kg, packs, is_service, sku, montage FROM products WHERE id = ANY($1)', [[...new Set([...pids, ...mountFor])]]);
  // a line without its variant would leave the depot without a stock movement: a product without colours / sizes uses
  // its plain variant; one with them needs the customer's choice
  if (items.some((i) => !i.variantId)) {
    const all = await db.query('SELECT id, product_id, title, active FROM product_variants WHERE product_id = ANY($1) ORDER BY id', [pids]);
    if (variantMode === 'abandoned') {
      const candidates = all.filter((v: any) => v.active).map((v: any) => ({ productId: num(v.product_id), variantId: num(v.id), qty: 1 }));
      const checked = await checkLines(db, candidates, null);
      items = items.map((i) => {
        if (i.variantId) return i;
        const sameProduct = checked.filter((v) => v.productId === i.productId);
        const first = sameProduct.find((v) => v.state === 'ok' && (v.available === null || v.available >= i.qty))
          ?? sameProduct.find((v) => v.state !== 'off');
        return { ...i, variantId: first?.variantId ?? null };
      });
    } else items = items.map((i) => {
      if (i.variantId) return i;
      // the parts of an SAV « pièces » exchange: no piece of the article leaves (its stock never moves)
      if ((i as { part?: boolean }).part) return i;
      const mine = all.filter((v: any) => num(v.product_id) === i.productId);
      const plain = mine.find((v: any) => v.title === '');
      const named = mine.filter((v: any) => v.title !== '' && v.active);
      if (named.length === 1) return { ...i, variantId: num(named[0].id) };
      if (!named.length && plain) return { ...i, variantId: num(plain.id) };
      if (variantMode === 'strict' && named.length > 1) throw bad('Choisissez la variante (couleur, taille…) de chaque produit');
      return i;
    });
  }
  const vids = items.map((i) => i.variantId).filter((v): v is number => !!v);
  const vars = vids.length ? await db.query('SELECT id, product_id, title, price, cost, max_discount, weight_kg, fee_grid FROM product_variants WHERE id = ANY($1)', [vids]) : [];
  const P = new Map(prods.map((p: any) => [num(p.id), p]));
  const V = new Map(vars.map((v: any) => [num(v.id), v]));
  let maxDiscount = 0;
  let unlimited = false;
  let weight = 0;
  /** each line's client price grid: its size's (variant's) own, else its product's (null: the default grid) */
  const grids: (string | null)[] = [];
  /** how much lower than the catalog (or its quantity packs) the typed unit prices sell: it is a discount too */
  let priceCut = 0;
  const lines: OrderItem[] = items.map((i) => {
    const p: any = P.get(i.productId);
    if (!p) throw bad(`Produit inconnu (${i.productId})`);
    // a « Montage » line: the shared service, priced with the mounted product's montage (no discount room, no stock)
    const forId = (i as { forProductId?: number | null }).forProductId ?? null;
    if (forId) {
      const parent: any = P.get(forId);
      if (!p.is_service || p.sku !== MONTAGE_SKU) throw bad('Une ligne de montage doit être le service « Montage »');
      const m = parent ? readMontage(parent.montage) : null;
      if (!parent || !m) throw bad(`« ${parent?.name ?? forId} » n’a pas de montage`);
      const mv: any = i.variantId ? V.get(i.variantId) : null;
      if (i.variantId && (!mv || num(mv.product_id) !== i.productId)) throw bad('Variante inconnue pour le montage');
      grids.push(null);
      return { productId: i.productId, variantId: i.variantId ?? null, name: `Montage — ${parent.name}`, variantTitle: '', qty: i.qty, unitPrice: m.price, purchasePrice: m.cost, isUpsell: !!i.isUpsell, forProductId: forId };
    }
    const v: any = i.variantId ? V.get(i.variantId) : null;
    if (i.variantId && (!v || num(v.product_id) !== i.productId)) throw bad(`Variante inconnue pour ${p.name}`);
    const listPrice = v?.price ?? p.price;
    // An exchange may be priced freely (often 0: the customer only pays the delivery).
    const unit = i.unitPrice === undefined || (p.fixed_price && !freePrice) ? listPrice : i.unitPrice;
    if (!freePrice) {
      // a quantity pack (2 for 18 000) is a normal price, not a cut
      const packs: { qty: number; price: number }[] = (typeof p.packs === 'string' ? JSON.parse(p.packs) : p.packs ?? []).filter((k: any) => num(k.qty) >= 2 && num(k.qty) <= i.qty);
      const had = kept.get(`${i.productId}:${i.variantId ?? ''}`);
      const ref = Math.min(num(listPrice), ...packs.map((k) => Math.floor(num(k.price) / num(k.qty))), ...(had === undefined ? [] : [had]));
      priceCut += Math.max(0, ref - num(unit)) * i.qty;
    }
    const discountLimit = v?.max_discount ?? p.max_discount;
    if (discountLimit === null) unlimited = true;
    else maxDiscount += num(discountLimit) * i.qty;
    weight += Number(v?.weight_kg ?? p.weight_kg) * i.qty;
    grids.push((v?.fee_grid as string | null) || (p.fee_grid as string | null) || null);
    return { productId: i.productId, variantId: i.variantId ?? null, name: p.name, variantTitle: v?.title ?? '', qty: i.qty, unitPrice: num(unit), purchasePrice: num(v?.cost ?? p.cost), isUpsell: !!i.isUpsell };
  });
  const subtotal = lines.reduce((s, l) => s + l.unitPrice * l.qty, 0);
  return { lines, subtotal, maxDiscount: unlimited ? subtotal : maxDiscount, weight, grids, priceCut };
}

/**
 * Each line's client price grid: its size's (variant's) own grid, else its product's (null: the boutique's default).
 * One rule for the order form, Confirmation, the saved order and Dellal (Gestion › Prix de livraison, « par taille »).
 */
export async function lineGrids(db: Db, lines: { productId: number; variantId?: number | null }[]): Promise<(string | null)[]> {
  const pids = [...new Set(lines.map((l) => l.productId))];
  const vids = [...new Set(lines.map((l) => l.variantId).filter((v): v is number => !!v))];
  const P = new Map((pids.length ? await db.query('SELECT id, fee_grid FROM products WHERE id = ANY($1)', [pids]) : []).map((r: any) => [num(r.id), (r.fee_grid as string | null) || null]));
  const V = new Map((vids.length ? await db.query('SELECT id, fee_grid FROM product_variants WHERE id = ANY($1)', [vids]) : []).map((r: any) => [num(r.id), (r.fee_grid as string | null) || null]));
  return lines.map((l) => (l.variantId ? V.get(l.variantId) : null) || P.get(l.productId) || null);
}

/** The highest client price among these grids for a wilaya (an order with a big product pays the big product's price), and its grid. */
export async function highestGridFee(db: Db, wilayaId: number, isStopdesk: boolean, grids: (string | null)[]) {
  let fee: number | null = null;
  let grid: string | null = null;
  for (const g of grids.length ? [...new Set(grids)] : [null]) {
    const f = await clientFee(db, wilayaId, isStopdesk, g);
    if (f !== null && (fee === null || f > fee)) {
      fee = f;
      grid = g ?? (await getSetting(db, 'defaultFeeGrid'));
    }
  }
  return { fee, grid };
}

/**
 * The delivery price the customer pays for these products (the highest client price grid among them, a size's own grid
 * first, plus the weight above the limit), and the products' maximum discount. Used by « orders.quote » (the order form)
 * and by Dellal when a customer changes his wilaya or his products in the chat.
 */
export async function customerFee(db: Db, wilayaId: number | null, isStopdesk: boolean, items: { productId: number; variantId?: number | null; qty: number }[]) {
  const pids = [...new Set(items.map((x) => x.productId))];
  const vids = [...new Set(items.map((x) => x.variantId).filter((v): v is number => !!v))];
  const prods = pids.length ? await db.query('SELECT id, weight_kg, max_discount FROM products WHERE id = ANY($1)', [pids]) : [];
  const vars = vids.length ? await db.query('SELECT id, product_id, weight_kg, max_discount FROM product_variants WHERE id = ANY($1)', [vids]) : [];
  const P = new Map(prods.map((p: any) => [num(p.id), p]));
  const V = new Map(vars.map((v: any) => [num(v.id), v]));
  const known = items.filter((it) => P.has(it.productId));
  let weight = 0;
  let maxDiscount = 0;
  let unlimited = false;
  for (const it of known) {
    const p: any = P.get(it.productId);
    const v: any = it.variantId ? V.get(it.variantId) : null;
    const size = v && num(v.product_id) === it.productId ? v : null;
    weight += Number(size?.weight_kg ?? p.weight_kg) * it.qty;
    const limit = size?.max_discount ?? p.max_discount;
    if (limit === null) unlimited = true;
    else maxDiscount += num(limit) * it.qty;
  }
  let fee: number | null = null;
  let grid: string | null = null;
  if (wilayaId) {
    ({ fee, grid } = await highestGridFee(db, wilayaId, isStopdesk, await lineGrids(db, known)));
    if (fee !== null) {
      const wf = await getSetting(db, 'weightFees');
      if (weight > wf.fromKg) fee += Math.ceil(weight - wf.fromKg) * wf.perKg;
    }
  }
  return { fee, grid, weight, maxDiscount, unlimited };
}

async function deliveryFeeFor(db: Db, wilayaId: number, stopdesk: boolean, grids: (string | null)[], weight: number): Promise<number> {
  const base = (await highestGridFee(db, wilayaId, stopdesk, grids)).fee ?? 0;
  const wf = await getSetting(db, 'weightFees');
  const extra = weight > wf.fromKg ? Math.ceil(weight - wf.fromKg) * wf.perKg : 0;
  return base + extra;
}

/** The copy of what the customer first ordered, as kept on the order (null for an order made before it was kept). */
export function readOrig(v: unknown): OrigLine[] | null {
  const a = typeof v === 'string' ? JSON.parse(v) : v;
  if (!Array.isArray(a)) return null;
  return a.map((l: any) => ({ productId: num(l.productId), variantId: numOrNull(l.variantId), qty: num(l.qty), unitPrice: num(l.unitPrice) }));
}

/** The upsell of an order's lines against what the customer first ordered (never on an exchange parcel). */
export function upsellFor(isExchange: boolean, orig: OrigLine[], origDiscount: number, lines: OrigLine[], discount: number, services: ReadonlySet<number>) {
  return isExchange ? { value: 0, flags: lines.map(() => false) } : upsellOf(orig, origDiscount, lines, discount, services);
}

/** The services (« Montage »): never an upsell. */
export const serviceIds = async (db: Db) => new Set<number>((await db.query('SELECT id FROM products WHERE is_service')).map((r: any) => num(r.id)));

/** Units the depot already took for an order that no longer needs them go back to the depot by themselves: the
 *  picking pool, used first by the next « J'ai pris » of that product (a cancelled order, products changed). */
async function toPickPool(db: Db, units: { productId: number; variantId: number | null; qty: number }[]) {
  for (const u of units) {
    if (u.qty <= 0 || !u.productId) continue;
    const up = await db.query('UPDATE depot_pick_pool SET qty = qty + $3 WHERE product_id = $1 AND variant_id IS NOT DISTINCT FROM $2 RETURNING product_id', [u.productId, u.variantId, u.qty]);
    if (!up.length) await db.query('INSERT INTO depot_pick_pool (product_id, variant_id, qty) VALUES ($1, $2, $3)', [u.productId, u.variantId, u.qty]);
  }
}

/** An order still « À préparer » leaves the depot's road (cancelled): what was already taken goes back to the pool. */
export async function releasePicked(db: Db, orderId: number) {
  const taken = await db.query('SELECT product_id, variant_id, picked_qty FROM order_items WHERE order_id = $1 AND picked_qty > 0', [orderId]);
  if (!taken.length) return;
  await db.query('UPDATE order_items SET picked_qty = 0 WHERE order_id = $1', [orderId]);
  await toPickPool(db, taken.map((r: any) => ({ productId: num(r.product_id), variantId: numOrNull(r.variant_id), qty: num(r.picked_qty) })));
}

/** The lines of an order still « À préparer » were written again: what was already taken stays taken (same product
 *  and variant, up to the new quantity); the rest goes back to the pool. */
async function keepPicked(db: Db, orderId: number, had: { productId: number; variantId: number | null; picked: number }[]) {
  const left = new Map<string, { productId: number; variantId: number | null; qty: number }>();
  for (const h of had) {
    if (h.picked <= 0) continue;
    const k = `${h.productId}:${h.variantId ?? 0}`;
    left.set(k, { productId: h.productId, variantId: h.variantId, qty: (left.get(k)?.qty ?? 0) + h.picked });
  }
  if (!left.size) return;
  for (const l of await db.query('SELECT id, product_id, variant_id, qty FROM order_items WHERE order_id = $1 ORDER BY id', [orderId])) {
    const u = left.get(`${num(l.product_id)}:${numOrNull(l.variant_id) ?? 0}`);
    if (!u || u.qty <= 0) continue;
    const take = Math.min(u.qty, num(l.qty));
    await db.query('UPDATE order_items SET picked_qty = $2 WHERE id = $1', [l.id, take]);
    u.qty -= take;
  }
  await toPickPool(db, [...left.values()]);
}

async function insertItems(db: Db, orderId: number, lines: OrderItem[]) {
  for (const l of lines) {
    await db.query(
      'INSERT INTO order_items (order_id, product_id, variant_id, name, variant_title, qty, unit_price, purchase_price, is_upsell, for_product_id) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)',
      [orderId, l.productId, l.variantId, l.name, l.variantTitle, l.qty, l.unitPrice, l.purchasePrice, l.isUpsell, l.forProductId ?? null],
    );
  }
}

export async function createOrder(
  ctx: Ctx,
  input: Omit<OrderInput, 'wilayaId'> & { wilayaId: number | null },
  db: Db = ctx.db,
  opts: {
    /** taken in this Pilot Message conversation */
    conversationId?: number | null;
    /** typed by someone the shop has not verified (a Messenger chatter): never renames an existing customer */
    untrusted?: boolean;
    /** sent from this landing page (its Meta ad set when the ad link carried it) */
    landingId?: number | null;
    adsetId?: string | null;
    /** no « we received your order » message (an abandoned order added by Pilotix: the customer did not send it) */
    silent?: boolean;
    abandoned?: boolean;
    /** the landing page's device key: a new number on a refuser's device is a look-alike */
    device?: string | null;
    /** the anti-fraud check of the other channels (guard.ts): « note » writes the reasons; « check » also puts what a
     *  landing page would block « À vérifier » (an order coming by itself: a Google Sheet, the AI seller, the site) */
    guard?: GuardMode;
    /** a welcome code that does not work does not stop the order (a landing page, Dellal): it is left out, with a note */
    promoSoft?: boolean;
    savAccess?: 'sav';
    /** a line of a Google Sheet */
    sheet?: boolean;
    /** what made it, as its history says it in place of a name (otherwise found from where it came: autoSourceOf) */
    by?: string | null;
    /** how it came (« Le chemin de la commande »): a landing page's form, a chat, the site… Not given: typed by a person
     *  (an exchange parcel: from the SAV) */
    came?: OrderCame;
    /** the order it replaces (Suivi's reactivation link, suivilink.ts): never its twin while that parcel comes back */
    replaces?: number;
    /** the prices and discount the customer already agreed on the order it replaces (Suivi's « Recommander »,
     *  reorder.ts: only that order's own prices are kept, never typed ones) — not a new price cut */
    agreedPrices?: boolean;
    /** the store's own order number (« ch3:1001 », « site:1001 »), written in the order's own transaction: a store's
     *  order sent again can never be a second order, even when the first call died before answering (storeorders.ts) */
    extOrderId?: string | null;
  } = {},
): Promise<Order> {
  const phone = normalizePhone(input.phone);
  if (!phone) throw bad('Numéro de téléphone algérien invalide');
  const phone2 = input.phone2 ? normalizePhone(input.phone2) : null;
  if (input.confirm && !hasRole(ctx.session, 'confirmation')) throw forbidden();
  // the commune is always an official one: written another way (a Google Sheet, the AI seller, an API) Pilotix matches
  // it by sound; none fits → left empty, the agent confirms it with the customer on the call (a bureau order keeps it)
  if (input.wilayaId && String(input.commune ?? '').trim()) {
    const c = officialCommune(input.wilayaId, input.commune);
    if (c || !input.isStopdesk) input = { ...input, commune: c ?? '' };
  }
  if (input.confirm && !input.isStopdesk && !String(input.commune ?? '').trim()) throw bad('Indiquez la commune avant de confirmer');
  const me = ctx.session.profile.id;
  // how it came (« Le chemin de la commande »); who made it stays as it was (created_by, its history line: pay and
  // statistics read them — the history shows where it came from instead, see autoSourceOf)
  const came: OrderCame = opts.came ?? (input.isExchange ? 'exchange' : 'hand');

  // the other channels get the landing pages' anti-fraud check too (no browser signals): reasons in the note, and
  // what a landing page would block « À vérifier » when the order came by itself (worked out before the transaction:
  // the Pilotix network is asked on the platform's own database)
  const guard =
    opts.guard && !input.isExchange
      ? await channelGuard(ctx, db, {
          phone,
          name: input.customerName,
          wilayaId: input.wilayaId ?? null,
          commune: String(input.commune ?? ''),
          productIds: input.items.map((l) => l.productId).filter((x): x is number => !!x),
          qty: input.items.reduce((n, l) => n + l.qty, 0),
        })
      : null;
  const order = await db.tx(async (tx) => {
    const priced = await priceItems(tx, input.items, input.isExchange, undefined, opts.abandoned ? 'abandoned' : 'strict');
    if (input.wilayaId) await checkMontageLines(tx, priced.lines, input.wilayaId, WILAYAS[input.wilayaId - 1] ?? '');
    // Recovered drafts can wait for a replacement if the customer's variant was switched off.
    if (!opts.abandoned) {
      const availability = await checkLines(tx, priced.lines.map((l) => ({ productId: l.productId, variantId: l.variantId, qty: l.qty })), null);
      const off = availability.find((l) => l.state === 'off');
      if (off) throw bad(`« ${off.name} » est indisponible. Choisissez un autre produit ou annulez la commande.`);
    }
    if (input.discount > priced.maxDiscount) throw bad(`Remise trop élevée (maximum ${priced.maxDiscount} DA)`);
    // a lower unit price typed by an employee is a discount: together they stay within the products' maximum
    // (prices worked out by Pilotix itself — a landing page, the AI seller — are already the shop's own prices; an order a
    // person types in a chat is a person's)
    if (!ctx.session.isAdmin && !opts.landingId && !opts.agreedPrices && !(opts.conversationId && came !== 'hand') && priced.priceCut + input.discount > priced.maxDiscount)
      throw bad(`Prix trop bas : la baisse de prix et la remise dépassent la remise maximale (${priced.maxDiscount} DA)`);
    // the welcome code (Referral › Code promo): off the products' total, checked before (minimum order); the only discount
    // allowed above the products' maximum
    let promo: { code: string; discount: number } | null = null;
    let promoNote = '';
    if (input.promoCode && normCode(input.promoCode) && !input.isExchange) {
      const ck = await checkPromo(tx, input.promoCode, priced.subtotal, ctx.now());
      if (ck.ok) promo = { code: ck.code, discount: ck.discount };
      else if (opts.promoSoft) promoNote = `Code ${ck.code} pas appliqué : ${PROMO_REASON[ck.reason]}${ck.reason === 'small' ? ` (au moins ${ck.minOrder} DA de produits)` : ''}`;
      else throw bad(`${PROMO_REASON[ck.reason]}${ck.reason === 'small' ? ` (au moins ${ck.minOrder} DA de produits)` : ''}`);
    }
    const allDiscount = orderDiscount(priced.subtotal, input.discount, promo ? promo.discount : null);
    const fee = input.deliveryFee ?? (input.wilayaId ? await deliveryFeeFor(tx, input.wilayaId, input.isStopdesk, priced.grids, priced.weight) : 0);
    const total = priced.subtotal - allDiscount + fee;
    // what the customer orders is kept: the upsell is counted against it (lines marked upsell while typing a call are sold in addition)
    const orig = origOf(priced.lines);
    const up = upsellFor(input.isExchange, orig, input.discount, priced.lines, input.discount, await serviceIds(tx));
    const lines = priced.lines.map((l, k) => ({ ...l, isUpsell: up.flags[k] }));
    const cust = (
      await tx.query(
        `INSERT INTO customers (phone, name, wilaya_id, orders, last_order_at) VALUES ($1,$2,$3,1,now())
         ON CONFLICT (phone) DO UPDATE SET orders = customers.orders + 1, last_order_at = now(),
           name = CASE WHEN $4 THEN customers.name ELSE EXCLUDED.name END, wilaya_id = CASE WHEN $4 THEN customers.wilaya_id ELSE EXCLUDED.wilaya_id END
         RETURNING id, blacklisted, stopdesk_only, delivered`,
        // a landing page or a chat: anyone can type a number, so what they type does not rename the shop's customer
        [phone, input.customerName, input.wilayaId, !!(opts.untrusted || opts.landingId)],
      )
    )[0];
    // a blacklisted number is always checked by a person first, even when the order comes « confirmed » (AI seller)
    // refused 2 parcels: only at the desk. A home delivery is not confirmed by itself (AI seller), a person checks it
    const homeRefused = !!cust.stopdesk_only && !input.isStopdesk;
    // confirmed from the start (the AI seller): the same two checks as « Confirmer » — blocked: a person checks it;
    // a product with nothing left: confirmed « sans stock »
    // who delivers it: the company a person typed, the chosen bureau's, or Pilot's (its rules, or the default company)
    const pick: Pick = input.companyId
      ? { companyId: input.companyId, by: 'hand', rule: null, why: null }
      : await pilotPick(tx, { wilayaId: input.wilayaId ?? null, commune: input.commune ?? null, isStopdesk: !!input.isStopdesk, stopdeskId: input.stopdeskId ?? null, productIds: lines.map((l) => l.productId).filter((x): x is number => !!x) });
    let confWhy: string | null = null;
    let confNoStock = false;
    if (input.confirm) {
      const lc = await checkLines(tx, lines.map((l) => ({ productId: l.productId, variantId: l.variantId ?? null, qty: l.qty })), null);
      const dc = await deliverCheck(tx, { wilayaId: input.wilayaId ?? null, commune: input.commune ?? null, isStopdesk: !!input.isStopdesk, stopdeskId: input.stopdeskId ?? null, companyId: pick.companyId }, ctx);
      confWhy = blockerText('', lc, dc);
      confNoStock = lc.some((l) => l.state === 'empty');
    }
    let conf: ConfStatus =
      cust.blacklisted || (homeRefused && input.confirm) || confWhy ? 'to_check' : input.confirm ? (confNoStock ? 'no_stock' : 'confirmed') : 'new';
    // a number that never received a parcel and looks like a refuser (same device, same name + commune): 🟡, never blocked
    const look = num(cust.delivered) === 0 && !cust.blacklisted
      ? await lookAlikeOf(tx, { phone, name: input.customerName, wilayaId: input.wilayaId, commune: String(input.commune ?? ''), device: opts.device ?? null })
      : null;
    if (guard?.verdict === 'block' && opts.guard === 'check') conf = 'to_check';
    const twin = !input.isExchange ? await activeDuplicate(tx, phone, lines.map((l) => l.productId).filter((x): x is number => !!x), 0, opts.replaces ?? 0) : null;
    if (twin && !opts.abandoned) conf = 'to_check';
    const trustNotes = [twin ? duplicateMessage(twin) : '', homeRefused ? STOPDESK_NOTE : '', look ? lookAlikeNote(look) : '', guard && guard.verdict !== 'allow' ? guardNote(guard, opts.guard!) : '', confWhy ? `Pas confirmée : ${confWhy}` : '', promoNote].filter(Boolean);
    const internalNote = [input.internalNote ?? '', ...trustNotes].filter(Boolean).join('\n') || null;
    const confirmed = conf === 'confirmed';
    // « sans stock » is confirmed too (by this person, now): it only waits for stock before the depot
    const stamped = confirmed || conf === 'no_stock';
    // who works it (routing.ts, owner's rule 26 Nov 2026): the person who typed it keeps it; one that came by itself goes
    // by its channel (a landing page's to the confirmation agency, a chat's to the person in charge of the chat). An
    // exchange parcel of the SAV stays with the store's team, its own agent's when he made it.
    const work = input.isExchange
      ? null
      : await newOrderWork(tx, ctx, { came, conversationId: opts.conversationId ?? null, stamped, landing: LANDING_CAME.includes(came) || opts.landingId != null || !!opts.abandoned });
    const ownNew = !work && ctx.session.roles.includes('confirmation') && !mayOverrideHold(ctx) && ctx.session.profile.agencyId == null;
    const agentId = work ? work.agentId : stamped || ownNew ? me : null;
    const ref = (await tx.query(`SELECT 'PX' || nextval('order_ref_seq') AS r`))[0].r;
    const wh = (await tx.query('SELECT id FROM warehouses WHERE active ORDER BY is_default DESC, id LIMIT 1'))[0];
    const defCompany = pick.companyId;
    const row = (
      await tx.query(
        `INSERT INTO orders (ref, created_by, customer_id, customer_name, phone, phone2, wilaya_id, commune, address, is_stopdesk, stopdesk_id, channel, source, utm,
           conf_status, agent_id, assigned_at, confirmed_at, follow_status, company_id, warehouse_id, subtotal, delivery_fee, discount, total,
           customer_note, delivery_note, internal_note, is_exchange, original_order_id, has_upsell, upsell_value, orig_items, orig_discount, conversation_id, landing_id, adset_id, looks_like_customer_id,
           pilot_by, pilot_rule, pilot_why, came)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27,$28,$29,$30,$31,$32,$33,$34,$35,$36,$37,$38,$39,$40,$41,$42) RETURNING id`,
        [ref, me, cust.id, input.customerName, phone, phone2, input.wilayaId, input.commune, input.address, input.isStopdesk, input.stopdeskId ?? null,
          input.channel, input.source ?? null, input.utm ? JSON.stringify(input.utm) : null,
          conf, agentId, agentId ? new Date(ctx.now()).toISOString() : null, stamped ? new Date(ctx.now()).toISOString() : null,
          confirmed ? 'to_prepare' : null, defCompany, wh?.id ?? null, priced.subtotal, fee, allDiscount, total,
          input.customerNote ?? null, input.deliveryNote ?? null, internalNote, input.isExchange, input.originalOrderId ?? null,
          up.value > 0, up.value, JSON.stringify(orig), input.discount, opts.conversationId ?? null, opts.landingId ?? null, opts.adsetId ?? null, look?.id ?? null,
          pick.by, pick.rule, pick.why, came],
      )
    )[0];
    const oid = num(row.id);
    // unique in the database (orders_ext_order): a second order with this store number is undone here, whole
    if (opts.extOrderId) await tx.query('UPDATE orders SET ext_order_id = $2 WHERE id = $1', [oid, opts.extOrderId]);
    // its commune's number in the official list, beside its name (modules/communelinks, the « 0 faute » plan)
    await setCommuneCode(tx, oid, input.wilayaId ?? null, input.commune ?? null);
    if (promo) {
      await takePromo(tx, promo.code, oid, promo.discount);
      await tx.query('UPDATE orders SET promo_code = $2, promo_discount = $3, awareness = true WHERE id = $1', [oid, promo.code, promo.discount]);
    }
    await insertItems(tx, oid, lines);
    // its agency, for the confirmation and the suivi (routing.ts)
    if (work && (work.confAgencyId !== null || work.followAgencyId !== null))
      await tx.query('UPDATE orders SET conf_agency_id = $2, follow_agency_id = $3, route_product_id = $4 WHERE id = $1', [oid, work.confAgencyId, work.followAgencyId, lines[0]?.productId ?? null]);
    // an order that came by itself says where from (« Page de vente « velo-star » », « Dellal · Messenger »), never the
    // account the server works with; one a person typed in a chat (the Community manager) shows that person
    const made =
      opts.by ??
      (came === 'hand' && opts.conversationId != null ? null : autoSourceOf({
        landing: opts.landingId != null || !!opts.abandoned,
        chat: opts.conversationId != null,
        lead: !!(input.utm as Record<string, unknown> | null | undefined)?.leadgen_id,
        sheet: !!opts.sheet,
        site: input.via === 'api',
        source: input.source ?? null,
      }));
    const by = made ? { by: made } : undefined;
    await addEvent(tx, oid, me, 'created', null, conf, input.isExchange ? `Échange de la commande #${input.originalOrderId}` : null, by);
    if (confirmed) await addEvent(tx, oid, me, 'follow_status', null, 'to_prepare', null, by);
    for (const n of trustNotes) await addEvent(tx, oid, null, 'note', null, 'event', n);
    // Meta (a Messenger / Instagram chat's order, or a WhatsApp one from a « Click to WhatsApp » ad): « at order », or made
    // already confirmed with « at confirmation »
    if (opts.conversationId && !input.isExchange) {
      const at = (await landingSettings(tx)).purchaseAt;
      if (at === 'order' || (at === 'confirmed' && confirmed)) await queueChatPurchase(tx, oid, ctx.now());
      // « Lead »: the customer gave his number in the chat and the order is in (what a page's sent form is)
      await queueChatEvent(tx, oid, 'Lead', ctx.now());
    }
    // Pilot Automations: "we received your order" (or "confirmed")
    if (!opts.silent) await onOrderCreated(tx, { id: oid, phone, conf_status: conf, is_exchange: input.isExchange }, ctx.now());
    return getOrder(ctx, oid, tx, opts.savAccess);
  });
  // made already confirmed (by an agent): a « Risqué » customer is kept like « Confirmer quand même »
  if (!order.isExchange && (order.confStatus === 'confirmed' || order.confStatus === 'no_stock')) await recordRiskConfirms(ctx, [order.id], me, db);
  // made already confirmed by its agent: his chef goes into its agent manager box now (ordermanagers.ts › boxAtLock)
  if (db === ctx.db && !order.isExchange && order.agentId && (order.confStatus === 'confirmed' || order.confStatus === 'no_stock'))
    await boxAtLock(ctx, [order.id], 'conf').catch((e) => console.error(`[agent manager] box of a new confirmed order: ${(e as Error)?.message ?? e}`));
  // an order that came by itself (the shop's site, a conversation of Pilot Message): the people who confirm
  // hear of it, in this boutique and in their other ones (a landing page says it itself)
  const byItself = !input.isExchange && !opts.landingId && (input.via === 'api' || !!opts.conversationId);
  ctx.emit({ type: 'orders', ...(byItself ? { id: order.id, data: { created: { ref: order.ref, channel: order.channel, agency: order.confAgencyId ?? null } } } : {}) });
  // Affectation automatique: an order to call gets its agent at once (when the shop turned it on) — not inside the
  // caller's own transaction (a page left open, a restored order): the job every minute gives that one
  return db === ctx.db && !input.isExchange ? finishCreatedOrder(ctx, order) : order;
}

export async function finishCreatedOrder(ctx: Ctx, order: Order): Promise<Order> {
  if (order.confAgencyId) await tellDelegated(ctx, order.confAgencyId, 'confirmation', order.id).catch(() => {});
  if (order.followAgencyId) await tellDelegated(ctx, order.followAgencyId, 'suivi', order.id).catch(() => {});
  if (!order.agentId && (CONF_TODO as string[]).includes(order.confStatus)) {
    const r = await assignNow(ctx, 'conf', order.id);
    if (r?.assigned) return getOrder(ctx, order.id);
  }
  return order;
}

// ---------------------------------------------------------------- a parcel in a livreur's hands
/**
 * Our own livreur scanned it (« Ma tournée » › Prendre): it is in his hands and its cash is his. From then on nobody
 * (not even an admin) moves it, edits it, cancels it or gives it to someone else: the only thing asked is
 * « Demander le retour » (« En retour »), then the depot scans it back. He alone marks it Livrée / Échec / En retour.
 */
const IN_HANDS = ['out_for_delivery', 'failed', 'alert', 'in_exchange', 'returning'];
export async function inHands(db: Db, ids: number[]): Promise<{ id: number; ref: string; livreurId: number; name: string; status: string }[]> {
  if (!ids.length) return [];
  const rows = await db.query(
    `SELECT o.id, o.ref, o.livreur_id, o.follow_status, p.name FROM orders o JOIN delivery_companies c ON c.id = o.company_id JOIN profiles p ON p.id = o.livreur_id
      WHERE o.id = ANY($1) AND c.kind = 'own' AND o.follow_status = ANY($2) AND NOT o.cashed`,
    [ids, IN_HANDS],
  );
  return rows.map((r: any) => ({ id: num(r.id), ref: r.ref as string, livreurId: num(r.livreur_id), name: r.name as string, status: r.follow_status as string }));
}
export const handsText = (h: { ref: string; name: string }) => `${h.ref} est dans les mains de ${h.name} : rien ne change. Seul « Demander le retour » est possible.`;
/** Refuses any change on these orders while one is in a livreur's hands (except by that livreur himself, when allowed). */
export async function guardHands(ctx: Ctx, ids: number[], holderMay = false) {
  for (const h of await inHands(ctx.db, ids)) if (!(holderMay && h.livreurId === ctx.session.profile.id)) throw bad(handsText(h));
}

export const UpdateInput = partial3(OrderInput).omit({ confirm: true }).extend({ id, version: z.number().int().min(1).optional(), customerName: z.string().trim().max(ORDER_LIMITS.customerNameMax).optional() });

/** « Nouvelle commande »: also from a chat of Pilot Message (its « Créer la commande »), the conversation it is typed in. */
const CreateInput = OrderInput.extend({
  conversationId: id.nullable().optional(),
  /** the store's own order number, given only by the server's store webhook (via « api », as the shop's system account) */
  extOrderId: z.string().min(3).max(200).optional(),
});

/**
 * The chat of Pilot Message an order is typed in, for the people who work the chats (the sellers, the Community manager):
 * its id, its channel as an order's, its source (« Chat Messenger · pub 1202… ») and the ad that started it.
 */
async function chatToOrder(ctx: Ctx, conversationId: number) {
  if (!hasRole(ctx.session, 'confirmation', 'cm')) throw forbidden('Seules les personnes qui répondent aux messages créent la commande d’un chat');
  const c = (await ctx.db.query(`SELECT id, channel, source FROM conversations WHERE id = $1 AND channel <> 'test'`, [conversationId]))[0];
  if (!c) throw notFound('Conversation introuvable');
  const channel = CHAT_ORDER_CHANNEL[String(c.channel)];
  if (!channel) throw bad('Cette conversation ne peut pas donner une commande');
  // the ad of a « send message » ad, as Dellal keeps it on its orders (dellal.ts: chatAdOf), read here without importing Dellal
  const adId = String(c.source ?? '').match(/^pub (\d{6,30})\b/)?.[1] ?? null;
  const adsetId = adId ? ((await ctx.db.query('SELECT adset_id FROM ads WHERE id = $1', [adId]))[0]?.adset_id ?? null) : null;
  const utm = adId ? { utm_source: 'facebook', utm_medium: 'chat', ad_id: adId, ...(adsetId ? { adset_id: String(adsetId) } : {}) } : null;
  return { id: num(c.id), channel, source: `Chat ${CHAT_NAMES[String(c.channel)] ?? c.channel}${c.source ? ` · ${String(c.source)}` : ''}`.slice(0, 120), utm, adsetId: adsetId ? String(adsetId) : null };
}

/**
 * The products and the remise of a change: the new lines, the subtotal, the remise — refused when the price cuts and
 * the remise go over what the products allow. A cut is counted from what the customer first ordered (or the
 * catalogue), never from a price an agent already lowered: saving again and again does not go lower.
 */
async function priceChange(db: Db, cur: any, input: z.infer<typeof UpdateInput>, isAdmin: boolean, abandoned: boolean) {
  let subtotal = num(cur.subtotal);
  let maxDiscount = Infinity;
  let priceCut = 0;
  const recount = !!input.items || input.discount !== undefined;
  const old = recount
    ? (await db.query('SELECT id, product_id, variant_id, qty, unit_price, is_upsell, for_product_id FROM order_items WHERE order_id = $1 ORDER BY id', [input.id])).map((r: any) => ({ id: num(r.id), productId: num(r.product_id), variantId: numOrNull(r.variant_id), qty: num(r.qty), unitPrice: num(r.unit_price), isUpsell: !!r.is_upsell, forProductId: numOrNull(r.for_product_id) }))
    : [];
  const first = new Map((readOrig(cur.orig_items) ?? origOf(old)).map((l) => [`${l.productId}:${l.variantId ?? ''}`, l.unitPrice]));
  let lines: OrderItem[] | null = null;
  if (input.items) {
    const priced = await priceItems(db, input.items, !!cur.is_exchange, first, abandoned ? 'abandoned' : 'strict');
    const wid = input.wilayaId ?? num(cur.wilaya_id);
    await checkMontageLines(db, priced.lines, wid, WILAYAS[wid - 1] ?? '');
    lines = priced.lines;
    subtotal = priced.subtotal;
    maxDiscount = priced.maxDiscount;
    priceCut = priced.priceCut;
  } else if (input.discount !== undefined && old.length) {
    // only the discount changes: still capped by the products, the cuts already on their prices counted
    const priced = await priceItems(db, old, !!cur.is_exchange, first, 'optional');
    maxDiscount = priced.maxDiscount;
    priceCut = priced.priceCut;
  }
  // the wilaya changes and the products stay: their montage must still be possible there
  if (!input.items && input.wilayaId !== undefined && input.wilayaId !== num(cur.wilaya_id)) {
    const mounted = (await db.query('SELECT product_id, for_product_id, name FROM order_items WHERE order_id = $1', [input.id])).map((r: any) => ({ productId: num(r.product_id), forProductId: numOrNull(r.for_product_id), name: String(r.name) }));
    await checkMontageLines(db, mounted, input.wilayaId, WILAYAS[input.wilayaId - 1] ?? '');
  }
  // the welcome code (Referral › Code promo) apart: `discount` here is the other remise, the code's is added and may go
  // above the products' maximum. The code kept is worked out again on the new products' total.
  const curCode = cur.promo_code ? String(cur.promo_code) : null;
  const wantCode = input.promoCode === undefined ? curCode : input.promoCode ? normCode(input.promoCode) || null : null;
  let promo: { code: string; discount: number } | null = null;
  if (wantCode && !cur.is_exchange) {
    const ck = await checkPromo(db, wantCode, subtotal, Date.now(), num(cur.id));
    if (!ck.ok) throw bad(`${PROMO_REASON[ck.reason]}${ck.reason === 'small' ? ` (au moins ${ck.minOrder} DA de produits)` : ''}`);
    promo = { code: ck.code, discount: ck.discount };
  }
  const other = input.discount ?? Math.max(0, num(cur.discount) - num(cur.promo_discount));
  if (other > maxDiscount) throw bad(`Remise trop élevée (maximum ${maxDiscount} DA)`);
  if (!isAdmin && priceCut + other > maxDiscount) throw bad(`Prix trop bas : la baisse de prix et la remise dépassent la remise maximale (${maxDiscount} DA)`);
  const discount = orderDiscount(subtotal, other, promo ? promo.discount : null);
  return { old, lines, subtotal, discount, promo, dropCode: curCode && curCode !== (promo?.code ?? null) ? curCode : null };
}

/**
 * What a change would be refused for, checked before its parcel is cancelled at the courier (a parcel deleted for a
 * change that then fails would leave with a dead label).
 */
async function precheckUpdate(ctx: Ctx, input: z.infer<typeof UpdateInput>) {
  if (input.phone !== undefined && !normalizePhone(input.phone)) throw bad('Numéro de téléphone algérien invalide');
  const cur = (await ctx.db.query('SELECT * FROM orders WHERE id = $1', [input.id]))[0];
  if (!cur) throw notFound('Commande introuvable');
  if (input.version && num(cur.version) !== input.version) throw bad('Cette commande a été modifiée par quelqu’un d’autre. Rechargez-la.');
  const abandoned = isAbandonedCheckout(cur.source) && CONF_TODO.includes(cur.conf_status);
  if (!abandoned && input.customerName !== undefined && input.customerName.length < 2) throw bad('Indiquez le nom du client');
  if (!abandoned && input.isStopdesk === true && !(input.stopdeskId ?? (input.stopdeskId === undefined ? cur.stopdesk_id : null))) throw bad('Livraison au bureau : choisissez le bureau.');
  await priceChange(ctx.db, cur, input, ctx.session.isAdmin, abandoned);
}

/**
 * Utilisateurs › Rôles: « Modifier le client et l’adresse » and « Changer les produits et les prix » are two buttons;
 * only what really changes counts (the form always sends everything).
 */
async function needEditRights(ctx: Ctx, tx: Db, cur: any, input: z.infer<typeof UpdateInput>) {
  if (ctx.session.isAdmin) return;
  const t = (x: unknown) => String(x ?? '').trim();
  const n = (x: unknown) => (x == null || x === '' ? null : Number(x));
  const differs = (k: keyof typeof input, col: string, norm: (x: any) => unknown) => input[k] !== undefined && norm(input[k]) !== norm(cur[col]);
  const customer =
    differs('customerName', 'customer_name', t) ||
    (input.phone !== undefined && normalizePhone(input.phone) !== cur.phone) ||
    differs('phone2', 'phone2', (x) => (t(x) ? normalizePhone(t(x)) ?? t(x) : null)) ||
    differs('wilayaId', 'wilaya_id', n) ||
    differs('commune', 'commune', t) ||
    differs('address', 'address', t) ||
    differs('isStopdesk', 'is_stopdesk', (x) => !!x) ||
    (input.isStopdesk !== false && differs('stopdeskId', 'stopdesk_id', n));
  let products = differs('deliveryFee', 'delivery_fee', n) || (input.discount !== undefined && input.discount + num(cur.promo_discount) !== num(cur.discount));
  if (!products && input.items) {
    const key = (l: { productId: number; variantId?: number | null; qty: number; unitPrice?: number | null }, price: boolean) =>
      `${l.productId}:${l.variantId ?? ''}:${l.qty}${price ? `:${l.unitPrice ?? ''}` : ''}`;
    const now = (await tx.query('SELECT product_id, variant_id, qty, unit_price FROM order_items WHERE order_id = $1', [input.id])).map((r: any) => ({
      productId: num(r.product_id),
      variantId: numOrNull(r.variant_id),
      qty: num(r.qty),
      unitPrice: num(r.unit_price),
    }));
    // a price the form does not send stays what it was
    const priced = input.items.every((l) => l.unitPrice !== undefined);
    products = JSON.stringify(input.items.map((l) => key(l, priced)).sort()) !== JSON.stringify(now.map((l) => key(l, priced)).sort());
  }
  if (customer) await needRight(ctx, 'act:orders.customer', 'Votre rôle ne change pas le client ni l’adresse dans cette boutique (Utilisateurs › Rôles)');
  if (products) await needRight(ctx, 'act:orders.items', 'Votre rôle ne change pas les produits ni les prix dans cette boutique (Utilisateurs › Rôles)');
}

export async function updateOrder(ctx: Ctx, input: z.infer<typeof UpdateInput>): Promise<Order> {
  await guardHands(ctx, [input.id]);
  await guardTree(ctx, [input.id]);
  await precheckUpdate(ctx, input);
  const cancelled = await cancelBeforeMove(ctx, input);
  const order = await ctx.db.tx(async (tx) => {
    const cur = (await tx.query('SELECT * FROM orders WHERE id = $1 FOR UPDATE', [input.id]))[0];
    if (!cur) throw notFound('Commande introuvable');
    if (input.version && num(cur.version) !== input.version) throw bad('Cette commande a été modifiée par quelqu’un d’autre. Rechargez-la.');
    await needEditRights(ctx, tx, cur, input);
    const locked = cur.follow_status && FOLLOW_LOCKED.includes(cur.follow_status);
    if (locked && input.items) throw bad('Commande déjà partie : produits non modifiables');
    // the money and the place of a parcel a courier already has (API) or of a cashed order are frozen here: the
    // courier would still collect the old amount. Such changes go through « Modifier le colis » (sent to the company).
    const atCourier = !!cur.tracking && API_COURIER_KINDS.includes((await tx.query('SELECT kind FROM delivery_companies WHERE id = $1', [cur.company_id]))[0]?.kind ?? '');
    // a parcel that left with the shop's own livreur: he collects what the order said when it left; only the
    // administrator changes that amount afterwards (otherwise the cash « owed » could shrink after he collected it)
    const leftWithLivreur = !!cur.shipped_at && !ctx.session.isAdmin;
    if (atCourier || cur.cashed || leftWithLivreur) {
      const differs = (k: keyof typeof input, col: string, norm: (x: any) => any = (x) => x) => input[k] !== undefined && norm(input[k]) !== norm(cur[col]);
      const n = (x: any) => (x == null ? null : Number(x));
      const t = (x: any) => String(x ?? '').trim();
      // the form always sends the products: only a real change counts
      let itemsChanged = false;
      if (input.items) {
        const key = (l: { productId: number; variantId?: number | null; qty: number }) => `${l.productId}:${l.variantId ?? ''}:${l.qty}`;
        const now = (await tx.query('SELECT product_id, variant_id, qty FROM order_items WHERE order_id = $1', [input.id])).map((r: any) => key({ productId: num(r.product_id), variantId: numOrNull(r.variant_id), qty: num(r.qty) })).sort();
        itemsChanged = JSON.stringify(input.items.map(key).sort()) !== JSON.stringify(now);
      }
      // the remise the form sends is the one besides the welcome code
      const discountMoved = input.discount !== undefined && input.discount + num(cur.promo_discount) !== num(cur.discount);
      const codeMoved = input.promoCode !== undefined && (input.promoCode ? normCode(input.promoCode) : null) !== (cur.promo_code ?? null);
      const moneyOrPlace =
        itemsChanged || discountMoved || codeMoved || differs('deliveryFee', 'delivery_fee', n) || differs('wilayaId', 'wilaya_id', n) ||
        differs('commune', 'commune', t) || (atCourier && differs('address', 'address', t)) || differs('isStopdesk', 'is_stopdesk', (x) => !!x) || differs('stopdeskId', 'stopdesk_id', n);
      if (moneyOrPlace)
        throw bad(
          cur.cashed ? 'Commande déjà encaissée : montant et adresse ne changent plus'
          : atCourier ? 'Colis déjà chez la société : changez le montant ou l’adresse avec « Modifier le colis »'
          : 'Colis déjà parti : seul l’administrateur change le montant ou l’adresse',
        );
    }
    const phone = input.phone !== undefined ? normalizePhone(input.phone) : cur.phone;
    if (!phone) throw bad('Numéro de téléphone algérien invalide');
    // the depot still holds this order: what it looked like before (for the red alert of the depot)
    const depotWatch = alertsDepot(ctx, cur.follow_status);
    // its products before the change (the problems report reads who changed what: modules/faults.ts)
    const oldItems = itemsText(await tx.query('SELECT name, variant_title, qty FROM order_items WHERE order_id = $1 ORDER BY id', [input.id]));
    const before = depotWatch
      ? { items: oldItems, company: cur.company_id ? ((await tx.query('SELECT name FROM delivery_companies WHERE id = $1', [cur.company_id]))[0]?.name ?? '') : '' }
      : null;
    // a bureau delivery needs its bureau (stop desk); going back home forgets it
    const abandoned = isAbandonedCheckout(cur.source) && CONF_TODO.includes(cur.conf_status);
    if (!abandoned && input.customerName !== undefined && input.customerName.length < 2) throw bad('Indiquez le nom du client');
    if (!abandoned && input.isStopdesk === true && !(input.stopdeskId ?? (input.stopdeskId === undefined ? cur.stopdesk_id : null))) throw bad('Livraison au bureau : choisissez le bureau.');
    if (input.isStopdesk === false && input.stopdeskId === undefined) input = { ...input, stopdeskId: null };

    const recount = !!input.items || input.discount !== undefined || input.promoCode !== undefined;
    const { old, lines, subtotal, discount, promo, dropCode } = await priceChange(tx, cur, input, ctx.session.isAdmin, abandoned);
    // the welcome code: the one taken off goes back to its person (unused), the new one is taken by this order
    if (dropCode) await tx.query(`UPDATE promo_codes SET status = 'sent', order_id = NULL, used_at = NULL, discount = NULL WHERE code = $1 AND order_id = $2`, [dropCode, input.id]);
    if (promo) await takePromo(tx, promo.code, input.id, promo.discount);
    if (promo || dropCode)
      await tx.query('UPDATE orders SET promo_code = $2::text, promo_discount = $3::int, awareness = awareness OR $2::text IS NOT NULL WHERE id = $1', [input.id, promo?.code ?? null, promo?.discount ?? 0]);
    // against what the customer first ordered (an order made before it was kept: its lines not marked upsell, now kept)
    const kept = readOrig(cur.orig_items);
    const orig = kept ?? origOf(old);
    const origDiscount = kept ? num(cur.orig_discount) : num(cur.discount);
    let up = { value: num(cur.upsell_value), flags: [] as boolean[] };
    if (recount) {
      const now: OrigLine[] = lines ?? old;
      up = upsellFor(!!cur.is_exchange, orig, origDiscount, now, discount, await serviceIds(tx));
      if (lines) {
        const had = cur.follow_status === 'to_prepare'
          ? (await tx.query('SELECT product_id, variant_id, picked_qty FROM order_items WHERE order_id = $1 AND picked_qty > 0', [input.id])).map((r: any) => ({ productId: num(r.product_id), variantId: numOrNull(r.variant_id), picked: num(r.picked_qty) }))
          : [];
        await tx.query('DELETE FROM order_items WHERE order_id = $1', [input.id]);
        await insertItems(tx, input.id, lines.map((l, k) => ({ ...l, isUpsell: up.flags[k] })));
        await keepPicked(tx, input.id, had);
      } else if (old.length) {
        await tx.query('UPDATE order_items i SET is_upsell = f.up FROM unnest($1::bigint[], $2::boolean[]) AS f(id, up) WHERE i.id = f.id', [old.map((l) => l.id), up.flags]);
      }
    }
    const fee = input.deliveryFee ?? num(cur.delivery_fee);
    const v = <T>(k: keyof typeof input, col: string): T => (input[k] !== undefined ? (input[k] as T) : cur[col]);
    // the company: a person changing it (when the Préférences allow it), the chosen bureau's, or Pilot again when the
    // place or the products change (until the products are picked; never on an order given by hand)
    const was = numOrNull(cur.company_id);
    const want = input.companyId !== undefined ? (input.companyId ?? null) : was;
    const nextIsDesk = !!v<boolean>('isStopdesk', 'is_stopdesk');
    const nextDesk = nextIsDesk ? numOrNull(v<number | null>('stopdeskId', 'stopdesk_id')) : null;
    let pick: Pick | null = null;
    if (want !== was) {
      const deskCo = nextDesk ? numOrNull((await tx.query('SELECT company_id FROM stopdesks WHERE id = $1', [nextDesk]))[0]?.company_id) : null;
      if (deskCo !== null && deskCo === want) pick = { companyId: want, by: 'bureau', rule: null, why: null };
      else {
        const why = await companyLock(ctx, tx, cur);
        if (why) throw bad(why);
        pick = { companyId: want, by: 'hand', rule: null, why: null };
      }
    } else {
      const ids = (ls: { productId: number | null }[]) => [...new Set(ls.map((l) => l.productId).filter(Boolean))].sort().join(',');
      const itemsMoved = !!lines && ids(lines) !== ids(old);
      const placeMoved =
        (input.wilayaId !== undefined && input.wilayaId !== numOrNull(cur.wilaya_id)) ||
        (input.commune !== undefined && String(input.commune ?? '').trim().toLowerCase() !== String(cur.commune ?? '').trim().toLowerCase()) ||
        (input.isStopdesk !== undefined && !!input.isStopdesk !== !!cur.is_stopdesk) ||
        (input.stopdeskId !== undefined && (input.stopdeskId ?? null) !== numOrNull(cur.stopdesk_id));
      if ((itemsMoved || placeMoved) && (await pilotMayRun(tx, cur))) {
        const pids = (await tx.query('SELECT DISTINCT product_id FROM order_items WHERE order_id = $1 AND product_id IS NOT NULL', [input.id])).map((r: any) => num(r.product_id));
        pick = await pilotPick(tx, { wilayaId: numOrNull(v('wilayaId', 'wilaya_id')), commune: v<string | null>('commune', 'commune') ?? null, isStopdesk: nextIsDesk, stopdeskId: nextDesk, productIds: pids });
      }
    }
    const companyNow = pick ? pick.companyId : want;
    await tx.query(
      `UPDATE orders SET customer_name=$2, phone=$3, phone2=$4, wilaya_id=$5, commune=$6, address=$7, is_stopdesk=$8, stopdesk_id=$9, company_id=$10,
         channel=$11, subtotal=$12, delivery_fee=$13, discount=$14, total=$15, customer_note=$16, delivery_note=$17, internal_note=$18,
         has_upsell = $19 > 0, upsell_value = $19, orig_items = COALESCE(orig_items, $20::jsonb),
         orig_discount = CASE WHEN orig_items IS NULL THEN $21 ELSE orig_discount END, updated_at=now(), version=version+1 WHERE id=$1`,
      [input.id, v('customerName', 'customer_name'), phone, input.phone2 !== undefined ? (input.phone2 ? normalizePhone(input.phone2) : null) : cur.phone2,
        v('wilayaId', 'wilaya_id'), v('commune', 'commune'), v('address', 'address'), v('isStopdesk', 'is_stopdesk'), v('stopdeskId', 'stopdesk_id'),
        companyNow, v('channel', 'channel'), subtotal, fee, discount, subtotal - discount + fee,
        v('customerNote', 'customer_note'), v('deliveryNote', 'delivery_note'), v('internalNote', 'internal_note'),
        up.value, JSON.stringify(orig), origDiscount],
    );
    // its commune's number in the official list, beside its name (modules/communelinks)
    await setCommuneCode(tx, input.id, numOrNull(v('wilayaId', 'wilaya_id')), v<string | null>('commune', 'commune') ?? null);
    // a new number: the order belongs to that number's customer (its blacklist, its stop-desk rule, its refusals, its
    // score) — a blacklisted number is checked by a person first, as when an order comes in
    if (phone !== cur.phone) {
      const c = (
        await tx.query(
          `INSERT INTO customers (phone, name, wilaya_id, orders, last_order_at) VALUES ($1, $2, $3, 1, now())
           ON CONFLICT (phone) DO UPDATE SET orders = customers.orders + 1, last_order_at = now() RETURNING id, blacklisted`,
          [phone, v('customerName', 'customer_name'), v('wilayaId', 'wilaya_id')],
        )
      )[0];
      if (num(c.id) !== num(cur.customer_id)) {
        await tx.query('UPDATE orders SET customer_id = $2 WHERE id = $1', [input.id, c.id]);
        if (cur.customer_id) await tx.query('UPDATE customers SET orders = GREATEST(0, orders - 1) WHERE id = $1', [cur.customer_id]);
        if (c.blacklisted && (CONF_TODO as string[]).includes(cur.conf_status) && cur.conf_status !== 'to_check') {
          await tx.query(`UPDATE orders SET conf_status = 'to_check' WHERE id = $1`, [input.id]);
          await addEvent(tx, input.id, ctx.session.profile.id, 'conf_status', cur.conf_status, 'to_check', 'Nouveau numéro : ce client est en liste noire, à vérifier');
        }
      } else await tx.query('UPDATE customers SET orders = GREATEST(0, orders - 1) WHERE id = $1', [c.id]);
    }
    if (pick) {
      const moved = pick.companyId !== was;
      await tx.query(
        'UPDATE orders SET pilot_by = $2, pilot_rule = $3, pilot_why = $4, livreur_id = CASE WHEN $5 THEN NULL ELSE livreur_id END WHERE id = $1',
        [input.id, pick.by, pick.rule, pick.why, moved],
      );
      const person = pick.by === 'hand' || pick.by === 'bureau';
      if (moved) await addEvent(tx, input.id, person ? ctx.session.profile.id : null, 'company', was ? String(was) : null, pick.companyId ? String(pick.companyId) : null, pick.by === 'bureau' ? 'Bureau choisi' : person ? null : 'Pilot');
    }
    // the history keeps what the money was and became (who lowered a total, and by how much)
    const newTotal = subtotal - discount + fee;
    const moneyNote = newTotal !== num(cur.total) ? `Total ${num(cur.total)} → ${newTotal} DA (remise ${num(cur.discount)} → ${discount}, livraison ${num(cur.delivery_fee)} → ${fee})` : null;
    await addEvent(tx, input.id, ctx.session.profile.id, 'edit', moneyNote ? String(num(cur.total)) : null, moneyNote ? String(newTotal) : null, moneyNote);
    const after = await getOrder(ctx, input.id, tx);
    // what this change touched, kept with it in the history: who wrote the commune, the address, the phone or the
    // products last decides who is responsible when they were wrong (modules/faults.ts, the owner's rule, 25 Nov 2026)
    const touched = [
      String(cur.wilaya_id ?? '') !== String(after.wilayaId ?? '') || String(cur.commune ?? '').trim() !== String(after.commune ?? '').trim() ? 'place' : '',
      !!cur.is_stopdesk !== !!after.isStopdesk || String(cur.stopdesk_id ?? '') !== String(after.stopdeskId ?? '') ? 'desk' : '',
      String(cur.address ?? '').trim() !== String(after.address ?? '').trim() ? 'address' : '',
      String(cur.phone ?? '') !== String(after.phone ?? '') ? 'phone' : '',
      oldItems !== itemsText(after.items) ? 'items' : '',
    ].filter(Boolean);
    if (touched.length)
      await tx.query(
        `UPDATE order_events SET data = coalesce(data, '{}'::jsonb) || jsonb_build_object('fields', $2::jsonb)
         WHERE order_id = $1 AND kind = 'edit' AND id = (SELECT max(id) FROM order_events WHERE order_id = $1 AND kind = 'edit')`,
        [input.id, JSON.stringify(touched)],
      );
    if (before) {
      const place = (o: { wilayaId: number; commune: string; isStopdesk: boolean; stopdeskName?: string | null }) => `${String(o.wilayaId).padStart(2, '0')} · ${o.commune}${o.isStopdesk ? ` · bureau${o.stopdeskName ? ` ${o.stopdeskName}` : ''}` : ''}`;
      const was = { wilayaId: num(cur.wilaya_id), commune: String(cur.commune ?? ''), isStopdesk: !!cur.is_stopdesk, stopdeskName: cur.stopdesk_id ? ((await tx.query('SELECT name FROM stopdesks WHERE id = $1', [cur.stopdesk_id]))[0]?.name ?? null) : null };
      const nowCompany = after.companyId ? ((await tx.query('SELECT name FROM delivery_companies WHERE id = $1', [after.companyId]))[0]?.name ?? '') : '';
      const ch: DepotChange[] = [];
      const add = (field: DepotChange['field'], from: unknown, to: unknown) => {
        const f = String(from ?? '').trim();
        const tt = String(to ?? '').trim();
        if (f !== tt) ch.push({ field, from: f || '—', to: tt || '—' });
      };
      add('items', before.items, itemsText(after.items));
      add('customer', cur.customer_name, after.customerName);
      add('phone', cur.phone, after.phone);
      add('phone2', cur.phone2, after.phone2);
      add('place', place(was), place({ wilayaId: after.wilayaId, commune: after.commune, isStopdesk: after.isStopdesk, stopdeskName: after.stopdeskId ? ((await tx.query('SELECT name FROM stopdesks WHERE id = $1', [after.stopdeskId]))[0]?.name ?? null) : null }));
      add('address', cur.address, after.address);
      add('company', before.company, nowCompany);
      add('total', `${num(cur.total)} DA`, `${after.total} DA`);
      add('note', cur.delivery_note, after.deliveryNote);
      // (the label the parcel could carry before this change: a company with an API and no tracking number yet = none)
      await addDepotAlert(tx, ctx, input.id, cur.follow_status, 'edit', ch, cancelled, !!cancelled || (await mayHaveLabel(tx, cur.company_id, cur.tracking)));
    }
    return after;
  });
  if (cancelled) await sendToNewCompany(ctx, order.id);
  ctx.emit({ type: 'order', id: order.id });
  return cancelled ? getOrder(ctx, order.id) : order;
}

/**
 * A parcel already made at a company, still in the depot, whose company, products or phone change (order form): the
 * parcel is deleted at the company first, so its old label can never leave; a new one is made after the change (new
 * tracking, new label) and the depot's alert asks for one scan of the old label. (The price and the address go through
 * « Modifier le colis », a change request to the company.) A parcel that already left the depot keeps its company; a
 * company that refuses the cancel keeps the parcel too (with its reason).
 */
async function cancelBeforeMove(
  ctx: Ctx,
  input: { id: number; companyId?: number | null; version?: number; phone?: string; phone2?: string | null; items?: { productId: number; variantId?: number | null; qty: number }[] },
): Promise<string | null> {
  const cur = (
    await ctx.db.query(
      `SELECT o.id, o.ref, o.company_id, o.tracking, o.shipped_at, o.pilot_by, o.version, o.phone, o.phone2, c.kind
         FROM orders o LEFT JOIN delivery_companies c ON c.id = o.company_id WHERE o.id = $1`,
      [input.id],
    )
  )[0];
  if (!cur || !cur.tracking || !cur.company_id) return null;
  const moves = input.companyId !== undefined && num(cur.company_id) !== (input.companyId ?? 0);
  let remake = false;
  if (!cur.shipped_at && API_COURIER_KINDS.includes(cur.kind)) {
    const ph = (x: string | null | undefined) => (x ? normalizePhone(x) ?? x : null);
    const phoneMoves = (input.phone !== undefined && ph(input.phone) !== cur.phone) || (input.phone2 !== undefined && ph(input.phone2) !== (cur.phone2 ?? null));
    let itemsMove = false;
    if (input.items) {
      // the form always sends the products: only a real change counts
      const key = (l: { productId: number; variantId?: number | null; qty: number }) => `${l.productId}:${l.variantId ?? ''}:${l.qty}`;
      const now = (await ctx.db.query('SELECT product_id, variant_id, qty FROM order_items WHERE order_id = $1', [input.id])).map((r: any) => key({ productId: num(r.product_id), variantId: numOrNull(r.variant_id), qty: num(r.qty) })).sort();
      itemsMove = JSON.stringify(input.items.map(key).sort()) !== JSON.stringify(now);
    }
    remake = phoneMoves || itemsMove;
  }
  if (!moves && !remake) return null;
  if (input.version && num(cur.version) !== input.version) throw bad('Cette commande a été modifiée par quelqu’un d’autre. Rechargez-la.');
  if (cur.shipped_at) throw bad('Colis déjà parti du dépôt : sa société de livraison ne change plus');
  if (moves) {
    const why = await companyLock(ctx, ctx.db, cur);
    if (why) throw bad(why);
  }
  await (await import('./delivery')).cancelParcel(ctx, input.id);
  // the cancel moved the version on: the form's version stays valid for the change that follows
  if (input.version) input.version = num((await ctx.db.query('SELECT version FROM orders WHERE id = $1', [input.id]))[0].version);
  return cur.tracking as string;
}

/**
 * After that change, a parcel still in « En dispatch » is made again at once at its company (when it has an API): its
 * new tracking (and label) replaces the old one. A refusal stays in « En dispatch » with its reason.
 */
async function sendToNewCompany(ctx: Ctx, orderId: number) {
  const o = (await ctx.db.query('SELECT follow_status FROM orders WHERE id = $1', [orderId]))[0];
  if (o?.follow_status !== 'prepared') return;
  const { asDepot, dispatchOrders } = await import('./dispatch');
  await dispatchOrders(asDepot(ctx), [orderId]);
}

// ---------------------------------------------------------------- statuses
export const ConfInput = z.object({
  ids,
  status: z.enum(CONF_STATUSES),
  note: z.string().max(ORDER_LIMITS.statusNoteMax).nullable().optional(),
  messageSentVia: z.enum(['whatsapp', 'sms']).nullable().optional(),
  /** the cancel message's link: its short code (/r/<code>, since 25 Nov 2026) or an older long token (/reorder/<id>/<64 hex>) */
  reorderToken: z.string().regex(/^(?:[a-f0-9]{64}|[A-Za-z0-9]{10})$/).optional(),
  reason: z.string().max(200).nullable().optional(),
  nextCallAt: dateStr.nullable().optional(),
  clientId: z.string().min(8).max(64).optional(),
  /** Requested attempt number from older clients. The next attempt is calculated from the saved count. */
  tryN: z.number().int().min(1).max(ORDER_LIMITS.tryMax).optional(),
  /**
   * « Doublon » (the owner, 3 Dec 2026): confirming one order whose client has another order still alive needs the
   * agent's choice, made in the compare window. `doublon`: this one is the real order, the others still being confirmed
   * become « Doublon » (in every team of the seller: the first one to confirm wins). `both`: the client wants both.
   */
  dup: z.enum(['doublon', 'both']).optional(),
});

export const reorderHash = async (token: string) => Array.from(
  new Uint8Array(await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(token))),
  (byte) => byte.toString(16).padStart(2, '0'),
).join('');

/**
 * The cancel message's short link (owner, 25 Nov 2026: « use small link »): https://<the shop's domain>/r/<code>, 10
 * letters and digits (59 bits: never guessed). reorder_links keeps its sha256 and its order (migrations/136).
 */
export const REORDER_CODE_RE = /^[A-Za-z0-9]{10}$/;
const CODE_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
export function newReorderCode(): string {
  let code = '';
  while (code.length < 10) {
    // (a byte above 247 is drawn again: each of the 62 characters keeps the same chance)
    for (const b of globalThis.crypto.getRandomValues(new Uint8Array(16))) if (b < 248 && code.length < 10) code += CODE_CHARS[b % 62];
  }
  return code;
}

/** The order of a short link's code (null: no such link). */
export async function reorderLinkOrder(db: Db, code: string): Promise<number | null> {
  if (!REORDER_CODE_RE.test(code)) return null;
  const r = (await db.query('SELECT order_id FROM reorder_links WHERE hash = $1', [await reorderHash(code)]))[0];
  return r ? num(r.order_id) : null;
}

/** A customer can restore only the latest cancellation carrying this one-time capability (an older long link). */
export async function reactivateCancelledOrder(db: Db, orderId: number, token: string): Promise<boolean> {
  if (!Number.isSafeInteger(orderId) || orderId <= 0 || !/^[a-f0-9]{64}$/.test(token)) return false;
  return reactivateWith(db, orderId, await reorderHash(token));
}

/** The short link (/r/<code>): its order, then the same rule (only the latest cancellation's link restores it). */
export async function reactivateByCode(db: Db, code: string): Promise<boolean> {
  const orderId = await reorderLinkOrder(db, code);
  return orderId ? reactivateWith(db, orderId, await reorderHash(code)) : false;
}

async function reactivateWith(db: Db, orderId: number, hash: string): Promise<boolean> {
  return db.tx(async (tx) => {
    const order = (await tx.query('SELECT conf_status, shipped_at FROM orders WHERE id = $1 FOR UPDATE', [orderId]))[0];
    if (order?.conf_status !== 'cancelled' || order.shipped_at) return false;
    const event = (await tx.query(`SELECT data->>'reorderHash' AS hash FROM order_events WHERE order_id = $1
      AND kind = 'conf_status' ORDER BY id DESC LIMIT 1`, [orderId]))[0];
    if (event?.hash !== hash) return false;
    await tx.query(`UPDATE orders SET conf_status = 'new', attempts = 0, next_call_at = NULL,
      last_call_at = NULL, confirmed_at = NULL, follow_status = NULL, locked_by = NULL, locked_until = NULL,
      assigned_at = CASE WHEN agent_id IS NULL THEN NULL ELSE now() END,
      updated_at = now(), version = version + 1 WHERE id = $1`, [orderId]);
    await addEvent(tx, orderId, null, 'conf_status', 'cancelled', 'new', 'Commande réactivée par le client');
    return true;
  });
}

async function alreadyApplied(db: Db, clientId: string | undefined, userId: number) {
  if (!clientId) return false;
  const r = await db.query('INSERT INTO applied_actions (client_id, user_id) VALUES ($1,$2) ON CONFLICT DO NOTHING RETURNING client_id', [clientId, userId]);
  return r.length === 0;
}

/** An admin or a manager may change an order another agent holds (to unblock it); an agent may not. */
export const mayOverrideHold = (ctx: Ctx) => isShopManager(ctx.session);

/** Keeps an order for this agent 10 minutes (opened from a list): his other held orders are given back. Held by another
 *  agent: nothing changes, and the answer says who has it. */
export async function holdOrder(ctx: Ctx, id: number): Promise<{ ok: boolean; by: string | null; until: string | null }> {
  await guardTree(ctx, [id]);
  const me = ctx.session.profile.id;
  return ctx.db.tx(async (tx) => {
    const got = await tx.query(
      `UPDATE orders SET locked_by = $2, locked_until = now() + interval '10 minutes'
        WHERE id = $1 AND conf_agency_id IS NOT DISTINCT FROM $4::integer AND conf_status = ANY($3)
          AND (locked_until IS NULL OR locked_until < now() OR locked_by = $2)${andSql(queueSql(ctx, 'conf', 'orders', { free: true }))}
       RETURNING id`,
      [id, me, CONF_TODO, agencyOf(ctx)],
    );
    if (got[0]) {
      await tx.query(`UPDATE orders SET locked_by = NULL, locked_until = NULL WHERE locked_by = $1 AND id <> $2 AND conf_status = ANY($3)`, [me, id, CONF_TODO]);
      return { ok: true, by: null, until: null };
    }
    // not taken: another agent has it open, or it is given to another agent (an order no longer to call: nothing to keep)
    const r = (
      await tx.query(
        `SELECT o.conf_agency_id, CASE WHEN o.locked_until > now() AND o.locked_by <> $2 THEN o.locked_until END AS until,
                CASE WHEN o.locked_until > now() AND o.locked_by <> $2 THEN lp.name ELSE ap.name END AS name,
                (o.locked_until > now() AND o.locked_by <> $2) OR (o.agent_id IS NOT NULL AND o.agent_id <> $2) AS taken
           FROM orders o LEFT JOIN profiles lp ON lp.id = o.locked_by LEFT JOIN profiles ap ON ap.id = o.agent_id WHERE o.id = $1`,
        [id, me],
      )
    )[0];
    if (r && numOrNull(r.conf_agency_id) !== agencyOf(ctx)) return { ok: false, by: null, until: null };
    if (r?.taken) return { ok: false, by: (r.name as string | null) ?? '', until: isoOrNull(r.until) };
    // nobody has it and it is not given to this agent: only his manager gives it (an agency's agent: his agency's chiefs)
    const free = (await tx.query(`SELECT 1 FROM orders WHERE id = $1 AND agent_id IS NULL AND conf_status = ANY($2)`, [id, CONF_TODO]))[0];
    if (free && !mayOverrideHold(ctx) && !agencyLead(ctx)) return { ok: false, by: '', until: null };
    return { ok: true, by: null, until: null };
  });
}

/**
 * « ↶ Annuler » of a confirmation change (undo.ts): the order is put back as it was — the change leaves the history
 * (one « undo » line says who undid what), no call is counted, no message goes to the customer. What leaving or
 * coming back to the depot needs (the depot's alert, the picked pieces, the courier's parcel) is done as usual.
 */
export interface ConfUndo {
  /** the events of the change undone */
  eventIds: number[];
  /** the call attempts the order had before that change */
  attempts: number;
  /** that change confirmed it: its confirmation time goes too */
  clearConfirmedAt: boolean;
  /** the delivery status it had before that change (undefined: as a person's change would set it) */
  follow?: string | null;
  /** the « undo » line: the status undone, by whom and when */
  line: { what: string; by: string | null; at: string };
}

/**
 * Why a confirmation change is not allowed on this order (null = allowed), from `CONF_MOVES` (ledger C-03e): once the
 * parcel has gone past the depot, only « Confirmée » is accepted — the rest is a delivery status change.
 */
export function confBlock(follow: string | null | undefined, to: ConfStatus): string | null {
  if (follow && !(CONF_MOVES.openFollow as readonly string[]).includes(follow) && !CONF_MOVES.shippedTo.includes(to))
    return 'Commande déjà expédiée : changez plutôt le statut de livraison';
  return null;
}

export async function setConf(ctx: Ctx, input: z.infer<typeof ConfInput>, opts: { undo?: ConfUndo } = {}) {
  const undo = opts.undo;
  if (undo && input.ids.length !== 1) throw bad('Une seule commande à la fois');
  await guardHands(ctx, input.ids);
  await guardTree(ctx, input.ids);
  if (!undo && CONF_MOVES.needsDate.includes(input.status) && !input.nextCallAt) throw bad('Choisissez la date du prochain appel');
  if (!undo && CONF_MOVES.needsReason.includes(input.status) && !input.reason) throw bad('Indiquez la raison');
  // the owner's rule (1 Dec 2026): a cancel by a person or a fake says why, so Terminé › Annulé always shows it
  if (!undo && CONF_MOVES.needsWhy.includes(input.status) && !whyOk(input.note)) throw bad(`Écrivez pourquoi, en ${WHY_MIN_WORDS} mots au moins`);
  const me = ctx.session.profile.id;
  const calls = await getSetting(ctx.db, 'calls');
  /** the try at which the agent sends the customer the shop's first message (Management › Statuts, 3 at the start) */
  const messageAt = messageTry(calls);
  const changed: number[] = [];
  /** confirmed « sans stock » (nothing left for one of their products) */
  const noStock: number[] = [];
  /** not confirmed: a product switched off, or we do not deliver there (several at once: the others go on) */
  const blocked: { id: number; ref: string; reason: string }[] = [];
  /** confirmed orders cancelled here: their pieces are free again for « sans stock » orders */
  const freed: number[] = [];
  /** cancelled with a parcel already created at a courier: cancelled there too, after this is saved */
  const ghosts: number[] = [];
  const cancelledForAgency: number[] = [];
  /** confirmed now (they were not): a « Risqué » customer among them is kept (« Confirmer quand même ») */
  const fresh: number[] = [];
  /** cancelled by themselves: « Annuler automatiquement après N appels sans réponse » (Réglages › Boutique) */
  const autoCancelled: { id: number; ref: string; attempts: number }[] = [];
  /** « Occupé » on a « Nouvelle » / « À vérifier » order: now « Tentative 01 » (« ↶ Annuler » puts it back) */
  const busyTried: number[] = [];
  await ctx.db.tx(async (tx) => {
    if (await alreadyApplied(tx, input.clientId, me)) return;
    const notify = await notifyContext(tx);
    const landing = await landingSettings(tx);
    for (const oid of input.ids) {
      const cur = (await tx.query(`SELECT id, ref, customer_id, conf_status, follow_status, shipped_at, tracking, attempts, next_call_at, agent_id, conf_agency_id, phone, is_exchange, landing_id, conversation_id, commune, is_stopdesk, stopdesk_id
         FROM orders WHERE id = $1 FOR UPDATE`, [oid]))[0];
      if (!cur) continue;
      // no lock on an open order any more (owner, 8 Dec 2026: « each agent can see only his order and we remove the lock
      // … agent manager can modify the order of his agent or reassign it »).
      // An agent changes only his own orders — his manager gives them (an agent manager, the owner: any he sees; an
      // agency's agent: those its chief or a chef d'équipe gave him)
      if (!mayOverrideHold(ctx) && !agencyLead(ctx) && (cur.agent_id == null || num(cur.agent_id) !== me)) {
        const why = cur.agent_id == null ? `${cur.ref} : cette commande ne vous est pas donnée — votre manager vous la donne` : `${cur.ref} : cette commande est donnée à un autre agent`;
        if (input.ids.length === 1) throw bad(why);
        blocked.push({ id: oid, ref: cur.ref, reason: why });
        continue;
      }
      /** this order's twins, when it is being confirmed (« Doublon ») */
      let twins: { id: number; ref: string; conf_status: string }[] = [];
      const moveBlock = confBlock(cur.follow_status, input.status);
      if (moveBlock) throw bad(moveBlock);
      let status = input.status;
      // « Occupé » (the owner's rule, 25 Nov 2026): a « Nouvelle » or « À vérifier » order becomes « Tentative 01 » — it
      // counts as one call, so the next call is in the next slot — with no message to the customer and no cancel. An
      // order already tried (« Tentative 0N »…) keeps its try number: only the call is written. A call back whose time
      // came (« Rappel ») is a normal try again: its next call is in the next slot (a « Reportée » keeps its date).
      const busyTry = !undo && status === 'busy' && CONF_MOVES.firstCallFrom.includes(cur.conf_status);
      if (!undo && status === 'busy' && !busyTry) {
        await tx.query(
          `UPDATE orders SET last_call_at = $2,
             next_call_at = CASE WHEN conf_status <> 'postponed' AND next_call_at <= $2::timestamptz THEN NULL ELSE next_call_at END,
             updated_at = now(), version = version + 1 WHERE id = $1`,
          [oid, new Date(ctx.now()).toISOString()],
        );
        await addEvent(tx, oid, me, 'call', null, 'busy', input.note?.trim() || null);
        changed.push(oid);
        continue;
      }
      if (busyTry) {
        status = 'no_answer';
        busyTried.push(oid);
      }
      // « Rappel » (the owner's rule, 25 Nov 2026 evening): an action, not a status. The order stays « Tentative 0N » (a
      // « Nouvelle », an « À vérifier » or an order never tried becomes « Tentative 01 », like « Occupé »), the time the
      // agent picked is its next call, nothing goes to the customer, and the 10-minute sweep never cancels an order
      // waiting for its call back (noanswer.ts). The history says « À rappeler · <time> · Tentative 0N ».
      const callbackTry = !undo && status === 'callback';
      // (« ↶ Annuler » of a change made before that rule puts back « Occupé » / « À rappeler »: a « Tentative » now —
      // « À rappeler » with its time, or now if it passed)
      const oldBack = !!undo && (status === 'busy' || status === 'callback');
      const backCallAt = oldBack && status === 'callback' ? new Date(ctx.now()).toISOString() : null;
      if (callbackTry || oldBack) status = 'no_answer';
      // (an undo never counts a call: the attempts go back to what they were)
      const isCallFail = !undo && status === 'no_answer' && !callbackTry;
      const untried = CONF_MOVES.firstCallFrom.includes(cur.conf_status) || num(cur.attempts) === 0;
      const attempts = undo
        ? oldBack ? Math.max(1, undo.attempts) : undo.attempts
        : callbackTry ? num(cur.attempts) + (untried ? 1 : 0) : num(cur.attempts) + (isCallFail ? 1 : 0);
      let note = input.note?.trim() || null;
      let reopenHash: string | undefined;
      const autoCancel = isCallFail && !busyTry && calls.cancelAfterNoAnswer > 0 && attempts >= calls.cancelAfterNoAnswer;
      // (exactly that try: an order already past it, from before the rule, is not asked again)
      if (isCallFail && !busyTry && (attempts === messageAt || autoCancel)) {
        if (input.ids.length !== 1 || !note || !input.messageSentVia)
          throw bad(autoCancel
            ? 'Envoyez le message d’annulation au client et confirmez l’envoi avant d’annuler.'
            : `Envoyez le message au client et confirmez l’envoi pour enregistrer la tentative ${messageAt}.`);
        await addEvent(tx, oid, me, 'chat', `manual_${input.messageSentVia}`, 'no_answer', note);
        await tx.query(`UPDATE notifications SET status = 'skipped', error = 'Message envoyé par l’agent'
          WHERE order_id = $1 AND kind = 'no_answer' AND status IN ('queued', 'manual', 'failed')`, [oid]);
      }
      if (autoCancel) {
        // the short link (/r/<code>, made for this order) or an older long one (/reorder/<order>/<token>)
        const short = !!input.reorderToken && REORDER_CODE_RE.test(input.reorderToken);
        if (!input.reorderToken || !note?.includes(short ? `/r/${input.reorderToken}` : `/reorder/${oid}/${input.reorderToken}`))
          throw bad('Ajoutez le lien de réactivation au message d’annulation.');
        reopenHash = await reorderHash(input.reorderToken);
        if (short && (await reorderLinkOrder(tx, input.reorderToken)) !== oid)
          throw bad('Ouvrez un nouveau message pour générer un nouveau lien de réactivation.');
        if ((await tx.query(`SELECT 1 FROM order_events WHERE order_id = $1 AND data->>'reorderHash' = $2 LIMIT 1`, [oid, reopenHash])).length)
          throw bad('Ouvrez un nouveau message pour générer un nouveau lien de réactivation.');
        if (short) await tx.query('UPDATE reorder_links SET sent_at = now() WHERE hash = $1', [reopenHash]);
        status = 'cancelled';
        note = ['Pas de réponse', `Annulée automatiquement après ${attempts} appels sans réponse`, note].filter(Boolean).join(' — ');
        autoCancelled.push({ id: oid, ref: cur.ref, attempts });
      }
      // confirming (one or many at once): every product can go and we deliver there (also checked here, not only on
      // the screen). Blocked: refused (one order) or left as it is (several: the others go on). A product with nothing
      // left: confirmed « sans stock », it waits.
      if ((status === 'confirmed' || status === 'no_stock') && cur.conf_status !== status) {
        // Serialize against createOrder's customer upsert and other confirmations.
        await tx.query('SELECT id FROM customers WHERE id = $1 FOR UPDATE', [cur.customer_id]);
        const productIds = (await tx.query('SELECT product_id FROM order_items WHERE order_id = $1 AND product_id IS NOT NULL', [oid])).map((r: any) => num(r.product_id));
        const twin = !cur.is_exchange ? await activeDuplicate(tx, cur.phone, productIds, oid) : null;
        const chk = await checkOrder(tx, oid, ctx);
        // « Confirmer celle-ci » (the owner, 4 Dec 2026): the other order already confirmed with the same product no longer
        // blocks « Garder les deux » — the client may have changed his mind; both orders go on, the other one untouched
        let why = twin && !(input.dup === 'both' && input.ids.length === 1) ? duplicateMessage(twin) : chk.blocker;
        // the other orders of the same client (« Doublon »): the agent compares and chooses first (one order at a time)
        twins = !cur.is_exchange && status === 'confirmed' && cur.conf_status !== 'confirmed' && cur.conf_status !== 'no_stock' ? await twinsOf(tx, oid) : [];
        if (!why && twins.length && (!input.dup || input.ids.length !== 1))
          why = `${cur.ref} : doublon possible (${twins.map((x) => x.ref).join(', ')}). Comparez les commandes et choisissez « C’est un doublon » ou « Garder les deux » avant de confirmer.`;
        // refused 2 parcels: only at the desk (lifted once they receive and pay one)
        if (!why && !cur.is_stopdesk && !cur.is_exchange && (await tx.query('SELECT stopdesk_only FROM customers WHERE id = $1', [cur.customer_id]))[0]?.stopdesk_only)
          why = `${cur.ref} : ce client a refusé 2 colis, il est livré au bureau (stop-desk) uniquement. Choisissez un stop-desk avant de confirmer.`;
        if (!why && status === 'confirmed' && chk.noStock) {
          status = 'no_stock';
          noStock.push(oid);
          if (cur.conf_status === 'no_stock') why = `${cur.ref} : toujours pas de stock, la commande reste « sans stock ».`;
        }
        if (why) {
          if (input.ids.length === 1) throw bad(why);
          if (cur.conf_status !== 'no_stock' || status !== 'no_stock') blocked.push({ id: oid, ref: cur.ref, reason: why });
          continue;
        }
      }
      const confirmed = status === 'confirmed';
      // « sans stock » is confirmed too: the agent's call is done, the order only waits for stock before the depot
      const stamped = confirmed || status === 'no_stock';
      if (!undo && stamped && cur.conf_status !== 'confirmed' && cur.conf_status !== 'no_stock') fresh.push(oid);
      const nowIso = new Date(ctx.now()).toISOString();
      await tx.query(
        `UPDATE orders SET conf_status=$2, attempts=$3,
           last_call_at = CASE WHEN $4 THEN $5::timestamptz ELSE last_call_at END,
           next_call_at = $6,
           agent_id = COALESCE(agent_id, $7), assigned_at = CASE WHEN $7::bigint IS NOT NULL THEN COALESCE(assigned_at, $5::timestamptz) ELSE assigned_at END,
           confirmed_at = CASE WHEN $9 THEN COALESCE(confirmed_at, $5::timestamptz) WHEN $11 THEN NULL ELSE confirmed_at END,
           follow_status = CASE WHEN $8 AND (follow_status IS NULL OR (follow_status = 'cancelled' AND shipped_at IS NULL)) THEN 'to_prepare'
                                WHEN $2 IN (${SQL_CONF_DONE_BAD}) AND follow_status IN (${SQL_FOLLOW_TO_PREPARE}) THEN 'cancelled'
                                WHEN $2 = ANY($10) AND follow_status IN (${SQL_FOLLOW_TO_PREPARE}) THEN NULL
                                -- « sans stock »: out of the depot until stock comes (« Sans stock » lists it, then it goes back by itself)
                                WHEN $2 = 'no_stock' AND shipped_at IS NULL AND follow_status IN (${SQL_CONF_OPEN_FOLLOW}) THEN NULL
                                ELSE follow_status END,
           updated_at=now(), version=version+1
         WHERE id=$1`,
        [
          oid, status, attempts, !undo && (isCallFail || stamped || callbackTry || CONF_MOVES.needsDate.includes(status)), nowIso,
          // « Rappel »: the time the agent picked. (Undone back to « reportée »: to call now; back to a « Tentative »: the
          // call back it had before, if its time is still to come — or now for an « À rappeler » from before 26 Nov 2026.)
          callbackTry
            ? input.nextCallAt ?? null
            : CONF_MOVES.needsDate.includes(status)
              ? (input.nextCallAt ?? (undo ? nowIso : null))
              : undo && status === 'no_answer' ? (input.nextCallAt ?? backCallAt) : null,
          numOrNull(cur.conf_agency_id) === agencyOf(ctx) ? me : null, confirmed, stamped, CONF_TODO, !!undo?.clearConfirmedAt,
        ],
      );
      // (what « ↶ Annuler » puts back: the calls counted and the next call's time before this change)
      if (!undo) await addEvent(tx, oid, me, 'conf_status', cur.conf_status, status, [input.reason, note].filter(Boolean).join(' — ') || null, {
        att: num(cur.attempts), nca: cur.next_call_at ? iso(cur.next_call_at) : null,
        ...(reopenHash ? { reorderHash: reopenHash } : {}),
        // (the history says « Occupé · Tentative 01 »; the 10-minute sweep never cancels it: noanswer.ts)
        ...(busyTry ? { busy: true } : {}),
        // (the history says « À rappeler · <time> · Tentative 0N »; the lists show « Rappel <time> »)
        ...(callbackTry ? { callback: input.nextCallAt ?? null, tries: attempts } : {}),
      });
      // « Rappel »: the customer answered — a « no answer » message still waiting for this order is not sent
      if (callbackTry)
        await tx.query(`UPDATE notifications SET status = 'skipped', error = 'Le client a demandé un rappel'
          WHERE order_id = $1 AND kind = 'no_answer' AND status IN ('queued', 'manual', 'failed')`, [oid]);
      // it leaves the depot: cancelled, back to be called again, or « sans stock » (it waits for stock outside the depot)
      const leavesDepot =
        (CONF_DONE_BAD as readonly string[]).includes(status) || (((CONF_TODO as string[]).includes(status) || status === 'no_stock') && (FOLLOW_TO_PREPARE as readonly string[]).includes(cur.follow_status));
      // left while the depot was picking it: what was already taken goes back to the depot (picking pool)
      if (leavesDepot && cur.follow_status === 'to_prepare') await releasePicked(tx, oid);
      // confirmed again after a cancel: back to the depot's « À préparer »
      if (!undo && confirmed && (!cur.follow_status || (cur.follow_status === 'cancelled' && !cur.shipped_at))) await addEvent(tx, oid, me, 'follow_status', cur.follow_status, 'to_prepare');
      // the depot was preparing it: red alert « annulée — ne l'envoyez pas » (also when it goes back to be called again:
      // it leaves the depot until it is confirmed again; and an order still « À préparer » whose parcel was already made at
      // a courier: its label may be printed)
      const earlyParcel = cur.follow_status === 'to_prepare' && !!cur.tracking && alertsDepot(ctx, 'prepared');
      if (leavesDepot && (alertsDepot(ctx, cur.follow_status) || earlyParcel)) await addDepotAlert(tx, ctx, oid, cur.follow_status, 'cancel', []);
      if (!undo && ((CONF_TODO as string[]).includes(status) || status === 'no_stock') && (FOLLOW_TO_PREPARE as readonly string[]).includes(cur.follow_status))
        await addEvent(tx, oid, me, 'follow_status', cur.follow_status, null);
      if (!undo) {
        // (an « Occupé », a « Rappel »: no message to the customer)
        if (!busyTry && !callbackTry) await onConfChange(tx, notify, cur, cur.conf_status, status, ctx.now(), attempts);
        // Meta: an order from a landing page, confirmed by a person, is a real sale (never a blocked or fake one)
        await onLandingConf(tx, landing, cur, cur.conf_status, status, ctx.now(), input.reason ?? null, me);
      } else {
        // the delivery status it had before (the depot's own steps are not lost: À préparer stays as it was)
        if (undo.follow !== undefined && status !== 'no_stock')
          await tx.query(
            `UPDATE orders SET follow_status = $2 WHERE id = $1 AND shipped_at IS NULL AND (follow_status IS NULL OR follow_status IN (${SQL_CONF_OPEN_FOLLOW}))`,
            [oid, undo.follow],
          );
        // the change leaves the history; its messages still waiting are not sent; one line says who undid it
        await tx.query(`UPDATE notifications SET status = 'skipped', error = 'Changement annulé' WHERE order_id = $1 AND status = 'queued' AND created_at = $2::timestamptz`, [oid, undo.line.at]);
        await tx.query('DELETE FROM order_events WHERE order_id = $1 AND id = ANY($2)', [oid, undo.eventIds]);
        await addEvent(tx, oid, me, 'undo', undo.line.what, status, null, { area: 'conf', by: undo.line.by, at: undo.line.at });
      }
      // (confirmed « sans stock » too: the agent's call is done)
      if (!undo && stamped && twins.length && input.dup) {
        for (const tw of twins) {
          if (input.dup === 'both') {
            await addEvent(tx, oid, me, 'note', null, null, `Garder les deux : ${tw.ref} (le client veut les deux commandes)`, { dupKept: tw.id });
            continue;
          }
          // « C'est un doublon »: the twins still being confirmed become « Doublon », by Pilotix (the other team's name
          // is never shown); one already confirmed stays (the server refused this confirmation if it is the same product)
          const t = (await tx.query(`SELECT id, ref, customer_id, conf_status, follow_status, shipped_at, tracking, attempts, next_call_at, agent_id, conf_agency_id, phone, is_exchange, landing_id, conversation_id, commune, is_stopdesk, stopdesk_id
             FROM orders WHERE id = $1 FOR UPDATE`, [tw.id]))[0];
          if (!t || !(DUP_PENDING as string[]).includes(t.conf_status)) continue;
          await tx.query(`UPDATE orders SET conf_status = 'duplicate', next_call_at = NULL, updated_at = now(), version = version + 1 WHERE id = $1`, [t.id]);
          await addEvent(tx, num(t.id), null, 'conf_status', t.conf_status, 'duplicate', `Doublon de ${cur.ref} : confirmée en premier par une autre équipe`, {
            att: num(t.attempts), nca: t.next_call_at ? iso(t.next_call_at) : null, dupOf: oid,
          });
          await onConfChange(tx, notify, t, t.conf_status, 'duplicate', ctx.now(), num(t.attempts));
          await onLandingConf(tx, landing, t, t.conf_status, 'duplicate', ctx.now(), null, me);
          changed.push(num(t.id));
        }
      }
      if (cur.conf_status === 'confirmed' && !confirmed && !cur.shipped_at) freed.push(oid);
      if (leavesDepot && (FOLLOW_TO_PREPARE as readonly string[]).includes(cur.follow_status) && cur.tracking) ghosts.push(oid);
      if (!undo && status === 'cancelled' && cur.conf_status !== 'cancelled') cancelledForAgency.push(oid);
      changed.push(oid);
    }
    if (freed.length)
      await releaseNoStock(tx, me, (await tx.query('SELECT DISTINCT variant_id FROM order_items WHERE order_id = ANY($1) AND variant_id IS NOT NULL', [freed])).map((r: any) => num(r.variant_id)), { now: ctx.now() });
  });
  // a cancelled order's parcel at a courier: cancelled there by itself (or put on « À annuler à la main »)
  if (ghosts.length) await (await import('./dispatch')).cancelGhosts(ctx, ghosts);
  for (const id of cancelledForAgency) await tellAgencyOrderStatus(ctx, id, 'cancelled', me).catch(() => {});
  if (!undo) await recordRiskConfirms(ctx, fresh.filter((x) => changed.includes(x)), me);
  // confirmed with nobody in its agent manager box: the chef it shows goes there now — the box is the pay, locked from
  // here (the owner, 11 Dec 2026; ordermanagers.ts › boxAtLock)
  if (!undo) await boxAtLock(ctx, fresh.filter((x) => changed.includes(x)), 'conf').catch((e) => console.error(`[agent manager] box at confirmation: ${(e as Error)?.message ?? e}`));
  await sendInPreview(ctx);
  ctx.emit({ type: 'orders', orderIds: changed });
  return { changed, noStock, blocked, autoCancelled, busyTried };
}

export const FollowInput = z.object({
  ids,
  status: z.enum(FOLLOW_STATUSES),
  note: z.string().max(ORDER_LIMITS.statusNoteMax).nullable().optional(),
  reason: z.string().max(200).nullable().optional(),
  /** the livreur's reason as a key (FAIL_REASONS / RETURN_REASONS): some send the parcel to Suivi › Alertes (Préférences) */
  reasonKey: z.string().max(40).nullable().optional(),
  tracking: z.string().max(80).nullable().optional(),
  livreurId: id.nullable().optional(),
  subStatus: z.string().max(40).nullable().optional(),
  clientId: z.string().min(8).max(64).optional(),
});

const MILESTONE: Partial<Record<FollowStatus, string>> = { prepared: 'prepared_at', shipped: 'shipped_at', delivered: 'delivered_at', returned: 'returned_at' };
/** The statuses that pay the agents (pay.ts › PAID). */
const PAID_FOLLOW: (FollowStatus | null)[] = [...FOLLOW_DELIVERED];
/** Statuses that mean the parcel has physically left the depot (stock goes out on the first of them). */
const LEFT_DEPOT: FollowStatus[] = ['shipped', 'out_for_delivery', 'failed', 'alert', 'in_exchange', 'delivered', 'returning', 'exchanged', 'lost'];

/**
 * Why a delivery status change is not allowed (null = allowed).
 * - a delivered order whose money is already in a caisse cannot leave « Livrée » (cancel the versement first);
 * - a final status (livrée, retournée, échangée, perdue, annulée) is only changed by admin / suivi, with a reason;
 * - a parcel that has left the depot cannot go back to « À préparer » / « Préparée » (admin only).
 */
/** A livreur's own « Livrée », not cashed yet, put back « Pas livrée » / « Retour au dépôt » by him (a tap by mistake). */
export function livreurFix(ctx: Ctx, cur: any, to: FollowStatus): boolean {
  const s = ctx.session;
  // (« alert »: what he said goes to Suivi › Alertes first, Préférences › livreurAlerts)
  return cur.follow_status === 'delivered' && !cur.cashed && FOLLOW_MOVES.livreurFixTo.includes(to) && s.roles.includes('livreur') && numOrNull(cur.livreur_id) === s.profile.id;
}

export function followBlock(ctx: Ctx, cur: any, to: FollowStatus, hasReason: boolean): string | null {
  const from: FollowStatus | null = cur.follow_status;
  if (!from || from === to) return null;
  const s = ctx.session;
  const office = s.isAdmin || s.roles.includes('suivi');
  // (« Échangée » keeps the money: a cashed delivered order can become it)
  if (from === 'delivered' && cur.cashed && !FOLLOW_MOVES.cashedDeliveredTo.includes(to)) return `${cur.ref} est livrée et déjà encaissée : annulez d’abord le versement`;
  // the livreur carrying it corrects his own « Livrée » (a tap by mistake), until his versement (cashed, above): back
  // « Pas livrée » or « Retour au dépôt », always with a reason (the owner, 27 Nov 2026)
  if (livreurFix(ctx, cur, to)) return hasReason ? null : `${cur.ref} : indiquez pourquoi elle n’est pas livrée`;
  if (FOLLOW_FINAL.includes(from) && !FOLLOW_MOVES.reopenFinalFreely.includes(from)) {
    if (!office) return `${cur.ref} est terminée (${from}) : seul le suivi ou un administrateur peut la changer`;
    if (!hasReason) return `${cur.ref} est terminée : indiquez la raison du changement`;
  }
  if (cur.shipped_at && FOLLOW_MOVES.leftDepotNotTo.includes(to) && !s.isAdmin) return `${cur.ref} est déjà partie du dépôt`;
  return null;
}

/**
 * The courier's fee for these parcels, from the company's tariff (home or bureau, by wilaya) + its « Surpoids » on the
 * weight declared (whole kilos). Set when the parcel leaves for every kind of company (not only those with an API), so
 * the caisse never counts the full COD as cash received. `force`: computed again (the place changed); otherwise only
 * where none was set yet.
 */
export async function setCourierCost(db: Db, orderIds: number[], force = false) {
  if (!orderIds.length) return;
  const rows = await db.query(
    `SELECT o.id, CASE WHEN o.is_stopdesk THEN f.desk ELSE f.home END AS tariff, co.kind, co.config, o.courier_fees,
       (SELECT coalesce(sum(p.weight_kg * it.qty), 0) FROM order_items it JOIN products p ON p.id = it.product_id WHERE it.order_id = o.id) AS kg
       FROM orders o JOIN delivery_fees f ON f.company_id = o.company_id AND f.wilaya_id = ${feeWilayaSql('o.company_id', 'o.wilaya_id')} JOIN delivery_companies co ON co.id = o.company_id
      WHERE o.id = ANY($1) AND NOT o.cashed AND ($2 OR o.delivery_cost = 0)`,
    [orderIds, force],
  );
  if (!rows.length) return;
  const costs = rows.map((r: any) => num(r.tariff) + ruleFee(r.kind, weightRuleOf(r.kind, r.config), knownKg(r.courier_fees, r.kg)));
  await db.query('UPDATE orders o SET delivery_cost = v.c FROM unnest($1::bigint[], $2::int[]) AS v(id, c) WHERE o.id = v.id', [rows.map((r: any) => num(r.id)), costs]);
}

/**
 * A person gives orders a company (and our own livreur): the rules of « Pilot Auto Assign » leave them alone from then
 * on. `check`: the person must be allowed by the Préférences (who changes the company by hand, strict rules locked) —
 * the depot's own steps (« À attribuer », « Autre société », « Retirer ») are checked where they start.
 */
export async function assignCompanies(ctx: Ctx, i: { ids: number[]; companyId: number | null; livreurId?: number | null }, opts: { check?: boolean } = {}) {
  await guardHands(ctx, i.ids);
  if (i.livreurId) {
    const l = (await ctx.db.query('SELECT roles, active FROM profiles WHERE id = $1', [i.livreurId]))[0];
    if (!l || !l.active || !(l.roles ?? []).includes('livreur')) throw bad('Ce livreur est introuvable');
  }
  const office = ctx.session.isAdmin || ctx.session.roles.includes('suivi') || ctx.session.roles.includes('depot');
  await ctx.db.tx(async (tx) => {
    for (const oid of i.ids) {
      const cur = (await tx.query('SELECT ref, company_id, livreur_id, follow_status, tracking, shipped_at, cashed, pilot_by FROM orders WHERE id=$1 FOR UPDATE', [oid]))[0];
      if (!cur) continue;
      if (cur.tracking && cur.company_id && num(cur.company_id) !== i.companyId) throw bad('Colis déjà envoyé à une société : annulez-le d’abord');
      // the livreur of a parcel decides who owes its cash: frozen once it is cashed or finished, and only the
      // depot / suivi move a parcel that already left
      const company = num(cur.company_id) !== (i.companyId ?? 0);
      const moves = company || num(cur.livreur_id) !== (i.livreurId ?? 0);
      if (moves && (cur.cashed || FOLLOW_FINAL.includes(cur.follow_status))) throw bad(`${cur.ref} est terminée ou encaissée : la société et le livreur ne changent plus`);
      if (moves && cur.shipped_at && !office) throw bad(`${cur.ref} est déjà partie du dépôt`);
      if (company && opts.check !== false) {
        const why = await companyLock(ctx, tx, cur);
        if (why) throw bad(`${cur.ref} : ${why}`);
      }
      await tx.query(
        `UPDATE orders SET company_id=$2, livreur_id=$3, updated_at=now(),
           pilot_by = CASE WHEN $4 THEN 'hand' ELSE pilot_by END, pilot_rule = CASE WHEN $4 THEN NULL ELSE pilot_rule END, pilot_why = CASE WHEN $4 THEN NULL ELSE pilot_why END
         WHERE id=$1`,
        [oid, i.companyId, i.livreurId ?? null, company],
      );
      await addEvent(tx, oid, ctx.session.profile.id, 'company', cur.company_id ? String(cur.company_id) : null, i.companyId ? String(i.companyId) : null);
    }
  });
  ctx.emit({ type: 'orders' });
  return { ok: true };
}

export async function setFollow(
  ctx: Ctx,
  input: z.infer<typeof FollowInput>,
  /** courier: given by the delivery company `by` (« ZR »), its own words per parcel in `courierNotes` */
  opts: {
    system?: boolean;
    courier?: boolean;
    by?: string | null;
    expect?: Map<number, string | null>;
    courierNotes?: ReadonlyMap<number, string>;
    /** kept on the history line's data, to tell it apart later (suivi.healOpenClaims: `{ healed: true }`) */
    mark?: Record<string, unknown>;
  } = {},
) {
  if (!canSetFollow(ctx.session.roles, input.status)) throw forbidden('Vous ne pouvez pas mettre ce statut de livraison');
  const me = ctx.session.profile.id;
  const own = onlyOwnDeliveries(ctx);
  // a livreur never chooses who carries the parcel (it would move his cash to someone else)
  const livreurId = own ? null : input.livreurId ?? null;
  if (livreurId) {
    const l = (await ctx.db.query('SELECT roles, active FROM profiles WHERE id = $1', [livreurId]))[0];
    if (!l || !l.active || !(l.roles ?? []).includes('livreur')) throw bad('Ce livreur est introuvable');
  }
  const changed: number[] = [];
  const moves: FollowMove[] = [];
  let livreurAlerts: string[] | null = null;
  await ctx.db.tx(async (tx) => {
    if (await alreadyApplied(tx, input.clientId, me)) return;
    const notify = await notifyContext(tx);
    const landing = await landingSettings(tx);
    for (const oid of input.ids) {
      const cur = (await tx.query('SELECT * FROM orders WHERE id = $1 FOR UPDATE', [oid]))[0];
      if (!cur) continue;
      // (the courier's answer was for the status it had then: changed since by a person, it is not overwritten)
      if (opts.expect?.has(oid) && opts.expect.get(oid) !== (cur.follow_status ?? null)) continue;
      if (own && num(cur.livreur_id) !== me) throw forbidden();
      if (!CONF_CONFIRMED.includes(cur.conf_status) && !FOLLOW_MOVES.unconfirmedTo.includes(input.status)) throw bad(`${cur.ref} n’est pas confirmée`);
      const from: FollowStatus | null = cur.follow_status;
      let to: FollowStatus = input.status;
      // in a livreur's hands: he alone moves it; the others only ask it back (« En retour ») and the depot scans it in
      if (!opts.system && (from !== input.status || livreurId)) {
        const h = (await inHands(tx, [oid]))[0];
        // (the suivi still follows it while it stays in his hands — an alert treated, back on the road — and asks it back)
        const askBack = !livreurId && (IN_HANDS.includes(input.status) || (input.status === 'returned' && from === 'returning'));
        if (h && h.livreurId !== me && !askBack) throw bad(handsText(h));
      }
      // « Livraison privée »: what the livreur said may send the parcel to Suivi › Alertes first (Préférences)
      if ((to === 'failed' || to === 'returning') && input.reasonKey && cur.company_id && livreurAlerts === null)
        livreurAlerts = (await getPrefs(tx)).livreurAlerts;
      if ((to === 'failed' || to === 'returning') && input.reasonKey && livreurAlerts?.includes(`${to}:${input.reasonKey}`))
        if ((await tx.query('SELECT kind FROM delivery_companies WHERE id = $1', [cur.company_id]))[0]?.kind === 'own') to = 'alert';
      const block = followBlock(ctx, cur, to, !!(input.reason || input.note));
      const fixed = !block && livreurFix(ctx, cur, to);
      if (block) {
        // the courier sync / payment import skips such parcels instead of failing the whole batch
        if (opts.system) continue;
        throw bad(block);
      }
      // our own livreurs: a parcel goes « En livraison » only by the livreur's own scan (« Ma tournée » › Prendre), so the
      // shelf (« Dispatchées ») shows who took what — nobody else puts a parcel in his hands (an admin still can)
      if (to === 'out_for_delivery' && !opts.system && !ctx.session.isAdmin && cur.company_id && from && FOLLOW_MOVES.livreurScanFrom.includes(from))
        if ((await tx.query('SELECT kind FROM delivery_companies WHERE id = $1', [cur.company_id]))[0]?.kind === 'own')
          throw bad(`${cur.ref} : seul le livreur met le colis « En livraison », en le scannant dans « Ma tournée ».`);
      if (livreurId && cur.cashed) throw bad(`${cur.ref} est déjà encaissée : le livreur ne peut plus changer`);
      // a parcel that left the depot is never « Annulée » by a person: its stock would never come back — it is
      // « En retour » until the depot receives it (then « Retournée », its stock back)
      if (!opts.system && to === 'cancelled' && from !== 'cancelled' && cur.shipped_at && !cur.returned_at)
        throw bad(`${cur.ref} est déjà partie du dépôt : mettez-la « En retour », le dépôt la recevra (son stock revient alors).`);
      // the depot receives back a parcel that is coming back (or failed): never one « en livraison » or « livrée », else a
      // delivered parcel's cash would stop being owed and its goods would come back into stock on paper only
      // (an « Annulée » parcel that had left — cancelled by the company — comes back too)
      if (!opts.system && to === 'returned' && from !== to && !ctx.session.isAdmin && !ctx.session.roles.includes('suivi') && !(from && FOLLOW_MOVES.depotReceivesFrom.includes(from)) && !(from === 'cancelled' && cur.shipped_at))
        throw bad(`${cur.ref} n’est pas en retour : le livreur ou le suivi doit d’abord la marquer « En retour » ou « Échec »`);
      // Stock leaves the depot on the first status that means the parcel left (not only « Expédiée »: the courier
      // can report « En livraison » or « Livrée » straight from « Préparée »), and comes back when returned.
      const leaves = LEFT_DEPOT.includes(to) && !cur.shipped_at;
      if (!opts.system && !cur.is_exchange && ((to === 'prepared' && from !== to) || leaves)) {
        const twin = await precedingDuplicate(tx, oid);
        if (twin) throw bad(duplicateMessage(twin));
      }
      // (its old product already came back with an SAV exchange scanned at the depot: never put in stock twice)
      const back = to === 'returned' && cur.shipped_at && !cur.returned_at
        && !(await tx.query(`SELECT 1 FROM stock_movements WHERE order_id = $1 AND reason = 'exchange_in' LIMIT 1`, [oid]))[0];
      // A delivery that stops being « Livrée » is written for the pay (whoever was already paid for it gives it back on
      // his next pay); delivered again later, it counts at its new delivery, once (the owner, 27 Nov 2026: « Take it from
      // next pay »). (Before the change: its history still says who was paid.)
      const wasPaid = PAID_FOLLOW.includes(from);
      const redeliver = PAID_FOLLOW.includes(to) && !wasPaid && !!cur.delivered_at;
      if (wasPaid && !PAID_FOLLOW.includes(to) && cur.delivered_at) await (await import('./pay')).takeBackDelivery(tx, oid);
      // shipped_at is set below (on whichever status the parcel leaves with); returning_at when it starts coming back
      const ms0 = to === 'returning' ? 'returning_at' : MILESTONE[to] === 'shipped_at' ? undefined : MILESTONE[to];
      const ms = redeliver && ms0 === 'delivered_at' ? undefined : ms0;
      await tx.query(
        `UPDATE orders SET follow_status=$2, ${ms ? `${ms} = COALESCE(${ms}, now()),` : ''}${redeliver ? 'delivered_at = now(),' : ''}
           shipped_at = CASE WHEN $9 THEN COALESCE(shipped_at, now()) ELSE shipped_at END,
           tracking = COALESCE($3, tracking), livreur_id = COALESCE($4, livreur_id),
           sub_status = CASE WHEN $8 THEN sub_status ELSE $5 END, follow_agent_id = CASE WHEN $6 AND ($2 IS DISTINCT FROM follow_status OR follow_agent_id IS NULL) THEN $7 ELSE follow_agent_id END,
           delivery_attempts = delivery_attempts + CASE WHEN $2 = 'failed' THEN 1 ELSE 0 END,
           updated_at=now(), version=version+1 WHERE id=$1`,
        [oid, to, input.tracking ?? null, livreurId, input.subStatus ?? null, !opts.system && ctx.session.roles.includes('suivi') && numOrNull(cur.follow_agency_id) === agencyOf(ctx), me,
          !!opts.system && input.subStatus === undefined, leaves],
      );
      if ((leaves || back) && cur.warehouse_id) {
        // (a service — « Montage », « Garantie » — is no piece in the depot: never moved)
        const items = await tx.query('SELECT i.id, i.variant_id, i.qty FROM order_items i JOIN products p ON p.id = i.product_id WHERE i.order_id = $1 AND i.variant_id IS NOT NULL AND NOT p.is_service', [oid]);
        // « Mauvaise quantité » the company has not accepted (yet): the order still says pieces that never left the
        // depot. Only the pieces that really left come back, and the depot counts that product again (the shelf decides:
        // a report that was wrong is set right there)
        const never = new Map<number, number>();
        // « Recommander » (the owner, 8 Dec 2026): a refused parcel whose agent wrote what is really in it puts that back,
        // not what the order says (its stock was set right when it was written: modules/reorder.ts); a damaged one goes
        // to the broken stock (« Stock cassé », never sold)
        const real = back ? await parcelContentOf(tx, oid) : null;
        if (back && real && (real.damaged || real.items.length)) {
          // (catalog.ts reads this module: loaded when used)
          const { brokenMove, moveStock } = await import('./catalog');
          const lines = real.items.length
            ? real.items.filter((l) => l.variantId !== null).map((l) => ({ variantId: l.variantId as number, qty: l.qty }))
            : items.map((it: any) => ({ variantId: num(it.variant_id), qty: num(it.qty) }));
          for (const l of lines) {
            if (real.damaged)
              await brokenMove(tx, { variantId: l.variantId, warehouseId: num(cur.warehouse_id), sellable: 0, broken: l.qty, reason: 'broken_return', orderId: oid, userId: me, note: `Endommagé au retour (${cur.ref})` });
            else await moveStock(tx, { variantId: l.variantId, warehouseId: num(cur.warehouse_id), delta: l.qty, reason: 'returned', orderId: oid, userId: me, note: 'Vrai contenu du colis' });
          }
        } else {
        if (back) {
          const qtyOf = new Map(items.map((it: any) => [num(it.id), num(it.qty)]));
          for (const r of await tx.query('SELECT id, item_id, ordered, missing FROM stock_recounts WHERE order_id = $1 ORDER BY id', [oid]))
            if (qtyOf.get(num(r.item_id)) === num(r.ordered)) {
              never.set(num(r.item_id), (never.get(num(r.item_id)) ?? 0) + num(r.missing));
              await tx.query(`UPDATE stock_recounts SET why = 'returned', stock_before = NULL, counted = NULL, counted_by = NULL, counted_at = NULL WHERE id = $1`, [r.id]);
            }
        }
        for (const it of items) {
          const q = leaves ? num(it.qty) : Math.max(0, num(it.qty) - (never.get(num(it.id)) ?? 0));
          if (!q) continue;
          const d = (leaves ? -1 : 1) * q;
          // a parcel leaving: its pieces come out of the lots that expire first, like every other stock leaving
          // (catalog.ts › moveStock; P2-03, ROADMAP Phase 2; catalog.ts reads this module: loaded when used)
          if (leaves && it.variant_id != null) await (await import('./catalog')).takeFromBatches(tx, num(it.variant_id), num(cur.warehouse_id), q);
          const left = await tx.query(
            `INSERT INTO stock (variant_id, warehouse_id, qty) VALUES ($1,$2,$3)
             ON CONFLICT (variant_id, warehouse_id) DO UPDATE SET qty = stock.qty + EXCLUDED.qty RETURNING qty`,
            [it.variant_id, cur.warehouse_id, d],
          );
          // shipped more than the stock shows: said on the order (the product also shows in the stock alerts)
          if (leaves && num(left[0]?.qty) < 0)
            await addEvent(tx, oid, me, 'note', null, 'event', `Attention : stock négatif après ce départ (${num(left[0].qty)} pour la variante n° ${num(it.variant_id)}) — vérifiez l’inventaire`);
          await tx.query('INSERT INTO stock_movements (variant_id, warehouse_id, delta, reason, order_id, user_id) VALUES ($1,$2,$3,$4,$5,$6)', [
            it.variant_id, cur.warehouse_id, d, leaves ? 'shipped' : 'returned', oid, me,
          ]);
        }
        // a parcel back in stock: the oldest « sans stock » orders it can serve go to « À préparer »
        if (back) await releaseNoStock(tx, me, items.map((it: any) => num(it.variant_id)), { now: ctx.now() });
        }
      }
      if (leaves || to === 'delivered') await setCourierCost(tx, [oid]);
      // counted once per order, even if the status goes back and forth
      if (to === 'delivered' && from !== 'delivered' && !cur.delivered_at) await tx.query('UPDATE customers SET delivered = delivered + 1 WHERE id = $1', [cur.customer_id]);
      if (to === 'returned' && from !== 'returned' && !cur.returned_at) await tx.query('UPDATE customers SET returned = returned + 1 WHERE id = $1', [cur.customer_id]);
      // what the step replaces (« ↶ Annuler » puts it back) and whether the delivery company gave it (never undone here)
      // (delivered again: its first delivery's time, put back if this one is undone)
      const prev = { sub: cur.sub_status ?? null, fa: numOrNull(cur.follow_agent_id), lv: numOrNull(cur.livreur_id), tr: cur.tracking ?? null, cbh: !!cur.cancel_by_hand, ...(redeliver ? { da: iso(cur.delivered_at) } : {}) };
      await addEvent(tx, oid, me, 'follow_status', from, to, [input.reason, opts.courierNotes?.get(oid) ?? input.note].filter(Boolean).join(' — ') || null, opts.courier ? { prev, courier: true, ...(opts.by ? { by: opts.by } : {}) } : { prev, ...(opts.mark ?? {}) });
      // the livreur corrected his own « Livrée » (a tap by mistake): said plainly in the history
      if (fixed) await addEvent(tx, oid, me, 'note', null, 'event', `Correction du livreur : pas livrée finalement${input.reason ? ` (${input.reason})` : ''}`, { livreurFix: true });
      if (to === 'cancelled' && from === 'to_prepare') await releasePicked(tx, oid);
      // cancelled while the depot holds it (packed, or a parcel already made at a courier): the depot's red alert
      if (to === 'cancelled' && from !== to && !opts.system && !cur.shipped_at && (from === 'prepared' || (from === 'to_prepare' && cur.tracking)) && alertsDepot(ctx, 'prepared'))
        await addDepotAlert(tx, ctx, oid, String(from), 'cancel', []);
      // the customer's trust: refused → stop-desk only, then blacklist; delivered → forgiven
      if (from !== to && ['returning', 'returned', 'delivered', 'exchanged'].includes(to)) {
        const t = await applyTrust(tx, numOrNull(cur.customer_id));
        if (t) await addEvent(tx, oid, null, 'note', null, 'event', t);
      }
      // Pilot Automations: shipped, with the livreur, at the desk, failed attempt, cancelled by the livreur, delivered
      await onFollowChange(tx, notify, cur, from, to, ctx.now());
      await onLandingFollow(tx, landing, cur, from, to, ctx.now());
      changed.push(oid);
      moves.push({ id: oid, from, to });
    }
  });
  // the bell: delivered, back, cancelled → the agent who confirmed it; an alert, a failed attempt → its Suivi agent
  await tellFollow(ctx, moves, opts.system ? null : me).catch(() => {});
  // an alert a person treated (« Relivrer », « Modifier », « Annuler »…) with nobody in its Suivi box: the chef it shows
  // goes there now — its suivi agent's, else this person's (the owner, 11 Dec 2026; ordermanagers.ts › boxAtLock)
  if (!opts.system) {
    const treated = moves.filter((m) => m.from === 'alert' && m.to !== 'alert').map((m) => m.id);
    await boxAtLock(ctx, treated, 'follow', me).catch((e) => console.error(`[agent manager] box of a treated alert: ${(e as Error)?.message ?? e}`));
  }
  // SAV ticket parcels: delivered → ticket Livré, returned (scanned at the depot) → ticket Annulé
  if (['delivered', 'exchanged', 'returned'].includes(input.status) && (await settleTickets(ctx.db, me))) ctx.emit({ type: 'sav' });
  // cancelled with its parcel at a courier: cancelled there too (or put on « À annuler à la main »)
  if (input.status === 'cancelled' && changed.length) await (await import('./dispatch')).cancelGhosts(ctx, changed);
  await sendInPreview(ctx);
  ctx.emit({ type: 'orders', orderIds: changed });
  return { changed };
}

// ---------------------------------------------------------------- counts for the menu and tabs
/**
 * The menu's Suivi number: the alerts this person's Suivi page shows (Nouvelles alertes + En cours) — an agent the ones
 * given to her, an agent manager his team's and the free ones, the owner every one (owner's ask, 26 Nov 2026: « only
 * the number assigned to her »).
 */
async function menuAlerts(ctx: Ctx) {
  return num((await ctx.db.query(`SELECT count(*)::int AS n FROM orders o WHERE o.follow_status = 'alert'${andSql(queueSql(ctx, suiviQueue(ctx)))}`))[0]?.n);
}
/** The menu's SAV number: the open tickets this person's SAV page shows (sav.ts, which needs this file: read when used). */
const menuSav = async (ctx: Ctx) => (await import('./sav')).savMenuCount(ctx);
/** The menu's « En livraison » number: the parcels this person's En livraison page lists (suivi.ts › roadCount). */
const menuRoad = async (ctx: Ctx) => (await import('./suivi')).roadCount(ctx);

export async function orderCounts(ctx: Ctx) {
  const own = onlyOwnDeliveries(ctx);
  const me = ctx.session.profile.id;
  // Commandes › Toutes les commandes, Livré and Annulé (their lines in the menu, their numbers on top): the orders of the
  // lists the person sees there — each one his own, an agent manager his team's (listScopeSql)
  // whole numbers for everyone, the old finished orders too: only the lists stop at 30 days (owner, 25 Nov 2026)
  const listsOf = async (cond: string) => {
    const r = (
      await ctx.db.query(
        `SELECT count(*)::int AS n,
                count(*) FILTER (WHERE o.follow_status = 'delivered')::int AS delivered,
                count(*) FILTER (WHERE o.conf_status = ANY($1))::int AS cancelled_conf,
                count(*) FILTER (WHERE o.follow_status = 'returning')::int AS returning,
                count(*) FILTER (WHERE o.follow_status = 'returned')::int AS returned,
                count(*) FILTER (WHERE o.follow_status IN (${SQL_FOLLOW_TO_PREPARE}) OR NOT ${PICKED_UP_SQL('o')})::int AS depot,
                count(*) FILTER (WHERE o.follow_status IN (${SQL_FOLLOW_ON_ROAD}) AND ${PICKED_UP_SQL('o')})::int AS road,
                count(*) FILTER (WHERE o.conf_status IN (${SQL_CONF_CONFIRMED}) AND (o.follow_status IS NULL OR o.follow_status IN (${SQL_FOLLOW_TO_PREPARE}) OR NOT ${PICKED_UP_SQL('o')}))::int AS confirmees,
                count(*) FILTER (WHERE o.conf_status = 'no_stock' AND o.follow_status IS NULL)::int AS st_nostock,
                count(*) FILTER (WHERE o.conf_status = 'confirmed' AND o.follow_status = 'to_prepare')::int AS st_preparer,
                count(*) FILTER (WHERE o.conf_status IN (${SQL_CONF_CONFIRMED}) AND o.follow_status = 'prepared')::int AS st_prepares,
                count(*) FILTER (WHERE o.conf_status IN (${SQL_CONF_CONFIRMED}) AND NOT ${PICKED_UP_SQL('o')})::int AS st_dispatchees
           FROM sales o WHERE true${andSql(cond)}${own ? ' AND o.livreur_id = $2' : ''}`,
        own ? [CONF_DONE_BAD, me] : [CONF_DONE_BAD],
      )
    )[0];
    // Toutes les commandes' tabs (À préparer, Expédiée, Livrée…): the same person's orders
    const byFollow = await ctx.db.query<{ k: string; n: number }>(
      `SELECT o.follow_status AS k, count(*)::int AS n FROM sales o WHERE o.follow_status IS NOT NULL${andSql(cond)}${own ? ' AND o.livreur_id = $1' : ''} GROUP BY 1`,
      own ? [me] : [],
    );
    return {
      all: num(r?.n),
      delivered: num(r?.delivered),
      cancelledConf: num(r?.cancelled_conf),
      returning: num(r?.returning),
      returned: num(r?.returned),
      // the road's steps above Livré and Annulé (Dépôt, Suivi): the same person's orders — a parcel handed over and not
      // taken yet by its company is still at the dépôt (Dispatchées), on the road once the company has it
      depot: num(r?.depot),
      road: num(r?.road),
      /** Confirmation › Confirmées: the confirmed orders their company does not have yet, and at each stage of the dépôt
       *  (the Community manager's Confirmées) */
      confirmees: num(r?.confirmees),
      stages: { nostock: num(r?.st_nostock), preparer: num(r?.st_preparer), prepares: num(r?.st_prepares), dispatchees: num(r?.st_dispatchees) },
      follow: Object.fromEntries(byFollow.map((x) => [x.k, num(x.n)])) as Record<string, number>,
    };
  };
  // a confirmation agency's agent: only the numbers of its agency's orders (nothing else of the store)
  const scope = agencyRowSql(ctx);
  if (scope) {
    const conf = await ctx.db.query<{ k: string; n: number }>(`SELECT conf_status AS k, count(*)::int AS n FROM sales o WHERE ${scope} GROUP BY 1`);
    const follow = await ctx.db.query<{ k: string; n: number }>(`SELECT follow_status AS k, count(*)::int AS n FROM sales o WHERE follow_status IS NOT NULL AND ${scope} GROUP BY 1`);
    const subs = await ctx.db.query<{ k: string; n: number }>(`SELECT sub_status AS k, count(*)::int AS n FROM sales o WHERE sub_status IS NOT NULL AND ${scope} GROUP BY 1`);
    const late = num((await ctx.db.query(`SELECT count(*)::int AS n FROM sales o WHERE conf_status = ANY($1) AND next_call_at IS NOT NULL AND next_call_at <= now() AND ${scope}`, [CONF_TODO]))[0]?.n);
    const all = num((await ctx.db.query(`SELECT count(*)::int AS n FROM sales o WHERE ${scope}`))[0]?.n);
    const obj = (rows: { k: string; n: number }[]) => Object.fromEntries(rows.map((r) => [r.k, num(r.n)]));
    return {
      conf: obj(conf),
      follow: obj(follow),
      sub: obj(subs),
      lateCalls: late,
      // the menu's Suivi, SAV and En livraison numbers: what the person's own pages show
      alerts: await menuAlerts(ctx),
      sav: await menuSav(ctx),
      enlivraison: await menuRoad(ctx),
      uncashed: 0,
      tickets: { toShip: 0, prepared: 0, onRoad: 0, uncashed: 0 },
      lowStock: 0,
      ai: { messages: 0, cm: 0, notify: 0, posts: 0 },
      landing: undefined as Awaited<ReturnType<typeof landingCounts>> | undefined,
      all,
      lists: await listsOf(listScopeSql(ctx)),
    };
  }
  // the confirmation numbers of the store's own agents: the orders no agency handles (their lists show those) — the
  // Community manager's too: she confirms her own orders (owner's choice, 26 Nov 2026), they are her queue
  const q = queueSql(ctx, 'conf');
  const conf = await ctx.db.query<{ k: string; n: number }>(
    `SELECT conf_status AS k, count(*)::int AS n FROM sales o WHERE true${own ? ' AND livreur_id = $1' : ''}${andSql(q)} GROUP BY 1`,
    own ? [me] : [],
  );
  const follow = await ctx.db.query<{ k: string; n: number }>(
    `SELECT follow_status AS k, count(*)::int AS n FROM sales WHERE follow_status IS NOT NULL ${own ? 'AND livreur_id = $1' : ''} GROUP BY 1`,
    own ? [me] : [],
  );
  const lateCalls = num(
    (await ctx.db.query(`SELECT count(*)::int AS n FROM sales o WHERE conf_status = ANY($1) AND next_call_at IS NOT NULL AND next_call_at <= now()${andSql(q)}`, [CONF_TODO]))[0]?.n,
  );
  // the menu's Suivi, SAV and En livraison numbers: what the person's own pages show (an agent only hers, never the whole
  // shop's)
  const alerts = await menuAlerts(ctx);
  const sav = await menuSav(ctx);
  const enlivraison = await menuRoad(ctx);
  const uncashed = num((await ctx.db.query(`SELECT count(*)::int AS n FROM sales WHERE follow_status='delivered' AND NOT cashed`))[0]?.n);
  const subs = await ctx.db.query<{ k: string; n: number }>(`SELECT sub_status AS k, count(*)::int AS n FROM sales WHERE sub_status IS NOT NULL GROUP BY 1`);
  const lowStock = seesPurchaseCosts(ctx) ? await lowStockCount(ctx.db) : 0;
  // SAV ticket parcels have their own counts (depot work, on the road, money not yet cashed)
  const tk = (
    await ctx.db.query(
      `SELECT count(*) FILTER (WHERE follow_status IN (${SQL_FOLLOW_TO_PREPARE}))::int AS to_ship,
              count(*) FILTER (WHERE follow_status = 'prepared')::int AS prepared,
              count(*) FILTER (WHERE follow_status IN (${SQL_FOLLOW_ON_ROAD}))::int AS on_road,
              count(*) FILTER (WHERE follow_status = 'delivered' AND NOT cashed AND total > 0)::int AS uncashed
       FROM ticket_parcels ${own ? 'WHERE livreur_id = $1' : ''}`,
      own ? [me] : [],
    )
  )[0];
  const tickets = { toShip: num(tk?.to_ship), prepared: num(tk?.prepared), onRoad: num(tk?.on_road), uncashed: num(tk?.uncashed) };
  // Pilot AI: conversations waiting for a person or unread (Pilot Message), comments still to handle (Pilot Comments),
  // delivery messages to send by hand or that failed in the last 3 days (Pilot Automations), posts that did not go out
  // (Pilot Content: to post again or delete)
  const aiRow = (
    await ctx.db.query(
      `SELECT (SELECT count(*) FROM conversations WHERE channel <> 'test' AND (mode = 'handoff' OR unread > 0))::int AS msgs,
              (SELECT count(*) FROM cm_comments WHERE status IN ('new','handoff','error'))::int AS cm,
              (SELECT count(*) FROM notifications WHERE status = 'manual' OR (status = 'failed' AND created_at > now() - interval '3 days'))::int AS notify,
              (SELECT count(*) FROM cm_planned WHERE status = 'failed')::int AS posts`,
    )
  )[0];
  const ai = { messages: num(aiRow?.msgs), cm: num(aiRow?.cm), notify: num(aiRow?.notify), posts: num(aiRow?.posts) };
  const toObj = (rows: { k: string; n: number }[]) => Object.fromEntries(rows.map((r) => [r.k, num(r.n)]));
  // Landing pages (marketers and agents): blocked and abandoned orders to handle, products without a page
  const landing = hasRole(ctx.session, 'marketer', 'confirmation') ? await landingCounts(ctx.db, ctx.now()) : undefined;
  // only marketers make pages: an agent's badge counts the orders to handle, not the products without a page
  if (landing && !hasRole(ctx.session, 'marketer')) landing.noPage = 0;
  // Rendez-vous (a module): the bookings still to call, for the people who see the page
  const rdv = await rdvMenuCount(ctx);
  // a service seller's Leads: À filtrer and Qualifiés still to call
  const leads = await leadsMenuCounts(ctx);
  return { conf: toObj(conf), follow: toObj(follow), sub: toObj(subs), lateCalls, alerts, sav, enlivraison, uncashed, tickets, lowStock, ai, landing, ...(rdv === undefined ? {} : { rdv }), ...(leads ? { leads } : {}), all: num((await ctx.db.query('SELECT count(*)::int n FROM sales'))[0]?.n), lists: await listsOf(listScopeSql(ctx)) };
}

// ---------------------------------------------------------------- order form, fees and the delivered report
/** Courier cost of one delivered / returned parcel: the company's price for the wilaya (home or desk) + overweight. */
interface CompanyRule {
  home: number | null;
  desk: number | null;
  ret: number | null;
  freeKg: number;
  perKg: number;
  onReturn: boolean;
}
export async function companyRules(db: Db): Promise<{ fees: Map<string, CompanyRule>; over: Map<number, { freeKg: number; perKg: number; onReturn: boolean }>; ruled: Set<number> }> {
  const comps = await db.query('SELECT id, kind, config FROM delivery_companies');
  const over = new Map<number, { freeKg: number; perKg: number; onReturn: boolean }>();
  // the companies whose « Surpoids » is decided (typed, ZR's own, our livreurs): the Bilan does not ask for them
  const ruled = new Set<number>();
  // its own rule, else ZR's (50 DA a kg above 5 kg, also on a return)
  for (const c of comps) {
    over.set(num(c.id), weightRuleOf(c.kind, c.config));
    if (weightRuleSet(c.kind, c.config)) ruled.add(num(c.id));
  }
  const fees = new Map<string, CompanyRule>();
  // a new wilaya (2026) a company has no price for yet: its old wilaya's (newwilayas.ts)
  for (const f of withNewWilayas(await db.query('SELECT company_id, wilaya_id, home, desk, return_fee FROM delivery_fees'))) {
    const o = over.get(num(f.company_id)) ?? { freeKg: 0, perKg: 0, onReturn: true };
    fees.set(`${num(f.company_id)}:${num(f.wilaya_id)}`, { home: num(f.home), desk: num(f.desk), ret: num(f.return_fee), ...o });
  }
  return { fees, over, ruled };
}
export function parcelFees(o: any, R: Awaited<ReturnType<typeof companyRules>>) {
  if (!o.company_id) return { liv: 0, ret: 0, extra: 0, extraRet: 0, kg: Number(o.kg) || 0, fromTariff: false, fromApi: false };
  const f = R.fees.get(`${num(o.company_id)}:${num(o.wilaya_id)}`);
  const rule = R.over.get(num(o.company_id)) ?? { freeKg: 0, perKg: 0, onReturn: true };
  const base = f ? (o.is_stopdesk ? f.desk : f.home) : null;
  // the courier's own numbers for this parcel (its API: its prices, the weight it counted, its weight fee) come first
  const api = apiFees(o.courier_fees);
  if (api) {
    const liv = api.delivery ?? base ?? (num(o.delivery_cost) || num(o.delivery_fee));
    return { liv, ret: api.ret ?? f?.ret ?? 0, extra: api.weight, extraRet: api.weightRet, kg: api.kg ?? (Number(o.kg) || 0), fromTariff: true, fromApi: true };
  }
  // the weight its company found (its tracking answer), else the products'
  const kg = knownKg(o.courier_fees, o.kg);
  // its « Surpoids » on the weight declared, whole kilos like ZR (5 kg free → 6 kg 50 DA), on the delivery and — its
  // rule says so — on the return; a company whose API gives the weight fee: none guessed from the products
  const extra = ruleFee(o.company_kind, rule, kg);
  // no price list for this wilaya: the parcel's cost as kept (it already holds the weight fee)
  const liv = base ?? Math.max(0, (num(o.delivery_cost) || num(o.delivery_fee)) - (num(o.delivery_cost) ? extra : 0));
  return { liv, ret: f?.ret ?? 0, extra, extraRet: rule.onReturn ? extra : 0, kg, fromTariff: base !== null, fromApi: false };
}
export const FEE_COLS = `o.id, o.ref, o.total, o.delivery_fee, o.delivery_cost, o.courier_fees, o.company_id, o.wilaya_id, o.is_stopdesk, o.cashed, co.name AS company, co.kind AS company_kind,
  (SELECT coalesce(sum(p.weight_kg * i.qty), 0) FROM order_items i JOIN products p ON p.id = i.product_id WHERE i.order_id = o.id) AS kg`;

function orderExtraProcs() {
  return {
    /** Everything the order form needs: products (variants, stock, packs, linked), companies, stop desks, settings. */
    'orders.formData': proc(['confirmation', 'suivi', 'depot', 'cm'], z.object({}), async (ctx) => {
      const allowed = await assignedProductIds(ctx);
      const prods = await ctx.db.query(`SELECT id, name, sku, price, fixed_price, max_discount, packs, linked, active, is_service, fee_grid, weight_kg, montage FROM products WHERE archived_at IS NULL${allowed ? ' AND id = ANY($1)' : ''} ORDER BY name`, allowed ? [allowed] : []);
      const vars = await ctx.db.query(
        // what is left = stock of the active depots − what confirmed orders (« sans stock » included) already promise:
        // the same count as Produits & stock, the landing pages and Meta's catalogue (D20 answer A, 2 Dec 2026)
        `WITH r AS (SELECT x.variant_id, sum(x.n)::int AS n FROM (${RESERVED}) x JOIN warehouses wh ON wh.id = x.wid AND wh.active GROUP BY 1),
              s AS (SELECT s.variant_id, sum(s.qty)::int AS qty FROM stock s JOIN warehouses wh ON wh.id = s.warehouse_id AND wh.active GROUP BY 1)
         SELECT v.id, v.product_id, v.title, v.sku, v.price, v.active, COALESCE(s.qty, 0) AS qty, COALESCE(r.n, 0) AS reserved
         FROM product_variants v LEFT JOIN s ON s.variant_id = v.id LEFT JOIN r ON r.variant_id = v.id
         WHERE v.product_id = ANY($1) ORDER BY v.product_id, v.id`, [prods.map((p) => num(p.id))],
      );
      const byP = new Map<number, any[]>();
      for (const v of vars) {
        const pid = num(v.product_id);
        if (!byP.has(pid)) byP.set(pid, []);
        byP.get(pid)!.push({ id: num(v.id), title: v.title, sku: v.sku, price: numOrNull(v.price), active: v.active, stock: num(v.qty) - num(v.reserved) });
      }
      const parse = (x: any) => (typeof x === 'string' ? JSON.parse(x) : x ?? []);
      const products = prods.map((p: any) => ({
        id: num(p.id), name: p.name, sku: p.sku, price: num(p.price), fixedPrice: !!p.fixed_price, maxDiscount: numOrNull(p.max_discount),
        packs: parse(p.packs).map((k: any) => ({ qty: num(k.qty), price: num(k.price) })) as { qty: number; price: number }[], linked: ((p.linked ?? []) as unknown[]).map(num).filter((id) => allowed === null || allowed.includes(id)), active: !!p.active, isService: !!p.is_service,
        montage: readMontage(p.montage),
        variants: (byP.get(num(p.id)) ?? []) as { id: number; title: string; sku: string; price: number | null; active: boolean; stock: number }[],
      }));
      const companies = (await ctx.db.query('SELECT id, name, kind, active FROM delivery_companies ORDER BY name')).map((c: any) => ({ id: num(c.id), name: c.name, kind: c.kind, active: !!c.active }));
      const stopdesks = (await ctx.db.query('SELECT id, company_id, wilaya_id, commune, name, address FROM stopdesks WHERE gone_at IS NULL ORDER BY name')).map((d: any) => ({
        id: num(d.id), companyId: num(d.company_id), wilayaId: num(d.wilaya_id), commune: d.commune, name: d.name, address: d.address,
      }));
      const shop = await getSetting(ctx.db, 'shop');
      // Montage: the shop's one service (its id for the « + Montage » lines) and its wilayas (empty: every wilaya)
      const mid = prods.some((p: any) => p.montage) ? await montageProductId(ctx.db, false) : null;
      const mvar = mid ? numOrNull((await ctx.db.query('SELECT id FROM product_variants WHERE product_id = $1 ORDER BY id LIMIT 1', [mid]))[0]?.id) : null;
      const montage = mid && mvar ? { productId: mid, variantId: mvar, wilayas: await shopMontageWilayas(ctx.db) } : null;
      return { products, companies, stopdesks, defaultCompanyId: shop.defaultCompanyId ?? null, montage };
    }),

    /** Small lists used by the order screens: delivery companies (with kind), the shop name / WhatsApp template, and the
     *  shop's after-sales number (parcel labels). */
    'orders.lookups': proc(null, z.object({}), async (ctx) => {
      const companies = (await ctx.db.query('SELECT id, name, kind, active FROM delivery_companies ORDER BY name')).map((c: any) => ({ id: num(c.id), name: c.name as string, kind: c.kind as string, active: !!c.active }));
      const shop = await getSetting(ctx.db, 'shop');
      // the boutique's logo (« Mes boutiques »): on the parcel labels, the slips and the printed order
      const logo = (await getSetting(ctx.db, 'logo')).url ?? null;
      return { companies, shopName: shop.name, whatsappTemplate: shop.whatsappTemplate, defaultCompanyId: shop.defaultCompanyId ?? null, savPhone: shop.savPhone, logo };
    }),

    /**
     * Delivery price the customer pays (client price grid of the products, the highest one, + weight above the limit),
     * whether the company serves the wilaya, and the maximum discount for these products.
     */
    'orders.quote': proc(
      ['confirmation', 'suivi', 'depot', 'cm'],
      z.object({ wilayaId: z.number().int().min(1).max(69).nullable(), isStopdesk: z.boolean().default(false), companyId: id.nullable().optional(), items: z.array(z.object({ productId: id, variantId: id.nullable().optional(), qty: z.number().int().min(1).max(999) })).max(50).default([]) }),
      async (ctx, i) => {
        const { fee, grid, weight, maxDiscount, unlimited } = await customerFee(ctx.db, i.wilayaId, i.isStopdesk, i.items);
        let served = true;
        const companyId = i.companyId ?? (await getSetting(ctx.db, 'shop')).defaultCompanyId ?? null;
        let companyName: string | null = null;
        if (companyId && i.wilayaId) {
          const co = (await ctx.db.query('SELECT name, kind FROM delivery_companies WHERE id = $1', [companyId]))[0];
          companyName = co?.name ?? null;
          if (co && co.kind !== 'own' && co.kind !== 'manual') {
            const any = num((await ctx.db.query('SELECT count(*)::int AS n FROM delivery_fees WHERE company_id = $1', [companyId]))[0]?.n);
            const f = await feeRowOf(ctx.db, companyId, i.wilayaId);
            if (any > 0) served = !!f && (i.isStopdesk ? num(f.desk) > 0 : num(f.home) > 0);
          }
        }
        return { fee, grid, weight: Math.round(weight * 10) / 10, maxDiscount: unlimited ? null : maxDiscount, served, companyId, companyName };
      },
    ),

    /** What the courier charges for these parcels (column "Frais société"). */
    'orders.companyFees': proc([...ORDER_TEAM], z.object({ ids: z.array(id).max(500) }), async (ctx, { ids }) => {
      if (!ids.length) return {} as Record<string, { fee: number; extra: number; kg: number; fromTariff: boolean; fromApi: boolean }>;
      const R = await companyRules(ctx.db);
      const rows = await ctx.db.query(`SELECT ${FEE_COLS} FROM orders o LEFT JOIN delivery_companies co ON co.id = o.company_id WHERE o.id = ANY($1)`, [ids]);
      const out: Record<string, { fee: number; extra: number; kg: number; fromTariff: boolean; fromApi: boolean }> = {};
      for (const o of rows) {
        const x = parcelFees(o, R);
        out[String(num(o.id))] = { fee: o.company_id ? x.liv + x.extra : 0, extra: x.extra, kg: Math.round(x.kg * 10) / 10, fromTariff: x.fromTariff, fromApi: x.fromApi };
      }
      return out;
    }),

    /** "Bilan des livraisons": delivered in the period, cashed or not, courier fees, returns, net to receive — total and per company. */
    'orders.deliveredReport': proc([...PARCEL_TEAM], z.object({ from: dateStr, to: dateStr }), (ctx, i) => deliveredReport(ctx, i, 'sales', true)),
    /**
     * Cancelled at the confirmation and returned parcels of a period: why, by whom, from which company, the cost.
     * Everyone who works the orders reads it on his own ones (owner's choice, 27 Nov 2026: « Raisons des annulations »
     * in the three views of Terminé — a confirmation agent and a community manager too, an agency on its orders); what
     * the returns cost is the shop's money: the Super admin view only (the Administrateur and the Vendeur).
     */
    'orders.cancelReport': proc([...ORDER_STAFF], z.object({ from: dateStr, to: dateStr }), async (ctx, i) => {
      const r = await cancelReport(ctx, i, true);
      if (shopMoney(ctx)) return r;
      return {
        ...r,
        swapped: { ...r.swapped, fees: null },
        returns: { ...r.returns, fees: null, swapFees: null, companies: r.returns.companies.map((c) => ({ ...c, fees: null, swapFees: null })) },
      };
    }),
    /**
     * Why these orders were lost at the confirmation (Annulé › À la confirmation): the owner's type and its reason
     * (lostKind), and what the team wrote when it cancelled. Only orders the person may read in his lists.
     */
    'orders.lostWhy': proc([...ORDER_STAFF], z.object({ ids: z.array(id).max(500) }), async (ctx, i) => {
      const out: Record<string, { type: string; reason: string; note: string | null; asked: boolean }> = {};
      if (!i.ids.length || noOrderAccess(ctx)) return out;
      const own = onlyOwnDeliveries(ctx);
      const rows = await ctx.db.query(
        `SELECT o.id, o.conf_status AS s, o.came, ${CONF_NOTE_SQL} AS note FROM orders o
          WHERE o.id = ANY($1) AND o.conf_status = ANY($2)${own ? ' AND o.livreur_id = $3' : ''}${andSql(listScopeSql(ctx))}`,
        own ? [i.ids, CONF_DONE_BAD, ctx.session.profile.id] : [i.ids, CONF_DONE_BAD],
      );
      // `asked`: a person cancelled it or marked it a fake (CONF_NEEDS_WHY), not Pilotix after the calls with no answer
      for (const r of rows)
        out[String(num(r.id))] = { ...lostKind(String(r.s), r.note, r.came), note: teamNote(r.note), asked: CONF_NEEDS_WHY.includes(r.s) && !AUTO_NO_ANSWER.test(r.note ?? '') };
      return out;
    }),
    /** Annulé › Swappés: each order's old tracking, the order that got its parcel, its swap fee (the shop's money only). */
    'orders.swapsOut': proc([...ORDER_STAFF], z.object({ ids: z.array(id).max(500) }), async (ctx, i) => {
      if (!i.ids.length || noOrderAccess(ctx)) return {} as Record<string, SwapOut>;
      const own = onlyOwnDeliveries(ctx);
      const ok = await ctx.db.query(
        `SELECT o.id FROM orders o WHERE o.id = ANY($1)${own ? ' AND o.livreur_id = $2' : ''}${andSql(listScopeSql(ctx))}`,
        own ? [i.ids, ctx.session.profile.id] : [i.ids],
      );
      return swapsOut(ctx.db, ok.map((r: any) => num(r.id)), shopMoney(ctx));
    }),
    /** The reason given for these orders: why they were cancelled at the confirmation (conf) or came back (back). */
    'orders.reasons': proc(null, z.object({ ids: z.array(id).max(500), of: z.enum(['conf', 'back']) }), async (ctx, i) => {
      const out: Record<string, string | null> = {};
      if (!i.ids.length || noOrderAccess(ctx)) return out;
      const own = onlyOwnDeliveries(ctx);
      const rows = await ctx.db.query(`SELECT o.id, ${REASON_SQL[i.of]} AS reason FROM orders o WHERE o.id = ANY($1)${own ? ' AND o.livreur_id = $2' : ''}`, own ? [i.ids, ctx.session.profile.id] : [i.ids]);
      for (const r of rows) out[String(num(r.id))] = r.reason ?? null;
      return out;
    }),
  };
}

/** "Bilan des livraisons": delivered in the period, cashed or not, courier fees, returns, net to receive — total and per company.
 * Orders and SAV ticket parcels are counted apart (`sales` / `ticket_parcels`). */
/** `team`: Commandes › Livré's numbers follow its list (an agent manager: his team's orders, listScopeSql). */
export async function deliveredReport(ctx: Ctx, i: { from: string; to: string }, view: 'sales' | 'ticket_parcels' = 'sales', team = false) {
  const R = await companyRules(ctx.db);
  const base = `FROM ${view} o LEFT JOIN delivery_companies co ON co.id = o.company_id`;
  const scope = andSql(team ? listScopeSql(ctx) : rowScopeSql(ctx));
  const D = await ctx.db.query(`SELECT ${FEE_COLS} ${base} WHERE o.follow_status = 'delivered' AND o.delivered_at >= $1 AND o.delivered_at < $2${scope}`, [i.from, i.to]);
  // the returns on the day their delivery was cancelled, like Terminé's Retours (the owner's rule, 30 Nov 2026: « same »)
  const B = await ctx.db.query(
    `SELECT ${FEE_COLS} ${base} WHERE o.follow_status IN (${SQL_FOLLOW_BACK}) AND ${followChangedHintSql('o', '$1', '$2')}
       AND ${cancelDaySql('o')} >= $1 AND ${cancelDaySql('o')} < $2${scope}`,
    [i.from, i.to],
  );
  // the parcels their company gave to another customer in the period: their swap fee, like a return fee (the owner's
  // rule, 25 Nov 2026), on the order whose customer did not take it
  const S = await ctx.db.query(
    `SELECT * FROM (SELECT ${FEE_COLS}, ${swapFeeSql()} AS swap_fee, ${swapAtSql()} AS swap_at ${base}
       WHERE o.follow_status = 'cancelled' AND o.sub_status = 'annule_swappe'${scope}) s
     WHERE s.swap_fee > 0 AND s.swap_at >= $1 AND s.swap_at < $2`,
    [i.from, i.to],
  );
  type Agg = { companyId: number | null; name: string; kind: string | null; n: number; amount: number; cashed: number; cashedN: number; uncashed: number; uncashedN: number; fees: number; overweight: number; returns: number; returnFees: number; returnOverweight: number; swaps: number; swapFees: number; netToReceive: number; noTariff: number };
  const empty = (companyId: number | null, name: string, kind: string | null): Agg => ({ companyId, name, kind, n: 0, amount: 0, cashed: 0, cashedN: 0, uncashed: 0, uncashedN: 0, fees: 0, overweight: 0, returns: 0, returnFees: 0, returnOverweight: 0, swaps: 0, swapFees: 0, netToReceive: 0, noTariff: 0 });
  const M = new Map<number, Agg>();
  const T = empty(null, 'Total', null);
  const noRule = new Set<string>();
  const g = (o: any) => {
    const k = num(o.company_id);
    if (!M.has(k)) M.set(k, empty(o.company_id ? k : null, o.company ?? 'Sans société', o.company_kind ?? null));
    return M.get(k)!;
  };
  for (const o of D) {
    const x = parcelFees(o, R);
    const v = num(o.total);
    for (const z of [g(o), T]) {
      z.n++;
      z.amount += v;
      z.fees += x.liv;
      z.overweight += x.extra;
      if (o.cashed) {
        z.cashed += v;
        z.cashedN++;
      } else {
        z.uncashed += v;
        z.uncashedN++;
        z.netToReceive += v - x.liv - x.extra;
      }
      if (!x.fromTariff && o.company_id) z.noTariff++;
    }
    if (o.company_id && !R.ruled.has(num(o.company_id))) noRule.add(o.company ?? '—');
  }
  for (const o of B) {
    const x = parcelFees(o, R);
    for (const z of [g(o), T]) {
      z.returns++;
      z.returnFees += x.ret;
      z.returnOverweight += x.extraRet;
      z.netToReceive -= x.ret + x.extraRet;
    }
  }
  for (const o of S) {
    const fee = num(o.swap_fee);
    for (const z of [g(o), T]) {
      z.swaps++;
      z.swapFees += fee;
      z.netToReceive -= fee;
    }
  }
  return { total: T, companies: [...M.values()].sort((a, b) => b.amount - a.amount), noOverweightRule: [...noRule] };
}

/**
 * Why the orders were lost at the confirmation, the owner's 4 types in his order then the duplicates, each with its
 * reasons (« Fake » and « Client annule »: the most given first). Every type is there, even at 0, so the card stays still.
 */
export function lostKinds(rows: { s: unknown; note?: unknown; came?: unknown }[]) {
  const K = new Map<string, { n: number; reasons: Map<string, number> }>([...LOST_TYPES, 'duplicate'].map((t) => [t, { n: 0, reasons: new Map() }]));
  for (const r of rows) {
    const k = lostKind(String(r.s), r.note == null ? null : String(r.note), r.came == null ? null : String(r.came));
    const x = K.get(k.type)!;
    x.n++;
    if (k.type === 'fake' || k.type === 'client') x.reasons.set(k.reason, (x.reasons.get(k.reason) ?? 0) + 1);
  }
  return [...K.entries()].map(([type, x]) => ({
    type,
    n: x.n,
    reasons: [...x.reasons.entries()].map(([reason, n]) => ({ reason, n })).sort((a, b) => b.n - a.n || a.reason.localeCompare(b.reason)),
  }));
}

/** The reasons given, most frequent first; beyond the first six they are « others ». */
function topReasons(rows: { reason: string | null }[]) {
  const m = new Map<string, number>();
  let none = 0;
  for (const r of rows) {
    if (!r.reason) none++;
    else m.set(r.reason, (m.get(r.reason) ?? 0) + 1);
  }
  const all = [...m.entries()].map(([reason, n]) => ({ reason, n })).sort((a, b) => b.n - a.n);
  const others = all.slice(6).reduce((s, x) => s + x.n, 0);
  return { top: all.slice(0, 6), others, none };
}

/**
 * The shop's money (what it cashed, what it paid, what the returns cost): its Administrateur and its Vendeur — the Super
 * admin view (owner's choice, 27 Nov 2026); never an agency's people, a manager or an agent.
 */
export const shopMoney = (ctx: Ctx) => agencyOf(ctx) === null && isShopOwner(ctx.session);

/** What was lost over a period: orders cancelled at the confirmation (their status, the reason given, by which agent,
 *  out of every order decided) and parcels coming back (why, from which company, what that costs). Each one on the day
 *  its status changed, like their lists (statusday.ts), and the delivery rates are Suivi › Statistiques': out of every
 *  parcel whose delivery ended in the period — delivered, returned, swapped or lost (the owner's rule, 30 Nov 2026). */
/** `team`: Commandes › Annulé's numbers follow its lists (an agent manager: his team's orders, listScopeSql). */
/**
 * Orders whose parcel their company gave to another customer (« Annulé · swappé », the owner's rule, 3 Dec 2026: « it
 * goes back to returned but under swappé »): the tracking each had (kept on its swap step: the order itself lost it), the
 * order that got the parcel and its tracking now, and the swap fee counted on it (`money`: else null).
 */
export async function swapsOut(db: Db, ids: number[], money: boolean): Promise<Record<string, SwapOut>> {
  const out: Record<string, SwapOut> = {};
  if (!ids.length) return out;
  const rows = await db.query(
    `SELECT o.id, ${swapFeeSql()} AS fee, s.data->>'tracking' AS tracking, b.id AS to_id, b.ref AS to_ref, b.tracking AS to_tracking
       FROM orders o
       LEFT JOIN LATERAL (SELECT e.data FROM order_events e WHERE e.order_id = o.id AND e.kind = 'follow_status' AND e.data->>'swap_to' IS NOT NULL
                          ORDER BY e.at DESC, e.id DESC LIMIT 1) s ON true
       LEFT JOIN orders b ON b.id = (s.data->>'swap_to')::bigint
      WHERE o.id = ANY($1) AND o.follow_status = 'cancelled' AND o.sub_status = 'annule_swappe'`,
    [ids],
  );
  for (const r of rows)
    out[String(num(r.id))] = { tracking: r.tracking ?? null, toId: numOrNull(r.to_id), toRef: r.to_ref ?? null, toTracking: r.to_tracking ?? null, fee: money ? num(r.fee) : null };
  return out;
}

export async function cancelReport(ctx: Ctx, i: { from: string; to: string }, team = false) {
  const scope = andSql(team ? listScopeSql(ctx) : rowScopeSql(ctx));
  const C = await ctx.db.query(
    `SELECT o.conf_status AS s, o.total, o.agent_id, p.name AS agent, ${REASON_SQL.conf} AS reason, o.came, ${CONF_NOTE_SQL} AS note
     FROM sales o LEFT JOIN profiles p ON p.id = o.agent_id
     WHERE o.conf_status = ANY($1) AND ${confChangedHintSql('o', '$2', '$3')} AND ${confDaySql('o')} >= $2 AND ${confDaySql('o')} < $3${scope}`,
    [CONF_DONE_BAD, i.from, i.to],
  );
  const OK = await ctx.db.query<{ agent_id: unknown; agent: string | null; n: number }>(
    `SELECT o.agent_id, p.name AS agent, count(*)::int AS n FROM sales o LEFT JOIN profiles p ON p.id = o.agent_id
     WHERE o.confirmed_at >= $1 AND o.confirmed_at < $2 AND NOT (o.conf_status = ANY($3))${scope} GROUP BY 1, 2`,
    [i.from, i.to, CONF_DONE_BAD],
  );
  const byStatus = Object.fromEntries(CONF_DONE_BAD.map((s) => [s, 0])) as Record<ConfStatus, number>;
  type Agent = { id: number | null; name: string | null; n: number; confirmed: number; rate: number | null };
  const A = new Map<number, Agent>();
  const agent = (id: unknown, name: string | null) => {
    const k = num(id);
    if (!A.has(k)) A.set(k, { id: id == null ? null : k, name, n: 0, confirmed: 0, rate: null });
    return A.get(k)!;
  };
  let amount = 0;
  for (const r of C) {
    byStatus[r.s as ConfStatus] = (byStatus[r.s as ConfStatus] ?? 0) + 1;
    amount += num(r.total);
    agent(r.agent_id, r.agent).n++;
  }
  let confirmed = 0;
  for (const r of OK) {
    confirmed += num(r.n);
    agent(r.agent_id, r.agent).confirmed += num(r.n);
  }
  const rate = (bad: number, good: number) => (bad + good > 0 ? bad / (bad + good) : null);
  const agents = [...A.values()]
    .map((a) => ({ ...a, rate: rate(a.n, a.confirmed) }))
    .filter((a) => a.n > 0)
    .sort((a, b) => b.n - a.n || (b.rate ?? 0) - (a.rate ?? 0));

  // the parcels coming back (on their cancel day), their reason, and what their return costs
  const R = await companyRules(ctx.db);
  const B = await ctx.db.query(
    `SELECT o.follow_status AS s, ${REASON_SQL.back} AS reason, ${FEE_COLS}
     FROM sales o LEFT JOIN delivery_companies co ON co.id = o.company_id
     WHERE o.follow_status IN (${SQL_FOLLOW_BACK}) AND ${followChangedHintSql('o', '$1', '$2')}
       AND ${cancelDaySql('o')} >= $1 AND ${cancelDaySql('o')} < $2${scope}`,
    [i.from, i.to],
  );
  // how every parcel whose delivery ended in the period ended, per company (the rule of Suivi › Statistiques)
  const E = await ctx.db.query(
    `SELECT x.company_id, co.name AS company, co.kind AS company_kind, x.outcome, count(*)::int AS n
     FROM (SELECT o.company_id, ${deliveryOutcomeSql('o')} AS outcome, ${deliveryDoneSql('o')} AS done_at FROM sales o
       WHERE o.follow_status IS NOT NULL AND ${followChangedHintSql('o', '$1', '$2')}${scope} OFFSET 0) x
     LEFT JOIN delivery_companies co ON co.id = x.company_id
     WHERE x.done_at >= $1 AND x.done_at < $2 GROUP BY 1, 2, 3, 4`,
    [i.from, i.to],
  );
  // the parcels their company gave to another customer (« Swappés »), on the day of the swap — Annulé's third list
  const SW = await ctx.db.query(
    `SELECT count(*)::int AS n, coalesce(sum(${swapFeeSql()}), 0) AS fees FROM sales o
      WHERE o.follow_status = 'cancelled' AND o.sub_status = 'annule_swappe' AND ${followChangedHintSql('o', '$1', '$2')}
        AND ${cancelDaySql('o')} >= $1 AND ${cancelDaySql('o')} < $2${scope}`,
    [i.from, i.to],
  );
  // (the swaps' fees: Bilan des livraisons, on the swap day)
  const d = await deliveredReport(ctx, i, 'sales', team);
  type Co = { companyId: number | null; name: string; kind: string | null; returns: number; delivered: number; done: number; fees: number; swaps: number; swapFees: number };
  const CO = new Map<number, Co>();
  const co = (id: unknown, name: string | null, kind: string | null) => {
    const k = num(id);
    if (!CO.has(k)) CO.set(k, { companyId: id ? k : null, name: name ?? 'Sans société', kind, returns: 0, delivered: 0, done: 0, fees: 0, swaps: 0, swapFees: 0 });
    return CO.get(k)!;
  };
  let done = 0;
  let delivered = 0;
  for (const e of E) {
    const c = co(e.company_id, e.company, e.company_kind);
    const n = num(e.n);
    c.done += n;
    done += n;
    if (e.outcome === 'delivered') {
      c.delivered += n;
      delivered += n;
    }
  }
  let fees = 0;
  for (const o of B) {
    const x = parcelFees(o, R);
    const c = co(o.company_id, o.company, o.company_kind);
    c.returns++;
    c.fees += x.ret + x.extraRet;
    fees += x.ret + x.extraRet;
  }
  for (const s of d.companies) {
    if (!s.swaps) continue;
    const c = co(s.companyId, s.name, s.kind);
    c.swaps += s.swaps;
    c.swapFees += s.swapFees;
    c.fees += s.swapFees;
  }
  const share = (part: number, all: number) => (all > 0 ? part / all : null);
  const companies = [...CO.values()]
    .filter((c) => c.returns > 0 || c.swaps > 0)
    .map((c) => ({ companyId: c.companyId, name: c.name, kind: c.kind, returns: c.returns, delivered: c.delivered, rate: share(c.returns, c.done), fees: c.fees, swaps: c.swaps, swapFees: c.swapFees }))
    .sort((a, b) => b.returns - a.returns);
  return {
    /** « Swappés »: nothing comes back to the depot; what they cost is their swap fee */
    swapped: { n: num(SW[0]?.n), fees: num(SW[0]?.fees) as number | null },
    conf: { n: C.length, amount, confirmed, rate: rate(C.length, confirmed), byStatus, reasons: topReasons(C as any), kinds: lostKinds(C), agents },
    returns: {
      n: B.length,
      returning: B.filter((r: any) => r.s === 'returning').length,
      returned: B.filter((r: any) => r.s === 'returned').length,
      amount: B.reduce((s: number, r: any) => s + num(r.total), 0),
      fees: fees + d.total.swapFees,
      swaps: d.total.swaps,
      swapFees: d.total.swapFees,
      delivered,
      /** every parcel whose delivery ended in the period: delivered, returned, swapped or lost */
      done,
      rate: share(B.length, done),
      reasons: topReasons(B as any),
      companies,
    },
  };
}

// ---------------------------------------------------------------- the procedures
export const OrderNoteInput = z.object({
  note: z.string().max(ORDER_LIMITS.orderNoteMax).nullable(),
  field: z.enum(['event', 'internal', 'delivery', 'customer']).default('event'),
  previous: z.string().nullable().optional(),
});

/** Saves one note independently from cart, delivery, and status changes. */
export async function saveOrderNote(ctx: Ctx, orderId: number, input: z.infer<typeof OrderNoteInput>, access?: 'sav') {
  await getOrder(ctx, orderId, ctx.db, access);
  const col = { internal: 'internal_note', delivery: 'delivery_note', customer: 'customer_note', event: null }[input.field];
  const note = input.note?.trim() || null;
  if (!col && !note) throw bad('Écrivez une note');
  if (col && col !== 'internal_note') await guardHands(ctx, [orderId], true);
  await ctx.db.tx(async (tx) => {
    if (col) {
      const values = input.previous === undefined ? [orderId, note] : [orderId, note, input.previous];
      const check = input.previous === undefined ? '' : ` AND ${col} IS NOT DISTINCT FROM $3`;
      const rows = await tx.query(`UPDATE orders SET ${col} = $2, updated_at = now(), version = version + 1 WHERE id = $1${check} RETURNING id`, values);
      if (!rows.length) throw bad('Cette note a changé. Actualisez la commande avant de réessayer.');
    }
    await addEvent(tx, orderId, ctx.session.profile.id, 'note', null, input.field, note);
  });
  ctx.emit({ type: 'orderNote', id: orderId });
  return { ok: true };
}

export const ordersProcs = {
  ...orderExtraProcs(),
  'orders.list': proc(null, ListInput, async (ctx, f) => {
    const p = await listOrders(ctx, f, { team: true });
    return { ...p, rows: await withClientScores(ctx, p.rows) };
  }),
  'orders.counts': proc(null, z.object({}), (ctx) => orderCounts(ctx)),
  'orders.get': proc(null, z.object({ id }), async (ctx, { id }) => {
    const o = (await withClientScores(ctx, [await getOrder(ctx, id)]))[0];
    const row = (
      await ctx.db.query(
        `SELECT o.courier_fees, o.tracking, o.livreur_id, o.is_stopdesk, co.kind, co.config, f.home, f.desk, f.return_fee,
           (SELECT coalesce(sum(p.weight_kg * i.qty), 0) FROM order_items i JOIN products p ON p.id = i.product_id WHERE i.order_id = o.id) AS kg
         FROM orders o LEFT JOIN delivery_companies co ON co.id = o.company_id LEFT JOIN delivery_fees f ON f.company_id = o.company_id AND f.wilaya_id = ${feeWilayaSql('o.company_id', 'o.wilaya_id')}
         WHERE o.id = $1`,
        [id],
      )
    )[0];
    const fees = apiFees(row?.courier_fees);
    // with what Pilotix declared to the company (its products' weight, or 1 kg — « Tarifs »): « ZR a pesé 7 kg (déclaré 4 kg) »
    const declared = declaredKg(row?.kg, parcelWeightOf(row?.config));
    let courierFees: Order['courierFees'] = fees
      ? { delivery: fees.delivery, ret: fees.ret, weight: fees.weight, weightRet: fees.weightRet, kg: wholeKg(fees.kg), declaredKg: declared, exact: fees.exact }
      : null;
    // a company without its fees by API whose « Surpoids » is set (Tarifs): its price list + its weight fee on the weight
    // declared, on the delivery and — its rule says so — on the return
    if (!courierFees && row?.tracking && !row.livreur_id && row.home !== null && row.home !== undefined) {
      const rule = weightRuleOf(row.kind, row.config);
      // once its company said the weight it found (« Pesé 7 kg par Yalidine »): the products' weight never counts
      const found = wholeKg(courierFeesOf(row.courier_fees)?.kg);
      if (rule.perKg > 0 && row.kind !== 'own' && !feesByApi(row.kind) && found !== null) {
        const w = ruleFee(row.kind, rule, knownKg(row.courier_fees));
        courierFees = { delivery: num(row.is_stopdesk ? row.desk : row.home), ret: num(row.return_fee), weight: w, weightRet: rule.onReturn ? w : 0, kg: found, declaredKg: declared, exact: false, byRule: true };
      }
    }
    // its parcel given to another customer: what the company takes is its swap fee, counted here like a return fee
    if (o.followStatus === 'cancelled' && o.subStatus === 'annule_swappe') {
      const sw = (await ctx.db.query(`SELECT ${swapFeeSql()} AS fee, (SELECT e.data->>'swap_same' FROM order_events e WHERE e.order_id = o.id AND e.kind = 'follow_status' AND e.data->>'swap_to' IS NOT NULL ORDER BY e.at DESC, e.id DESC LIMIT 1) AS same FROM orders o WHERE o.id = $1`, [id]))[0];
      if (num(sw?.fee) > 0) courierFees = { delivery: null, ret: null, weight: 0, weightRet: 0, kg: null, declaredKg: declared, exact: false, swap: { fee: num(sw.fee), same: sw.same === 'true' } };
    }
    const swapOut = o.followStatus === 'cancelled' && o.subStatus === 'annule_swappe' ? ((await swapsOut(ctx.db, [id], true))[String(id)] ?? null) : null;
    return { ...o, pay: await payOf(ctx.db, o), courierFees, swapOut };
  }),
  'orders.events': proc(null, z.object({ id }), async (ctx, { id }) => {
    const o = await getOrder(ctx, id);
    let rows = await ctx.db.query(
      'SELECT e.*, p.name AS user_name, p.agency_id AS user_agency FROM order_events e LEFT JOIN profiles p ON p.id = e.user_id WHERE e.order_id = $1 ORDER BY e.at, e.id',
      [id],
    );
    // Affectation automatique › « réinitialiser l'historique »: an agent given an order again sees it from his turn
    // (its creation and its notes stay); managers see everything
    const me = ctx.session.profile.id;
    // « Envoyer comme nouvelle » (the owner, 8 Dec 2026): everyone but the owner sees the order from that moment (its
    // creation and Pilotix's own notes stay)
    if (!isShopOwner(ctx.session)) {
      const fresh = rows.filter((r: any) => r.kind === 'assign' && (typeof r.data === 'string' ? JSON.parse(r.data) : r.data)?.asNew).at(-1);
      if (fresh) {
        const t = Date.parse(new Date(fresh.at).toISOString());
        rows = rows.filter((r: any) => r.kind === 'created' || (r.kind === 'note' && r.user_id === null) || Date.parse(new Date(r.at).toISOString()) >= t);
      }
    }
    if (!isShopManager(ctx.session)) {
      const cfg = await getAssign(ctx.db);
      const mine = o.agentId === me && cfg.conf.hideHistory ? 'conf' : o.followAgentId === me && cfg.follow.hideHistory ? 'follow' : null;
      if (mine) {
        // given by the split or by a rotation (Affectation › rotation)
        const since = (await ctx.db.query(`SELECT max(at) AS at FROM order_events WHERE order_id = $1 AND kind IN ('assign', 'rotate') AND to_value = $2`, [id, String(me)]))[0]?.at;
        const before = rows.some((r: any) => (r.kind === 'assign' || r.kind === 'rotate') && r.to_value !== String(me) && since && Date.parse(new Date(r.at).toISOString()) < Date.parse(new Date(since).toISOString()));
        if (since && before) rows = rows.filter((r: any) => r.kind === 'created' || (r.kind === 'note' && r.user_id === null) || Date.parse(new Date(r.at).toISOString()) >= Date.parse(new Date(since).toISOString()));
      }
    }
    // what no person did shows where it came from, never the account the server works with: the delivery company for
    // its statuses (« ZR »), the landing page / Dellal / form / sheet / site for an order that came by itself — told by
    // the line itself (since 24 Nov 2026), else found from the order (the older lines)
    const src = (
      await ctx.db.query(
        `SELECT o.landing_id, o.conversation_id, o.came, o.source, o.utm, o.ext_order_id, c.name AS company,
           EXISTS (SELECT 1 FROM sheet_rows s WHERE s.order_id = o.id) AS sheet
         FROM orders o LEFT JOIN delivery_companies c ON c.id = o.company_id WHERE o.id = $1`,
        [id],
      )
    )[0];
    const utm = src && (typeof src.utm === 'string' ? JSON.parse(src.utm) : src.utm);
    // (an order a person typed in a chat — the Community manager's — is that person's, never Dellal's)
    const made = src && !(src.came === 'hand' && src.conversation_id != null)
      ? autoSourceOf({ landing: src.landing_id != null, chat: src.conversation_id != null, lead: !!utm?.leadgen_id, sheet: !!src.sheet, site: src.ext_order_id != null, source: src.source })
      : null;
    const createdAt = rows.find((r: any) => r.kind === 'created')?.at;
    // who did it: an agency's person is the agency for the store's side (agencies.ts › sideNameOf; imported here, not at
    // the top: agencies.ts imports this module)
    const nameOf = await (await import('./agencies')).sideNameOf(ctx);
    return rows.map(
      (r: any): OrderEvent => {
        const data = typeof r.data === 'string' ? JSON.parse(r.data) : r.data;
        const d = r.kind === 'undo' ? data : null;
        // (made with the order: confirmed at once by Dellal, its « À préparer »)
        const withOrder = r.kind === 'created' || (r.kind === 'follow_status' && r.from_value === null && r.to_value === 'to_prepare' && createdAt && iso(r.at) === iso(createdAt));
        // (« by » of a status line only: an « undo » line keeps there who had made the change it undid)
        const own = (r.kind === 'created' || r.kind === 'follow_status') && data?.by ? String(data.by) : null;
        const by = own ?? courierWho(r.kind, r.note, data, src?.company ?? null) ?? (withOrder ? made : null);
        return {
          id: num(r.id), orderId: num(r.order_id), at: iso(r.at), userId: by ? null : numOrNull(r.user_id), userName: by ?? (r.user_name == null ? r.user_name : nameOf(numOrNull(r.user_agency), String(r.user_name))), kind: r.kind, fromValue: r.from_value, toValue: r.to_value, note: r.note,
          ...(d ? { undo: { area: d.area === 'follow' ? 'follow' : 'conf', by: d.by ?? null, at: d.at ? iso(d.at) : iso(r.at) } } : {}),
          ...(r.kind === 'conf_status' && data?.busy ? { busyTry: num(data.att) + 1 } : {}),
          // (a « Rappel »: its time and the try it stays on — « À rappeler · 18:00 · Tentative 02 »)
          ...(r.kind === 'conf_status' && data?.callback ? { callbackTry: { at: iso(data.callback), n: Math.max(1, num(data.tries)) } } : {}),
        };
      },
    );
  }),
  // the upsell is always counted by Pilotix: a mark sent by a screen is not taken (only Dellal, inside, marks what it sold in addition)
  'orders.create': proc(['confirmation', 'suivi', 'depot', 'cm'], CreateInput, async (ctx, { conversationId, extOrderId, ...i }) => {
    // a store's order number: only the store webhook (the shop's system account, an administrator, « via api ») gives one
    if (extOrderId && !(i.via === 'api' && ctx.session.isAdmin)) throw forbidden();
    // an exchange leaves free (the customer only pays the delivery): it is made by the SAV (sav.exchange), from a real
    // ticket — never typed as a free order to anyone. Only the administrator may type one directly.
    if (i.isExchange && !ctx.session.isAdmin) throw forbidden('Un échange se fait depuis le SAV');
    // the Community manager (owner's choice, 25 Nov 2026): only the order of a chat or a call, its company chosen by Pilotix
    // or the team. It stays hers and she confirms it herself (26 Nov 2026), from Confirmation after her call — never
    // « Confirmer » while typing it. (Her own roles: the session's include the confirmation.)
    if (cmOnly(ctx.session.profile.roles)) {
      if (i.via) throw forbidden();
      if (!CM_CHANNELS.includes(i.channel)) throw forbidden('Un community manager crée seulement la commande d’un chat ou d’un appel');
      if (i.confirm) throw forbidden('Confirmez la commande depuis Confirmation, après votre appel au client');
      if (i.companyId) throw forbidden('La société de livraison est choisie par Pilotix ou par l’équipe');
    }
    // typed in a chat of Pilot Message (« Créer la commande »): linked to it, like an order Dellal takes — the chat shows it,
    // the ad that brought the customer counts it, Meta hears of it — with the chat's own channel
    const chat = conversationId ? await chatToOrder(ctx, conversationId) : null;
    const input = { ...i, items: i.items.map((x) => ({ ...x, isUpsell: false })), ...(chat ? { channel: chat.channel, source: chat.source, utm: chat.utm ?? i.utm ?? null } : {}) };
    const o = await createOrder(ctx, input, ctx.db, {
      guard: i.via === 'api' ? 'check' : 'note',
      came: i.via === 'api' ? 'site' : 'hand',
      ...(extOrderId ? { extOrderId } : {}),
      ...(chat ? { conversationId: chat.id, adsetId: chat.adsetId } : {}),
    });
    if (chat)
      await ctx.db.query(
        `UPDATE conversations SET order_id = $2, orders_count = orders_count + 1, phone = COALESCE(phone, $3), customer_name = COALESCE(customer_name, $4),
           customer_id = COALESCE(customer_id, (SELECT id FROM customers WHERE phone = $3)) WHERE id = $1`,
        [chat.id, o.id, o.phone, o.customerName],
      );
    await sendInPreview(ctx);
    return o;
  }),
  'orders.update': proc([...ORDER_TEAM], UpdateInput, async (ctx, i) => {
    // a number hidden from this person (3 days after the order is over: oldphones.ts) comes back empty from the screen:
    // the order keeps its own numbers, never wiped by a form saved without them
    if (i.phone !== undefined || i.phone2 !== undefined) {
      const cur = (await ctx.db.query<{ phone: string }>('SELECT phone FROM orders WHERE id = $1', [i.id]))[0];
      if (cur && (await phoneHiddenFor(ctx, cur.phone))) i = { ...i, phone: undefined, phone2: undefined };
    }
    return updateOrder(ctx, i);
  }),
  'orders.setConf': proc(['confirmation'], ConfInput, (ctx, i) => setConf(ctx, i)),
  /**
   * The « Doublon » window (the owner's choice 3, 3 Dec 2026): this order and the client's other orders side by side.
   * Shared by every team of the seller (his agents, his agencies, his community managers); the other team is never
   * named (« Une autre équipe »). Read by whoever sees this order.
   */
  'orders.twins': proc(['confirmation'], z.object({ id }), async (ctx, { id }) => {
    await getOrder(ctx, id);
    const me = ctx.session.profile.id;
    const ids = [id, ...(await twinsOf(ctx.db, id)).map((x) => x.id)];
    const rows = await ctx.db.query(
      `SELECT o.id, o.ref, o.created_at, o.conf_status, o.follow_status, o.attempts, o.agent_id, o.wilaya_id, o.commune, o.is_stopdesk, o.total,
         o.confirmed_at, o.prepared_at, o.shipped_at, o.delivered_at, o.returned_at, co.name AS company_name,
         (SELECT coalesce(json_agg(json_build_object('productId', i.product_id, 'name', i.name, 'variantTitle', i.variant_title, 'qty', i.qty) ORDER BY i.id), '[]')
            FROM order_items i WHERE i.order_id = o.id) AS items
         FROM orders o LEFT JOIN delivery_companies co ON co.id = o.company_id WHERE o.id = ANY($1::bigint[])`,
      [ids],
    );
    const view = (r: any) => ({
      id: num(r.id), ref: String(r.ref), createdAt: iso(r.created_at), confStatus: r.conf_status as ConfStatus, followStatus: r.follow_status ?? null,
      attempts: num(r.attempts), wilayaId: numOrNull(r.wilaya_id), commune: r.commune ?? null, isStopdesk: !!r.is_stopdesk, total: num(r.total),
      items: (r.items ?? []) as { productId: number | null; name: string; variantTitle: string | null; qty: number }[],
      mine: r.agent_id != null && num(r.agent_id) === me,
      // where it is (the owner, 4 Dec 2026: « show us history and where the order is shipped or not »)
      confirmedAt: isoOrNull(r.confirmed_at), preparedAt: isoOrNull(r.prepared_at), shippedAt: isoOrNull(r.shipped_at),
      deliveredAt: isoOrNull(r.delivered_at), returnedAt: isoOrNull(r.returned_at), companyName: r.company_name ?? null,
    });
    const all = rows.map(view);
    const self = all.find((x) => x.id === id)!;
    return { order: self, twins: ids.slice(1).map((t) => all.find((x) => x.id === t)!).filter(Boolean) };
  }),
  'orders.reorderLink': proc(['confirmation'], z.object({ id, draft: anyUuid().optional() }), async (ctx, { id }) => {
    await getOrder(ctx, id);
    const token = Array.from(globalThis.crypto.getRandomValues(new Uint8Array(32)), (byte) => byte.toString(16).padStart(2, '0')).join('');
    return { token, path: `/api${ctx.shop?.slug ? `/s/${ctx.shop.slug}` : ''}/reorder/${id}/${token}` };
  }),
  'orders.setFollow': proc([...DELIVERY_TEAM], FollowInput, (ctx, i) => setFollow(ctx, i)),

  'orders.assignAgent': proc([...CONF_MANAGERS], z.object({ ids, agentId: id.nullable(), asNew: z.boolean().optional() }), async (ctx, { ids, agentId, asNew }) => {
    // a confirmation agency's chief and its chefs d'équipe: the managers of the agency's orders (agencyscope.ts: give)
    const manager = isShopManager(ctx.session) || agencyLead(ctx);
    if (!manager && agentId !== ctx.session.profile.id) throw forbidden('Seul un manager peut assigner à quelqu’un d’autre');
    // a chef d'équipe (not the owner, not the agency's chief) gives only his tree's orders, only to his tree (the owner,
    // 8 Dec 2026: « admin gives to the chef, the chef gives to his team »)
    const tree = await chefTree(ctx);
    if (tree) {
      if (agentId !== null && !tree.includes(agentId)) throw forbidden('Vous donnez les commandes seulement aux personnes de votre équipe');
    }
    // « Envoyer comme nouvelle » (the owner, 8 Dec 2026): the owner and the chefs (on their team's orders) only
    if (asNew && !manager) throw forbidden('Seul un chef d’équipe ou l’administrateur envoie une commande comme nouvelle');
    if (asNew && agentId === null) throw bad('Choisissez l’agent qui reçoit la commande comme nouvelle');
    // the bell: the new agent is told, and the one it was taken from (never the person who did it: inbox.ts)
    const given = new Map<number, number[]>();
    const taken = new Map<number, { id: number; to: number | null }[]>();
    const agency = agencyOf(ctx);
    // the seller takes an order back from his confirmation agency by giving it to one of his own people (owner's rule,
    // 26 Nov 2026: he never sees nor picks the agency's agents); « Désassigner » leaves the agency's orders with it
    const takesBack = agency === null && hasRole(ctx.session, 'vendeur');
    const back: number[] = [];
    // rule 2 of the agent manager's box, read first
    const boxFor = agentId !== null ? await boxesFor(ctx, ids, agentId, 'conf_manager_id') : null;
    await ctx.db.tx(async (tx) => {
      if (agentId !== null) {
        const target = (await tx.query('SELECT agency_id FROM profiles WHERE id = $1 AND active', [agentId]))[0];
        if (!target || numOrNull(target.agency_id) !== agency) throw forbidden('L’affectation est réservée à l’équipe qui gère la confirmation');
      }
      for (const oid of ids) {
        const cur = (await tx.query('SELECT ref, agent_id, conf_manager_id, shipped_at, conf_agency_id, conf_status FROM orders WHERE id=$1 FOR UPDATE', [oid]))[0];
        if (!cur) continue;
        if (numOrNull(cur.conf_agency_id) !== agency) {
          if (!takesBack || cur.conf_agency_id == null) throw forbidden('L’affectation est réservée à l’équipe qui gère la confirmation');
          if (agentId === null) continue;
          if (!(CONF_TODO as string[]).includes(cur.conf_status)) throw bad(`${cur.ref} est déjà traitée par l’agence : elle y reste`);
          // (the agency's agent manager stays with the agency)
          await tx.query('UPDATE orders SET conf_agency_id = NULL, conf_manager_id = NULL, locked_by = NULL, locked_until = NULL, version = version + 1 WHERE id = $1', [oid]);
          cur.conf_manager_id = null;
          await addEvent(tx, oid, ctx.session.profile.id, 'note', String(cur.conf_agency_id), null, 'Équipe responsable : confirmation');
          back.push(oid);
        }
        if (!manager && cur.agent_id && num(cur.agent_id) !== ctx.session.profile.id) throw forbidden();
        // (his tree's: its agent, or its agent manager — an order waiting « à donner » in his box or a chef's under him)
        const inTree = (x: unknown) => x != null && !!tree?.includes(num(x));
        if (tree && !inTree(cur.agent_id) && !inTree(cur.conf_manager_id)) throw forbidden(`${cur.ref} n’est pas à votre équipe : l’administrateur vous la donne d’abord`);
        // an agent never takes an order nobody has: his manager gives it (an agency's agent: his agency's chiefs)
        if (!manager && !cur.agent_id) throw forbidden('Votre manager vous donne les commandes');
        // « Envoyer comme nouvelle »: only an order still being confirmed (« En cours ») starts again from zero
        if (asNew && (!(CONF_TODO as string[]).includes(cur.conf_status) || cur.shipped_at)) throw bad(`${cur.ref} n’est plus en confirmation : elle ne peut pas repartir comme nouvelle`);
        // the agent of an order confirmed (or gone) is the one paid for it: only the administrator changes it then (the
        // owner, 11 Dec 2026: « once is confirmed or after that we cant », « Admin only »)
        if (confLocked(cur) && !fixesLocked(ctx)) throw bad(`${cur.ref} est déjà confirmée : seul l’administrateur change son agent`);
        // the agent manager's box (the owner, 10 Dec 2026, rule 2): an agent outside its manager's team — or given an
        // order with nobody in the box — brings his own chef there; taken off (null), the order waits in its manager's box
        const box = boxFor ? boxFor(numOrNull(cur.conf_manager_id)) : numOrNull(cur.conf_manager_id);
        await tx.query('UPDATE orders SET agent_id=$2, conf_manager_id = $3, assigned_at = CASE WHEN $2::bigint IS NULL THEN NULL ELSE now() END, updated_at=now() WHERE id=$1', [oid, agentId, box]);
        // already paid: whoever was paid for it gives it back, the new one is paid (pay.ts › pay_moves)
        await (await import('./pay')).movePaid(tx, oid, { agent: numOrNull(cur.agent_id), manager: numOrNull(cur.conf_manager_id) }, { agent: agentId, manager: box }, ctx.session.profile.id || null);
        await addEvent(tx, oid, ctx.session.profile.id, 'assign', cur.agent_id ? String(cur.agent_id) : null, agentId ? String(agentId) : null, asNew ? 'Envoyée comme nouvelle' : null, asNew ? { asNew: true } : undefined);
        if (asNew) {
          // status back to « Nouvelle » (« À vérifier » keeps its fake check), tries back to 0; the old lines stay in the
          // database, hidden from everyone but the owner (orders.events)
          const to = cur.conf_status === 'to_check' ? 'to_check' : 'new';
          await tx.query(`UPDATE orders SET conf_status = $2, attempts = 0, next_call_at = NULL, last_call_at = NULL, locked_by = NULL, locked_until = NULL,
            version = version + 1 WHERE id = $1`, [oid, to]);
          if (cur.conf_status !== to) await addEvent(tx, oid, ctx.session.profile.id, 'conf_status', cur.conf_status, to, 'Envoyée comme nouvelle', { asNew: true });
        }
        const was = numOrNull(cur.agent_id);
        // sent as new to the agent who has it: he is told too (it starts again for him)
        if (was === agentId) {
          if (asNew && agentId) given.set(agentId, [...(given.get(agentId) ?? []), oid]);
          continue;
        }
        if (agentId) given.set(agentId, [...(given.get(agentId) ?? []), oid]);
        if (was) taken.set(was, [...(taken.get(was) ?? []), { id: oid, to: agentId }]);
      }
      // taken back: its suivi comes back with it (routing.ts)
      await followConfSide(tx, back);
    });
    ctx.emit({ type: 'orders' });
    const by = ctx.session.profile.id;
    if (given.size) await tellGiven(ctx, 'conf', given, { by }).catch(() => {});
    if (taken.size) await tellTaken(ctx, taken, { by }).catch(() => {});
    return { ok: true };
  }),

  /**
   * « Assigner un manager » (the owner, 9–10 Dec 2026: « we have two affectations, to the agent manager and to the agent:
   * when we assign to the agent manager we do not assign him as agent confirmation »): the order goes into an agent
   * manager's box, never his agent box. Rule 1: its agent stays when he is in the manager's team, else it waits « à
   * donner » (an older order that this manager held as its agent moves into his box). null: the box is emptied, the
   * agent stays. Then the manager's own split (Tour de rôle, Moins chargé) gives what waits; on Manuel he gives it.
   */
  'orders.assignManager': proc([...CONF_MANAGERS], z.object({ ids, managerId: id.nullable() }), async (ctx, { ids, managerId }) => {
    if (!(isShopManager(ctx.session) || agencyLead(ctx))) throw forbidden('Seul un manager donne les commandes à un agent manager');
    const tree = await chefTree(ctx);
    const me = Number(ctx.session.profile.id);
    let name = '';
    if (managerId !== null) {
      // the chefs one may give to (a chef: those under him, or himself to take an order back into his box)
      const ok = (await managerPicks(ctx, 'confirmation')).some((p) => p.id === managerId) || (tree !== null && managerId === me);
      if (!ok) throw forbidden(tree ? 'Vous donnez seulement aux agents managers de votre équipe' : 'Cette personne n’est pas un agent manager');
      name = String((await ctx.db.query('SELECT name FROM profiles WHERE id = $1', [managerId]))[0]?.name ?? '');
    }
    const agency = agencyOf(ctx);
    const team = managerId !== null ? await managerTeam(ctx, managerId) : [];
    const waits: number[] = [];
    const taken = new Map<number, { id: number; to: number | null }[]>();
    await ctx.db.tx(async (tx) => {
      for (const oid of ids) {
        const cur = (await tx.query('SELECT ref, agent_id, conf_manager_id, shipped_at, conf_agency_id, conf_status FROM orders WHERE id = $1 FOR UPDATE', [oid]))[0];
        if (!cur) continue;
        if (numOrNull(cur.conf_agency_id) !== agency) throw forbidden('L’affectation est réservée à l’équipe qui gère la confirmation');
        const inTree = (x: unknown) => x != null && !!tree?.includes(num(x));
        if (tree && !inTree(cur.agent_id) && !inTree(cur.conf_manager_id)) throw forbidden(`${cur.ref} n’est pas à votre équipe : l’administrateur vous la donne d’abord`);
        // its agent manager is the one paid for it (the Superviseur plan): once confirmed (or gone), only the
        // administrator changes it (the owner, 11 Dec 2026: « once is confirmed or after that we cant », « Admin only »)
        if (confLocked(cur) && !fixesLocked(ctx)) throw bad(`${cur.ref} est déjà confirmée : seul l’administrateur change son agent manager`);
        const was = numOrNull(cur.conf_manager_id);
        const agent = numOrNull(cur.agent_id);
        // rule 1 (a manager is never kept as the agent: his older orders go into his box)
        const keep = agent !== null && agent !== managerId && (managerId === null || team.includes(agent));
        const next = keep ? agent : managerId === null ? agent : null;
        if (was === managerId && next === agent) continue;
        await tx.query(
          `UPDATE orders SET conf_manager_id = $2, agent_id = $3, assigned_at = CASE WHEN $3::bigint IS NULL THEN NULL ELSE assigned_at END,
             updated_at = now() WHERE id = $1`,
          [oid, managerId, next],
        );
        await (await import('./pay')).movePaid(tx, oid, { agent, manager: was }, { agent: next, manager: managerId }, me || null);
        await addEvent(tx, oid, me, 'note', was === null ? null : String(was), managerId === null ? null : String(managerId), managerId === null ? 'Agent manager retiré' : `Agent manager : ${name}`);
        if (agent !== null && next === null) taken.set(agent, [...(taken.get(agent) ?? []), { id: oid, to: null }]);
        if (managerId !== null && next === null && (CONF_TODO as string[]).includes(cur.conf_status) && !cur.shipped_at) waits.push(oid);
      }
    });
    ctx.emit({ type: 'orders' });
    if (taken.size) await tellTaken(ctx, taken, { by: me }).catch(() => {});
    // his split gives what waits in his box at once (Manuel: nothing moves, he gives it himself)
    for (const oid of waits) await assignNow(ctx, 'conf', oid);
    return { ok: true, n: ids.length };
  }),

  /**
   * « Assigner un agent » › the agency (owner's rule, 26 Nov 2026): the seller gives orders still to confirm to his
   * confirmation agency — the agency, never one of its agents (its chiefs or its Répartition give them out). He takes them
   * back by giving them to one of his own people (orders.assignAgent).
   */
  'orders.giveAgency': proc(['vendeur'], z.object({ ids, agencyId: id }), async (ctx, { ids, agencyId }) => {
    if (agencyOf(ctx) !== null) throw forbidden();
    if (!(await ctx.db.query(`SELECT 1 FROM agency_routes WHERE task = 'confirmation' AND agency_id = $1 LIMIT 1`, [agencyId])).length)
      throw bad('Cette agence ne fait pas la confirmation de votre boutique');
    const me = ctx.session.profile.id;
    const moved: number[] = [];
    const taken = new Map<number, { id: number; to: number | null }[]>();
    await ctx.db.tx(async (tx) => {
      for (const oid of ids) {
        const cur = (await tx.query('SELECT ref, agent_id, conf_status, conf_agency_id, is_exchange FROM orders WHERE id = $1 FOR UPDATE', [oid]))[0];
        if (!cur || cur.is_exchange || numOrNull(cur.conf_agency_id) === agencyId) continue;
        if (!(CONF_TODO as string[]).includes(cur.conf_status)) throw bad(`${cur.ref} n’est plus à confirmer`);
        await tx.query(
          `UPDATE orders SET conf_agency_id = $2, agent_id = NULL, conf_manager_id = NULL, assigned_at = NULL, locked_by = NULL, locked_until = NULL,
             route_product_id = COALESCE(route_product_id, (SELECT product_id FROM order_items WHERE order_id = $1 ORDER BY id LIMIT 1)),
             updated_at = now(), version = version + 1 WHERE id = $1`,
          [oid, agencyId],
        );
        await addEvent(tx, oid, me, 'note', cur.conf_agency_id == null ? null : String(cur.conf_agency_id), String(agencyId), 'Équipe responsable : confirmation');
        const was = numOrNull(cur.agent_id);
        if (was) taken.set(was, [...(taken.get(was) ?? []), { id: oid, to: null }]);
        moved.push(oid);
      }
      // its suivi follows (routing.ts)
      await followConfSide(tx, moved);
    });
    if (!moved.length) return { given: 0 };
    ctx.emit({ type: 'orders' });
    if (taken.size) await tellTaken(ctx, taken, { by: me }).catch(() => {});
    for (const oid of moved) {
      await tellDelegated(ctx, agencyId, 'confirmation', oid).catch(() => {});
      await assignNow(ctx, 'conf', oid);
    }
    return { given: moved.length };
  }),

  'orders.assignCompany': proc([...ORDER_TEAM], z.object({ ids, companyId: id.nullable(), livreurId: id.nullable().optional() }), (ctx, i) => assignCompanies(ctx, i)),

  'orders.note': proc(null, OrderNoteInput.extend({ id }), (ctx, i) => saveOrderNote(ctx, i.id, i)),

  'orders.logCall': proc(['confirmation', 'suivi', 'livreur'], z.object({ id }), async (ctx, { id }) => {
    await getOrder(ctx, id); // a livreur logs calls on his own parcels only
    await addEvent(ctx.db, id, ctx.session.profile.id, 'call', null, null);
    ctx.emit({ type: 'order', id });
    return { ok: true };
  }),

  'orders.setTracking': proc([...PARCEL_TEAM], z.object({ id, tracking: z.string().max(80).nullable() }), async (ctx, i) => {
    await guardHands(ctx, [i.id]);
    // removing the tracking of a parcel that left would unfreeze its amount (see updateOrder)
    const cur = (await ctx.db.query('SELECT tracking, shipped_at FROM orders WHERE id = $1', [i.id]))[0];
    if (!cur) throw notFound();
    if (cur.shipped_at && cur.tracking && !i.tracking?.trim() && !ctx.session.isAdmin) throw bad('Colis déjà parti : le numéro de suivi ne s’efface plus');
    await ctx.db.query('UPDATE orders SET tracking=$2, updated_at=now() WHERE id=$1', [i.id, i.tracking]);
    await addEvent(ctx.db, i.id, ctx.session.profile.id, 'edit', null, null, `Suivi : ${i.tracking ?? '—'}`);
    ctx.emit({ type: 'order', id: i.id });
    return { ok: true };
  }),

  'orders.setSub': proc(['suivi'], z.object({ id, sub: z.string().max(40).nullable(), note: z.string().max(1000).nullable().optional() }), async (ctx, i) => {
    await guardHands(ctx, [i.id]);
    const cur = (await ctx.db.query('SELECT sub_status FROM orders WHERE id=$1', [i.id]))[0];
    if (!cur) throw notFound();
    await ctx.db.query('UPDATE orders SET sub_status=$2, updated_at=now() WHERE id=$1', [i.id, i.sub]);
    await addEvent(ctx.db, i.id, ctx.session.profile.id, 'sub_status', cur.sub_status, i.sub, i.note);
    ctx.emit({ type: 'order', id: i.id });
    return { ok: true };
  }),

  /** The next order this agent should call: due callbacks first, then the oldest new ones. */
  'orders.next': proc(['confirmation'], z.object({ skip: z.array(id).max(200).default([]) }), async (ctx, { skip }) => {
    const me = ctx.session.profile.id;
    // picked and locked in one statement: two agents clicking at the same time never get the same customer
    const r = await ctx.db.query(
      `UPDATE orders SET locked_by = $2, locked_until = now() + interval '10 minutes'
        WHERE id = (SELECT id ${nextFrom(ctx)} LIMIT 1 FOR UPDATE SKIP LOCKED)
       RETURNING id`,
      [CONF_TODO, me, skip, await triedSince(ctx)],
    );
    if (!r[0]) return { id: null };
    return { id: num(r[0].id) };
  }),

  /** "Supprimer" (admin): orders at the confirmation stage or still at the depot before any company (« À préparer », « À attribuer »), not SAV parcels, without ticket or claim. */
  'orders.delete': proc([], z.object({ ids: z.array(id).min(1).max(500) }), async (ctx, { ids }) => {
    if (!ctx.session.isAdmin) throw forbidden('Seul un administrateur peut supprimer une commande');
    await ctx.db.tx(async (tx) => {
      if (new Set(ids).size !== ids.length) throw bad('Une commande est sélectionnée plusieurs fois');
      const rows = await tx.query('SELECT id, ref, follow_status, is_exchange, tracking, taken_at, shipped_at, delivered_at, returned_at, cashed, handover_id FROM orders WHERE id = ANY($1) FOR UPDATE', [ids]);
      if (rows.length !== ids.length) throw bad('Une ou plusieurs commandes sont introuvables');
      for (const r of rows) {
        if (r.is_exchange) throw bad(`${r.ref} est un colis de ticket SAV : annulez le ticket`);
        // own_tracking is assigned to every order at creation: it does NOT mean the parcel was sent.
        // Once a courier tracking exists or the parcel was sent, delivered, returned or cashed, preserve audit history.
        if (r.tracking || r.taken_at || r.shipped_at || r.delivered_at || r.returned_at || r.cashed || r.handover_id)
          throw bad(`${r.ref} a un historique de livraison ou de paiement : archivez-la au lieu de la supprimer`);
        if (r.follow_status && !['to_prepare', 'cancelled'].includes(r.follow_status))
          throw bad(`${r.ref} est déjà au dépôt ou en livraison : elle ne peut plus être supprimée`);
      }
      const linked = (await tx.query('SELECT o.ref FROM orders o WHERE o.id = ANY($1) AND (EXISTS (SELECT 1 FROM complaints c WHERE c.order_id = o.id) OR EXISTS (SELECT 1 FROM claims c WHERE c.order_id = o.id) OR EXISTS (SELECT 1 FROM orders x WHERE x.original_order_id = o.id)) LIMIT 1', [ids]))[0];
      if (linked) throw bad(`${linked.ref} a un ticket, une réclamation ou un échange : elle ne peut pas être supprimée`);
      await tx.query('DELETE FROM order_events WHERE order_id = ANY($1)', [ids]);
      await tx.query('UPDATE stock_movements SET order_id = NULL WHERE order_id = ANY($1)', [ids]);
      await tx.query('UPDATE chat_messages SET order_id = NULL WHERE order_id = ANY($1)', [ids]);
      await tx.query('DELETE FROM orders WHERE id = ANY($1)', [ids]);
    });
    ctx.emit({ type: 'orders' });
    return { deleted: ids.length };
  }),
  'orders.duplicate': proc(['confirmation'], z.object({ ids }), async (ctx, { ids }) => {
    const out: number[] = [];
    for (const oid of ids) {
      const o = await getOrder(ctx, oid);
      const copy = await createOrder(ctx, {
        customerName: o.customerName, phone: o.phone, phone2: o.phone2, wilayaId: o.wilayaId, commune: o.commune, address: o.address,
        isStopdesk: o.isStopdesk, stopdeskId: o.stopdeskId, companyId: o.companyId, channel: o.channel, source: o.source,
        // a copy starts afresh: its lines are what its customer ordered (the upsell of the first order is not counted twice)
        items: o.items.map((i) => ({ productId: i.productId, variantId: i.variantId, qty: i.qty, unitPrice: i.unitPrice })),
        deliveryFee: o.deliveryFee, discount: o.discount, customerNote: o.customerNote, deliveryNote: o.deliveryNote,
        internalNote: `Copie de ${o.ref}`, confirm: false, isExchange: false,
      }, ctx.db, { came: 'copy' });
      out.push(copy.id);
    }
    await sendInPreview(ctx);
    return { ids: out };
  }),

  /** Actions made offline on a phone, replayed in order. */
  'orders.sync': proc(
    null,
    z.object({
      actions: z
        .array(z.object({ clientId: z.string().min(8).max(64), kind: z.enum(['conf', 'follow', 'note']), id, status: z.string().max(40).optional(), note: z.string().max(1000).optional(), nextCallAt: dateStr.nullable().optional(), reason: z.string().max(200).optional() }))
        .max(200),
    }),
    async (ctx, { actions }) => {
      const results: { clientId: string; ok: boolean; error?: string }[] = [];
      for (const a of actions) {
        try {
          // the same rights as the screens: only confirmation (and admin) changes a confirmation status,
          // and a note goes only on an order this user may open (a livreur: his own parcels)
          if (a.kind === 'conf') {
            if (!canSetConf(ctx.session.roles)) throw forbidden('Vous ne pouvez pas changer le statut de confirmation');
            await setConf(ctx, ConfInput.parse({ ids: [a.id], status: a.status, note: a.note, reason: a.reason, nextCallAt: a.nextCallAt, clientId: a.clientId }));
          } else if (a.kind === 'follow') await setFollow(ctx, FollowInput.parse({ ids: [a.id], status: a.status, note: a.note, reason: a.reason, clientId: a.clientId }));
          else {
            await getOrder(ctx, a.id);
            await addEvent(ctx.db, a.id, ctx.session.profile.id, 'note', null, 'event', a.note ?? '');
          }
          results.push({ clientId: a.clientId, ok: true });
        } catch (e: any) {
          results.push({ clientId: a.clientId, ok: false, error: e?.message ?? 'Erreur' });
        }
      }
      return { results };
    },
  ),
};
