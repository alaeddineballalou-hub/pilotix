// Courier integration framework — shared types. Every provider is one adapter file in this folder.
import type { CourierKind, FollowStatus } from '@pilotix/shared';

/** A delivery company as the adapters see it (server side only: includes the API keys). */
export interface CourierCompany {
  id: number;
  name: string;
  kind: CourierKind;
  /** API keys (write-only from the app; never sent back). */
  secret: Record<string, string>;
  /** Non-secret settings: base_url, validate, custom API template… */
  settings: Record<string, any>;
  /** Our own mapping: courier status → follow status ('' = do nothing). Overrides the adapter defaults. */
  statusMap: Record<string, string>;
  shop: { name: string; fromWilayaId: number; fromWilaya: string };
  /**
   * What the courier's lists (wilayas, communes, hubs…) are cached under: the company's keys and address, never its id
   * alone (two shops on one server both have a company n° 1; new keys mean new lists).
   */
  cacheKey?: string;
  /** The weight written on its parcels (« Tarifs »): 'one' = 1 kg on every parcel; 'real' or none = its products' weight. */
  parcelWeight?: 'real' | 'one';
}

/** The key a company's cached lists are kept under. */
export const cacheKeyOf = (c: CourierCompany) => c.cacheKey ?? `id${c.id}`;

/** One order, normalized for the couriers (what every adapter receives). */
export interface Parcel {
  id: number;
  ref: string;
  customer_name: string;
  phone: string;
  phone2: string | null;
  wilaya_id: number;
  wilaya: string;
  wilaya_ar: string;
  commune: string;
  address: string;
  is_stopdesk: boolean;
  stopdesk_ext_id: string | null;
  stopdesk_name: string | null;
  stopdesk_commune: string | null;
  stopdesk_wilaya_id: number | null;
  total: number;
  subtotal: number;
  delivery_fee: number;
  /** "1 × Poussette (Gris) + 2 × Body" */
  products: string;
  items: { name: string; sku: string | null; price: number; qty: number }[];
  pieces: number;
  /** kg, at least 1 */
  weight: number;
  delivery_note: string;
  is_exchange: boolean;
  tracking: string | null;
  ext_id: string | null;
  /** an earlier try failed (refused, or no answer in time): the courier may have made the parcel anyway */
  retry?: boolean;
  /** the company's own commune this one is linked to (modules/communelinks, 30 Nov 2026): when it is here, the sending
   *  uses it and nothing else — never a name found by guessing. Absent: a bureau parcel, or a company without a list. */
  link?: ParcelLink | null;
}

/** An order's commune as the company knows it (modules/communelinks). */
export interface ParcelLink {
  /** ok: linked (sent with it); check: one proof only, a person links it once; none: the company has no such commune;
   *  gone: the company no longer has the one it was linked to; unknown: the order's commune is not on the official list */
  state: 'ok' | 'check' | 'none' | 'gone' | 'unknown';
  extId: string | null;
  extName: string | null;
  /** the official commune (its number and name) */
  code: number | null;
  fr: string | null;
}

/** What the courier itself charges for one parcel, from its API (ZR): it counts instead of the price list. */
export interface CourierCosts {
  /** its delivery price */
  delivery: number | null;
  /** its return price */
  ret: number | null;
  /** the weight it counts (kg) — it may weigh the parcel again */
  kg?: number | null;
  /** its weight fee (DA), exact once it pays (ZR « weightCost ») */
  weight?: number | null;
}

export interface SendResult {
  tracking: string;
  extId: string | null;
  labelUrl: string | null;
  /** the courier's own prices for this parcel, when its answer gives them */
  costs?: CourierCosts;
}

export interface TrackItem {
  /** written by `track`: the courier asked to slow down before this parcel was read (S-11c2: a webhook's read is tried
   *  again); it has no answer */
  unread?: boolean;
  id: number;
  tracking: string;
  extId: string | null;
}

/** A parcel the courier says it paid us, read on the parcel itself (NOEST: a « versement » line in its history). */
export interface PaidParcel {
  id: number;
  tracking: string;
  /** when the courier wrote that payment line (its own time), if it says */
  at: string | null;
  /** its last payment line takes the payment back (NOEST « …_canceled »): not paid after all */
  cancelled: boolean;
  /** when the shop confirmed it received that money (NOEST « Montant reçu par le partenaire »); null: not yet */
  received?: string | null;
}

/** A return as the courier says it now, read on the parcel itself: handed back to the shop or not (NOEST « Retour
 *  transmis au partenaire »). Only the parcels it answered for: one it did not answer for (time up) is not « not handed
 *  back ». */
export interface BackParcel {
  id: number;
  tracking: string;
  /** when it handed it back (its own time): its return fee comes out of the first payment it makes after that; null:
   *  not handed back (yet, or taken back) */
  at: string | null;
}

export interface TrackResult {
  id: number;
  /** machine key at the courier (when it has one) */
  key?: string;
  /** what the courier says, in words */
  status: string;
  at?: string | null;
  /** adapter's own decision for special cases (e.g. ZR "isReturn"); undefined = use the maps */
  mapped?: FollowStatus | null;
  /** the courier's own prices and weight for this parcel, when it gives them */
  costs?: CourierCosts;
  /** the courier could not answer for this parcel (not found, error): reported, the parcel is left as it is */
  error?: string;
  /** …because the courier is away for now (no answer, 5xx, « slow down »): a webhook's read is tried again (S-11c2) */
  away?: boolean;
  /** the courier says this parcel was swapped (ZR: its « swap » count): who it goes to now, as the courier has it — a swap
   *  made in its own space is put on the right order by the sync */
  swapped?: CourierSwapSeen;
  /** the courier's own « can this parcel be swapped now » (ZR: its « swap.isEligibleForSwap »); absent: it does not say.
   *  Kept on the order (ext_swap_ok): Suivi › Swap follows it (shared/swap.ts › swapWayOf). */
  swapOk?: boolean;
  /** the courier is sending it back already, whatever its status words still say (ZR: « can be returned » and in a return
   *  bag — PX2058 stayed « Confirmé au bureau · Commande annulée » at ZR): the sync puts it « En retour » */
  goingBack?: boolean;
}

/** A swap the courier made (in its own space, or by its API), as its parcel says now. */
export interface CourierSwapSeen {
  count: number;
  at: string | null;
  /** the customer it goes to now: name and phones as the courier has them */
  name: string | null;
  phones: string[];
  /** what it collects now */
  amount: number | null;
  /** its number now (a courier may give a swapped parcel a new one) and its own id */
  tracking: string | null;
  extId: string | null;
  /** where it delivers now (ZR: its delivery address): a swap to the same customer in another wilaya (PX2636, the owner's
   *  choice A, 12 Dec 2026) puts this place on the same order */
  place?: SwapPlace | null;
}

/** A parcel's place at its courier: a stop desk (its own id) or a home, its wilaya's number, commune and street. */
export interface SwapPlace {
  type: '' | 'home' | 'pickup-point';
  hubId: string | null;
  hubName: string | null;
  wilayaCode: number | null;
  city: string | null;
  district: string | null;
  street: string | null;
}

export interface FeeRow {
  wilayaId: number;
  home: number | null;
  desk: number | null;
  returnFee: number | null;
}

export interface Desk {
  extId: string;
  name: string;
  wilayaId: number | null;
  commune: string | null;
  address: string | null;
}

export interface LabelResult {
  url?: string | null;
  /** base64 PDF when the courier returns the file itself */
  pdf?: string;
  type?: string;
  /** browser preview: the courier is simulated, so its label is a stand-in made by Pilotix */
  demo?: boolean;
}

export interface PreviewResult {
  method: string;
  url: string;
  headers: Record<string, string>;
  body: unknown;
  note?: string;
}

/** A réclamation sent to the courier through its API. */
export interface ClaimInput {
  /** our claim number (REC-0001) */
  ref: string;
  item: TrackItem;
  /** our reason key (late, damaged…) and its French words */
  reason: string;
  reasonText: string;
  /** the courier's own category, when the user chose one */
  categoryId: string | null;
  /** what the user wrote, plus the order facts */
  description: string;
}

export interface ClaimCategory {
  id: string;
  name: string;
}

export interface ClaimSent {
  extId: string;
  /** the courier's reference for the claim, shown to the user (ZR: the parcel's number, as its app lists them) */
  extRef: string | null;
  status: string | null;
  /** the courier's category it went into, in the courier's words */
  category?: string | null;
}

/** One message on a claim at the courier (ZR: a comment), written by the courier's team or by the shop. */
export interface ClaimMessage {
  /** the courier's id for this message */
  id: string;
  at: string | null;
  /** who wrote it, as the courier names that person */
  by: string | null;
  /** the courier's id for that person (the shop's own messages all come from the shop's account) */
  byId: string | null;
  text: string;
}

export interface ClaimState {
  extId: string;
  /** what the courier says, in words */
  status: string;
  /** the courier closed / solved it */
  resolved: boolean;
  /** the courier closed it as refused (ZR: a closed state saying « rejetée », « non fondée »…): « Perdue » here */
  refused?: boolean;
  /** the courier's work on it is over (ZR: a locked state), solved or refused */
  closed?: boolean;
  at?: string | null;
  /** the courier's last answer (comment), if any */
  answer?: string | null;
  /** every message on it, oldest first (the courier's answers and the shop's own messages) */
  messages?: ClaimMessage[];
}

/** A claim as the courier keeps it: made from Pilotix or in the courier's own app (to bring the second kind in). */
export interface ClaimFound {
  extId: string;
  /** the courier's number for it, as its app shows it */
  extRef: string | null;
  /** the courier's category, in words */
  category: string | null;
  title: string | null;
  description: string | null;
  /** the parcel it is about: its tracking number and the courier's id for it */
  tracking: string | null;
  parcelExtId: string | null;
  createdAt: string | null;
  status: string;
  closed: boolean;
  resolved: boolean;
  refused: boolean;
}

/** The courier's money: what it holds for us, payment requests, and the payments it made (with their parcels). */
export interface PayBalance {
  paid: number;
  /** ready to be paid now (a payment request can be made) */
  ready: number;
  delivered: number;
  notReady: number;
}
export interface PayRequest {
  extId: string;
  date: string | null;
  /** null = waiting for the courier, true = approved, false = refused */
  approved: boolean | null;
  comment: string | null;
  at: string | null;
}
export interface PayLine {
  tracking: string | null;
  customer: string | null;
  type: string;
  amount: number;
  /** extra costs the courier took on this parcel (weight, exchange, phone change) */
  costs: number;
  comment: string | null;
  /** what it took on this parcel, item by item (ZR): its delivery / return price, the weight it counted and its weight fee */
  fees?: CourierCosts;
  /** a payment read on its parcels (NOEST): when the shop confirmed it received this parcel's money */
  received?: string | null;
}
export interface PayStatement {
  extId: string;
  ref: string | null;
  amount: number;
  status: string;
  /** the payment was handed over (accepted) */
  done: boolean;
  at: string | null;
  doneAt: string | null;
  requestId: string | null;
  /** ZR's breakdown: parcels delivered / cancelled, refunds, labeling, office holding, storage… */
  details: Record<string, number>;
  /** where it was handed over (ZR hub / cash drawer), when known */
  place: string | null;
}
export interface CourierPayments {
  balance(c: CourierCompany): Promise<PayBalance>;
  requests(c: CourierCompany): Promise<PayRequest[]>;
  /** asks the courier to pay on that date (YYYY-MM-DD) */
  request(c: CourierCompany, date: string): Promise<{ extId: string }>;
  list(c: CourierCompany): Promise<PayStatement[]>;
  lines(c: CourierCompany, extId: string): Promise<PayLine[]>;
  /** tells the courier we received this payment */
  accept(c: CourierCompany, extId: string): Promise<void>;
  /** a payment request still waiting: another date (YYYY-MM-DD), or withdrawn */
  requestDate?(c: CourierCompany, extId: string, date: string): Promise<void>;
  requestCancel?(c: CourierCompany, extId: string): Promise<void>;
}

/** A pickup bag (sac de ramassage) at the courier: the parcels handed to its driver together. */
export interface BagInfo {
  extId: string;
  /** the bag's number, on its label */
  tracking: string | null;
  /** the courier's word for the bag */
  state: string | null;
  parcels: number | null;
  /** parcels of the bag the courier has not processed yet */
  unprocessed: number | null;
  at: string | null;
}
export interface BagAdded {
  /** our tracking numbers now in the bag */
  added: string[];
  failed: { tracking: string; error: string }[];
}
export interface CourierBags {
  create(c: CourierCompany, items: TrackItem[]): Promise<{ extId: string; tracking: string | null } & BagAdded>;
  add(c: CourierCompany, bag: string, items: TrackItem[]): Promise<BagAdded>;
  remove(c: CourierCompany, bag: string, item: TrackItem): Promise<void>;
  list(c: CourierCompany): Promise<BagInfo[]>;
  /** the bag's label (A4 PDF), by its number */
  label(c: CourierCompany, tracking: string): Promise<LabelResult | null>;
  drop(c: CourierCompany, bag: string): Promise<void>;
}

/** What the courier knows about one parcel: its journey, the SMS it sent, its livreur, the customer's return risk. */
export interface ParcelInfo {
  state: string | null;
  color: string | null;
  situation: string | null;
  livreur: { name: string; phone: string | null; hub: string | null } | null;
  /** the company's office holding the parcel now (ZR: its last office, else its livreur's, else the stop desk), with its
   *  phones in our format (the owner, 2 Dec 2026: « give me the number of the ZR office where it is, to call them ») */
  office?: { name: string | null; phones: string[]; hubId?: string | null } | null;
  /** the customer's return risk at the courier (all its shops): score, level, completed orders, returns */
  risk: { score: number; level: string | null; orders: number; returns: number } | null;
  /** a modification request / a phone change can be made; one is already waiting */
  canModify: boolean;
  canChangePhone: boolean;
  /** why the courier refuses any change now, in plain words (ZR: the parcel already in a return bag) — shown instead of
   *  letting the agent fill the form and meet the courier's refusal (the owner, 7 Dec 2026, PX2058) */
  modifyWhy?: string | null;
  /** not locked at the courier yet: a change is made directly (instant, uses none of the parcel's changes) */
  direct?: boolean;
  /** a change keeps the parcel's wilaya: ZR's modification request (its own « Demande de modification » window locks the
   *  wilaya; PX2636 Blida → a Reghaia stop desk: « The requested change is not permitted », the owner, 12 Dec 2026) */
  sameWilayaOnly?: boolean;
  pendingChange: boolean;
  modifications: number | null;
  modificationLimit: number | null;
  phoneChanges: number | null;
  phoneChangeLimit: number | null;
  phoneChangePrice: number | null;
  /** where the courier delivers it: home / pickup-point, its hub (stop desk), wilaya and commune names */
  delivery: { type: string | null; hub: string | null; city: string | null; district: string | null; street: string | null };
  amount: number | null;
  deliveryPrice: number | null;
  returnPrice: number | null;
  /** giving the parcel to another customer (a swap): allowed, how many so far, and its price (same wilaya / another) */
  swap: { eligible: boolean; count: number; sameCityPrice: number | null; differentCityPrice: number | null } | null;
  history: { at: string; status: string; color: string | null; hub: string | null; by: string | null; comment: string | null; situations: { name: string; at: string | null }[] }[];
  sms: { at: string; phone: string | null; message: string | null; status: string | null }[];
}

/** One status the courier gave a parcel, when (ISO, its own clock), with the situations added under it (ZR: « Client
 *  injoignable »…). `status` is in its words, `key` its machine name when it has one. */
export interface CourierStep {
  at: string;
  key: string | null;
  status: string;
  situations: { name: string; at: string | null }[];
}

/** A modification request for a parcel already sent (validated by the courier); a phone change is applied at once. */
export interface ChangeInput {
  item: TrackItem;
  kind: 'amount' | 'delivery' | 'address' | 'phone';
  amount?: number;
  /** delivery: to a stop desk (its courier id) or home */
  stopdesk?: boolean;
  hubExtId?: string | null;
  wilayaId?: number;
  commune?: string;
  address?: string;
  phone?: string;
  phone2?: string | null;
}
export interface ChangeState {
  extId: string;
  /** null = waiting for the courier */
  approved: boolean | null;
  answer: string | null;
  at: string | null;
}

/** A swap at the courier: the parcel `item` (its customer did not take it) goes to the customer of the order `to`. */
export interface SwapInput {
  item: TrackItem;
  to: Parcel;
}
/** The swap made: the courier's number for it (when it gives one), the parcel's id there and its tracking number after
 *  the swap (a courier may give the parcel a new one). */
export interface SwapSent {
  extId: string | null;
  parcelExtId: string | null;
  tracking: string;
}

/** An exchange sent to the courier: the new parcel, and the courier's return parcel bringing the old product back. */
export interface ExchangeResult extends SendResult {
  returnTracking: string | null;
  returnExtId: string | null;
}

/** Helpers the framework gives to adapters. */
export interface Helpers {
  /** Finds the courier's commune for ours: the same name, sound or Arabic name (util matchCommune). `load` lists the
   *  courier's communes of the wilaya (with their Arabic names when it gives them); `fresh`: read again from the company
   *  (the commune was not on the list kept in memory). */
  communeName<T extends { name: string; ar?: string | null }>(p: Parcel, load: (wilayaId: number, fresh?: boolean) => Promise<T[]>, cacheKey?: string): Promise<T | null>;
}

/**
 * One adapter per provider. `create` sends ONE parcel (the framework loops and keeps going on errors).
 * Optional methods are missing when the provider has no such API.
 */
export interface CourierAdapter {
  /** it finds the new wilayas (2026, 59–69) itself, with its own list (ZR: the wilaya, else the one it was part of);
   *  without it, a new wilaya reaches the company as its old one (couriers/newwilayas.ts) */
  knowsNewWilayas?: boolean;
  /** courier status (key or words) → our follow status; null = no change */
  statuses: Record<string, FollowStatus | null>;
  /** a situation the courier adds to its status (ZR: « Commande annulée ») → our follow status, whatever the status, while
   *  the parcel is still on its way to the customer (the seller's own choice for that exact status still comes first) */
  situations?: Record<string, FollowStatus | null>;
  test(c: CourierCompany): Promise<{ ok: boolean; message: string }>;
  create(c: CourierCompany, p: Parcel, h: Helpers): Promise<SendResult>;
  track(c: CourierCompany, items: TrackItem[]): Promise<TrackResult[]>;
  label?(c: CourierCompany, p: TrackItem): Promise<LabelResult | null>;
  /** the labels of many parcels as ONE file (ZR: up to 250); `failed`: the tracking numbers left out */
  labels?(c: CourierCompany, items: TrackItem[]): Promise<{ label: LabelResult | null; failed: string[] }>;
  cancel?(c: CourierCompany, p: TrackItem): Promise<void>;
  fees?(c: CourierCompany): Promise<FeeRow[]>;
  stopdesks?(c: CourierCompany): Promise<Desk[]>;
  /** The courier's own communes of one wilaya (its names, and Arabic names when it gives them), to check an order's
   *  commune before it is confirmed. */
  communes?(c: CourierCompany, wilayaId: number, fresh?: boolean): Promise<{ id: string; name: string; ar?: string | null }[]>;
  /** Réclamations through the courier API (create, its categories, read back their state). */
  claimCategories?(c: CourierCompany): Promise<ClaimCategory[]>;
  claim?(c: CourierCompany, i: ClaimInput): Promise<ClaimSent>;
  claimStates?(c: CourierCompany, extIds: string[]): Promise<ClaimState[]>;
  /** The courier's claims, newest first, back to `since` (ISO time; null: its recent ones): also those made in its own
   *  app, so Pilotix shows the same réclamations as the courier. */
  claimList?(c: CourierCompany, since: string | null): Promise<ClaimFound[]>;
  /** adds a message (follow-up) to a claim at the courier; the courier's id for that message when it gives one */
  claimComment?(c: CourierCompany, extId: string, text: string): Promise<string | null>;
  /** deletes a claim at the courier (« Supprimer la réclamation »); one already gone there counts as deleted */
  claimDelete?(c: CourierCompany, extId: string): Promise<void>;
  /** the claim still open at the courier on this parcel, or null (ZR keeps one open claim per parcel and refuses a
   *  second: « The parcel … has already an open claim ») */
  claimOpen?(c: CourierCompany, item: TrackItem): Promise<ClaimFound | null>;
  /** Payments through the courier API (balance, payment requests, payments and their parcels). */
  payments?: CourierPayments;
  /** No payment API, but the courier writes each payment on the parcels it pays (NOEST: a « versement » line in the
   *  parcel's history): the parcels among `items` that carry such a line. The Caisse makes them a payment « à
   *  récupérer », taken with « Reçu » (modules/courierpay.ts). */
  paidParcels?(c: CourierCompany, items: TrackItem[]): Promise<PaidParcel[]>;
  /** With `paidParcels`: each return among `items` the courier answered for, handed back to the shop (when) or not.
   *  NOEST takes a return's fee from the first payment it makes after that moment, never before (its slip of 14 Dec
   *  2026). */
  handedBack?(c: CourierCompany, items: TrackItem[]): Promise<BackParcel[]>;
  /** Pickup bags (sacs de ramassage) through the courier API. */
  bags?: CourierBags;
  /** One parcel as the courier sees it: journey, SMS, livreur, return risk, what can still be changed. */
  parcel?(c: CourierCompany, item: TrackItem, o?: { office?: boolean }): Promise<ParcelInfo>;
  /** The parcel's past statuses with their times, oldest first (to write the courier's own words in old history lines). */
  steps?(c: CourierCompany, item: TrackItem): Promise<CourierStep[]>;
  /** Modification requests (price, home / stop desk, address, phone) and their answers. */
  change?(c: CourierCompany, i: ChangeInput, h: Helpers, p: Parcel | null): Promise<{ extId: string; approved: boolean | null; direct?: boolean }>;
  changeStates?(c: CourierCompany, extIds: string[]): Promise<ChangeState[]>;
  /** withdraws a modification request the courier has not answered yet */
  changeCancel?(c: CourierCompany, extId: string): Promise<void>;
  /** Gives a parcel its customer did not take to another customer, at the courier itself (ZR: applied at once). */
  swap?(c: CourierCompany, i: SwapInput, h: Helpers): Promise<SwapSent>;
  /** Sends an exchange: a new parcel to the customer and the courier's return parcel for the old product. */
  exchange?(c: CourierCompany, p: Parcel, original: TrackItem, h: Helpers): Promise<ExchangeResult>;
  /** Asks the courier to send the parcel back to the shop (a return), from Pilotix. */
  askReturn?(c: CourierCompany, item: TrackItem, note: string): Promise<void>;
  /** Asks the courier for a new delivery try (nouvelle tentative), from Pilotix. */
  retry?(c: CourierCompany, item: TrackItem, note: string): Promise<void>;
  /** Adds a note / remark for the courier on the parcel (seen by its agents). */
  note?(c: CourierCompany, item: TrackItem, text: string): Promise<void>;
  /** The courier's own list of statuses (its workflow), for the status mapping. */
  states?(c: CourierCompany): Promise<{ key: string; label: string; color: string | null }[]>;
  /** The courier's prices for its services (swap, phone change, labelling, office holding…). */
  services?(c: CourierCompany): Promise<{ key: string; label: string; price: number }[]>;
  /** Instant status updates: the courier calls our server on every status change. */
  webhook?: {
    on(c: CourierCompany, hookUrl: string, key: string): Promise<{ extId: string }>;
    off(c: CourierCompany, extId: string): Promise<void>;
    get(c: CourierCompany, extId: string): Promise<{ on: boolean; url: string | null } | null>;
    /** The secret the courier signs its calls with (ZR: Svix, `whsec_…`), or null when it gives none (P1-07f). */
    secret?(c: CourierCompany, extId: string): Promise<string | null>;
  };
  /** What would be sent, without sending (secrets masked). */
  preview?(c: CourierCompany, p: Parcel): Promise<PreviewResult>;
}

/** The common shape of the framework (spec): send many, track many, label/cancel one, fees, stop desks, test. */
export interface CourierApi {
  send(orders: Parcel[]): Promise<({ id: number; ok: true } & SendResult | { id: number; ok: false; error: string })[]>;
  track(items: TrackItem[]): Promise<TrackResult[]>;
  label(item: TrackItem): Promise<LabelResult | null>;
  cancel(item: TrackItem): Promise<void>;
  fees(): Promise<FeeRow[]>;
  stopdesks(): Promise<Desk[]>;
  test(): Promise<{ ok: boolean; message: string }>;
}
