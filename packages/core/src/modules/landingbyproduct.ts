// Landing pages › Abandonnées › « Par produit » (the owner's choice 5 « Taux », 2 Dec 2026): the cards' numbers, one line
// per product. A cart belongs to the product of its form (landing_leads.product_id); an order made from a cart to the product
// of the cart it came from (the newest one pointing at it), else to its first line (an order marked by hand has no cart).
// Counted exactly like the cards above it (landing.leads): « Paniers » is the « Toutes » list, « À traiter », « Ajoutées »
// the two first cards, and what the cart orders became (`came` 'abandoned' / 'recovered') the « Confirmées », « Livrées »
// and « Argent sauvé » cards. Leaf module: no import of another module of ./modules but landingquery.
import { SQL_CONF_CONFIRMED, SQL_FOLLOW_DELIVERED } from '@pilotix/shared';
import { Db, num, numOrNull } from '../db';
import { ABANDONED } from './landingquery';

export type LeadProductRow = {
  productId: number | null;
  name: string;
  photo: string | null;
  variants: number;
  /** every cart the client left (the « Toutes » list) */
  carts: number;
  /** still to handle (« À traiter ») */
  abandoned: number;
  /** turned into an order (« Ajoutées aux commandes ») */
  converted: number;
  /** set aside (« Écartées ») */
  dismissed: number;
  /** the cart orders: how many, confirmed (any later state), delivered and their money */
  orders: number;
  confirmed: number;
  delivered: number;
  deliveredValue: number;
};

/** `cut` = the cutoff of landing.leads (abandonCutoff): a form older than it without an order is an abandoned cart */
export async function leadsByProduct(db: Db, cut: string): Promise<LeadProductRow[]> {
  const carts = await db.query(
    `SELECT a.product_id,
            count(*) FILTER (WHERE a.abandoned_at IS NOT NULL OR a.status = 'dismissed' OR (a.status = 'open' AND a.last_at < $1::timestamptz))::int AS carts,
            count(*) FILTER (WHERE ${ABANDONED('$1::timestamptz')})::int AS abandoned,
            count(*) FILTER (WHERE a.status = 'converted' AND a.abandoned_at IS NOT NULL)::int AS converted,
            count(*) FILTER (WHERE a.status = 'dismissed')::int AS dismissed
     FROM landing_leads a WHERE a.status <> 'blocked'
     GROUP BY a.product_id`,
    [cut],
  );
  const won = await db.query(
    `SELECT COALESCE(l.product_id, i.product_id) AS product_id,
            count(*)::int AS orders,
            count(*) FILTER (WHERE o.conf_status IN (${SQL_CONF_CONFIRMED}))::int AS confirmed,
            count(*) FILTER (WHERE o.follow_status IN (${SQL_FOLLOW_DELIVERED}))::int AS delivered,
            COALESCE(sum(o.total) FILTER (WHERE o.follow_status IN (${SQL_FOLLOW_DELIVERED})), 0)::bigint AS delivered_value
     FROM sales o
     LEFT JOIN LATERAL (SELECT y.product_id FROM landing_leads y WHERE y.order_id = o.id ORDER BY y.id DESC LIMIT 1) l ON true
     LEFT JOIN LATERAL (SELECT oi.product_id FROM order_items oi WHERE oi.order_id = o.id ORDER BY oi.id LIMIT 1) i ON true
     WHERE o.came IN ('abandoned','recovered')
     GROUP BY 1`,
  );
  const by = new Map<string, LeadProductRow>();
  const row = (id: unknown): LeadProductRow => {
    const productId = numOrNull(id);
    const key = productId === null ? '-' : String(productId);
    let r = by.get(key);
    if (!r) {
      r = { productId, name: '', photo: null, variants: 0, carts: 0, abandoned: 0, converted: 0, dismissed: 0, orders: 0, confirmed: 0, delivered: 0, deliveredValue: 0 };
      by.set(key, r);
    }
    return r;
  };
  for (const c of carts) Object.assign(row(c.product_id), { carts: num(c.carts), abandoned: num(c.abandoned), converted: num(c.converted), dismissed: num(c.dismissed) });
  for (const w of won) Object.assign(row(w.product_id), { orders: num(w.orders), confirmed: num(w.confirmed), delivered: num(w.delivered), deliveredValue: num(w.delivered_value) });
  // a product whose forms were all sent (no cart, no cart order) has nothing to show here
  const out = [...by.values()].filter((r) => r.carts || r.abandoned || r.converted || r.dismissed || r.orders);
  const ids = out.map((r) => r.productId).filter((x): x is number => x !== null);
  if (ids.length) {
    const ps = await db.query(
      `SELECT p.id, p.name, p.photo, (SELECT count(*)::int FROM product_variants v WHERE v.product_id = p.id) AS variants
       FROM products p WHERE p.id = ANY($1)`,
      [ids],
    );
    const pm = new Map<number, any>(ps.map((p: any) => [num(p.id), p] as [number, any]));
    for (const r of out) {
      const p: any = r.productId === null ? null : pm.get(r.productId);
      if (p) Object.assign(r, { name: String(p.name ?? ''), photo: (p.photo as string | null) || null, variants: num(p.variants) });
    }
  }
  return out.sort((a, b) => b.carts - a.carts || b.orders - a.orders || b.deliveredValue - a.deliveredValue || a.name.localeCompare(b.name, 'fr'));
}
