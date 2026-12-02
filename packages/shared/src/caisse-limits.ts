// The limits of what people type in Caisse and Paie (`web/pages/caisse/*`): a caisse's name, the note of a caisse move,
// and the note of a pay request / answer / refusal. Checked by the server's zod schemas (`core/modules/caisses.ts ›
// caisse.create`, `caisse.rename`, `caisse.add`, `caisse.transfer`; `pay.ts › pay.ask`, `pay.answer`, `pay.refuse`) and
// applied by the web forms. One place: change them here only.

export const CAISSE_LIMITS = {
  /** a caisse's name (`caisse.create`, `caisse.rename` › name) */
  nameMax: 60,
  /** the note of an expense, an income or a transfer between caisses (`caisse.add`, `caisse.transfer` › note) */
  moveNoteMax: 300,
  /** the note of an advance asked, of « not received », or the reason of a refused advance (`pay.ask`, `pay.answer` ›
   * note; `pay.refuse` › reason) */
  payNoteMax: 300,
} as const;
