// An agency's jobs get their own pay (the owner, 9 Dec 2026: « include the pay plans for agent and our users, it should
// be created for each role »; shared/pay.ts › PAY_TASKS): a person's plan may now be for the Directeur, a Client
// manager, an SAV or a réclamation agent. Only the list of jobs allowed in the two pay tables grows; nothing already
// there changes. Safe to run on any server (DROP … IF EXISTS, then the wider check, as 128_agency_sav).
export default `
ALTER TABLE pay_plan_slots DROP CONSTRAINT IF EXISTS pay_plan_slots_task_check;
ALTER TABLE pay_plan_slots ADD CONSTRAINT pay_plan_slots_task_check
  CHECK (task IN ('confirmation','suivi','superviseur','depot','directeur','client_manager','sav','reclamation'));
ALTER TABLE pay_plan_terms DROP CONSTRAINT IF EXISTS pay_plan_terms_task_check;
ALTER TABLE pay_plan_terms ADD CONSTRAINT pay_plan_terms_task_check
  CHECK (task IN ('confirmation','suivi','superviseur','depot','directeur','client_manager','sav','reclamation'));
`;
