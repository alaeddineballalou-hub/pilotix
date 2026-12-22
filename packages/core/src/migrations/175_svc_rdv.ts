// A service seller's RDV, its door and its payment (Leads, part 3: the owner, 22 Dec 2026, door screen 5 « search the
// name » and reminders « one tap now, automatic later »). On each lead: the day-before reminder sent (by whom), « Venu »
// or « Absent », « Payé » with its amount (only the boutique's own staff marks it: the proof The Closer is paid on), and
// what the person said when the agent asked, 2 days after « Venu » with no « Payé » (an alert if they say they paid).
// New columns only: nothing already there changes. Safe to run on any server (IF NOT EXISTS).
export default `
ALTER TABLE svc_leads ADD COLUMN IF NOT EXISTS reminded_at  timestamptz;
ALTER TABLE svc_leads ADD COLUMN IF NOT EXISTS reminded_by  bigint;
ALTER TABLE svc_leads ADD COLUMN IF NOT EXISTS came_at      timestamptz;
ALTER TABLE svc_leads ADD COLUMN IF NOT EXISTS came_by      bigint;
ALTER TABLE svc_leads ADD COLUMN IF NOT EXISTS absent_at    timestamptz;
ALTER TABLE svc_leads ADD COLUMN IF NOT EXISTS paid_at      timestamptz;
ALTER TABLE svc_leads ADD COLUMN IF NOT EXISTS paid_by      bigint;
ALTER TABLE svc_leads ADD COLUMN IF NOT EXISTS paid_amount  bigint;
ALTER TABLE svc_leads ADD COLUMN IF NOT EXISTS pay_said     text;        -- paid | not_paid: what the person said when asked
ALTER TABLE svc_leads ADD COLUMN IF NOT EXISTS pay_said_at  timestamptz;
ALTER TABLE svc_leads ADD COLUMN IF NOT EXISTS pay_said_by  bigint;
CREATE INDEX IF NOT EXISTS svc_leads_came ON svc_leads (came_at) WHERE paid_at IS NULL AND came_at IS NOT NULL;
`;
