// « Recommander » (Suivi, the owner, 8 Dec 2026: « when client refuse the order for wrong qty or wrong item or item damaged
// or anything we can relaunch the order directly and modify it and send it back, it counts for the one who confirm with
// him at the first place and mark the error to which team »). The customer refused his parcel at the door:
//  - he still wants his order → a new order, changed (pieces, colour, address), goes straight to the depot without a
//    call; it is the confirming agent's (paid to him once delivered) — never paid when the fault is the Confirmation's;
//  - he does not → the order is only cancelled.
// Either way the old order is cancelled at once, the fault goes to a team, and its parcel:
//  - « Endommagé »: never swapped, it comes back into the broken stock (« Stock cassé », never sold);
//  - wrong quantity, colour or article: the agent writes what is really in the parcel; the stock is set right at once
//    and the swap looks for a customer who asks for exactly that (« based on the product real, not the one in
//    bordereau »);
//  - another reason: as any parcel the customer cancelled.
// The team at fault and a note are always required (the owner, 9 Dec 2026: « la faute est obligatoire avec note »).
// One relaunch per customer's order: a relaunched order refused again is only cancelled (the owner, 8 Dec 2026: his
// « yes » to « one time only »).

/** Why the customer refused the parcel (the fault's reason, shared/faults.ts). */
export const REORDER_REASONS = ['wrong_qty', 'wrong_variant', 'wrong_item', 'broken', 'other'] as const;
export type ReorderReason = (typeof REORDER_REASONS)[number];

/** The reasons where the parcel holds something else than the order says: the agent writes what is really in it. */
export const REAL_CONTENT_REASONS: readonly ReorderReason[] = ['wrong_qty', 'wrong_variant', 'wrong_item'];
export const needsRealContent = (r: ReorderReason) => REAL_CONTENT_REASONS.includes(r);

/** A damaged parcel is never given to another customer. */
export const REORDER_NO_SWAP: readonly ReorderReason[] = ['broken'];

/** The teams an agent can pick for the fault (Pilotix proposes one, shared/faults.ts › FAULT_TEAMS). */
export const REORDER_TEAMS = ['confirmation', 'depot', 'livreur', 'societe', 'produit', 'client'] as const;
export type ReorderTeam = (typeof REORDER_TEAMS)[number];

export const REORDER_LIMITS = {
  /** lines of the real content and of the new order */
  linesMax: 20,
  qtyMax: 99,
  /** the note is required (the owner, 9 Dec 2026: « la faute est obligatoire avec note ») */
  noteMin: 5,
  noteMax: 500,
  addressMax: 300,
} as const;

/** One line of what is really in a parcel. */
export interface RealLine {
  productId: number;
  variantId: number | null;
  qty: number;
}
