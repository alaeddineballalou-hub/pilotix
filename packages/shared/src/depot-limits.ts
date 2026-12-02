// The limits of what a depot agent types in Dépôt (`web/pages/depot/*`): suppliers, purchases, transfers, inventories,
// making, the weight of a product or variant, a quantity typed in a stock box, and the reason of a cancelled pick-up.
// Checked by the server's zod schemas (`core/modules/stock.ts › SupplierInput`, `PurchaseInput`, `TransferManyInput`,
// `InventoryInput`, `making.make`; `catalog.ts › ProductInput`, variants; `dispatch.ts › depot.assignCancel`) and
// applied by the web forms. One place: change them here only.

export const DEPOT_LIMITS = {
  /** a supplier's name (`SupplierInput › name`) */
  supplierNameMax: 120,
  /** a supplier's phone (`SupplierInput › phone`) */
  supplierPhoneMax: 40,
  /** a supplier's address (`SupplierInput › address`) */
  supplierAddressMax: 300,
  /** the note on a supplier (`SupplierInput › note`) */
  supplierNoteMax: 500,
  /** the note of a stock move: purchase, transfer, inventory, making (`PurchaseInput`, `TransferManyInput`,
   * `InventoryInput`, `making.make` › note; `catalog.ts › MoveInput`, `TransferInput`, `stock.fixBroken`) */
  moveNoteMax: 300,
  /** a purchase line's lot number (`PurchaseInput › lines.lot`) */
  lotMax: 60,
  /** the name of an extra cost on a purchase (`PurchaseInput › extras.label`) */
  costLabelMax: 60,
  /** a quantity of stock: moved, bought, counted, broken pieces, an alert level (`stock.ts › qty`, `InventoryInput ›
   * counted`; `catalog.ts › MoveInput`, `TransferInput`, `stock.fixBroken`, alertQty, `catalog.setAlert`); the web's
   * stock boxes stop there too (`depot/stockui.tsx › toInt`) */
  qtyMax: 1_000_000,
  /** a product's or a variant's weight in kg (`catalog.ts › ProductInput`, variants › weightKg) */
  weightKgMax: 1000,
  /** why a pick-up given to a livreur is cancelled (`depot.assignCancel › reason`) */
  cancelReasonMax: 200,
} as const;
