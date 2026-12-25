// Which grey boxes a page opens with (ui/Skeleton.tsx), apart so a test reads it without a browser.
export type SkeletonKind = 'table' | 'cards' | 'kpis' | 'panel';

/** how many rows, cards or boxes: about one screen */
export const SKELETON_COUNT: Record<SkeletonKind, number> = { table: 8, cards: 5, kpis: 6, panel: 3 };
/** the grey bars of each one */
export const SKELETON_LINES: Record<SkeletonKind, number> = { table: 6, cards: 4, kpis: 3, panel: 2 };

/** the pages that open on a list of orders or parcels */
const LISTS = new Set(['commandes', 'livrees', 'retournees', 'confirmation', 'suivi', 'depot']);
/** their tabs that are not a list */
const NOT_LISTS = new Set(['reglages', 'stats', 'messages', 'bilan']);

/** `mode`: « Cartes » or « Tableau », as the person left the page (ui/ViewSwitch). null: no known shape, « Chargement… » as before. */
export function skeletonOf(page: string, sub: string | undefined, phone: boolean, mode: 'cards' | 'table' = 'cards'): SkeletonKind | null {
  if (page === 'accueil') return 'kpis';
  if (!LISTS.has(page) || (sub && NOT_LISTS.has(sub))) return null;
  // cards on a computer too: Dépôt › À préparer always, its other stages and Suivi › En livraison unless « Tableau »
  const onCards = page === 'depot' ? !sub || sub === 'preparer' || (sub !== 'reclamation' && mode === 'cards') : page === 'suivi' && (!sub || sub === 'enlivraison') && mode === 'cards';
  if (phone || onCards) return 'cards';
  return 'table';
}
