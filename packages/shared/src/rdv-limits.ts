// The limits of what people type in Rendez-vous (`web/pages/rdv/index.tsx`): a session's title, city, place, seats and
// note, a booking's name and note. Checked by the server (`core/modules/rdv.ts › SessionInput`, `rdv.set`, `rdv.add`,
// `cleanName`) and applied by the web forms. One place: change them here only.
// Not here: a booking's phone (the form stops at 20, `rdv.add` accepts 30, the website's `site.book` 40 — they differ,
// kept as they are, docs/duplication.md §8) and the seats of one booking (`RDV_MAX_SEATS`, rdv.ts).

export const RDV_LIMITS = {
  /** a session's title (`SessionInput` › title) */
  sessionTitleMax: 120,
  /** a session's city (`SessionInput` › city) */
  sessionCityMax: 60,
  /** a session's place (`SessionInput` › place) */
  sessionPlaceMax: 200,
  /** the seats of a session (`SessionInput` › seats) */
  sessionSeatsMax: 5000,
  /** a session's note (`SessionInput` › note) */
  sessionNoteMax: 500,
  /** a booking's name as kept (`cleanName` cuts to it; the form stops there) */
  bookingNameMax: 80,
  /** a booking's note (`rdv.set`, `rdv.add` › note) */
  bookingNoteMax: 1000,
} as const;
