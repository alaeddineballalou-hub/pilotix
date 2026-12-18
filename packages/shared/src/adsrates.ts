// Marketing › Publicité, the two rules its screens and Pilote auto share.

/**
 * « Taux livraison », everywhere in Publicité (the products table, the cards on top, the months, the phone): delivered ÷
 * the confirmed orders that are finished. Those still in the depot or on the road are left out (`run`), so a good
 * product is not shown as bad (the owner's table, 9 Dec 2026). null: none is finished yet.
 */
export function adsDeliveryRate(m: { d: number; c: number; run?: number }): number | null {
  const done = m.c - (m.run ?? 0);
  return done > 0 ? m.d / done : null;
}

/**
 * A budget is raised only when it is nearly all spent (the life ad circle: « il dépense presque tout »): below this
 * share of it spent a day, Meta would not spend more.
 */
export const BUDGET_USED = 0.8;
/** What an ad set spends a day ÷ its daily budget: is there something to gain in raising it? Not known: yes. */
export const budgetUsed = (perDayUsd: number | null | undefined, budgetUsd: number | null | undefined): boolean =>
  perDayUsd === null || perDayUsd === undefined || !budgetUsd ? true : perDayUsd >= budgetUsd * BUDGET_USED;
