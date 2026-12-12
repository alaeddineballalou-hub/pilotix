// Each SAV exchange parcel keeps its own link to the ticket that made it (the owner, 12 Dec 2026, « 2 »): « Rouvrir le
// ticket » let the parcel go, and the depot's scan of the old product that parcel took back no longer knew what came
// back (a broken product went to the stock sold again, a parts parcel to « put back »). orders.sav_ticket_id: the ticket;
// sav_ex_kind / sav_ex_back: that exchange's kind and what comes back — kept on the parcel, even when its ticket is
// reopened or makes a new exchange. The parcels linked today get theirs from their ticket (the newest one, as the scan
// read it). A parcel its ticket already let go (reopened before this step) is found again by its note « SAV <ticket> — … »
// (sav.ts › createExchangeLocked) and its first order: it gets its ticket (the problem: a defect goes to the broken
// stock), and the ticket's kind and return lines only if the ticket made no exchange since (else they are the new
// parcel's: unknown, the scan checks its lines). On the live server, with its shop (ids are per shop there). Safe to run
// on any server (IF NOT EXISTS, only parcels without a ticket yet); the two views keep exactly the columns of orders
// (as 149_reorder).
export default `
ALTER TABLE orders ADD COLUMN IF NOT EXISTS sav_ticket_id bigint;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS sav_ex_kind text;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS sav_ex_back jsonb;
DO $ex$
DECLARE
  shared boolean := EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = 'orders'::regclass AND attname = 'shop_id' AND NOT attisdropped)
    AND EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = 'complaints'::regclass AND attname = 'shop_id' AND NOT attisdropped);
BEGIN
  IF shared THEN
    EXECUTE 'UPDATE orders o SET sav_ticket_id = c.id, sav_ex_kind = c.exchange_kind, sav_ex_back = c.exchange_back
               FROM (SELECT DISTINCT ON (shop_id, exchange_order_id) shop_id, id, exchange_order_id, exchange_kind, exchange_back
                       FROM complaints WHERE exchange_order_id IS NOT NULL ORDER BY shop_id, exchange_order_id, id DESC) c
              WHERE c.exchange_order_id = o.id AND c.shop_id = o.shop_id AND o.sav_ticket_id IS NULL';
    EXECUTE 'UPDATE orders o SET sav_ticket_id = c.id,
                 sav_ex_kind = CASE WHEN c.exchange_order_id IS NULL THEN c.exchange_kind END,
                 sav_ex_back = CASE WHEN c.exchange_order_id IS NULL THEN c.exchange_back END
               FROM complaints c
              WHERE o.is_exchange AND o.sav_ticket_id IS NULL AND c.shop_id = o.shop_id AND c.order_id = o.original_order_id
                AND o.internal_note LIKE ''SAV '' || c.ref || '' —%''';
  ELSE
    EXECUTE 'UPDATE orders o SET sav_ticket_id = c.id, sav_ex_kind = c.exchange_kind, sav_ex_back = c.exchange_back
               FROM (SELECT DISTINCT ON (exchange_order_id) id, exchange_order_id, exchange_kind, exchange_back
                       FROM complaints WHERE exchange_order_id IS NOT NULL ORDER BY exchange_order_id, id DESC) c
              WHERE c.exchange_order_id = o.id AND o.sav_ticket_id IS NULL';
    EXECUTE 'UPDATE orders o SET sav_ticket_id = c.id,
                 sav_ex_kind = CASE WHEN c.exchange_order_id IS NULL THEN c.exchange_kind END,
                 sav_ex_back = CASE WHEN c.exchange_order_id IS NULL THEN c.exchange_back END
               FROM complaints c
              WHERE o.is_exchange AND o.sav_ticket_id IS NULL AND c.order_id = o.original_order_id
                AND o.internal_note LIKE ''SAV '' || c.ref || '' —%''';
  END IF;
END $ex$;
CREATE OR REPLACE VIEW sales WITH (security_invoker = on) AS SELECT * FROM orders WHERE NOT is_exchange;
CREATE OR REPLACE VIEW ticket_parcels WITH (security_invoker = on) AS SELECT * FROM orders WHERE is_exchange;
`;
