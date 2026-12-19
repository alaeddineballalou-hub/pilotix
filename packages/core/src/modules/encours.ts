// En cours: « plus de 36 h » and the missed calls (the owner, 18 Dec 2026: « when order is beyond 36h it goes red and goes
// to the top, when we miss the appel it goes to the top, cuz our team stuck with the encours; something that makes them
// never forget and superviseur will know and get involved »). One place for the rule: the list and its counters, the red
// box of who leads, the statistics, the agent's banner and the bell all read it here. A leaf module (no other module of
// ./modules is imported), so confirmation.ts and inbox.ts both read it whatever order the modules load in.
import { algiersDayStart, type CallSettings, OLD_HOURS, slotAt } from '@pilotix/shared';
import { type Db, iso, num } from '../db';

const HOUR = 60 * 60_000;

/** The confirmation statuses of the « En cours » tab: an order called once already, waiting for another call — and
 *  « À vérifier », which waits there for its first one. */
export const EN_COURS = ['to_check', 'no_answer', 'busy', 'callback', 'postponed'] as const;

/**
 * When each of these orders entered En cours: the last time its status came there from outside the tab (« Nouvelle », an
 * order sent back as new, a cancelled one put back). Not in the answer: it was there from the start (« À vérifier »):
 * the moment it came in.
 */
export async function enCoursSince(db: Db, ids: number[]): Promise<Map<number, number>> {
  const out = new Map<number, number>();
  for (let k = 0; k < ids.length; k += 1000)
    for (const r of await db.query(
      `SELECT order_id, max(at) AS at FROM order_events
        WHERE order_id = ANY($1) AND kind = 'conf_status' AND to_value = ANY($2) AND NOT (COALESCE(from_value, '') = ANY($2)) GROUP BY 1`,
      [ids.slice(k, k + 1000), EN_COURS],
    ))
      out.set(num(r.order_id), Date.parse(iso(r.at)));
  return out;
}

/**
 * In En cours for more than the shop's hours (`after`, in ms: timers.ts › oldAfterMs, 36 h at the start, 0: off) — except
 * while it waits for a time the customer asked for (« Rappel », « Reportée » still to come): nobody can call it before.
 */
export const isOld = (o: { nextCallAt: string | null }, since: number, now: number, after: number) =>
  after > 0 && now - since > after && !waitsForTime(o, now);
/** It waits for the time picked with the customer (« Rappel », « Reportée » still to come): nobody can call it before. */
export const waitsForTime = (o: { nextCallAt: string | null }, now: number) => o.nextCallAt !== null && Date.parse(o.nextCallAt) > now;

// ---------------------------------------------------------------- the statistics (the owner, 19 Dec 2026: « mix between 3 and 2 »)
/**
 * « Combien de temps elles attendent » (his design 3): the 3 limits between its 4 ages, in hours — a third of the shop's
 * hours, its hours (where red starts) and twice them: 12 h, 36 h, 3 days. The shop turned them off (0): the same limits.
 */
export function ageHours(after: number): [number, number, number] {
  const h = after > 0 ? after / HOUR : OLD_HOURS;
  return [Math.max(1, Math.round(h / 3)), h, h * 2];
}
/** How long it has waited (ms) as one of the 4 ages: 0 and 1, then 2 and 3 past the shop's hours. */
export const ageOf = (waited: number, limits: readonly number[]) => limits.filter((h) => waited > h * HOUR).length;

/**
 * « À appeler » today (his design 2, « Today's calls »): no call saved today, or the time picked with the customer has
 * come and nobody called since. One that waits for a time still to come is not: it is in no count until then.
 */
export function leftToday(o: { nextCallAt: string | null; lastCallAt: string | null }, now: number): boolean {
  if (waitsForTime(o, now)) return false;
  const last = o.lastCallAt ? Date.parse(o.lastCallAt) : null;
  return last === null || last < algiersDayStart(now) || (o.nextCallAt !== null && last < Date.parse(o.nextCallAt));
}

/** Why an order is among « À appeler en premier », and since when: the customer's time has passed, no call for a while,
 *  never called. */
export interface CallWhy {
  why: 'callback' | 'silent' | 'never';
  /** the time picked, the last call, or the day it came in */
  at: string;
}
export function callWhy(o: { nextCallAt: string | null; lastCallAt: string | null; createdAt: string }): CallWhy {
  if (o.nextCallAt !== null && !(o.lastCallAt && Date.parse(o.lastCallAt) >= Date.parse(o.nextCallAt))) return { why: 'callback', at: o.nextCallAt };
  return o.lastCallAt ? { why: 'silent', at: o.lastCallAt } : { why: 'never', at: o.createdAt };
}
/** « À appeler en premier »: the customers who were promised a call first, then the ones left the longest without one. */
export const byCallFirst = (a: CallWhy & { total: number }, b: CallWhy & { total: number }) =>
  Number(b.why === 'callback') - Number(a.why === 'callback') || Date.parse(a.at) - Date.parse(b.at) || b.total - a.total;
/** how many orders « À appeler en premier » names */
export const EC_FIRST = 3;

/** A call back (« Rappel », « Reportée ») is on time until 30 minutes after the time picked: the list's call window. */
export const CALLBACK_WINDOW = 30 * 60_000;
/** The call slot after the one `t` is in: when the next try of an unanswered call is due, and until when. */
export function nextSlot(t: number, s: CallSettings): { at: number; end: number } {
  const cur = slotAt(t, s);
  const from = cur.open ? cur.to : cur.from;
  const nx = slotAt(from, s);
  const at = nx.open ? from : nx.from;
  return { at, end: slotAt(at, s).to };
}
/**
 * When an En cours order's next call is due, and until when it is in time: the time picked, else the slot after the last
 * try (past the shop's tries: until that slot ends). null: never called (an « À vérifier »): its first call, Nouvelles'.
 * Past its end: a missed call (« Rappels en retard » of the statistics, « ratés » over the list, the agent's banner).
 */
export function callWindow(o: { attempts: number; nextCallAt: string | null; lastCallAt: string | null; start: number }, calls: CallSettings): { at: number; end: number } | null {
  if (o.nextCallAt !== null) {
    const at = Date.parse(o.nextCallAt);
    return { at, end: at + CALLBACK_WINDOW };
  }
  const last = o.lastCallAt ? Date.parse(o.lastCallAt) : o.start;
  if (o.attempts > 0 && o.attempts < calls.tries) return nextSlot(last, calls);
  if (o.attempts <= 0) return null;
  const sl = slotAt(last, calls);
  return { at: last, end: sl.open ? sl.to : sl.from };
}

/**
 * « Prochaine », the next call of the banner, the same choice in one shop and over several (fanout.ts): a first call or
 * a call-back still on time, the soonest first (0); then an order over the shop's hours, the oldest first, like the top
 * of the list (1); then what is late, the latest passed first (2); then a try that has the rest of its slot (3).
 */
export interface NextCall {
  turn: number;
  /** when its clock ends (ms) */
  t: number;
  /** since when it is in En cours (ms) */
  since: number;
}
export const turnOf = (d: { t: number; m: string }, old: boolean, now: number) => (d.t >= now ? (d.m === 'slot' ? 3 : 0) : old ? 1 : 2);
export const byTurn = (a: NextCall, b: NextCall) => a.turn - b.turn || (a.turn === 1 ? a.since - b.since : a.turn === 2 ? b.t - a.t : a.t - b.t);

/** Who holds them and how many, the most first: « Samira 8 · Rania 3 · Sans agent 2 » (`none`: the words for no agent). */
export function holdersLine(who: readonly { name: string | null; n: number }[], none: string): string {
  const free = who.filter((w) => !w.name).reduce((s, w) => s + w.n, 0);
  return [...who.filter((w) => w.name), ...(free ? [{ name: none, n: free }] : [])]
    .sort((a, b) => b.n - a.n)
    .map((w) => `${w.name} ${w.n}`)
    .join(' · ');
}
