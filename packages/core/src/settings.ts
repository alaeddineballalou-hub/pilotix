import { type AgencyJobSetup, CallSettings, CustomerMessages, DEFAULT_AGENCY_JOB_SETUP, DEFAULT_CALL_SETTINGS, DEFAULT_CUSTOMER_MESSAGES, DEFAULT_SCORE_RULES, DEFAULT_SUIVI_MESSAGES, PILOT_DEFAULT, type ConfStatus, type PilotConfig, type ScoreRules } from '@pilotix/shared';
import type { Db } from './db';
import { effectiveGrid } from './newwilayas';

export interface SuiviMotif {
  key: string;
  fr: string;
  ar: string;
  on: boolean;
  client?: boolean;
  /** « Résolu »: the agent must give the new delivery date */
  date?: boolean;
}

/** Affectation automatique: how a new order (Confirmation) or a new alert (Suivi) gets its agent (assign.ts). */
export interface AssignArea {
  /** manual: nobody is given anything; turn: one each in turn; load: the least busy; smart: the most likely to succeed */
  mode: 'manual' | 'turn' | 'load' | 'smart';
  /** the turns (and the « smart » learning) are kept per sales channel, per product, or for all */
  by: 'all' | 'channel' | 'product';
  /** statuses that do not count in an agent's work (« moins chargé »), e.g. confirmed */
  excluded: string[];
  /** open items an agent may hold (0: no limit) */
  max: number;
  /** an agent not seen for these minutes gives back what he never touched */
  offlineMin: number;
  sameClient: boolean;
  respectAccess: boolean;
  hideHistory: boolean;
  /** a fresh item goes first to an agent online and not on a call */
  speedFirst: boolean;
  /** a woman customer (her first name, or a product for women) goes to a woman agent when one can take it */
  womenToWomen: boolean;
  /** Suivi: an agent is chosen when the parcel's alert fires, or as soon as it is shipped */
  when: 'alert' | 'shipped';
  /** Suivi: the agent who confirmed the order gets it when he does Suivi and can take it (else the split) */
  toConfirmer: boolean;
  /** Rotation: what nobody acted on in time moves to another agent */
  rotation: AssignRotation;
  /** Confirmation (the owner, 9 Dec 2026, choice 1): a new order goes first to a chef d'équipe in turn (×2: two in a
   *  row), then the chef's own split (chefAssign) gives it to his team */
  chefs?: boolean;
  /** How the admin's orders go to the agents managers when `chefs` is on (the owner, 10 Dec 2026: « three types of
   *  affectation … each one has his own affectation auto »): manual — they wait, the admin gives them (« Assigner un
   *  manager »); turn — each manager in turn (×2: two in a row); load — the manager whose team has the fewest open */
  chefsMode?: 'manual' | 'turn' | 'load';
}

/** Rotation (piece B): an order (Confirmation) or an alert (Suivi) its agent did not act on in time goes to another one. */
export interface AssignRotation {
  on: boolean;
  /** Confirmation: the statuses whose orders may move (« à traiter » ones only); Suivi: alerts only (unused) */
  statuses: ConfStatus[];
  /** minutes the agent has, from when he got it */
  minutes: number;
  /** only when he did nothing on it since he got it (no call, no status, no note); off: whatever he did */
  noCall: boolean;
  /** after this many moves it goes to a supervisor (the agent's team manager, else an agent manager on line); 0: never */
  toLeadAfter: number;
  /** Confirmation: the status it takes when it moves ('': unchanged; « à traiter » ones only) */
  setStatus: '' | ConfStatus;
  /** always to this agent (if he can take it), else the split */
  target: number | null;
}

export interface AssignAgent {
  /** taken out of the split (the manager), until the date (YYYY-MM-DD, Algiers) or for good (null with out=true) */
  out: boolean;
  /** an agent counts ×1, ×2, ×3 in the turns */
  weight: number;
  /** what he may get (empty: everything) */
  channels: string[];
  products: number[];
  /** his hours, Algiers time (null: any time) */
  from: number | null;
  to: number | null;
  /** languages he speaks besides Darija/French, e.g. kab (Kabyle) */
  langs: string[];
  /** gets the priority / risky orders first */
  senior: boolean;
  /** the owner's boutiques he gets orders from, when he works in several (empty: all of them) — kept the same in each */
  shops: number[];
  /** a woman (women customers go to her first when « femmes avec femmes » is on) */
  woman: boolean;
}

/** Every setting with its default. Admin edits them in Management / Réglages. */
export interface SettingsMap {
  /** savPhone: the shop's after-sales number, printed on the parcel labels */
  shop: { name: string; fromWilayaId: number; defaultCompanyId: number | null; whatsappTemplate: string; savPhone: string };
  /** the boutique's logo (« Mes boutiques »): a small picture as a data URL, shown in the menu, the top bar, the printed papers and the landing pages */
  logo: { url: string | null; updatedAt: string | null };
  calls: CallSettings;
  /** Confirmation › the shop's texts for the customer who does not answer (Management › Statuts › « Messages client ») */
  customerMessages: CustomerMessages;
  /** Suivi › the shop's texts for the customer the suivi cannot reach (Suivi › Réglages › « Messages au client »): after
   *  the alert's first call without an answer, and before its last « Pas de réponse » cancels it (with the link) */
  suiviMessages: CustomerMessages;
  /** Client delivery price grids: name → wilaya → { home, desk } */
  clientFees: Record<string, Record<string, { home: number; desk: number }>>;
  defaultFeeGrid: string;
  /** SAV tickets' own delivery price per wilaya (suggested on each exchange, editable there) */
  savFees: Record<string, { home: number; desk: number }>;
  /** Extra fee per kg above `fromKg`. */
  weightFees: { fromKg: number; perKg: number };
  /** Renamed / recolored / custom statuses. */
  statusLabels: Record<string, { fr?: string; ar?: string; tone?: string; hidden?: boolean }>;
  customStatuses: { key: string; track: 'conf' | 'follow' | 'sav'; label: string; ar?: string; tone: string; behavesLike: string }[];
  teams: { id: string; name: string; managerId: number | null; agentIds: number[] }[];
  mgrScope: Record<string, string[]>; // manager id → dashboard areas
  /** Call recording, step 2 (Confirmation › Réglages › « Enregistrement des appels »): off until the space's administrator turns it on (after the ANPDP declaration and telling the clients) */
  callrec: { on: boolean; since?: string | null };
  payPlans: {
    agent: { threshold: number; below: number; above: number; upsellBonus: number; formOrder: number };
    manager: { perDelivered: number };
    suivi: { perDelivered: number };
    depot: { perPrepared: number };
    livreur: { light: number; heavy: number; heavyFromKg: number };
  };
  webhook: { key: string };
  cron: { key: string };
  /** adAccountIds: every ad account Publicité adds up (a linked account's); none: adAccountId alone */
  meta: { adAccountId: string; hasToken: boolean; adAccountIds?: string[] };
  /**
   * Landing pages: the shop's Meta pixel (each page may have its own), when a real order is reported as a Purchase,
   * after how long a customer who typed their number without ordering becomes an order in Commandes (« Nouvelle »),
   * and the automations. The Conversions API token is a secret of its own.
   */
  landing: {
    pixelId: string;
    testEventCode: string;
    /**
     * when a landing page's order counts as Meta's Purchase; a page may choose its own (landingquery › purchaseMoment).
     * « À la livraison » ('delivered') left on 1 Dec 2026: a shop saved with it reads « À la confirmation » (landingSettings).
     */
    purchaseAt: 'order' | 'confirmed';
    /**
     * an order made from an abandoned form counts as a Purchase (the switch in the chosen card); undefined = yes, as
     * before 1 Dec 2026. A page may choose its own (landingquery › abandonedCounts).
     */
    abandonedPurchase?: boolean;
    abandonAfterMin: number;
    /** a landing page is made for every new product */
    autoCreate: boolean;
    /** products that will never get a page (accessories…): no alert for them */
    ignored: number[];
    /** the store's part of the pages' address (site/<store>/<page>); '' = made from the shop's name */
    storeSlug?: string;
    /** Cloudflare Turnstile's site key (invisible robot check on the pages); '' = off. Its secret key is a secret of its own. */
    turnstileSiteKey?: string;
    /** the « contact us on WhatsApp » button of the thank-you screen */
    whatsapp?: { on: boolean; number: string; label: string; message: string };
    /** « Pourquoi nous » : one picture shown on every landing page of the shop, before or after the product's description */
    why?: { imageId: number | null; first: boolean };
    /**
     * Réglages › « Team et fournisseurs » (modules/landinglists.ts), off unless turned on: the team's numbers test the
     * pages (never blocked, nothing sent to Meta, counted nowhere), the suppliers' numbers are blocked and left out of the ads
     */
    team?: boolean;
    suppliers?: boolean;
  };
  /**
   * Landing pages › Réglages › « Liens des pages » (modules/pagelinks.ts): the address in every link Pilotix shows or
   * sends — the shop's own domain once it is ready ('own', the default), or the platform's pages address ('pilotix')
   */
  pagelinks: { use: 'own' | 'pilotix' };
  /** Dashboard goals (admin): delivered revenue per month */
  goals: { monthlyRevenue: number };
  /** Caisse: the bank can be removed by a shop that does not use one */
  caisses: { bankHidden: boolean };
  /** Dépôt alerts (an order still in the depot was changed or cancelled): who gets them; [] = every depot agent */
  depotAlerts: { to: number[] };
  /**
   * « C'est l'heure d'appeler » (inbox.ts › dueRun): the start of the last call slot whose tries were told (one line per
   * agent at the start of each slot), and the agency agents' callbacks already told (tag → when), kept a few hours.
   */
  /** (`old`: the last call slot whose « plus de 36 h » were told — inbox.ts › oldRun) */
  dueRings: { slot: number; calls: Record<string, number>; old?: number };
  /**
   * Management › Notifications (modules/inbox.ts › notifyRules): Pilotix's own notifications in the bell — each kind
   * on or off, who gets it (the order's people by their role, the managers, the owners, the depot, chosen people) and
   * when the phones ring. A kind not saved here keeps its default (inbox.ts › DEFAULT_NOTIFY).
   */
  agencyNotify: Record<string, string[]>;
  agencyNotifyPeople: Record<string, number[]>;
  /**
   * The agency's Réglages › Notifications (agencybell.ts › agencyRules; owner's ask of 25 Nov 2026: « like the seller
   * one »): each notification on or off, the roles and the people who get it, when the phones ring. A kind not saved
   * here keeps what the older page saved for its group (agencyNotify, agencyNotifyPeople), else its default.
   */
  agencyRules: Record<string, { on?: boolean; roles?: string[]; people?: number[]; phone?: 'work' | 'always' | 'never' }>;
  agencyKpis: Record<string, { threshold: number; roles: string[]; people?: number[] }>;
  agencyKpiState: Record<string, boolean>;
  /** an agency's jobs (shared/agency-jobs.ts): the jobs its administrator turned off, each person's job — read with agencyjobs.ts › jobSetup */
  agencyJobs: AgencyJobSetup;
  notify: Record<string, { on?: boolean; who?: string[]; people?: number[]; phone?: 'work' | 'always' | 'never' }>;
  /** Management › Stock: « Lots et dates d'expiration » (off: no lot anywhere), and how many days before its date a lot is « bientôt périmé » */
  stockBatches: { on: boolean; warnDays: number };
  /** Management › Stock: « Fabrication » (recipes and makings in Produits & stock), off by default */
  stockMaking: { on: boolean };
  /**
   * Order-list column presets: saved by an admin, shared with everyone, never edited (only deleted by an admin). `all`:
   * every column of the list it was saved in (presets saved before 25 Nov 2026 have none).
   */
  colPresets: { id: string; name: string; cols: string[]; all?: string[]; by: string; at: string }[];
  /** The preset an admin put in use for every team (it replaces the columns each user chose before it) */
  colPresetActive: { id: string; at: number; by: string } | null;
  /**
   * Management › Livreur: the messages a livreur sends a customer in one tap (WhatsApp or SMS) from « Ma tournée ».
   * {nom} the customer, {ref} the order, {montant} what to pay, {commune}, {livreur} his name, {boutique} the shop.
   */
  livreurMessages: { id: string; label: string; text: string }[];
  /**
   * Sociétés de livraison › « Pilot Auto Assign »: « Manuel » (the team chooses, the default company first) or
   * « Pilot Auto Assign » (the rules choose: wilayas, communes, products → a company or « Livraison privée »), and the
   * seller's answers to clashes between rules.
   */
  pilot: PilotConfig;
  /** Sociétés de livraison › Couverture: the last import of tariffs and bureaus from the companies' APIs */
  coverageRefresh: { at: string | null; results: { companyId: number; name: string; ok: boolean; error: string | null }[] };
  /**
   * Sociétés de livraison › Communes: the nightly guard's last run (modules/communelinks.ts, lock 5 of the owner's
   * « 0 faute » plan, 30 Nov 2026): each company with a list of communes, its links by state, and what it found.
   */
  communesGuard: {
    at: string | null;
    companies: { companyId: number; name: string; ok: number; check: number; none: number; gone: number; changes: number; wrongSaved: number; error: string | null }[];
    codesFilled: number;
  };
  /**
   * Sociétés de livraison › Préférences: each seller's own choices (shown in « Mode avancé »).
   *  - manualDefault: in « Manuel », the default company counts as chosen when the agent confirms (otherwise the order
   *    waits in « À attribuer » for a manager);
   *  - changeCompany: who may change an order's company by hand (admins always may);
   *  - strictLock: an order placed by a strict « Pilot Auto Assign » rule is changed only by managers and admins;
   *  - privateBackup: « Livraison privée » orders waiting in « À attribuer » longer than `hours` go to `companyId`, when
   *    that company delivers there;
   *  - noStockDays: a « sans stock » order waiting longer than this rings an alert.
   */
  autoAssign: { conf: AssignArea; follow: AssignArea; agents: Record<string, AssignAgent>; order: number[]; womenProducts: number[] };
  /** where each turn stands (Tour de rôle): per area and scope, the last agent and how many he got in a row */
  autoAssignTurn: Record<string, { last: number | null; n: number }>;
  /** each chef d'équipe's own split of the orders he gets (Confirmation › Réglages › « Affectation de mon équipe »):
   *  manual: they stay with him, he gives them by hand; turn / load: to his team, as the shop's own split */
  chefAssign: Record<string, 'manual' | 'turn' | 'load'>;
  /** each chef d'équipe's own maximum per agent (« Affectation de mon équipe », the owner, 10 Dec 2026): his split gives
   *  nothing more to one of his people holding this many open items (0 or none: no maximum of his; the area's stays) */
  chefMax: Record<string, number>;
  /** rule 3 of the agent manager's box (the owner, 10 Dec 2026), done once per area: the orders (alerts) a manager held
   *  as their agent moved into his box */
  managerBoxMoved: Record<string, boolean>;
  /** the December orders' empty agent manager boxes filled once per area (the owner, 11 Dec 2026, « From 1 Dec »:
   *  ordermanagers.ts › fillOldBoxes): when, how many; or the error of a run that failed (tried again) */
  managerBoxFilled: Record<string, { at?: string; n?: number; error?: string }>;
  /** Management › Motifs du Suivi: why an alert ends « Résolu » (relancé) or « Perdu »; `client`: the customer said it
   *  himself (a « Perdu » allowed before the agent's calls) */
  suiviMotifs: { resolved: SuiviMotif[]; lost: SuiviMotif[] };
  prefs: {
    manualDefault: boolean;
    changeCompany: { confirmation: boolean; agency: boolean; depot: boolean; manager: boolean };
    strictLock: boolean;
    /** who writes the « Pilot Auto Assign » rules (admins always) */
    rulesBy: { confirmation: boolean; agency: boolean; depot: boolean; manager: boolean };
    privateBackup: { on: boolean; hours: number; companyId: number | null };
    noStockDays: number;
    /** « Livraison privée »: what the livreur says (« failed:no_answer », « returning:refused »…) that sends the parcel
     *  to Suivi › Alertes instead (a suivi agent calls the customer first) */
    livreurAlerts: string[];
    /** Suivi's clock on every alert (same for every company and our livreurs), in working hours (the call slots):
     *  the first call, then the alert solved (treated, swapped or cancelled) */
    suiviClock: { firstHours: number; solveHours: number };
    /** Suivi: the calls before « Client annule » (unless the customer himself cancels), at least `gapMinutes` apart */
    suiviTries: { calls: number; gapMinutes: number };
    /** Suivi › Bloqués: a parcel with no new status for `days` days; 2 days later, a claim by itself (companies with an API) */
    suiviStuck: { days: number };
    /** Suivi › Réglages › « Quand une alerte commence » (the owner, 26 Nov 2026), one choice for every delivery company: a
     *  parcel becomes an alert at its 1st, 2nd or 3rd failed try, or only when the customer cancels (a cancel always makes
     *  one) — couriers/alertstart.ts */
    suiviAlertStart: 't1' | 't2' | 't3' | 'cancel';
    /** where a company's « problem » words go (« Commune erronée », « Bloqué », « Suspendu »…): Suivi › Erreurs, or with
     *  the other alerts */
    suiviProblems: 'errors' | 'alert';
  };
  /** Réglages › Score client: the points of the customer's score out of 100 (shared/clientscore.ts) */
  clientScore: ScoreRules;
  /** Pilot Automations (modules/automations.ts): what Pilotix does by itself, each one switched on or off there */
  automations: AutomationSettings;
}

/** Pilot Automations: the switches and their numbers. */
export interface AutomationSettings {
  /** « Stock revenu »: confirmed orders without stock go to « À préparer » by themselves when the stock comes back
   *  (off: they wait in « Sans stock » until someone sends them, Pilot Automations shows how many are ready) */
  stockBack: boolean;
  /** « Dispatch automatique »: a picked order goes to « En dispatch » by itself, its parcel made at the courier
   *  (off: every picked order waits in « À attribuer » for a manager) */
  autoDispatch: boolean;
  /** « Livreur automatique »: a ready « Livraison privée » order goes to the livreur working today with the fewest parcels
   *  (only with « Dispatch automatique » on) */
  livreurAuto: boolean;
  /** « Livreur automatique »: the most parcels a livreur may have in hand (to deliver) before he is given more (0: no limit) */
  livreurMax: number;
  /** « Plus de stock → stop »: an ad set whose products have no stock left is paused, and their landing pages show
   *  « épuisé » instead of the form; when one of them has stock again, the ad set goes back on by itself */
  noStock: { on: boolean };
  /** « Rapport du soir »: the day's numbers at this hour (Algiers time) to these people (none: the administrators) */
  evening: { on: boolean; hour: number; to: number[] };
  /** « File d'attente lente »: new orders waiting more than `waitHours` without a call, or an agent on line who has
   *  called nobody for `idleMin` minutes, in the call hours; to the agent's team manager and these people (none:
   *  the administrators) */
  queue: { on: boolean; waitHours: number; idleMin: number; to: number[] };
  /** « Offre de retour »: a customer who said yes to offers gets this campaign (an approved WhatsApp template made in
   *  Marketing › Campagnes) this many days after a delivered order, when he has not ordered again */
  comeBack: { on: boolean; days: number; campaignId: number | null };
  /** the Affectation mode an area had before it was switched off here, so switching it on brings it back */
  assignPrev: { conf: AssignArea['mode'] | null; follow: AssignArea['mode'] | null };
}

export const DEFAULT_SETTINGS: SettingsMap = {
  shop: { name: 'Pilotix', fromWilayaId: 16, defaultCompanyId: null, whatsappTemplate: 'Bonjour {nom}, ici {boutique} à propos de votre commande {ref}.', savPhone: '' },
  logo: { url: null, updatedAt: null },
  calls: DEFAULT_CALL_SETTINGS,
  customerMessages: DEFAULT_CUSTOMER_MESSAGES,
  suiviMessages: DEFAULT_SUIVI_MESSAGES,
  clientFees: {},
  defaultFeeGrid: 'Standard',
  savFees: {},
  weightFees: { fromKg: 5, perKg: 50 },
  statusLabels: {},
  customStatuses: [],
  teams: [],
  mgrScope: {},
  callrec: { on: false },
  payPlans: {
    agent: { threshold: 0, below: 100, above: 150, upsellBonus: 50, formOrder: 0 },
    manager: { perDelivered: 20 },
    suivi: { perDelivered: 15 },
    depot: { perPrepared: 10 },
    livreur: { light: 150, heavy: 250, heavyFromKg: 5 },
  },
  webhook: { key: '' },
  cron: { key: '' },
  meta: { adAccountId: '', hasToken: false },
  landing: { pixelId: '', testEventCode: '', purchaseAt: 'confirmed', abandonAfterMin: 20, autoCreate: false, ignored: [] },
  pagelinks: { use: 'own' },
  goals: { monthlyRevenue: 3_000_000 },
  caisses: { bankHidden: false },
  depotAlerts: { to: [] },
  dueRings: { slot: 0, calls: {} },
  agencyNotify: {},
  agencyNotifyPeople: {},
  agencyRules: {},
  agencyKpis: {},
  agencyKpiState: {},
  agencyJobs: DEFAULT_AGENCY_JOB_SETUP,
  notify: {},
  stockBatches: { on: false, warnDays: 30 },
  stockMaking: { on: false },
  colPresets: [],
  colPresetActive: null,
  livreurMessages: [
    { id: 'coming', label: 'J’arrive', text: 'Bonjour {nom}, je suis {livreur}, le livreur de {boutique}. J’arrive dans 15 minutes avec votre commande {ref} ({montant} DA).' },
    { id: 'here', label: 'Je suis devant', text: 'Bonjour {nom}, je suis devant chez vous avec votre commande {ref}. Merci de sortir, le montant est de {montant} DA.' },
    { id: 'noanswer', label: 'Pas de réponse', text: 'Bonjour {nom}, j’ai essayé de vous appeler pour votre commande {ref} ({boutique}). Rappelez-moi s’il vous plaît.' },
    { id: 'tomorrow', label: 'Demain', text: 'Bonjour {nom}, je repasse demain pour votre commande {ref}. Merci de rester joignable.' },
  ],
  pilot: PILOT_DEFAULT,
  coverageRefresh: { at: null, results: [] },
  communesGuard: { at: null, companies: [], codesFilled: 0 },
  autoAssign: {
    conf: { mode: 'manual', by: 'all', excluded: ['confirmed', 'no_stock', 'cancelled', 'duplicate', 'wrong_number', 'fake'], max: 30, offlineMin: 15, sameClient: true, respectAccess: true, hideHistory: false, speedFirst: true, womenToWomen: false, when: 'alert', toConfirmer: false, chefsMode: 'turn', rotation: { on: false, statuses: ['new', 'no_answer', 'busy'], minutes: 30, noCall: true, toLeadAfter: 2, setStatus: '', target: null } },
    follow: { mode: 'manual', by: 'all', excluded: [], max: 15, offlineMin: 15, sameClient: true, respectAccess: true, hideHistory: false, speedFirst: true, womenToWomen: false, when: 'alert', toConfirmer: false, chefsMode: 'turn', rotation: { on: false, statuses: [], minutes: 120, noCall: true, toLeadAfter: 2, setStatus: '', target: null } },
    agents: {},
    order: [],
    womenProducts: [],
  },
  autoAssignTurn: {},
  chefAssign: {},
  chefMax: {},
  managerBoxMoved: {},
  managerBoxFilled: {},
  suiviMotifs: {
    // « Relivrer » (the owner, 1 Dec 2026): the driver's three added; an address, a phone or a desk is « Modifier »'s
    // (suivi.ts › suiviMotifsOf does the same for the lists shops saved before)
    resolved: [
      { key: 'new_date', fr: 'Nouvelle date de livraison', ar: 'موعد توصيل جديد', on: true, date: true },
      { key: 'reached', fr: 'Client joint, il attend', ar: 'تم الاتصال بالزبون، ينتظر', on: true },
      { key: 'driver_rude', fr: 'Livreur impoli', ar: 'عامل التوصيل غير مهذب', on: true },
      { key: 'driver_cancelled', fr: 'Livreur a annulé', ar: 'عامل التوصيل ألغى الطلب', on: true },
      { key: 'driver_no_call', fr: 'Livreur n’appelle pas', ar: 'عامل التوصيل لا يتصل', on: true },
      { key: 'other', fr: 'Autre', ar: 'أخرى', on: true },
    ],
    lost: [
      { key: 'refused', fr: 'Refus du client', ar: 'رفض الزبون', on: true, client: true },
      { key: 'unreachable', fr: 'Injoignable après les appels', ar: 'لا يمكن الوصول إليه بعد الاتصالات', on: true },
      { key: 'price', fr: 'Prix ou frais trop chers', ar: 'السعر أو المصاريف مرتفعة', on: true, client: true },
      { key: 'elsewhere', fr: 'A acheté ailleurs', ar: 'اشترى من مكان آخر', on: true, client: true },
      { key: 'not_ordered', fr: 'N’a pas commandé', ar: 'لم يطلب', on: true, client: true },
      { key: 'other', fr: 'Autre', ar: 'أخرى', on: true },
    ],
  },
  prefs: {
    manualDefault: true,
    changeCompany: { confirmation: true, agency: false, depot: false, manager: true },
    strictLock: true,
    rulesBy: { confirmation: false, agency: false, depot: false, manager: false },
    privateBackup: { on: false, hours: 24, companyId: null },
    noStockDays: 3,
    livreurAlerts: ['failed:no_answer', 'failed:absent', 'returning:refused', 'returning:unreachable'],
    // the first call within 15 minutes (the owner, 1 Dec 2026: « Appelées à temps » = 15 min, one clock for everything)
    suiviClock: { firstHours: 0.25, solveHours: 24 },
    suiviTries: { calls: 3, gapMinutes: 60 },
    suiviStuck: { days: 3 },
    // the owner's advised start (26 Nov 2026): the 2nd failed try leaves time to call before the last one
    suiviAlertStart: 't2',
    suiviProblems: 'errors',
  },
  clientScore: DEFAULT_SCORE_RULES,
  automations: {
    stockBack: true,
    autoDispatch: true,
    livreurAuto: false,
    livreurMax: 30,
    noStock: { on: false },
    evening: { on: false, hour: 21, to: [] },
    queue: { on: false, waitHours: 2, idleMin: 30, to: [] },
    comeBack: { on: false, days: 30, campaignId: null },
    assignPrev: { conf: null, follow: null },
  },
};

export async function getSetting<K extends keyof SettingsMap>(db: Db, key: K): Promise<SettingsMap[K]> {
  const r = await db.query<{ value: SettingsMap[K] }>('SELECT value FROM settings WHERE key = $1', [key]);
  const d = DEFAULT_SETTINGS[key];
  if (!r[0]) return d;
  const v = r[0].value;
  return typeof d === 'object' && d !== null && !Array.isArray(d) && typeof v === 'object' && v !== null && !Array.isArray(v) ? ({ ...d, ...v } as SettingsMap[K]) : v;
}

/** Pilot Automations' settings, each group merged with its defaults (a group saved before one of its fields existed). */
export async function autoSettings(db: Db): Promise<AutomationSettings> {
  const s: Partial<AutomationSettings> = await getSetting(db, 'automations');
  const d = DEFAULT_SETTINGS.automations;
  return {
    stockBack: s.stockBack ?? d.stockBack,
    autoDispatch: s.autoDispatch ?? d.autoDispatch,
    livreurAuto: s.livreurAuto ?? d.livreurAuto,
    livreurMax: s.livreurMax ?? d.livreurMax,
    noStock: { ...d.noStock, ...(s.noStock ?? {}) },
    evening: { ...d.evening, ...(s.evening ?? {}) },
    queue: { ...d.queue, ...(s.queue ?? {}) },
    comeBack: { ...d.comeBack, ...(s.comeBack ?? {}) },
    assignPrev: { ...d.assignPrev, ...(s.assignPrev ?? {}) },
  };
}

export async function setSetting<K extends keyof SettingsMap>(db: Db, key: K, value: SettingsMap[K], userId?: number) {
  await db.query(
    `INSERT INTO settings (key, value, updated_by) VALUES ($1, $2, $3)
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now(), updated_by = EXCLUDED.updated_by`,
    [key, JSON.stringify(value), userId ?? null],
  );
}

/** Client delivery price for a wilaya, from the product's grid (or the default grid). */
export async function clientFee(db: Db, wilayaId: number, stopdesk: boolean, grid?: string | null): Promise<number | null> {
  const fees = await getSetting(db, 'clientFees');
  const name = grid || (await getSetting(db, 'defaultFeeGrid'));
  // a new wilaya (2026) without its own price: its old wilaya's (newwilayas.ts)
  const row = effectiveGrid(fees[name])?.[String(wilayaId)];
  if (!row) return null;
  return stopdesk ? row.desk : row.home;
}

/** The home delivery price of every wilaya for a fee grid: clientFee for all of them, the settings read once. */
export async function clientHomeFees(db: Db, grid?: string | null): Promise<Record<number, number>> {
  const fees = await getSetting(db, 'clientFees');
  const name = grid || (await getSetting(db, 'defaultFeeGrid'));
  const g = effectiveGrid(fees[name]);
  const out: Record<number, number> = {};
  for (let w = 1; w <= 69; w++) {
    const row = g?.[String(w)];
    if (row && row.home !== null) out[w] = row.home;
  }
  return out;
}

/** SAV delivery price for a wilaya (null when the SAV tariff has no price there). */
export async function savFee(db: Db, wilayaId: number, stopdesk: boolean): Promise<number | null> {
  const row = effectiveGrid(await getSetting(db, 'savFees'))[String(wilayaId)];
  if (!row) return null;
  return stopdesk ? row.desk : row.home;
}
