// The limits of what people type in SAV (`web/pages/sav/PhoneSav.tsx`, `web/pages/sav/Settings.tsx`). Checked by the
// server (`core/modules/sav.ts › CreateInput`, `SatInput`, `UpdateInput`, `ExchangeInput`, `sav.settle`, `sav.rate`;
// `admin.ts › admin.shop.save`, `admin.shop.patch` for the SAV phone) and applied by the web forms. One place: change
// them here only.

export const SAV_LIMITS = {
  /** what the customer says, on a new ticket (`sav.create › details`) */
  detailsMax: 2000,
  /** « Réglé au téléphone »: a word on what solved it (`sav.create › settle.note`, `sav.settle › note`) */
  settleNoteMax: 1000,
  /** why the customer is not satisfied (`sav.create › settle.satisfactionNote`, `sav.settle`, `sav.rate`) */
  satisfactionNoteMax: 1000,
  /** a note on a ticket (`sav.update › note`); the web boxes stop at 1000 (see docs/duplication.md §8) */
  noteMax: 2000,
  /** the exchange's note (`sav.exchange › note`) */
  exchangeNoteMax: 1000,
  /** the SAV phone shown to customers, SAV › Réglages (`admin.shop.save`, `admin.shop.patch` › savPhone) */
  savPhoneMax: 40,
} as const;

/**
 * « Ce qui manque » on a « Pièce ou article manquant » ticket (the owner, 12 Dec 2026: « we never guess so the one who
 * entered the ticket should enter the qty and choose the original variant product for that part »): the lines of the
 * order the person names, each the whole article or its parts, every quantity typed by that person (never filled in).
 * Checked by the server (`core/modules/sav.ts › MissingInput`: sav.create, sav.exchange) and applied by the web forms
 * (`web/pages/sav/Missing.tsx`).
 */
export const SAV_MISSING_LIMITS = {
  /** lines of the order named on one ticket */
  linesMax: 50,
  /** parts named for one line */
  partsMax: 30,
  /** a part's name */
  partNameMax: 120,
  /** how many of one part */
  partQtyMax: 99,
} as const;
