import { cmOnly, condList, isLivreurOnly, isShopManager, type MenuCond, type MenuConds, menuRight, negotiates, onSpace, type Role, sellsService, SPACE_ALWAYS, SPACES, type SpaceId, STORE_MENU } from '@pilotix/shared';
import { backend } from '../lib/backend';
import { currentShop, pageIsOn, pageIsSoon } from '../lib/features';
import { moduleOn } from '../lib/modules';
import { ownRoles, rightOn } from '../lib/rights';

/**
 * The menu, as in the original Pilotix (final layout): sub-pages appear as a stage bar inside the page,
 * except the groups ("Commandes", "Pilot AI") whose children stay in the menu with their counts.
 * roles: null = everyone, [] = admin only. A store's menu is the shared list (STORE_MENU); a partner's spaces are below.
 */
export interface NavChild {
  id: string;
  href: string;
  /** live count key (useMenuCounts) and its colour */
  count?: string;
  tone?: string;
  /** icon when the sidebar is folded */
  icon?: string;
  /** who sees this child (admins always); none = everyone who sees the group */
  roles?: Role[];
  /** it is lit on these tabs of a page (an agency's « En livraison » / « Suivi » / « Livré » / « Annulé »: Suivi's tabs) */
  match?: { page: string; subs: string[] };
  /** the plan's menu (and sub-menu) this child belongs to, when its id is not a page of its own (default: its id) */
  plan?: [page: string, sub?: string];
  /** also shown to the people who write the « Pilot Auto Assign » rules (Utilisateurs › Rôles) */
  rules?: boolean;
  /** only shown when this returns true (session roles) */
  onlyIf?: (roles: Role[], isAdmin: boolean) => boolean;
  /** the line opens the tab of the same id of this page (Commandes › Livré) */
  tabOf?: string;
  /** with tabOf: the page's other tabs this line also stands for (Commandes › En livraison: its old Bloqués) */
  tabsToo?: string[];
  /** its name's i18n key, when it is not « nav.sub.<id> » (« Terminé ») */
  name?: string;
}

export interface NavItem {
  id: string;
  icon: string;
  roles: Role[] | null;
  /** the page's tabs (its first one opens when the address names none) */
  subs?: readonly string[];
  /** stage bar drawn with › arrows (a flow) instead of tabs */
  flow?: boolean;
  /** only shown when this returns true (session roles) */
  onlyIf?: (roles: Role[], isAdmin: boolean) => boolean;
  hidden?: boolean;
  /** also shown to people the administrator allowed to create accounts and set passwords */
  manageUsers?: boolean;
  /** also shown to the people who write the « Pilot Auto Assign » rules (ticked in Utilisateurs) */
  rules?: boolean;
  /** also shown to the people the administrator lets set the Affectation automatique */
  affect?: boolean;
  /** also shown to the people the administrator chose to manage the pay (Paie et tarifs › Accès) */
  payBoss?: boolean;
  /** menu children: the item is a group (Commandes, Pilot AI) */
  children?: NavChild[];
  /** pages of the group: it is highlighted on them, and shows its bar under the header when the sidebar is folded */
  pages?: string[];
  /** where the group's line leads when the sidebar is folded (default: its first child) */
  href?: string;
  /** a group that is also a page of its own (Commandes) */
  ownPage?: boolean;
  pageName?: string;
  tabRoles?: Record<string, Role[]>;
  tabNames?: { prefix?: string; each?: Record<string, string> };
  tabAlias?: Record<string, string>;
  personal?: boolean;
}

/**
 * An agent who leads no one (confirmation, suivi, dépôt — not an administrator, a vendeur or an agent manager): he has no
 * Accueil, his Dashboard is his home (his Co-Pilot folded, what waits now, his numbers next to his team's, with his rank).
 */
export function isPlainAgent(roles: Role[], isAdmin: boolean): boolean {
  return roles.some((r) => r === 'confirmation' || r === 'suivi' || r === 'depot') && !isShopManager({ isAdmin, roles });
}

/** When a line is shown, beyond its roles (the store's menu says which: packages/shared/src/menu.ts). */
const COND: Record<MenuCond, (roles: Role[], isAdmin: boolean) => boolean> = {
  // a service seller has no Dashboard yet (its Leads' numbers are not built): everyone keeps the Accueil there
  home: (r, admin) => !isPlainAgent(r, admin) || !pageIsOn('dashboard') || servicesShop(),
  board: (r, admin) => !admin && !r.some((x) => x === 'vendeur' || x === 'agent_manager'),
  livreur: (r) => r.includes('livreur'),
  pos: () => moduleOn('pos'),
  rdv: () => moduleOn('rdv'),
  notAdmin: (_r, admin) => !admin,
  store: () => storeOnly(),
  partners: () => partnersOn(),
  // her own roles (her role includes Confirmation): a confirmation agent who is also a CM keeps the agents' lines
  cmOnly: (r, admin) => !admin && cmOnly(ownRoles(r)),
  // a store selling products, or a service (its kind of business: shared business.ts, chosen at the sign-up)
  produits: () => !servicesShop(),
  services: () => servicesShop(),
  // « Négociation »: Formation and École only (Cabinet and Salon go from the RDV to « Payé »)
  negotiates: () => negotiates(currentShop()?.business),
};

/** A line's conditions (one or several, all needed) as the item's `onlyIf`. */
const onlyIfOf = (c: MenuConds | undefined) => {
  const list = condList(c);
  return list.length ? { onlyIf: (roles: Role[], isAdmin: boolean) => list.every((k) => COND[k](roles, isAdmin)) } : {};
};

/**
 * A store's menu: the shared list (packages/shared/src/menu.ts: its pages, groups, tabs, team screens), the same one
 * Utilisateurs › Rôles and the server read.
 */
export const NAV: NavItem[] = STORE_MENU.map(({ cond, children, ...n }) => ({
  ...n,
  ...onlyIfOf(cond),
  ...(children ? { children: children.map(({ cond: c, ...ch }) => ({ ...ch, ...onlyIfOf(c) })) } : {}),
}));

/**
 * A group's child: its own roles (or the people who write the Pilot rules), or everyone who sees the group — left to
 * their role in Utilisateurs › Rôles — and in the shop's plan.
 */
export const canSeeChild = (c: NavChild, roles: Role[], isAdmin: boolean, canRules = false, has: (right: string | null) => boolean = rightOn, isOn: (page: string, sub?: string) => boolean = pageIsOn) =>
  // a line standing for several tabs (« Terminé »: Livré and Annulé) is shown when one of them is left to the person
  ((isAdmin || ((!c.roles || c.roles.some((r) => roles.includes(r))) && (has(menuRight(c.id)) || (!!c.tabOf && !!c.tabsToo?.some((t) => has(`tab:${c.tabOf}/${t}`)))))) || (!!c.rules && canRules)) &&
  (c.plan ? isOn(...c.plan) : isOn(c.id)) &&
  (!c.onlyIf || c.onlyIf(roles, isAdmin));

/**
 * « Bientôt » (control room › Réglages): a group's line the person would see, closed for now by Pilotix. The menu shows
 * it greyed with « Bientôt »; it opens nothing.
 */
export const isSoonLine = (c: NavChild, roles: Role[], isAdmin: boolean, canRules = false) => canSeeChild(c, roles, isAdmin, canRules, rightOn, pageIsSoon);

/**
 * The store's pages opened by a group's lines (Pilot Automations' tabs, Referral's, Partenaires'): the line's own right
 * decides, not the page's (the rights are a store's: a partner's space has none).
 */
const BY_LINES = new Set(NAV.flatMap((n) => n.children ?? []).map((c) => c.match?.page).filter((p): p is string => !!p));

/** (`has`: the person's rights, theirs by default; Utilisateurs › Rôles passes a role's to show its menu) */
export function canSee(item: NavItem, roles: Role[], isAdmin: boolean, canManageUsers = false, canRules = false, canAffect = false, has: (right: string | null) => boolean = rightOn, isOn: (page: string) => boolean = pageIsOn): boolean {
  // a menu the shop's plan does not include is not shown to anyone, administrators included
  if (!isOn(item.id)) return false;
  if (item.onlyIf && !item.onlyIf(roles, isAdmin)) return false;
  if (item.manageUsers && canManageUsers) return true;
  if (item.rules && canRules) return true;
  // Management, for the people the administrator lets set the Affectation (that page only)
  if (item.affect && canAffect) return true;
  if (item.roles === null || isAdmin) return true;
  if (!item.roles.some((r) => roles.includes(r))) return false;
  // Utilisateurs › Rôles: a page taken from the role (a group shows while one of its lines does)
  return !!item.children || BY_LINES.has(item.id) || has(menuRight(item.id));
}

/** « Bientôt »: a page of the menu (not a group) the person would see, closed for now by Pilotix (greyed, opens nothing). */
/** Paie et tarifs: also the people the administrator chose to manage the pay (session.canPay), within the shop's plan. */
export const payBossSees = (item: NavItem, canPay: boolean | undefined) => !!item.payBoss && !!canPay && pageIsOn(item.id);

export const isSoonItem = (item: NavItem, roles: Role[], isAdmin: boolean, canManageUsers = false, canRules = false, canAffect = false) =>
  !item.children && canSee(item, roles, isAdmin, canManageUsers, canRules, canAffect, rightOn, pageIsSoon);

/**
 * What a menu shows a person: its lines (a group: the lines it shows), and in a store the team screens (Écrans) they have,
 * with the one picked (« Ancien menu » when it is not one of theirs). The app's menu (Shell) and the role's menu in
 * Utilisateurs › Rôles both use it, so the two never differ.
 */
export function menuView(nav: NavItem[], see: { item: (n: NavItem) => boolean; line: (c: NavChild) => boolean }, picked: SpaceId, withScreens: boolean) {
  const kids = (n: NavItem) => (n.children ?? []).filter(see.line);
  // a group whose lines are all hidden (or out of the shop's plan) is not shown
  const all = nav.filter((n) => !n.hidden && see.item(n) && (!n.children || kids(n).length > 0));
  const onLine = (s: SpaceId, n: NavItem) => (n.children ? kids(n).some((c) => onSpace(s, c.id)) : onSpace(s, n.id));
  const screens = withScreens ? SPACES.filter((s) => all.some((n) => !SPACE_ALWAYS.includes(n.id) && onLine(s.id, n))) : [];
  const screen: SpaceId = screens.length > 1 && screens.some((s) => s.id === picked) ? picked : 'all';
  return { kids, screens, screen, items: all.filter((n) => onLine(screen, n)), kidsOn: (n: NavItem) => kids(n).filter((c) => onSpace(screen, c.id)) };
}

/** The group's line that opens this page and tab (#/notify/messages: « Messages »), if one does. */
export function lineFor(nav: NavItem[], page: string, sub: string | undefined): NavChild | null {
  for (const n of nav) for (const c of n.children ?? []) if (c.match?.page === page && c.match.subs.includes(sub ?? '')) return c;
  return null;
}

/** Where a user lands when the address doesn't match a page they can see (`own`: the person's own roles, not expanded). */
export function homeFor(roles: Role[], isAdmin: boolean, own: Role[] = roles): string {
  const on = (page: string) => pageIsOn(page) && rightOn(menuRight(page));
  if (isLivreurOnly({ isAdmin, roles }) && on('tournee')) return 'tournee';
  // the Community manager: her chats first, else the comments (her role brings the confirmation of her own orders, so
  // only her own roles tell her from a confirmation agent)
  if (!isAdmin && cmOnly(own)) {
    if (on('messages')) return 'messages';
    if (on('cm')) return 'cm';
  }
  if (!isAdmin && roles.includes('confirmation') && !roles.includes('vendeur') && roles.length === 1 && on('confirmation')) return 'confirmation';
  if (isPlainAgent(roles, isAdmin) && on('dashboard')) return 'dashboard';
  return 'accueil';
}

// ---------------------------------------------------------------- a confirmation agency's own space
/**
 * The menu of a confirmation agency: like a store's (Accueil, Commandes › Confirmation / Suivi, Utilisateurs,
 * Réglages), on its sellers' orders (the seller picker at the top of the page), plus its sellers and its bills.
 */
/**
 * The store's « Agences » and « Marketers »: on a multi-shop server (not in its shared demo shop, whose accounts every
 * visitor uses), and in the in-browser demo (its own agency and marketer are made there).
 */
/** A store that sells a service (Formation, École, Cabinet, Salon), not products. */
function servicesShop(): boolean {
  return sellsService(currentShop()?.business);
}

/** A store's own space (not a confirmation agency's or a marketer's). */
function storeOnly(): boolean {
  const s = currentShop();
  return !s?.kind || s.kind === 'store';
}

function partnersOn(): boolean {
  const s = currentShop();
  return s ? !s.demo : backend.kind === 'demo';
}

export const AGENCY_NAV: NavItem[] = [
  // an agent of the agency has no Accueil: the Dashboard is his home (what waits, his numbers and rank, his bonuses)
  { id: 'accueil', icon: 'home', roles: null, onlyIf: (r, admin) => !isPlainAgent(r, admin) },
  // the results over a period per seller, product, wilaya and agent (the chief and the agent managers)
  { id: 'analyse', icon: 'trend', roles: ['agent_manager'] },
  // what waits now and the period's numbers: the team for the chief and the managers, an agent his own
  { id: 'dashboard', icon: 'chart', roles: null },
  {
    id: 'commandes',
    icon: 'list',
    roles: ['confirmation', 'suivi', 'agent_manager'],
    pages: ['confirmation', 'suivi', 'commandes'],
    children: [
      // the parcel's way: confirmed → on the road with no problem → an alert (new, in progress, handled) → delivered → cancelled
      // a confirmation agent (or agency): Confirmation, En livraison, Livré, Annulé — to watch its orders move, no alert,
      // no claim, no swap; a suivi agent: En livraison → Annulé, no Confirmation; both: everything
      // (and swapped to another customer); the claims with the companies are in Alertes
      { id: 'confirmation', href: '#/confirmation', count: 'conf', tone: 'nc-n', icon: 'phone', roles: ['confirmation', 'agent_manager'] },
      { id: 'enlivraison', href: '#/suivi/enlivraison', count: 'enlivraison', tone: 'nc-n', icon: 'truck', roles: ['suivi', 'confirmation', 'agent_manager'], match: { page: 'suivi', subs: ['enlivraison', 'bloques', 'stats'] } },
      { id: 'alertes', href: '#/suivi/alertes_new', count: 'suivi', tone: 'nc-a', icon: 'alert', roles: ['suivi', 'confirmation', 'agent_manager'], match: { page: 'suivi', subs: ['alertes', 'alertes_new', 'alertes_encours', 'traites', 'reclamation'] } },
      // Livré, Annulé, Toutes les commandes: the store's own screens (Commandes), the agency's orders only — each agent
      // his own, its chiefs all of them (owner's choice, 24 Nov 2026: the same screens everywhere)
      // « Terminé »: Livré and Annulé on one line, as in a store (owner's choice, 27 Nov 2026)
      { id: 'livrees', href: '#/commandes/livrees', name: 'nav.sub.termine', icon: 'checkcircle', roles: ['suivi', 'confirmation', 'agent_manager'], match: { page: 'commandes', subs: ['livrees', 'annulees'] } },
      { id: 'tout', href: '#/commandes/tout', icon: 'list', roles: ['suivi', 'confirmation', 'agent_manager'], match: { page: 'commandes', subs: ['tout', ''] } },
    ],
  },
  { id: 'confirmation', icon: 'phone', roles: ['confirmation', 'agent_manager'], subs: ['nouvelles', 'attente', 'confirmees'], flow: true, hidden: true },
  { id: 'suivi', icon: 'route', roles: ['suivi', 'confirmation', 'agent_manager'], subs: ['enlivraison', 'alertes', 'traites', 'bloques', 'livres', 'annules'], hidden: true },
  { id: 'sav', icon: 'headset', roles: ['sav', 'agent_manager'], subs: ['tickets', 'attente', 'depot', 'livraison', 'livres', 'annules', 'satisfaction', 'termines'] },
  { id: 'produits', icon: 'layers', roles: ['confirmation', 'suivi', 'agent_manager'], subs: ['produits', 'stock'] },
  // « Mes gains »: what the agency owes me (my orders in every seller's store), my plans, my acomptes; a chef also what he
  // earned from each person of his team — never anyone else's pay, never the profit
  { id: 'gains', icon: 'wallet', roles: ['confirmation', 'suivi', 'agent_manager'], onlyIf: (_r, admin) => !admin },
  // « Caisse »: prices − fees = profit, live — the admin's only (owner, 12 Dec 2026: « caisse only for admin and the mes
  // gain for the others »)
  { id: 'caisse', icon: 'coins', roles: [] },
  // « Paie et tarifs » (owner, 7 Dec 2026: « all in one place »): fee templates, who is on which and paying, the sellers'
  // prices; the admin and the people he chose
  { id: 'paie', icon: 'wallet', roles: [], payBoss: true },
  // sorted by who: « Équipe » = the agency's people (accounts, who gets which order, pay, scores); « Vendeurs » = its
  // sellers (the list, their plans and prices, the bills)
  {
    id: 'equipe',
    icon: 'users',
    roles: [],
    manageUsers: true,
    pages: ['equipe'],
    href: '#/equipe/personnes',
    children: [
      // the accounts (a person allowed to add accounts sees this one only), who gets which order, the pay
      { id: 'eq-users', href: '#/equipe/personnes', icon: 'usercog', plan: ['equipe'], match: { page: 'equipe', subs: ['personnes', ''] } },
      { id: 'eq-affect', href: '#/equipe/repartition', icon: 'route', roles: [], plan: ['equipe'], match: { page: 'equipe', subs: ['repartition'] } },
      { id: 'eq-paie', href: '#/equipe/paie', icon: 'wallet', roles: [], plan: ['equipe'], match: { page: 'equipe', subs: ['paie'] } },
    ],
  },
  { id: 'vendeurs', icon: 'store', roles: [] },
  { id: 'reglages', icon: 'settings', roles: [] },
  // « Aide »: the same films as a store's (its agents send the photos too)
  { id: 'aide', icon: 'help', roles: null },
  { id: 'profil', icon: 'usercog', roles: null, hidden: true, subs: ['infos', 'parametres', 'securite'] },
  { id: 'boutiques', icon: 'store', roles: null, hidden: true },
];

// ---------------------------------------------------------------- a marketer's own space
/**
 * The menu of a marketer (who runs the ads of the stores it works for): like a store's Marketing (Publicité, its ad
 * sets), on its sellers' ads (the seller picker at the top of the page), plus its sellers, its bills, its team and its
 * settings.
 */
export const MARKETER_NAV: NavItem[] = [
  { id: 'accueil', icon: 'home', roles: null },
  { id: 'marketing', icon: 'megaphone', roles: ['marketer'], subs: ['publicite', 'strategies', 'marketer'] },
  { id: 'vendeurs', icon: 'store', roles: [] },
  { id: 'facturation', icon: 'receipt', roles: [] },
  { id: 'comptepro', icon: 'medal', roles: [] },
  // « Équipe » like a confirmation agency's (the owner's choice 1, 17 Dec 2026): its people in their pyramid, its jobs
  { id: 'equipe', icon: 'users', roles: [], manageUsers: true, pages: ['equipe'], href: '#/equipe/personnes' },
  // the pay like a confirmation agency's (his choice 2 of the same day): « Mes gains » for each person (his ad sets réussis,
  // his bonus, his % of the profit, his salary), « Paie et tarifs » for the admin and the people he chose
  { id: 'gains', icon: 'wallet', roles: ['marketer', 'agent_manager'], onlyIf: (_r, admin) => !admin },
  { id: 'paie', icon: 'wallet', roles: [], payBoss: true },
  { id: 'reglages', icon: 'settings', roles: [] },
  { id: 'profil', icon: 'usercog', roles: null, hidden: true, subs: ['infos', 'parametres', 'securite'] },
  { id: 'boutiques', icon: 'store', roles: null, hidden: true },
];

// ---------------------------------------------------------------- a store's team screens (Écrans)
// (in the shared menu list, with the pages: packages/shared/src/menu.ts)
export { onSpace, SPACE_ALWAYS, SPACES, type Space, type SpaceId } from '@pilotix/shared';
