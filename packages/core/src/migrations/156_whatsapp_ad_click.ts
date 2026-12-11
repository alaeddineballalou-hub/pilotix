// WhatsApp chats that start from a « Click to WhatsApp » ad (the owner, 11 Dec 2026: « build it and fix it », for Meta's
// whatsapp_business_manage_events): Meta's click id (ctwa_clid, in the first message's referral) is kept on the
// conversation, so the order taken in that chat can be told to Meta (Conversions API for Business Messaging). Only one
// empty column is added; nothing already there changes. Safe to run on any server (IF NOT EXISTS).
export default `
ALTER TABLE conversations ADD COLUMN IF NOT EXISTS ctwa_clid text;
`;
