// The limits of the shop's other pages (`web/pages/aide`, `pro`, `referral`, `agency/Notifications`, `social/*`, `clients/ImportClients`,
// `layout/PayClaim`). Checked by the server (`core/platform/support.ts`, `core/modules/pro.ts`, `users.ts`, `promo.ts`,
// `agencybell.ts`, `customers.ts`, `billing.ts`, `cmplan.ts`, `cmsocial.ts`) and applied by those pages. One place: change
// them here only.
//
// Not here: names, phones, passwords and a store's name (`ACCOUNT_LIMITS`, same rule as sign-up), a support message
// (`PLATFORM_TOOLS_LIMITS.supportBodyMax`), and the boxes whose page is stricter than the server (listed in
// `docs/duplication.md` §8).

export const SHOP_PAGES_LIMITS = {
  /** Aide: a new question's subject (`support.ts › SupportNew`) */
  supportSubjectMin: 2,
  supportSubjectMax: 120,
  /** Pilotix Pro: the marketer's city and short bio (`agency.pro.save`) */
  proCityMax: 60,
  proBioMax: 300,
  /** Parrainage: the free months given to a friend (`referral.rules › months`) */
  referralMonthsMax: 24,
  /** promo codes: the discount (a % stops at `promoPctMax`), its days, the code's start and the word to send back
   *  (`promo.settings.save`) */
  promoValueMin: 1,
  promoValueMax: 1_000_000,
  promoPctMax: 90,
  promoDaysMin: 1,
  promoDaysMax: 365,
  promoPrefixMax: 4,
  promoWordMin: 2,
  promoWordMax: 12,
  /** an agency's alert: how many before it rings (`agency.notify.set › kpis`) */
  alertThresholdMin: 1,
  alertThresholdMax: 100_000,
  /** Clients › Importer: the imported file's name, kept as the import's source (`customers.import › source`) */
  importSourceMax: 120,
  /** « J'ai payé »: the payment's reference (`billing.claim`) */
  claimReferenceMax: 120,
  /** Social planner: the idea for the AI text, the first comment and the reviewer's note
   *  (`cm.plan.caption`, `cm.plan.save` / `cm.plan.saveSettings`, `cm.plan.review`) */
  socialIdeaMax: 500,
  socialFirstCommentMax: 500,
  socialReviewNoteMax: 300,
} as const;
