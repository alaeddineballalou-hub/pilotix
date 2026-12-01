// AI Spy, one product at a time (30 Nov 2026): the niches Pilotix gives a product from its name, used by core (nicheOf,
// the rules that read a name) and by the page (each niche in the reader's language). A niche the shop writes itself is
// kept as written; « Autres » is last.
export const SPY_NICHES = ['Poussettes', 'Sommeil', 'Repas', 'Bain & soins', 'Portage & sorties', 'Sécurité', 'Vêtements', 'Éveil & jouets', 'Beauté', 'Cuisine & maison', 'Électronique', 'Autres'] as const;
export type SpyNiche = (typeof SPY_NICHES)[number];
/** a product whose name says nothing Pilotix knows */
export const SPY_NICHE_OTHER: SpyNiche = 'Autres';

/**
 * The market AI Spy looks at (owner, 1 Dec 2026: « only the Algerian market, skip the ads that do not target Algeria,
 * and we choose it in AI Spy »): Facebook's library is searched in that country, and an ad that plainly sells to another
 * country is left out. Algeria by default; the page names each country in the reader's language.
 */
export const SPY_MARKETS = ['DZ', 'MA', 'TN', 'EG', 'SA', 'AE', 'FR'] as const;
export type SpyMarket = (typeof SPY_MARKETS)[number];
export const SPY_MARKET_DEFAULT: SpyMarket = 'DZ';
export const isSpyMarket = (v: unknown): v is SpyMarket => typeof v === 'string' && (SPY_MARKETS as readonly string[]).includes(v);
