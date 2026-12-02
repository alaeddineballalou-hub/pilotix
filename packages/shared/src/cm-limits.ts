// The limits of what people type in Community Manager (`web/pages/cm/index.tsx`: a reply or private message, the
// tester's comment and name, Réglages' tone, notes and banned words). Checked by the server (`core/modules/cm.ts ›
// SettingsInput`, `cm.reply`, `cm.private`, `cm.test`) and applied by the web forms. One place: change them here only.

export const CM_LIMITS = {
  /** a public reply or a private message to a comment (`cm.reply › body`, `cm.private › body`) */
  replyMax: 1000,
  /** the tester's comment (`cm.test › body`) */
  testBodyMax: 1500,
  /** the tester's author name (`cm.test › authorName`) */
  testNameMax: 80,
  /** the agent's tone (`cm.settings.save › tone`) */
  toneMax: 400,
  /** the shop's notes for the agent (`cm.settings.save › notes`) */
  notesMax: 4000,
  /** the banned words (`cm.settings.save › banned`) */
  bannedMax: 2000,
} as const;
