// The limits of what people type in Notifications (`web/pages/notify/index.tsx`: a case's text, the tester's order
// reference, Réglages' WhatsApp account id and SMS gateway). Checked by the server (`core/modules/notify.ts ›
// SettingsInput`, `notify.preview`, `notify.test`) and applied by the web forms. One place: change them here only.

export const NOTIFY_LIMITS = {
  /** a case's text, per language (`notify.settings.save › texts`, `notify.preview › text`) */
  textMax: 700,
  /** an order's reference to try a case on (`notify.preview › ref`, `notify.test › ref`); the web box stops at 20 (kept on purpose: docs/duplication.md §8) */
  refMax: 40,
  /** the WhatsApp Business account id (`notify.settings.save › wabaId`) */
  wabaIdMax: 40,
  /** the SMS gateway's address (`notify.settings.save › smsUrl`) */
  smsUrlMax: 300,
  /** the SMS gateway's user (`notify.settings.save › smsUser`) */
  smsUserMax: 120,
  /** the SMS gateway's password or token (`notify.settings.save › smsSecret`) */
  smsSecretMax: 500,
} as const;
