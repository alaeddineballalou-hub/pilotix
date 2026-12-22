// A product, a colour or a size changed is never an upsell, even a dearer one (the owner, 10 Dec 2026 for the pay, and
// 22 Dec 2026 for the stats and the mark: « remove this it does not count as upsell we count confirmation more for that
// product only »). Orders are counted by shared upsellOf from now on; this step counts again, by the same rule
// (extraPieces), the orders already marked: the pieces above what the customer first ordered, a product changed taking
// the new products' pieces first; at their price, never more than what the order's upsell was. It only takes marks and
// money away, never adds any; the lines, prices and totals do not change. On the live server, each order with its shop
// (ids are per shop there). Safe to run again: the same answer.
const sql = (shop: boolean) => {
  const s = shop ? 'shop_id, ' : '';
  const on = (a: string, b: string) => (shop ? `${a}.shop_id = ${b}.shop_id AND ` : '');
  const g = (a: string) => (shop ? `${a}.shop_id, ` : '');
  return `
WITH ord AS (
  SELECT ${s}id, upsell_value, orig_items FROM orders WHERE NOT is_exchange AND (has_upsell OR upsell_value > 0) AND orig_items IS NOT NULL
), orig AS (
  SELECT ${g('o')}o.id AS order_id, (x->>'productId')::bigint AS pid, (x->>'variantId')::bigint AS vid, (x->>'qty')::int AS qty
    FROM ord o CROSS JOIN LATERAL jsonb_array_elements(o.orig_items) x
   WHERE (x->>'qty')::int > 0 AND (x->>'unitPrice')::int > 0
     AND NOT EXISTS (SELECT 1 FROM products p WHERE ${on('p', 'o')}p.id = (x->>'productId')::bigint AND p.is_service)
), live AS (
  SELECT ${g('o')}o.id AS order_id, i.id AS item_id, i.product_id AS pid, i.variant_id AS vid, i.qty, i.unit_price
    FROM ord o JOIN order_items i ON ${on('i', 'o')}i.order_id = o.id
   WHERE i.qty > 0 AND i.unit_price > 0
     AND NOT EXISTS (SELECT 1 FROM products p WHERE ${on('p', 'o')}p.id = i.product_id AND p.is_service)
), op AS (
  SELECT ${s}order_id, pid, sum(qty) AS q FROM orig GROUP BY ${s}order_id, pid
), lp AS (
  SELECT ${s}order_id, pid, sum(qty) AS q, round(sum(qty * unit_price)::numeric / sum(qty)) AS price, min(item_id) AS at FROM live GROUP BY ${s}order_id, pid
), gone AS (
  SELECT ${g('a')}a.order_id, sum(greatest(0, a.q - coalesce(b.q, 0))) AS n
    FROM op a LEFT JOIN lp b ON ${on('b', 'a')}b.order_id = a.order_id AND b.pid = a.pid GROUP BY ${g('a')}a.order_id
), grew AS (
  SELECT ${g('b')}b.order_id, b.pid, b.price, b.q - coalesce(a.q, 0) AS more,
         coalesce(sum(b.q - coalesce(a.q, 0)) OVER (PARTITION BY ${g('b')}b.order_id ORDER BY (a.pid IS NULL) DESC, b.at ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING), 0) AS before
    FROM lp b LEFT JOIN op a ON ${on('a', 'b')}a.order_id = b.order_id AND a.pid = b.pid
   WHERE b.q > coalesce(a.q, 0)
), extra AS (
  SELECT ${g('w')}w.order_id, w.pid, w.price, w.more - least(w.more, greatest(0, coalesce(n.n, 0) - w.before)) AS qty
    FROM grew w LEFT JOIN gone n ON ${on('n', 'w')}n.order_id = w.order_id
), val AS (
  SELECT ${g('o')}o.id AS order_id, greatest(0, least(o.upsell_value, coalesce((SELECT sum(e.price * e.qty) FROM extra e WHERE ${on('e', 'o')}e.order_id = o.id), 0)))::int AS v FROM ord o
), had AS (
  SELECT l.*, coalesce((SELECT sum(q.qty) FROM orig q WHERE ${on('q', 'l')}q.order_id = l.order_id AND q.pid = l.pid AND q.vid IS NOT DISTINCT FROM l.vid), 0) AS first FROM live l
), carry AS (
  SELECT ${g('h')}h.item_id, e.qty AS need,
         coalesce(sum(h.qty - h.first) OVER (PARTITION BY ${g('h')}h.order_id, h.pid ORDER BY (h.first > 0), h.item_id DESC ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING), 0) AS before
    FROM had h JOIN extra e ON ${on('e', 'h')}e.order_id = h.order_id AND e.pid = h.pid
    JOIN val v ON ${on('v', 'h')}v.order_id = h.order_id
   WHERE h.qty > h.first AND e.qty > 0 AND v.v > 0
), marks AS (
  UPDATE order_items i SET is_upsell = EXISTS (SELECT 1 FROM carry c WHERE ${on('c', 'i')}c.item_id = i.id AND c.before < c.need)
    FROM ord o WHERE ${on('o', 'i')}o.id = i.order_id RETURNING i.id
)
UPDATE orders o SET upsell_value = v.v, has_upsell = v.v > 0
  FROM val v WHERE ${on('v', 'o')}v.order_id = o.id AND (o.upsell_value <> v.v OR o.has_upsell <> (v.v > 0))`;
};

export const UPSELL_NO_SWAP = `
DO $up$
BEGIN
  IF (SELECT count(*) FROM pg_attribute WHERE attrelid IN ('orders'::regclass, 'order_items'::regclass, 'products'::regclass) AND attname = 'shop_id' AND NOT attisdropped) = 3 THEN
    EXECUTE $q$${sql(true)}$q$;
  ELSE
    EXECUTE $q$${sql(false)}$q$;
  END IF;
END $up$;
`;

export default UPSELL_NO_SWAP;
