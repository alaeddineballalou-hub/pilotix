// The limits of what the Pilotix team types in the control room's shop screens (`web/pages/platform/Shops.tsx`,
// `ShopDetail.tsx`, `OwnerModal.tsx`, `Plans.tsx`, `Agencies.tsx`, `Staff.tsx`, `Payments.tsx`). Checked by the server
// (`core/platform/procs.ts › p.shops.create`, `p.shops.update`, `p.shops.setOwner`, `p.shops.notes`, `p.shops.setStatus`,
// `p.payments.add`, `p.payments.void`, `p.pro.activate`, `p.claims.refuse`, `p.plans.save`, `p.staff.save`) and applied
// by those pages. One place: change them here only.
//
// A person's name, an e-mail, a phone, a store's name and its web address read `ACCOUNT_LIMITS` (same rule as sign-up).

export const PLATFORM_SHOP_LIMITS = {
  /** a store's city (`p.shops.create`, `p.shops.update › city`) */
  cityMax: 60,
  /** the free trial given when the team makes a store, in days (`p.shops.create › trialDays`) */
  trialDaysMax: 90,
  /** the note written when the team makes a store (`p.shops.create › notes`) */
  createNotesMax: 2000,
  /** the team's notes on a store's page (`p.shops.notes`) */
  shopNotesMax: 5000,
  /** months paid at once (`p.payments.add`, `p.pro.activate › months`) */
  payMonthsMin: 1,
  payMonthsMax: 36,
  /** a payment's reference (`p.payments.add › reference`) */
  payReferenceMax: 120,
  /** a payment's note (`p.payments.add`, `p.pro.activate › note`) */
  payNoteMax: 500,
  /** why a store is suspended or archived (`p.shops.setStatus › reason`) */
  statusReasonMax: 300,
  /** why a payment is cancelled (`p.payments.void › reason`) */
  voidReasonMax: 300,
  /** why a store's « J'ai payé » is refused (`p.claims.refuse › reason`) */
  claimRefuseMax: 200,
  /** stores one owner may have: a store's own number and a plan's (`p.shops.update › ownerMaxStores`, `p.plans.save › maxStores`) */
  maxStoresMin: 1,
  maxStoresMax: 100,
  /** a plan's name and description (`p.plans.save`) */
  planNameMin: 2,
  planNameMax: 40,
  planDescriptionMax: 400,
} as const;
