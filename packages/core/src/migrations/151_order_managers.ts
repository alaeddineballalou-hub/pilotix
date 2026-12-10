// « Agent manager » in its own box (the owner, 10 Dec 2026: « we have two affectations, to the agent manager and to the
// agent: when we assign to the agent manager we do not assign him as agent confirmation »). An order keeps the agent
// manager it was given to (Confirmation: conf_manager_id; Suivi: follow_manager_id) apart from its agent (agent_id,
// follow_agent_id). Only two empty columns and their indexes are added, and the views over orders take them; nothing
// already there changes. Safe to run on any server (IF NOT EXISTS, OR REPLACE).
export default `
ALTER TABLE orders ADD COLUMN IF NOT EXISTS conf_manager_id bigint;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS follow_manager_id bigint;
CREATE INDEX IF NOT EXISTS orders_conf_manager_idx ON orders (conf_manager_id) WHERE conf_manager_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS orders_follow_manager_idx ON orders (follow_manager_id) WHERE follow_manager_id IS NOT NULL;
-- the two views over orders take the new columns (as 149_reorder)
CREATE OR REPLACE VIEW sales WITH (security_invoker = on) AS SELECT * FROM orders WHERE NOT is_exchange;
CREATE OR REPLACE VIEW ticket_parcels WITH (security_invoker = on) AS SELECT * FROM orders WHERE is_exchange;
`;
