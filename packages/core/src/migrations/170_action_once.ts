// S-12e — twice in = one effect (ledger S-12): a stock form (« Entrée / Perte », « Transférer », transfers between
// depots, « Fabriquer », a purchase) sent again because its first answer was lost (a cut, Cloudflare's 524) moved the
// stock twice. The screen now sends a one-use key with it; the key is written here in the action's own transaction,
// with its answer: the same key again gives back the first answer and moves nothing (core › onceIn).
// A new table only; nothing already there changes. Safe to run on any server.
export default `
CREATE TABLE IF NOT EXISTS action_once (
  key        text        PRIMARY KEY,
  action     text        NOT NULL,
  user_id    bigint,
  result     jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS action_once_at ON action_once (created_at);
`;
