// Each SAV exchange parcel keeps its own link to the ticket that made it (the owner, 12 Dec 2026, « 2 »): « Rouvrir le
// ticket » let the parcel go, and the depot's scan of the old product that parcel took back no longer knew what came
// back (a broken product went to the stock sold again, a parts parcel to « put back »). orders.sav_ticket_id: the ticket;
// sav_ex_kind / sav_ex_back: that exchange's kind and what comes back — kept on the parcel, even when its ticket is
// reopened or makes a new exchange. The parcels linked today get theirs from their ticket (on the live server, with its
// shop: ids are per shop there). Safe to run on any server (IF NOT EXISTS); the two views keep exactly the columns of
// orders (as 149_reorder).
export default `
ALTER TABLE orders ADD COLUMN IF NOT EXISTS sav_ticket_id bigint;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS sav_ex_kind text;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS sav_ex_back jsonb;
DO $ex$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = 'orders'::regclass AND attname = 'shop_id' AND NOT attisdropped)
     AND EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = 'complaints'::regclass AND attname = 'shop_id' AND NOT attisdropped) THEN
    EXECUTE 'UPDATE orders o SET sav_ticket_id = c.id, sav_ex_kind = c.exchange_kind, sav_ex_back = c.exchange_back
               FROM complaints c WHERE c.exchange_order_id = o.id AND c.shop_id = o.shop_id AND o.sav_ticket_id IS NULL';
  ELSE
    EXECUTE 'UPDATE orders o SET sav_ticket_id = c.id, sav_ex_kind = c.exchange_kind, sav_ex_back = c.exchange_back
               FROM complaints c WHERE c.exchange_order_id = o.id AND o.sav_ticket_id IS NULL';
  END IF;
END $ex$;
CREATE OR REPLACE VIEW sales WITH (security_invoker = on) AS SELECT * FROM orders WHERE NOT is_exchange;
CREATE OR REPLACE VIEW ticket_parcels WITH (security_invoker = on) AS SELECT * FROM orders WHERE is_exchange;
`;
