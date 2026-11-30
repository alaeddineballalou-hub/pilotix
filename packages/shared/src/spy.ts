// AI Spy, one product at a time (30 Nov 2026): the niches Pilotix gives a product from its name, used by core (nicheOf,
// the rules that read a name) and by the page (each niche in the reader's language). A niche the shop writes itself is
// kept as written; « Autres » is last.
export const SPY_NICHES = ['Poussettes', 'Sommeil', 'Repas', 'Bain & soins', 'Portage & sorties', 'Sécurité', 'Vêtements', 'Éveil & jouets', 'Beauté', 'Cuisine & maison', 'Électronique', 'Autres'] as const;
export type SpyNiche = (typeof SPY_NICHES)[number];
/** a product whose name says nothing Pilotix knows */
export const SPY_NICHE_OTHER: SpyNiche = 'Autres';
