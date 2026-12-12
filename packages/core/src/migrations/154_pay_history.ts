// Paie, step 1 (the owner, 11 Dec 2026: « Fix all of them … find solution to it and start building »): a pay change must
// say who made it, when and why (on 11 Dec a plan was copied again and nobody could tell who), and a person turned off
// must stop earning a salary while he is away (an agent turned off still counted a salary in December). Two empty columns and one new
// table; nothing already there changes. A term written before this step keeps created_at empty (its day is unknown).
// pay_away: each time someone is away (turned off, archived, his account deleted) from `from_at` until he is back at
// work (`to_at`, empty while away); no salary counts for a month that starts in it (pay.ts › payRows).
// On the live server (shared tables), tenantization adds shop_id to this table and to its keys, like every other (no
// link to profiles: there their key is (shop_id, id)). Safe to run on any server (IF NOT EXISTS).
export default `
ALTER TABLE pay_plan_terms ADD COLUMN IF NOT EXISTS created_at timestamptz;
ALTER TABLE pay_plan_terms ALTER COLUMN created_at SET DEFAULT now();
ALTER TABLE pay_plan_terms ADD COLUMN IF NOT EXISTS reason text;
CREATE TABLE IF NOT EXISTS pay_away (
  id         bigserial   PRIMARY KEY,
  profile_id bigint      NOT NULL,
  from_at    timestamptz NOT NULL,
  to_at      timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS pay_away_profile ON pay_away (profile_id, from_at);
`;
