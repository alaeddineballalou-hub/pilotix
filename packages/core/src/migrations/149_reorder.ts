// « Recommander » (Suivi, the owner, 8 Dec 2026; shared/reorder.ts, modules/reorder.ts).
// - orders.reorder_of: the order a relaunched order replaces (one relaunch per customer's order);
// - orders.no_conf_pay: its fault was the Confirmation's, its delivery never pays the confirmation (modules/pay.ts);
// - parcel_contents: what is really in a parcel the customer refused (wrong quantity, colour or article), or that it came
//   back damaged. Its return puts back what is really in it (damaged: into the broken stock), and Suivi › Swap looks for
//   a customer asking for exactly that (modules/suivi.ts). On the live server (shared tables), tenantization adds shop_id
//   to this table and to its key, like every other (no link to orders: there its key is (shop_id, id)).
// Safe to run on any server (IF NOT EXISTS). The two views keep exactly the columns of orders (as 147_zr_swap_ok).
export default `
ALTER TABLE orders ADD COLUMN IF NOT EXISTS reorder_of bigint;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS no_conf_pay boolean NOT NULL DEFAULT false;
CREATE INDEX IF NOT EXISTS orders_reorder_of ON orders (reorder_of) WHERE reorder_of IS NOT NULL;
CREATE TABLE IF NOT EXISTS parcel_contents (
  order_id   bigint      PRIMARY KEY,
  reason     text        NOT NULL,
  items      jsonb       NOT NULL DEFAULT '[]'::jsonb,
  damaged    boolean     NOT NULL DEFAULT false,
  created_by bigint,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE OR REPLACE VIEW sales WITH (security_invoker = on) AS SELECT * FROM orders WHERE NOT is_exchange;
CREATE OR REPLACE VIEW ticket_parcels WITH (security_invoker = on) AS SELECT * FROM orders WHERE is_exchange;
`;
