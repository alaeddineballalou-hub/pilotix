// Caisse › Paie › « Changer » (the owner, 10 Dec 2026: « why I can not change the plan »): the change was saved, but
// the board takes seconds to be read again (every person's pay is counted anew) and showed the old plan until then, so
// it looked like nothing happened. The board on screen takes the saved plans at once; the next reading replaces it.
// No import but types: it is tested by itself (test/paie-change.test.mjs).

type Plan = { id: number; name: string; task: string; config: unknown };
type Held = { task: string; name: string; planId: number | null; config: unknown; since: string };
type Person = { id: number; name: string; required: readonly string[]; plans: Held[]; missing: string[] };
type NoPlan = { id: number; name: string; createdBy: number | null; missing: string[] };
type BoardLike = { people: Person[]; plans: Plan[]; alerts: { noPlan: NoPlan[] } };

/**
 * The board once this person's plans are saved: `picks` holds each job changed (a plan's id, or null: taken away).
 * The person's line and the red « sans plan de paie » alert follow. A plan unknown to the board leaves that job as it was.
 */
export function boardWithPlans<B extends BoardLike>(b: B, personId: number, picks: Readonly<Record<string, number | null>>, since: string): B {
  const person = b.people.find((p) => p.id === personId);
  if (!person) return b;
  let plans = person.plans;
  for (const [task, planId] of Object.entries(picks)) {
    if (planId === null) {
      plans = plans.filter((x) => x.task !== task);
      continue;
    }
    const plan = b.plans.find((x) => x.id === planId && x.task === task);
    if (!plan) continue;
    plans = [...plans.filter((x) => x.task !== task), { task, name: plan.name, planId: plan.id, config: plan.config, since }];
  }
  const missing = person.required.filter((t) => !plans.some((x) => x.task === t));
  const people = b.people.map((p) => (p.id === personId ? { ...p, plans, missing } : p));
  const others = b.alerts.noPlan.filter((x) => x.id !== personId);
  const was = b.alerts.noPlan.find((x) => x.id === personId);
  const noPlan = missing.length ? [...others, { id: personId, name: person.name, createdBy: was?.createdBy ?? null, missing }] : others;
  return { ...b, people, alerts: { ...b.alerts, noPlan } } as B;
}
