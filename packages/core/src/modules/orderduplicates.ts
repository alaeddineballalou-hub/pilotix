// A duplicate shipment is an operational issue, not a fraud verdict. The same
// normalized phone and physical product cannot have two active confirmed sales.
import type { Db } from '../db';
import { SQL_CONF_CONFIRMED, SQL_FOLLOW_FINAL } from '@pilotix/shared';

export const activeDuplicateSql = (a: string) => `${a}.conf_status IN (${SQL_CONF_CONFIRMED})
  AND (${a}.follow_status IS NULL OR ${a}.follow_status NOT IN (${SQL_FOLLOW_FINAL}))`;

/** Creation already holds the customer's row via its upsert. Confirmation must
 * hold the same row lock before calling this, so parallel confirmations serialize. */
export async function activeDuplicate(db: Db, phone: string, products: number[], exclude = 0): Promise<string | null> {
  if (!products.length) return null;
  const r = (await db.query(
    `SELECT d.ref FROM sales d WHERE d.phone = $1 AND d.id <> $3 AND ${activeDuplicateSql('d')}
       AND EXISTS (SELECT 1 FROM order_items i JOIN products p ON p.id = i.product_id
         WHERE i.order_id = d.id AND NOT p.is_service AND i.product_id = ANY($2::bigint[]))
       ORDER BY (d.shipped_at IS NOT NULL) DESC, d.id LIMIT 1`,
    [phone, products, exclude],
  ))[0];
  return r ? String(r.ref) : null;
}

/** At dispatch, preserve the order already sent, or the oldest active order if
 * neither has left. Do not interfere with SAV or incoming courier status sync. */
export async function precedingDuplicate(db: Db, orderId: number): Promise<string | null> {
  const r = (await db.query(
    `SELECT d.ref FROM sales o JOIN sales d ON d.phone = o.phone AND d.id <> o.id
      WHERE o.id = $1 AND o.shipped_at IS NULL AND ${activeDuplicateSql('d')}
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
