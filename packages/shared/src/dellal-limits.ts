// The limits of what people type in Messages › Réglages (Dellal, `web/pages/messages/index.tsx`) and in the « Corriger
// la darija » box (`web/pages/messages/lahja.tsx`, also used by Community manager). Checked by the server
// (`core/modules/dellal.ts › settings schema`, `dellal.lahja.add`; `cm.ts › cm.lahja.add`, `cm.lahja.test`) and applied
// by the web forms. One place: change them here only.

export const DELLAL_LIMITS = {
  /** the assistant's name (settings › name) */
  nameMax: 40,
  /** its tone (settings › tone) */
  toneMax: 400,
  /** its languages (settings › languages) */
  languagesMax: 200,
  /** what it knows about the shop (settings › notes) */
  notesMax: 6000,
  /** the topics it hands to a person (settings › handoffTopics) */
  handoffTopicsMax: 2000,
  /** the customer service's phone (settings › servicePhone) */
  servicePhoneMax: 40,
  /** the darija words to prefer, and to avoid (settings › darijaPrefer, darijaAvoid) */
  darijaMax: 4000,
  /** a corrected message (`dellal.lahja.add`, `cm.lahja.add`, `cm.lahja.test` › after) */
  lahjaFixMax: 2000,
} as const;
