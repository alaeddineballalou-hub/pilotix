// Pilotix — rules and types shared by the core, the server and the app.
// Mirrors the original Pilotix model: two status tracks per order (confirmation, then livraison).

import type { ClientLevel, ClientReason } from './clientscore';
import type { OrderCame } from './origin';
export * from './timers';
export * from './geo';
export * from './demo';
export * from './names';
export * from './upsell';
export * from './features';
export * from './account-limits';
export * from './agency';
export * from './agency-jobs';
export * from './couriers';
export * from './links';
export * from './passwords';
export * from './metawindow';
export * from './mp4';
export * from './social';
export * from './customerMessages';
export * from './swap';
export * from './lookup';
import type { ShopInfo } from './features';
import type { OrigLine } from './upsell';
import type { AgencySellerWork } from './agency';

// ---------------------------------------------------------------- roles
// 'cm': the Community manager (owner's choice, 25 Nov 2026): Pilot Message and Pilot Comments — she answers the chats and
// the comments, and types the orders of a chat or a call (CM_CHANNELS). They stay hers and she confirms them herself
// (26 Nov 2026), with the confirmation agent's screens on her own orders only: the role brings the confirmation.
export const ROLES = ['admin', 'vendeur', 'agent_manager', 'confirmation', 'suivi', 'depot', 'livreur', 'marketer', 'sav', 'cm'] as const;
export type Role = (typeof ROLES)[number];

/**
 * Roles that bring other roles with them. An agent manager has no Suivi role: he works only the alerts given to him
 * (the owner, 10 Dec 2026, « Only his own alerts »: core agencyscope.ts › ownAlertCtx).
 */
export const ROLE_INCLUDES: Partial<Record<Role, Role[]>> = {
  vendeur: ['confirmation', 'suivi', 'depot', 'marketer'],
  agent_manager: ['confirmation'],
  cm: ['confirmation'],
};

/** All roles a user effectively has (own roles + what they include). */
export function expandRoles(roles: Role[]): Role[] {
  const out = new Set<Role>(roles);
  for (const r of roles) for (const x of ROLE_INCLUDES[r] ?? []) out.add(x);
  return [...out];
}

/** What the role checks below read from a session (core `Session`, web `Session`). */
export type RoleHolder = { readonly isAdmin: boolean; readonly roles: readonly string[] };

/**
 * The shop's owner sees and runs everything: an administrator or a « vendeur » (ledger C-04a: one place for the
 * `isAdmin || roles.includes('vendeur')` copies). Whether it also needs « not inside an agency » stays with each caller.
 */
export const isShopOwner = (s: RoleHolder): boolean => s.isAdmin || s.roles.includes('vendeur');

/** A manager of the shop's agents: the shop's owner (`isShopOwner`) or an « agent_manager ». */
export const isShopManager = (s: RoleHolder): boolean => isShopOwner(s) || s.roles.includes('agent_manager');

/** Has one of these roles, or is an administrator (core `hasRole`, the MCP tools' role check: ledger C-04b). */
export const hasAnyRole = (s: RoleHolder, roles: readonly string[]): boolean => s.isAdmin || roles.some((r) => s.roles.includes(r));

/**
 * Who may use the server's own routes that are not shop actions (no `proc([…])` / `rightsGate`; ledger C-04c3), read by
 * `apps/server` and by the web to show or hide the same thing; listed in `docs/access-matrix.md`. `[]` = the
 * administrator only. Checked like a `proc` role list (`hasAnyRole`: the administrator passes every one).
 */
export const ROUTE_ROLES = {
  /** POST /api/shop/domain: sets the shop's own domain (Pages › Adresse) */
  'shop.domain.set': [],
  /** /api/support…: « Contacter Pilotix », the store's threads with the platform */
  support: [],
  /** POST /api/rpc/me.referrals on a multi-shop server: Parrainage, this store's code and the stores it brought */
  'me.referrals': [],
  /** POST /api/mcp/log with `team`: Mon profil › Assistants IA › Journal of the whole boutique */
  'mcp.log.team': [],
  /** PUT /api/cm/video/:id/:key: a piece of a planned post's or an ad's video */
  'cm.video.part': ['marketer'],
  /** POST /api/auth/twostep/reset: takes off a team member's second login step (phone lost); GET …/of: is it on */
  'auth.twostep.reset': [],
} as const satisfies Record<string, readonly Role[]>;
export type RouteKey = keyof typeof ROUTE_ROLES;

/** May this person use the server route `key` (`ROUTE_ROLES`)? */
export const mayUseRoute = (s: RoleHolder, key: RouteKey): boolean => hasAnyRole(s, ROUTE_ROLES[key]);

/**
 * A « livreur » and nothing else of the order work (no confirmation, suivi or depot), never an administrator: sees and
 * handles only his own deliveries (ledger C-04b: `delivery.ts › isLivreurOnly` and `orders.ts › onlyOwnDeliveries`).
 */
export const isLivreurOnly = (s: RoleHolder): boolean =>
  !s.isAdmin && s.roles.includes('livreur') && !s.roles.some((r) => (ORDER_TEAM as readonly string[]).includes(r));

/** The shop's employees who have a caisse and a pay (core `caisses.ts`, `pay.ts`: ledger C-04b). */
export const PAID_STAFF = ['confirmation', 'suivi', 'depot', 'agent_manager'] as const;

// Named role groups that the actions' role lists read (core `proc([...GROUP], …)`, ledger C-04c2, 1 Dec 2026): one
// group per list written in more than one module, same values as the lists they replaced. The administrator passes
// every list; what a role includes counts (`ROLE_INCLUDES`). A list of one role is written as that role (`['depot']`).
// Who may run each action is in `docs/access-matrix.md`, written by the code: a change here shows in its diff.
/** The order work: confirmation, suivi (delivery follow-up) and depot. */
export const ORDER_TEAM = ['confirmation', 'suivi', 'depot'] as const;
/** The agents who call customers: confirmation and suivi. */
export const CALL_TEAM = ['confirmation', 'suivi'] as const;
/** The parcels once confirmed: suivi and depot. */
export const PARCEL_TEAM = ['suivi', 'depot'] as const;
/** The managers of the shop's agents (with the administrator: `isShopManager`). */
export const SHOP_MANAGERS = ['agent_manager', 'vendeur'] as const;
/** Confirmation and the shop's managers. */
export const CONF_MANAGERS = ['confirmation', 'agent_manager', 'vendeur'] as const;
/** Suivi and the shop's managers. */
export const SUIVI_MANAGERS = ['suivi', 'agent_manager', 'vendeur'] as const;
/** The deliveries: suivi, depot and the shop's own livreurs. */
export const DELIVERY_TEAM = ['suivi', 'depot', 'livreur'] as const;
/** The order work and the agents' manager (same people as `PAID_STAFF` today, a different rule: kept apart). */
export const ORDER_STAFF = ['confirmation', 'suivi', 'depot', 'agent_manager'] as const;
/** The marketer, and confirmation who watches the landing pages' orders. */
export const MARKETING_WATCH = ['marketer', 'confirmation'] as const;
/** The marketer and the shop's owner. */
export const MARKETING_OWNER = ['marketer', 'vendeur'] as const;

export const LANGUAGES = ['fr', 'en', 'ar'] as const;
export type Language = (typeof LANGUAGES)[number];

// ---------------------------------------------------------------- order statuses
export type Tone = 'ok' | 'bad' | 'warn' | 'info' | 'mid' | 'off';

export const CONF_STATUSES = [
  'to_check', 'new', 'no_answer', 'busy', 'callback', 'postponed',
  'no_stock', 'confirmed', 'cancelled', 'duplicate', 'wrong_number', 'fake',
] as const;
export type ConfStatus = (typeof CONF_STATUSES)[number];

export const CONF_TONE: Record<ConfStatus, Tone> = {
  to_check: 'warn', new: 'info', no_answer: 'mid', busy: 'mid', callback: 'mid', postponed: 'mid',
  no_stock: 'warn', confirmed: 'ok', cancelled: 'bad', duplicate: 'off', wrong_number: 'bad', fake: 'bad',
};
/** Statuses still waiting in the call queue. */
export const isAbandonedCheckout = (source?: string | null) => source?.endsWith(' · abandonnée') ?? false;

export const CONF_TODO: ConfStatus[] = ['to_check', 'new', 'no_answer', 'busy', 'callback', 'postponed'];
export const CONF_DONE_BAD: ConfStatus[] = ['cancelled', 'duplicate', 'wrong_number', 'fake'];
/** Statuses that need a date for the next call. */
export const CONF_NEEDS_DATE: ConfStatus[] = ['callback', 'postponed'];
/** Statuses that need a reason. */
export const CONF_NEEDS_REASON: ConfStatus[] = ['cancelled', 'fake', 'wrong_number'];
/**
 * The owner's rule (1 Dec 2026): a person who cancels an order (« Client annule », « Panier abandonné ») or marks it a
 * fake writes why, in at least WHY_MIN_WORDS words, so Terminé › Annulé always shows it. Never a wrong number, a
 * duplicate, nor Pilotix's own cancel after the calls with no answer.
 */
export const CONF_NEEDS_WHY: ConfStatus[] = ['cancelled', 'fake'];
export const WHY_MIN_WORDS = 3;
/** the words of what a person wrote (letters or digits, in any language) */
export const whyWords = (s: string | null | undefined): number => String(s ?? '').trim().split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w)).length;
export const whyOk = (s: string | null | undefined): boolean => whyWords(s) >= WHY_MIN_WORDS;

/**
 * An order's whole discount (ledger P2-06): the other remise, plus a promo code's when there is one, the two together
 * never above the products' total. The server saves it (orders.ts: create and update) and the order's page shows the
 * same total, `subtotal − orderDiscount(…) + delivery fee`.
 */
export const orderDiscount = (subtotal: number, other: number, promo: number | null): number => (promo ? Math.min(subtotal, other + promo) : other);

export const FOLLOW_STATUSES = [
  'to_prepare', 'prepared', 'shipped', 'out_for_delivery', 'failed', 'alert', 'in_exchange',
  'delivered', 'returning', 'returned', 'exchanged', 'lost', 'cancelled',
] as const;
export type FollowStatus = (typeof FOLLOW_STATUSES)[number];

export const FOLLOW_TONE: Record<FollowStatus, Tone> = {
  to_prepare: 'info', prepared: 'info', shipped: 'mid', out_for_delivery: 'mid', failed: 'warn', alert: 'bad',
  in_exchange: 'mid', delivered: 'ok', returning: 'bad', returned: 'bad', exchanged: 'off', lost: 'bad', cancelled: 'off',
};
/** Parcels still with the courier. */
export const FOLLOW_ON_ROAD: FollowStatus[] = ['shipped', 'out_for_delivery', 'failed', 'alert', 'in_exchange'];
/** A parcel « En dispatch » that its company says it already took, before the depot scanned it out: it waits there for the
 *  scan (the scan clears this mark), shown « … l’a déjà pris : scannez-le ». */
export const SUB_TAKEN_UNSCANNED = 'pris_sans_scan';
export const FOLLOW_FINAL: FollowStatus[] = ['delivered', 'returned', 'exchanged', 'lost', 'cancelled'];
/** Confirmed by a call: the order goes on to the depot (« Rupture » = confirmed, waiting for stock). */
export const CONF_CONFIRMED: ConfStatus[] = ['confirmed', 'no_stock'];
/** Parcels at the depot, not left yet (« En préparation »). */
export const FOLLOW_TO_PREPARE: FollowStatus[] = ['to_prepare', 'prepared'];
/** Delivered: the customer has it (an exchange counts as delivered). */
export const FOLLOW_DELIVERED: FollowStatus[] = ['delivered', 'exchanged'];
/** Coming back or back at the depot. `lost` is not in it: a count that adds it says so. */
export const FOLLOW_BACK: FollowStatus[] = ['returning', 'returned'];

/** A status group written for SQL `IN (…)`: `'a','b'` (ledger C-03d). Only for the constants of this file, never for
 *  user input (the values are not escaped). */
export const sqlStatuses = (xs: readonly (ConfStatus | FollowStatus)[]): string => xs.map((x) => `'${x}'`).join(',');
export const SQL_CONF_CONFIRMED = sqlStatuses(CONF_CONFIRMED);
export const SQL_CONF_DONE_BAD = sqlStatuses(CONF_DONE_BAD);
export const SQL_FOLLOW_TO_PREPARE = sqlStatuses(FOLLOW_TO_PREPARE);
export const SQL_FOLLOW_DELIVERED = sqlStatuses(FOLLOW_DELIVERED);
export const SQL_FOLLOW_BACK = sqlStatuses(FOLLOW_BACK);
export const SQL_FOLLOW_ON_ROAD = sqlStatuses(FOLLOW_ON_ROAD);
export const SQL_FOLLOW_FINAL = sqlStatuses(FOLLOW_FINAL);

/** Which delivery statuses each role may set (admin and suivi: all). */
export const FOLLOW_BY_ROLE: Partial<Record<Role, FollowStatus[]>> = {
  depot: ['to_prepare', 'prepared', 'shipped', 'returned'],
  livreur: ['out_for_delivery', 'delivered', 'failed', 'returning'],
};

export function canSetFollow(roles: Role[], to: FollowStatus): boolean {
  const r = expandRoles(roles);
  if (r.includes('admin') || r.includes('suivi')) return true;
  return r.some((x) => FOLLOW_BY_ROLE[x]?.includes(to));
}
export function canSetConf(roles: Role[]): boolean {
  const r = expandRoles(roles);
  return r.includes('admin') || r.includes('confirmation');
}

/**
 * The from→to rules of a delivery step, in one place (ledger C-03b). Who may set a status at all: `FOLLOW_BY_ROLE` /
 * `canSetFollow` above. Applied by `setFollow`, `followBlock` and `livreurFix` (core/modules/orders.ts).
 */
export const FOLLOW_MOVES: Readonly<{
  /** an order not confirmed (`CONF_CONFIRMED`) only gets this delivery status */
  unconfirmedTo: readonly FollowStatus[];
  /** the depot receives a parcel back (« Retournée ») only from these (the suivi and the admin: from any; also an
   *  « Annulée » parcel that had left the depot) */
  depotReceivesFrom: readonly FollowStatus[];
  /** from these, a parcel of our own livreurs goes « En livraison » only by his scan (« Ma tournée » › Prendre; admin: always) */
  livreurScanFrom: readonly FollowStatus[];
  /** a parcel that left the depot never goes back to these (admin only) */
  leftDepotNotTo: readonly FollowStatus[];
  /** a « Livrée » whose money is already in a caisse only becomes these */
  cashedDeliveredTo: readonly FollowStatus[];
  /** the livreur corrects his own « Livrée », not cashed yet, to these (always with a reason) */
  livreurFixTo: readonly FollowStatus[];
  /** the final statuses (`FOLLOW_FINAL`) anyone allowed may leave without the suivi and without a reason */
  reopenFinalFreely: readonly FollowStatus[];
}> = {
  unconfirmedTo: ['cancelled'],
  depotReceivesFrom: ['shipped', 'returning', 'failed', 'alert', 'in_exchange'],
  livreurScanFrom: ['to_prepare', 'prepared', 'shipped'],
  leftDepotNotTo: ['to_prepare', 'prepared'],
  cashedDeliveredTo: ['exchanged'],
  livreurFixTo: ['failed', 'returning', 'alert'],
  reopenFinalFreely: ['cancelled'],
};
/**
 * The from→to rules of a confirmation change, in one place (ledger C-03e). Who may change it at all: `canSetConf` above.
 * Applied by `setConf` and `confBlock` (core/modules/orders.ts).
 */
export const CONF_MOVES: Readonly<{
  /** while the delivery status is one of these (or none), the confirmation changes freely: the parcel has not gone past
   *  the depot. Also the delivery statuses a « sans stock » takes out of the depot, and those « ↶ Annuler » puts back. */
  openFollow: readonly FollowStatus[];
  /** past `openFollow` (« Commande déjà expédiée »), the confirmation only becomes these */
  shippedTo: readonly ConfStatus[];
  /** never called yet: an « Occupé » on one is its first try (« Tentative 01 »), a « Rappel » counts one try */
  firstCallFrom: readonly ConfStatus[];
  /** these need the next call's time (`CONF_NEEDS_DATE`) */
  needsDate: readonly ConfStatus[];
  /** these need a reason (`CONF_NEEDS_REASON`) */
  needsReason: readonly ConfStatus[];
  /** these need, from the person, why in a few words (`CONF_NEEDS_WHY`, `whyOk`) */
  needsWhy: readonly ConfStatus[];
}> = {
  openFollow: ['to_prepare', 'prepared', 'cancelled'],
  shippedTo: ['confirmed'],
  firstCallFrom: ['new', 'to_check'],
  needsDate: CONF_NEEDS_DATE,
  needsReason: CONF_NEEDS_REASON,
  needsWhy: CONF_NEEDS_WHY,
};
export const SQL_CONF_OPEN_FOLLOW = sqlStatuses(CONF_MOVES.openFollow);
/** « ↶ Annuler »: the depot's own steps, its managers undo them — what the depot may set, and « Annulée ». */
export const FOLLOW_DEPOT_STEPS: readonly FollowStatus[] = [...(FOLLOW_BY_ROLE.depot ?? []), 'cancelled'];

/** Products can no longer be changed once the parcel has left. */
export const FOLLOW_LOCKED: FollowStatus[] = ['shipped', 'out_for_delivery', 'failed', 'alert', 'in_exchange', 'delivered', 'returning', 'returned', 'exchanged', 'lost'];

// ---------------------------------------------------------------- reasons and lists
export const CANCEL_REASONS = ['price', 'fee', 'elsewhere', 'not_ordered', 'too_long', 'changed_mind', 'abandoned_cart', 'not_serious', 'other'] as const;
/** why an order is fake: « concurrent » (its label starts with 🕵️ in every language) marks the landing page's device for good */
export const FAKE_REASONS = ['competitor', 'not_ordered', 'other'] as const;
/**
 * Why an order was lost at the confirmation (Terminé › Annulé, the owner's 4 types, 1 Dec 2026): the client never
 * answered, a fake (also a wrong number, « n'a pas commandé », a competitor), an abandoned cart (always, whatever
 * happened to it), or a real client who said no (with his reason). A duplicate is a small line of its own. The rule
 * that sorts an order: core › leadkind.ts › lostKind.
 */
export const LOST_TYPES = ['noAnswer', 'fake', 'cart', 'client'] as const;
export type LostType = (typeof LOST_TYPES)[number] | 'duplicate';
/** the reasons inside « Fake » */
export const LOST_FAKE = ['fake', 'wrong_number', 'not_ordered', 'competitor'] as const;
/** the reasons inside « Client annule »: what the client said (CANCEL_REASONS but the cart and « n'a pas commandé »), or none */
export const LOST_CLIENT = ['price', 'fee', 'elsewhere', 'too_long', 'changed_mind', 'not_serious', 'other', 'none'] as const;
/**
 * « Changer le motif » of a lost order (Confirmées › Statistiques, the owner, 2 Dec 2026: tap « Fausse commande » to
 * make it « Client non sérieux », « Ne répond pas »…): what it may become, in its 3 groups — a real client's no (his
 * reason), « Client ne répond pas », a fake (fausse commande, faux numéro). core › confirmation.ts › fixLost.
 */
export const LOST_FIX_CLIENT = ['not_serious', 'changed_mind', 'price', 'fee', 'elsewhere', 'too_long', 'other'] as const;
export const LOST_FIX_FAKE = ['fake', 'wrong_number'] as const;
export const LOST_FIX = [...LOST_FIX_CLIENT, 'no_answer', ...LOST_FIX_FAKE] as const;
export type LostFix = (typeof LOST_FIX)[number];
export const FAIL_REASONS = ['absent', 'no_answer', 'postponed_by_client', 'address', 'no_money', 'other'] as const;
export const RETURN_REASONS = ['refused', 'unreachable', 'mismatch', 'wrong_address', 'cancelled_by_client', 'other'] as const;
export const SALES_CHANNELS = ['site', 'facebook', 'instagram', 'tiktok', 'appel', 'whatsapp', 'autre', 'landing'] as const;
export type SalesChannel = (typeof SALES_CHANNELS)[number];
/** The channels a Community manager types an order from: a chat (Messenger is « facebook »), or a call. */
export const CM_CHANNELS: readonly SalesChannel[] = ['facebook', 'instagram', 'whatsapp', 'tiktok', 'appel'];
/** The order channel of a chat of Pilot Message (Messenger is « facebook »). */
export const CHAT_ORDER_CHANNEL: Readonly<Record<string, SalesChannel>> = { whatsapp: 'whatsapp', messenger: 'facebook', instagram: 'instagram', tiktok: 'tiktok' };
/**
 * A Community manager and nothing more — pass her OWN roles (`profile.roles`), not the expanded ones: the role brings the
 * confirmation (she confirms her own orders), so only her own roles tell her from a confirmation agent who is also a
 * Community manager. No confirmation, suivi or dépôt work of her own, not a seller, a manager or an administrator: her
 * orders are only those of a chat or a call; she sees her own.
 */
export const cmOnly = (roles: readonly Role[]): boolean =>
  roles.includes('cm') && !roles.some((r) => r === 'admin' || r === 'vendeur' || r === 'agent_manager' || r === 'confirmation' || r === 'suivi' || r === 'depot');

export const COURIER_KINDS = ['own', 'zr', 'zr_legacy', 'yalidine', 'ecotrack', 'noest', 'maystro', 'zimou', 'elogistia', 'ecom', 'mdm', 'near', 'custom', 'manual'] as const;
export type CourierKind = (typeof COURIER_KINDS)[number];
/** Couriers Pilotix sends parcels to through their API: each gives the parcel its own tracking number, which replaces
 *  the Pilotix one (screens, labels, scanner). Own livreurs and companies without an API keep the Pilotix number. */
export const API_COURIER_KINDS: readonly string[] = ['zr', 'zr_legacy', 'yalidine', 'ecotrack', 'noest', 'maystro', 'zimou', 'elogistia', 'ecom', 'mdm', 'near', 'custom'] satisfies readonly CourierKind[];
/** Couriers whose API gives the parcel its own label, printed instead of the Pilotix one. Procolis (zr_legacy) gives
 *  none; a custom API gives one when it answers with a label link (if not, the Pilotix label prints).
 *  Not the same as the server's `KINDS[kind].label_` (core/couriers/kinds.ts), which means « Pilotix can ask the API for
 *  the label later »: E-COM and a custom API only give a link when the parcel is sent (kept on the order), so they are
 *  here and not there (ledger C-09; pinned by core/test/courierkinds.test.ts). */
export const LABEL_COURIER_KINDS: readonly string[] = ['zr', 'yalidine', 'ecotrack', 'noest', 'maystro', 'zimou', 'elogistia', 'ecom', 'mdm', 'near', 'custom'] satisfies readonly CourierKind[];
/** Couriers whose API lists their stop desks (bureaux), imported by « Importer » (delivery.importStopdesks); the same
 *  set as `KINDS[kind].desks` on the server (pinned by core/test/courierkinds.test.ts). */
export const DESK_COURIER_KINDS: readonly string[] = ['zr', 'yalidine', 'noest', 'zimou', 'elogistia', 'ecom', 'mdm', 'near'] satisfies readonly CourierKind[];

// ---------------------------------------------------------------- SAV
export const SAV_TYPES = ['defect', 'missing', 'wrong', 'late', 'notdelivered', 'refund', 'exchange', 'help', 'other'] as const;
export const SAV_WISHES = ['exchange', 'refund', 'part', 'repair', 'info'] as const;
export const SAV_STATUSES = ['open', 'progress', 'resolved', 'closed'] as const;
export type SavStatus = (typeof SAV_STATUSES)[number];
export const SAV_TONE: Record<SavStatus, Tone> = { open: 'bad', progress: 'mid', resolved: 'ok', closed: 'off' };
/** `parts`: « Pièce ou article manquant » — the parts or the whole missing article are sent, nothing comes back. */
export const EXCHANGE_KINDS = ['same', 'variant', 'other_product', 'parts'] as const;
/**
 * « Ce qui manque » (owner, 12 Dec 2026: « we never guess »): one line of the order that a « Pièce ou article manquant »
 * ticket names, as the person who made the ticket chose it — the whole article (`whole`: how many) or its parts (each
 * with the quantity that person typed). `name` / `variantTitle`: the line's product and variant (« velo standard »,
 * « 16P / Gris »), so the depot knows which article the parts belong to.
 */
export interface SavMissingLine {
  itemId: number;
  productId: number;
  variantId: number | null;
  name: string;
  variantTitle: string;
  whole: number | null;
  parts: { name: string; qty: number }[];
}

// ---------------------------------------------------------------- phone and money
/**
 * Normalizes an Algerian phone number to 0XXXXXXXXX. Accepts +213, 00213, 213, spaces and dashes.
 * Returns null when it is not a valid Algerian number.
 */
export function normalizePhone(input: string): string | null {
  let d = (input || '').replace(/[^\d+]/g, '');
  if (d.startsWith('+213')) d = '0' + d.slice(4);
  else if (d.startsWith('00213')) d = '0' + d.slice(5);
  else if (d.startsWith('213') && (d.length === 12 || d.length === 13)) d = '0' + d.slice(3);
  d = d.replace(/\D/g, '');
  // people often keep the 0 after the country code: +213 0661…, 00213 0661…, 2130661… → 0661…
  if (d.startsWith('00') && (d.length === 11 || d.length === 10)) d = d.slice(1);
  if (d.length === 9 && /^[5-7]/.test(d)) d = '0' + d;
  if (/^0[5-7]\d{8}$/.test(d)) return d;
  if (/^0[2-4]\d{7}$/.test(d)) return d;
  return null;
}
/** 0661234567 → 213661234567 (for WhatsApp links). */
export const phoneIntl = (p: string) => '213' + p.replace(/^0/, '');

/**
 * The phone number of an account (a person who logs in): an Algerian mobile (05/06/07…, it gets the WhatsApp code), or
 * a number from another country written with its + (+212…, +33…: 8 to 15 digits). Null when it is neither.
 */
export function normalizeAccountPhone(input: string): string | null {
  const dz = normalizePhone(input);
  if (dz) return /^0[5-7]\d{8}$/.test(dz) ? dz : null;
  const raw = String(input ?? '').trim();
  const d = raw.replace(/[^\d+]/g, '');
  const intl = d.startsWith('00') ? '+' + d.slice(2) : d;
  if (/^\+[1-9]\d{7,14}$/.test(intl) && !intl.startsWith('+213')) return intl;
  return null;
}
/** An account's phone as WhatsApp wants it (digits with the country code, no +): 0661… → 213661…, +33… → 33… */
export const phoneWa = (p: string) => (p.startsWith('+') ? p.slice(1) : phoneIntl(p));
/** A phone shown half hidden (where a code was sent): 0661 •• •• 67 */
export const maskPhone = (p: string) => (p.length > 6 ? `${p.slice(0, 4)} •• •• ${p.slice(-2)}` : p);

// ---------------------------------------------------------------- data types
export interface Profile {
  id: number;
  name: string;
  email: string;
  phone: string | null;
  roles: Role[];
  language: Language;
  active: boolean;
  lastSeenAt: string | null;
  livreurCompanyId?: number | null;
  /** profile picture (a small square image as a data: URL) */
  avatar?: string | null;
  /** code to invite friends to Pilotix */
  referralCode?: string | null;
  /** set by the administrator: may create accounts and set passwords of the team (not administrators) */
  canManageUsers?: boolean;
  /** set by the administrator: gives orders a company or a livreur in the depot's « À attribuer » */
  canAssign?: boolean;
  /** set by the administrator: opens Management › Affectation and changes it */
  canAffect?: boolean;
  /** put in Management › Archives: out of the team list, kept in the history (always closed) */
  archived?: boolean;
  /** an agent of a confirmation agency working in this store (the agency manages the account) */
  agencyId?: number | null;
  /** such an agent: the products they work on here (null: all the agency's) */
  agencyProducts?: number[] | null;
  /** in an agency's own space: the sellers this person works for, and the products (null: every seller) */
  agencySellers?: AgencySellerWork[] | null;
  /** a marketer's chief (or manager) working in this store: sees every ad set of the marketer's people here */
  agencyLead?: boolean;
  /** in an agency's own space: this person is a chef d'équipe there (AgentView drops « agent_manager » from the roles) */
  agencyChef?: boolean;
  /** a confirmation agency's chef d'équipe working in this store: his store ids and those of everyone under him in the
   *  agency (team levels, 8 Dec 2026); unset for the agency's chief (every order of the agency) */
  agencyTeam?: number[];
}

export interface Session {
  profile: Profile;
  roles: Role[]; // expanded
  isAdmin: boolean;
  /** administrator, or given the right to create accounts and set passwords */
  canManageUsers?: boolean;
  /** Paie et tarifs: the administrator, or a person he chose to manage the pay */
  canPay?: boolean;
  /** the shop and its subscription (a multi-shop server only) */
  shop?: ShopInfo;
  /** this e-mail is also a Pilotix staff account (the menu shows the way to the control room) */
  platformStaff?: boolean;
  /**
   * Utilisateurs › Rôles: every right this person has in the boutique (rights.ts). null: no limits from rights (an
   * administrator, a partner's own space); missing: not known yet (the app asks me.get).
   */
  rights?: string[] | null;
}

export interface Variant {
  id: number;
  productId: number;
  title: string; // '' for a product without variants
  sku: string;
  price: number | null; // null = product price
  active: boolean;
}

export interface Pack {
  qty: number;
  price: number;
}

export interface Product {
  id: number;
  name: string;
  sku: string;
  price: number;
  cost: number;
  weightKg: number;
  photo: string | null;
  isService: boolean;
  active: boolean;
  fixedPrice: boolean;
  maxDiscount: number | null;
  packs: Pack[];
  linked: number[];
  feeGrid: string | null;
  variants: Variant[];
}

export interface OrderItem {
  id?: number;
  productId: number;
  variantId: number | null;
  name: string;
  variantTitle: string;
  qty: number;
  unitPrice: number;
  purchasePrice: number;
  isUpsell: boolean;
  /** a « Montage » line: the product it mounts (null / absent: an ordinary line) */
  forProductId?: number | null;
}

/**
 * The money of a delivered parcel, step by step: not paid yet → the company has it (its status « Encaissé » /
 * « Recouvert ») → the company paid it (a ZR payment to pick up) → received (in a caisse).
 */
export interface OrderPay {
  step: 'waiting' | 'collected' | 'ready' | 'received';
  /** when it reached this step, when known */
  at: string | null;
  /** the company's payment it is in (ZR), when known */
  ref: string | null;
}

/** An order whose parcel its company gave to another customer (« Annulé · swappé »): the tracking it had, where the parcel
 *  went (the order and its tracking now) and the swap fee counted on it (null: not shown to this person). */
export interface SwapOut {
  tracking: string | null;
  toId: number | null;
  toRef: string | null;
  toTracking: string | null;
  fee: number | null;
}

export interface Order {
  id: number;
  ref: string;
  createdAt: string;
  createdBy: number | null;
  customerId: number;
  customerName: string;
  phone: string;
  phone2: string | null;
  wilayaId: number;
  commune: string;
  address: string;
  isStopdesk: boolean;
  stopdeskId: number | null;
  channel: SalesChannel;
  source: string | null;
  utm: Record<string, string> | null;
  /** the landing page the customer ordered on */
  landingId?: number | null;
  /** how the order was made (origin.ts): a landing page's form, a chat with Dellal, a person who typed it… */
  came?: OrderCame;
  /** the person who made it (an order typed by someone), from created_by */
  creatorName?: string | null;
  confStatus: ConfStatus;
  agentId: number | null;
  attempts: number;
  lastCallAt: string | null;
  /** Latest recorded customer call across Confirmation and Suivi, for display. */
  lastRecordedCallAt: string | null;
  nextCallAt: string | null;
  confirmedAt: string | null;
  followStatus: FollowStatus | null;
  followAgentId: number | null;
  companyId: number | null;
  warehouseId: number | null;
  livreurId: number | null;
  tracking: string | null;
  /** Pilotix's own unique tracking number, made when the order is created (the company's `tracking` replaces it on screen) */
  ownTracking: string;
  extStatus: string | null;
  /** the company's own « can it be swapped now » at its last reading (ZR's « swap.isEligibleForSwap »); null: not said */
  extSwapOk?: boolean | null;
  deliveryAttempts: number;
  subtotal: number;
  deliveryFee: number;
  discount: number;
  /** Referral › Code promo: the welcome code used, what it took off (inside `discount`), and the « Awareness » tag */
  promoCode?: string | null;
  promoDiscount?: number;
  awareness?: boolean;
  total: number;
  deliveryCost: number;
  cashed: boolean;
  cashedAt: string | null;
  customerNote: string | null;
  deliveryNote: string | null;
  internalNote: string | null;
  isExchange: boolean;
  /** SAV ticket this parcel belongs to (exchange parcels are tickets, not orders) */
  savRef: string | null;
  /** an SAV parcel: does the livreur bring the old product back? false: the parts or a missing article (« Pièce ou
   *  article manquant »), nothing comes back — no return label; null / absent: not an SAV parcel */
  savBack?: boolean | null;
  originalOrderId: number | null;
  hasUpsell: boolean;
  /** DA the customer pays for products above what they first ordered (counted by Pilotix, see upsellOf) */
  upsellValue: number;
  /** what the customer first ordered (null for an order made before this was kept: its lines not marked upsell) */
  origItems: OrigLine[] | null;
  origDiscount: number;
  preparedAt: string | null;
  shippedAt: string | null;
  deliveredAt: string | null;
  returnedAt: string | null;
  updatedAt: string;
  version: number;
  /** the confirmation agency that confirms / follows this order (null: the store's own team) */
  confAgencyId?: number | null;
  followAgencyId?: number | null;
  /** « Agent manager » in its own box (the owner, 10 Dec 2026: two assignments, the manager and the agent): Confirmation */
  confManagerId?: number | null;
  confManagerName?: string | null;
  /** the same in Suivi (its name: followManagerName) */
  followManagerId?: number | null;
  items: OrderItem[];
  // computed
  possibleDuplicate?: boolean;
  blacklisted?: boolean;
  customerDelivered?: number;
  customerReturned?: number;
  /** refused 2 parcels: delivered at the desk only */
  customerStopdeskOnly?: boolean;
  /** parcels refused since their last delivered one */
  customerRefusals?: number;
  /** a refuser this new number looks like (same device, or same name + commune) */
  looksLikePhone?: string | null;
  /** the customer's number is hidden from this person: 3 days after the order is over, only the seller and the admins see it */
  phoneHidden?: boolean;
  /** the customer's score out of 100 (what the protection knows about this number), in the lists and an order's page */
  clientScore?: { score: number; level: ClientLevel; reasons: ClientReason[] } | null;
  /** the order card: where the money of a delivered parcel is (see OrderPay) */
  pay?: OrderPay | null;
  /** the order card: what the courier itself charges for this parcel, from its API — its delivery / return price, the
   *  weight it counted and its weight fee (exact once it paid); `byRule`: a company without that API, its price list +
   *  its « Surpoids » (Tarifs) on the weight declared; `swap`: its parcel given to another customer — the company's swap
   *  fee (same wilaya or another), counted on this order like a return fee */
  courierFees?: { delivery: number | null; ret: number | null; weight: number; weightRet: number; kg: number | null; declaredKg: number; exact: boolean; byRule?: boolean; swap?: { fee: number; same: boolean } } | null;
  /** its parcel given to another customer (« Swappé »): its old tracking, and the order that got the parcel (orders.get) */
  swapOut?: SwapOut | null;
  /** the Meta ad's name (from the ads Pilotix reads), for the ad id in utm */
  adName?: string | null;
  agentName?: string | null;
  /** « Agent manager » (the owner, 9 Dec 2026, design 1): the chef d'équipe of its confirmation agent — or the agent
   *  himself when the order waits with its chef (`agentIsManager`: « à donner »). Read from the team tree (ordermanagers.ts) */
  managerName?: string | null;
  agentIsManager?: boolean;
  /** the same in Suivi: the chef of its suivi agent, or the agent himself when the alert waits with its chef */
  followManagerName?: string | null;
  followAgentIsManager?: boolean;
  /** the agent who has this order open now (« Commande suivante » or opened from a list, 10 minutes), when it is not over */
  lockedBy?: { id: number; name: string; until: string } | null;
  followAgentName?: string | null;
  companyName?: string | null;
  livreurName?: string | null;
  subStatus?: string | null;
  /** « Swap » on this parcel: 'api' = its company swaps it through its API (ZR, while it allows it), 'manual' = a parcel
   *  coming back that Pilotix gives to another order (the company or the livreur is told by hand); null = no swap */
  swapWay?: import('./swap').SwapWay;
  /** the courier refused the parcel: why (« En dispatch » shows it with « Renvoyer » / « Autre société ») */
  sendError?: string | null;
  /** cancelled while its parcel was at a courier that could not cancel it: to cancel in the courier's space */
  cancelByHand?: boolean;
  /** « Pilot Auto Assign »: how the company was chosen ('rule' 'strict' 'default' 'bureau' 'hand' 'backup' 'none') */
  pilotBy?: string | null;
  /** the rule that chose it (its id: the number shown is its place in the rules) */
  pilotRule?: string | null;
  /** why it waits for a person: 'conflict:2,4' | 'nobody' | 'manual' */
  pilotWhy?: string | null;
}

export interface OrderEvent {
  id: number;
  orderId: number;
  at: string;
  userId: number | null;
  userName: string | null;
  kind: 'created' | 'conf_status' | 'follow_status' | 'note' | 'call' | 'edit' | 'assign' | 'rotate' | 'undo' | 'company' | 'cashed' | 'sub_status' | 'chat' | 'suivi_motif' | 'suivi_stuck' | 'suivi_swap';
  fromValue: string | null;
  toValue: string | null;
  note: string | null;
  /** « undo »: which status (confirmation or delivery) went back, who had made the change and when */
  undo?: { area: 'conf' | 'follow'; by: string | null; at: string } | null;
  /** a confirmation line made by « Occupé » on a « Nouvelle » / « À vérifier » order: the try it counted (« Occupé · Tentative 01 ») */
  busyTry?: number;
  /** a « Rappel » (an action since 25 Nov 2026): the time the agent picked and the try the order stays on (« À rappeler · 18:00 · Tentative 02 ») */
  callbackTry?: { at: string; n: number };
}

export interface Customer {
  id: number;
  name: string;
  phone: string;
  wilayaId: number | null;
  blacklisted: boolean;
  orders: number;
  delivered: number;
  returned: number;
  lastOrderAt: string | null;
}

export interface Company {
  id: number;
  name: string;
  kind: CourierKind;
  active: boolean;
  hasKeys: boolean;
  toShip?: number;
  onRoad?: number;
}

export interface Warehouse {
  id: number;
  name: string;
  wilayaId: number;
  commune: string;
  address: string;
  isDefault: boolean;
  active: boolean;
}

export interface StockRow {
  variantId: number;
  productId: number;
  productName: string;
  variantTitle: string;
  sku: string;
  warehouseId: number;
  warehouseName: string;
  qty: number;
  reserved: number;
  available: number;
  alertQty: number;
  cost: number;
  /** pieces that came back broken, kept apart (never sold): repaired → back on sale, or thrown away */
  broken: number;
  /** pieces shipped to customers from this depot in the last 30 days (how fast it sells) */
  sold30?: number;
  /** « En cours »: pieces with the delivery company or the livreur now (FOLLOW_ON_ROAD) */
  onRoad?: number;
  /** « Retour »: pieces on their way back to the depot, not received yet (follow status `returning`) */
  returning?: number;
  /** « Vendu »: pieces delivered to customers, since the start (FOLLOW_DELIVERED) */
  delivered?: number;
}

export interface Complaint {
  id: number;
  ref: string;
  orderId: number | null;
  orderRef: string | null;
  customerName: string | null;
  phone: string | null;
  type: (typeof SAV_TYPES)[number];
  wish: (typeof SAV_WISHES)[number];
  details: string;
  status: SavStatus;
  assignedTo: number | null;
  assignedName: string | null;
  exchangeOrderId: number | null;
  createdAt: string;
  updatedAt: string;
}

export interface Page<T> {
  rows: T[];
  total: number;
  /** the orders lists of everyone but the seller and the admins: every order of the filter, the old finished ones too
   *  (`total`: the ones the list shows, 30 days) — their numbers stay whole (owner, 25 Nov 2026) */
  totalAll?: number;
  page: number;
  pageSize: number;
}

/** The 69 wilayas (code = index + 1). 59–69 named by decree n° 26-206 of 25 May 2026. */
export const WILAYAS: string[] = [
  'Adrar', 'Chlef', 'Laghouat', 'Oum El Bouaghi', 'Batna', 'Béjaïa', 'Biskra', 'Béchar', 'Blida', 'Bouira',
  'Tamanrasset', 'Tébessa', 'Tlemcen', 'Tiaret', 'Tizi Ouzou', 'Alger', 'Djelfa', 'Jijel', 'Sétif', 'Saïda',
  'Skikda', 'Sidi Bel Abbès', 'Annaba', 'Guelma', 'Constantine', 'Médéa', 'Mostaganem', "M'Sila", 'Mascara', 'Ouargla',
  'Oran', 'El Bayadh', 'Illizi', 'Bordj Bou Arréridj', 'Boumerdès', 'El Tarf', 'Tindouf', 'Tissemsilt', 'El Oued', 'Khenchela',
  'Souk Ahras', 'Tipaza', 'Mila', 'Aïn Defla', 'Naâma', 'Aïn Témouchent', 'Ghardaïa', 'Relizane', 'Timimoun', 'Bordj Badji Mokhtar',
  'Ouled Djellal', 'Béni Abbès', 'In Salah', 'In Guezzam', 'Touggourt', 'Djanet', "El M'Ghair", 'El Meniaa',
  'Aflou', 'Barika', 'El Kantara', 'Bir El Ater', 'El Aricha', 'Ksar Chellala', 'Aïn Ouessara', 'Messaad',
  'Ksar El Boukhari', 'Bou Saâda', 'El Abiodh Sidi Cheikh',
];
export const wilayaLabel = (id: number | null | undefined) => (id ? `${String(id).padStart(2, '0')} · ${WILAYAS[id - 1] ?? '?'}` : '—');
export * from './sha256';
export * from './landing';
export * from './pageshield';
export * from './site';
export * from './doctor';
export * from './walcheck';
export * from './roads';
export * from './clientscore';
export * from './pro';
export * from './pilot';
export * from './colors';
export * from './cloudflare';

export * from './compensation';

export * from './management-plans';

export * from './pos';
export * from './modules';
export * from './rdv';
export * from './business';
export * from './leadsflow';
export * from './pay';
export * from './appUpdate';
export * from './callrec';
export * from './menu';
export * from './rights';
export * from './pilotchecks';
export * from './adcircle';
export * from './adsrates';
export * from './adskpis';
export * from './origin';
export * from './faults';
export * from './spy';
export * from './claims';
export * from './admin-limits';
export * from './order-limits';
export * from './parcel-limits';
export * from './groups';
export * from './depot-limits';
export * from './caisse-limits';
export * from './fault-limits';
export * from './rdv-limits';
export * from './dellal-limits';
export * from './sav-limits';
export * from './prefs-limits';
export * from './pos-limits';
export * from './notify-limits';
export * from './cm-limits';
export * from './landing-limits';
export * from './rate-limits';
export * from './security-exam';
export * from './bill';
export * from './trap';
export * from './ads-limits';
export * from './ads-pilot-limits';
export * from './createur-limits';
export * from './platform-shop-limits';
export * from './platform-settings-limits';
export * from './platform-tools-limits';
export * from './shop-pages-limits';
export * from './reorder';
export * from './dbweek';
