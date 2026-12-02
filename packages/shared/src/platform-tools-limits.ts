// The limits of the control room's other screens (`web/pages/platform/PilotAi`, `PilotLab`, `PilotCases`,
// `DarijaBook`, `Vocab`, `PhotoStore`, `SpyKey`, `Couriers`, `Messages`). Checked by the server
// (`core/platform/procs.ts`, `core/platform/support.ts`, `core/platform/spykey.ts`) and applied by those pages.
// One place: change them here only.
//
// Not here: the boxes saved through `apps/server` (`OffsiteBox`, `OtpBox`, `CloudflareBox`: patterns and `slice`, not a
// zod limit), the 6-digit codes (`Totp`, `index`: a pattern), the credits screen (`p.credits.save` takes any config), and
// the boxes whose page is stricter than the server (listed in `docs/duplication.md` §8).

export const PLATFORM_TOOLS_LIMITS = {
  /** Dellal: the daily limit of every shop's live answers, USD (`p.pilot.save › dayUsd`) */
  pilotDayUsdMax: 200,
  /** Dellal: the most one answer may cost, USD (`p.pilot.save › maxUsd`) */
  pilotMaxUsdMax: 5,
  /** Dellal: the share of shops in a test, as a fraction (the page shows it in %) (`p.pilot.save › share`) */
  pilotShareMin: 0.05,
  pilotShareMax: 0.5,
  /** voice notes: the Gemini model's name (`p.pilot.voiceSave › model`) */
  voiceModelMax: 60,
  /** AI costs: the dollar's rate in DA (`p.ai.rate`) */
  aiRateMax: 10_000,
  /** a lesson: the edited text and the reason for a refusal (`p.pilot.lesson`; the note also `p.darija.save › note`) */
  lessonTextMax: 400,
  noteMax: 300,
  /** « Corriger la darija »: the corrected answer (`p.lahja.add › after`) */
  lahjaFixMax: 2000,
  /** a test case's fix (`p.pilot.cases.redo › note`) */
  caseFixMin: 3,
  caseFixMax: 1500,
  /** a word of the vocabulary: each field (`p.vocab.save`) */
  vocabFieldMax: 200,
  /** HD photos (Cloudflare R2): the key id and the secret (`p.photos.storeSave`) */
  photoKeyIdMax: 128,
  photoSecretMax: 256,
  /** shop searches (Spy): searches one shop may make in a day (`p.spy.keySave › perShopDay`) */
  spyPerShopMin: 1,
  spyPerShopMax: 500,
  /** delivery companies: a to-do's title and its detail (`p.couriers.todo.add`) */
  courierTodoTitleMin: 2,
  courierTodoTitleMax: 200,
  courierTodoDetailMax: 1500,
  /** support messages: one message (`p.support.reply`, and the shop's own `support.ts › SupportNew` / `SupportReply`) */
  supportBodyMax: 5000,
} as const;
