// « Erreur de qui ? »: one error per SAV ticket (the owner, 12 Dec 2026, « 3 »): two tickets of the same order each keep
// their own error. An order's line without a ticket (a return, a swap, the Suivi's « Mauvaise quantité ») stays one per
// order. The key becomes the order and its ticket (none = 0). On the live server (shared tables) ids are per shop: the
// new key starts with shop_id there, and the old one, (shop_id, order_id), keeps its name. Made before the old key goes,
// so the lines are never without one. Safe to run on any server (IF EXISTS / IF NOT EXISTS).
export default `
DO $ft$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = 'order_faults'::regclass AND attname = 'shop_id' AND NOT attisdropped) THEN
    EXECUTE 'CREATE UNIQUE INDEX IF NOT EXISTS order_faults_order_ticket ON order_faults (shop_id, order_id, (COALESCE(ticket_id, 0)))';
    EXECUTE 'CREATE INDEX IF NOT EXISTS order_faults_ticket ON order_faults (shop_id, ticket_id) WHERE ticket_id IS NOT NULL';
  ELSE
    EXECUTE 'CREATE UNIQUE INDEX IF NOT EXISTS order_faults_order_ticket ON order_faults (order_id, (COALESCE(ticket_id, 0)))';
    EXECUTE 'CREATE INDEX IF NOT EXISTS order_faults_ticket ON order_faults (ticket_id) WHERE ticket_id IS NOT NULL';
  END IF;
END $ft$;
ALTER TABLE order_faults DROP CONSTRAINT IF EXISTS order_faults_order_id_key;
`;
