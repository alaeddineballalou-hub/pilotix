import type { AppPage } from '@pilotix/shared';
import { ComponentType, lazy } from 'react';
import { withTexts } from '../lib/i18n';

/** Props every page receives: the sub-page from the address (#/page/sub). */
export interface PageProps {
  sub?: string;
  /** extra path parts after the sub-page (#/page/sub/x/y) */
  rest?: string[];
}

/**
 * A space's pages, by the word in their address (pilotix.online/<boutique>/<word>/…): only the words of APP_PAGES
 * (@pilotix/shared), which the web server sends to the app (deploy/Caddyfile) and no landing page or boutique can take.
 */
type Pages = Partial<Record<AppPage, ComponentType<PageProps>>>;

// Each feature folder exports its pages by name. A page's code and its French texts (lib/textfiles.gen.ts) come together:
// the first argument is the file imported, from src/ (scripts/textfiles.mjs checks it).
const P = <K extends string>(part: string, loader: () => Promise<Record<K, ComponentType<PageProps>>>, name: K) =>
  lazy(async () => ({ default: (await withTexts(part, loader))[name] }));

export const PAGES: Record<string, ComponentType<PageProps>> = {
  accueil: P('pages/home', () => import('./home'), 'Home'),
  dashboard: P('pages/dashboard', () => import('./dashboard'), 'Dashboard'),
  commandes: P('pages/orders', () => import('./orders'), 'Commandes'),
  livrees: P('pages/orders', () => import('./orders'), 'Livrees'),
  retournees: P('pages/orders', () => import('./orders'), 'Retournees'),
  confirmation: P('pages/confirmation', () => import('./confirmation'), 'Confirmation'),
  depot: P('pages/depot', () => import('./depot'), 'Depot'),
  scanner: P('pages/depot', () => import('./depot'), 'Scanner'),
  produits: P('pages/depot', () => import('./depot'), 'Produits'),
  suivi: P('pages/suivi', () => import('./suivi'), 'Suivi'),
  sav: P('pages/sav', () => import('./sav'), 'Sav'),
  tournee: P('pages/tournee', () => import('./tournee'), 'Tournee'),
  clients: P('pages/clients', () => import('./clients'), 'Clients'),
  messages: P('pages/messages', () => import('./messages'), 'Messages'),
  cm: P('pages/cm', () => import('./cm'), 'Cm'),
  social: P('pages/social', () => import('./social'), 'Social'),
  // AI Pilot › Espace créateur (under Pilot Content): the video pieces, on the user's computer only
  createur: P('pages/createur', () => import('./createur'), 'Createur'),
  notify: P('pages/notify', () => import('./notify'), 'Notify'),
  comptes: P('pages/comptes', () => import('./comptes'), 'Comptes'),
  // AI Pilot › AI Spy (it was a tab of Marketing)
  spy: P('pages/ads/Spy', () => import('./ads/Spy'), 'SpyPage'),
  // Partenaires › Influenceurs (it was a tab of Marketing)
  influenceurs: P('pages/ads/Influenceurs', () => import('./ads/Influenceurs'), 'InfluenceursPage'),
  marketing: P('pages/ads', () => import('./ads'), 'Marketing'),
  landing: P('pages/landing', () => import('./landing'), 'Landing'),
  caisse: P('pages/caisse', () => import('./caisse'), 'Caisse'),
  macaisse: P('pages/caisse', () => import('./caisse'), 'MaCaisse'),
  paie: P('pages/paie', () => import('./paie'), 'StorePaie'),
  // Point de vente: the boutique's counter, once an administrator turns it on (Management › Modules)
  pos: P('pages/pos', () => import('./pos'), 'Pos'),
  rendezvous: P('pages/rdv', () => import('./rdv'), 'Rendezvous'),
  // a service seller's « Leads » (shared business.ts): one page per step, till the person pays
  filtre: P('pages/pipeline', () => import('./pipeline'), 'Filtre'),
  qualifies: P('pages/pipeline', () => import('./pipeline'), 'Qualifies'),
  rdvs: P('pages/pipeline', () => import('./pipeline'), 'Rdvs'),
  nego: P('pages/pipeline', () => import('./pipeline'), 'Nego'),
  closes: P('pages/pipeline', () => import('./pipeline'), 'Closes'),
  livraison: P('pages/livraison', () => import('./livraison'), 'Livraison'),
  utilisateurs: P('pages/admin', () => import('./admin'), 'Utilisateurs'),
  management: P('pages/admin', () => import('./admin'), 'Management'),
  reglages: P('pages/admin', () => import('./admin'), 'Reglages'),
  agences: P('pages/agences', () => import('./agences'), 'Agences'),
  marketers: P('pages/agences', () => import('./agences'), 'Marketers'),
  // Referral › Referral (other shops invited) and › Code promo (welcome codes)
  parrainage: P('pages/referral', () => import('./referral'), 'Parrainage'),
  profil: P('pages/profil', () => import('./profil'), 'Profil'),
  boutiques: P('pages/boutiques', () => import('./boutiques'), 'Boutiques'),
} satisfies Pages;

/**
 * A confirmation agency's space: like a store's (its sellers' confirmation and suivi, one seller or all of them, its
 * users, its settings), plus its sellers and its bills.
 */
export const AGENCY_PAGES: Record<string, ComponentType<PageProps>> = {
  accueil: P('pages/agency', () => import('./agency'), 'AgencyHome'),
  analyse: P('pages/agency/stats', () => import('./agency/stats'), 'AgencyAnalyse'),
  dashboard: P('pages/agency/stats', () => import('./agency/stats'), 'AgencyDashboard'),
  confirmation: P('pages/agency/work', () => import('./agency/work'), 'AgencyConfirmation'),
  suivi: P('pages/agency/work', () => import('./agency/work'), 'AgencySuivi'),
  // Livré, Annulé, Toutes les commandes: the store's own Commandes screens, on the agency's orders
  commandes: P('pages/agency/work', () => import('./agency/work'), 'AgencyCommandes'),
  sav: P('pages/agency/work', () => import('./agency/work'), 'AgencySav'),
  produits: P('pages/depot/AssignedCatalog', () => import('./depot/AssignedCatalog'), 'AgencyProducts'),
  gains: P('pages/caisse', () => import('./caisse'), 'MesGains'),
  paie: P('pages/paie', () => import('./paie'), 'AgencyPaie'),
  caisse: P('pages/agency/caisse', () => import('./agency/caisse'), 'AgencyCaisse'),
  equipe: P('pages/agency', () => import('./agency'), 'AgencyTeam'),
  vendeurs: P('pages/agency', () => import('./agency'), 'Vendeurs'),
  facturation: P('pages/agency', () => import('./agency'), 'Facturation'),
  utilisateurs: P('pages/agency', () => import('./agency'), 'AgencyUsers'),
  reglages: P('pages/agency', () => import('./agency'), 'AgencySettings'),
  profil: PAGES.profil,
  boutiques: PAGES.boutiques,
} satisfies Pages;

/**
 * A marketer's space: like a store's Marketing (its sellers' ads: Publicité and its ad sets, one seller or all of them),
 * its users, its settings, plus its sellers and its bills (the agency's pages, for a marketer).
 */
export const MARKETER_PAGES: Record<string, ComponentType<PageProps>> = {
  accueil: P('pages/marketer', () => import('./marketer'), 'MarketerHome'),
  comptepro: P('pages/pro', () => import('./pro'), 'MarketerPro'),
  marketing: P('pages/marketer', () => import('./marketer'), 'MarketerAds'),
  vendeurs: AGENCY_PAGES.vendeurs,
  facturation: AGENCY_PAGES.facturation,
  // « Équipe » like a confirmation agency's (its people, their pyramid, its jobs); old « Utilisateurs » links open it
  equipe: AGENCY_PAGES.equipe,
  // the pay of a marketing agency (the owner's choices of 17 Dec 2026): each person's « Mes gains », the admin's
  // « Paie et tarifs » (its plans per job, its people and their pay, its charges and net profit)
  gains: AGENCY_PAGES.gains,
  paie: P('pages/paie', () => import('./paie'), 'MarketerPaie'),
  reglages: AGENCY_PAGES.reglages,
  profil: PAGES.profil,
  boutiques: PAGES.boutiques,
} satisfies Pages;
