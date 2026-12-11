// Paie, step 1 (the owner, 11 Dec 2026: « Fix all of them … find solution to it and start building »): a pay change must
// say who made it, when and why (on 11 Dec a plan was copied again and nobody could tell who), and a person turned off
// must stop earning a salary after the day he left (rayan still counted 5 000 DA in December). Three empty columns are
// added; nothing already there changes. A term written before this step keeps created_at empty (its day is unknown).
// Safe to run on any server (IF NOT EXISTS).
export default `
ALTER TABLE pay_plan_terms ADD COLUMN IF NOT EXISTS created_at timestamptz;
ALTER TABLE pay_plan_terms ALTER COLUMN created_at SET DEFAULT now();
ALTER TABLE pay_plan_terms ADD COLUMN IF NOT EXISTS reason text;
ALTER TABLE profiles ADD COLUMN IF NOT EXISTS left_at timestamptz;
`;
