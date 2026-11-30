// « Date de changement de statut » (the owner's rules, 27 and 30 Nov 2026): a finished order is counted — in the stats
// and in the « Du / Au » of its list — on the day it reached that status: never its creation day, never its last change
// of any kind. SQL on an orders row; an order without that step in its history (an old or imported one) falls back on
// its date columns, then on its last change.
// A day read from the history costs a lookup per order, so a period [from, to) first narrows the orders with a « hint »:
// a cheap condition that every order of the period meets (a date in the period, or a step of its history in it).

const ANNULE = `('returning','returned','cancelled')`;
/** `x` within [from, to): `from` / `to` are SQL placeholders or literals, either may be missing. */
export const betweenSql = (x: string, from?: string, to?: string) =>
  [from && `${x} >= ${from}`, to && `${x} < ${to}`].filter(Boolean).join(' AND ') || 'true';
const stepIn = (o: string, kind: string, from?: string, to?: string) =>
  `${o}.id IN (SELECT e.order_id FROM order_events e WHERE e.kind = '${kind}' AND ${betweenSql('e.at', from, to)})`;

/**
 * The day a parcel's delivery was cancelled (« Annulée »): the last time it went into returning, returned or cancelled
 * from another status. Not the day it is back at the depot (a parcel its company cancelled keeps that day when the depot
 * receives it), and a parcel cancelled again after going back on the road counts on its new day (review, 30 Nov 2026).
 */
export const cancelDaySql = (o = 'o') => `coalesce((SELECT max(e.at) FROM order_events e WHERE e.order_id = ${o}.id
    AND e.kind = 'follow_status' AND e.to_value IN ${ANNULE} AND coalesce(e.from_value, '') NOT IN ${ANNULE}
    AND e.at >= ${o}.created_at), ${o}.returning_at, ${o}.returned_at, ${o}.updated_at)`;

/** The day an order's confirmation status last changed (cancelled, fake, wrong number…). */
export const confDaySql = (o = 'o') =>
  `coalesce((SELECT max(e.at) FROM order_events e WHERE e.order_id = ${o}.id AND e.kind = 'conf_status' AND e.at >= ${o}.created_at), ${o}.updated_at)`;

/** The day a parcel got its current delivery status (lost, exchanged, cancelled by its company…). */
export const followDaySql = (o = 'o') =>
  `coalesce((SELECT max(e.at) FROM order_events e WHERE e.order_id = ${o}.id AND e.kind = 'follow_status' AND e.to_value = ${o}.follow_status
    AND e.at >= ${o}.created_at), ${o}.updated_at)`;

/** Hint: every order whose delivery status changed in [from, to) (delivered, cancelled, swapped…) meets it. */
export const followChangedHintSql = (o: string, from?: string, to?: string) =>
  `(${stepIn(o, 'follow_status', from, to)} OR (${betweenSql(`${o}.delivered_at`, from, to)}) OR (${betweenSql(`${o}.returning_at`, from, to)})
    OR (${betweenSql(`${o}.returned_at`, from, to)}) OR (${betweenSql(`${o}.updated_at`, from, to)}))`;

/** Hint: every order whose confirmation status changed in [from, to) meets it. */
export const confChangedHintSql = (o: string, from?: string, to?: string) =>
  `(${stepIn(o, 'conf_status', from, to)} OR (${betweenSql(`${o}.updated_at`, from, to)}))`;
