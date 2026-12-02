// Réclamations: their problems (one list for the server and the screens) and the part of Pilotix that works each one.
// The owner, 30 Nov 2026: « in réclamation here in Suivi we do only réclamations related to Suivi — the dépôt's alone, the
// Suivi's alone, the encaissement's in Caisse alone »: Suivi › Réclamation holds the delivery problems, Dépôt ›
// Réclamation the returns and the parcels damaged or lost, Caisse › Réclamation the money collected and not paid yet.
// A réclamation made in the courier's own app (ZR) goes to its part by the problem its category gives
// (core › suivi.ts › reasonOfCategory).

/** Every problem a réclamation can be about, in the order the forms show them. */
export const CLAIM_REASONS = ['relivrer', 'late', 'nocall', 'fakedeliv', 'fakeret', 'delivpaid', 'address', 'noreturn', 'damaged', 'lost', 'money', 'other'] as const;
export type ClaimReason = (typeof CLAIM_REASONS)[number];

/** The parts of Pilotix that have a « Réclamation » tab. */
export const CLAIM_SPACES = ['suivi', 'depot', 'caisse'] as const;
export type ClaimSpace = (typeof CLAIM_SPACES)[number];

/** Where each problem is worked (the owner's choice, 30 Nov 2026; « Autre » stays with the Suivi). */
export const CLAIM_SPACE: Record<ClaimReason, ClaimSpace> = {
  relivrer: 'suivi',
  late: 'suivi',
  nocall: 'suivi',
  fakedeliv: 'suivi',
  fakeret: 'suivi',
  // « Livré mais annulé » (the owner, 2 Dec 2026): the customer received and paid, the company says « Annulé » / « En
  // livraison »; the parcel waits in Suivi › Bloqué (no swap) until the company ends it, « Livré » or « Annulé »
  delivpaid: 'suivi',
  address: 'suivi',
  other: 'suivi',
  noreturn: 'depot',
  damaged: 'depot',
  lost: 'depot',
  money: 'caisse',
};

/** The problems of one part, in the forms' order. */
export const claimReasonsOf = (space: ClaimSpace): ClaimReason[] => CLAIM_REASONS.filter((r) => CLAIM_SPACE[r] === space);

/** The part a réclamation belongs to (an unknown problem: the Suivi, like « Autre »). */
export const claimSpaceOf = (reason: string): ClaimSpace => CLAIM_SPACE[reason as ClaimReason] ?? 'suivi';
