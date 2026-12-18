// The limits of what an administrator types in Management (`web/pages/admin/*`). Checked by the server's zod schemas
// (`core/modules/assign.ts › AreaIn`, `admin.ts`, `rights.ts › roles.custom.save`, `livreur.ts › MessageIn`,
// `suivi.ts › MotifIn`, `users.ts › NewUser`, `stock.ts › stock.batchConfigSet`) and applied by the web forms.
// One place: change them here only.

export const ADMIN_LIMITS = {
  /** Affectation automatique (`assign.ts › AreaIn`) */
  assign: {
    /** « max » orders an agent holds at once (0 = no limit) */
    maxPerAgent: 500,
    /** minutes before an agent counts as offline */
    offlineMin: 5,
    offlineMax: 240,
    /** rotation: minutes before an untouched order moves to another agent (a week at most) */
    rotationMinutesMin: 5,
    rotationMinutesMax: 7 * 24 * 60,
    /** rotation: moves before the order goes to the team lead */
    toLeadAfterMax: 10,
  },
  /** a status name, French or Arabic (`admin.ts › StatusLabel`, `CustomStatus`) */
  statusNameMax: 60,
  /** a call slot's hour (`admin.ts › CallsInput`): 0…24 */
  callHourMax: 24,
  /** the call plan (`admin.ts › CallsInput`): tries, the try of the first message, cancel after N no-answers, En cours red
   *  after N hours (two weeks at most) */
  calls: { triesMax: 10, messageAtTryMax: 30, cancelAfterNoAnswerMax: 30, oldHoursMax: 336 },
  /** a sales channel's name (`admin.channels.save`) */
  channelNameMin: 2,
  channelNameMax: 80,
  /** the store's name in Réglages (`admin.shop.save`) */
  shopNameMax: 80,
  /** the WhatsApp text the agents send from an order, Confirmation › Réglages (`admin.shop.save`, `admin.shop.patch`) */
  whatsappTemplateMax: 500,
  /** a depot (`admin.warehouses.save`) */
  warehouse: { nameMin: 2, nameMax: 80, communeMax: 120, addressMax: 300 },
  /** a delivery-fee grid's name (`admin.ts › GridName`) */
  feeGridNameMax: 60,
  /** a custom role's name (`roles.custom.save`) */
  customRoleNameMin: 2,
  customRoleNameMax: 40,
  /** a livreur's one-tap message (`livreur.ts › MessageIn`) */
  livreurMessage: { labelMax: 40, textMax: 700 },
  /** a Suivi motif, French or Arabic (`suivi.ts › MotifIn`) */
  suiviMotifMax: 80,
  /** a team member's name (`users.ts › NewUser`); the phone is `ACCOUNT_LIMITS.phoneMax` */
  teamNameMin: 2,
  teamNameMax: 120,
  /** stock lots: warn this many days before expiry (`stock.batchConfigSet`) */
  batchWarnDaysMin: 1,
  batchWarnDaysMax: 365,
} as const;
