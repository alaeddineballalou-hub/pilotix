// A seller's kind of business (the owner, 21 Dec 2026). It is chosen once, when the seller's account is opened (« Vendeur »
// at the sign-up), it never changes, and every boutique of the seller has it: a seller never mixes two kinds (« we do not
// mix the seller with different type of business »). « produits » is the cash-on-delivery shop: every store opened before
// this day (Baby Joy, Kids Joy…) is one, and nothing changes for them. The others sell a service: their menu has « Leads »
// (À filtrer › Qualifiés › RDV › Négociation › Terminé) where a products store has « Commandes », and no delivery
// companies, livreurs or products (packages/shared/src/menu.ts, conds « produits » and « services »).

export const BUSINESSES = ['produits', 'formation', 'ecole', 'cabinet', 'salon'] as const;
export type Business = (typeof BUSINESSES)[number];

/** The services, in the order the sign-up shows them after « Produits ». */
export const SERVICE_BUSINESSES: readonly Business[] = ['formation', 'ecole', 'cabinet', 'salon'];

export const isBusiness = (v: unknown): v is Business => typeof v === 'string' && (BUSINESSES as readonly string[]).includes(v);

/** A stored value as a business: anything unknown (an old row, a partner's space) is « produits ». */
export const businessOf = (v: unknown): Business => (isBusiness(v) ? v : 'produits');

/** A seller of a service (Formation, École, Cabinet, Salon): Leads instead of Commandes. */
export const sellsService = (b: Business | null | undefined): boolean => !!b && b !== 'produits';

/**
 * The services whose road has a « Négociation » step, after the RDV: the price is talked over (Formation, École). Cabinet
 * and Salon have fixed prices: the person who came pays, and the lead is « Closé » (the owner, 21 Dec 2026).
 */
export const NEGOTIATES: readonly Business[] = ['formation', 'ecole'];
export const negotiates = (b: Business | null | undefined): boolean => !!b && NEGOTIATES.includes(b);
