// S-12c — twice in = one effect (ledger S-12): Meta sends a WhatsApp message again when its first call was slow or got no
// answer. A message Pilotix keeps (the chat) is already taken once by its id (conv_messages_ext); a campaign's « Stop »
// is not kept in the chat, so its id is written here: a second copy of the same « Stop » says nothing back to the
// customer (campaigns.ts › onCampaignReply). A new table only; nothing already there changes. Safe to run on any server.
export default `
CREATE TABLE IF NOT EXISTS hook_seen (
  kind    text        NOT NULL,
  key     text        NOT NULL,
  seen_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (kind, key)
);
CREATE INDEX IF NOT EXISTS hook_seen_at ON hook_seen (seen_at);
`;
