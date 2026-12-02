// The limits of what people type in the Caisse POS (`web/pages/pos/Settings.tsx` ticket header and footer,
// `web/pages/pos/Close.tsx` clôture note). Checked by the server (`core/modules/pos.ts › SettingsInput`, `pos.close`)
// and applied by the web forms. One place: change them here only.

export const POS_LIMITS = {
  /** the ticket's shop name (`pos.settings › title`) */
  ticketTitleMax: 60,
  /** the ticket's phone (`pos.settings › phone`) */
  ticketPhoneMax: 30,
  /** the ticket's address (`pos.settings › address`) */
  ticketAddressMax: 120,
  /** the ticket's last line (`pos.settings › footer`) */
  ticketFooterMax: 120,
  /** the clôture's note (`pos.close › note`) */
  closeNoteMax: 300,
} as const;
