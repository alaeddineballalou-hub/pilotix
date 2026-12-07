// Double vérification of purchases and new products (the owner, 7 Dec 2026): what someone without the right « Achats sans
// validation » enters waits for the « OK, j'accepte » of someone with « Valider les achats » (modules/approval.ts).
// purchases.approval: NULL = received (its stock is in), 'pending' = waiting for the OK, 'refused' = sent back to the one
// who entered it with a reason. purchases.pending keeps what happens at the OK (payment, its caisse, lots, new prices).
// products.approval: NULL = as before, 'pending' / 'refused' = kept off sale until the OK. Safe on any server.
export default `
ALTER TABLE purchases ADD COLUMN IF NOT EXISTS approval text;
ALTER TABLE purchases ADD COLUMN IF NOT EXISTS approval_note text NOT NULL DEFAULT '';
ALTER TABLE purchases ADD COLUMN IF NOT EXISTS approval_by bigint;
ALTER TABLE purchases ADD COLUMN IF NOT EXISTS approval_at timestamptz;
ALTER TABLE purchases ADD COLUMN IF NOT EXISTS pending jsonb;
CREATE INDEX IF NOT EXISTS purchases_approval ON purchases (approval) WHERE approval IS NOT NULL;
ALTER TABLE products ADD COLUMN IF NOT EXISTS approval text;
ALTER TABLE products ADD COLUMN IF NOT EXISTS approval_note text NOT NULL DEFAULT '';
ALTER TABLE products ADD COLUMN IF NOT EXISTS approval_from bigint;
ALTER TABLE products ADD COLUMN IF NOT EXISTS approval_by bigint;
ALTER TABLE products ADD COLUMN IF NOT EXISTS approval_at timestamptz;
CREATE INDEX IF NOT EXISTS products_approval ON products (approval) WHERE approval IS NOT NULL;
`;
