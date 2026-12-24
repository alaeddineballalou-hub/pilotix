import type { Business } from './business';
// Pilotix as a service: what each shop may use, menu by menu (the same ids as the app's menu, apps/web/src/layout/nav.ts).
//
// A list of features (a plan's, or a shop's after its own changes) holds:
//   'produits'           → the menu item is included, with all its sub-menus
//   '-produits/achats'   → …except this sub-menu
//   '*'                  → every menu item (still minus the '-…' sub-menus listed)
// null = everything (a shop with no limits: the owner's own shop).
// Menu items added to Pilotix later are off for existing plans until the plan includes them; their sub-menus come
// with them (a sub-menu is on unless it is listed as '-…').

export interface FeatureNode {
  /** a menu item (nav id) */
  key: string;
  /** always on: the shop cannot work without it */
  always?: boolean;
  /** its sub-menus that can be turned off one by one */
  subs?: readonly string[];
}

export const FEATURES: readonly FeatureNode[] = [
  { key: 'accueil', always: true },
  { key: 'dashboard', subs: ['overview', 'doctor', 'confirmation', 'depot', 'suivi', 'livreurs', 'sav'] },
  { key: 'commandes', subs: ['confirmation', 'depot', 'suivi'] },
  { key: 'scanner' },
  { key: 'sav' },
  { key: 'tournee' },
  { key: 'produits', subs: ['stock', 'inventaire', 'produits', 'guides', 'mouvements', 'alertes', 'prevision', 'lots', 'fabrication', 'achats', 'depots'] },
  { key: 'pilotai', subs: ['messages', 'cm', 'social', 'notify'] },
  { key: 'clients' },
  { key: 'marketing', subs: ['publicite', 'strategies', 'formulaires', 'campagnes', 'catalogue', 'influenceurs', 'marketer', 'spy'] },
  { key: 'landing' },
  { key: 'caisse', subs: ['overview', 'due', 'done', 'livreurs', 'journal', 'paie'] },
  { key: 'macaisse' },
  { key: 'livraison', subs: ['societes', 'pilot', 'api', 'livreurs', 'preferences'] },
  { key: 'utilisateurs', always: true },
  { key: 'management', subs: ['plans', 'statuts', 'affectation', 'prix', 'canaux', 'notifications', 'alertes', 'stock', 'livreur', 'modules', 'archive'] },
  { key: 'reglages', always: true },
];

const TOP = new Map(FEATURES.map((f) => [f.key, f]));
const ALWAYS = new Set(FEATURES.filter((f) => f.always).map((f) => f.key));

/** Every key a list may hold: the menu items, and their sub-menus as 'item/sub'. */
export const FEATURE_KEYS: readonly string[] = FEATURES.flatMap((f) => [f.key, ...(f.subs ?? []).map((s) => `${f.key}/${s}`)]);

/** A key Pilotix knows ('dashboard', 'produits/achats'). */
export function isFeatureKey(key: string): boolean {
  const [top, sub, more] = key.split('/');
  const f = TOP.get(top);
  if (!f || more !== undefined) return false;
  return sub === undefined || !!f.subs?.includes(sub);
}

/** Is this menu item ('produits') or sub-menu ('produits/achats') on? */
export function featureOn(features: readonly string[] | null | undefined, key: string): boolean {
  if (!features) return true;
  const [top, sub] = key.split('/');
  if (ALWAYS.has(top)) return true;
  if (!features.includes('*') && !features.includes(top)) return false;
  return !sub || !features.includes(`-${top}/${sub}`);
}

/**
 * A shop's features: its plan's list, plus what was turned on for this shop, minus what was turned off (menu items or
 * sub-menus). null = everything.
 */
export function effectiveFeatures(plan: readonly string[] | null | undefined, on: readonly string[] = [], off: readonly string[] = []): string[] | null {
  const base = plan ?? ['*'];
  const all = base.includes('*');
  const minus = new Set(base.filter((k) => k.startsWith('-')).map((k) => k.slice(1)));
  if (all && !minus.size && !off.length) return null;
  const tops = new Set<string>(all ? FEATURES.map((f) => f.key) : base.filter((k) => TOP.has(k)));
  for (const k of on) {
    if (!isFeatureKey(k)) continue;
    if (k.includes('/')) {
      minus.delete(k);
      tops.add(k.split('/')[0]);
    } else tops.add(k);
  }
  for (const k of off) {
    if (!isFeatureKey(k)) continue;
    if (k.includes('/')) minus.add(k);
    else tops.delete(k);
  }
  for (const a of ALWAYS) tops.add(a);
  const subs = [...minus].filter((s) => isFeatureKey(s) && tops.has(s.split('/')[0])).map((s) => `-${s}`);
  return [...FEATURES.map((f) => f.key).filter((k) => tops.has(k)), ...subs.sort()];
}

/** The list a plan editor saves: the menu items ticked, and the sub-menus unticked under them. */
export function featureList(on: (key: string) => boolean): string[] {
  const out: string[] = [];
  for (const f of FEATURES) {
    if (!f.always && !on(f.key)) continue;
    out.push(f.key);
    for (const s of f.subs ?? []) if (!on(`${f.key}/${s}`)) out.push(`-${f.key}/${s}`);
  }
  return out;
}

/** Pages that belong to a menu group (Commandes, Pilot AI) or to another page. */
const PAGE_PARENT: Record<string, [string, string | null]> = {
  confirmation: ['commandes', 'confirmation'],
  depot: ['commandes', 'depot'],
  suivi: ['commandes', 'suivi'],
  livrees: ['commandes', null],
  retournees: ['commandes', null],
  messages: ['pilotai', 'messages'],
  cm: ['pilotai', 'cm'],
  // AI social media manager: the posts planned on a calendar
  social: ['pilotai', 'social'],
  // Espace créateur: a line of AI Pilot's menu under Pilot Content (#/createur), switched on and off with Pilot Content
  createur: ['pilotai', 'social'],
  notify: ['pilotai', 'notify'],
  // Pilot AI › Comptes: the Facebook and TikTok accounts the agents use
  comptes: ['pilotai', null],
  // AI Spy: a line of AI Pilot's menu (#/spy), its plan switch still Marketing's AI Spy (marketing/spy)
  spy: ['marketing', 'spy'],
  // Influenceurs: a line of Partenaires (#/influenceurs), its plan switch still Marketing's Influenceurs (marketing/influenceurs)
  influenceurs: ['marketing', 'influenceurs'],
  // Paie et tarifs: with Caisse › Paie (the same plan switch)
  paie: ['caisse', 'paie'],
};

/** The features a page of the app needs (with its sub-page, e.g. produits + achats). Pages not listed need none. */
export function routeFeatures(page: string, sub?: string): string[] {
  const parent = PAGE_PARENT[page];
  if (parent) return parent[1] ? [parent[0], `${parent[0]}/${parent[1]}`] : [parent[0]];
  const f = TOP.get(page);
  if (!f) return [];
  return sub && f.subs?.includes(sub) ? [page, `${page}/${sub}`] : [page];
}

export const routeAllowed = (features: readonly string[] | null | undefined, page: string, sub?: string) => routeFeatures(page, sub).every((k) => featureOn(features, k));

/**
 * Actions that belong to a paid feature: refused by the server when the shop's plan does not include it (the menu
 * hides the page; this stops a direct call, a webhook or a scheduled job for it).
 */
export const PROC_FEATURES: readonly (readonly [prefix: string, feature: string])[] = [
  ['dellal.', 'pilotai/messages'],
  // the AI social media manager's actions (before the CM AI agent's: same first letters)
  ['cm.plan.', 'pilotai/social'],
  // Espace créateur (its credits, its AI tools): with Pilot Content
  ['createur.', 'pilotai/social'],
  ['cm.', 'pilotai/cm'],
  ['notify.', 'pilotai/notify'],
  ['auto.', 'pilotai/notify'],
  ['spy.', 'marketing/spy'],
  ['strat.', 'marketing/strategies'],
  ['leads.', 'marketing/formulaires'],
  ['campaigns.', 'marketing/campagnes'],
  ['metacatalog.', 'marketing/catalogue'],
  // Influenceurs' own actions, by their full names: the other « partners.… » ones are the Agences', the Marketers' and
  // « Trouver un marketer Pro », which do not belong to Influenceurs
  ['partners.board', 'marketing/influenceurs'],
  ['partners.refresh', 'marketing/influenceurs'],
  ['partners.add', 'marketing/influenceurs'],
  ['partners.lookup', 'marketing/influenceurs'],
  ['partners.note', 'marketing/influenceurs'],
  ['partners.ask', 'marketing/influenceurs'],
  ['partners.revoke', 'marketing/influenceurs'],
  ['ads.', 'marketing/publicite'],
  ['mk.', 'marketing/marketer'],
  ['landing.', 'landing'],
  // the shop's website (Landing pages › Website) comes with the landing pages
  ['site.', 'landing'],
  ['channels.sheet.', 'management/canaux'],
  ['archive.', 'management/archive'],
];

/** (an entry ending with « . » covers every action that starts with it; any other entry, that one action only) */
export function procFeature(name: string): string | null {
  for (const [p, f] of PROC_FEATURES) if (p.endsWith('.') ? name.startsWith(p) : name === p) return f;
  return null;
}

/**
 * Background jobs (apps/server/src/jobs.ts) that belong to a feature: a job is skipped for a shop whose plan does not
 * include it. null = every shop. A job missing here runs for no shop (the jobs handled before the gate — partitions,
 * reminders, backups… — are not shops' work and are not listed).
 */
export const JOB_FEATURES = {
  'courier-sync': null,
  'meta-sync': 'marketing/publicite',
  'landing-run': 'landing',
  'dellal-followups': 'pilotai/messages',
  'dellal-autoorders': 'pilotai/messages',
  'dellal-catchup': 'pilotai/messages',
  'cm-sweep': 'pilotai/cm',
  'cm-plan': 'pilotai/social',
  'notify-run': 'pilotai/notify',
  'auto-run': 'pilotai/notify',
  'depot-push': null,
  // Confirmation › « Bloquer jusqu'à l'appel »: the agents away from Pilotix with a new order waiting get a notification
  'conf-push': null,
  'pilot-run': null,
  'assign-run': null,
  // the bell: callbacks whose time came, the depot's orders to prepare
  'inbox-run': null,
  'coverage-refresh': null,
  // Sociétés de livraison › Communes (the « 0 faute » plan, lock 5): each company's communes read again and linked, the
  // orders' commune numbers filled, what ZR saved for the last parcels compared; the owners told of what to check
  'communes-guard': null,
  // ZR pickup points, checked hourly.
  'desks-refresh': null,
  'spy-scan': 'marketing/spy',
  'spy-videos': 'marketing/spy',
  'leads-catchup': 'marketing/formulaires',
  'campaigns-run': 'marketing/campagnes',
  'catalog-run': 'marketing/catalogue',
  // Produits › « Prêt »: every shop (what it can give is asked: readiness.ts)
  'ready-sync': null,
  'ads-pilot': 'marketing/publicite',
  'sheets-sync': 'management/canaux',
  // agent pay: the people still without a pay plan, told to the admins and to whoever added them (a store with
  // Caisse › Paie, an agency; the proc answers « nothing » elsewhere)
  'pay-plan-alert': null,
  // Confirmation: the orders at the shop's « Annuler après N appels sans réponse » or more, cancelled with no message
  'noanswer-sweep': null,
  // Pilot AI, every night (`pilotNight`, started before the gate): the shops it reads must have Pilot AI › Messages
  'pilot-ai-night': 'pilotai/messages',
  // call recording: the recordings older than 30 days deleted, every hour, in every shop and agency (callrec.ts)
  'callrec-purge': null,
  // Studio photo › Atelier: the videos nobody checked (a page closed) checked by the server, refunded when Higgsfield said
  // no or never made them, deleted there when nobody took them within a day (atelier.ts › createur.atelierSettle)
  'atelier-settle': 'pilotai/social',
} as const satisfies Readonly<Record<string, string | null>>;

/** The feature a job needs (null = none; undefined = a job that runs for no shop). */
export const jobFeature = (name: string): string | null | undefined =>
  Object.prototype.hasOwnProperty.call(JOB_FEATURES, name) ? (JOB_FEATURES as Readonly<Record<string, string | null>>)[name] : undefined;

/**
 * « Bientôt » (Control Room › Réglages): a menu item or sub-menu Pilotix is still finishing. Every boutique's menu
 * shows it greyed with « Bientôt », nobody can open it, and the server refuses its actions. Known keys only, never one
 * a shop cannot work without.
 */
export function cleanSoon(v: unknown): string[] {
  if (!Array.isArray(v)) return [];
  const ok = (k: unknown): k is string => typeof k === 'string' && isFeatureKey(k) && !ALWAYS.has(k.split('/')[0]);
  return [...new Set(v.filter(ok))];
}

/** Is this feature ('marketing/influenceurs'), or the menu item it is under, in the « Bientôt » list? */
export const soonHas = (soon: readonly string[] | null | undefined, key: string) => !!soon?.length && (soon.includes(key) || soon.includes(key.split('/')[0]));

// ---------------------------------------------------------------- the shop, as the app shows it
export type ShopState = 'trial' | 'active' | 'grace' | 'expired' | 'suspended' | 'archived' | 'deleted';

/** What a logged-in user knows of their shop's subscription (a multi-shop server only). */
export interface ShopInfo {
  id: number;
  slug: string;
  name: string;
  /** the server owner's own shop (old links without /s/<slug> lead to it) */
  primary: boolean;
  demo: boolean;
  state: ShopState;
  plan: string | null;
  /** the plan's price per month (DA) */
  planPrice: number | null;
  /** the plan's price for a year paid at once (DA), when it has one */
  planPriceYear: number | null;
  trialEndsAt: string | null;
  paidUntil: string | null;
  /** days until the end of the trial / the paid period (grace: until the shop is locked) */
  daysLeft: number | null;
  /** unpaid or suspended: only the lock screen */
  locked: boolean;
  /** null = everything */
  features: string[] | null;
  /**
   * « Bientôt » (Control Room › Réglages): what this shop's plan includes but Pilotix keeps closed for now (off in
   * `features`); the menu shows it greyed with « Bientôt ». Missing: none.
   */
  soon?: string[];
  maxUsers: number | null;
  /** livreurs the plan allows (null = no limit) */
  maxDrivers: number | null;
  /** orders per month the plan includes (null = no limit), and this month's count so far */
  maxOrdersMonth: number | null;
  ordersMonth: number | null;
  /** how to pay (shown on the trial / renewal banners and the lock screen) */
  payment: { text: string; phone: string; whatsapp: string } | null;
  /** a message from Pilotix to every shop (maintenance, news) */
  notice: { text: string; tone: 'info' | 'warn' } | null;
  /** the person logged in created this store (only they can delete it; nobody else can touch their account) */
  owner: boolean;
  /** the owner's account in this store (the team list marks it; other admins cannot change it) */
  ownerProfileId: number | null;
  /** other stores this person can open with the same e-mail (the account menu offers to switch) */
  stores: number;
  /** this person can add a store of their own (sign-ups open, under their limit) */
  canAddStore: boolean;
  /** the stores this person owns, and how many they may own (« 2 boutiques sur 3 »; null: not known here) */
  ownStores?: number;
  maxStores?: number | null;
  /**
   * One plan per seller: the seller's first boutique, when this one follows it (its plan, period, limits and payment
   * are that one's: one payment for all the seller's boutiques). null: this boutique holds the plan itself.
   */
  mainShop?: { id: number; name: string } | null;
  /** the boutiques billed together with this one (the seller's: 1 when alone) */
  sellerStores?: number;
  /** « Créer mon agence » (the person has no confirmation agency yet) */
  canAddAgency?: boolean;
  /** « Créer mon espace marketer » (the person has no marketer space yet) */
  canAddMarketer?: boolean;
  /** unread answers from Pilotix in « Contacter Pilotix » */
  supportUnread: number;
  /** the shop's own domain name for its landing pages (myshop.com): pending until its DNS points to the server */
  domain?: { name: string; status: 'pending' | 'ok' } | null;
  /** a store, or a partner's own space: a confirmation agency or a marketer (sellers, team, prices, payments) */
  kind?: 'store' | 'agency' | 'marketer';
  /** a store's kind of business (shared business.ts): « produits », or the service it sells (Leads instead of Commandes) */
  business?: Business;
  /** the code others type to find it (a store: K7Q-29X; an agency: AG-7K2Q; a marketer: MK-7K2Q) */
  code?: string | null;
  /** a partner (agency, marketer) checked by Pilotix (before that it cannot work with stores) */
  verified?: boolean;
}

/**
 * One of the person's boutiques (« Mes boutiques », the boutique at the bottom of the menu): a store they can open, or a
 * partner's space of theirs (a confirmation agency, a marketer). A seller never adds another seller: one account, many
 * boutiques.
 */
export interface Boutique {
  /** the shop's id on the platform (0: the only shop of a server with one shop, or the in-browser preview) */
  id: number;
  name: string;
  /** the first part of its pages' links: <site>/<slug>/<page> */
  slug: string;
  /** its logo: a small picture (data URL), or null */
  logo: string | null;
  kind: 'store' | 'agency' | 'marketer';
  /** the person created it: only they change its name, its link and its logo */
  owner: boolean;
  /** the boutique open now */
  current: boolean;
  /** unpaid or suspended by Pilotix */
  locked: boolean;
  /** its former links, which still lead to it (newest first) */
  oldSlugs: string[];
}
