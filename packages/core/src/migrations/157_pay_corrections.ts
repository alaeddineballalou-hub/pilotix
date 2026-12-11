// Paie › « Corriger » (the owner, 11 Dec 2026: « remove any payment for rayan make it 0 the payment should be editable »):
// the owner (or a person he chose to manage the pay) sets the amount of a pay not paid yet, with a reason. Nothing already
// counted is changed: the difference is written here as its own line (+ or −), with who, when and why, and the pay it
// corrected; undone (voided_at), it stays written and never counts again. Money is whole dinars (bigint).
// One new table; nothing already there changes. On the live server (shared tables), tenantization adds shop_id to this
// table and to its keys, like every other (no link to profiles: there their key is (shop_id, id)). Safe to run on any
// server (IF NOT EXISTS).
export default `
CREATE TABLE IF NOT EXISTS pay_corrections (
  id          bigserial   PRIMARY KEY,
  profile_id  bigint      NOT NULL,
  at          timestamptz NOT NULL,
  amount      bigint      NOT NULL,
  reason      text        NOT NULL,
  part        text        NOT NULL DEFAULT 'ready',
  period_from timestamptz,
  period_to   timestamptz,
  was         bigint,
  made        bigint,
  created_by  bigint,
  created_at  timestamptz NOT NULL DEFAULT now(),
  voided_at   timestamptz,
  voided_by   bigint
);
CREATE INDEX IF NOT EXISTS pay_corrections_profile ON pay_corrections (profile_id, at);
`;
