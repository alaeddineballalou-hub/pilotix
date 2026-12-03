// ZR's own answer « can this parcel be swapped now » (its « swap.isEligibleForSwap »), kept at each reading of the parcel
// (modules/delivery.ts › syncCompany). Suivi › Swap follows it (shared/swap.ts › swapWayOf): the owner, 3 Dec 2026 —
// Pilotix listed 8 parcels in Swap, ZR 7: 16-S9ZRCA7RJ0-ZR and 16-18SEDOHBEF-ZR were already going back, at ZR's
// sorting center, where ZR writes « Confirmé au bureau » too. NULL: the company has not said (yet, or never): Pilotix's
// reading of its words decides, as before.
// Safe to run on any server (IF NOT EXISTS). The two views keep exactly the columns of orders, read with the reader's
// own filter (as 143_commune_links).
export default `
ALTER TABLE orders ADD COLUMN IF NOT EXISTS ext_swap_ok boolean;
CREATE OR REPLACE VIEW sales WITH (security_invoker = on) AS SELECT * FROM orders WHERE NOT is_exchange;
CREATE OR REPLACE VIEW ticket_parcels WITH (security_invoker = on) AS SELECT * FROM orders WHERE is_exchange;
`;
