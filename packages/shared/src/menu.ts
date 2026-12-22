// A store's menu, in one list: its pages, its groups and their lines, each page's tabs, who sees what by default, and
// the team screens (Écrans). Everything reads it: the app's menu and its screens dropdown (apps/web/src/layout/nav.ts
// only adds the code of the conditions), the router, the pages' tab bars, Utilisateurs › Rôles (rights.ts builds every
// page and tab right from it) and the server's checks. A page, a tab or a screen added, moved or taken away here
// follows everywhere (packages/core/src/test/menu.test.ts checks that the pieces agree).
//
// roles: null = everyone, [] = administrators only. A role also sees what the roles it includes see (ROLE_INCLUDES).

import { type Business, businessOf, negotiates, sellsService } from './business';
import type { Role } from './index';

/** Each page's tabs, in order (the pages' tab bars use these lists; their names are in `tabNames`). */
export const MENU_TABS = {
  dashboard: ['overview', 'confirmation', 'depot', 'suivi', 'livreurs', 'sav'],
  // confirmees, enroute: the Community manager's own Confirmées and En livraison (her orders, read-only)
  commandes: ['tout', 'livrees', 'annulees', 'confirmees', 'enroute'],
  // « Réglages » (owner's choice, 24 Nov 2026: each page keeps its own settings, design 1 « Onglet »): the last tab, apart
  confirmation: ['nouvelles', 'attente', 'confirmees', 'terminees', 'reglages'],
  // « Erreurs de livraison »: the depot's errors (the problems report, owner's request 25 Nov 2026), apart after the steps;
  // « Statistiques »: the whole depot on one page (owner's design, 28 Nov 2026), right after it, for its managers only;
  // « Réclamation »: the depot's own réclamations (returns, parcels damaged or lost — the owner, 30 Nov 2026), apart too
  depot: ['preparer', 'prepares', 'dispatchees', 'retours', 'erreurs', 'reclamation', 'stats', 'reglages'],
  // « Messages »: the journal of the messages to the customer and the ones to send by hand (owner's choice, 25 Nov 2026: it
  // left Pilot Automations; the suivi agents by default)
  suivi: ['enlivraison', 'alertes', 'traites', 'bloques', 'livres', 'annules', 'reclamation', 'swap', 'messages', 'stats', 'reglages'],
  sav: ['tickets', 'nouveau', 'attente', 'depot', 'livraison', 'livres', 'annules', 'satisfaction', 'stats', 'reglages'],
  produits: ['stock', 'inventaire', 'produits', 'guides', 'mouvements', 'alertes', 'prevision', 'lots', 'fabrication', 'achats', 'depots', 'reglages'],
  pos: ['vendre', 'ventes', 'cloture', 'reglages'],
  // Rendez-vous: the bookings to call, confirmed (and at the door), cancelled; the sessions
  rendezvous: ['attente', 'confirmes', 'annules', 'sessions'],
  // Leads, a service seller's road (owner, 21 Dec 2026: « leads, qualify leads, rdv, negotiation, done: closed and
  // loss »), each step its own page with its tabs like Confirmation: À filtrer (the filter agent) › Qualifiés (the closer
  // fixes the RDV) › RDV › Négociation (Formation, École) › Terminé
  filtre: ['nouveaux', 'encours', 'nonqualifies', 'reglages'],
  qualifies: ['nouveaux', 'encours', 'reglages'],
  rdvs: ['avenir', 'aujourdhui', 'venus', 'absents', 'agenda', 'reglages'],
  nego: ['encours', 'relancer', 'accord', 'reglages'],
  closes: ['closes', 'perdus'],
  marketing: ['publicite', 'strategies', 'formulaires', 'campagnes', 'catalogue', 'marketer'],
  // « Réclamation »: the money collected and not paid yet (the owner, 30 Nov 2026: « encaissé in Caisse alone »)
  caisse: ['overview', 'due', 'done', 'livreurs', 'journal', 'reclamation', 'paie'],
  livraison: ['societes', 'api', 'livreurs'],
  utilisateurs: ['roles', 'admins', 'agents', 'managers'],
  management: ['plans', 'statuts', 'affectation', 'prix', 'canaux', 'alertes', 'livreur', 'modules', 'archive'],
  // « Appels » (11 Dec 2026): the phone check for call recording, for the people who call (shared callrec.ts › CALLERS)
  profil: ['infos', 'parametres', 'appels', 'parrainage', 'assistants', 'securite'],
  // Paie et tarifs (owner, 7 Dec 2026: « all in one place »): the fee templates, who is on which (and paying), the
  // agencies' prices (read only), who may manage the pay
  paie: ['modeles', 'personnes', 'agences', 'acces'],
} as const;

/** When a line is shown, beyond the roles (the app works them out: apps/web/src/layout/nav.ts). */
export type MenuCond =
  /** Accueil: not for an agent who leads no one (the Dashboard is his home), unless the plan has no Dashboard */
  | 'home'
  /** Dashboard in the menu: not for the owners and the agent managers. Their Accueil shows the teams' cards, which open
   *  the Dashboard's boards, so their menu has one home page, not two. The agents and the livreurs keep it. */
  | 'board'
  /** the livreurs only */
  | 'livreur'
  /** the « Point de vente » module is on (Management › Modules) */
  | 'pos'
  /** the « Rendez-vous » module is on (Management › Modules) */
  | 'rdv'
  /** not the administrators (their own caisse is « Caisse ») */
  | 'notAdmin'
  /** a store's own space (not a partner's) */
  | 'store'
  /** the partners pages (a multi-shop server, the in-browser demo) */
  | 'partners'
  /** a Community manager who has no other work role (not the administrators) */
  | 'cmOnly'
  /** a store that sells products (cash on delivery): every store opened before 21 Dec 2026 (shared business.ts) */
  | 'produits'
  /** a store that sells a service (Formation, École, Cabinet, Salon): its Leads instead of Commandes */
  | 'services'
  /** a service whose road has a « Négociation » (Formation, École: business.ts › NEGOTIATES); Cabinet and Salon skip it */
  | 'negotiates';

/** A line's condition: one, or several that must all hold. */
export type MenuConds = MenuCond | readonly MenuCond[];
/** The conditions of a line, as a list. */
export const condList = (c: MenuConds | undefined): readonly MenuCond[] => (c === undefined ? [] : typeof c === 'string' ? [c] : c);

/** A group's line (Commandes › Confirmation…). */
export interface MenuLine {
  id: string;
  href: string;
  /** live count key (useMenuCounts) and its colour */
  count?: string;
  tone?: string;
  /** icon when the sidebar is folded */
  icon?: string;
  /** who sees this line (administrators always); none = everyone who sees the group */
  roles?: Role[];
  /** it is lit on these tabs of a page (the line opens a part of another page) */
  match?: { page: string; subs: string[] };
  /** the plan's menu (and sub-menu) this line belongs to, when its id is not a page of its own (default: its id) */
  plan?: [page: string, sub?: string];
  /** also shown to the people who write the « Pilot Auto Assign » rules */
  rules?: boolean;
  cond?: MenuConds;
  /** the line opens the tab of the same id of this page (Commandes › Livré: #/commandes/livrees): it is that tab */
  tabOf?: string;
  /** with tabOf: the page's other tabs this line also stands for (Commandes › En livraison: Bloqués, Annulés) */
  tabsToo?: string[];
  /** its name's i18n key, when it is not « nav.sub.<id> » (« Terminé »: the Livré tab's line, for Annulé too) */
  name?: string;
}

/** A line of the menu: a page, or a group of lines (Commandes, AI Pilot…). */
export interface MenuItem {
  id: string;
  icon: string;
  roles: Role[] | null;
  /** its tabs (MENU_TABS) */
  subs?: readonly string[];
  /** the tabs drawn with › arrows (a flow) */
  flow?: boolean;
  cond?: MenuConds;
  /** not a line of the menu: a page opened from a group's line or a link */
  hidden?: boolean;
  /** also shown to the people allowed to create accounts and set passwords */
  manageUsers?: boolean;
  /** also shown to the people who write the « Pilot Auto Assign » rules */
  rules?: boolean;
  /** also shown to the people allowed to set the Affectation */
  affect?: boolean;
  /** also shown to the people the administrator chose to manage the pay (Paie et tarifs › Accès) */
  payBoss?: boolean;
  /** the group's lines */
  children?: MenuLine[];
  /** pages of the group: it is lit on them */
  pages?: string[];
  /** where the group's line leads (default: its first line) */
  href?: string;
  /** a group that is also a page of its own (Commandes: every order, in its tabs), named `pageName` */
  ownPage?: boolean;
  pageName?: string;
  // ---- the tabs, for the pages' tab bars and Utilisateurs › Rôles
  /** a tab whose default roles are not the page's (the team boards: the owners and the managers) */
  tabRoles?: Record<string, Role[]>;
  /** where the tabs' names are (« suivi.tabs » → suivi.tabs.enlivraison), and the ones named elsewhere */
  tabNames?: { prefix?: string; each?: Record<string, string> };
  /** the address's names of a tab's own parts (#/suivi/alertes_new is the tab « Alertes ») */
  tabAlias?: Record<string, string>;
  /** one's own page (Mon profil, Mes boutiques): not a right of a role */
  personal?: boolean;
}

const AGENTS: Role[] = ['confirmation', 'suivi', 'depot'];
const BOARDS: Role[] = ['vendeur', 'agent_manager'];
const DEPOT: Role[] = ['depot'];

export const STORE_MENU: MenuItem[] = [
  { id: 'accueil', icon: 'home', roles: null, cond: 'home' },
  // everyone: owners and managers see the teams' boards (the tabs), the others their own numbers
  {
    id: 'dashboard',
    icon: 'chart',
    roles: ['agent_manager', 'vendeur', 'confirmation', 'suivi', 'depot', 'livreur'],
    // a service seller's Dashboard comes with its Leads' numbers (not built yet): its Accueil meanwhile
    cond: ['board', 'produits'],
    subs: MENU_TABS.dashboard,
    tabRoles: { overview: ['vendeur'], confirmation: BOARDS, depot: BOARDS, suivi: BOARDS, livreurs: BOARDS, sav: BOARDS },
    tabNames: { prefix: 'dashboard.areas' },
  },
  {
    id: 'commandes',
    icon: 'list',
    // the Community manager: Confirmées, En livraison, Livré, Annulé and Tous, with her own orders only (an agent manager: his
    // team's)
    roles: [...AGENTS, 'cm'],
    // a service seller has Leads instead (owner, 21 Dec 2026: « just instead of confirmation we have leads »)
    cond: 'produits',
    subs: MENU_TABS.commandes,
    href: '#/commandes',
    pages: ['commandes', 'confirmation', 'depot', 'suivi', 'livrees', 'retournees'],
    ownPage: true,
    pageName: 'orders.allOrders',
    tabRoles: { confirmees: ['cm'], enroute: ['cm'] },
    tabNames: { each: { tout: 'orders.tabs.all', livrees: 'nav.sub.livrees', annulees: 'nav.sub.annulees', confirmees: 'nav.sub.confirmees', enroute: 'nav.sub.enroute' } },
    // the order's way (owner's ask, 25 Nov 2026): Confirmation (its « Confirmées » tab shows where each confirmed order is in
    // the depot) › Dépôt (only the admins, the seller and the depot agents) › En livraison (the company has it) › Suivi ›
    // Livré or Annulé › Tous
    children: [
      { id: 'confirmation', href: '#/confirmation', count: 'conf', tone: 'nc-n', icon: 'phone', roles: ['confirmation'] },
      { id: 'depot', href: '#/depot', count: 'depot', tone: 'nc-a', icon: 'package', roles: ['depot'] },
      // its number: the parcels the person's En livraison page lists (the owner, 1 Dec 2026); Terminé and Tous have none
      { id: 'enlivraison', href: '#/suivi/enlivraison', count: 'enlivraison', tone: 'nc-n', icon: 'truck', roles: ['suivi', 'confirmation'], tabOf: 'suivi', tabsToo: ['bloques', 'livres', 'stats'], plan: ['suivi', 'enlivraison'] },
      { id: 'suivi', href: '#/suivi/alertes', count: 'suivi', tone: 'nc-a', icon: 'route', roles: ['suivi', 'confirmation'] },
      // the Community manager follows her orders (owner's yes, 25 Nov 2026): her Confirmées (where each one is in the
      // dépôt) and her parcels En livraison, read-only — Commandes' tabs, the work pages stay the agents'
      { id: 'confirmees', href: '#/commandes/confirmees', count: 'mineConfirmed', tone: 'nc-a', icon: 'package', tabOf: 'commandes', cond: 'cmOnly' },
      { id: 'enroute', href: '#/commandes/enroute', count: 'mineRoad', tone: '', icon: 'truck', tabOf: 'commandes', cond: 'cmOnly' },
      // these three lines open Commandes' tabs; the same screens for everyone, each one seeing his own orders (an agent
      // manager his team's), in a confirmation agency too (owner's choice, 24 Nov 2026)
      // « Terminé » (owner's choice, 27 Nov 2026): Livré and Annulé on one line, two big tiles at the top of the page to go
      // from one to the other; the line keeps the Livré tab's id (its right, its plan) and stands for Annulé too
      { id: 'livrees', href: '#/commandes/livrees', name: 'nav.sub.termine', icon: 'checkcircle', tabOf: 'commandes', tabsToo: ['annulees'] },
      { id: 'tout', href: '#/commandes/tout', icon: 'list', tabOf: 'commandes' },
    ],
  },
  // Leads (owner, 21 Dec 2026): a service seller's road, where a products store has Commandes — « we have steps leads,
  // qualify leads, rdv, negotiation, done; we have closed and loss », each step its own page with its tabs like
  // Confirmation, all under one « Leads » menu (« put them all under leads »). The filter agent works in À filtrer, the
  // closer from Qualifiés on; Négociation is for Formation and École only (shared business.ts › NEGOTIATES).
  {
    id: 'pipeline',
    icon: 'filter',
    // the door's staff (the depot role: « Point de vente » is the door) opens RDV only: today's, and the agenda
    roles: ['confirmation', 'depot'],
    cond: 'services',
    pages: ['filtre', 'qualifies', 'rdvs', 'nego', 'closes'],
    children: [
      { id: 'filtre', href: '#/filtre', icon: 'filter', count: 'leadsFiltre', tone: 'nc-n', roles: ['confirmation'] },
      { id: 'qualifies', href: '#/qualifies', icon: 'userplus', count: 'leadsQualifies', tone: 'nc-n', roles: ['confirmation'] },
      { id: 'rdvs', href: '#/rdvs', icon: 'calendar', count: 'leadsRdvs', tone: 'nc-n' },
      { id: 'nego', href: '#/nego', icon: 'handshake', count: 'leadsNego', tone: 'nc-n', cond: 'negotiates', roles: ['confirmation'] },
      { id: 'closes', href: '#/closes', icon: 'checkcircle', roles: ['confirmation'] },
    ],
  },
  { id: 'filtre', icon: 'filter', roles: ['confirmation'], subs: MENU_TABS.filtre, flow: true, hidden: true, cond: 'services', tabRoles: { reglages: BOARDS }, tabNames: { prefix: 'leadsflow.tabs.filtre' } },
  { id: 'qualifies', icon: 'userplus', roles: ['confirmation'], subs: MENU_TABS.qualifies, flow: true, hidden: true, cond: 'services', tabRoles: { reglages: BOARDS }, tabNames: { prefix: 'leadsflow.tabs.qualifies' } },
  { id: 'rdvs', icon: 'calendar', roles: ['confirmation', 'depot'], subs: MENU_TABS.rdvs, hidden: true, cond: 'services', tabRoles: { avenir: ['confirmation'], venus: ['confirmation'], absents: ['confirmation'], reglages: BOARDS }, tabNames: { prefix: 'leadsflow.tabs.rdvs' } },
  { id: 'nego', icon: 'handshake', roles: ['confirmation'], subs: MENU_TABS.nego, hidden: true, cond: ['services', 'negotiates'], tabRoles: { reglages: BOARDS }, tabNames: { prefix: 'leadsflow.tabs.nego' } },
  { id: 'closes', icon: 'checkcircle', roles: ['confirmation'], subs: MENU_TABS.closes, hidden: true, cond: 'services', tabNames: { prefix: 'leadsflow.tabs.closes' } },
  // its « Réglages » tab: the owners and the agent managers by default (each card inside keeps who may change it)
  { id: 'confirmation', icon: 'phone', roles: ['confirmation'], subs: MENU_TABS.confirmation, flow: true, hidden: true, cond: 'produits', tabRoles: { reglages: BOARDS }, tabNames: { prefix: 'confirmation.sub' } },
  { id: 'depot', icon: 'package', roles: DEPOT, subs: MENU_TABS.depot, flow: true, hidden: true, cond: 'produits', tabRoles: { reglages: [] }, tabNames: { prefix: 'depot.stage' } },
  { id: 'suivi', icon: 'route', roles: ['suivi', 'confirmation'], subs: MENU_TABS.suivi, hidden: true, cond: 'produits', tabRoles: { messages: ['suivi'], stats: BOARDS, reglages: BOARDS }, tabNames: { prefix: 'suivi.tabs' }, tabAlias: { alertes_new: 'alertes', alertes_encours: 'alertes', erreurs: 'alertes', resolus: 'alertes', held: 'alertes' } },
  // Scanner left the menu (owner's ask, 24 Nov 2026: « we scan directly in the order »): its two scans are in Dépôt › « En
  // dispatch » and › « Retours »; the page stays for old links
  { id: 'scanner', icon: 'scanbar', roles: DEPOT, hidden: true, cond: 'produits' },
  // Rendez-vous: the sessions a service sells on its website (a training's seats), each booking called and confirmed by the
  // confirmation team, once an administrator turns it on (Management › Modules)
  { id: 'rendezvous', icon: 'calendar', roles: ['confirmation'], subs: MENU_TABS.rendezvous, cond: ['rdv', 'produits'], tabNames: { prefix: 'rdv.tabs' } },
  { id: 'sav', icon: 'headset', roles: AGENTS, subs: MENU_TABS.sav, tabRoles: { reglages: [] }, tabNames: { prefix: 'sav.views' } },
  { id: 'tournee', icon: 'navigation', roles: ['livreur'], cond: ['livreur', 'produits'] },
  // the agents see the products, the sales guides and the stock; the depot every tab
  {
    id: 'produits',
    icon: 'layers',
    roles: ['depot', 'confirmation', 'suivi'],
    // a service seller has no products (owner, 21 Dec 2026: « yes remove it »)
    cond: 'produits',
    subs: MENU_TABS.produits,
    tabRoles: { inventaire: DEPOT, mouvements: DEPOT, alertes: DEPOT, prevision: DEPOT, lots: DEPOT, fabrication: DEPOT, achats: DEPOT, depots: DEPOT, reglages: [] },
    tabNames: { prefix: 'produits.tabs' },
    // Produits › Prix: the products' prices, a part of the « Produits » tab
    tabAlias: { prix: 'produits' },
  },
  // Point de vente: the boutique's counter, once an administrator turns it on (Management › Modules)
  { id: 'pos', icon: 'store', roles: DEPOT, subs: MENU_TABS.pos, cond: 'pos', tabRoles: { reglages: ['vendeur'] }, tabNames: { prefix: 'pos.tabs' } },
  // AI Pilot: the AI agents (the owner, the marketers; not the confirmation agents and their supervisors). The Community
  // manager: Pilot Message and Pilot Comments only (never Pilot Content, Espace créateur or AI Spy)
  {
    id: 'pilotai',
    icon: 'sparkles',
    roles: ['vendeur', 'marketer', 'cm'],
    pages: ['messages', 'social', 'createur', 'cm', 'spy', 'comptes'],
    children: [
      { id: 'messages', href: '#/messages', count: 'msgs', tone: 'nc-a', icon: 'chat', roles: ['vendeur', 'cm'] },
      { id: 'social', href: '#/social', count: 'posts', tone: 'nc-a', icon: 'calendar', roles: ['marketer'] },
      { id: 'createur', href: '#/createur', icon: 'film', roles: ['marketer'] },
      { id: 'cm', href: '#/cm', count: 'cm', tone: 'nc-a', icon: 'comments', roles: ['marketer', 'cm'] },
      { id: 'spy', href: '#/spy', icon: 'eye', roles: ['marketer'] },
      { id: 'comptes', href: '#/comptes', icon: 'link', roles: [] },
    ],
  },
  { id: 'messages', icon: 'chat', roles: ['vendeur', 'cm'], hidden: true },
  { id: 'cm', icon: 'comments', roles: ['marketer', 'cm'], hidden: true },
  { id: 'social', icon: 'calendar', roles: ['marketer'], hidden: true },
  { id: 'createur', icon: 'film', roles: ['marketer'], hidden: true },
  { id: 'spy', icon: 'eye', roles: ['marketer'], hidden: true },
  { id: 'comptes', icon: 'link', roles: [], hidden: true },
  // Pilot Automations: the parts of pages/notify — the automations and their rules (administrators; the rules also for
  // the people who write them), the delivery messages (the suivi agents) and their settings
  {
    id: 'notify',
    icon: 'zap',
    roles: ['suivi'],
    rules: true,
    pages: ['notify'],
    children: [
      { id: 'auto', href: '#/notify/auto', icon: 'zap', roles: [], plan: ['notify'], match: { page: 'notify', subs: ['auto'] } },
      { id: 'assign', href: '#/notify/assign', icon: 'truck', roles: [], rules: true, plan: ['notify'], cond: 'produits', match: { page: 'notify', subs: ['assign'] } },
      { id: 'affectation', href: '#/notify/affectation', icon: 'users', roles: [], plan: ['notify'], match: { page: 'notify', subs: ['affectation'] } },
      // Pilot Checks: the owner's rules for the cases of the « Pilotix Judge » (offer, video, landing page, page trust, Meta, team)
      { id: 'autochecks', href: '#/notify/checks', icon: 'shield', roles: [], plan: ['notify'], match: { page: 'notify', subs: ['checks'] } },
      { id: 'automessages', href: '#/notify/messages', count: 'notify', tone: 'nc-a', icon: 'send', roles: ['suivi'], plan: ['notify'], match: { page: 'notify', subs: ['messages', 'cas', 'tester', 'resultats'] } },
      { id: 'autoreglages', href: '#/notify/reglages', icon: 'settings', roles: [], plan: ['notify'], match: { page: 'notify', subs: ['reglages'] } },
    ],
  },
  // Referral (the store's administrators) and « Code promo » (the welcome codes of the « Awareness » posts and ads)
  {
    id: 'referral',
    icon: 'gift',
    roles: ['marketer', 'vendeur'],
    pages: ['parrainage'],
    href: '#/parrainage',
    children: [
      { id: 'parrainage', href: '#/parrainage', icon: 'gift', roles: [], cond: 'store', match: { page: 'parrainage', subs: ['', 'amis'] } },
      { id: 'codepromo', href: '#/parrainage/codes', icon: 'tag', roles: ['marketer', 'vendeur'], plan: ['parrainage'], match: { page: 'parrainage', subs: ['codes'] } },
    ],
  },
  { id: 'parrainage', icon: 'gift', roles: ['marketer', 'vendeur'], hidden: true },
  // the customers: the suivi agents
  { id: 'clients', icon: 'users', roles: ['suivi'] },
  { id: 'marketing', icon: 'megaphone', roles: ['marketer'], subs: MENU_TABS.marketing, tabNames: { prefix: 'nav' } },
  { id: 'landing', icon: 'globe', roles: ['marketer'] },
  { id: 'caisse', icon: 'wallet', roles: [], subs: MENU_TABS.caisse },
  // Paie et tarifs: the admin, and the people he chose (owner, 7 Dec 2026)
  { id: 'paie', icon: 'wallet', roles: [], payBoss: true, subs: MENU_TABS.paie },
  // an employee's own caisse
  { id: 'macaisse', icon: 'wallet', roles: ['confirmation', 'suivi', 'depot', 'agent_manager'], cond: 'notAdmin' },
  // Partenaires: couriers, the store's livreurs, confirmation agencies, marketers (administrators), influenceurs
  {
    id: 'partenaires',
    icon: 'handshake',
    roles: ['marketer'],
    pages: ['livraison', 'agences', 'marketers', 'influenceurs'],
    children: [
      // a service seller delivers nothing (owner, 21 Dec 2026: « we remove company de livraison »)
      { id: 'livraison', href: '#/livraison/societes', icon: 'truck', roles: [], plan: ['livraison'], cond: 'produits', match: { page: 'livraison', subs: ['', 'societes', 'api'] } },
      { id: 'livreurs', href: '#/livraison/livreurs', icon: 'navigation', roles: [], plan: ['livraison', 'livreurs'], cond: 'produits', match: { page: 'livraison', subs: ['livreurs'] } },
      { id: 'agences', href: '#/agences', icon: 'handshake', roles: [], cond: 'partners' },
      { id: 'marketers', href: '#/marketers', icon: 'trend', roles: [], cond: 'partners' },
      { id: 'influenceurs', href: '#/influenceurs', icon: 'camera', roles: ['marketer'] },
    ],
  },
  { id: 'livraison', icon: 'truck', roles: [], subs: MENU_TABS.livraison, hidden: true, cond: 'produits' },
  { id: 'influenceurs', icon: 'camera', roles: ['marketer'], hidden: true },
  { id: 'utilisateurs', icon: 'usercog', roles: [], manageUsers: true, subs: MENU_TABS.utilisateurs },
  { id: 'agences', icon: 'handshake', roles: [], cond: 'partners', hidden: true },
  { id: 'marketers', icon: 'trend', roles: [], cond: 'partners', hidden: true },
  { id: 'management', icon: 'briefcase', roles: [], affect: true, subs: MENU_TABS.management },
  { id: 'reglages', icon: 'settings', roles: [] },
  { id: 'aide', icon: 'help', roles: null },
  { id: 'profil', icon: 'usercog', roles: null, hidden: true, subs: MENU_TABS.profil, personal: true },
  { id: 'boutiques', icon: 'store', roles: null, hidden: true, personal: true },
];

// ---------------------------------------------------------------- the team screens (Écrans)
/**
 * The store's menu split into one screen per team, picked in a dropdown at the top of the menu (with each screen's red
 * counts). A screen lists the menu items and group lines it shows (by id); « Ancien menu » (all) shows everything. The
 * pages and their links do not change: a screen only chooses which menu lines are shown.
 */
export type SpaceId = 'all' | 'marketing' | 'sponsor' | 'cm' | 'service' | 'depot' | 'finance' | 'admin';
export interface Space {
  id: SpaceId;
  icon: string;
  /** menu items (top level) and group lines (by id) shown on this screen */
  items: string[];
  /** menu counts (useMenuCounts keys) summed in the dropdown's red badge */
  counts: string[];
}
/** always shown, whatever the screen */
export const SPACE_ALWAYS = ['accueil', 'aide'];
export const SPACES: Space[] = [
  { id: 'marketing', icon: 'megaphone', items: ['marketing', 'createur', 'social', 'influenceurs', 'parrainage', 'codepromo'], counts: ['posts'] },
  { id: 'sponsor', icon: 'trend', items: ['marketing', 'landing', 'spy', 'autochecks'], counts: ['landing'] },
  { id: 'cm', icon: 'chat', items: ['messages', 'cm', 'confirmees', 'enroute', 'codepromo'], counts: ['msgs', 'cm'] },
  { id: 'service', icon: 'phone', items: ['dashboard', 'pipeline', 'filtre', 'qualifies', 'rdvs', 'nego', 'closes', 'confirmation', 'rendezvous', 'enlivraison', 'suivi', 'confirmees', 'enroute', 'livrees', 'tout', 'sav', 'auto', 'assign', 'affectation', 'autochecks', 'automessages', 'autoreglages', 'clients', 'codepromo'], counts: ['conf', 'rdv', 'suivi', 'sav', 'notify'] },
  { id: 'depot', icon: 'package', items: ['dashboard', 'depot', 'scanner', 'produits', 'pos', 'tournee', 'livreurs'], counts: ['depot', 'lowStock'] },
  { id: 'finance', icon: 'wallet', items: ['caisse', 'paie', 'macaisse'], counts: [] },
  { id: 'admin', icon: 'usercog', items: ['utilisateurs', 'management', 'reglages', 'livraison', 'agences', 'marketers', 'comptes'], counts: [] },
];
/** Is this menu item or group line on the screen? */
export const onSpace = (space: SpaceId, id: string): boolean => {
  if (space === 'all' || SPACE_ALWAYS.includes(id)) return true;
  return !!SPACES.find((s) => s.id === space)?.items.includes(id);
};

// ---------------------------------------------------------------- reading the list
/** The menu's item of a page (its own line, or the hidden page a group's line opens). */
export const menuItem = (id: string) => STORE_MENU.find((n) => n.id === id);
/** A group's line, and its group. */
export function menuLine(id: string): { line: MenuLine; group: MenuItem } | null {
  for (const g of STORE_MENU) for (const c of g.children ?? []) if (c.id === id) return { line: c, group: g };
  return null;
}
/**
 * Is this page (or line) of the menu for this kind of business? Only the conds « produits », « services » and
 * « negotiates » count, its own and its group's: a page with none of them is for every business (a products store never
 * sees the Leads pages, a service never sees Commandes, Dépôt…).
 */
export function pageForBusiness(id: string, business: Business | null | undefined): boolean {
  const b = businessOf(business);
  const l = menuLine(id);
  const conds = [...condList(menuItem(id)?.cond), ...(l ? [...condList(l.line.cond), ...condList(l.group.cond)] : [])];
  return conds.every((c) => (c === 'produits' ? !sellsService(b) : c === 'services' ? sellsService(b) : c === 'negotiates' ? negotiates(b) : true));
}

/** The screens a page or a line is on (a group's own page: the screens of its lines). */
export function screensOf(id: string): SpaceId[] {
  const direct = SPACES.filter((s) => s.items.includes(id)).map((s) => s.id);
  if (direct.length) return direct;
  const g = menuItem(id);
  if (g?.children) return SPACES.filter((s) => g.children!.some((c) => s.items.includes(c.id))).map((s) => s.id);
  return [];
}

// ---------------------------------------------------------------- the menu's pages, in order (Utilisateurs › Rôles)
export interface MenuTab {
  id: string;
  /** i18n key of its name, as the page's tab bar writes it */
  label: string;
  /** who sees it by default */
  roles: Role[] | null;
}
export interface MenuPage {
  /** the page's id (for a group's line, the line's: 'automessages') */
  id: string;
  /** the menu group it sits in (Commandes, AI Pilot…), null for a line of its own */
  group: string | null;
  icon: string;
  /** who sees it by default: null everyone, [] the administrators only */
  roles: Role[] | null;
  /** i18n key of its name, as the menu writes it */
  label: string;
  /** its tabs (none for an administrators' page, or one whose parts are the group's lines) */
  tabs: MenuTab[];
  /** everyone's, always there (Accueil, Aide) */
  always: boolean;
  /** the team screens it is on (a group's own page: its lines' screens) */
  screens: SpaceId[];
}

/** The ids of the groups' lines (a hidden page of the same id is the page the line opens). */
const LINE_IDS = new Set(STORE_MENU.flatMap((n) => (n.children ?? []).map((c) => c.id)));
/** Pages whose parts are the lines of a group (Pilot Automations', Referral's, Partenaires'): no tabs of their own. */
const SPLIT = new Set(STORE_MENU.flatMap((n) => n.children ?? []).map((c) => c.match?.page).filter((p): p is string => !!p));

/** The i18n key of a tab's name. */
export function menuTabLabel(item: MenuItem, tab: string): string {
  return item.tabNames?.each?.[tab] ?? `${item.tabNames?.prefix ?? `${item.id}.tabs`}.${tab}`;
}

function tabsFor(item: MenuItem | undefined, roles: Role[] | null): MenuTab[] {
  if (!item?.subs || (roles && !roles.length) || SPLIT.has(item.id)) return [];
  return item.subs.map((t) => ({ id: t, label: menuTabLabel(item, t), roles: item.tabRoles?.[t] ?? roles }));
}

function pagesOfMenu(): MenuPage[] {
  const out: MenuPage[] = [];
  const add = (id: string, group: string | null, icon: string, roles: Role[] | null, label: string, item: MenuItem | undefined) => {
    if (out.some((p) => p.id === id)) return;
    out.push({ id, group, icon, roles, label, tabs: tabsFor(item, roles), always: roles === null, screens: screensOf(id) });
  };
  for (const n of STORE_MENU) {
    if (n.personal) continue;
    if (n.children) {
      if (n.ownPage) add(n.id, n.id, n.icon, n.roles, n.pageName ?? `nav.${n.id}`, n);
      for (const c of n.children) if (!c.tabOf) add(c.id, n.id, c.icon ?? n.icon, c.roles ?? n.roles, `nav.sub.${c.id}`, menuItem(c.id));
    } else if (!LINE_IDS.has(n.id)) add(n.id, null, n.icon, n.roles, `nav.${n.id}`, n);
  }
  return out;
}

/** Every page of the store's menu, in the menu's order: a group's lines under it, the pages they open with them. */
export const MENU_PAGES: readonly MenuPage[] = pagesOfMenu();

/** The menu's lines that are a page's tab (Commandes › Livré): line id → the tab's page. */
export const TAB_LINES: ReadonlyMap<string, string> = new Map(STORE_MENU.flatMap((n) => n.children ?? []).filter((c) => c.tabOf).map((c) => [c.id, c.tabOf!] as const));

/** A tab as the app's address names it ('suivi', 'alertes_new' → 'alertes'). */
export const menuTabOf = (page: string, sub: string) => menuItem(page)?.tabAlias?.[sub] ?? sub;
/** The i18n key of a page's tab name ('sav', 'stats' → 'sav.views.stats'), for the page's tab bar. */
export function menuTabName(page: string, tab: string): string {
  const item = menuItem(page);
  return item ? menuTabLabel(item, tab) : `${page}.tabs.${tab}`;
}
