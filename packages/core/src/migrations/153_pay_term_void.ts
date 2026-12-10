// A plan change counted from a past day not paid yet (the owner, 10 Dec 2026: « when we change it app ask if it counts
// last month with that or we use the old plan for past month did not pay », his design 5 « Date au choix »): the plans
// it replaces from that day stay written, marked voided (voided_at), and are never counted again. Only one empty column
// is added; nothing already there changes. Safe to run on any server (IF NOT EXISTS).
export default `
ALTER TABLE pay_plan_terms ADD COLUMN IF NOT EXISTS voided_at timestamptz;
`;
