// « Date de changement de statut » (the owner's rules, 27 and 30 Nov 2026): a finished order is counted — in the stats
// and in the « Du / Au » of its list — on the day it reached that status: never its creation day, never its last change
// of any kind. SQL on an orders row (alias `o`); an old order without that step falls back on its last change.

/** The day a parcel's delivery was cancelled (« Annulée »: its return started), not the day it is back at the depot. */
export const cancelDaySql = (o = 'o') => `coalesce(${o}.returning_at, ${o}.returned_at, ${o}.updated_at)`;

/** The day an order's confirmation status last changed (cancelled, fake, wrong number…). */
export const confDaySql = (o = 'o') =>
  `coalesce((SELECT max(e.at) FROM order_events e WHERE e.order_id = ${o}.id AND e.kind = 'conf_status'), ${o}.updated_at)`;

/** The day a parcel got its current delivery status (lost, cancelled by its company…). */
export const followDaySql = (o = 'o') =>
  `coalesce((SELECT max(e.at) FROM order_events e WHERE e.order_id = ${o}.id AND e.kind = 'follow_status' AND e.to_value = ${o}.follow_status), ${o}.updated_at)`;
