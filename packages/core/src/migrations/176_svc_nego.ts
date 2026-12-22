// A service seller's negotiation (Leads, part 4: the owner, 22 Dec 2026, design 1 « Liste »; Formation and École). On
// each lead: when it went into Négociation, what holds the person back, the offer (the price after the discount, paid in
// how many parts, and the price before the discount), the agreement (« Accord ») and the day the person said they would pay the first part. The follow-up
// (« Relance ») is the lead's call_at, as in À filtrer and Qualifiés. New columns only: nothing already there changes.
// Safe to run on any server (IF NOT EXISTS).
export default `
ALTER TABLE svc_leads ADD COLUMN IF NOT EXISTS nego_at      timestamptz;
ALTER TABLE svc_leads ADD COLUMN IF NOT EXISTS objection    text;        -- prix | famille | horaires | distance | reflexion | autre
ALTER TABLE svc_leads ADD COLUMN IF NOT EXISTS offer_price  bigint;      -- the price after the discount, in DA
ALTER TABLE svc_leads ADD COLUMN IF NOT EXISTS offer_base   bigint;      -- the price before the discount, when the offer was made
ALTER TABLE svc_leads ADD COLUMN IF NOT EXISTS offer_parts  smallint;    -- paid in this many parts (1: all at once)
ALTER TABLE svc_leads ADD COLUMN IF NOT EXISTS accord_at    timestamptz;
ALTER TABLE svc_leads ADD COLUMN IF NOT EXISTS pay_on       timestamptz; -- the day the person said they would pay the first part
`;
