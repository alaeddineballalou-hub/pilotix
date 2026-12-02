// The limits of what an agent types about a parcel at its courier (Suivi: `web/pages/suivi/CourierPanel.tsx`,
// `WrongQty.tsx`). Checked by the server's zod schemas (`core/modules/parcels.ts › ChangeIn`, `WrongQtyIn`,
// `parcel.action`) and applied by the web forms. The commune and the address of a change are the order's
// (`ORDER_LIMITS.communeMax`, `addressMax`). One place: change them here only.

export const PARCEL_LIMITS = {
  /** a phone change sent to the courier (`ChangeIn › phone`, `phone2`) */
  changePhoneMax: 30,
  /** the note sent with a change request (`ChangeIn › note`) */
  changeNoteMax: 500,
  /** the text sent with a parcel action: ask the return, retry, a note to the courier (`parcel.action › text`) */
  actionTextMax: 250,
  /** the note of a « wrong quantity » report (`WrongQtyIn › note`) */
  wrongQtyNoteMax: 500,
} as const;
