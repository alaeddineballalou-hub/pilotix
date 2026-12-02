// The limits of what an agent types on an order in Confirmation (`web/pages/confirmation/*`). Checked by the server's
// zod schemas (`core/modules/orders.ts › OrderInput`, `UpdateInput`, `ConfInput`; `confirmation.ts ›
// confirmation.setTry`) and applied by the web forms. One place: change them here only.

export const ORDER_LIMITS = {
  /** the customer's name (`OrderInput`, `UpdateInput`) */
  customerNameMin: 2,
  customerNameMax: 120,
  /** the customer's phone and second phone (`OrderInput › phone`, `phone2`) */
  phoneMin: 9,
  phoneMax: 20,
  /** the commune and the address (`OrderInput`) */
  communeMax: 120,
  addressMax: 300,
  /** the note sent with a status (`ConfInput › note`, `confirmation.setTry › note`) */
  statusNoteMax: 1000,
  /** « Tentative N »: the highest try number (`ConfInput › tryN`, `confirmation.setTry › n`) */
  tryMax: 30,
} as const;
