// The limits of what an agent types on an order (Confirmation `web/pages/confirmation/*`, Suivi `web/pages/suivi/*`,
// the order card `web/pages/orders/*`). Checked by the server's zod schemas (`core/modules/orders.ts › OrderInput`,
// `UpdateInput`, `ConfInput`, `FollowInput`, `OrderNoteInput`; `confirmation.ts › confirmation.setTry`; `suivi.ts ›
// suivi.act`, `suivi.resolve`, `suivi.stuckDone`) and applied by the web forms. One place: change them here only.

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
  /** the note sent with a status (`ConfInput › note`, `FollowInput › note`, `confirmation.setTry › note`, `suivi.act`,
   *  `suivi.resolve`, `suivi.stuckDone › note`) */
  statusNoteMax: 1000,
  /** a note saved on its own (`OrderNoteInput › note`: `orders.note`, `sav.orderNote`) */
  orderNoteMax: 1000,
  /** « Tentative N »: the highest try number (`ConfInput › tryN`, `confirmation.setTry › n`) */
  tryMax: 30,
} as const;
