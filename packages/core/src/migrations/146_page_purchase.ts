// Landing pages › a page (1 Dec 2026), like « Où vit cette page »: when its orders count as Meta's Purchase
// (purchase_at: 'order' | 'confirmed') and whether its abandoned orders count (abandoned_purchase: 'count' | 'skip').
// NULL = as the shop chose (Réglages › Pixel Meta).
export default `
ALTER TABLE landing_pages ADD COLUMN IF NOT EXISTS purchase_at text;
ALTER TABLE landing_pages ADD COLUMN IF NOT EXISTS abandoned_purchase text;
`;
