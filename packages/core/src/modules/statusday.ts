// « Date de changement de statut » (the owner's rules, 27 and 30 Nov 2026): a finished order is counted — in the stats
// and in the « Du / Au » of its list — on the day it reached that status: never its creation day, never its last change
// of any kind. SQL on an orders row; an order without that step in its history (an old or imported one) falls back on
// its date columns, then on its last change.
// A day read from the history costs a lookup per order, so a period [from, to) first narrows the orders with a « hint »:
// a cheap condition that every order of the period meets (a date in the period, or a step of its history in it).
import { swapAtSql } from './courierfees';
import { SQL_FOLLOW_BACK } from '@pilotix/shared';

const ANNULE = `('returning','returned','cancelled')`;
/** `x` within [from, to): `from` / `to` are SQL placeholders or literals, either may be missing. */
export const betweenSql = (x: string, from?: string, to?: string) =>
  [from && `${x} >= ${from}`, to && `${x} < ${to}`].filter(Boolean).join(' AND ') || 'true';

/**
 * The day a parcel's delivery was cancelled (« Annulée »): the last time it went into returning, returned or cancelled
 * from another status. Not the day it is back at the depot (a parcel its company cancelled keeps that day when the depot
 * receives it), and a parcel cancelled again after going back on the road counts on its new day (review, 30 Nov 2026).
 */
export const cancelDaySql = (o = 'o') => `coalesce((SELECT max(e.at) FROM order_events e WHERE e.order_id = ${o}.id
    AND e.kind = 'follow_status' AND e.to_value IN ${ANNULE} AND coalesce(e.from_value, '') NOT IN ${ANNULE}
    AND e.at >= ${o}.created_at), ${o}.returning_at, ${o}.returned_at, ${o}.updated_at)`;

/**
 * The parcels cancelled (cancelDaySql) in [from, to). The day costs a lookup in the history per parcel: here it is read
 * once, and only for the parcels the hint keeps — written as two conditions beside the hint, Postgres read it twice for
 * every parcel that ever came back (ledger S-06: 420 ms on a 50,000-order shop, docs/slow-queries.md). OFFSET 0 keeps it so.
 */
export const cancelledInSql = (o: string, from: string, to: string) =>
  `${o}.id IN (SELECT d.id FROM (SELECT b.id, ${cancelDaySql('b')} AS day FROM orders b
    WHERE b.follow_status IN (${SQL_FOLLOW_BACK}) AND ${followChangedHintSql('b', from, to)} OFFSET 0) d WHERE ${betweenSql('d.day', from, to)})`;

/** The day an order's confirmation status last changed (cancelled, fake, wrong number…). */
export const confDaySql = (o = 'o') =>
  `coalesce((SELECT max(e.at) FROM order_events e WHERE e.order_id = ${o}.id AND e.kind = 'conf_status' AND e.at >= ${o}.created_at), ${o}.updated_at)`;

/** The day a parcel got its current delivery status (lost, exchanged, cancelled by its company…). */
export const followDaySql = (o = 'o') =>
  `coalesce((SELECT max(e.at) FROM order_events e WHERE e.order_id = ${o}.id AND e.kind = 'follow_status' AND e.to_value = ${o}.follow_status
    AND e.at >= ${o}.created_at), ${o}.updated_at)`;

/**
 * Hint: every order whose delivery status changed in [from, to) (delivered, cancelled, swapped…) meets it; `also`: more
 * date columns of the order (the stats add shipped_at). One semi-join Postgres can hash: never put it inside an OR —
 * there a big list of steps is read again for every order (review, 30 Nov 2026). No start: no hint (the whole history).
 */
export const followChangedHintSql = (o: string, from?: string, to?: string, also: string[] = []) =>
  !from
    ? 'true'
    : `${o}.id IN (SELECT e.order_id FROM order_events e WHERE e.kind = 'follow_status' AND ${betweenSql('e.at', from, to)}
    UNION SELECT h.id FROM orders h WHERE ${['delivered_at', 'returning_at', 'returned_at', 'updated_at', ...also].map((c) => `(${betweenSql(`h.${c}`, from, to)})`).join(' OR ')})`;

/** Hint: every order whose confirmation status changed in [from, to) meets it (a semi-join, like followChangedHintSql). */
export const confChangedHintSql = (o: string, from?: string, to?: string) =>
  !from
    ? 'true'
    : `${o}.id IN (SELECT e.order_id FROM order_events e WHERE e.kind = 'conf_status' AND ${betweenSql('e.at', from, to)}
    UNION SELECT h.id FROM orders h WHERE ${betweenSql('h.updated_at', from, to)})`;

const SWAPPED = (o: string) => `(${o}.follow_status = 'cancelled' AND ${o}.sub_status = 'annule_swappe')`;
/**
 * How a parcel's delivery ended (null: not ended — on the road, or never sent): delivered; exchange (given to another
 * customer, or exchanged); return (cancelled: on its way back or back); other (lost, cancelled by its company after it
 * left). Suivi › Statistiques and Terminé count with it (the owner's rule, 30 Nov 2026: « same »).
 */
export const deliveryOutcomeSql = (o = 'o') => `CASE
    WHEN ${o}.follow_status = 'delivered' THEN 'delivered'
    WHEN ${SWAPPED(o)} OR ${o}.follow_status = 'exchanged' THEN 'exchange'
    WHEN ${o}.follow_status IN (${SQL_FOLLOW_BACK}) THEN 'return'
    WHEN ${o}.follow_status IN ('lost','cancelled') AND ${o}.shipped_at IS NOT NULL THEN 'other'
  END`;
/** The day that delivery ended (null: not ended), as deliveryOutcomeSql reads it. */
export const deliveryDoneSql = (o = 'o') => `CASE
    WHEN ${o}.follow_status = 'delivered' THEN ${o}.delivered_at
    WHEN ${o}.follow_status IN (${SQL_FOLLOW_BACK}) THEN ${cancelDaySql(o)}
    WHEN ${SWAPPED(o)} THEN coalesce(${swapAtSql(o)}, ${followDaySql(o)})
    WHEN ${o}.follow_status = 'exchanged' THEN ${followDaySql(o)}
    WHEN ${o}.follow_status IN ('lost','cancelled') AND ${o}.shipped_at IS NOT NULL THEN ${followDaySql(o)}
  END`;
