// A marketing agency pays its people (the owner, 17 Dec 2026: « for marketer I wanna create an agency account same as
// agency confirmation », his choices « 1 and two » — the team and the pay): a person's plan may now be for the Agent
// sponsor (his own ad sets; shared/pay.ts › PAY_TASKS), and the moment Pilotix first saw each ad set of the agency's
// people judged « réussi » is written down (mk_pay_wins, in the marketer's own space; modules/mkpay.ts): a réussi is paid
// in the pay of that moment, never moved into a pay already handed over. Only the list of jobs allowed in the two pay
// tables grows and a new table is made; nothing already there changes. Safe to run on any server (DROP … IF EXISTS,
// then the wider check, as 150_agency_pay_jobs; IF NOT EXISTS).
export default `
ALTER TABLE pay_plan_slots DROP CONSTRAINT IF EXISTS pay_plan_slots_task_check;
ALTER TABLE pay_plan_slots ADD CONSTRAINT pay_plan_slots_task_check
  CHECK (task IN ('confirmation','suivi','superviseur','depot','directeur','client_manager','sav','reclamation','sponsor'));
ALTER TABLE pay_plan_terms DROP CONSTRAINT IF EXISTS pay_plan_terms_task_check;
ALTER TABLE pay_plan_terms ADD CONSTRAINT pay_plan_terms_task_check
  CHECK (task IN ('confirmation','suivi','superviseur','depot','directeur','client_manager','sav','reclamation','sponsor'));
CREATE TABLE IF NOT EXISTS mk_pay_wins (
  store_id    bigint      NOT NULL,
  adset_id    text        NOT NULL,
  marketer_id bigint      NOT NULL,
  seen_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (store_id, adset_id)
);
CREATE INDEX IF NOT EXISTS mk_pay_wins_seen ON mk_pay_wins (seen_at);
`;
