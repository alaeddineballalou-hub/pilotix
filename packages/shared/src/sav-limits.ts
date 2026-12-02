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
