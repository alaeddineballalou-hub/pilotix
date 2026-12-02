// The limits of what people type in Fautes (`web/pages/faults/*`): the answers and note of a reported fault, and the note
// of a contested fault. Checked by the server's zod schemas (`core/modules/faults.ts › Answers`, `faults.report`,
// `faults.contest`) and applied by the web forms. One place: change them here only.

export const FAULT_LIMITS = {
  /** the colour / size the customer saw or got (`Answers › variant`) */
  variantMax: 120,
  /** how many pieces the customer got (`Answers › qty`); the web box takes as many digits as this number has */
  qtyMax: 999,
  /** the note of a reported fault (`faults.report › note`) */
  noteMax: 1000,
  /** why a fault is contested (`faults.contest › note`) */
  contestNoteMax: 500,
} as const;
