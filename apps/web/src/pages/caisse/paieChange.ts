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

// ---------------------------------------------------------------- « Compte à partir du » (design 5)
// The owner, 10 Dec 2026: « when we change it app ask if it counts last month with that or we use the old plan for past
// month did not pay »; his choice 5 « Date au choix »: Aujourd'hui, the start of the time not paid yet, the 1st of the
// month, or another day — only days not paid yet. Algiers is UTC+1 all year (no summer time).
const ALGIERS = 3_600_000;

/** The day (YYYY-MM-DD, Algiers) of an instant. */
export const algiersDay = (ms: number): string => new Date(ms + ALGIERS).toISOString().slice(0, 10);

/** The first instant of a day (YYYY-MM-DD) in Algiers. */
export const algiersDayStart = (day: string): number => Date.parse(`${day}T00:00:00.000Z`) - ALGIERS;

export interface FromChoices {
  /** the start of the time not paid yet, when it is before today */
  unpaid: string | null;
  /** the 1st of this month, when it is after the start of the time not paid yet and before today */
  month: string | null;
  /** the days « Autre date » takes (YYYY-MM-DD): from the first day not paid yet to today */
  min: string;
  max: string;
}

/** The days a changed plan may count from, for a person paid until `paidUntil` (null: never paid, no plan yet). */
export function fromChoices(paidUntil: string | null, now: string): FromChoices {
  const n = Date.parse(now);
  const today = algiersDayStart(algiersDay(n));
  const floor = paidUntil ? Date.parse(paidUntil) : today;
  const month = algiersDayStart(`${algiersDay(n).slice(0, 8)}01`);
  return {
    unpaid: floor < today ? new Date(floor).toISOString() : null,
    month: month > floor && month < today ? new Date(month).toISOString() : null,
    min: algiersDay(Math.min(floor, n)),
    max: algiersDay(n),
  };
}

/** The instant a day picked in « Autre date » counts from: its start in Algiers, never before the time not paid yet. */
export function fromDay(day: string, paidUntil: string | null): string {
  const start = algiersDayStart(day);
  return new Date(paidUntil ? Math.max(start, Date.parse(paidUntil)) : start).toISOString();
}
