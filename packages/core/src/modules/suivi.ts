// Suivi des livraisons: alerts, treated alerts, delivered, cancelled parcels, swaps and claims (réclamations) to couriers / livreurs.
import { ADMIN_LIMITS, CALL_TEAM, isShopManager, ORDER_LIMITS, ORDER_TEAM, SUIVI_MANAGERS } from '@pilotix/shared';
import type { Order, Page } from '@pilotix/shared';
import { z } from 'zod';
import { Db, iso, isoOrNull, num, numOrNull, Where } from '../db';
import { bad, Ctx, forbidden, hasRole, notFound, proc, withActionLock } from '../rpc';
import { getSetting, setSetting, type SuiviMotif } from '../settings';
import { addWorkMinutes, workMinutes, SQL_FOLLOW_TO_PREPARE, FOLLOW_TO_PREPARE, type FollowStatus } from '@pilotix/shared';
import { getPrefs } from './prefs';
import { assignNow, rotateTimes } from './assign';
import { taskAgencies } from './agencies';
import { tellDelegated } from './agencybell';
import { cancelParcel, swapFees } from './delivery';
import { addEvent, FollowInput, getOrder, listOrders, ListInput, REORDER_CODE_RE, reorderHash, reorderLinkOrder, setFollow, teamMembers, withClientScores } from './orders';
import { agencyLead, agencyOf, agencyRowSql, andSql, chefTree, ownAlertCtx, queueSql, rowScopeSql, suiviQueue } from './agencyscope';
import { boxAtLock, boxesFor, fixesLocked, managerPicks, managerTeam, withFollowManagers } from './ordermanagers';
import { findOrders } from './sav';
import { SWAP_FROM, writeSwap } from './swapwrite';
import { applyTrust, DRIVER_CLAIMS } from './trust';
import { KINDS } from '../couriers/kinds';
import { type CommuneName, intl, matchCommune } from '../couriers/util';
import { demoClaimFound, demoClaimState } from '../couriers/demo';
import { SUB_ERREUR, SUB_MODIFIED } from '../couriers/alertstart';
import { actedAtSql, alertTreatedSql, relivreSql, saverSql, savedHintSql, savedSql, swapFromSql } from './alerttouch';
import { tellGiven, tellTaken } from './inbox';
import type { ClaimCategory, ClaimFound, ClaimMessage, ClaimSent, ClaimState, ParcelInfo, SwapSent, TrackItem } from '../couriers/types';
import type { CourierKind } from '@pilotix/shared';
import { FOLLOW_ON_ROAD, itemsKey, oldWilaya, sameOldWilaya, SWAP_API_KINDS, SWAP_SAME_WILAYA_ONLY, swapWayOf, wilayaFamily, WILAYAS, ZR_MAX_SWAPS } from '@pilotix/shared';
import { CLAIM_REASONS, CLAIM_SPACES, claimReasonsOf } from '@pilotix/shared';
import { withNewWilayas } from '../newwilayas';
import { parcelContents, withRealItems } from './parcelcontent';
import { CLAIM_DONE, HELD_FROM, HELD_SQL, refuseHeld } from './held';

const id = z.number().int().positive();

/** Who gives alerts to a suivi agent: the store's managers and administrators, an agency's chief and chefs d'équipe. */
const followManager = (ctx: Ctx) => isShopManager(ctx.session) || agencyLead(ctx);
/** The people an alert can be given to (on the giver's own side: the store's, or the agency's). */
const FOLLOW_GIVE_ROLES = ['suivi', 'vendeur', 'admin'];

// alertes_new / alertes_encours: the alerts nobody acted on yet, and those someone is working on (a call, a call back, a
// réclamation…); resolus: the alerts the company then delivered (30 days) — the owner's way, 25 Nov 2026: Nouvelles
// alertes → En cours → (« Relivrer »: back on the road, out of En cours) → Résolu when delivered; cancelled again by the
// company: a new alert (to do); cancelled: Annulés, where a swap is made
// erreurs: the alerts that are problems to fix (« Commune erronée », « Bloqué »…: « Quand une alerte commence », the
// owner, 26 Nov 2026), on their own when the shop chose so
// held: « Bloqué » (the owner, 2 Dec 2026) — a parcel whose « Livré mais annulé » réclamation is still open at its company
// (heldIds); not the old « bloques » (no news for days, shown as « Sans nouvelles »)
export const SUIVI_TABS = ['enlivraison', 'alertes', 'alertes_new', 'alertes_encours', 'erreurs', 'bloques', 'traites', 'livres', 'annules', 'swap', 'swapped', 'resolus', 'held'] as const;
export type SuiviTab = (typeof SUIVI_TABS)[number];
/** Where a parcel can be swapped from: it is still with the courier or the livreur (kept with the swap's writing). */
export { SWAP_FROM };
export const CLAIM_STATUSES = ['waiting', 'still_waiting', 'resolved', 'lost'] as const;
// a claim is over: « Résolue » (money or parcel back) or « Perdue » (refused, or never answered) — CLAIM_DONE, held.ts
/** the problems a réclamation can be about, and the part of Pilotix each one belongs to (packages/shared › claims.ts) */
export { CLAIM_REASONS };
export const TREAT_WHAT = ['date', 'adresse', 'injoignable', 'autre'] as const;

const DAY = 86_400_000;
// The delivery overview includes every active parcel; Alertes remains its strict alert-only subset.
const IN_DELIVERY: readonly FollowStatus[] = FOLLOW_ON_ROAD;
const readQueue = suiviQueue;

/** Filters of each Suivi tab, expressed with the orders list. */
function tabFilter(tab: SuiviTab, now: number, agency = false): Partial<ListInput> {
  switch (tab) {
    case 'enlivraison':
      // an agency's suivi agent: only the parcels with no problem — one flagged as an alert moves to its « Alertes »;
      // its confirmation agent (no Alertes) sees every parcel of its orders on the road
      // only the parcels their company has (the owner's rule, 25 Nov 2026): one handed over and not taken yet is still in
      // Dispatchées (Dépôt, Confirmation › Confirmées)
      return { follow: agency ? IN_DELIVERY.filter((s) => s !== 'alert') : [...IN_DELIVERY], pickedUp: true, sort: 'shipped_at', dir: 'asc' };
    case 'bloques':
      // the ids come from stuckParcels (see suivi.list)
      return { follow: ['shipped', 'out_for_delivery', 'failed', 'in_exchange'], sort: 'shipped_at', dir: 'asc' };
    case 'alertes':
    case 'alertes_new':
      return { follow: ['alert'], sort: 'updated_at', dir: 'asc' };
    case 'alertes_encours':
      // the alerts someone works on (the ids come from suivi.list); one relivrée is back on the road: no longer here
      return { follow: ['alert'], sort: 'updated_at', dir: 'asc' };
    case 'erreurs':
      // the problems to fix (the ids come from alertSplit): an alert marked « erreur » by the company's words
      return { follow: ['alert'], sort: 'updated_at', dir: 'asc' };
    case 'resolus':
    case 'traites':
      // « Commandes sauvées » (the owner, 30 Nov 2026; it was « Alertes traitées », before that « Résolu »): the ids come
      // from savedIds (suivi.list) — delivered after « Relivrer » or a swap, these 30 days. A parcel relivrée and still on
      // the road is followed in Réclamation (its « Relivrer » réclamation) and in En livraison, no longer here
      return { follow: ['delivered'], dateField: 'delivered_at', from: new Date(now - 30 * DAY).toISOString(), sort: 'delivered_at', dir: 'desc' };
    case 'livres':
      return { follow: ['delivered'], dateField: 'delivered_at', from: new Date(now - 30 * DAY).toISOString(), sort: 'delivered_at', dir: 'desc' };
    case 'annules':
      // Suivi › Annulés (the owner, 25 Nov 2026): the parcels coming or come back, and the ones a swap can still take (ZR's
      // « Commande annulée »…); the ids come from annulesIds (suivi.list)
      return { follow: [...SWAP_FROM, 'returned'], sort: 'updated_at', dir: 'desc' };
    case 'swap':
      // the ids come from swappableIds (see suivi.list): ZR's parcels while it takes a swap, the others coming back
      return { follow: [...SWAP_FROM], sort: 'updated_at', dir: 'desc' };
    case 'swapped':
      return { follow: ['cancelled'], subStatus: 'annule_swappe', sort: 'updated_at', dir: 'desc' };
    case 'held':
      // Suivi › Bloqué: the ids come from heldIds (suivi.list) — still with its company, waiting for it to end the
      // « Livré mais annulé » réclamation
      return { follow: [...HELD_FROM], sort: 'updated_at', dir: 'desc' };
  }
}

/** The clock of an alert: the first call (until someone acts on it), then the alert solved; in working minutes. */
export interface AlertClock {
  kind: 'call' | 'solve';
  dueAt: string;
  /** working minutes left (negative: late by that much) */
  left: number;
  state: 'ok' | 'soon' | 'late';
}

/** The clock of each alert among these orders (first call, then solved), with the shop's call slots and Préférences. */
export async function alertClocks(db: Db, ids: number[], now: number): Promise<Map<number, AlertClock>> {
  const out = new Map<number, AlertClock>();
  if (!ids.length) return out;
  const calls = await getSetting(db, 'calls');
  const clock = (await getPrefs(db)).suiviClock;
  const rows = await db.query(
    `SELECT o.id, a.at AS alert_at,
       -- someone really worked on the alert since it came: a call, a status, « Relivrer », a réclamation, a request to
       -- the company (alerttouch.ts) — never a line Pilotix wrote in a person's name: then it is « En cours »
       (SELECT min(x.at) FROM (${actedAtSql('o')}) x WHERE x.at > a.at) AS acted_at
       FROM orders o
       JOIN LATERAL (SELECT max(e.at) AS at FROM order_events e WHERE e.order_id = o.id AND e.kind = 'follow_status' AND e.to_value = 'alert') a ON true
      WHERE o.id = ANY($1) AND o.follow_status = 'alert'`,
    [ids],
  );
  for (const r of rows) {
    const start = r.alert_at ? Date.parse(iso(r.alert_at)) : now;
    const kind: AlertClock['kind'] = r.acted_at ? 'solve' : 'call';
    const total = (kind === 'call' ? clock.firstHours : clock.solveHours) * 60;
    const due = addWorkMinutes(start, total, calls);
    const left = Math.round(due > now ? workMinutes(now, due, calls) : -workMinutes(due, now, calls));
    out.set(num(r.id), { kind, dueAt: new Date(due).toISOString(), left, state: left < 0 ? 'late' : left <= total * 0.25 ? 'soon' : 'ok' });
  }
  return out;
}

/**
 * The tries of an alert (since it became one): each « Pas de réponse » is the next try at once (the owner, 1 Dec 2026:
 * « when we do ne répond it does not go to tentative 2 auto » — two of them close together counted for one before), the
 * last one cancels the alert by itself (suivi.callResult). « Occupé » keeps the same try (the customer is there, call
 * back: his Confirmation rule, 25 Nov 2026), and so does a call with no result written (the phone button).
 */
export interface AlertTries {
  done: number;
  need: number;
  /** when to call again (Préférences › « Rappeler après »), from the last « Pas de réponse »; null: now, or all done */
  nextAt: string | null;
}

export async function alertTries(db: Db, ids: number[], now: number): Promise<Map<number, AlertTries>> {
  const out = new Map<number, AlertTries>();
  if (!ids.length) return out;
  const { calls: need, gapMinutes } = (await getPrefs(db)).suiviTries;
  const rows = await db.query(
    `SELECT o.id, COALESCE(array_agg(c.at ORDER BY c.at) FILTER (WHERE c.at IS NOT NULL), '{}') AS calls
       FROM orders o
       LEFT JOIN LATERAL (SELECT max(e.at) AS at FROM order_events e WHERE e.order_id = o.id AND e.kind = 'follow_status' AND e.to_value = 'alert') a ON true
       LEFT JOIN order_events c ON c.order_id = o.id AND c.kind = 'call' AND c.to_value = 'no_answer' AND c.user_id IS NOT NULL AND (a.at IS NULL OR c.at >= a.at)
      WHERE o.id = ANY($1) GROUP BY o.id`,
    [ids],
  );
  for (const r of rows) {
    const calls = (r.calls ?? []) as (string | Date)[];
    const done = Math.min(calls.length, need);
    const next = calls.length ? Date.parse(iso(calls[calls.length - 1])) + gapMinutes * 60_000 : -Infinity;
    out.set(num(r.id), { done, need, nextAt: done >= need || next <= now ? null : new Date(next).toISOString() });
  }
  return out;
}

/** The alerts whose customer already got Suivi's message after a call without an answer (suivi.callResult), since
 *  the parcel last became an alert. */
async function suiviMessaged(db: Db, ids: number[]): Promise<Set<number>> {
  if (!ids.length) return new Set();
  const rows = await db.query(
    `SELECT DISTINCT e.order_id FROM order_events e
      WHERE e.order_id = ANY($1) AND e.kind = 'chat' AND e.to_value IN ('suivi_attempt', 'suivi_cancel') AND e.user_id IS NOT NULL
        AND e.at >= coalesce((SELECT max(a.at) FROM order_events a WHERE a.order_id = e.order_id AND a.kind = 'follow_status' AND a.to_value = 'alert'), '-infinity')`,
    [ids],
  );
  return new Set(rows.map((r: any) => num(r.order_id)));
}

/** The cancel message's reactivation link (suivilink.ts): made for this parcel, written in the text sent, never sent
 *  before. Answers its sha256 (kept on the cancel's line); a link that cannot work: an error, the agent opens a new
 *  message. */
async function suiviLinkToSend(db: Db, orderId: number, code: string, text: string): Promise<string> {
  const again = 'Ouvrez un nouveau message pour générer un nouveau lien de réactivation.';
  if (!REORDER_CODE_RE.test(code) || !text.includes(`/r/${code}`)) throw bad('Ajoutez le lien de réactivation au message d’annulation.');
  if ((await reorderLinkOrder(db, code)) !== orderId) throw bad(again);
  const hash = await reorderHash(code);
  if ((await db.query('SELECT 1 FROM reorder_links WHERE hash = $1 AND sent_at IS NOT NULL', [hash])).length) throw bad(again);
  return hash;
}

export interface SuiviRowExtra {
  stuck?: StuckInfo | null;
  /** how the alert was treated: « Résolu » or « Perdu », and its motif (Management › Motifs du Suivi) */
  motif: { outcome: 'resolved' | 'lost'; label: string } | null;
  clock: AlertClock | null;
  tries: AlertTries | null;
  companyKind: string | null;
  livreurPhone: string | null;
  /** its last réclamation; `extStatus`: the company's own words for where it stands (ZR: « En attente de traitement »,
   *  « Réclamation en traitement », « Traitée »), shown on each line of « Alertes traitées » (the owner, 30 Nov 2026) */
  claim: { id: number; status: string; createdAt: string; sentAt: string | null; reason: string; extStatus: string | null; company: string | null } | null;
  /** why the parcel is in alert (note of its last "alert" event), shown next to the tracking */
  alertReason: string | null;
  /** when the alert goes to another agent if nobody acts (Affectation › rotation), ms; null: it will not move */
  rotateAt: number | null;
  /** ZR would take a swap of it, but the owner's rule says not yet (swapGate): why, in plain words; null: no block */
  swapBlock?: string | null;
  /** an alert whose customer already got the message after a call without an answer (Suivi › Réglages › « Messages au
   *  client », once per alert): the next « Pas de réponse » or « Occupé » is saved at once */
  msgSent?: boolean;
}

async function extras(ctx: Ctx, orders: Order[], now = ctx.now()): Promise<Record<number, SuiviRowExtra>> {
  if (!orders.length) return {};
  const db = ctx.db;
  const ids = orders.map((o) => o.id);
  const alertIds = orders.filter((o) => o.followStatus === 'alert').map((o) => o.id);
  const clocks = await alertClocks(db, alertIds, now);
  const tries = await alertTries(db, alertIds, now);
  const messaged = await suiviMessaged(db, alertIds);
  const rot = await rotateTimes(ctx, 'follow', alertIds);
  const rows = await db.query(
    `SELECT o.id, co.kind AS company_kind, lv.phone AS livreur_phone,
       (SELECT json_build_object('id', c.id, 'status', c.status, 'createdAt', c.created_at, 'sentAt', c.sent_at, 'reason', c.reason, 'extStatus', c.ext_status, 'company', cc.name)
          FROM claims c LEFT JOIN delivery_companies cc ON cc.id = c.company_id WHERE c.order_id = o.id ORDER BY c.created_at DESC LIMIT 1) AS claim,
       (SELECT e.note FROM order_events e WHERE e.order_id = o.id AND e.kind = 'follow_status' AND e.to_value = 'alert' ORDER BY e.at DESC, e.id DESC LIMIT 1) AS alert_reason,
       (SELECT json_build_object('outcome', e.from_value, 'label', e.note) FROM order_events e WHERE e.order_id = o.id AND e.kind = 'suivi_motif' ORDER BY e.at DESC, e.id DESC LIMIT 1) AS motif
     FROM orders o LEFT JOIN delivery_companies co ON co.id = o.company_id LEFT JOIN profiles lv ON lv.id = o.livreur_id
     WHERE o.id = ANY($1)`,
    [ids],
  );
  const out: Record<number, SuiviRowExtra> = {};
  for (const r of rows) {
    const c = typeof r.claim === 'string' ? JSON.parse(r.claim) : r.claim;
    out[num(r.id)] = {
      motif: (() => {
        const m = typeof r.motif === 'string' ? JSON.parse(r.motif) : r.motif;
        return m && (m.outcome === 'resolved' || m.outcome === 'lost') ? { outcome: m.outcome, label: String(m.label ?? '') } : null;
      })(),
      clock: clocks.get(num(r.id)) ?? null,
      tries: tries.get(num(r.id)) ?? null,
      companyKind: r.company_kind ?? null,
      livreurPhone: r.livreur_phone ?? null,
      claim: c
        ? { id: num(c.id), status: c.status, createdAt: iso(c.createdAt), sentAt: isoOrNull(c.sentAt), reason: String(c.reason ?? ''), extStatus: c.extStatus ?? null, company: c.company ?? null }
        : null,
      alertReason: r.alert_reason ?? null,
      rotateAt: rot.get(num(r.id)) ?? null,
      ...(messaged.has(num(r.id)) ? { msgSent: true } : {}),
    };
  }
  // « Swap »: shown only when the owner's rule lets it (swapGate)
  const swappable = orders.filter((o) => o.swapWay === 'api').map((o) => o.id);
  for (const [id, why] of await swapGate(ctx, swappable)) if (out[id]) out[id].swapBlock = why;
  return out;
}

/**
 * Suivi › Annulés: the parcels coming back (all) and back (since `from`, 30 days by default), and the ones a swap can
 * still take — what « Annulé › Retours » listed, with Swap's.
 */
async function annulesIds(ctx: Ctx, from?: string | null, to?: string | null): Promise<number[]> {
  const since = from ?? new Date(ctx.now() - 30 * DAY).toISOString();
  const back = await ctx.db.query(
    `SELECT o.id FROM sales o WHERE o.shipped_at IS NOT NULL AND ((o.follow_status = 'returning' AND NOT ${HELD_SQL('o')})
        OR (o.follow_status = 'returned' AND coalesce(o.returned_at, o.returning_at, o.updated_at) >= $1${to ? ' AND coalesce(o.returned_at, o.returning_at, o.updated_at) < $2' : ''}))${andSql(queueSql(ctx, readQueue(ctx)))}
      ORDER BY coalesce(o.returned_at, o.returning_at, o.updated_at) DESC LIMIT 1500`,
    to ? [since, to] : [since],
  );
  return [...new Set([...(await swappableIds(ctx)), ...back.map((r: any) => num(r.id))])];
}

// (where a parcel « Bloqué » can be, and its open réclamation at the company: HELD_FROM, HELD_SQL in held.ts)

/**
 * Suivi › Bloqué (the owner, 2 Dec 2026: « this in alert should go to new tab named blocked when something blocked we can't
 * swap it until it's done annulé or done livré »): the customer received and paid, the company says « Annulé » or « En
 * livraison », and its « Livré mais annulé » réclamation (delivpaid) is still open. Such a parcel is out of Nouvelles
 * alertes, Alertes en cours and Swap. It leaves by itself: the company says « Livré » (Livré), or closes the réclamation
 * keeping « Annulé » (back with the alerts; Swap if ZR still takes one).
 */
export async function heldIds(ctx: Ctx): Promise<number[]> {
  const rows = await ctx.db.query(
    `SELECT o.id FROM sales o WHERE o.follow_status = ANY($1) AND ${HELD_SQL('o')}${andSql(queueSql(ctx, readQueue(ctx)))}
     ORDER BY o.updated_at DESC LIMIT 2000`,
    [[...HELD_FROM]],
  );
  return rows.map((r: any) => num(r.id));
}

/**
 * Suivi › Swap (the owner, 1 Dec 2026: « in swap it show us only what can be swapped; once done it disappears from there
 * and goes back to en livraison »): the parcels their company still lets swap — ZR: once the team closed the alert, the
 * customer cancelling on a call or never answering all the team's calls (swapGate, the owner's rule of 3 Dec 2026), the
 * parcel still at its destination, given to another customer fewer than 2 times, not sent back on the road by the team
 * (swapNotNow). A parcel coming back is Terminé's: nothing can be done
 * with it any more. (The other companies' and our
 * livreurs' swaps of a parcel coming back: « bientôt », not listed.) Shown here only: out of the alerts' lists (alertSplit).
 */
export async function swappableIds(ctx: Ctx): Promise<number[]> {
  const rows = await ctx.db.query(
    `SELECT o.id, o.follow_status, o.ext_status, o.ext_swap_ok, o.shipped_at, c.kind FROM sales o LEFT JOIN delivery_companies c ON c.id = o.company_id
     WHERE o.shipped_at IS NOT NULL AND o.follow_status IN ('shipped','out_for_delivery','failed','alert','returning')${andSql(queueSql(ctx, readQueue(ctx)))}
     ORDER BY o.updated_at DESC LIMIT 3000`,
  );
  // ZR's own « can it be swapped now » at its last reading wins over its words (swapWayOf: the owner, 3 Dec 2026)
  const ids = rows
    .filter((r: any) => swapWayOf({ followStatus: r.follow_status, extStatus: r.ext_status, shippedAt: isoOrNull(r.shipped_at), extSwapOk: r.ext_swap_ok }, r.kind) === 'api')
    .map((r: any) => num(r.id));
  const why = await swapNotNow(ctx, ids);
  return ids.filter((id: number) => !why.get(id));
}

/** The team sent it back on the road (« Relivrer », « Modifier »): ZR's last words about it are older than that. */
const BACK_ON_ROAD_SUBS: readonly string[] = ['alert_traitee', SUB_MODIFIED];

/** Why a parcel is not to swap now: the whole sentence (Suivi › Swap, the bubble on ZR's « Swaps ») and a few words for
 *  the Pilotix mark on a line of ZR's own « Swaps » list (zrSwapRows: the sentence opens on a click there). */
export interface SwapWhy {
  why: string;
  short: string;
}
/** Only the sentences of a map of SwapWhy (what Suivi › Swap, the bubble and « Swap » itself say). */
const sentences = (m: Map<number, SwapWhy | null>) => new Map<number, string | null>([...m].map(([id, w]) => [id, w?.why ?? null]));

/**
 * After swapWayOf (ZR still takes a swap of it), the one rule of Suivi › Swap and of the Pilotix bubble on ZR's « Swaps »
 * page: why each parcel is not to swap now, in plain words (null: it is). The team sent it back on the road (« Relivrer »,
 * « Modifier »: ZR's « Commande annulée » it still shows is older than that — a new one from ZR makes it an alert again);
 * the owner's rule (swapGate: the team closed the alert — the customer cancelled on a call, or all the team's calls
 * made); ZR's 2 swaps at most.
 */
export async function swapNotNow(ctx: Ctx, ids: number[]): Promise<Map<number, string | null>> {
  return sentences(await swapNotNowWhy(ctx, ids));
}
/** swapNotNow, with the few words of each reason too (SwapWhy). */
export async function swapNotNowWhy(ctx: Ctx, ids: number[]): Promise<Map<number, SwapWhy | null>> {
  const out = new Map<number, SwapWhy | null>();
  if (!ids.length) return out;
  const treated = new Map<number, string>(
    (await ctx.db.query('SELECT id, sub_status FROM orders WHERE id = ANY($1) AND sub_status = ANY($2)', [ids, BACK_ON_ROAD_SUBS])).map((r: any) => [num(r.id), String(r.sub_status)]),
  );
  // « Bloqué » (the owner, 2 Dec 2026: « we can't swap it until it's done annulé or done livré »)
  const held = new Set<number>((await ctx.db.query(`SELECT o.id FROM orders o WHERE o.id = ANY($1) AND ${HELD_SQL('o')}`, [ids])).map((r: any) => num(r.id)));
  // « Endommagé » (the owner, 8 Dec 2026: « if it's damaged it can not be swapped »)
  const damaged = new Set<number>([...(await parcelContents(ctx.db, ids)).values()].filter((c) => c.damaged).map((c) => c.orderId));
  const rest = ids.filter((id) => !treated.has(id) && !held.has(id) && !damaged.has(id));
  const gate = await swapGateWhy(ctx, rest);
  const made = await swapsMade(ctx.db, rest.filter((id) => !gate.get(id)));
  for (const id of ids) {
    const sub = treated.get(id);
    if (held.has(id)) out.set(id, { why: 'Bloqué : réclamation « Livré mais annulé » chez ZR, pas de swap tant qu’elle n’est pas finie', short: 'Bloqué' });
    else if (damaged.has(id)) out.set(id, { why: 'Endommagé : un colis abîmé n’est jamais swappé, il revient au dépôt (stock cassé)', short: 'Endommagé' });
    else if (sub)
      out.set(
        id,
        sub === SUB_MODIFIED
          ? { why: 'Modifié par l’équipe : il repart en livraison, pas de swap', short: 'Modifié' }
          : { why: 'Relivré par l’équipe : il repart en livraison, pas de swap', short: 'Relivré' },
      );
    else if (gate.get(id)) out.set(id, gate.get(id)!);
    else if ((made.get(id) ?? 0) >= ZR_MAX_SWAPS) out.set(id, { why: `Déjà swappé ${made.get(id)} fois : ZR n’en permet que ${ZR_MAX_SWAPS}`, short: `${made.get(id)}/${ZR_MAX_SWAPS} swaps` });
    else out.set(id, null);
  }
  return out;
}

/** How many times each parcel was already given to another customer: its « Colis swappé depuis … » lines still true (no
 *  « Annuler le swap » since), followed back from order to order. */
export async function swapsMade(db: Db, ids: number[]): Promise<Map<number, number>> {
  const out = new Map<number, number>();
  if (!ids.length) return out;
  const rows = await db.query(
    `WITH RECURSIVE chain(start, cur, n) AS (
       SELECT x, x, 0 FROM unnest($1::bigint[]) AS x
       UNION ALL
       SELECT c.start, f.prev, c.n + 1 FROM chain c
         CROSS JOIN LATERAL (
           SELECT (s.data->>'swap_from')::bigint AS prev FROM order_events s
            WHERE s.order_id = c.cur AND s.kind = 'follow_status' AND s.data->>'swap_from' IS NOT NULL
              AND NOT EXISTS (SELECT 1 FROM order_events u WHERE u.order_id = c.cur AND u.kind = 'follow_status' AND u.data->>'unswap' IS NOT NULL AND u.at >= s.at)
            ORDER BY s.at DESC, s.id DESC LIMIT 1) f
        WHERE c.n < 5 AND f.prev IS NOT NULL)
     SELECT start, max(n) AS n FROM chain GROUP BY start`,
    [ids],
  );
  for (const r of rows) out.set(num(r.start), num(r.n));
  return out;
}

/** A parcel of Suivi › Swap and the orders that could take it (swapMatches). */
export interface SwapMatch {
  /** the confirmed orders at the depot asking for exactly its products (Swap's own rule, swapCandidates) */
  waiting: number;
  /** the order it goes to (« Swappable »); null: none for it now (« En attente de match ») */
  match: { id: number; ref: string } | null;
}

/**
 * Suivi › Swap's lines (the owner, 3 Dec 2026: « swappable and waiting for match, so we know how much we can swap »):
 * the confirmed orders at the depot that could take each parcel — Swap's own rule, swapCandidates: the same products,
 * a bureau of the parcel's company, ZR's southern wilayas only inside their own wilaya — and the one it goes to. One
 * order takes one parcel only: two parcels waiting for the same single order make one swap, the other waits. As many
 * parcels as possible get their own order (that number never depends on the order of the lines); among the orders that
 * keep it so, each one's own wilaya first when it can (a swap there is 50 DA, 100 DA to another one), then the oldest.
 */
async function swapMatches(ctx: Ctx, given: Order[]): Promise<Map<number, SwapMatch>> {
  // each parcel as it really is when the agent wrote it (« Recommander »)
  const parcels = await withRealItems(ctx.db, given);
  const out = new Map<number, SwapMatch>(parcels.map((p) => [p.id, { waiting: 0, match: null }]));
  const products = [...new Set(parcels.flatMap((p) => p.items.map((i) => i.productId)))];
  if (!products.length) return out;
  const rows = await ctx.db.query(
    `SELECT o.id, o.ref, o.wilaya_id, o.is_stopdesk, sd.company_id AS desk_company FROM sales o LEFT JOIN stopdesks sd ON sd.id = o.stopdesk_id
      WHERE o.conf_status = 'confirmed' AND (o.follow_status IS NULL OR o.follow_status IN (${SQL_FOLLOW_TO_PREPARE})) AND o.shipped_at IS NULL
        AND EXISTS (SELECT 1 FROM order_items i WHERE i.order_id = o.id AND i.product_id = ANY($1))${andSql(swapScopeSql(ctx))}
      ORDER BY o.id LIMIT 3000`,
    [products],
  );
  if (!rows.length) return out;
  const lines = await ctx.db.query('SELECT order_id, product_id, variant_id, qty FROM order_items WHERE order_id = ANY($1)', [rows.map((r: any) => num(r.id))]);
  const byOrder = new Map<number, { productId: number; variantId: number | null; qty: number }[]>();
  for (const l of lines) byOrder.set(num(l.order_id), [...(byOrder.get(num(l.order_id)) ?? []), { productId: num(l.product_id), variantId: numOrNull(l.variant_id), qty: num(l.qty) }]);
  const keyOf = new Map<number, string>([...byOrder].map(([id, items]) => [id, itemsKey(items)]));
  /** each parcel's orders, the best first: its own wilaya, then the oldest order */
  const cands = new Map<number, number[]>();
  for (const p of parcels) {
    const want = itemsKey(p.items);
    const south = SWAP_SAME_WILAYA_ONLY.includes(oldWilaya(p.wilayaId));
    const fit = rows.filter(
      (r: any) => num(r.id) !== p.id && keyOf.get(num(r.id)) === want && (!south || sameOldWilaya(num(r.wilaya_id), p.wilayaId)) && (!r.is_stopdesk || !p.companyId || numOrNull(r.desk_company) === p.companyId),
    );
    const far = (r: any) => (sameOldWilaya(num(r.wilaya_id), p.wilayaId) ? 0 : 1);
    cands.set(
      p.id,
      [...fit].sort((a: any, b: any) => far(a) - far(b) || num(a.id) - num(b.id)).map((r: any) => num(r.id)),
    );
    out.set(p.id, { waiting: fit.length, match: null });
  }
  // one order for one parcel, as many parcels as possible: an order already given moves to another parcel of its own
  // when that frees it (augmenting paths); the parcels with the fewest orders choose first, then the oldest
  const owner = new Map<number, number>();
  const take = (pid: number, seen: Set<number>): boolean => {
    for (const oid of cands.get(pid) ?? []) {
      if (seen.has(oid)) continue;
      seen.add(oid);
      const cur = owner.get(oid);
      if (cur === undefined || take(cur, seen)) {
        owner.set(oid, pid);
        return true;
      }
    }
    return false;
  };
  for (const p of [...parcels].sort((a, b) => (cands.get(a.id)?.length ?? 0) - (cands.get(b.id)?.length ?? 0) || a.id - b.id)) take(p.id, new Set());
  const refOf = new Map<number, string>(rows.map((r: any) => [num(r.id), String(r.ref)]));
  for (const [oid, pid] of owner) out.set(pid, { ...out.get(pid)!, match: { id: oid, ref: refOf.get(oid) ?? '' } });
  return out;
}

/** How many confirmed orders at the depot ask for exactly each parcel's products (swapMatches: the Pilotix bubble and
 *  marks on ZR's « Swaps » page). */
async function swapWaiting(ctx: Ctx, parcels: Order[]): Promise<Map<number, number>> {
  return new Map<number, number>([...(await swapMatches(ctx, parcels))].map(([id, m]) => [id, m.waiting]));
}

/**
 * The owner's swap rule (3 Dec 2026, replacing his 30 Nov one where ZR's « Commande annulée » let a swap at once: « no
 * swap only goes to swap when reaching three times the client and not respond or client cancel after calling him it
 * should go out from suivi to be able to be swapable »). A ZR parcel is swapped only once the team closed its alert:
 * after all its calls without an answer (Préférences › Appels du Suivi, 3: the last « Pas de réponse » cancels it by
 * itself), or the customer cancelling on a call — « Annuler », or « Perdu » for a reason the customer gave himself, with
 * at least one call saved in Pilotix since the alert. ZR's « Commande annulée » or « Ne répond pas 3 » alone never: the
 * parcel stays an alert, in Nouvelles alertes / Alertes en cours, for the team to call. null: the swap can be made; else
 * why not, in plain words. A parcel of another company, coming back: unchanged.
 */
export async function swapGate(ctx: Ctx, ids: number[]): Promise<Map<number, string | null>> {
  return sentences(await swapGateWhy(ctx, ids));
}
/** swapGate, with the few words of its reason too (SwapWhy: « 1/3 appels »). */
async function swapGateWhy(ctx: Ctx, ids: number[]): Promise<Map<number, SwapWhy | null>> {
  const out = new Map<number, SwapWhy | null>();
  if (!ids.length) return out;
  const rows = await ctx.db.query(`SELECT o.id, c.kind FROM orders o LEFT JOIN delivery_companies c ON c.id = o.company_id WHERE o.id = ANY($1)`, [ids]);
  const asked = rows.filter((r: any) => SWAP_API_KINDS.includes(r.kind));
  const askedIds = asked.map((r: any) => num(r.id));
  const closed = await closedByTeam(ctx.db, askedIds);
  const said = await customerSaidNo(ctx, askedIds);
  const calls = await alertCalls(ctx.db, askedIds);
  const tries = await alertTries(ctx.db, askedIds, ctx.now());
  // « Envoyer au Swap » (the owner, 12 Dec 2026: « WE NEED TO HAVE A WAY TO REDIRECT DIRECLTY TO SWAP SO IT APPEAR IN SWAP
  // DIRECTLY »): the team sent it there itself, with its reason — no calls needed
  const sent = await sentToSwap(ctx.db, askedIds);
  for (const r of rows) {
    const id = num(r.id);
    if (!asked.includes(r)) {
      out.set(id, null);
      continue;
    }
    const t = tries.get(id);
    const need = t?.need ?? 3;
    const done = t?.done ?? 0;
    const ok = closed.has(id) && (done >= need || (said.has(id) && (calls.get(id) ?? 0) > 0) || sent.has(id));
    out.set(
      id,
      ok ? null : { why: `Swap seulement quand l’équipe a fermé l’alerte : ${need} appels sans réponse, ou le client a annulé au téléphone (${done}/${need} appels faits)`, short: `${done}/${need} appels` },
    );
  }
  return out;
}

/**
 * The parcels the team sent to Swap itself (« Envoyer au Swap », sendToSwap) since they last became an alert, with the
 * reason written then. A new alert from the company after that: back to the calls.
 */
export async function sentToSwap(db: Db, ids: number[]): Promise<Map<number, string>> {
  const out = new Map<number, string>();
  if (!ids.length) return out;
  const rows = await db.query(
    `SELECT o.id, (SELECT s.note FROM order_events s WHERE s.order_id = o.id AND s.kind = 'suivi_swap' AND s.to_value = 'asked' AND s.user_id IS NOT NULL
                     AND s.at >= ${ALERT_SINCE} ORDER BY s.at DESC, s.id DESC LIMIT 1) AS why
       FROM orders o WHERE o.id = ANY($1) AND ${ALERT_SINCE} IS NOT NULL`,
    [ids],
  );
  for (const r of rows) if (r.why !== null && r.why !== undefined) out.set(num(r.id), String(r.why));
  return out;
}

/**
 * « Envoyer au Swap » (the owner, 12 Dec 2026, after PX2636 — the customer wants his parcel in another wilaya, which ZR
 * does only as a swap: « WE NEED TO HAVE A WAY TO REDIRECT DIRECLTY TO SWAP SO IT APPEAR IN SWAP DIRECTLY »): the alert
 * closed by the team with its reason, without the calls, and the parcel in Suivi › Swap at once (swapGateWhy). Only a
 * parcel ZR still lets swap (swapWayOf), never « Bloqué » (refused before), an « Endommagé » one, or one swapped twice.
 * The swap itself is then made in ZR's space; to the same customer, the same order follows it (delivery.ts ›
 * reRouteSeen, his choice A).
 */
async function sendToSwap(ctx: Ctx, id: number, why: string): Promise<Order> {
  const cur = await getOrder(ctx, id);
  if (cur.followStatus !== 'alert') throw bad(`${cur.ref} n’est pas en alerte`);
  const reason = why.trim();
  if (reason.length < 3) throw bad('Écrivez pourquoi (ex. : le client veut le bureau de Reghaia)');
  await notLockedByOther(ctx, id);
  const r = (await ctx.db.query(`SELECT o.follow_status, o.ext_status, o.ext_swap_ok, o.shipped_at, c.kind FROM orders o LEFT JOIN delivery_companies c ON c.id = o.company_id WHERE o.id = $1`, [id]))[0];
  if (!r?.kind || !SWAP_API_KINDS.includes(r.kind)) throw bad(`${cur.ref} : le swap direct se fait seulement chez ZR`);
  if (swapWayOf({ followStatus: r.follow_status, extStatus: r.ext_status, shippedAt: isoOrNull(r.shipped_at), extSwapOk: r.ext_swap_ok }, r.kind) !== 'api')
    throw bad(`${cur.ref} : ZR ne permet pas de swap de ce colis maintenant (seulement « Commande annulée » ou « Ne répond pas 3 », avant son retour)`);
  if ([...(await parcelContents(ctx.db, [id])).values()].some((x) => x.damaged)) throw bad(`${cur.ref} : un colis endommagé n’est jamais swappé`);
  const made = (await swapsMade(ctx.db, [id])).get(id) ?? 0;
  if (made >= ZR_MAX_SWAPS) throw bad(`${cur.ref} : déjà swappé ${made} fois, ZR n’en permet que ${ZR_MAX_SWAPS}`);
  await setFollow(ctx, FollowInput.parse({ ids: [id], status: 'returning', note: `Envoyé au swap — ${reason}`.slice(0, 1000) }));
  await addEvent(ctx.db, id, ctx.session.profile.id, 'suivi_swap', null, 'asked', reason.slice(0, 500));
  ctx.emit({ type: 'order', id });
  return getOrder(ctx, id);
}

/** When the parcel last became an alert (SQL, for an order `o`); NULL: it never was one. */
const ALERT_SINCE = `(SELECT max(a.at) FROM order_events a WHERE a.order_id = o.id AND a.kind = 'follow_status' AND a.to_value = 'alert')`;
/** The same, or when it left (an alert whose start was never written, old data): the Confirmation's calls, before the
 *  parcel left, never count. NULL: never shipped. */
const WORK_SINCE = `COALESCE(${ALERT_SINCE}, o.shipped_at)`;

/**
 * The calls saved in Pilotix on each alert since the parcel last became one (the owner, 3 Dec 2026: « Annuler » only after
 * calling the customer, at least one call): the phone button, « Pas de réponse », « Occupé », and a « Rappel » set with the
 * customer — never a livreur's own call. The Confirmation's calls, before the parcel left, never count. An alert whose
 * start was never written (old data): its calls since it left. A parcel never shipped: 0.
 */
export async function alertCalls(db: Db, ids: number[]): Promise<Map<number, number>> {
  const out = new Map<number, number>(ids.map((id) => [id, 0]));
  if (!ids.length) return out;
  const rows = await db.query(
    `SELECT o.id, (SELECT count(*)::int FROM order_events c WHERE c.order_id = o.id AND c.user_id IS NOT NULL AND c.at >= ${WORK_SINCE}
                     AND (c.kind = 'call' OR (c.kind = 'note' AND c.to_value = 'suivi_rappel'))
                     -- a livreur's own call to the customer is not the team's (only the suivi team cancels)
                     AND NOT EXISTS (SELECT 1 FROM profiles p WHERE p.id = c.user_id AND 'livreur' = ANY(p.roles) AND NOT ('suivi' = ANY(p.roles)))) AS n
       FROM orders o WHERE o.id = ANY($1) AND ${WORK_SINCE} IS NOT NULL`,
    [ids],
  );
  for (const r of rows) out.set(num(r.id), num(r.n));
  return out;
}

/**
 * « Annuler » (or « Perdu ») on an alert only after calling the customer (the owner, 3 Dec 2026, his « okkey go ahed » to
 * « Annuler stays locked until at least 1 call is saved »): at least one call saved in Pilotix since the alert (alertCalls)
 * — the server refuses it before, whatever the page shows. The last « Pas de réponse » cancels by itself: not this way.
 */
export async function callFirst(db: Db, o: Pick<Order, 'id' | 'ref'>): Promise<void> {
  if (((await alertCalls(db, [o.id])).get(o.id) ?? 0) > 0 || (await teamNoted(db, [o.id])).has(o.id)) return;
  throw bad(`${o.ref} : appelez d’abord le client ou écrivez une note équipe — « Annuler » s’ouvre après au moins 1 appel enregistré dans Pilotix (le bouton d’appel, « Pas de réponse » ou « Occupé ») ou une note équipe`);
}

/**
 * The alerts with a « Note équipe » written by a person since the parcel last became one (the owner, 5 Dec 2026, his
 * « 2 » to « a team note like this one is enough to cancel »: the livreur already reached the customer, who refused —
 * « client impolie … elle a refusé la commande 05/12 »). « Annuler » opens then too, as after a call.
 */
export async function teamNoted(db: Db, ids: number[]): Promise<Set<number>> {
  if (!ids.length) return new Set();
  const rows = await db.query(
    `SELECT o.id FROM orders o WHERE o.id = ANY($1) AND ${WORK_SINCE} IS NOT NULL
        AND EXISTS (SELECT 1 FROM order_events c WHERE c.order_id = o.id AND c.user_id IS NOT NULL AND c.at >= ${WORK_SINCE}
                     AND c.kind = 'note' AND c.to_value = 'internal' AND length(trim(coalesce(c.note, ''))) > 0)`,
    [ids],
  );
  return new Set(rows.map((r: any) => num(r.id)));
}

/**
 * The parcels whose alert the team closed (« it should go out from suivi to be able to be swapable », the owner, 3 Dec
 * 2026): no longer an alert, and sent back by a person since it last became one — the last « Pas de réponse » (in the
 * agent's name), « Annuler » or « Perdu » — but not « annulé trop tôt » (before the calls, for another reason). Sent back by
 * the company's own news (ZR's « Retour »…): not the team's.
 */
async function closedByTeam(db: Db, ids: number[]): Promise<Set<number>> {
  if (!ids.length) return new Set();
  const rows = await db.query(
    `SELECT o.id FROM orders o
      WHERE o.id = ANY($1) AND o.follow_status <> 'alert' AND COALESCE(o.sub_status, '') <> 'annule_trop_tot' AND ${WORK_SINCE} IS NOT NULL
        AND EXISTS (SELECT 1 FROM order_events r WHERE r.order_id = o.id AND r.kind = 'follow_status' AND r.to_value = 'returning' AND r.user_id IS NOT NULL AND r.at >= ${WORK_SINCE})`,
    [ids],
  );
  return new Set(rows.map((r: any) => num(r.id)));
}

/**
 * The parcels whose customer said no himself, to the team, since the alert came: the team's « Perdu » for a reason the
 * customer gave (Management › Motifs du Suivi: « client », e.g. Refus du client), or « Annuler » (the customer said it on
 * the phone). Suivi › Swap's « Client a annulé »; the others there never answered all the team's calls. ZR's « Commande
 * annulée » alone is the driver's word, not the customer's to the team (the owner, 3 Dec 2026): it does not count.
 */
async function customerSaidNo(ctx: Ctx, ids: number[]): Promise<Set<number>> {
  if (!ids.length) return new Set();
  const since = `coalesce(${ALERT_SINCE}, '-infinity'::timestamptz)`;
  const rows = await ctx.db.query(
    `SELECT o.id, o.sub_status,
       (SELECT l.to_value FROM order_events l WHERE l.order_id = o.id AND l.kind = 'suivi_motif' AND l.from_value = 'lost' AND l.user_id IS NOT NULL AND l.at >= ${since}
        ORDER BY l.at DESC, l.id DESC LIMIT 1) AS lost_motif,
       EXISTS (SELECT 1 FROM order_events r WHERE r.order_id = o.id AND r.kind = 'follow_status' AND r.to_value = 'returning' AND r.user_id IS NOT NULL AND r.at >= ${since}) AS sent_back
       FROM orders o WHERE o.id = ANY($1)`,
    [ids],
  );
  const client = new Set((await getSetting(ctx.db, 'suiviMotifs')).lost.filter((m) => m.client).map((m) => m.key));
  // the team's « Perdu » for his own reason; « Annuler » (the customer said it on the phone: the parcel sent back by a
  // person, with no motif and not « annulé trop tôt »)
  const said = (r: any) => (r.lost_motif ? client.has(String(r.lost_motif)) : !!r.sent_back && r.sub_status !== 'annule_trop_tot');
  return new Set(rows.filter(said).map((r: any) => num(r.id)));
}

/**
 * « En livraison »'s number, in the menu and on the Suivi page (the owner's ask, 1 Dec 2026: « each user sees the number
 * of orders he is allowed to see »): the parcels this person's En livraison list shows — an agent the ones he works on,
 * an agent manager his team's and the free ones, an agency's people its own, the owner every one. Counted by the list
 * itself (its tab, its queue), so the number and the list never differ.
 */
export async function roadCount(ctx: Ctx): Promise<number> {
  const tf = tabFilter('enlivraison', ctx.now(), agencyOf(ctx) !== null && hasRole(ctx.session, 'suivi'));
  return (await listOrders(ctx, ListInput.parse({ ...tf, page: 1, pageSize: 1 }), { queue: readQueue(ctx), countOnly: true })).total;
}

export async function suiviCounts(ctx: Ctx) {
  const d30 = new Date(ctx.now() - 30 * DAY).toISOString();
  const r = (
    await ctx.db.query(
      `SELECT
         count(*) FILTER (WHERE follow_status = 'alert')::int AS alertes,
         count(*) FILTER (WHERE follow_status = 'delivered' AND delivered_at >= $1)::int AS livres,
         count(*) FILTER (WHERE follow_status = 'returning')::int AS returning,
         count(*) FILTER (WHERE follow_status = 'cancelled' AND sub_status = 'annule_swappe')::int AS swapped
       FROM sales o WHERE follow_status IS NOT NULL${andSql(queueSql(ctx, readQueue(ctx)))}`,
      [d30],
    )
  )[0];
  // an agency's agents: the open claims on the agency's orders; only the Suivi's (Dépôt and Caisse have their own tab,
  // the owner, 30 Nov 2026)
  const ownClaims = rowScopeSql(ctx);
  const claims = !hasRole(ctx.session, 'suivi') && agencyOf(ctx) === null ? 0 : num((await ctx.db.query(`SELECT count(*)::int AS n FROM claims c WHERE c.status NOT IN ${CLAIM_DONE} AND c.reason = ANY($1)${ownClaims ? ` AND c.order_id IN (SELECT o.id FROM orders o WHERE ${ownClaims})` : ''}`, [claimReasonsOf('suivi')]))[0]?.n);
  // Suivi › Swap: its parcels are counted there only, never in the alerts' lists (alertSplit); Bloqué's neither
  const swapIds = await swappableIds(ctx);
  const swapSet = new Set(swapIds);
  const held = await heldIds(ctx);
  const heldSet = new Set(held);
  const heldAlerts = held.length ? num((await ctx.db.query(`SELECT count(*)::int AS n FROM orders WHERE id = ANY($1) AND follow_status = 'alert'`, [held]))[0]?.n) : 0;
  // the manager's red number: alerts nobody called in time
  const alertRows = (await ctx.db.query(`SELECT o.id, o.sub_status FROM orders o WHERE o.follow_status = 'alert'${andSql(queueSql(ctx, readQueue(ctx)))}`)).filter((x: any) => !swapSet.has(num(x.id)) && !heldSet.has(num(x.id)));
  const alertIds = alertRows.map((x: any) => num(x.id));
  const clocks = await alertClocks(ctx.db, alertIds, ctx.now());
  const lateCall = [...clocks.values()].filter((c) => c.kind === 'call' && c.state === 'late').length;
  const lateSolve = [...clocks.values()].filter((c) => c.kind === 'solve' && c.state === 'late').length;
  // the problems to fix (« Commune erronée »…): marked apart when the shop chose so, but with the other alerts in
  // Nouvelles alertes and Alertes en cours — the owner, 30 Nov 2026: one Suivi row for everyone, the agency's
  // (Nouvelles alertes › Alertes en cours › Commandes sauvées › Réclamation), no tab « Erreurs »: nothing is hidden
  const problems = (await getPrefs(ctx.db)).suiviProblems;
  const errIds = new Set<number>(problems === 'errors' ? alertRows.filter((x: any) => x.sub_status === SUB_ERREUR).map((x: any) => num(x.id)) : []);
  const alertesNew = [...clocks.values()].filter((c) => c.kind === 'call').length;
  const stuckAll = await stuckParcels(ctx);
  // « Commandes sauvées »: delivered after « Relivrer » or a swap, these 30 days
  const resolus = (await savedIds(ctx)).length;
  // Suivi › Annulés (the parcels coming back, back these 30 days, and the ones a swap can take)
  const annulesClair = (await annulesIds(ctx)).length;
  return {
    bloques: stuckAll.size,
    bloquesTodo: [...stuckAll.values()].filter((x) => !x.handled).length,
    lateCall,
    lateSolve,
    // (an agency's suivi agent: without the alerts, they are its « Alertes »; everyone else: every parcel on the road)
    enlivraison: await roadCount(ctx),
    // (a parcel « Bloqué » is counted in Bloqué only, never as an alert: the agency's home « Alertes » too)
    alertes: Math.max(0, num(r.alertes) - heldAlerts),
    alertes_new: alertesNew,
    // in progress: an alert someone acted on (one relivrée is back on the road: En livraison, then Résolu when delivered)
    alertes_encours: Math.max(0, alertRows.length - alertesNew),
    /** the problems among the alerts (counted in Nouvelles alertes / Alertes en cours too) */
    erreurs: errIds.size,
    /** 1 would show a tab « Erreurs »: never since 30 Nov 2026 (one row for everyone, the problems with the alerts) */
    erreursTab: 0,
    /** « Commandes sauvées » (Suivi's row; it was « Alertes traitées ») — the same list as « Résolu » before */
    traites: resolus,
    resolus,
    annulesClair,
    livres: num(r.livres),
    annules: num(r.returning) + num(r.swapped),
    swap: swapIds.length,
    swapped: num(r.swapped),
    /** Suivi › Bloqué: open « Livré mais annulé » réclamations, the parcel still with its company */
    held: held.length,
    claims,
  };
}

// ---------------------------------------------------------------- swap
/** The parcel's company at the courier, and whether that company swaps through its API (ZR). */
async function swapHead(db: Db, orderId: number) {
  const r = (await db.query('SELECT o.company_id, o.wilaya_id, o.tracking, o.ext_id, c.kind, c.name FROM orders o LEFT JOIN delivery_companies c ON c.id = o.company_id WHERE o.id = $1', [orderId]))[0];
  const kind = (r?.kind as string | null) ?? null;
  return { companyId: numOrNull(r?.company_id), companyName: (r?.name as string | null) ?? null, kind, viaApi: !!kind && SWAP_API_KINDS.includes(kind) && !!r?.tracking, wilayaId: num(r?.wilaya_id), tracking: (r?.tracking as string | null) ?? null, extId: (r?.ext_id as string | null) ?? null };
}
/** The products of an order in words (« 1 × Pouf (Beige) + 1 × Pouf (Bleu) »). */
const itemsText = (o: Order) => o.items.map((i) => `${i.qty} × ${i.name}${i.variantTitle ? ` (${i.variantTitle})` : ''}`).join(' + ');
/** Only an order that asks for exactly what is in the parcel can take it: the same products, variants and quantities —
 *  the parcel is never opened (owner's rule, 24 Nov 2026: « other variant never show it »). */
const sameParcel = (a: Order, b: Order) => itemsKey(a.items) === itemsKey(b.items);
/** A suivi agent gives a parcel to any waiting order of the shop, not only the orders given to him (the owner's choice,
 *  25 Nov 2026); an agency's agent: the agency's own orders only. Everyone else: the usual rule. */
const swapAccess = (ctx: Ctx) => (hasRole(ctx.session, 'suivi') ? ('swap' as const) : undefined);
const swapScopeSql = (ctx: Ctx) => (swapAccess(ctx) ? agencyRowSql(ctx) : rowScopeSql(ctx));

async function swapCandidates(ctx: Ctx, fromId: number, q?: string) {
  // what is really in the parcel when the agent wrote it (« Recommander »: the owner, 8 Dec 2026, « based on the product
  // real, not the one in bordereau »)
  const [from] = await withRealItems(ctx.db, [await getOrder(ctx, fromId)]);
  const head = await swapHead(ctx.db, fromId);
  // ZR: a parcel in one of its 11 southern wilayas only goes to a customer of the same wilaya
  // « same wilaya » as the company sees it: a new wilaya (2026) is still its old one for a company that counts 58
  const sameWilayaOnly = head.viaApi && SWAP_SAME_WILAYA_ONLY.includes(oldWilaya(from.wilayaId));
  const products = [...new Set(from.items.map((i) => i.productId))];
  let rows: Order[];
  if (q?.trim()) {
    // an agency's agent: only the agency's own orders get its parcels
    rows = await findOrders(ctx, q.trim(), 30, (w) => w.add(`o.conf_status = 'confirmed' AND (o.follow_status IS NULL OR o.follow_status IN (${SQL_FOLLOW_TO_PREPARE})) AND o.shipped_at IS NULL${andSql(swapScopeSql(ctx))}`), undefined, swapAccess(ctx));
  } else {
    // confirmed orders still at the depot with the parcel's products and nothing else: the same wilaya first
    const ids = await ctx.db.query(
      `SELECT o.id FROM sales o
       WHERE o.conf_status = 'confirmed' AND (o.follow_status IS NULL OR o.follow_status IN (${SQL_FOLLOW_TO_PREPARE})) AND o.shipped_at IS NULL AND o.id <> $1
         AND EXISTS (SELECT 1 FROM order_items i WHERE i.order_id = o.id AND i.product_id = ANY($2))
         AND NOT EXISTS (SELECT 1 FROM order_items j WHERE j.order_id = o.id AND NOT (j.product_id = ANY($2)))${andSql(swapScopeSql(ctx))}
       ORDER BY (o.wilaya_id = ANY($3::int[])) DESC, o.confirmed_at ASC LIMIT 150`,
      [fromId, products, wilayaFamily(from.wilayaId)],
    );
    rows = [];
    for (const r of ids) rows.push(await getOrder(ctx, num(r.id), ctx.db, swapAccess(ctx)));
  }
  // a stop-desk order takes the parcel only at a bureau of the parcel's company (the parcel goes there)
  const deskIds = [...new Set(rows.filter((x) => x.isStopdesk && x.stopdeskId).map((x) => x.stopdeskId!))];
  const deskCo = new Map<number, number | null>((deskIds.length ? await ctx.db.query('SELECT id, company_id FROM stopdesks WHERE id = ANY($1)', [deskIds]) : []).map((r: any) => [num(r.id), numOrNull(r.company_id)]));
  const deskOk = (x: Order) => !x.isStopdesk || !head.companyId || (!!x.stopdeskId && deskCo.get(x.stopdeskId) === head.companyId);
  // the parcel's company price to each candidate's place (home or bureau), next to what it costs now
  const fees = from.companyId ? withNewWilayas(await ctx.db.query('SELECT wilaya_id, home, desk FROM delivery_fees WHERE company_id = $1', [from.companyId])) : [];
  const now = num((await ctx.db.query('SELECT delivery_cost FROM orders WHERE id = $1', [fromId]))[0]?.delivery_cost);
  // what the company itself charges to swap (ZR: same wilaya / another wilaya)
  const sw = from.companyId ? await swapFees(ctx, from.companyId) : { same: null, other: null };
  const feeTo = (x: Order) => {
    const f = fees.find((r: any) => num(r.wilaya_id) === x.wilayaId);
    if (!f) return null;
    const v = x.isStopdesk ? num(f.desk) : num(f.home);
    return v > 0 ? v : null;
  };
  const norm = (c: string | null | undefined) => String(c ?? '').toLowerCase().replace(/[^a-z0-9؀-ۿ]/g, '');
  const list = rows
    .filter((x) => x.id !== fromId && !x.shippedAt && sameParcel(from, x) && (!sameWilayaOnly || sameOldWilaya(x.wilayaId, from.wilayaId)) && deskOk(x))
    .map((x) => {
      const fee = feeTo(x);
      const sameWilaya = sameOldWilaya(x.wilayaId, from.wilayaId);
      return { ...x, swapFee: sameWilaya ? sw.same : sw.other, sameWilaya, sameCommune: sameWilaya && !!x.commune && norm(x.commune) === norm(from.commune), sameVariant: true, sameProduct: true, fee, feeDiff: fee !== null && now > 0 ? fee - now : null };
    })
    .sort(
      (a, b) =>
        Number(b.sameWilaya) - Number(a.sameWilaya) ||
        Number(b.sameCommune) - Number(a.sameCommune) ||
        Number(a.followStatus === 'prepared') - Number(b.followStatus === 'prepared') ||
        String(a.confirmedAt).localeCompare(String(b.confirmedAt)),
    )
    .slice(0, 30);
  // ZR itself, when the window opens: does it still take a swap of this parcel, how many were made, its prices
  let courier: { eligible: boolean; count: number; same: number | null; other: number | null } | null = null;
  if (head.viaApi && !q?.trim()) {
    if (!ctx.server || ctx.shop?.demo) courier = { eligible: true, count: 0, same: sw.same, other: sw.other };
    else {
      try {
        const info = (await ctx.server.courier('parcel', { companyId: head.companyId, item: { id: fromId, tracking: head.tracking, extId: head.extId } }, ctx)) as ParcelInfo;
        if (info?.swap) courier = { eligible: info.swap.eligible, count: info.swap.count, same: info.swap.sameCityPrice ?? sw.same, other: info.swap.differentCityPrice ?? sw.other };
      } catch {
        courier = null;
      }
    }
  }
  return { from, rows: list, viaApi: head.viaApi, company: head.companyName, sameWilayaOnly, courier };
}

// ---------------------------------------------------------------- the extension's bubble on ZR's « Swaps »
/** A tracking number as ZR's site writes it (« 16-TAEOJX84OS-ZR »): letters, digits and dashes. */
const TRACKING_TEXT = /^[A-Z0-9][A-Z0-9-]{4,58}$/;
/** How long the bubble waits for the company's list of communes (the same wait as Confirmation's commune check). */
const COMMUNES_WAIT_MS = 6000;

/** The parcel's company's own name of a commune (ZR writes « Maalma » for Mahelma), found by Pilotix's one rule
 *  (matchCommune); null: the company did not answer in time, or has no such commune (the agent picks it in ZR). */
async function companyCommune(ctx: Ctx, companyId: number | null, wilayaId: number, commune: string, kept: Map<number, CommuneName[] | null>): Promise<string | null> {
  if (!commune.trim()) return null;
  const run = ctx.server?.courier;
  // the demo (and the tests): no company to ask, its names are Pilotix's own
  if (!run || !companyId) return commune;
  if (!kept.has(wilayaId)) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const list = await Promise.race([
      run('communes', { companyId, wilayaId }, ctx).catch(() => null),
      new Promise<null>((ok) => {
        timer = setTimeout(() => ok(null), COMMUNES_WAIT_MS);
      }),
    ]).finally(() => timer && clearTimeout(timer));
    kept.set(wilayaId, Array.isArray(list) && list.length ? list.map((x: any): CommuneName => ({ name: String(x?.name ?? x ?? ''), ar: x?.ar ? String(x.ar) : null })).filter((x) => x.name) : null);
  }
  const list = kept.get(wilayaId);
  return list ? (matchCommune(commune, list, wilayaId)?.name ?? null) : null;
}

/**
 * The Pilotix extension's bubble on ZR's own « Swaps » page (apps/extension/zr.js), while its « Créer une demande de
 * swap » window is open on a parcel: is it one of this person's parcels (the same ones as Suivi › Swap), does Pilotix let
 * it swap now (swapWayOf, the one rule), and the orders that can take it — the Swap window's own list (swapCandidates:
 * exactly the same products, the same wilaya first). Only what ZR's form asks for, written the way ZR writes it: phones
 * +213…, its wilaya number (a new wilaya is its old one there), its own name of the commune. The extension shows them,
 * copies them, and types them into ZR's form when asked; the agent checks and validates in ZR himself.
 */
export async function zrSwapCard(ctx: Ctx, tracking: string) {
  const t = tracking.trim().toUpperCase();
  if (!TRACKING_TEXT.test(t)) return { found: false as const };
  const hit = (await ctx.db.query(`SELECT o.id FROM sales o WHERE upper(o.tracking) = $1 AND o.shipped_at IS NOT NULL${andSql(queueSql(ctx, readQueue(ctx)))} ORDER BY o.id DESC LIMIT 1`, [t]))[0];
  if (!hit) return { found: false as const };
  const from = await getOrder(ctx, num(hit.id));
  const head = await swapHead(ctx.db, from.id);
  const parcel = { id: from.id, ref: from.ref, customerName: from.customerName, items: itemsText(from), total: Math.round(from.total) };
  const way = swapWayOf({ followStatus: from.followStatus, extStatus: from.extStatus, shippedAt: from.shippedAt, extSwapOk: from.extSwapOk }, head.kind);
  if (way === null) {
    // still with the company: its last status may just not be read yet (Pilotix reads them every 30 minutes) — the
    // bubble reads this parcel again at once (delivery.syncOne) and asks once more
    const onTheRoad = !!head.viaApi && ['shipped', 'out_for_delivery', 'failed', 'alert', 'returning'].includes(from.followStatus ?? '');
    // ZR said itself it no longer swaps it (its words may still say « Confirmé au bureau »: on its way back)
    const why = from.extSwapOk === false ? `${head.companyName ?? 'La société'} ne le swappe plus (colis sur le retour)` : from.extStatus ? `${head.companyName ?? 'La société'} : ${from.extStatus}` : null;
    return { found: true as const, parcel, allowed: false as const, why, readAgain: onTheRoad };
  }
  // the same rule as Suivi › Swap (swapNotNow): sent back on the road by the team, the owner's rule (the team closed the
  // alert: the customer cancelled on a call, or all the team's calls made — ZR's « Commande annulée » or « Ne répond pas
  // 3 » alone is not enough, 3 Dec 2026), ZR's 2 swaps at most. The bubble shows no order then, and says why
  const blocked = (await swapNotNow(ctx, [from.id])).get(from.id);
  if (blocked) return { found: true as const, parcel, allowed: false as const, why: blocked, readAgain: false };
  const c = await swapCandidates(ctx, from.id);
  const deskIds = [...new Set(c.rows.filter((x) => x.isStopdesk && x.stopdeskId).map((x) => x.stopdeskId!))];
  const deskName = new Map<number, string>((deskIds.length ? await ctx.db.query('SELECT id, name FROM stopdesks WHERE id = ANY($1)', [deskIds]) : []).map((r: any) => [num(r.id), String(r.name ?? '')]));
  const kept = new Map<number, CommuneName[] | null>();
  const cands = [];
  for (const x of c.rows.slice(0, 10)) {
    const w = oldWilaya(x.wilayaId);
    cands.push({
      id: x.id,
      ref: x.ref,
      name: String(x.customerName || 'Client').slice(0, 100),
      phone: intl(x.phone),
      phone2: intl(x.phone2),
      /** ZR's own words for its two kinds: « À domicile » (home), « Stopdesk » (pickup-point) */
      type: x.isStopdesk ? ('pickup-point' as const) : ('home' as const),
      wilaya: w,
      wilayaName: WILAYAS[w - 1] ?? String(w),
      commune: x.commune || '',
      zrCommune: x.isStopdesk ? null : await companyCommune(ctx, head.companyId, x.wilayaId, x.commune || '', kept),
      street: x.isStopdesk ? '' : String(x.address || x.commune || '').slice(0, 200),
      desk: x.isStopdesk && x.stopdeskId ? (deskName.get(x.stopdeskId) ?? null) : null,
      total: Math.round(x.total),
      sameWilaya: x.sameWilaya,
      packed: x.followStatus === 'prepared',
    });
  }
  return { found: true as const, parcel, allowed: true as const, company: c.company, sameWilayaOnly: c.sameWilayaOnly, courier: c.courier, cands };
}

/** How many tracking numbers one look at ZR's « Swaps » list may ask (its biggest page shows 100 lines). */
export const ZR_ROWS_MAX = 100;
/** What a parcel no longer on the road is in Pilotix, in a word (a line of ZR's list that Pilotix does not let swap). */
const DONE_WORD: Record<string, string> = { delivered: 'Livré', returned: 'Revenu au dépôt', cancelled: 'Annulé', exchanged: 'Échangé' };

/** One line of ZR's « Swaps » list as Pilotix sees it (zrSwapRows). */
export type ZrSwapRow =
  | { t: string; found: false }
  | {
      t: string;
      found: true;
      /** the parcel's order here (the bubble's « Relire » reads it again: delivery.syncOne) */
      id: number;
      ref: string;
      allowed: boolean;
      /** why not, the whole sentence (null: allowed, or nothing to say) */
      why: string | null;
      /** why not, in a few words for the line */
      short: string | null;
      /** Pilotix's last reading of ZR may be older than ZR's own list: read the parcel again, then ask once more */
      readAgain: boolean;
      /** the confirmed orders at the depot asking for exactly its products (Suivi › Swap's « Commandes qui attendent ») */
      waiting: number | null;
      /** ZR: a parcel in one of its 11 southern wilayas only goes to a customer of its own wilaya */
      sameWilayaOnly: boolean;
    };

/**
 * The Pilotix mark on each line of ZR's own « Swaps » list (apps/extension/zrrows.js; the owner, 2 Dec 2026: « add in line
 * swappable or not »): for each tracking number, whether it is one of this person's parcels (the bubble's own search:
 * zrSwapCard), whether Pilotix lets it swap now — swapWayOf, then swapNotNow: the one rule of Suivi › Swap and of the
 * bubble —, why not (the sentence, and a few words), and how many orders wait for exactly its products (swapWaiting:
 * Suivi › Swap's own number). Only reads: nothing is changed, nothing is asked to ZR here.
 */
export async function zrSwapRows(ctx: Ctx, trackings: readonly string[]): Promise<{ rows: ZrSwapRow[] }> {
  const want = [...new Set(trackings.map((t) => String(t ?? '').trim().toUpperCase()))].filter((t) => TRACKING_TEXT.test(t)).slice(0, ZR_ROWS_MAX);
  const out = new Map<string, ZrSwapRow>(want.map((t) => [t, { t, found: false }]));
  if (!want.length) return { rows: [] };
  // the bubble's own search (zrSwapCard), for every line at once: the person's parcels, the newest order of a tracking
  const hits = await ctx.db.query(
    `SELECT DISTINCT ON (upper(o.tracking)) o.id, upper(o.tracking) AS t FROM sales o
      WHERE upper(o.tracking) = ANY($1) AND o.shipped_at IS NOT NULL${andSql(queueSql(ctx, readQueue(ctx)))}
      ORDER BY upper(o.tracking), o.id DESC`,
    [want],
  );
  if (!hits.length) return { rows: [...out.values()] };
  const ids = hits.map((h: any) => num(h.id));
  const co = new Map<number, { kind: string | null; name: string | null }>(
    (await ctx.db.query('SELECT o.id, c.kind, c.name FROM orders o LEFT JOIN delivery_companies c ON c.id = o.company_id WHERE o.id = ANY($1)', [ids])).map((r: any) => [
      num(r.id),
      { kind: (r.kind as string | null) ?? null, name: (r.name as string | null) ?? null },
    ]),
  );
  const parcels: { t: string; o: Order; kind: string | null; name: string | null }[] = [];
  for (const h of hits) {
    const o = await getOrder(ctx, num(h.id));
    parcels.push({ t: String(h.t), o, ...(co.get(o.id) ?? { kind: null, name: null }) });
  }
  // ZR's status lets it (swapWayOf), then the one rule (swapNotNow)
  const open = parcels.filter((p) => swapWayOf({ followStatus: p.o.followStatus, extStatus: p.o.extStatus, shippedAt: p.o.shippedAt, extSwapOk: p.o.extSwapOk }, p.kind) !== null);
  const blocked = await swapNotNowWhy(
    ctx,
    open.map((p) => p.o.id),
  );
  const free = open.filter((p) => !blocked.get(p.o.id));
  const waiting = await swapWaiting(
    ctx,
    free.map((p) => p.o),
  );
  for (const p of parcels) {
    const viaApi = !!p.kind && SWAP_API_KINDS.includes(p.kind);
    const base = { t: p.t, found: true as const, id: p.o.id, ref: p.o.ref, sameWilayaOnly: viaApi && SWAP_SAME_WILAYA_ONLY.includes(oldWilaya(p.o.wilayaId)) };
    if (!open.includes(p)) {
      // ZR's status Pilotix holds does not let it — maybe only not read yet (every 30 minutes), as zrSwapCard says
      const st = p.o.followStatus ?? '';
      const onTheRoad = viaApi && ['shipped', 'out_for_delivery', 'failed', 'alert', 'returning'].includes(st);
      const [state, ...rest] = String(p.o.extStatus ?? '').split(' · ');
      const zrWords = (rest.join(' · ') || state).trim();
      const short = !viaApi ? (p.name ? `Colis ${p.name}` : 'Autre société') : (DONE_WORD[st] ?? (zrWords ? `ZR : ${zrWords}` : 'Pas maintenant'));
      out.set(p.t, { ...base, allowed: false, why: p.o.extStatus ? `${p.name ?? 'La société'} : ${p.o.extStatus}` : null, short, readAgain: onTheRoad, waiting: null });
      continue;
    }
    const no = blocked.get(p.o.id);
    if (no) out.set(p.t, { ...base, allowed: false, why: no.why, short: no.short, readAgain: false, waiting: null });
    else out.set(p.t, { ...base, allowed: true, why: null, short: null, readAgain: false, waiting: waiting.get(p.o.id) ?? 0 });
  }
  return { rows: [...out.values()] };
}

export async function swapParcel(ctx: Ctx, fromId: number, toId: number, note?: string | null) {
  if (!hasRole(ctx.session, 'suivi')) {
    const source = await getOrder(ctx, fromId);
    // a confirmation agent: a parcel coming back, or one its company still lets swap (ZR: the customer cancelled)
    if (source.followStatus !== 'returning' && source.swapWay !== 'api') throw bad('Le colis doit être en retour');
    await getOrder(ctx, toId);
  }
  if (fromId === toId) throw bad('Choisissez une autre commande');
  const me = ctx.session.profile.id;
  // one swap at a time per parcel: a double click never sends (and pays) the same swap twice at its company
  return withActionLock(ctx.db, `swap:${fromId}`, me, 'Un swap est déjà en cours pour ce colis', async () => {
    // (the parcel: what is really in it when the agent wrote it, « Recommander »)
    const [[fa], fb] = [await withRealItems(ctx.db, [await getOrder(ctx, fromId)]), await getOrder(ctx, toId, ctx.db, swapAccess(ctx))];
    // the parcel must still be with the company (or the livreur), the order confirmed and still at the depot — checked
    // before anything is asked to the company
    if (!fa.shippedAt || !(SWAP_FROM as readonly string[]).includes(fa.followStatus ?? '')) throw bad(`${fa.ref} : le colis n’est pas chez la société ou le livreur`);
    // « Bloqué » (the owner, 2 Dec 2026: « we can't swap it until it's done annulé or done livré »): refused here too,
    // not only left out of Suivi › Swap's list (suivi.swap, « Perdu » with a swap)
    await refuseHeld(ctx.db, fromId);
    // the owner's rule: the customer cancelled, or never answered all the team's calls (swapGate)
    const why = (await swapGate(ctx, [fromId])).get(fromId);
    if (why) throw bad(`${fa.ref} : ${why}`);
    if (fb.confStatus !== 'confirmed') throw bad(`${fb.ref} : la commande n’est pas confirmée`);
    if (fb.shippedAt || !(fb.followStatus === null || (FOLLOW_TO_PREPARE as readonly string[]).includes(fb.followStatus))) throw bad(`${fb.ref} : déjà expédiée`);
    if (!sameParcel(fa, fb)) throw bad(`${fb.ref} ne demande pas exactement les mêmes produits que le colis de ${fa.ref} (${itemsText(fa)}) : choisissez une commande identique`);
    const head = await swapHead(ctx.db, fromId);
    // what the company takes to give its parcel to another customer (same wilaya or another): counted on the order whose
    // customer did not take it, like a return fee (the owner's rule, 25 Nov 2026) — never on the new order's cost
    const sameWilaya = sameOldWilaya(fa.wilayaId, fb.wilayaId);
    const sw = head.companyId ? await swapFees(ctx, head.companyId) : null;
    const swapFee = (sw ? (sameWilaya ? sw.same : sw.other) : null) ?? 0;
    if (head.viaApi && !sameWilaya && SWAP_SAME_WILAYA_ONLY.includes(oldWilaya(fa.wilayaId)))
      throw bad(`${head.companyName} : un colis à ${WILAYAS[fa.wilayaId - 1] ?? fa.wilayaId} ne peut être swappé que dans la même wilaya`);
    if (head.viaApi && fb.isStopdesk) {
      const sd = fb.stopdeskId ? (await ctx.db.query('SELECT company_id FROM stopdesks WHERE id = $1', [fb.stopdeskId]))[0] : null;
      if (!sd || numOrNull(sd.company_id) !== head.companyId) throw bad(`${fb.ref} : livraison au bureau d’une autre société — choisissez une commande à domicile ou à un bureau ${head.companyName}`);
    }
    // B's own parcel already made at its company (packed, label printed): cancelled there first — else the company would
    // still pick it up and bill it (two parcels for one customer); refused there: no swap, say why
    const own = (await ctx.db.query('SELECT ref, tracking, shipped_at, conf_status, follow_status FROM orders WHERE id = $1', [toId]))[0];
    const from = (await ctx.db.query('SELECT shipped_at, follow_status FROM orders WHERE id = $1', [fromId]))[0];
    // (the swap's own checks first: nothing is cancelled at the company for a swap that cannot be made)
    const canSwap = !!own && !!from?.shipped_at && (SWAP_FROM as readonly string[]).includes(from.follow_status ?? '') && own.conf_status === 'confirmed' && !own.shipped_at && (own.follow_status === null || (FOLLOW_TO_PREPARE as readonly string[]).includes(own.follow_status));
    const live = head.viaApi && canSwap && !!ctx.server && !ctx.shop?.demo;
    // ZR asked first whether it still takes this swap: B's own parcel is never cancelled for a swap ZR would refuse
    if (live && own.tracking) {
      const info = (await ctx.server!.courier('parcel', { companyId: head.companyId, item: { id: fromId, tracking: head.tracking, extId: head.extId } }, ctx).catch(() => null)) as ParcelInfo | null;
      if (info?.swap && !info.swap.eligible) throw bad(`${head.companyName} n’accepte plus de swap pour ce colis (${[info.state, info.situation].filter(Boolean).join(' · ') || '—'})`);
    }
    if (canSwap && own.tracking) {
      try {
        await cancelParcel(ctx, toId);
      } catch (e) {
        throw bad(`${own.ref} : son propre colis chez la société n’a pas pu être annulé (${(e as Error)?.message ?? 'refusé'}). Annulez-le d’abord, puis refaites le swap.`);
      }
    }
    // through the company's API (ZR): it changes the parcel's customer, phones, address and amount itself, at once
    let sent: SwapSent | null = null;
    if (head.viaApi && canSwap) {
      if (!live) sent = { extId: null, parcelExtId: head.extId, tracking: head.tracking! };
      else {
        try {
          sent = (await ctx.server!.courier('swap', { companyId: head.companyId, item: { id: fromId, tracking: head.tracking, extId: head.extId }, orderId: toId }, ctx)) as SwapSent;
        } catch (e) {
          const why = (e as Error)?.message ?? `${head.companyName} refuse le swap`;
          if (own?.tracking) await addEvent(ctx.db, toId, me, 'note', null, 'event', `Son colis chez la société a été annulé pour un swap que ${head.companyName} a refusé : il repartira avec un nouveau colis`);
          throw bad(why);
        }
      }
    }
    const res = await ctx.db.tx(async (tx) => {
      const A = (await tx.query('SELECT * FROM orders WHERE id = $1 FOR UPDATE', [fromId]))[0];
      const B = (await tx.query('SELECT * FROM orders WHERE id = $1 FOR UPDATE', [toId]))[0];
      if (!A || !B) throw notFound('Commande introuvable');
      // made at the company already: Pilotix follows it, whatever happened here meanwhile (never two stories)
      if (!sent) {
        if (!A.shipped_at || !(SWAP_FROM as readonly string[]).includes(A.follow_status ?? '')) throw bad(`${A.ref} : le colis n’est pas chez la société ou le livreur`);
        if (B.conf_status !== 'confirmed') throw bad(`${B.ref} : la commande n’est pas confirmée`);
        if (B.shipped_at || !(B.follow_status === null || (FOLLOW_TO_PREPARE as readonly string[]).includes(B.follow_status))) throw bad(`${B.ref} : déjà expédiée`);
      }
      const viaApi = !!sent;
      await writeSwap(tx, A, B, { me, sent, how: sent ? ` · fait chez ${head.companyName} par API` : '', swapFee, sameWilaya, note, nowIso: new Date(ctx.now()).toISOString() });
      return {
        from: await getOrder(ctx, num(A.id), tx, swapAccess(ctx)),
        to: await getOrder(ctx, num(B.id), tx, swapAccess(ctx)),
        oldTracking: (A.tracking as string | null) ?? null,
        wasPrepared: B.follow_status === 'prepared',
        oldTotal: num(A.total),
        companyKind: head.kind,
        viaApi,
        swapFee,
      };
    });
    // the swap saves B: nobody in its Suivi box (neither had one), the chef it shows goes there (ordermanagers.ts)
    await boxAtLock(ctx, [toId], 'follow', me).catch((e) => console.error(`[agent manager] box of a swapped order: ${(e as Error)?.message ?? e}`));
    ctx.emit({ type: 'orders' });
    return res;
  });
}

/**
 * « Annuler le swap »: a swap Pilotix made alone (never one made at the company: ZR applies it and cannot undo it) goes
 * back — the parcel and its number return to the order it came from, as it was; the order that had received it waits at
 * the depot again for its own parcel (« À préparer »). Refused once that order is delivered, cashed or its parcel changed.
 */
export async function unswapParcel(ctx: Ctx, orderId: number) {
  const me = ctx.session.profile.id;
  // each order of a swap keeps it in its own history: the one that gave the parcel (swap_to), the one that got it (swap_from)
  const swapsOf = async (oid: number) =>
    (await ctx.db.query(`SELECT data FROM order_events WHERE order_id = $1 AND kind = 'follow_status' AND data IS NOT NULL ORDER BY at DESC, id DESC LIMIT 40`, [oid]))
      .map((e: any) => (typeof e.data === 'string' ? JSON.parse(e.data) : e.data) ?? {})
      .filter((d: any) => d.swap_from || d.swap_to);
  const mine = (await swapsOf(orderId))[0];
  if (!mine) throw bad('Pas de swap sur cette commande');
  const fromId = mine.swap_from ? num(mine.swap_from) : orderId;
  const toId = mine.swap_to ? num(mine.swap_to) : orderId;
  await getOrder(ctx, fromId, ctx.db, swapAccess(ctx));
  await getOrder(ctx, toId, ctx.db, swapAccess(ctx));
  const got = (await swapsOf(toId)).find((d: any) => num(d.swap_from) === fromId) as { tracking?: string | null; swap_fee?: number; fee_on?: string; via_api?: boolean; seen_at_company?: boolean; prev?: any } | undefined;
  if (got?.via_api)
    throw bad(
      got.seen_at_company
        ? 'Swap fait dans l’espace de la société : elle l’a appliqué et ne l’annule pas. Changez le colis chez elle si besoin.'
        : 'Swap fait chez la société par API : elle l’a appliqué et ne l’annule pas. Changez le colis chez elle si besoin.',
    );
  return withActionLock(ctx.db, `swap:${fromId}`, me, 'Un swap est déjà en cours pour ce colis', async () => {
    const res = await ctx.db.tx(async (tx) => {
      const A = (await tx.query('SELECT * FROM orders WHERE id = $1 FOR UPDATE', [fromId]))[0];
      const B = (await tx.query('SELECT * FROM orders WHERE id = $1 FOR UPDATE', [toId]))[0];
      if (!A || !B) throw notFound('Commande introuvable');
      if (A.sub_status !== 'annule_swappe' || A.follow_status !== 'cancelled') throw bad(`${A.ref} n’est plus « Annulé · swappé » : rien à annuler`);
      const tracking = got?.tracking ?? null;
      if (!B.tracking || (tracking && B.tracking !== tracking)) throw bad(`${B.ref} n’a plus le colis de ${A.ref} : rien à annuler`);
      if (B.cashed) throw bad(`${B.ref} est déjà encaissée : le swap ne peut plus être annulé`);
      if (['delivered', 'returned', 'exchanged', 'lost'].includes(B.follow_status ?? '')) throw bad(`${B.ref} est déjà « ${B.follow_status} » : le swap ne peut plus être annulé`);
      // the swap's own step on A (« Annulé · swappé »): where A was before it
      const back = (await tx.query(`SELECT from_value FROM order_events WHERE order_id = $1 AND kind = 'follow_status' AND to_value = 'cancelled' AND (data->>'swap_to')::bigint = $2 ORDER BY at DESC, id DESC LIMIT 1`, [A.id, B.id]))[0];
      const aWas = String(back?.from_value || 'returning');
      const prev = got?.prev ?? null;
      // the parcel and its number back on A (where B kept them), A as it was before the swap; the company's next status follows
      await tx.query(
        `UPDATE orders SET company_id=$2, tracking=$3, ext_id=$4, label_url=$5, ext_status=$6, ext_status_at=$7, follow_status=$8, sub_status=NULL,
           updated_at=now(), version=version+1 WHERE id=$1`,
        [A.id, B.company_id, B.tracking, B.ext_id, B.label_url, B.ext_status, B.ext_status_at, aWas],
      );
      // B back at the depot, to be prepared again with its own products (its stock never left: the parcel was A's), with
      // its own suivi agent again; a swap made before 25 Nov 2026 had its fee in B's cost: taken off. Its own warehouse
      // too (the swap gave it A's): its pieces leave from there when it ships (C-03c-fix2; a swap saved without it: kept)
      const fagentBack = prev && 'fagent' in prev;
      const whBack = prev && 'warehouse' in prev;
      await tx.query(
        `UPDATE orders SET follow_status='to_prepare', sub_status=NULL, tracking=NULL, ext_id=NULL, label_url=NULL, ext_status=NULL, ext_status_at=NULL, ext_swap_ok=NULL, taken_at=NULL,
           shipped_at=NULL, prepared_at=$2::timestamptz, company_id=COALESCE($3, company_id), delivery_cost=$4, livreur_id=$5,
           follow_agent_id=CASE WHEN $6 THEN $7::bigint ELSE follow_agent_id END, warehouse_id=CASE WHEN $8 THEN $9::bigint ELSE warehouse_id END,
           updated_at=now(), version=version+1 WHERE id=$1`,
        [B.id, prev && prev.follow === 'prepared' ? prev.prepared : null, prev ? prev.company : null, prev ? num(prev.cost) : Math.max(0, num(B.delivery_cost) - (got?.fee_on === 'from' ? 0 : num(got?.swap_fee))), prev ? prev.livreur : null, fagentBack, fagentBack ? numOrNull(prev.fagent) : null,
         whBack, whBack ? numOrNull(prev.warehouse) : null],
      );
      await addEvent(tx, num(A.id), me, 'follow_status', 'cancelled', aWas, `Swap annulé : le colis ${B.tracking} revient à ${A.ref}`, { unswap: num(B.id) });
      await addEvent(tx, num(B.id), me, 'follow_status', B.follow_status, 'to_prepare', `Swap annulé : le colis de ${A.ref} n’est plus pour cette commande — à préparer avec son propre colis`, { unswap: num(A.id) });
      return { from: await getOrder(ctx, num(A.id), tx, swapAccess(ctx)), to: await getOrder(ctx, num(B.id), tx, swapAccess(ctx)) };
    });
    ctx.emit({ type: 'orders' });
    return res;
  });
}

/** For a swapped parcel: the order that received it. */
async function swapTarget(ctx: Ctx, fromId: number) {
  const from = await getOrder(ctx, fromId);
  const ev = (
    await ctx.db.query(`SELECT data FROM order_events WHERE order_id = $1 AND kind = 'follow_status' AND data IS NOT NULL ORDER BY at DESC, id DESC LIMIT 20`, [fromId])
  ).find((e: any) => {
    const d = typeof e.data === 'string' ? JSON.parse(e.data) : e.data;
    return d?.swap_to;
  });
  if (!ev) throw notFound(`${from.ref} : commande qui a reçu le colis introuvable`);
  const d = typeof ev.data === 'string' ? JSON.parse(ev.data) : ev.data;
  const to = await getOrder(ctx, num(d.swap_to), ctx.db, swapAccess(ctx));
  const kind = to.companyId ? (await ctx.db.query('SELECT kind FROM delivery_companies WHERE id=$1', [to.companyId]))[0]?.kind ?? null : null;
  // the company's swap fee, kept on the receiving order's own step
  const got = (await ctx.db.query(`SELECT data FROM order_events WHERE order_id = $1 AND kind = 'follow_status' AND data IS NOT NULL ORDER BY at DESC, id DESC LIMIT 40`, [to.id]))
    .map((e: any) => (typeof e.data === 'string' ? JSON.parse(e.data) : e.data) ?? {})
    .find((x: any) => num(x.swap_from) === fromId);
  return { from, to, oldTracking: (d.tracking as string | null) ?? to.tracking, oldTotal: from.total, companyKind: kind as string | null, viaApi: !!d.via_api, swapFee: num(got?.swap_fee) };
}

// ---------------------------------------------------------------- claims
/**
 * Where a claim stands: the company has 48 h to answer after each message; no answer → « À relancer » (a task for
 * the agent who opened it); still no answer after 2 relances → « Manager » (red); an answer → the agent decides;
 * « Résolue » or « Perdue » ends it.
 */
export type ClaimStage = 'wait' | 'answered' | 'relancer' | 'manager' | 'done';
export const CLAIM_WAIT_H = 48;
export const CLAIM_PUSHES = 2;

export interface Claim {
  stage: ClaimStage;
  /** relances sent (by WhatsApp / e-mail / phone, or through the API) */
  pushes: number;
  /** when the company should have answered the last message */
  dueAt: string;
  id: number;
  ref: string;
  orderId: number | null;
  orderRef: string | null;
  tracking: string | null;
  customerName: string | null;
  phone: string | null;
  companyId: number | null;
  companyName: string | null;
  livreurId: number | null;
  livreurName: string | null;
  livreurPhone: string | null;
  reason: string;
  details: string;
  message: string;
  channel: string;
  status: (typeof CLAIM_STATUSES)[number];
  notes: { at: string; userId: number | null; userName?: string | null; text: string; status?: string | null }[];
  createdBy: number | null;
  createdByName: string | null;
  createdAt: string;
  updatedAt: string;
  sentAt: string | null;
  resolvedAt: string | null;
  /** created at the courier through its API (ZR): its id, number, last state, last answer, last refusal */
  extId: string | null;
  extRef: string | null;
  extStatus: string | null;
  extAnswer: string | null;
  extError: string | null;
  /** the courier takes réclamations through its API */
  viaApi: boolean;
  /** no réclamation API, but the courier takes notes on a parcel (EcoTrack, NOEST, Zimou): the réclamation goes there as a note */
  noteApi: boolean;
  /** only in the answer of the call that made the réclamation: its note went to the courier, or the courier's refusal */
  noteSent?: boolean;
  noteError?: string | null;
  /** 'courier': made in the courier's own app (ZR) and brought into Pilotix; 'pilotix': made here */
  origin: 'pilotix' | 'courier';
  /** the courier's category it is in, in the courier's words (ZR: « Relancer un colis ») */
  extCategory: string | null;
  /** the courier's work on it is over (solved or refused): one closed here while still open there says so */
  extClosed: boolean;
  /** the agent who follows the parcel: a réclamation made in the courier's app is his to follow */
  followAgentId: number | null;
  /** made by the « Relivrer » button (its details are the motif chosen there), not by hand */
  byRelivrer: boolean;
  /** another réclamation here follows the same one at the courier (joinOpenClaim): deleting this one leaves it there */
  sharedRef?: string | null;
}

/** A line of a réclamation's history. `ext`: a message of the courier's conversation (its team's answers, or the shop's
 *  own messages: sent from Pilotix or written in the courier's app), kept once by the courier's id for it. */
interface ClaimNote {
  at: string;
  userId: number | null;
  text: string;
  status?: string | null;
  ext?: { id: string | null; by?: string | null; byId?: string | null; mine: boolean };
}

const claimRef = (n: number) => `REC-${String(n).padStart(4, '0')}`;
/** A courier with no réclamation API that takes notes on a parcel (EcoTrack, NOEST, Zimou): réclamations go there as notes. */
const takesClaimNotes = (kind: unknown) => {
  const k = KINDS[kind as CourierKind];
  return !!k?.note && !k.claims;
};
// `by_relivrer`: made by the « Relivrer » button (its note marked `relivrer`, since 1 Dec 2026 when the réclamation goes
// first; before, suivi.resolve sent it in the same moment as its « Résolu » motif): marked « Relivrer » in the lists,
// apart from the ones made by hand (the owner, 30 Nov 2026: « I can see only réclamations made not by the Relivrer
// button »)
const CLAIM_SELECT = `SELECT c.*, o.ref AS order_ref, o.tracking, o.customer_name, o.phone, o.follow_agent_id, co.name AS company_name, co.kind AS company_kind, lv.name AS livreur_name, lv.phone AS livreur_phone, cb.name AS created_by_name,
    (c.reason = 'relivrer' AND (c.notes @> '[{"relivrer": true}]'::jsonb OR EXISTS (SELECT 1 FROM order_events re WHERE re.order_id = c.order_id AND re.kind = 'suivi_motif' AND re.from_value = 'resolved'
       AND re.at BETWEEN c.created_at - interval '10 seconds' AND c.created_at + interval '10 seconds'))) AS by_relivrer,
    (SELECT min(s.id) FROM claims s WHERE c.ext_id IS NOT NULL AND s.company_id = c.company_id AND s.ext_id = c.ext_id AND s.id <> c.id) AS shared_id
  FROM claims c LEFT JOIN orders o ON o.id = c.order_id LEFT JOIN delivery_companies co ON co.id = c.company_id
  LEFT JOIN profiles lv ON lv.id = c.livreur_id LEFT JOIN profiles cb ON cb.id = c.created_by`;

function toClaim(r: any, now = Date.now()): Claim {
  const notes: ClaimNote[] = typeof r.notes === 'string' ? JSON.parse(r.notes) : r.notes ?? [];
  // our follow-ups: relances from Pilotix, and the shop's own messages written in the courier's app
  const relances = notes.filter((n) => /^Relance/.test(n.text ?? '') || n.ext?.mine);
  const time = (n: ClaimNote) => Date.parse(n.at);
  const last = Math.max(Date.parse(iso(r.sent_at ?? r.created_at)), ...relances.map(time).filter((x) => !Number.isNaN(x)));
  const due = last + CLAIM_WAIT_H * 3_600_000;
  const done = r.status === 'resolved' || r.status === 'lost';
  // the courier answered when its team wrote after our last message (never our own messages read back from it); a
  // réclamation whose conversation was not read yet keeps the courier's last answer as before
  const theirs = notes.filter((n) => n.ext && !n.ext.mine).map(time).filter((x) => !Number.isNaN(x));
  const answered = theirs.length ? Math.max(...theirs) > last : !notes.some((n) => n.ext) && !!(r.ext_answer && String(r.ext_answer).trim());
  const stage: ClaimStage = done ? 'done' : answered ? 'answered' : now < due ? 'wait' : relances.length >= CLAIM_PUSHES ? 'manager' : 'relancer';
  return {
    stage,
    pushes: relances.length,
    dueAt: new Date(due).toISOString(),
    id: num(r.id),
    ref: claimRef(num(r.id)),
    orderId: numOrNull(r.order_id),
    orderRef: r.order_ref ?? null,
    tracking: r.tracking ?? null,
    customerName: r.customer_name ?? null,
    phone: r.phone ?? null,
    companyId: numOrNull(r.company_id),
    companyName: r.company_name ?? null,
    livreurId: numOrNull(r.livreur_id),
    livreurName: r.livreur_name ?? null,
    livreurPhone: r.livreur_phone ?? null,
    reason: r.reason,
    details: r.details ?? '',
    message: r.message,
    channel: r.channel,
    status: r.status,
    notes,
    createdBy: numOrNull(r.created_by),
    createdByName: r.created_by_name ?? null,
    createdAt: iso(r.created_at),
    updatedAt: iso(r.updated_at ?? r.created_at),
    sentAt: isoOrNull(r.sent_at),
    resolvedAt: isoOrNull(r.resolved_at),
    extId: r.ext_id ?? null,
    extRef: r.ext_ref ?? null,
    extStatus: r.ext_status ?? null,
    extAnswer: r.ext_answer ?? null,
    extError: r.ext_error ?? null,
    viaApi: r.livreur_id == null && !!KINDS[r.company_kind as CourierKind]?.claims,
    noteApi: r.livreur_id == null && takesClaimNotes(r.company_kind),
    origin: r.ext_origin === 'courier' ? 'courier' : 'pilotix',
    extCategory: r.ext_category ?? null,
    extClosed: !!r.ext_closed,
    followAgentId: numOrNull(r.follow_agent_id),
    byRelivrer: !!r.by_relivrer,
    sharedRef: r.shared_id != null ? claimRef(num(r.shared_id)) : null,
  };
}

// ---------------------------------------------------------------- claims through the courier API (ZR)
const REASON_FR: Record<string, string> = {
  relivrer: 'Relivrer le colis', late: 'Retard de livraison', nocall: 'Le livreur n’a pas appelé le client', fakedeliv: 'Faux statut « livré »',
  fakeret: 'Faux statut « retour »', delivpaid: 'Colis livré et payé', address: 'Changement d’adresse', damaged: 'Colis endommagé', lost: 'Colis perdu', money: 'Problème de versement',
  noreturn: 'Retour non reçu', other: 'Autre',
};

/** ZR's own 12 categories (read in its app, 25 Nov 2026), for the demo. */
const DEMO_CATS: ClaimCategory[] = [
  { id: 'demo-acc-commande', name: 'Accélération de la commande' },
  { id: 'demo-acc-encaissement', name: 'Accélération d’encaissement' },
  { id: 'demo-annulation', name: 'Annulation de la commande' },
  { id: 'demo-autre', name: 'Autre' },
  { id: 'demo-endommage', name: 'Colis endommagé' },
  { id: 'demo-perdu', name: 'Colis perdu' },
  { id: 'demo-retour', name: 'Demande de retour' },
  { id: 'demo-information', name: 'Demande d’information' },
  { id: 'demo-situations', name: 'Mise à jour des situations' },
  { id: 'demo-relancer', name: 'Relancer un colis' },
  { id: 'demo-reporter', name: 'Reporter un colis' },
  { id: 'demo-retard', name: 'Retard de livraison' },
];
/** The demo's ZR category for each of our reasons (as ZR's API chooses it when nobody picks one). */
const DEMO_CAT_OF: Record<string, string> = {
  relivrer: 'demo-relancer', late: 'demo-retard', nocall: 'demo-relancer', fakedeliv: 'demo-situations', fakeret: 'demo-situations', delivpaid: 'demo-situations',
  address: 'demo-autre', damaged: 'demo-endommage', lost: 'demo-perdu', money: 'demo-acc-encaissement', noreturn: 'demo-retour', other: 'demo-autre',
};

/**
 * The company refused a « Relivrer » (its API said no, or it closed the réclamation as refused): the parcel, back on the
 * road after its treatment, is an alert again — Nouvelles alertes, its calls from zero — saying « <company> : Relance
 * refusée » (the owner's choice, 25 Nov 2026). A parcel delivered, coming back or already an alert is left as it is.
 */
async function relanceRefused(ctx: Ctx, orderId: number | null, why: string | null): Promise<boolean> {
  if (!orderId) return false;
  const o = (await ctx.db.query(`SELECT o.follow_status, o.sub_status, co.name FROM orders o LEFT JOIN delivery_companies co ON co.id = o.company_id WHERE o.id = $1`, [orderId]))[0];
  if (!o || o.sub_status !== 'alert_traitee' || !['out_for_delivery', 'shipped', 'failed'].includes(o.follow_status)) return false;
  const company = (o.name as string | null) ?? 'La société';
  const note = `${company} : Relance refusée${why?.trim() ? ` — ${why.trim()}` : ''}`.slice(0, 300);
  // the company's answer, not a person's choice: written as its news (whoever's action brought it)
  const sys: Ctx = { ...ctx, session: { ...ctx.session, roles: [...ctx.session.roles, 'admin'], isAdmin: true } };
  await setFollow(sys, FollowInput.parse({ ids: [orderId], status: 'alert', subStatus: null, note }), { system: true, courier: true, by: company, expect: new Map([[orderId, o.follow_status]]) });
  ctx.emit({ type: 'order', id: orderId });
  return true;
}

/** The courier's answer when the parcel already has a réclamation open there (ZR: « The parcel with the identifier …
 *  has already an open claim »; its words in French too, should it answer in French). Any other answer is a refusal. */
export const OPEN_CLAIM = /\balready (?:has |have )?an open claim\b|d[ée]j[àa] une r[ée]clamation ouverte/i;

/**
 * The courier refused a new réclamation because the parcel already has one open there (ZR: one at a time). That one is
 * found at the courier, `text` goes into it as a message (a relance), and `cur` follows it: `cur` keeps its own reason,
 * author and part (« Relivrer », a driver's fault, Dépôt…), so the parcel, the customer's trust and the lists stay
 * right. Another réclamation here may follow the same one at the courier (the one it was made with): both are kept,
 * never merged — the reviewer, 1 Dec 2026, on a merge that lost them. One deleted here while the courier kept it
 * (before 1 Dec 2026) is followed again. null: not found open there, or the message did not go — the refusal stays.
 */
async function joinOpenClaim(ctx: Ctx, cur: Claim, item: TrackItem, text: string, by: number | null = ctx.session.profile.id): Promise<Claim | null> {
  if (!ctx.server || !cur.companyId) return null;
  let open: ClaimFound | null = null;
  let msgId: string | null = null;
  try {
    open = (await ctx.server.courier('claimOpen', { companyId: cur.companyId, item }, ctx)) as ClaimFound | null;
    if (!open?.extId || open.closed) return null;
    // the courier's id for the message: read back with its conversation, it is the shop's own (never its answer)
    msgId = ((await ctx.server.courier('claimComment', { companyId: cur.companyId, extId: open.extId, text }, ctx)) as { extId?: string | null } | null)?.extId ?? null;
  } catch {
    return null;
  }
  const me = by;
  const nowIso = new Date(ctx.now()).toISOString();
  const name = cur.companyName ?? 'La société';
  // its number when it is one of this order's (never another order's: after a swap the parcel had another customer)
  const other = (await ctx.db.query('SELECT id FROM claims WHERE company_id = $1 AND ext_id = $2 AND id <> $3 AND order_id IS NOT DISTINCT FROM $4 ORDER BY id LIMIT 1', [cur.companyId, open.extId, cur.id, cur.orderId]))[0];
  const already = `${name} a déjà une réclamation ouverte sur ce colis${other ? ` (${claimRef(num(other.id))})` : open.category ? ` (${open.category})` : ''}`;
  const notes: ClaimNote[] = [
    ...cur.notes,
    { at: nowIso, userId: null, text: `${already} : le message y est ajouté, celle-ci la suit`, status: null },
    { at: nowIso, userId: me, text: `Relance envoyée à ${name} (API) : ${text}`.slice(0, 1000), status: null, ext: { id: msgId, mine: true } },
  ];
  await ctx.db.query(
    `UPDATE claims SET notes = $2, ext_id = $3, ext_ref = $4, ext_status = $5, ext_category = COALESCE($6, ext_category), ext_error = NULL, ext_closed = false,
       channel = 'api', sent_at = COALESCE(sent_at, $7::timestamptz), updated_at = $7::timestamptz WHERE id = $1`,
    [cur.id, JSON.stringify(notes), open.extId, open.extRef ?? item.tracking, open.status || null, open.category, nowIso],
  );
  // deleted here before while the courier kept it: followed again
  const key = `${cur.companyId}:${open.extId}`;
  const gone: string[] = (await readJson(ctx.db, GONE_KEY)) ?? [];
  if (gone.includes(key)) await writeJson(ctx.db, GONE_KEY, gone.filter((x) => x !== key));
  if (cur.orderId) await addEvent(ctx.db, cur.orderId, me, 'note', null, 'event', `Réclamation ${cur.ref} : ${already}, le message y est ajouté (API)`.slice(0, 300));
  ctx.emit({ type: 'order', id: cur.orderId ?? undefined });
  return getClaim(ctx.db, cur.id);
}

/** Sends a saved claim to the courier's API. Never throws: a refusal is kept on the claim (ext_error) and in its history. */
/** (`by`: who sends it — the person in the session by default) */
async function pushClaim(ctx: Ctx, cid: number, categoryId: string | null, by: number | null = ctx.session.profile.id): Promise<Claim> {
  const cur = await getClaim(ctx.db, cid);
  if (!cur.viaApi || !cur.companyId) throw bad(`${cur.ref} : cette société ne prend pas les réclamations par API`);
  if (cur.extId) return cur;
  const o = (await ctx.db.query('SELECT id, tracking, ext_id FROM orders WHERE id = $1', [cur.orderId]))[0];
  if (!o?.tracking) throw bad(`${cur.ref} : la commande n’a pas de numéro de suivi`);
  const me = by;
  const nowIso = new Date(ctx.now()).toISOString();
  const reasonText = REASON_FR[cur.reason] ?? cur.reason;
  // only what the agent wrote (else the problem): the company already has the parcel, its customer and its products (the
  // owner, 2 Dec 2026: « JUSTE DESCRIPTION ZR ALREADY HAS THE INFO FOR THE PRODUCT AND EVERYTHING »)
  const description = cur.details.trim() || reasonText;
  let sent: ClaimSent | null = null;
  let error: string | null = null;
  // the company is known to be down (S-14a, breaker.ts): it was not asked, so it refused nothing
  let notAsked = false;
  try {
    if (!ctx.server) {
      const cat = DEMO_CATS.find((x) => x.id === (categoryId ?? DEMO_CAT_OF[cur.reason] ?? 'demo-autre'));
      sent = { extId: `demo-${cid}`, extRef: o.tracking, status: 'En attente de traitement', category: cat?.name ?? null };
    }
    else
      sent = (await ctx.server.courier('claim', { companyId: cur.companyId, claim: { ref: cur.ref, item: { id: num(o.id), tracking: o.tracking, extId: o.ext_id ?? null }, reason: cur.reason, reasonText, categoryId, description } }, ctx)) as ClaimSent;
  } catch (e: any) {
    error = String(e?.message ?? 'Erreur').slice(0, 300);
    notAsked = !!e?.notAsked;
    // its last answer was « already an open claim »: kept as it is, so the double check (healOpenClaims) finds it again
    if (notAsked && OPEN_CLAIM.test(cur.extError ?? '')) throw bad(`${cur.ref} : ${error}`);
  }
  // the courier already has a réclamation open on this parcel (ZR keeps one at a time): never a refusal — the relance
  // is already there (the owner, 1 Dec 2026: « ZR refuse relance cuz we already relance it, so no need to be here »).
  // What was asked goes into that one as a message; not found there (or only a finished one), the parcel still stays
  // on the road, and the message can go another way (WhatsApp) or be sent again from the réclamation
  const openThere = !!error && OPEN_CLAIM.test(error);
  if (openThere) {
    const head = cur.details.trim() && cur.details.trim() !== reasonText ? `${reasonText} : ${cur.details.trim()}` : reasonText;
    const joined = await joinOpenClaim(ctx, cur, { id: num(o.id), tracking: o.tracking, extId: o.ext_id ?? null }, head, by);
    if (joined) return joined;
  }
  const name = cur.companyName ?? 'La société';
  const text = sent
    ? `Envoyée à ${cur.companyName ?? 'la société'} (API)${sent.extRef ? ` · n° ${sent.extRef}` : ''}`
    : openThere
      ? `${name} a déjà une réclamation ouverte sur ce colis (pas retrouvée par l’API, le message n’y est pas) : ${error}`
      : notAsked
        ? `Pas envoyée : ${error}`
        : `${name} refuse : ${error}`;
  const notes = [...cur.notes, { at: nowIso, userId: me, text, status: null }];
  await ctx.db.query(
    `UPDATE claims SET notes = $2, ext_id = $3, ext_ref = $4, ext_status = $5, ext_error = $6, ext_category = COALESCE($8, ext_category),
       channel = CASE WHEN $3::text IS NULL THEN channel ELSE 'api' END,
       sent_at = CASE WHEN $3::text IS NULL THEN sent_at ELSE COALESCE(sent_at, $7::timestamptz) END, updated_at = $7::timestamptz WHERE id = $1`,
    [cid, JSON.stringify(notes), sent?.extId ?? null, sent?.extRef ?? null, sent?.status ?? null, error, nowIso, sent?.category ?? null],
  );
  if (cur.orderId) await addEvent(ctx.db, cur.orderId, me, 'note', null, 'event', `Réclamation ${cur.ref} : ${text}`.slice(0, 300));
  // the company refused « Relivrer » at once: an alert again (never for a réclamation already open there)
  if (error && !openThere && !notAsked && cur.reason === 'relivrer') await relanceRefused(ctx, cur.orderId, error);
  ctx.emit({ type: 'order', id: cur.orderId ?? undefined });
  return getClaim(ctx.db, cid);
}

// ---------------------------------------------------------------- claims as a note (EcoTrack, NOEST, Zimou)
/** EcoTrack and NOEST keep 255 characters of a note (Zimou more): the whole note fits in the smallest. */
export const CLAIM_NOTE_MAX = 255;

/** The note a réclamation sends to the courier: its number, the problem, then the details (cut to fit, never the start). */
export function claimNoteText(ref: string, reason: string, details: string): string {
  const what = REASON_FR[reason] ?? reason;
  const head = `Réclamation ${ref} — ${what}`;
  const d = details.replace(/\s+/g, ' ').trim().replace(/[\s.!?…]+$/, '');
  if (!d || d === what) return head.slice(0, CLAIM_NOTE_MAX);
  const room = CLAIM_NOTE_MAX - head.length - 3;
  if (room < 10) return head.slice(0, CLAIM_NOTE_MAX);
  return `${head} : ${d.length > room ? `${d.slice(0, room - 1).trimEnd()}…` : d}`;
}

/**
 * A courier without a réclamation API that takes notes on a parcel (EcoTrack, NOEST, Zimou): the saved réclamation also
 * goes there as a note on the parcel (owner, 25 Nov 2026: the control room said so, the button did not). Never throws: a
 * refusal is written in the réclamation's history and the message can still go by WhatsApp / e-mail.
 */
async function noteClaim(ctx: Ctx, cid: number): Promise<Claim> {
  const cur = await getClaim(ctx.db, cid);
  if (!cur.noteApi || !cur.companyId || !cur.orderId) return cur;
  const o = (await ctx.db.query('SELECT id, tracking, ext_id FROM orders WHERE id = $1', [cur.orderId]))[0];
  if (!o?.tracking) return cur;
  const me = ctx.session.profile.id;
  const nowIso = new Date(ctx.now()).toISOString();
  const text = claimNoteText(cur.ref, cur.reason, cur.details);
  let error: string | null = null;
  try {
    // the demo has no server: nothing leaves, the note is taken as sent
    if (ctx.server) await ctx.server.courier('note', { companyId: cur.companyId, item: { id: num(o.id), tracking: o.tracking, extId: o.ext_id ?? null }, text }, ctx);
  } catch (e: any) {
    error = String(e?.message ?? 'Erreur').slice(0, 300);
  }
  const name = cur.companyName ?? 'La société';
  const line = error ? `${name} n’a pas pris la note : ${error}` : `Note envoyée à ${name} sur le colis (API) : ${text}`;
  // sent: the 48 h wait for an answer starts now, and the first WhatsApp / e-mail after it is not a relance
  await ctx.db.query(
    `UPDATE claims SET notes = $2, channel = CASE WHEN $3 THEN 'note' ELSE channel END,
       sent_at = CASE WHEN $3 THEN COALESCE(sent_at, $4::timestamptz) ELSE sent_at END, updated_at = $4::timestamptz WHERE id = $1`,
    [cid, JSON.stringify([...cur.notes, { at: nowIso, userId: me, text: line.slice(0, 1000), status: null }]), !error, nowIso],
  );
  await addEvent(ctx.db, cur.orderId, me, 'note', null, 'event', `Réclamation ${cur.ref} : ${line}`.slice(0, 300));
  ctx.emit({ type: 'order', id: cur.orderId });
  return { ...(await getClaim(ctx.db, cid)), noteSent: !error, noteError: error };
}

/** Settings kept for the courier's réclamations: the shop's own account at the courier (per company, learned from the
 *  messages Pilotix sent), the ones deleted here (never brought in again) and where the last look for new ones stopped. */
const MINE_KEY = (companyId: number) => `claims_ext_mine_${companyId}`;
const GONE_KEY = 'claims_ext_gone';
const SEEN_KEY = (companyId: number) => `claims_ext_seen_${companyId}`;
/** each look goes back 2 days before the last one (a réclamation made while the last look was running is not missed) */
const SEEN_MARGIN_MS = 2 * 86_400_000;

async function readJson(db: Db, key: string): Promise<any> {
  const v = (await db.query('SELECT value FROM settings WHERE key = $1', [key]))[0]?.value;
  return typeof v === 'string' ? JSON.parse(v) : v ?? null;
}
async function writeJson(db: Db, key: string, value: unknown) {
  await db.query(`INSERT INTO settings (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`, [key, JSON.stringify(value)]);
}

/** Our reason for a réclamation made in the courier's app, from its category (« Autre » when nothing fits). ZR's own 12,
 *  read in its app on 25 Nov 2026: Accélération de la commande → late, Accélération d'encaissement → money, Colis
 *  endommagé → damaged, Demande de retour → noreturn, Relancer / Reporter un colis → relivrer, Retard de livraison →
 *  late, Colis perdu → lost; Annulation de la commande, Demande d'information, Mise à jour des situations, Autre → other
 *  (its own words stay on the réclamation). */
export function reasonOfCategory(words: string): (typeof CLAIM_REASONS)[number] {
  const w = words.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  const by: [(typeof CLAIM_REASONS)[number], RegExp][] = [
    ['money', /encaissement|paiement|versement|argent|montant/],
    // « Colis perdu »: the Dépôt's (the owner, 30 Nov 2026)
    ['lost', /perdu|egare/],
    ['late', /acceleration de la commande|retard|delai|bloque/],
    ['relivrer', /relancer|reporter|relivr|nouvelle tentative/],
    ['damaged', /endommag|casse|abim/],
    ['noreturn', /demande de retour|retour (non|pas) (recu|rendu)/],
    ['address', /adresse/],
    ['nocall', /appel|injoignable/],
  ];
  return by.find(([, re]) => re.test(w))?.[0] ?? 'other';
}

/** Brings into Pilotix the réclamations made in the courier's own app (ZR), so Pilotix shows the same ones as the courier:
 *  each on its order (found by the parcel's number), its words, the courier's state. Never one deleted here. */
async function importCourierClaims(ctx: Ctx, errors: string[]): Promise<number> {
  const kinds = Object.entries(KINDS).filter(([, k]) => k.claims).map(([kind]) => kind);
  const cos = await ctx.db.query(`SELECT id, name, kind FROM delivery_companies WHERE active AND kind = ANY($1) ORDER BY id`, [kinds]);
  const expanded = !ctx.server && (await ctx.db.query(`SELECT value FROM settings WHERE key = 'demoExpanded'`))[0]?.value === true;
  const gone = new Set<string>(((await readJson(ctx.db, GONE_KEY)) ?? []) as string[]);
  const nowIso = new Date(ctx.now()).toISOString();
  let added = 0;
  for (const co of cos) {
    const companyId = num(co.id);
    const seen = await readJson(ctx.db, SEEN_KEY(companyId));
    const since = seen?.at ? new Date(Date.parse(seen.at) - SEEN_MARGIN_MS).toISOString() : null;
    let found: ClaimFound[] = [];
    if (!ctx.server) {
      if (!expanded) continue;
      // the demo: two of its ZR parcels on the road have a réclamation made in ZR's app (chosen once, then always the same)
      const key = `claims_demo_zr_${companyId}`;
      let ids: number[] = (await readJson(ctx.db, key)) ?? [];
      if (!ids.length) {
        ids = (
          await ctx.db.query(`SELECT id FROM orders WHERE company_id = $1 AND tracking IS NOT NULL AND shipped_at IS NOT NULL AND follow_status IN ('shipped', 'out_for_delivery', 'alert', 'failed') ORDER BY id DESC LIMIT 2`, [companyId])
        ).map((o: any) => num(o.id));
        await writeJson(ctx.db, key, ids);
      }
      const os = await ctx.db.query(`SELECT id, tracking, shipped_at FROM orders WHERE id = ANY($1) AND tracking IS NOT NULL AND shipped_at IS NOT NULL ORDER BY id`, [ids]);
      found = os.map((o: any) => demoClaimFound(num(o.id), String(o.tracking), iso(o.shipped_at), ctx.now()));
    } else
      try {
        found = (await ctx.server.courier('claimList', { companyId, since }, ctx)) as ClaimFound[];
      } catch (e: any) {
        errors.push(String(e?.message ?? 'Erreur'));
        continue;
      }
    const known = new Set<string>(
      (await ctx.db.query('SELECT ext_id FROM claims WHERE company_id = $1 AND ext_id = ANY($2)', [companyId, found.map((f) => f.extId)])).map((r: any) => String(r.ext_id)),
    );
    for (const f of found) {
      if (known.has(f.extId) || gone.has(`${companyId}:${f.extId}`)) continue;
      known.add(f.extId);
      const o = (
        await ctx.db.query(
          `SELECT id FROM orders WHERE company_id = $1 AND ((tracking IS NOT NULL AND tracking = $2) OR (ext_id IS NOT NULL AND ext_id = $3)) ORDER BY id DESC LIMIT 1`,
          [companyId, f.tracking ?? '', f.parcelExtId ?? ''],
        )
      )[0];
      // only a parcel Pilotix knows (owner's choice, 25 Nov 2026): the ones from before Pilotix stay at ZR only
      if (!o) continue;
      const at = f.createdAt && !Number.isNaN(Date.parse(f.createdAt)) ? new Date(f.createdAt).toISOString() : nowIso;
      // ZR's names can end with a space (« Reporter un colis »)
      const category = f.category?.trim() || null;
      const words = category || f.title || '';
      const status = f.closed ? (f.refused ? 'lost' : 'resolved') : 'waiting';
      const notes: ClaimNote[] = [{ at, userId: null, text: `Créée dans l’espace ${co.name}${category ? ` · ${category}` : ''}`, status: null }];
      if (f.closed) notes.push({ at: nowIso, userId: null, text: `Statut ${co.name} : ${f.status} · ${CLAIM_STATUS_FR[status]}`, status });
      const r = (
        await ctx.db.query(
          `INSERT INTO claims (order_id, company_id, livreur_id, reason, details, message, channel, status, created_by, notes, created_at, updated_at, sent_at, resolved_at,
             ext_id, ext_ref, ext_status, ext_origin, ext_category, ext_closed, ext_synced_at)
           VALUES ($1, $2, NULL, $3, $4, $5, 'api', $6, NULL, $7, $8::timestamptz, $9::timestamptz, $8::timestamptz, CASE WHEN $6 = 'resolved' THEN $9::timestamptz END,
             $10, $11, $12, 'courier', $13, $14, $9::timestamptz) RETURNING id`,
          [
            num(o.id),
            companyId,
            reasonOfCategory(words),
            (f.description || f.title || f.category || '').slice(0, 1000),
            (f.description || f.title || '').slice(0, 4000),
            status,
            JSON.stringify(notes),
            at,
            nowIso,
            f.extId,
            f.extRef,
            f.status,
            category,
            f.closed,
          ],
        )
      )[0];
      added++;
      await addEvent(ctx.db, num(o.id), null, 'note', null, 'event', `Réclamation ${claimRef(num(r.id))} créée dans l’espace ${co.name}${category ? ` : ${category}` : ''}`.slice(0, 300));
    }
    await writeJson(ctx.db, SEEN_KEY(companyId), { at: nowIso });
  }
  return added;
}

/** Which messages of the courier's conversations are the shop's own: the ones Pilotix sent (their ids, else their text),
 *  then every message from the same account at the courier (the shop also writes in the courier's app with it). */
function mineOf(list: { notes: ClaimNote[] }[], states: ClaimState[], known: string[]) {
  const ids = new Set<string>();
  const texts = new Set<string>();
  const norm = (t: string) => t.replace(/\s+/g, ' ').trim().toLowerCase();
  for (const r of list)
    for (const n of r.notes) {
      // a message Pilotix sent: « Relance envoyée à ZR (API) : … » (also those sent before their id was kept); one marked
      // ours (`ext.mine`) whoever sent it, even with no person on it (review of 2 Dec 2026), never read back as ZR's answer
      if (!(n.ext?.mine || (n.userId != null && /^Relance/.test(n.text ?? '')))) continue;
      if (n.ext?.id) ids.add(n.ext.id);
      const sent = /\(API\) : ([\s\S]*)$/.exec(n.text ?? '')?.[1];
      if (sent) texts.add(norm(sent));
    }
  const authors = new Set<string>(known);
  for (const st of states) for (const m of st.messages ?? []) if (m.byId && (ids.has(m.id) || texts.has(norm(m.text)))) authors.add(m.byId);
  return { authors, mine: (m: ClaimMessage) => ids.has(m.id) || texts.has(norm(m.text)) || (!!m.byId && authors.has(m.byId)) };
}

/** Reads back from the courier (ZR) its réclamations: the ones made in its own app come in, and each one followed here
 *  gets the courier's state and its whole conversation (its team's answers; the shop's own messages are never taken for
 *  an answer). Closed by the courier: « Résolue », or « Perdue » when it refused. One closed here while the courier still
 *  works on it keeps being read, so it shows that it is still open there. */
async function syncClaims(ctx: Ctx, onlyId?: number) {
  const errors: string[] = [];
  const added = onlyId ? 0 : await importCourierClaims(ctx, errors);
  const rows = await ctx.db.query(
    `SELECT c.id, c.company_id, c.ext_id, c.ext_status, c.ext_answer, c.ext_closed, c.sent_at, c.notes, c.order_id, c.status, c.reason, co.name AS company_name FROM claims c
     LEFT JOIN delivery_companies co ON co.id = c.company_id
     WHERE c.ext_id IS NOT NULL AND (c.status NOT IN ${CLAIM_DONE} OR NOT c.ext_closed) ${onlyId ? 'AND c.id = $1' : ''} ORDER BY c.updated_at LIMIT 200`,
    onlyId ? [onlyId] : [],
  );
  let changed = added;
  let checked = 0;
  const byCompany = new Map<number, any[]>();
  for (const r of rows) {
    r.notes = typeof r.notes === 'string' ? JSON.parse(r.notes) : r.notes ?? [];
    byCompany.set(num(r.company_id), [...(byCompany.get(num(r.company_id)) ?? []), r]);
  }
  const nowIso = new Date(ctx.now()).toISOString();
  const expanded = !ctx.server && (await ctx.db.query(`SELECT value FROM settings WHERE key = 'demoExpanded'`))[0]?.value === true;
  for (const [companyId, list] of byCompany) {
    const name = String(list[0].company_name ?? 'La société');
    let states: ClaimState[] = [];
    if (!ctx.server) states = list.map((r) => expanded ? demoClaimState(r.ext_id, num(r.id), r.sent_at ? iso(r.sent_at) : null, ctx.now()) : { extId: r.ext_id, status: r.ext_status || 'Nouvelle', resolved: false });
    else
      try {
        states = (await ctx.server.courier('claimStates', { companyId, extIds: [...new Set(list.map((r) => String(r.ext_id)))] }, ctx)) as ClaimState[];
      } catch (e: any) {
        errors.push(String(e?.message ?? 'Erreur'));
        continue;
      }
    const knownMine: string[] = (await readJson(ctx.db, MINE_KEY(companyId))) ?? [];
    // the demo: the shop's account at its fake ZR
    if (!ctx.server && expanded && !knownMine.includes('demo-shop')) knownMine.push('demo-shop');
    const { authors, mine } = mineOf(list, states, knownMine);
    if (authors.size !== knownMine.length) await writeJson(ctx.db, MINE_KEY(companyId), [...authors]);
    for (const r of list) {
      const st = states.find((x) => x.extId === r.ext_id);
      if (!st) continue;
      checked++;
      const notes: ClaimNote[] = r.notes;
      const parts: string[] = [];
      // the conversation: each message once, in its own time; ours are kept apart from the courier's answers
      let answer: string | null = null;
      for (const m of st.messages ?? []) {
        const ours = mine(m);
        if (!ours) answer = `${m.by ? `${m.by} : ` : ''}${m.text}`;
        // already in the history: read before, or one Pilotix sent itself (its relance line)
        const had = notes.find((n) => (n.ext?.id && n.ext.id === m.id) || (ours && n.userId != null && !n.ext?.id && /^Relance/.test(n.text ?? '') && n.text.trim().endsWith(m.text.trim())));
        if (had) {
          if (!had.ext?.id) had.ext = { ...(had.ext ?? { mine: true }), id: m.id, mine: true };
          continue;
        }
        notes.push({
          at: m.at && !Number.isNaN(Date.parse(m.at)) ? new Date(m.at).toISOString() : nowIso,
          userId: null,
          text: ours ? `Vous, dans l’espace ${name} : ${m.text}` : `${name}${m.by ? ` (${m.by})` : ''} : ${m.text}`,
          status: null,
          ext: { id: m.id, by: m.by, byId: m.byId, mine: ours },
        });
        parts.push(ours ? 'message de la boutique' : `réponse de ${name}`);
      }
      if (st.messages === undefined) answer = st.answer ?? null;
      const closed = !!(st.closed ?? st.resolved);
      if (st.status && st.status !== r.ext_status) parts.push(`Statut ${name} : ${st.status}`);
      // closed by the courier while still open here: « Résolue », or « Perdue » when it refused
      const open = r.status !== 'resolved' && r.status !== 'lost';
      const status = open && closed ? (st.refused ? 'lost' : 'resolved') : r.status;
      if (!parts.length && status === r.status && closed === !!r.ext_closed && (answer ?? null) === (r.ext_answer ?? null)) {
        await ctx.db.query('UPDATE claims SET ext_synced_at = $2 WHERE id = $1', [r.id, nowIso]);
        continue;
      }
      changed++;
      notes.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
      if (status !== r.status) notes.push({ at: nowIso, userId: null, text: `Fermée par ${name} : ${CLAIM_STATUS_FR[status]}`, status });
      await ctx.db.query(
        `UPDATE claims SET ext_status = $2, ext_answer = $3, status = $4, notes = $5, ext_closed = $7, ext_synced_at = $6::timestamptz, updated_at = $6::timestamptz,
           resolved_at = CASE WHEN $4 = 'resolved' THEN COALESCE(resolved_at, $6::timestamptz) ELSE resolved_at END WHERE id = $1`,
        [r.id, st.status || r.ext_status, answer, status, JSON.stringify(notes), nowIso, closed],
      );
      if (r.order_id && parts.length) await addEvent(ctx.db, num(r.order_id), null, 'note', null, 'event', `Réclamation ${claimRef(num(r.id))} : ${parts.join(' · ')}`.slice(0, 300));
      // a « Relivrer » the company refused: the parcel is an alert again
      if (status === 'lost' && r.status !== 'lost' && r.reason === 'relivrer') await relanceRefused(ctx, numOrNull(r.order_id), answer ?? st.status ?? null);
    }
  }
  if (changed) ctx.emit({ type: 'orders' });
  return { checked, changed, added, errors };
}

async function getClaim(db: Db, cid: number) {
  const r = (await db.query(`${CLAIM_SELECT} WHERE c.id = $1`, [cid]))[0];
  if (!r) throw notFound('Réclamation introuvable');
  return toClaim(r);
}

const ClaimsInput = z.object({
  target: z.enum(['company', 'livreur', 'all']).default('all'),
  status: z.enum([...CLAIM_STATUSES, 'open', 'all', 'todo', 'manager', 'answered']).default('all'),
  orderId: id.optional(),
  /** a team of Utilisateurs › Équipes (the seller's view, the owner, 30 Nov 2026): the réclamations its people made,
   *  or on the parcels they follow */
  teamId: z.string().max(40).optional(),
  /** the part's own réclamations (Suivi, Dépôt, Caisse: the owner, 30 Nov 2026); none = all of them (an order's) */
  space: z.enum(CLAIM_SPACES).optional(),
  page: z.number().int().min(1).default(1),
  pageSize: z.number().int().min(1).max(500).default(100),
});

async function listClaims(ctx: Ctx, f: z.infer<typeof ClaimsInput>): Promise<Page<Claim> & { counts: Record<string, number> }> {
  const w = new Where();
  if (f.target === 'company') w.add('c.livreur_id IS NULL');
  if (f.target === 'livreur') w.add('c.livreur_id IS NOT NULL');
  if (f.orderId) w.add('c.order_id = ?', f.orderId);
  if (f.space) w.add('c.reason = ANY(?)', claimReasonsOf(f.space));
  if (f.teamId) {
    // an unknown team matches nobody (teamMembers)
    const m = await teamMembers(ctx.db, f.teamId);
    w.add('(c.created_by = ANY(?) OR c.order_id IN (SELECT o.id FROM orders o WHERE o.follow_agent_id = ANY(?)))', m, m);
  }
  // an agency's agent: the claims on the agency's orders only
  const own = rowScopeSql(ctx);
  if (own) w.add(`c.order_id IN (SELECT o.id FROM orders o WHERE ${own})`);
  const base = w.sql;
  const cnt = await ctx.db.query(`SELECT c.status AS k, count(*)::int AS n FROM claims c ${base} GROUP BY 1`, w.params);
  const counts: Record<string, number> = { waiting: 0, still_waiting: 0, resolved: 0, lost: 0 };
  for (const r of cnt) counts[r.k] = num(r.n);
  counts.open = counts.waiting + counts.still_waiting;
  counts.all = counts.open + counts.resolved + counts.lost;
  // the stages are worked out from the open claims: « À relancer » (the agent's own), « Manager »
  const me = ctx.session.profile.id;
  const open = (await ctx.db.query(`${CLAIM_SELECT} ${base ? `${base} AND` : 'WHERE'} c.status NOT IN ${CLAIM_DONE} ORDER BY c.created_at`, w.params)).map((r: any) => toClaim(r, ctx.now()));
  // a réclamation made in the courier's app belongs to the agent who follows the parcel
  const mine = (c: Claim) => c.createdBy === me || (c.createdBy == null && c.origin === 'courier' && c.followAgentId === me) || ctx.session.isAdmin;
  counts.todo = open.filter((c) => c.stage === 'relancer' && mine(c)).length;
  counts.answered = open.filter((c) => c.stage === 'answered').length;
  counts.manager = open.filter((c) => c.stage === 'manager').length;
  counts.late = open.filter((c) => c.stage === 'relancer' || c.stage === 'manager').length;
  if (f.status === 'todo' || f.status === 'manager' || f.status === 'answered') {
    const pick = open.filter((c) => (f.status === 'todo' ? c.stage === 'relancer' && mine(c) : c.stage === f.status));
    return { rows: pick.slice((f.page - 1) * f.pageSize, f.page * f.pageSize), total: pick.length, page: f.page, pageSize: f.pageSize, counts };
  }
  if (f.status === 'open') w.add(`c.status NOT IN ${CLAIM_DONE}`);
  else if (f.status !== 'all') w.add('c.status = ?', f.status);
  const total = num((await ctx.db.query(`SELECT count(*)::int AS n FROM claims c ${w.sql}`, w.params))[0]?.n);
  const lim = w.p(f.pageSize);
  const off = w.p((f.page - 1) * f.pageSize);
  const rows = await ctx.db.query(`${CLAIM_SELECT} ${w.sql} ORDER BY c.created_at DESC, c.id DESC LIMIT ${lim} OFFSET ${off}`, w.params);
  return { rows: rows.map((r: any) => toClaim(r, ctx.now())), total, page: f.page, pageSize: f.pageSize, counts };
}

const ClaimCreate = z.object({
  orderId: id,
  reason: z.enum(CLAIM_REASONS),
  details: z.string().max(1000).default(''),
  message: z.string().min(1).max(4000),
  channel: z.enum(['whatsapp', 'email', 'copy', 'phone']).default('whatsapp'),
  /** to our own livreur instead of the company */
  toLivreur: z.boolean().default(false),
  /** courier with a claim API (ZR): send it there right away, in this category (null = chosen from the reason) */
  viaApi: z.boolean().default(true),
  categoryId: z.string().max(100).nullable().optional(),
  /** courier without a claim API that takes notes on a parcel (EcoTrack, NOEST, Zimou): it also goes there as a note */
  note: z.boolean().default(true),
});

const ClaimUpdate = z.object({
  id,
  status: z.enum(CLAIM_STATUSES).optional(),
  note: z.string().max(1000).optional(),
  /** the message was just sent through this channel */
  sentVia: z.enum(['whatsapp', 'email', 'copy', 'phone']).optional(),
  message: z.string().min(1).max(4000).optional(),
});

const CLAIM_STATUS_FR: Record<string, string> = { waiting: 'En attente', still_waiting: 'Toujours en attente', resolved: 'Résolue', lost: 'Perdue' };
const VIA_FR: Record<string, string> = { whatsapp: 'WhatsApp', email: 'e-mail', copy: 'copié', phone: 'téléphone' };

// ---------------------------------------------------------------- procedures
const ListSuivi = z.object({
  tab: z.enum(SUIVI_TABS),
  q: z.string().max(100).optional(),
  // the list's filters: the suivi agent, the product (its variant), the company, the livreur, the wilaya, the period
  followAgentId: ListInput.shape.followAgentId,
  /** the parcels this agency follows (the seller's agency line of « Agent suivi ») */
  followAgencyId: ListInput.shape.followAgencyId,
  /** « Agent manager » (the owner, 9 Dec 2026): the alerts this manager or anyone under him holds */
  followManagerId: z.number().int().positive().optional(),
  productId: ListInput.shape.productId,
  variantId: ListInput.shape.variantId,
  companyId: ListInput.shape.companyId,
  livreurId: ListInput.shape.livreurId,
  wilayaId: ListInput.shape.wilayaId,
  from: z.string().min(10).max(40).optional(),
  to: z.string().min(10).max(40).optional(),
  /** the managers' « Toutes / Non affectées / Affectées » on the alerts: nobody has it yet, or a suivi agent does */
  assigned: z.enum(['free', 'given']).optional(),
  /** « Suivi · Clair »: one counter only (late, soon, ok · call, later, zr · today, yesterday · client, zr; all: none) */
  bucket: z.enum(['late', 'soon', 'ok', 'call', 'later', 'zr', 'reclamation', 'swap', 'client', 'calls', 'swappable', 'nomatch', 'wait', 'all']).optional(),
  page: z.number().int().min(1).default(1),
  pageSize: z.number().int().min(1).max(500).default(300),
});

/** The date « Du / Au » looks at in each list: when the parcel left, last changed, was delivered or came back. */
const SUIVI_DATE: Record<SuiviTab, ListInput['dateField']> = {
  enlivraison: 'shipped_at',
  bloques: 'shipped_at',
  alertes: 'updated_at',
  alertes_new: 'updated_at',
  alertes_encours: 'updated_at',
  erreurs: 'updated_at',
  traites: 'delivered_at',
  livres: 'delivered_at',
  annules: 'back_at',
  swap: 'back_at',
  swapped: 'updated_at',
  resolus: 'delivered_at',
  held: 'updated_at',
};

/** The filters chosen on the list, as orders.list reads them (the tab's own period stays unless a date is chosen). */
function suiviFilters(i: z.infer<typeof ListSuivi>, base: Partial<ListInput>, team?: number[]): Partial<ListInput> {
  const out: Partial<ListInput> = {};
  if (team) out.followManagerTeam = team;
  for (const k of ['followAgentId', 'followAgencyId', 'productId', 'variantId', 'companyId', 'livreurId', 'wilayaId'] as const) if (i[k] !== undefined) (out as any)[k] = i[k];
  if (i.from || i.to) {
    out.dateField = SUIVI_DATE[i.tab];
    out.from = i.from ?? (base.dateField === out.dateField ? base.from : undefined);
    out.to = i.to;
  }
  return out;
}

/** A new claim on an order (one open claim per reason: a second click or the same claim again is refused). */
async function createClaim(ctx: Ctx, i: z.infer<typeof ClaimCreate>): Promise<Claim> {
  const o = await getOrder(ctx, i.orderId);
  const open = (await ctx.db.query(`SELECT id FROM claims WHERE order_id = $1 AND reason = $2 AND status NOT IN ${CLAIM_DONE} LIMIT 1`, [i.orderId, i.reason]))[0];
  if (open) throw bad(`${o.ref} a déjà une réclamation ouverte pour ce motif (${claimRef(num(open.id))})`);
  const me = ctx.session.profile.id;
  let companyId: number | null = null;
  let livreurId: number | null = null;
  if (i.toLivreur) {
    if (!o.livreurId) throw bad(`${o.ref} n’a pas de livreur`);
    livreurId = o.livreurId;
    companyId = o.companyId;
  } else {
    if (!o.companyId) throw bad(`${o.ref} n’est pas chez une société de livraison`);
    const kind = (await ctx.db.query('SELECT kind FROM delivery_companies WHERE id=$1', [o.companyId]))[0]?.kind;
    if (kind === 'own') {
      if (!o.livreurId) throw bad(`${o.ref} est chez nos livreurs : écrivez au livreur`);
      livreurId = o.livreurId;
    }
    companyId = o.companyId;
  }
  const nowIso = new Date(ctx.now()).toISOString();
  const cid = await ctx.db.tx(async (tx) => {
    const r = (
      await tx.query(
        `INSERT INTO claims (order_id, company_id, livreur_id, reason, details, message, channel, status, created_by, notes, created_at, updated_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,'waiting',$8,$9,$10,$10) RETURNING id`,
        [o.id, companyId, livreurId, i.reason, i.details, i.message, i.channel, me, JSON.stringify([{ at: nowIso, userId: me, text: 'Réclamation préparée', status: 'waiting' }]), nowIso],
      )
    )[0];
    const n = num(r.id);
    await addEvent(tx, o.id, me, 'note', null, 'event', `Réclamation ${claimRef(n)} : ${i.details || i.reason}`.slice(0, 300));
    // the driver was at fault (never called, fake return or delivery): this refusal does not count against the customer (once)
    if (DRIVER_CLAIMS.includes(i.reason)) {
      const t = await applyTrust(tx, o.customerId);
      if (t) await addEvent(tx, o.id, null, 'note', null, 'event', t);
    }
    return n;
  });
  ctx.emit({ type: 'order', id: o.id });
  const made = await getClaim(ctx.db, cid);
  if (made.viaApi && i.viaApi && o.tracking) return pushClaim(ctx, cid, i.categoryId ?? null, me);
  if (made.noteApi && i.note && o.tracking) return noteClaim(ctx, cid);
  return made;
}

/**
 * « Relivrer »'s réclamation (the owner, 1 Dec 2026): it reaches the company before the parcel goes back on the road. A
 * relance still open for the parcel is used again, never a second one: refused before or never sent, it goes again with
 * today's motif; already at the company (an alert again since), a relance on it there. A company with a réclamation API
 * that does not take it: an error (the alert stays); the others get the note on their parcel and/or the message to send.
 */
export async function relanceClaim(ctx: Ctx, cur: Order, what: string, note: string): Promise<Claim> {
  const own = (await ctx.db.query('SELECT kind FROM delivery_companies WHERE id = $1', [cur.companyId]))[0]?.kind === 'own';
  const shop = (await getSetting(ctx.db, 'shop')).name;
  const details = `${what}${note ? ` — ${note}` : ''}`.slice(0, 1000);
  const message = `Bonjour, merci de relivrer le colis ${cur.tracking ?? cur.ref} — ${cur.customerName} ${cur.phone}${cur.commune ? `, ${cur.commune}` : ''} : ${what}${note ? ` (${note})` : ''}. ${shop}`;
  const open = (await ctx.db.query(`SELECT id FROM claims WHERE order_id = $1 AND reason = 'relivrer' AND status NOT IN ${CLAIM_DONE} ORDER BY id DESC LIMIT 1`, [cur.id]))[0];
  let c: Claim;
  if (!open) c = await createClaim(ctx, ClaimCreate.parse({ orderId: cur.id, reason: 'relivrer', details, message, toLivreur: own && !!cur.livreurId, viaApi: true }));
  else {
    const was = await getClaim(ctx.db, num(open.id));
    // already at the company (its API): the description only goes into it (the owner, 2 Dec 2026: « JUSTE DESCRIPTION »)
    if (was.extId) c = await remindClaim(ctx, was.id, details);
    else {
      await ctx.db.query('UPDATE claims SET details = $2, message = $3, updated_at = now() WHERE id = $1', [was.id, details, message]);
      c = was.viaApi && cur.tracking ? await pushClaim(ctx, was.id, null) : was.noteApi && cur.tracking ? await noteClaim(ctx, was.id) : await getClaim(ctx.db, was.id);
    }
  }
  // (« already an open claim » there is no refusal: the relance is already at the company — the owner, 1 Dec 2026)
  if (c.viaApi && cur.tracking && !c.extId && !OPEN_CLAIM.test(c.extError ?? '')) throw bad(`${c.companyName ?? 'La société'} n’a pas pris la réclamation${c.extError ? ` : ${c.extError}` : ''}. Le colis reste en alerte.`);
  // marked « Relivrer » for the lists (CLAIM_SELECT › by_relivrer) on its first line, its history unchanged: it may have
  // been made at an earlier try, or its company may have been slow to answer
  await ctx.db.query(`UPDATE claims SET notes = jsonb_set(notes, '{0,relivrer}', 'true'::jsonb) WHERE id = $1 AND jsonb_array_length(notes) > 0`, [c.id]);
  return getClaim(ctx.db, c.id);
}

/** A relance on a claim the company has (its API): the text goes there as a comment, the claim waits again. */
async function remindClaim(ctx: Ctx, id: number, textIn: string): Promise<Claim> {
  const cur = await getClaim(ctx.db, id);
  if (!cur.extId || !cur.companyId) throw bad(`${cur.ref} n’a pas été créée chez la société par l’API`);
  // ZR's id for the message: read back with the conversation, it is known as the shop's own (never as ZR's answer)
  const sent = ctx.server ? ((await ctx.server.courier('claimComment', { companyId: cur.companyId, extId: cur.extId, text: textIn }, ctx)) as { extId?: string | null } | null) : null;
  const me = ctx.session.profile.id;
  const nowIso = new Date(ctx.now()).toISOString();
  const status = cur.status === 'waiting' ? 'still_waiting' : cur.status;
  const text = `Relance envoyée à ${cur.companyName ?? 'la société'} (API) : ${textIn}`.slice(0, 1000);
  await ctx.db.query(`UPDATE claims SET notes = $2, status = $3, updated_at = $4::timestamptz WHERE id = $1`, [id, JSON.stringify([...cur.notes, { at: nowIso, userId: me, text, status: status !== cur.status ? status : null, ext: { id: sent?.extId ?? null, mine: true } }]), status, nowIso]);
  if (cur.orderId) await addEvent(ctx.db, cur.orderId, me, 'note', null, 'event', `Réclamation ${cur.ref} : ${text}`.slice(0, 300));
  ctx.emit({ type: 'order', id: cur.orderId ?? undefined });
  return getClaim(ctx.db, id);
}

/**
 * « Relivrer »'s motifs (the owner, 1 Dec 2026: « add livreur impoli, livreur annuler, livreur n'appelle pas to motif »;
 * « Adresse corrigée », « Téléphone corrigé », « Livraison au bureau » leave it: « Modifier » sends those changes to the
 * company itself) — for every shop, those that saved their own list too: the driver's three are added when missing (before
 * « Autre »), the three moved ones are taken out. Their past lines keep their own words (order_events' note).
 */
export const DRIVER_MOTIFS: readonly SuiviMotif[] = [
  { key: 'driver_rude', fr: 'Livreur impoli', ar: 'عامل التوصيل غير مهذب', on: true },
  { key: 'driver_cancelled', fr: 'Livreur a annulé', ar: 'عامل التوصيل ألغى الطلب', on: true },
  { key: 'driver_no_call', fr: 'Livreur n’appelle pas', ar: 'عامل التوصيل لا يتصل', on: true },
];
export const MOVED_TO_MODIFY: readonly string[] = ['address', 'phone', 'desk'];
export async function suiviMotifsOf(db: Db): Promise<{ resolved: SuiviMotif[]; lost: SuiviMotif[] }> {
  const m = await getSetting(db, 'suiviMotifs');
  const kept = m.resolved.filter((x) => !MOVED_TO_MODIFY.includes(x.key));
  const missing = DRIVER_MOTIFS.filter((d) => !kept.some((x) => x.key === d.key)).map((d) => ({ ...d }));
  const at = kept.findIndex((x) => x.key === 'other');
  const resolved = at < 0 ? [...kept, ...missing] : [...kept.slice(0, at), ...missing, ...kept.slice(at)];
  return { ...m, resolved };
}

const MotifIn = z.object({ key: z.string().regex(/^[a-z0-9_]{1,40}$/), fr: z.string().trim().min(1).max(ADMIN_LIMITS.suiviMotifMax), ar: z.string().trim().max(ADMIN_LIMITS.suiviMotifMax).default(''), on: z.boolean(), client: z.boolean().optional(), date: z.boolean().optional() });
const cleanMotif = (m: z.infer<typeof MotifIn>) => ({ key: m.key, fr: m.fr, ar: m.ar, on: m.on, ...(m.client ? { client: true } : {}), ...(m.date ? { date: true } : {}) });

// ---------------------------------------------------------------- Bloqués
/** On the road (with the company or our livreur), and not an alert: where a parcel can get stuck. */
const ROAD = ['shipped', 'out_for_delivery', 'failed', 'in_exchange'];
/** The last time the parcel moved: a status from the company, a delivery status, or when it left. */
const LAST_MOVE = `GREATEST(o.ext_status_at, o.shipped_at, (SELECT max(e.at) FROM order_events e WHERE e.order_id = o.id AND e.kind = 'follow_status'))`;

export interface StuckInfo {
  /** whole days without news */
  days: number;
  since: string;
  /** what the agent did since it stopped moving (relancé, réclamation, client rappelé), or null */
  handled: string | null;
  /** days before the claim by itself (0: due, null: done or the company has no API) */
  autoClaimIn: number | null;
}

/** The stuck parcels (no new status for the Préférences' days), with how long and what the agent did. */
export async function stuckParcels(ctx: Ctx, ids?: number[], free = false): Promise<Map<number, StuckInfo>> {
  const { days } = (await getPrefs(ctx.db)).suiviStuck;
  const rows = await ctx.db.query(
    `SELECT o.id, ${LAST_MOVE} AS since, co.kind,
       (SELECT e.to_value FROM order_events e WHERE e.order_id = o.id AND e.kind = 'suivi_stuck' AND e.at >= ${LAST_MOVE} ORDER BY e.at DESC LIMIT 1) AS handled,
       EXISTS (SELECT 1 FROM claims c WHERE c.order_id = o.id AND c.status NOT IN ${CLAIM_DONE} AND c.created_at >= ${LAST_MOVE}) AS claimed,
       EXISTS (SELECT 1 FROM claims c WHERE c.order_id = o.id AND c.reason = 'late' AND c.created_at >= ${LAST_MOVE}) AS late_claimed
       FROM orders o LEFT JOIN delivery_companies co ON co.id = o.company_id
      WHERE o.follow_status = ANY($1) AND o.shipped_at IS NOT NULL AND ${LAST_MOVE} < now() - make_interval(days => $2)
        ${ids ? 'AND o.id = ANY($3)' : ''}${andSql(queueSql(ctx, readQueue(ctx), 'o', { free }))}`,
    ids ? [ROAD, days, ids] : [ROAD, days],
  );
  const out = new Map<number, StuckInfo>();
  for (const r of rows) {
    const since = Date.parse(iso(r.since));
    const d = Math.floor((ctx.now() - since) / 86_400_000);
    const api = !!KINDS[r.kind as keyof typeof KINDS]?.claims;
    // (one automatic claim for the time it has been stuck: closed by the agent, it is not made again until it moves)
    out.set(num(r.id), { days: d, since: iso(r.since), handled: r.claimed ? (r.handled ?? 'claim') : (r.handled ?? null), autoClaimIn: !api || r.claimed || r.late_claimed ? null : Math.max(0, days + 2 - d) });
  }
  return out;
}

/**
 * The double check (the owner, 1 Dec 2026, PX1403: « Pilotix should always double check, nothing should stuck — only no
 * action done or ZR refuse it »). A parcel back in Nouvelles alertes only because the company answered « already an
 * open claim » to its « Relivrer » was never refused: the company already has a réclamation open on it. The server's
 * full courier sync (every 30 minutes) finds them and sends that « Relivrer » réclamation again (it now joins the open
 * one). Unless the company really refuses it this time, the parcel goes back on the road as « Relivrer » left it, in
 * the name of the person who pressed it (it stays his « Commandes sauvées »), its history line marked `healed`.
 * Left alone: a new alert from the company since, a person's work on the alert (checked again just before), an alert
 * with no « Relivrer » réclamation or nobody who pressed it, one the company really refused (never sent again: no
 * loop). One that cannot be found open at the company still leaves the alerts (it is open there), saying its message
 * is not in it, as Pilotix's line, never counted « Sauvé » (the relance did not reach the company); the réclamation
 * keeps « à renvoyer ». `healed` / `refused`: the orders' numbers; `errors`: per order.
 */
export async function healOpenClaims(ctx: Ctx): Promise<{ healed: string[]; refused: string[]; errors: string[] }> {
  const out = { healed: [] as string[], refused: [] as string[], errors: [] as string[] };
  if (!ctx.server) return out;
  const rows = await ctx.db.query(
    `SELECT o.id, o.ref, a.at AS alert_at, a.note, co.name AS company
       FROM orders o
       JOIN LATERAL (SELECT e.at, e.note FROM order_events e WHERE e.order_id = o.id AND e.kind = 'follow_status' AND e.to_value = 'alert'
                      ORDER BY e.at DESC, e.id DESC LIMIT 1) a ON true
       LEFT JOIN delivery_companies co ON co.id = o.company_id
      WHERE o.follow_status = 'alert' AND a.note LIKE '%Relance refusée%' AND a.at > $1
        AND NOT EXISTS (SELECT 1 FROM (${actedAtSql('o')}) w WHERE w.at > a.at)
      ORDER BY a.at LIMIT 50`,
    [new Date(ctx.now() - 30 * DAY).toISOString()],
  );
  // a person's work on the alert since it came (looked at again just before it is moved)
  const worked = async (id: number, at: string) =>
    (await ctx.db.query(`SELECT 1 FROM orders o WHERE o.id = $1 AND EXISTS (SELECT 1 FROM (${actedAtSql('o')}) w WHERE w.at > $2)`, [id, at])).length > 0;
  for (const r of rows) {
    if (!OPEN_CLAIM.test(String(r.note ?? ''))) continue;
    const id = num(r.id);
    const ref = String(r.ref);
    const at = iso(r.alert_at);
    try {
      // the same lock as a réclamation made on the order: never two at once (a person's, or a « Synchroniser » meanwhile)
      await withActionLock(ctx.db, `claim:order:${id}`, ctx.session.profile.id, 'Réclamation déjà en cours d’envoi pour cette commande', async () => {
        // its « Relivrer » réclamation (the last one before that alert), still as the company answered it then: one
        // the company really refused since is never sent again
        const c = (await ctx.db.query(`SELECT id, created_by, ext_id, ext_error FROM claims WHERE order_id = $1 AND reason = 'relivrer' AND created_at <= $2 ORDER BY id DESC LIMIT 1`, [id, at]))[0];
        if (!c || (!c.ext_id && !OPEN_CLAIM.test(String(c.ext_error ?? '')))) return;
        // who pressed « Relivrer »: its réclamation's author, else the « Résolu » motif's; nobody: never the admin's
        const who =
          numOrNull(c.created_by) ??
          numOrNull((await ctx.db.query(`SELECT user_id FROM order_events WHERE order_id = $1 AND kind = 'suivi_motif' AND from_value = 'resolved' AND at <= $2 ORDER BY at DESC, id DESC LIMIT 1`, [id, at]))[0]?.user_id);
        if (!who) return;
        const claim = c.ext_id ? await getClaim(ctx.db, num(c.id)) : await pushClaim(ctx, num(c.id), null);
        // the company says no this time, for another reason: a real refusal, the alert stays (its réclamation says why)
        if (claim.extError && !OPEN_CLAIM.test(claim.extError)) {
          out.refused.push(ref);
          return;
        }
        if (await worked(id, at)) return;
        const company = (r.company as string | null) ?? 'La société';
        const note = claim.extId
          ? `Pilotix a revérifié : ${company} a déjà une réclamation ouverte sur ce colis, la relance y est — retour en livraison`
          : `Pilotix a revérifié : ${company} a déjà une réclamation ouverte sur ce colis, mais le message n’y est pas (à renvoyer depuis ${claim.ref}) — retour en livraison`;
        const back = FollowInput.parse({ ids: [id], status: 'out_for_delivery', subStatus: 'alert_traitee', note });
        if (claim.extId) {
          // the relance is at the company: the « Relivrer » of the person who pressed it (his « Commandes sauvées »)
          const as: Ctx = { ...ctx, session: { ...ctx.session, profile: { ...ctx.session.profile, id: who } } };
          await setFollow(as, back, { system: true, expect: new Map([[id, 'alert']]), mark: { healed: true } });
        }
        // its message is not at the company: back on the road as Pilotix's news, nobody's « Relivrer » — « Sauvé » only
        // when the relance really reached the company (the owner, 1 Dec 2026: « yes, as you said »)
        else await setFollow(ctx, back, { system: true, courier: true, by: 'Pilotix', expect: new Map([[id, 'alert']]) });
        const now = (await ctx.db.query('SELECT follow_status, sub_status FROM orders WHERE id = $1', [id]))[0];
        if (now?.follow_status === 'out_for_delivery' && now.sub_status === 'alert_traitee') {
          out.healed.push(ref);
          ctx.emit({ type: 'order', id });
        }
      });
    } catch (e: any) {
      // one order never stops the others (tried again at the next check)
      out.errors.push(`${ref} : ${String(e?.message ?? 'Erreur').slice(0, 200)}`);
    }
  }
  return out;
}

/** Bloqués still without news 2 days after: a claim « en retard » to the company through its API (once). */
export async function stuckAutoClaims(ctx: Ctx) {
  const stuck = await stuckParcels(ctx);
  let made = 0;
  const errors: string[] = [];
  const down = new Set<number>();
  for (const [oid, s] of stuck) {
    if (s.autoClaimIn !== 0) continue;
    try {
      const o = await getOrder(ctx, oid);
      if (!o.tracking || (o.companyId && down.has(o.companyId))) continue;
      const shop = (await getSetting(ctx.db, 'shop')).name;
      const message = `Bonjour, le colis ${o.tracking} (${o.ref}) — ${o.customerName} ${o.phone} n’a plus de nouvelles depuis ${s.days} jours. Merci de nous dire où il en est et de le livrer. ${shop}`;
      const c = await createClaim(ctx, ClaimCreate.parse({ orderId: oid, reason: 'late', details: `Sans nouvelles depuis ${s.days} jours (réclamation automatique)`, message, viaApi: true }));
      made++;
      // a company that does not answer: its other parcels wait for the next sync (made once only, they would never leave)
      if (o.companyId && c.extError && /ne répond pas/.test(c.extError)) down.add(o.companyId);
    } catch (e) {
      errors.push(`${oid}: ${(e as Error).message}`);
    }
  }
  if (made) ctx.emit({ type: 'orders' });
  return { made, errors };
}

/** A parcel another agent took with « Alerte suivante » (15 minutes): he is calling, nobody else acts on it. */
export async function notLockedByOther(ctx: Ctx, oid: number) {
  const r = (await ctx.db.query(
    `SELECT o.ref, p.name FROM orders o JOIN profiles p ON p.id = o.locked_by WHERE o.id = $1 AND o.locked_until > now() AND o.locked_by <> $2 AND o.follow_status = 'alert'`,
    [oid, ctx.session.profile.id],
  ))[0];
  if (r && !ctx.session.isAdmin) throw bad(`${r.ref} : ${r.name} s’en occupe en ce moment`);
}

/** The alerts in this person's reach: nobody acted on it since it came (new), or someone did (in progress); the problems
 *  marked apart (Erreurs) when the shop chose so (« Quand une alerte commence »). Since 30 Nov 2026 the problems are in
 *  new / in progress too (the owner: one Suivi row for everyone, the agency's, no tab « Erreurs »): nothing is hidden;
 *  `errors` only keeps the old address #/suivi/erreurs working. */
async function alertSplit(ctx: Ctx): Promise<{ fresh: number[]; working: number[]; errors: number[] }> {
  // a parcel Suivi › Swap shows is there only (the owner, 1 Dec 2026): out of Nouvelles alertes and Alertes en cours (since
  // 3 Dec 2026 a parcel is in Swap only once the team closed its alert: an alert is never there)
  const swap = new Set(await swappableIds(ctx));
  // …and one « Bloqué » (its « Livré mais annulé » réclamation open) is in Bloqué only (the owner, 2 Dec 2026)
  const held = new Set(await heldIds(ctx));
  const rows = (await ctx.db.query(`SELECT o.id, o.sub_status FROM orders o WHERE o.follow_status = 'alert'${andSql(queueSql(ctx, readQueue(ctx)))}`)).filter((x: any) => !swap.has(num(x.id)) && !held.has(num(x.id)));
  const apart = (await getPrefs(ctx.db)).suiviProblems === 'errors';
  const errors = apart ? rows.filter((x: any) => x.sub_status === SUB_ERREUR).map((x: any) => num(x.id)) : [];
  const ids = rows.map((x: any) => num(x.id));
  const clocks = await alertClocks(ctx.db, ids, ctx.now());
  const fresh = ids.filter((id: number) => (clocks.get(id)?.kind ?? 'call') === 'call');
  return { fresh, working: ids.filter((id: number) => !fresh.includes(id)), errors };
}

// ---------------------------------------------------------------- « Suivi · Clair » (the owner's design 1, 25 Nov 2026)
/** The lists of the alert bar, each with its three counters (they are filters too); 'all' counts the whole list. */
export const CLAIR_TABS = ['alertes_new', 'alertes_encours', 'erreurs', 'resolus', 'swap', 'annules', 'held'] as const;
export type ClairTab = (typeof CLAIR_TABS)[number];
export const SUIVI_BUCKETS: Record<ClairTab, readonly string[]> = {
  alertes_new: ['late', 'soon', 'ok'],
  alertes_encours: ['call', 'later', 'zr'],
  erreurs: ['late', 'soon', 'ok'],
  // « Commandes sauvées »: by réclamation (« Relivrer ») or by swap (the owner, 30 Nov 2026: « put tags on them »)
  resolus: ['reclamation', 'swap', 'all'],
  // Suivi › Swap (the owner, 3 Dec 2026, his choice 1 « Compteurs »): an order waits for it now (« Swappable ») / none
  // yet (« En attente de match ») — the reason (the customer cancelled, or never answered the team's calls) is on the line
  swap: ['swappable', 'nomatch', 'all'],
  annules: ['client', 'zr', 'all'],
  // Bloqué (2 Dec 2026): waiting for the company's answer, more than 48 h without one (to send again)
  held: ['wait', 'late', 'all'],
};
const isClair = (t: string): t is ClairTab => (CLAIR_TABS as readonly string[]).includes(t);

/** What an alert's line says besides the usual (SuiviRowExtra). */
export interface ClairExtra {
  /** the last thing done on the alert (En cours › « Dernier résultat ») */
  last: { key: 'no_answer' | 'busy' | 'called' | 'callback' | 'relivrer' | 'claim' | 'lost'; at: string; note: string | null } | null;
  /** the call back asked with « Rappel », when it is the last thing done */
  callbackAt: string | null;
  /** « Commandes sauvées »: who saved it (« Sauvée par », the one paid) */
  savedBy: string | null;
  /** how: « Relivrer » (its réclamation to deliver again), or a swap — then `swapFrom`, the order whose customer did not
   *  take the parcel */
  savedHow?: 'relivrer' | 'swap' | null;
  swapFrom?: string | null;
  /** Swap: the customer cancelled (« Client annule », someone in Pilotix) or the company did (Annulés) */
  cancelBy: 'client' | 'zr' | null;
  /** Annulés: what was said when the parcel turned back (the company's words, « Refusé par le client »…) */
  backWhy: string | null;
  /** which counter the line is in */
  bucket: string;
  /** at least one call saved in Pilotix since the parcel last became an alert (alertCalls): « Annuler » opens only then
   *  (the owner, 3 Dec 2026) */
  called?: boolean;
  /** Suivi › Swap: the confirmed orders at the depot that could take the parcel (swapMatches) */
  waiting?: number;
  /** Suivi › Swap: the order it goes to (« Swappable »: one order for one parcel); null: none now (« En attente de match ») */
  match?: { id: number; ref: string } | null;
  /** Suivi › Swap: why it can be swapped — the team sent it there (« Envoyer au Swap », its reason in swapNote), the
   *  customer said no, or never answered all the team's calls */
  swapWhy?: 'asked' | 'client' | 'calls';
  swapNote?: string | null;
  /** Suivi › Bloqué: its open « Livré mais annulé » réclamation — its number, when it was sent, the company's state and
   *  last answer, and whether it waits for more than 48 h */
  held?: { id: number; ref: string; sentAt: string | null; status: string | null; answer: string | null; late: boolean } | null;
}

/** « Commandes sauvées » (the owner, 30 Nov 2026 — « Résolu » before): the orders the company delivered after a suivi
 *  agent sent their last alert back on the road with « Relivrer », or after a swap gave them another customer's parcel,
 *  these 30 days. Nobody presses anything here: it fills itself. An alert only worked on (kept « En cours »: calls, a
 *  réclamation) or nobody touched, then delivered, is a plain « Livré » (the owner, 26 Nov 2026: « if it kept on En
 *  cours then delivered, it means he did not solve it »; a réclamation does not count). */
async function savedIds(ctx: Ctx): Promise<number[]> {
  return (
    await ctx.db.query(
      `WITH d AS MATERIALIZED (SELECT o.id FROM orders o WHERE o.follow_status = 'delivered' AND o.delivered_at >= $1),
         m AS MATERIALIZED (SELECT DISTINCT e.order_id FROM order_events e WHERE e.order_id = ANY(ARRAY(SELECT d.id FROM d)) AND ${savedHintSql('e')})
       SELECT o.id FROM orders o WHERE o.id = ANY(ARRAY(SELECT m.order_id FROM m)) AND o.follow_status = 'delivered' AND o.delivered_at >= $1
         AND ${savedSql('o')}${andSql(queueSql(ctx, readQueue(ctx)))}
       ORDER BY o.delivered_at DESC LIMIT 500`,
      [new Date(ctx.now() - 30 * DAY).toISOString()],
    )
  ).map((x: any) => num(x.id));
}

/** The line of each alert: the last thing done, the call back, who saved it, who cancelled, its counter. */
/** `pool` (Swap): the whole list in this person's reach, without the search and the filters — who takes which order is
 *  decided over it, so a line says the same whatever is typed (`rows` when not given). */
async function clairExtras(ctx: Ctx, tab: ClairTab, rows: Order[], ex: Record<number, SuiviRowExtra>, now: number, pool?: Order[]): Promise<Record<number, ClairExtra>> {
  const out: Record<number, ClairExtra> = {};
  if (!rows.length) return out;
  const ids = rows.map((o) => o.id);
  const alertAt = new Map<number, number>();
  for (const r of await ctx.db.query(`SELECT e.order_id, max(e.at) AS at FROM order_events e WHERE e.order_id = ANY($1) AND e.kind = 'follow_status' AND e.to_value = 'alert' GROUP BY 1`, [ids]))
    alertAt.set(num(r.order_id), Date.parse(iso(r.at)));
  // the last thing a person did on it since it became an alert: a call (and how it went), a call back, a treatment
  const lastOf = new Map<number, any>();
  for (const r of await ctx.db.query(
    `SELECT DISTINCT ON (e.order_id) e.order_id, e.kind, e.from_value, e.to_value, e.note, e.data, e.at, p.name AS who
       FROM order_events e LEFT JOIN profiles p ON p.id = e.user_id
      WHERE e.order_id = ANY($1) AND e.user_id IS NOT NULL
        AND (e.kind IN ('call', 'suivi_motif') OR (e.kind = 'sub_status' AND e.to_value = 'alert_traitee') OR (e.kind = 'note' AND e.to_value = 'suivi_rappel'))
      ORDER BY e.order_id, e.at DESC, e.id DESC`,
    [ids],
  ))
    lastOf.set(num(r.order_id), r);
  // Swap: the last turn back of the parcel, made by a person in Pilotix (« Client annule ») or by the company's news
  const backBy = new Map<number, boolean>();
  const backWhy = new Map<number, string>();
  if (tab === 'swap' || tab === 'annules')
    for (const r of await ctx.db.query(
      `SELECT DISTINCT ON (e.order_id) e.order_id, e.user_id, e.note FROM order_events e
        WHERE e.order_id = ANY($1) AND e.kind = 'follow_status' AND e.to_value IN ('returning', 'cancelled') ORDER BY e.order_id, e.at DESC, e.id DESC`,
      [ids],
    )) {
      backBy.set(num(r.order_id), r.user_id != null);
      if (r.note) backWhy.set(num(r.order_id), String(r.note));
    }
  // Commandes sauvées: who saved it (« Relivrer », else the swap), the one paid for it, and how
  const saver = new Map<number, string>();
  const how = new Map<number, { how: 'relivrer' | 'swap'; from: string | null }>();
  if (tab === 'resolus')
    for (const r of await ctx.db.query(
      `SELECT o.id, p.name, ${relivreSql('o')} AS relivre, (SELECT a.ref FROM orders a WHERE a.id = ${swapFromSql('o')}) AS swap_from
         FROM orders o LEFT JOIN profiles p ON p.id = ${saverSql('o')} WHERE o.id = ANY($1)`,
      [ids],
    )) {
      if (r.name) saver.set(num(r.id), String(r.name));
      how.set(num(r.id), r.relivre ? { how: 'relivrer', from: null } : { how: 'swap', from: r.swap_from ? String(r.swap_from) : null });
    }
  const matches = tab === 'swap' ? await swapMatches(ctx, pool ?? rows) : null;
  const saidNo = tab === 'swap' ? await customerSaidNo(ctx, ids) : null;
  const sentSwap = tab === 'swap' ? await sentToSwap(ctx.db, ids) : null;
  // « Annuler » only after a call (the owner, 3 Dec 2026): whether one is saved since the alert
  const calls = await alertCalls(ctx.db, ids);
  const noted = await teamNoted(ctx.db, ids);
  // Bloqué: each parcel's open « Livré mais annulé » réclamation (the newest), late after 48 h without the company's answer
  const heldBy = new Map<number, NonNullable<ClairExtra['held']>>();
  if (tab === 'held')
    for (const r of await ctx.db.query(
      `SELECT DISTINCT ON (c.order_id) c.order_id, c.id, c.created_at, c.sent_at, c.ext_status, c.ext_answer FROM claims c
        WHERE c.order_id = ANY($1) AND c.reason = 'delivpaid' AND c.status NOT IN ${CLAIM_DONE} ORDER BY c.order_id, c.id DESC`,
      [ids],
    )) {
      const from = Date.parse(iso(r.sent_at ?? r.created_at));
      heldBy.set(num(r.order_id), {
        id: num(r.id),
        ref: claimRef(num(r.id)),
        sentAt: r.sent_at ? iso(r.sent_at) : null,
        status: r.ext_status ? String(r.ext_status) : null,
        answer: r.ext_answer ? String(r.ext_answer) : null,
        late: !r.ext_answer && now - from > 48 * 3_600_000,
      });
    }
  for (const o of rows) {
    const x = ex[o.id];
    const since = alertAt.get(o.id) ?? 0;
    const r = lastOf.get(o.id);
    const at = r ? Date.parse(iso(r.at)) : 0;
    let last: ClairExtra['last'] = null;
    let callbackAt: string | null = null;
    if (r && at >= since) {
      const data = typeof r.data === 'string' ? JSON.parse(r.data) : r.data;
      const key: NonNullable<ClairExtra['last']>['key'] =
        r.kind === 'call' ? (r.to_value === 'no_answer' ? 'no_answer' : r.to_value === 'busy' ? 'busy' : 'called') : r.kind === 'note' ? 'callback' : r.kind === 'suivi_motif' && r.from_value === 'lost' ? 'lost' : 'relivrer';
      last = { key, at: iso(r.at), note: r.note ?? null };
      if (key === 'callback' && data?.at) callbackAt = String(data.at);
    }
    // a réclamation sent after the last thing done (and still open): « Réclamation envoyée »
    const c = x?.claim;
    if (c && !['resolved', 'lost'].includes(c.status) && Date.parse(c.createdAt) >= since && (!last || Date.parse(c.createdAt) > Date.parse(last.at)))
      last = { key: 'claim', at: c.createdAt, note: null };
    let bucket = 'all';
    if (tab === 'alertes_new' || tab === 'erreurs') bucket = x?.clock?.state ?? 'ok';
    else if (tab === 'alertes_encours')
      // « Attend ZR »: a réclamation sent and still open (the parcel stays an alert until the company delivers or returns it)
      bucket = last?.key === 'claim' ? 'zr' : callbackAt && Date.parse(callbackAt) > now ? 'later' : 'call';
    else if (tab === 'resolus') bucket = how.get(o.id)?.how === 'swap' ? 'swap' : 'reclamation';
    // Suivi › Swap: an order waits for it now (« Swappable »), or none yet (« En attente de match »)
    else if (tab === 'swap') bucket = matches!.get(o.id)?.match ? 'swappable' : 'nomatch';
    else if (tab === 'held') bucket = heldBy.get(o.id)?.late ? 'late' : 'wait';
    else bucket = backBy.get(o.id) ? 'client' : 'zr';
    out[o.id] = {
      last,
      callbackAt,
      // the person who pressed « Relivrer » (only those alerts are in Résolu), never the agent's name by default
      savedBy: tab === 'resolus' ? (saver.get(o.id) ?? null) : null,
      savedHow: tab === 'resolus' ? (how.get(o.id)?.how ?? null) : null,
      swapFrom: tab === 'resolus' ? (how.get(o.id)?.from ?? null) : null,
      cancelBy: tab === 'swap' || tab === 'annules' ? (backBy.get(o.id) ? 'client' : 'zr') : null,
      backWhy: backWhy.get(o.id) ?? null,
      bucket,
      // « Annuler » opens: a call saved, or a « Note équipe » (the owner, 5 Dec 2026)
      called: (calls.get(o.id) ?? 0) > 0 || noted.has(o.id),
      // Suivi › Swap: its orders, the one it goes to, and why it can be swapped — the customer said no to the team on a
      // call (« Annuler », or « Perdu » for his own reason), or never answered all the team's calls (the owner, 3 Dec
      // 2026: ZR's « Commande annulée » alone, never)
      ...(matches
        ? {
            waiting: matches.get(o.id)?.waiting ?? 0,
            match: matches.get(o.id)?.match ?? null,
            swapWhy: sentSwap!.has(o.id) ? ('asked' as const) : saidNo!.has(o.id) ? ('client' as const) : ('calls' as const),
            swapNote: sentSwap!.get(o.id) ?? null,
          }
        : {}),
      ...(tab === 'held' ? { held: heldBy.get(o.id) ?? null } : {}),
    };
  }
  return out;
}

/** The three counters of a list (with its search and filters): 'all' is the whole list. */
function countBuckets(tab: ClairTab, rows: Order[], cx: Record<number, ClairExtra>): Record<string, number> {
  const out: Record<string, number> = {};
  for (const k of SUIVI_BUCKETS[tab]) out[k] = k === 'all' ? rows.length : rows.filter((o) => cx[o.id]?.bucket === k).length;
  return out;
}

import { deliveryStatsProcs } from './deliveryStats';
import { suiviTabStatsProcs } from './suiviTabStats';

export const suiviProcs = {
  ...deliveryStatsProcs,
  ...suiviTabStatsProcs,
  'suivi.counts': proc([...CALL_TEAM], z.object({}), (ctx) => suiviCounts(ctx)),

  'suivi.list': proc([...CALL_TEAM], ListSuivi, async (ctx, i) => {
    // « Toutes / Non affectées / Affectées » on the alerts (the owner's ask, 25 Nov 2026), with its numbers: for the
    // owner, the agent managers and a confirmation agency's chiefs — never a suivi agent
    const boss = (i.tab === 'alertes' || i.tab === 'alertes_new' || i.tab === 'alertes_encours' || i.tab === 'erreurs') && (isShopManager(ctx.session) || agencyLead(ctx));
    // « Agent manager »: his alerts and his whole team's (ordermanagers.ts)
    const team = i.followManagerId ? await managerTeam(ctx, i.followManagerId) : undefined;
    const empty = { rows: [] as Order[], total: 0, page: 1, pageSize: i.pageSize ?? 50, extra: {} as Record<number, SuiviRowExtra & Partial<ClairExtra>>, assign: boss ? { free: 0, given: 0 } : null, buckets: null as Record<string, number> | null };
    // « Suivi · Clair »: the four lists of the alert bar, each with its counters over the whole list (search and filters
    // too), the line's last result, its counter, and the most urgent first
    // « Commandes sauvées » (the row's « traites », the owner, 30 Nov 2026) is the saved list (« resolus »)
    const clairTab = i.tab === 'traites' ? 'resolus' : i.tab;
    if (isClair(clairTab)) {
      const tab = clairTab;
      const zero = Object.fromEntries(SUIVI_BUCKETS[tab].map((k) => [k, 0]));
      const split = tab === 'alertes_new' || tab === 'alertes_encours' || tab === 'erreurs' ? await alertSplit(ctx) : null;
      const all =
        tab === 'alertes_new'
          ? split!.fresh
          : tab === 'alertes_encours'
            ? split!.working
            : tab === 'erreurs'
              ? split!.errors
              : tab === 'resolus'
                ? await savedIds(ctx)
                : tab === 'annules'
                  ? await annulesIds(ctx, i.from, i.to)
                  : tab === 'held'
                    ? await heldIds(ctx)
                    : await swappableIds(ctx);
      if (!all.length) return { ...empty, buckets: zero };
      const tf = tabFilter(tab, ctx.now(), agencyOf(ctx) !== null && hasRole(ctx.session, 'suivi'));
      const base: Partial<ListInput> = { ...tf, ...suiviFilters(i, tf, team), ids: all.slice(0, 500), q: i.q };
      const who = (side: 'free' | 'given') => ({ followAgentId: side === 'free' ? ('none' as const) : ('any' as const) });
      const found = await listOrders(ctx, ListInput.parse({ ...base, ...(i.assigned ? who(i.assigned) : {}), page: 1, pageSize: 500 }), { queue: readQueue(ctx) });
      const count = async (side: 'free' | 'given') => (await listOrders(ctx, ListInput.parse({ ...base, ...who(side), page: 1, pageSize: 1 }), { queue: readQueue(ctx) })).total;
      const assign = boss ? { free: await count('free'), given: await count('given') } : null;
      const now = ctx.now();
      let rows = tab === 'swap' || tab === 'annules' ? found.rows.filter((o) => o.shippedAt) : found.rows;
      const ex = await extras(ctx, rows, now);
      // En cours (and Erreurs): the calls count on every line (○○○ 0/6 as on Confirmation: calls since the alert)
      if (tab === 'alertes_encours' || tab === 'erreurs') {
        const more = rows.filter((o) => ex[o.id] && !ex[o.id].tries).map((o) => o.id);
        for (const [id, tr] of await alertTries(ctx.db, more, now)) ex[id].tries = tr;
      }
      // Swap: one order for one parcel is decided over the whole list in this person's reach, never over a search or a
      // filter (a parcel that loses its order to one not shown would else look « Swappable »)
      const pool =
        tab === 'swap' && found.rows.length < Math.min(all.length, 500)
          ? (await listOrders(ctx, ListInput.parse({ ...tf, ids: all.slice(0, 500), page: 1, pageSize: 500 }), { queue: readQueue(ctx) })).rows.filter((o) => o.shippedAt)
          : undefined;
      const cx = await clairExtras(ctx, tab, rows, ex, now, pool);
      const buckets = countBuckets(tab, rows, cx);
      if (i.bucket && i.bucket !== 'all') rows = rows.filter((o) => cx[o.id]?.bucket === i.bucket);
      // Swap: the ones to swap now first (« Swappable »), then the ones waiting for an order
      if (tab === 'swap') rows = [...rows].sort((a, b) => Number(cx[a.id]?.bucket !== 'swappable') - Number(cx[b.id]?.bucket !== 'swappable'));
      // the most urgent first: a new alert by its clock; in progress, the ones to call, then the call backs, then ZR's
      if (tab === 'alertes_new' || tab === 'erreurs') rows = [...rows].sort((a, b) => (ex[a.id]?.clock?.left ?? 1e9) - (ex[b.id]?.clock?.left ?? 1e9) || a.id - b.id);
      if (tab === 'alertes_encours') {
        const rank = (o: Order) => ['call', 'later', 'zr'].indexOf(cx[o.id]?.bucket ?? 'zr');
        const when = (o: Order) => (cx[o.id]?.callbackAt ? Date.parse(cx[o.id]!.callbackAt!) : Date.parse(o.updatedAt));
        rows = [...rows].sort((a, b) => rank(a) - rank(b) || when(a) - when(b) || a.id - b.id);
      }
      const total = rows.length;
      const pageRows = await withClientScores(ctx, rows.slice((i.page - 1) * i.pageSize, i.page * i.pageSize));
      const extra: Record<number, SuiviRowExtra & Partial<ClairExtra>> = {};
      for (const o of pageRows) extra[o.id] = { ...ex[o.id], ...cx[o.id] };
      return { rows: await withFollowManagers(ctx, pageRows), total, page: i.page, pageSize: i.pageSize, extra, assign, buckets };
    }
    const stuck = i.tab === 'bloques' ? await stuckParcels(ctx) : null;
    if (stuck && !stuck.size) return empty;
    // (the new alerts, the ones in progress, Résolu and Swap: the Clair lists above)
    const ids = stuck ? [...stuck.keys()].slice(0, 500) : null;
    const tf = tabFilter(i.tab, ctx.now(), agencyOf(ctx) !== null && hasRole(ctx.session, 'suivi'));
    const base: Partial<ListInput> = { ...tf, ...suiviFilters(i, tf, team), ...(ids ? { ids } : {}), q: i.q };
    const who = (side: 'free' | 'given') => ({ followAgentId: side === 'free' ? ('none' as const) : ('any' as const) });
    const page = await listOrders(ctx, ListInput.parse({ ...base, ...(i.assigned ? who(i.assigned) : {}), page: i.page, pageSize: i.pageSize }), { queue: readQueue(ctx) });
    // the switch's numbers: this list (its search and filters, not its agent filter) with nobody on it / someone
    const count = async (side: 'free' | 'given') => (await listOrders(ctx, ListInput.parse({ ...base, ...who(side), page: 1, pageSize: 1 }), { queue: readQueue(ctx) })).total;
    const assign = boss ? { free: await count('free'), given: await count('given') } : null;
    if (stuck) {
      const ex = await extras(ctx, page.rows, ctx.now());
      for (const o of page.rows) if (ex[o.id]) ex[o.id].stuck = stuck.get(o.id) ?? null;
      // the longest without news first
      const rows = await withClientScores(ctx, [...page.rows].sort((a, b) => (stuck.get(b.id)?.days ?? 0) - (stuck.get(a.id)?.days ?? 0)));
      return { ...page, rows: await withFollowManagers(ctx, rows), extra: ex as Record<number, SuiviRowExtra & Partial<ClairExtra>>, assign, buckets: null as Record<string, number> | null };
    }
    const rows = await withClientScores(ctx, page.rows);
    return { ...page, rows: await withFollowManagers(ctx, rows), extra: (await extras(ctx, rows, ctx.now())) as Record<number, SuiviRowExtra & Partial<ClairExtra>>, assign, buckets: null as Record<string, number> | null };
  }),

  /**
   * « Statut » on an alert (Suivi · Clair): « Pas de réponse » and « Occupé » are one call each (they count as a try, as
   * Préférences › Appels du Suivi says), « Rappel » is a call back at a day and hour (« Plus tard » until then). The alert
   * moves to En cours (someone acted on it).
   */
  'suivi.callResult': proc(
    ['suivi', 'agent_manager'],
    z.object({
      id,
      result: z.enum(['no_answer', 'busy', 'callback']),
      at: z.string().max(40).nullable().optional(),
      /** the message the agent sent the customer from his own WhatsApp or SMS before this call was saved (Suivi ›
       *  Réglages › « Messages au client », the owner, 1 Dec 2026): after the alert's first call without an answer, and
       *  with its last « Pas de réponse » the cancel one, with its reactivation link (`reorderToken`, suivilink.ts) */
      messageSentVia: z.enum(['whatsapp', 'sms']).optional(),
      note: z.string().max(1000).nullable().optional(),
      reorderToken: z.string().regex(/^[A-Za-z0-9]{10}$/).optional(),
    }),
    async (ctx0, i) => {
      // an agent manager: only an alert given to him (agencyscope.ts › ownAlertCtx)
      const ctx = await ownAlertCtx(ctx0, i.id);
      const cur = await getOrder(ctx, i.id);
      if (cur.followStatus !== 'alert') throw bad(`${cur.ref} n’est pas en alerte`);
      await refuseHeld(ctx.db, i.id);
      await notLockedByOther(ctx, i.id);
      const me = ctx.session.profile.id;
      const sent = i.result !== 'callback' && i.messageSentVia && i.note?.trim() ? i.note.trim() : null;
      // the cancel message's link: made for this parcel, in the text sent, never sent before (checked before anything
      // is written: a link that cannot work asks for a new message, the call is not saved yet)
      const link = sent && i.reorderToken ? await suiviLinkToSend(ctx.db, i.id, i.reorderToken, sent) : null;
      if (i.result === 'callback') {
        const at = i.at ? Date.parse(i.at) : NaN;
        if (!Number.isFinite(at) || at < ctx.now() - 5 * 60_000) throw bad('Choisissez le jour et l’heure du rappel');
        const d = new Date(at + 3_600_000); // Algiers
        const p2 = (n: number) => String(n).padStart(2, '0');
        const txt = `Rappel le ${p2(d.getUTCDate())}/${p2(d.getUTCMonth() + 1)} à ${p2(d.getUTCHours())}:${p2(d.getUTCMinutes())}`;
        await addEvent(ctx.db, i.id, me, 'note', null, 'suivi_rappel', txt, { at: new Date(at).toISOString() });
      } else await addEvent(ctx.db, i.id, me, 'call', null, i.result, i.result === 'busy' ? 'Occupé' : 'Pas de réponse', { result: i.result });
      // the last try without an answer (the owner, 1 Dec 2026: « it should be canceled after 3 calls auto »): the alert is
      // cancelled by itself, « Perdu · Injoignable après les appels » in the agent's name — the parcel goes back, or to
      // Suivi › Swap while ZR still takes it
      const tr = i.result === 'no_answer' ? (await alertTries(ctx.db, [i.id], ctx.now())).get(i.id) : undefined;
      const cancels = !!tr && tr.done >= tr.need;
      // the message that went to the customer (its history: « WhatsApp envoyé à la main au client · … »)
      if (sent) await addEvent(ctx.db, i.id, me, 'chat', `manual_${i.messageSentVia}`, cancels ? 'suivi_cancel' : 'suivi_attempt', sent.slice(0, 1000));
      if (tr && cancels) {
        const all = await suiviMotifsOf(ctx.db);
        const m = all.lost.find((x) => x.key === 'unreachable') ?? all.lost.find((x) => x.on && !x.client) ?? all.lost[0];
        // its link restores it only from this cancel (its line keeps the link's sha256, like Confirmation's)
        if (link) await ctx.db.query('UPDATE reorder_links SET sent_at = now() WHERE hash = $1', [link]);
        await setFollow(
          ctx,
          FollowInput.parse({ ids: [i.id], status: 'returning', note: `Traité · Perdu · ${m.fr} — annulée automatiquement après ${tr.done} appels sans réponse${link ? ' — message d’annulation envoyé avec le lien de réactivation' : ''}` }),
          link ? { mark: { reorderHash: link } } : {},
        );
        // the agent's own cancel message went: Pilot Automations' « En retour » one is not sent on top of it (as
        // Confirmation does with its « no answer » one)
        if (sent)
          await ctx.db.query(`UPDATE notifications SET status = 'skipped', error = 'Message d’annulation envoyé par l’agent'
            WHERE order_id = $1 AND kind = 'returning' AND status IN ('queued', 'manual', 'failed')`, [i.id]);
        await addEvent(ctx.db, i.id, me, 'suivi_motif', 'lost', m.key, m.fr);
        const after = await getOrder(ctx, i.id);
        const swap = after.swapWay === 'api' && !(await swapNotNow(ctx, [i.id])).get(i.id);
        ctx.emit({ type: 'order', id: i.id });
        return { ok: true, cancelled: { tries: tr.done, swap } };
      }
      ctx.emit({ type: 'order', id: i.id });
      return { ok: true, cancelled: null as { tries: number; swap: boolean } | null };
    },
  ),

  /** "Traiter" an alert: what was done, new date, note → back on the road with sub-status alert_traitee. */
  'suivi.treat': proc(['suivi'], z.object({ id, what: z.enum(TREAT_WHAT), date: z.string().max(20).nullable().optional(), note: z.string().max(1000).nullable().optional() }), async (ctx, i) => {
    const cur = await getOrder(ctx, i.id);
    if (cur.followStatus !== 'alert') throw bad(`${cur.ref} n’est pas en alerte`);
    await refuseHeld(ctx.db, i.id);
    await notLockedByOther(ctx, i.id);
    const WHAT: Record<string, string> = { date: 'Client joint : nouvelle date de livraison', adresse: 'Adresse ou téléphone corrigé', injoignable: 'Client injoignable : nouvel essai', autre: 'Autre' };
    const day = i.date ? `le ${i.date.slice(0, 10).split('-').reverse().join('/')}` : '';
    const text = [WHAT[i.what], day, i.note?.trim()].filter(Boolean).join(' · ');
    await setFollow(ctx, FollowInput.parse({ ids: [i.id], status: 'out_for_delivery', subStatus: 'alert_traitee', note: `Alerte traitée — ${text}` }));
    await addEvent(ctx.db, i.id, ctx.session.profile.id, 'sub_status', cur.subStatus ?? null, 'alert_traitee', text);
    ctx.emit({ type: 'order', id: i.id });
    return getOrder(ctx, i.id);
  }),

  /** Takes the suivi agent off an order (the order stays where it is; the next suivi agent who acts on it takes it). */
  /**
   * Dashboard › Suivi › « Motifs du Suivi »: what the alerts of the period ended with — each « Résolu » motif and how
   * many of those parcels were then delivered, each « Perdu » motif and its share of the lost parcels.
   */
  'suivi.motifStats': proc([...SUIVI_MANAGERS], z.object({ from: z.string().max(40), to: z.string().max(40) }), async (ctx, i) => {
    const rows = await ctx.db.query(
      `SELECT e.from_value AS outcome, e.to_value AS key, max(e.note) AS label, count(DISTINCT e.order_id)::int AS n,
              count(DISTINCT e.order_id) FILTER (WHERE o.follow_status = 'delivered')::int AS delivered
         FROM order_events e JOIN orders o ON o.id = e.order_id
        WHERE e.kind = 'suivi_motif' AND e.at >= $1::timestamptz AND e.at < $2::timestamptz${andSql(queueSql(ctx, 'follow'))}
        GROUP BY 1, 2 ORDER BY n DESC`,
      [i.from, i.to],
    );
    const motifs = await suiviMotifsOf(ctx.db);
    const name = (out: string, k: string, fallback: string) => (out === 'resolved' ? motifs.resolved : motifs.lost).find((m) => m.key === k)?.fr ?? fallback;
    const side = (out: 'resolved' | 'lost') => rows.filter((r: any) => r.outcome === out).map((r: any) => ({ key: String(r.key), label: name(out, String(r.key), String(r.label ?? r.key)), count: num(r.n), delivered: num(r.delivered) }));
    const resolved = side('resolved');
    const lost = side('lost');
    // each agent: what he treated, how many of his « Résolu » were then delivered, his « annulé trop tôt »
    const agents = (
      await ctx.db.query(
        `SELECT e.user_id AS id, p.name,
                count(DISTINCT e.order_id) FILTER (WHERE e.from_value = 'resolved')::int AS resolved,
                count(DISTINCT e.order_id) FILTER (WHERE e.from_value = 'resolved' AND o.follow_status = 'delivered')::int AS delivered,
                count(DISTINCT e.order_id) FILTER (WHERE e.from_value = 'lost')::int AS lost,
                count(DISTINCT e.order_id) FILTER (WHERE e.from_value = 'lost' AND o.sub_status = 'annule_trop_tot')::int AS early,
                (SELECT e2.to_value FROM order_events e2 WHERE e2.user_id = e.user_id AND e2.kind = 'suivi_motif' AND e2.from_value = 'lost' AND e2.at >= $1::timestamptz AND e2.at < $2::timestamptz
                  GROUP BY 1 ORDER BY count(*) DESC LIMIT 1) AS top_lost
           FROM order_events e JOIN orders o ON o.id = e.order_id JOIN profiles p ON p.id = e.user_id
          WHERE e.kind = 'suivi_motif' AND e.at >= $1::timestamptz AND e.at < $2::timestamptz${andSql(queueSql(ctx, 'follow'))}
          GROUP BY e.user_id, p.name ORDER BY count(DISTINCT e.order_id) DESC`,
        [i.from, i.to],
      )
    ).map((r: any) => ({ id: num(r.id), name: String(r.name), resolved: num(r.resolved), delivered: num(r.delivered), lost: num(r.lost), early: num(r.early), topLost: r.top_lost ? name('lost', String(r.top_lost), String(r.top_lost)) : null }));
    return { agents, resolved, lost, totalResolved: resolved.reduce((a, r) => a + r.count, 0), totalLost: lost.reduce((a, r) => a + r.count, 0) };
  }),

  /**
   * Bloqués: what the agent did for a parcel without news — « relancé » (the company or the livreur, by phone),
   * « réclamation » (a claim « en retard », through the API when the company has one) or « client rappelé ».
   */
  'suivi.stuckDone': proc(['suivi'], z.object({ id, action: z.enum(['relance', 'claim', 'client']), note: z.string().max(ORDER_LIMITS.statusNoteMax).nullable().optional() }), async (ctx, i) => {
    const s = (await stuckParcels(ctx, [i.id])).get(i.id);
    if (!s) throw bad('Ce colis n’est pas bloqué');
    const me = ctx.session.profile.id;
    let claim: Claim | null = null;
    let claimError: string | null = null;
    if (i.action === 'claim') {
      const o = await getOrder(ctx, i.id);
      const own = o.companyId ? (await ctx.db.query('SELECT kind FROM delivery_companies WHERE id = $1', [o.companyId]))[0]?.kind === 'own' : false;
      const shop = (await getSetting(ctx.db, 'shop')).name;
      try {
        claim = await createClaim(
          ctx,
          ClaimCreate.parse({
            orderId: i.id,
            reason: 'late',
            details: [`Sans nouvelles depuis ${s.days} jours`, i.note?.trim()].filter(Boolean).join(' — '),
            message: `Bonjour, le colis ${o.tracking ?? o.ref} (${o.ref}) — ${o.customerName} ${o.phone} n’a plus de nouvelles depuis ${s.days} jours. Merci de nous dire où il en est. ${shop}`,
            toLivreur: own && !!o.livreurId,
            viaApi: true,
          }),
        );
      } catch (e) {
        claimError = (e as Error).message;
      }
    }
    const WHAT = { relance: 'Relancé', claim: 'Réclamation ouverte', client: 'Client rappelé' } as const;
    await addEvent(ctx.db, i.id, me, 'suivi_stuck', String(s.days), i.action, [`Sans nouvelles ${s.days} j : ${WHAT[i.action]}`, i.note?.trim()].filter(Boolean).join(' — '));
    // the agent who handled it follows the parcel
    await ctx.db.query('UPDATE orders SET follow_agent_id = CASE WHEN follow_agency_id IS NOT DISTINCT FROM $3 THEN COALESCE(follow_agent_id, $2) ELSE follow_agent_id END, locked_by = CASE WHEN locked_by = $2 THEN NULL ELSE locked_by END, locked_until = CASE WHEN locked_by = $2 THEN NULL ELSE locked_until END WHERE id = $1', [i.id, me, agencyOf(ctx)]);
    ctx.emit({ type: 'order', id: i.id });
    return { order: await getOrder(ctx, i.id), claim, claimError };
  }),

  /** Management › Motifs du Suivi: everyone reads them (the « Traiter » window), an admin changes them. */
  'suivi.motifs': proc(null, z.object({}), async (ctx) => suiviMotifsOf(ctx.db)),
  'suivi.motifsSet': proc(
    [],
    z.object({
      resolved: z.array(MotifIn).min(1).max(30),
      lost: z.array(MotifIn).min(1).max(30),
    }),
    async (ctx, i) => {
      for (const list of [i.resolved, i.lost]) if (new Set(list.map((m) => m.key)).size !== list.length) throw bad('Deux motifs ont la même clé');
      if (!i.resolved.some((m) => m.on) || !i.lost.some((m) => m.on)) throw bad('Gardez au moins un motif allumé de chaque côté');
      await setSetting(ctx.db, 'suiviMotifs', { resolved: i.resolved.map(cleanMotif), lost: i.lost.map(cleanMotif) }, ctx.session.profile.id);
      return { ok: true };
    },
  ),

  /**
   * « Traiter » an alert, after calling the customer: « Résolu » (« Relivrer »: the delivery company asked to deliver
   * again first — through its API, a note on its parcel, or a message to write, or our livreur — then back on the road)
   * or « Perdu » (after the seller's calls, or the customer said it himself, or « annulé trop tôt » with a reason) —
   * always with a motif.
   */
  'suivi.resolve': proc(
    ['suivi', 'agent_manager'],
    z.object({
      id,
      outcome: z.enum(['resolved', 'lost']),
      motif: z.string().max(40),
      date: z.string().max(20).nullable().optional(),
      note: z.string().max(ORDER_LIMITS.statusNoteMax).nullable().optional(),
      /** « Perdu » before the calls, with a reason (the note) */
      early: z.boolean().optional(),
      /** (before 1 Dec 2026: « Résolu » could skip the réclamation; now it always goes first — kept for older pages) */
      relance: z.boolean().optional(),
      /** « Perdu »: before the return, the parcel goes to this waiting order instead (swap) */
      swapTo: id.nullable().optional(),
    }),
    async (ctx0, i) => {
      // an agent manager: only an alert given to him (agencyscope.ts › ownAlertCtx), never a swap into another order
      const ctx = await ownAlertCtx(ctx0, i.id);
      if (i.swapTo && !hasRole(ctx0.session, 'suivi')) throw forbidden('Le swap reste au suivi');
      const cur = await getOrder(ctx, i.id);
      if (cur.followStatus !== 'alert') throw bad(`${cur.ref} n’est pas en alerte`);
      await refuseHeld(ctx.db, i.id);
      await notLockedByOther(ctx, i.id);
      const all = await suiviMotifsOf(ctx.db);
      const m = (i.outcome === 'resolved' ? all.resolved : all.lost).find((x) => x.key === i.motif && x.on);
      if (!m) throw bad('Choisissez un motif');
      if (i.outcome === 'resolved' && m.date && !i.date) throw bad(`« ${m.fr} » : choisissez la nouvelle date`);
      const day = i.date ? ` le ${i.date.slice(0, 10).split('-').reverse().join('/')}` : '';
      const note = i.note?.trim() ?? '';
      const me = ctx.session.profile.id;
      if (i.outcome === 'resolved') {
        // « Relivrer » (the owner, 1 Dec 2026: « relance always open réclamation… only after that it goes back to en
        // livraison »): the réclamation to deliver again always goes first — to the company's API, as a note on its
        // parcel, or the message for our livreur / a company with neither — and only then is the parcel back on the road.
        // Refused, or not sent: an error, nothing moves, the alert stays (the claim and its answer in its history).
        const claim = cur.companyId ? await relanceClaim(ctx, cur, `${m.fr}${day}`, note) : null;
        const said = ['Traité · Résolu · ' + m.fr + day, note].filter(Boolean).join(' — ');
        // the company already has a réclamation open and the message could not go into it (not found there): back on the
        // road all the same (the relance is there), as Pilotix's line — never « Sauvé » (the owner, 1 Dec 2026: only when
        // the message really reached the company)
        if (claim?.viaApi && !claim.extId && OPEN_CLAIM.test(claim.extError ?? ''))
          await setFollow(
            ctx,
            FollowInput.parse({ ids: [i.id], status: 'out_for_delivery', subStatus: 'alert_traitee', note: `${said} — ${claim.companyName ?? 'La société'} a déjà une réclamation ouverte sur ce colis, mais le message n’y est pas (à renvoyer depuis ${claim.ref})`.slice(0, 1000) }),
            { system: true, courier: true, by: 'Pilotix', expect: new Map([[i.id, 'alert']]) },
          );
        else await setFollow(ctx, FollowInput.parse({ ids: [i.id], status: 'out_for_delivery', subStatus: 'alert_traitee', note: said }));
        await addEvent(ctx.db, i.id, me, 'suivi_motif', 'resolved', m.key, m.fr);
        ctx.emit({ type: 'order', id: i.id });
        return { order: await getOrder(ctx, i.id), claim, claimError: null as string | null, swap: null, back: false };
      }
      await callFirst(ctx.db, cur);
      const tr = (await alertTries(ctx.db, [i.id], ctx.now())).get(i.id);
      const enough = !!tr && tr.done >= tr.need;
      const early = !enough && !m.client;
      if (early && (!i.early || !note)) throw bad(`${cur.ref} : faites d’abord ${tr?.need ?? 3} appels (${tr?.done ?? 0} faits), ou dites pourquoi vous annulez avant`);
      // the owner's rule (30 Nov 2026): a swap only when the customer cancelled, or after all the calls
      if (i.swapTo && early) throw bad(`${cur.ref} : swap seulement quand l’équipe a fermé l’alerte : ${tr?.need ?? 3} appels sans réponse, ou le client a annulé au téléphone (${tr?.done ?? 0}/${tr?.need ?? 3} appels faits)`);
      if (i.swapTo) {
        // the owner's rule (swapGate) before anything is written: a ZR parcel is swapped only once its alert is closed
        // (3 Dec 2026), never straight from it; another company's, as before
        const why = (await swapGate(ctx, [i.id])).get(i.id);
        if (why) throw bad(`${cur.ref} : ${why}`);
        await addEvent(ctx.db, i.id, me, 'suivi_motif', 'lost', m.key, m.fr);
        const swap = await swapParcel(ctx, i.id, i.swapTo, [`Traité · Perdu · ${m.fr}`, early ? 'annulé trop tôt' : '', note].filter(Boolean).join(' — '));
        return { order: await getOrder(ctx, i.id), claim: null, claimError: null, swap, back: false };
      }
      await setFollow(
        ctx,
        FollowInput.parse({
          ids: [i.id],
          status: 'returning',
          subStatus: early ? 'annule_trop_tot' : null,
          note: [`Traité · Perdu · ${m.fr}`, early ? `annulé trop tôt (${tr?.done ?? 0}/${tr?.need ?? 3} appels)` : '', note].filter(Boolean).join(' — '),
        }),
      );
      await addEvent(ctx.db, i.id, me, 'suivi_motif', 'lost', m.key, m.fr);
      ctx.emit({ type: 'order', id: i.id });
      return { order: await getOrder(ctx, i.id), claim: null, claimError: null, swap: null, back: false };
    },
  ),

  /**
   * « Alerte suivante »: the most urgent alert for this agent, locked to him 15 minutes so nobody calls the same customer.
   * His own parcels first (once he acted on a parcel it stays his until it ends), then the alerts of nobody — or of an
   * agent not seen for 8 hours (off today) — the oldest alert first.
   */
  'suivi.next': proc(['suivi'], z.object({ skip: z.array(id).max(200).default([]), release: id.nullable().optional(), only: z.enum(['stuck', 'alerts']).optional() }), async (ctx, i) => {
    const me = ctx.session.profile.id;
    if (i.release) await ctx.db.query('UPDATE orders SET locked_by = NULL, locked_until = NULL WHERE id = $1 AND locked_by = $2', [i.release, me]);
    // picked and locked in one statement: two agents pressing at the same time never get the same parcel
    const r = i.only === 'stuck' ? [] : await ctx.db.query(
      `UPDATE orders SET locked_by = $1, locked_until = now() + interval '15 minutes'
        WHERE id = (
          SELECT o.id FROM orders o LEFT JOIN profiles fa ON fa.id = o.follow_agent_id
           WHERE o.follow_status = 'alert' AND NOT (o.id = ANY($2)) AND NOT ${HELD_SQL('o')}
             AND (o.locked_until IS NULL OR o.locked_until < now() OR o.locked_by = $1)
             AND (o.follow_agent_id IS NULL OR o.follow_agent_id = $1 OR fa.last_seen_at IS NULL OR fa.last_seen_at < now() - interval '8 hours')${andSql(queueSql(ctx, 'follow', 'o', { free: true }))} AND o.follow_agency_id IS NOT DISTINCT FROM ${agencyOf(ctx) ?? 'NULL'}
           ORDER BY (o.follow_agent_id = $1) DESC NULLS LAST,
             (SELECT max(e.at) FROM order_events e WHERE e.order_id = o.id AND e.kind = 'follow_status' AND e.to_value = 'alert') ASC NULLS FIRST, o.id
           LIMIT 1 FOR UPDATE OF o SKIP LOCKED)
       RETURNING id`,
      [me, i.skip],
    );
    if (r[0]) {
      const order = await getOrder(ctx, num(r[0].id));
      return { id: order.id, kind: 'alert' as const, order, extra: (await extras(ctx, [order], ctx.now()))[order.id] ?? null };
    }
    // « alerts »: an agency's « Tous les vendeurs » asks each seller for an alert first, never taking a Bloqué meanwhile
    if (i.only === 'alerts') return { id: null, kind: null, order: null, extra: null };
    // no alert left: the Bloqués nobody handled yet, the longest without news first
    const stuck = [...(await stuckParcels(ctx, undefined, true)).entries()].filter(([oid, x]) => !x.handled && !i.skip.includes(oid)).sort((a, b) => b[1].days - a[1].days);
    for (const [oid, x] of stuck) {
      const got = await ctx.db.query(
        `UPDATE orders o SET locked_by = $1, locked_until = now() + interval '15 minutes'
           FROM (SELECT o2.id FROM orders o2 LEFT JOIN profiles fa ON fa.id = o2.follow_agent_id
                  WHERE o2.id = $2 AND (o2.locked_until IS NULL OR o2.locked_until < now() OR o2.locked_by = $1)
                    AND o2.follow_agency_id IS NOT DISTINCT FROM ${agencyOf(ctx) ?? 'NULL'} AND (o2.follow_agent_id IS NULL OR o2.follow_agent_id = $1 OR fa.last_seen_at IS NULL OR fa.last_seen_at < now() - interval '8 hours')${andSql(queueSql(ctx, 'follow', 'o2', { free: true }))}
                  FOR UPDATE OF o2 SKIP LOCKED) f
          WHERE o.id = f.id RETURNING o.id`,
        [me, oid],
      );
      if (!got[0]) continue;
      const order = await getOrder(ctx, oid);
      const ex = (await extras(ctx, [order], ctx.now()))[oid] ?? null;
      return { id: oid, kind: 'stuck' as const, order, extra: ex ? { ...ex, stuck: x } : null };
    }
    return { id: null, kind: null, order: null, extra: null };
  }),

  /** Leaves the parcel taken with « Alerte suivante » (closed without acting): another agent may take it. */
  'suivi.release': proc(['suivi'], z.object({ id }), async (ctx, i) => {
    await ctx.db.query('UPDATE orders SET locked_by = NULL, locked_until = NULL WHERE id = $1 AND follow_agency_id IS NOT DISTINCT FROM $4::integer AND (locked_by = $2 OR $3)', [i.id, ctx.session.profile.id, ctx.session.isAdmin, agencyOf(ctx)]);
    return { ok: true };
  }),

  /**
   * Suivi › « Assigner un agent », the list (the owner, 30 Nov 2026: « we can not assign order to not our agent, we can
   * assign to the agency directly or our team agents »): the seller's agency doing his Suivi as one line (the seller and
   * the administrators only, as in Confirmation), then the people of the manager's side who do the suivi — never an
   * agency's agents on the store's side, never the store's people on an agency's side.
   */
  'suivi.giveTo': proc(['agent_manager', 'vendeur', 'suivi', 'confirmation'], z.object({}), async (ctx) => {
    if (!followManager(ctx)) throw forbidden('Seul un manager donne les alertes à un agent');
    const agency = agencyOf(ctx);
    // an agent manager: himself too, to work an alert himself when nobody can (the owner, 10 Dec 2026: « so he cann
    // assign order to himself if there is no one or somthing wrong »; suivi.assign takes an agent manager)
    const agents = await ctx.db.query(
      `SELECT id, name FROM profiles WHERE active AND agency_id IS NOT DISTINCT FROM $2::integer
         AND (roles && $1::text[] OR (id = $3 AND 'agent_manager' = ANY(roles))) ORDER BY name`,
      [FOLLOW_GIVE_ROLES, agency, Number(ctx.session.profile.id)],
    );
    return {
      agencies: agency === null && hasRole(ctx.session, 'vendeur') ? await taskAgencies(ctx, 'suivi').catch(() => []) : [],
      agents: agents.map((a: any) => ({ id: num(a.id), name: String(a.name) })),
      // « Assigner un manager » (the owner, 9 Dec 2026: « the same for alerts »): the chefs d'équipe first
      managers: await managerPicks(ctx, 'suivi').catch(() => []),
    };
  }),

  /** « Attribuer » in Suivi (the owner, 26 Nov 2026: « like the one in Confirmation », in Nouvelles alertes and En cours):
   *  a manager gives the chosen alerts to a suivi agent of his team, or takes them back (null). Giving is not acting on
   *  the alert: it stays where it is (« assign » is not one of the actions that move an alert to En cours).
   *  The seller takes an alert back from his agency by giving it to one of his own people; « Désassigner » leaves the
   *  agency's alerts with it (the owner, 30 Nov 2026, as in Confirmation). */
  /**
   * « Assigner un manager » on alerts (the owner, 9–10 Dec 2026: « the same for alerts », two assignments): the alert
   * goes into an agent manager's Suivi box, never his agent box. Rule 1: its suivi agent stays when he is in the
   * manager's team, else it waits « à donner ». null: the box is emptied, the agent stays. Then the manager's own split
   * gives what waits (Manuel: he gives it himself).
   */
  'suivi.assignManager': proc(['agent_manager', 'vendeur', 'suivi', 'confirmation'], z.object({ ids: z.array(id).min(1).max(500), managerId: id.nullable() }), async (ctx, { ids, managerId }) => {
    if (!followManager(ctx)) throw forbidden('Seul un manager donne les alertes à un agent manager');
    const tree = await chefTree(ctx);
    const me = Number(ctx.session.profile.id);
    let name = '';
    if (managerId !== null) {
      const ok = (await managerPicks(ctx, 'suivi')).some((p) => p.id === managerId) || (tree !== null && managerId === me);
      if (!ok) throw forbidden(tree ? 'Vous donnez seulement aux agents managers de votre équipe' : 'Cette personne n’est pas un agent manager');
      name = String((await ctx.db.query('SELECT name FROM profiles WHERE id = $1', [managerId]))[0]?.name ?? '');
    }
    const agency = agencyOf(ctx);
    const team = managerId !== null ? await managerTeam(ctx, managerId) : [];
    const waits: number[] = [];
    const taken = new Map<number, { id: number; to: number | null }[]>();
    await ctx.db.tx(async (tx) => {
      for (const oid of ids) {
        const cur = (await tx.query(`SELECT o.ref, o.follow_agent_id, o.follow_manager_id, o.follow_agency_id, ${alertTreatedSql('o')} AS treated FROM orders o WHERE o.id = $1 FOR UPDATE`, [oid]))[0];
        if (!cur) continue;
        if (numOrNull(cur.follow_agency_id) !== agency) throw forbidden('L’affectation est réservée à l’équipe qui gère le suivi');
        // its agent manager is paid on it: once its alert is treated, only the administrator changes him (the owner,
        // 11 Dec 2026, « Alert treated », « Admin only »)
        if (cur.treated && !fixesLocked(ctx)) throw bad(`${cur.ref} : son alerte est déjà traitée, seul l’administrateur change son agent manager`);
        const was = numOrNull(cur.follow_manager_id);
        const agent = numOrNull(cur.follow_agent_id);
        // rule 1 (a manager is never kept as the agent: his older alerts go into his box)
        const keep = agent !== null && agent !== managerId && (managerId === null || team.includes(agent));
        const next = keep ? agent : managerId === null ? agent : null;
        if (was === managerId && next === agent) continue;
        await tx.query(
          `UPDATE orders SET follow_manager_id = $2, follow_agent_id = $3,
             locked_by = CASE WHEN $3::bigint IS NULL THEN NULL ELSE locked_by END, locked_until = CASE WHEN $3::bigint IS NULL THEN NULL ELSE locked_until END,
             updated_at = now() WHERE id = $1`,
          [oid, managerId, next],
        );
        await addEvent(tx, oid, me, 'note', was === null ? null : String(was), managerId === null ? null : String(managerId), managerId === null ? 'Agent manager (suivi) retiré' : `Agent manager (suivi) : ${name}`);
        if (agent !== null && next === null) taken.set(agent, [...(taken.get(agent) ?? []), { id: oid, to: null }]);
        if (managerId !== null && next === null) waits.push(oid);
      }
    });
    ctx.emit({ type: 'orders' });
    if (taken.size) await tellTaken(ctx, taken, { by: me, area: 'follow' }).catch(() => {});
    for (const oid of waits) await assignNow(ctx, 'follow', oid);
    return { ok: true, n: ids.length };
  }),

  'suivi.assign': proc(['agent_manager', 'vendeur', 'suivi', 'confirmation'], z.object({ ids: z.array(id).min(1).max(500), agentId: id.nullable() }), async (ctx, { ids, agentId }) => {
    if (!followManager(ctx)) throw forbidden('Seul un manager donne les alertes à un agent');
    const agency = agencyOf(ctx);
    const takesBack = agency === null && hasRole(ctx.session, 'vendeur');
    if (agentId !== null) {
      const p = (await ctx.db.query('SELECT roles, agency_id, active FROM profiles WHERE id = $1', [agentId]))[0];
      if (!p || !p.active || numOrNull(p.agency_id) !== agency) throw forbidden('L’affectation est réservée à l’équipe qui gère le suivi');
      const roles: string[] = Array.isArray(p.roles) ? p.roles : String(p.roles ?? '').replace(/[{}]/g, '').split(',');
      // (a chef d'équipe gets them too: he gives them to his suivi agents — the owner, 9 Dec 2026)
      if (!roles.some((r) => FOLLOW_GIVE_ROLES.includes(r) || r === 'agent_manager')) throw bad('Cette personne ne fait pas le suivi');
    }
    const given = new Map<number, number[]>();
    const taken = new Map<number, { id: number; to: number | null }[]>();
    const me = ctx.session.profile.id;
    // rule 2 of the agent manager's box, read first
    const boxFor = agentId !== null ? await boxesFor(ctx, ids, agentId, 'follow_manager_id') : null;
    await ctx.db.tx(async (tx) => {
      for (const oid of ids) {
        const cur = (await tx.query(`SELECT o.ref, o.follow_agent_id, o.follow_manager_id, o.follow_agency_id, ${alertTreatedSql('o')} AS treated FROM orders o WHERE o.id = $1 FOR UPDATE`, [oid]))[0];
        if (!cur) continue;
        const side = numOrNull(cur.follow_agency_id);
        if (side !== agency) {
          // an agency's people never touch another side's alerts
          if (agency !== null || side === null) throw forbidden('L’affectation est réservée à l’équipe qui gère le suivi');
          // the store's side, an alert of its agency: « Désassigner » leaves it there; only the seller takes it back
          if (agentId === null) continue;
          if (!takesBack) throw forbidden(`${cur.ref} est chez votre agence : seul le vendeur peut la reprendre`);
          // (the agency's agent manager stays with the agency)
          await tx.query('UPDATE orders SET follow_agency_id = NULL, follow_manager_id = NULL, locked_by = NULL, locked_until = NULL, version = version + 1 WHERE id = $1', [oid]);
          cur.follow_manager_id = null;
          await addEvent(tx, oid, me, 'note', String(side), null, 'Équipe responsable : suivi');
        }
        const was = numOrNull(cur.follow_agent_id);
        if (was === agentId) continue;
        // once its alert is treated, its suivi agent and its agent manager stay (the owner, 11 Dec 2026, « Alert
        // treated », « Admin only »)
        if (cur.treated && !fixesLocked(ctx)) throw bad(`${cur.ref} : son alerte est déjà traitée, seul l’administrateur change son agent suivi`);
        // the agent manager's box (the owner, 10 Dec 2026, rule 2): an agent outside its manager's team — or given an
        // alert with nobody in the box — brings his own chef there; taken off, the alert waits in its manager's box
        const box = boxFor ? boxFor(numOrNull(cur.follow_manager_id)) : numOrNull(cur.follow_manager_id);
        // the lock of « Alerte suivante » goes too: the new agent can work it at once
        await tx.query('UPDATE orders SET follow_agent_id = $2, follow_manager_id = $3, locked_by = NULL, locked_until = NULL, updated_at = now() WHERE id = $1', [oid, agentId, box]);
        await addEvent(tx, oid, me, 'assign', was ? String(was) : null, agentId ? String(agentId) : null, 'Suivi', { area: 'follow' });
        if (agentId) given.set(agentId, [...(given.get(agentId) ?? []), oid]);
        if (was) taken.set(was, [...(taken.get(was) ?? []), { id: oid, to: agentId }]);
      }
    });
    ctx.emit({ type: 'orders' });
    if (given.size) await tellGiven(ctx, 'follow', given, { by: me }).catch(() => {});
    if (taken.size) await tellTaken(ctx, taken, { by: me, area: 'follow' }).catch(() => {});
    return { ok: true, n: given.size ? [...given.values()].flat().length : [...taken.values()].flat().length };
  }),

  /**
   * « Assigner un agent » › the agency (the owner, 30 Nov 2026, as in Confirmation): the seller gives parcels on the road
   * to the agency doing his Suivi — the agency, never one of its agents (its chiefs or its Affectation give them out).
   * He takes them back by giving them to one of his own people (suivi.assign).
   */
  'suivi.giveAgency': proc(['vendeur'], z.object({ ids: z.array(id).min(1).max(500), agencyId: id }), async (ctx, { ids, agencyId }) => {
    if (agencyOf(ctx) !== null) throw forbidden();
    if (!(await ctx.db.query(`SELECT 1 FROM agency_routes WHERE task = 'suivi' AND agency_id = $1 LIMIT 1`, [agencyId])).length)
      throw bad('Cette agence ne fait pas le suivi de votre boutique');
    const me = ctx.session.profile.id;
    const moved: number[] = [];
    const taken = new Map<number, { id: number; to: number | null }[]>();
    await ctx.db.tx(async (tx) => {
      for (const oid of ids) {
        const cur = (await tx.query('SELECT ref, follow_agent_id, follow_agency_id, follow_status, is_exchange FROM orders WHERE id = $1 FOR UPDATE', [oid]))[0];
        // a SAV's exchange parcel stays with the store's team (routing.ts)
        if (!cur || cur.is_exchange || numOrNull(cur.follow_agency_id) === agencyId) continue;
        if (!(FOLLOW_ON_ROAD as string[]).includes(cur.follow_status)) throw bad(`${cur.ref} n’est plus en livraison : elle reste à votre équipe`);
        // its product: the agency's people given some products only see theirs (agencyscope.ts)
        await tx.query(
          `UPDATE orders SET follow_agency_id = $2, follow_agent_id = NULL, locked_by = NULL, locked_until = NULL,
             route_product_id = COALESCE(route_product_id, (SELECT product_id FROM order_items WHERE order_id = $1 ORDER BY id LIMIT 1)),
             updated_at = now(), version = version + 1 WHERE id = $1`,
          [oid, agencyId],
        );
        await addEvent(tx, oid, me, 'note', cur.follow_agency_id == null ? null : String(cur.follow_agency_id), String(agencyId), 'Équipe responsable : suivi');
        const was = numOrNull(cur.follow_agent_id);
        if (was) taken.set(was, [...(taken.get(was) ?? []), { id: oid, to: null }]);
        moved.push(oid);
      }
    });
    if (!moved.length) return { given: 0 };
    ctx.emit({ type: 'orders' });
    if (taken.size) await tellTaken(ctx, taken, { by: me, area: 'follow' }).catch(() => {});
    for (const oid of moved) {
      await tellDelegated(ctx, agencyId, 'suivi', oid).catch(() => {});
      // the agency's own Affectation, when it gives its alerts out by itself
      await assignNow(ctx, 'follow', oid);
    }
    return { given: moved.length };
  }),

  'suivi.unassign': proc(['suivi'], z.object({ id }), async (ctx, { id: oid }) => {
    const order = await getOrder(ctx, oid);
    const changed = await ctx.db.query('UPDATE orders SET follow_agent_id = NULL, updated_at = now() WHERE id = $1 AND follow_agency_id IS NOT DISTINCT FROM $2 AND follow_agent_id IS NOT NULL RETURNING id', [oid, agencyOf(ctx)]);
    if (!changed.length) {
      const cur = (await ctx.db.query('SELECT follow_agency_id FROM orders WHERE id = $1', [oid]))[0];
      if (!cur) throw notFound('Commande introuvable');
      if (numOrNull(cur.follow_agency_id) !== agencyOf(ctx)) throw forbidden('L’affectation est réservée à l’équipe qui gère le suivi');
    } else {
      await addEvent(ctx.db, oid, ctx.session.profile.id, 'note', null, null, 'Agent suivi retiré');
      ctx.emit({ type: 'orders' });
    }
    return { ...order, followAgentId: null, followAgentName: null };
  }),

  /** Client annule / Livré / Nouvelle alerte from the Suivi lists. */
  'suivi.act': proc(
    ['suivi', 'agent_manager'],
    z.object({
      id,
      action: z.enum(['cancel', 'delivered', 'realert', 'toSwap']),
      note: z.string().max(ORDER_LIMITS.statusNoteMax).nullable().optional(),
      /** « Client annule » on an alert: the customer said it himself (always allowed), or before the tries (a reason, « annulé trop tôt ») */
      by: z.enum(['client', 'early']).optional(),
    }),
    async (ctx0, i) => {
    // an agent manager: « Annuler » only, on an alert given to him (agencyscope.ts › ownAlertCtx)
    const ctx = await ownAlertCtx(ctx0, i.id);
    if (i.action !== 'cancel' && !hasRole(ctx0.session, 'suivi')) throw forbidden('Réservé au suivi');
    // « Bloqué »: nothing until its company answers the « Livré mais annulé » réclamation (held.ts)
    await refuseHeld(ctx.db, i.id);
    // « Envoyer au Swap » (the owner, 12 Dec 2026): the suivi only, as the swap (sendToSwap)
    if (i.action === 'toSwap') return sendToSwap(ctx, i.id, i.note ?? '');
    if (i.action === 'cancel') {
      const cur = await getOrder(ctx, i.id);
      if (cur.followStatus === 'alert') {
        await notLockedByOther(ctx, i.id);
        await callFirst(ctx.db, cur);
        const tr = (await alertTries(ctx.db, [i.id], ctx.now())).get(i.id);
        const enough = !!tr && tr.done >= tr.need;
        if (!enough && i.by !== 'client') {
          if (i.by !== 'early' || !i.note?.trim()) throw bad(`${cur.ref} : faites d’abord ${tr?.need ?? 3} appels (${tr?.done ?? 0} faits), ou dites pourquoi vous annulez avant`);
        }
        if (!enough && i.by === 'early') {
          await setFollow(ctx, FollowInput.parse({ ids: [i.id], status: 'returning', subStatus: 'annule_trop_tot', note: `Annulé trop tôt (${tr?.done ?? 0}/${tr?.need ?? 3} appels) — ${i.note!.trim()}` }));
          return getOrder(ctx, i.id);
        }
        if (i.by === 'client') {
          await setFollow(ctx, FollowInput.parse({ ids: [i.id], status: 'returning', note: ['Le client annule lui-même (suivi)', i.note].filter(Boolean).join(' — ') }));
          return getOrder(ctx, i.id);
        }
      }
    }
    const map = {
      cancel: { status: 'returning', note: 'Annulé par le client (suivi)' },
      delivered: { status: 'delivered', note: 'Livré après alerte traitée' },
      realert: { status: 'alert', note: 'Nouvelle alerte' },
    } as const;
    const m = map[i.action];
    await notLockedByOther(ctx, i.id);
    await setFollow(ctx, FollowInput.parse({ ids: [i.id], status: m.status, note: [m.note, i.note].filter(Boolean).join(' — ') }));
    return getOrder(ctx, i.id);
    },
  ),

  'suivi.swapCandidates': proc([...CALL_TEAM], z.object({ fromId: id, q: z.string().max(100).optional() }), (ctx, i) => swapCandidates(ctx, i.fromId, i.q)),
  'suivi.swap': proc([...CALL_TEAM], z.object({ fromId: id, toId: id, note: z.string().max(500).nullable().optional() }), (ctx, i) => swapParcel(ctx, i.fromId, i.toId, i.note)),
  'suivi.swapTarget': proc([...CALL_TEAM], z.object({ id }), (ctx, i) => swapTarget(ctx, i.id)),
  /** The Pilotix extension's bubble on ZR's « Swaps » page (apps/extension/zr.js): the parcel open in ZR's swap window
   *  and the orders that can take it, as ZR's form asks for them. */
  'suivi.zrSwapCard': proc([...CALL_TEAM], z.object({ tracking: z.string().min(4).max(60) }), (ctx, i) => zrSwapCard(ctx, i.tracking)),
  // the Pilotix mark on each line of ZR's own « Swaps » list (the owner, 2 Dec 2026): the same people as the bubble
  'suivi.zrSwapRows': proc([...CALL_TEAM], z.object({ trackings: z.array(z.string().max(60)).min(1).max(ZR_ROWS_MAX) }), (ctx, i) => zrSwapRows(ctx, i.trackings)),
  /** « Annuler le swap »: a swap made in Pilotix alone goes back (one made at the company by API never does). */
  'suivi.unswap': proc([...CALL_TEAM], z.object({ id }), (ctx, i) => unswapParcel(ctx, i.id)),

  /** Couriers and livreurs that can receive a claim, with their claim contacts. */
  'suivi.contacts': proc([...ORDER_TEAM], z.object({}), async (ctx) => {
    const shop = await getSetting(ctx.db, 'shop');
    const comps = await ctx.db.query(`SELECT id, name, kind, active, config FROM delivery_companies WHERE active ORDER BY name`);
    const livreurs = await ctx.db.query(`SELECT id, name, phone, livreur_company_id FROM profiles WHERE active AND 'livreur' = ANY(roles) ORDER BY name`);
    return {
      shopName: shop.name,
      companies: comps.map((c: any) => {
        const cfg = (typeof c.config === 'string' ? JSON.parse(c.config) : c.config) ?? {};
        const k = cfg.claim ?? {};
        return { id: num(c.id), name: c.name as string, kind: c.kind as string, api: !!KINDS[c.kind as CourierKind]?.claims, note: takesClaimNotes(c.kind), wa: (k.wa as string) || null, email: (k.email as string) || null, phone: (k.phone as string) || null, portal: (k.portal as string) || null };
      }),
      livreurs: livreurs.map((l: any) => ({ id: num(l.id), name: l.name as string, phone: (l.phone as string) ?? null, companyId: numOrNull(l.livreur_company_id) })),
    };
  }),

  /** Orders that can get a claim: sent to a courier or given to a livreur. */
  'suivi.findOrders': proc([...ORDER_TEAM], z.object({ q: z.string().min(2).max(100) }), (ctx, { q }) =>
    findOrders(ctx, q, 8, (w) => w.add(`(o.company_id IS NOT NULL AND (o.tracking IS NOT NULL OR o.livreur_id IS NOT NULL))${andSql(rowScopeSql(ctx))}`)),
  ),

  /** Dashboard › Suivi: per delivery company (and our livreurs), the open claims, those without an answer after 48 h, and those at the manager. */
  'suivi.claimsLate': proc([...SUIVI_MANAGERS], z.object({}), async (ctx) => {
    // a confirmation agency: only the claims on its own orders
    const mine = rowScopeSql(ctx);
    // the Suivi's réclamations (Dépôt and Caisse have their own, the owner, 30 Nov 2026)
    const rows = (await ctx.db.query(`${CLAIM_SELECT} WHERE c.status NOT IN ${CLAIM_DONE} AND c.reason = ANY($1)${mine ? ` AND c.order_id IN (SELECT o.id FROM orders o WHERE ${mine})` : ''}`, [claimReasonsOf('suivi')])).map((r: any) => toClaim(r, ctx.now()));
    const by = new Map<string, { name: string; open: number; late: number; manager: number; oldest: string | null }>();
    for (const c of rows) {
      const name = c.livreurId ? c.livreurName ?? '—' : c.companyName ?? '—';
      const g = by.get(name) ?? { name, open: 0, late: 0, manager: 0, oldest: null };
      g.open++;
      if (c.stage === 'relancer' || c.stage === 'manager') g.late++;
      if (c.stage === 'manager') g.manager++;
      if (!g.oldest || c.createdAt < g.oldest) g.oldest = c.createdAt;
      by.set(name, g);
    }
    return [...by.values()].sort((a, b) => b.late - a.late || b.open - a.open);
  }),

  'suivi.claims': proc([...ORDER_TEAM], ClaimsInput, (ctx, f) => listClaims(ctx, f)),

  'suivi.claimCreate': proc([...ORDER_TEAM], ClaimCreate, (ctx, i) =>
    withActionLock(ctx.db, `claim:order:${i.orderId}`, ctx.session.profile.id, 'Réclamation déjà en cours d’envoi pour cette commande', () => createClaim(ctx, i)),
  ),

  /** Sends (again) a saved claim to the courier's API, e.g. after a refusal. */
  'suivi.claimPush': proc([...ORDER_TEAM], z.object({ id, categoryId: z.string().max(100).nullable().optional() }), (ctx, i) =>
    withActionLock(ctx.db, `claim:${i.id}`, ctx.session.profile.id, 'Réclamation déjà en cours d’envoi', () => pushClaim(ctx, i.id, i.categoryId ?? null)),
  ),

  /** The courier's claim categories (ZR), to choose one in the form. */
  'suivi.claimCategories': proc([...ORDER_TEAM], z.object({ companyId: id }), async (ctx, { companyId }): Promise<ClaimCategory[]> => {
    const k = (await ctx.db.query('SELECT kind FROM delivery_companies WHERE id = $1', [companyId]))[0]?.kind as CourierKind | undefined;
    if (!k || !KINDS[k]?.claims) return [];
    if (!ctx.server) return DEMO_CATS;
    try {
      return (await ctx.server.courier('claimCategories', { companyId }, ctx)) as ClaimCategory[];
    } catch {
      return [];
    }
  }),

  /** Relance of a claim sent through the API: the text goes to the courier as a comment on its claim. */
  'suivi.claimRemind': proc([...ORDER_TEAM], z.object({ id, text: z.string().trim().min(1).max(2000) }), (ctx, i) => remindClaim(ctx, i.id, i.text)),

  /** Reads back from the courier the state of the claims sent through its API. */
  'suivi.claimSync': proc([...ORDER_TEAM], z.object({ id: id.optional() }), (ctx, i) => {
    // a confirmation agency asks one claim of its own (all the store's claims are not its business)
    if (agencyOf(ctx) !== null && !i.id) throw bad('Choisissez la réclamation');
    return syncClaims(ctx, i.id);
  }),

  'suivi.claimUpdate': proc([...ORDER_TEAM], ClaimUpdate, async (ctx, i) => {
    const cur = await getClaim(ctx.db, i.id);
    const me = ctx.session.profile.id;
    const nowIso = new Date(ctx.now()).toISOString();
    const parts: string[] = [];
    // only its note went to the company so far (EcoTrack, NOEST, Zimou): this first message is not a relance
    if (i.sentVia) parts.push(`${cur.sentAt && cur.channel !== 'note' ? 'Relance' : 'Envoyée'} (${VIA_FR[i.sentVia]})`);
    if (i.status && i.status !== cur.status) parts.push(CLAIM_STATUS_FR[i.status]);
    if (i.note?.trim()) parts.push(i.note.trim());
    if (!parts.length && !i.message) return cur;
    const notes = parts.length ? [...cur.notes, { at: nowIso, userId: me, text: parts.join(' · '), status: i.status ?? null }] : cur.notes;
    const status = i.status ?? cur.status;
    await ctx.db.query(
      `UPDATE claims SET status=$2, notes=$3, message=COALESCE($4, message), channel=COALESCE($5, channel),
         sent_at = CASE WHEN $6 THEN $7::timestamptz ELSE sent_at END,
         resolved_at = CASE WHEN $2 = 'resolved' THEN COALESCE(resolved_at, $7::timestamptz) ELSE NULL END,
         updated_at=$7::timestamptz WHERE id=$1`,
      [i.id, status, JSON.stringify(notes), i.message ?? null, i.sentVia ?? null, !!i.sentVia, nowIso],
    );
    if (cur.orderId && parts.length) await addEvent(ctx.db, cur.orderId, me, 'note', null, 'event', `Réclamation ${cur.ref} : ${parts.join(' · ')}`.slice(0, 300));
    // « Perdue » on a « Relivrer » (the company said no): the parcel is an alert again
    if (i.status === 'lost' && cur.status !== 'lost' && cur.reason === 'relivrer') await relanceRefused(ctx, cur.orderId, i.note?.trim() || null);
    ctx.emit({ type: 'order', id: cur.orderId ?? undefined });
    return getClaim(ctx.db, i.id);
  }),

  /**
   * « Supprimer la réclamation » (admin only). One the courier holds through its API (ZR) is deleted there first: kept
   * there, it stayed open and ZR refused every new réclamation on the parcel, « Relivrer » too (« already an open
   * claim », the owner, 1 Dec 2026: « the delete button does not delete réclamation in ZR, that's the problem »). The
   * courier says no: nothing is deleted, and its answer is shown. Another réclamation here still follows the same one
   * at the courier (joinOpenClaim): in Pilotix only, the courier keeps it for that one (never open there unseen here).
   * Any other réclamation: in Pilotix only, as before.
   */
  'suivi.claimDelete': proc([], z.object({ id }), async (ctx, i) => {
    if (!ctx.session.isAdmin) throw bad('Seul un administrateur peut supprimer une réclamation');
    const cur = await getClaim(ctx.db, i.id);
    const atCourier = !!(cur.viaApi && cur.extId && cur.companyId && !cur.sharedRef);
    const name = cur.companyName ?? 'la société';
    // the demo has no courier: its fake ZR réclamation goes with it
    if (atCourier && ctx.server)
      try {
        await ctx.server.courier('claimDelete', { companyId: cur.companyId, extId: cur.extId }, ctx);
      } catch (e: any) {
        throw bad(`${cur.ref} : rien n’est supprimé. ${String(e?.message ?? 'Erreur')}`.slice(0, 400));
      }
    await ctx.db.query('DELETE FROM claims WHERE id = $1', [i.id]);
    // never brought back in from the courier (one it still lists after its delete, or kept there before 1 Dec 2026);
    // one another réclamation here follows is already here
    if (cur.extId && cur.companyId && !cur.sharedRef) {
      const gone: string[] = (await readJson(ctx.db, GONE_KEY)) ?? [];
      await writeJson(ctx.db, GONE_KEY, [...gone, `${cur.companyId}:${cur.extId}`].slice(-5000));
    }
    const where = atCourier ? `dans Pilotix et chez ${name}` : cur.sharedRef ? `dans Pilotix seulement : ${name} la garde pour ${cur.sharedRef}` : 'dans Pilotix seulement';
    if (cur.orderId) await addEvent(ctx.db, cur.orderId, ctx.session.profile.id, 'note', null, 'event', `Réclamation ${cur.ref} supprimée (${where})`.slice(0, 300));
    ctx.emit({ type: 'order', id: cur.orderId ?? undefined });
    return { ok: true };
  }),
};

