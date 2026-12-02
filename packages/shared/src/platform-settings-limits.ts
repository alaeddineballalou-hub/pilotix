// The limits of the control room's « Réglages » (`web/pages/platform/Settings.tsx`). Checked by the server
// (`core/platform/procs.ts › p.settings.save`, and `core/platform/shops.ts › cleanPayAlert` for the payment alert) and
// applied by that page. One place: change them here only.
//
// Stores per person at sign-up read `PLATFORM_SHOP_LIMITS.maxStoresMin` / `maxStoresMax` (the same « stores one owner
// may have » rule as a store's own number and a plan's).

export const PLATFORM_SETTINGS_LIMITS = {
  /** the free trial of a new store, in days (`trial.days`) */
  trialDaysMax: 90,
  /** the grace days after the end (`trial.graceDays`) */
  graceDaysMax: 30,
  /** the trial's plan code (`trial.planCode`) */
  trialPlanCodeMax: 60,
  /** how shops pay you: the text, the phone and the WhatsApp number (`payment.text`, `phone`, `whatsapp`) */
  payTextMax: 1500,
  payPhoneMax: 40,
  /** « Prévenir sur WhatsApp quand une boutique paie »: numbers, one number's length, the template's name, its language */
  alertNumbersMax: 10,
  alertNumberMax: 30,
  alertTemplateMax: 120,
  alertLangMin: 2,
  alertLangMax: 12,
  /** the message to every shop (`notice.text`) */
  noticeMax: 400,
  /** reminder e-mails, days before the end (`reminders.daysBefore`) */
  reminderDaysMin: 1,
  reminderDaysMax: 30,
  /** the referral reward, in months (`referral.months`) */
  referralMonthsMax: 12,
  /** the receipts' header (`company.*`) */
  companyNameMax: 120,
  companyAddressMax: 300,
  companyPhoneMax: 40,
  companyEmailMax: 200,
  companyTaxIdMax: 80,
  /** the terms of use and privacy page (`legal.text`) */
  legalMax: 30_000,
  /** « Se connecter avec Google / Facebook »: the app ids (`social.*`) */
  googleClientIdMax: 200,
  facebookAppIdMax: 40,
  /** Pilotix Pro's price, DA (`pro.price`) */
  proPriceMax: 1_000_000,
} as const;
