// The limits of what people type in Landing pages (`web/pages/landing/*`: a page's and Réglages' WhatsApp button, the
// abandoned-order wait, the store's part of the link, a group's title, subtitle, tabs, notes and badges, a pixel's name,
// a name on the team lists). Checked by the server (`core/modules/landing.ts › PageInput`, `SettingsInput`,
// `landinggroups.ts › GroupInput`, `pixels.ts › PixelInput`, `landinglists.ts › landing.lists.add`) and applied by the
// web forms. One place: change them here only.

export const LANDING_LIMITS = {
  /** the WhatsApp button's label, on a page and in Réglages (`whatsapp.label`) */
  waLabelMax: 60,
  /** the WhatsApp button's message, on a page and in Réglages (`whatsapp.message`) */
  waMessageMax: 800,
  /** an unfinished form counts as abandoned after this many minutes (`landing.settings.save › abandonAfterMin`) */
  abandonAfterMinMin: 5,
  abandonAfterMinMax: 24 * 60,
  /** the store's part of the pages' address (`landing.settings.save › storeSlug`) */
  storeSlugMax: 40,
  /** a group's title and subtitle (`GroupInput › title`, `subtitle`) */
  groupTitleMax: 160,
  groupSubtitleMax: 300,
  /** a product's tab, note and badge in a group (`GroupInput › items[].tab`, `note`, `badge.text`) */
  groupTabMax: 40,
  groupNoteMax: 120,
  groupBadgeMax: 30,
  /** a pixel's name (`PixelInput › name`) */
  pixelNameMax: 80,
  /** a name on the team lists (`landing.lists.add › name`) */
  listNameMax: 80,
} as const;
