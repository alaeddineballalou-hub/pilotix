// A duplicate shipment is an operational issue, not a fraud verdict. The same
// normalized phone and physical product cannot have two active confirmed sales.
import type { Db } from '../db';
import { SQL_CONF_CONFIRMED, SQL_FOLLOW_FINAL } from '@pilotix/shared';

export const activeDuplicateSql = (a: string) => `${a}.conf_status IN (${SQL_CONF_CONFIRMED})
  AND (${a}.follow_status IS NULL OR ${a}.follow_status NOT IN (${SQL_FOLLOW_FINAL}))`;

/**
 * The order the customer had before tapping Suivi's reactivation link (suivilink.ts, 1 Dec 2026): its parcel is coming
 * back (« En retour »), this new order replaces it — never its twin while it stays « En retour ». (Back on the road or
 * delivered after all, the rule above holds again.) `self`: the new order's id.
 */
const replacedSql = (d: string, self: string) => `NOT (${d}.follow_status = 'returning' AND EXISTS (SELECT 1 FROM order_events rx
  WHERE rx.order_id = ${self} AND rx.kind = 'note' AND rx.data->>'reactivatedFrom' = ${d}.id::text))`;

/**
 * « Garder les deux » (the owner, 3 Dec 2026): the agent compared the two orders and the client wants both. A note on
 * either order (data.dupKept = the other's id) frees the pair: no more « Doublon », no refusal at the confirmation or
 * at dispatch. `d`: the other order's alias, `self`: an expression of this order's id.
 */
export const notKeptBothSql = (d: string, self: string) => `NOT EXISTS (SELECT 1 FROM order_events kx WHERE kx.kind = 'note'
  AND ((kx.order_id = ${d}.id AND kx.data->>'dupKept' = (${self})::text) OR (kx.order_id = (${self}) AND kx.data->>'dupKept' = ${d}.id::text)))`;

/** Creation already holds the customer's row via its upsert. Confirmation must
 * hold the same row lock before calling this, so parallel confirmations serialize.
 * `replaced`: at creation, the order the new one replaces (Suivi's reactivation link), skipped while « En retour ». */
export async function activeDuplicate(db: Db, phone: string, products: number[], exclude = 0, replaced = 0): Promise<string | null> {
  if (!products.length) return null;
  const r = (await db.query(
    `SELECT d.ref FROM sales d WHERE d.phone = $1 AND d.id <> $3 AND ${activeDuplicateSql('d')} AND ${replacedSql('d', '$3')} AND ${notKeptBothSql('d', '$3::bigint')}
       AND NOT (d.id = $4 AND d.follow_status = 'returning')
       AND EXISTS (SELECT 1 FROM order_items i JOIN products p ON p.id = i.product_id
         WHERE i.order_id = d.id AND NOT p.is_service AND i.product_id = ANY($2::bigint[]))
       ORDER BY (d.shipped_at IS NOT NULL) DESC, d.id LIMIT 1`,
    [phone, products, exclude, replaced],
  ))[0];
  return r ? String(r.ref) : null;
}

/** At dispatch, preserve the order already sent, or the oldest active order if
 * neither has left. Do not interfere with SAV or incoming courier status sync. */
export async function precedingDuplicate(db: Db, orderId: number): Promise<string | null> {
  const r = (await db.query(
    `SELECT d.ref FROM sales o JOIN sales d ON d.phone = o.phone AND d.id <> o.id
      WHERE o.id = $1 AND o.shipped_at IS NULL AND ${activeDuplicateSql('d')} AND ${replacedSql('d', 'o.id')} AND ${notKeptBothSql('d', 'o.id')}
        AND (d.shipped_at IS NOT NULL OR d.tracking IS NOT NULL OR d.id < o.id)
        AND EXISTS (SELECT 1 FROM order_items i JOIN order_items j ON j.product_id = i.product_id
          JOIN products p ON p.id = i.product_id AND NOT p.is_service
          WHERE i.order_id = o.id AND j.order_id = d.id)
      ORDER BY (d.shipped_at IS NOT NULL) DESC, (d.tracking IS NOT NULL) DESC, d.id LIMIT 1`,
    [orderId],
  ))[0];
  return r ? String(r.ref) : null;
}

export const duplicateMessage = (ref: string) => `Doublon possible : ${ref} est une commande active du même produit. Vérifiez avec le client avant de poursuivre.`;
