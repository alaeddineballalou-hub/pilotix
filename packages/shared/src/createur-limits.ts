// The limits of what people type or send in the Créateur screens (`web/pages/createur/*`): the reference of a credits
// payment (« J'ai payé »), a Studio background's name, a shop's own AI prompt, the idea given for an AI background and
// the length of a piece sent for « Sous-titres IA ». Checked by the server (`core/modules/createur.ts › createur.buy`,
// `createur.words`, `studio.ts › createur.studioAddBg`, `createur.studioEditBg`, `createur.studioPrompt`,
// `createur.studioMakeBg`) and applied by the web (`createur/Credits.tsx`, `Studio.tsx`, `mix.ts`). One place: change
// them here only.
//
// Differs, kept on purpose (not here): a hook's text box stops at 140 (`MixTab.tsx`) while `createur.texts › hook` takes
// 400; a WAV piece is cut at 90 s (`mix.ts`, WAV is big) while the server takes up to 180 s.

export const CREATEUR_LIMITS = {
  /** the reference of a credits payment (`createur.buy › reference`) */
  buyReferenceMax: 120,
  /** a Studio background's name (`createur.studioAddBg`, `createur.studioEditBg › name`) */
  bgNameMax: 60,
  /** a shop's own AI prompt for one kind (`createur.studioPrompt › text`) */
  promptMax: 6000,
  /** the idea given for an AI background (`createur.studioMakeBg › note`) */
  bgNoteMax: 400,
  /** a piece's length in seconds for « Sous-titres IA » (`createur.words › seconds`) */
  wordsSecondsMin: 0.2,
  wordsSecondsMax: 180,
} as const;
