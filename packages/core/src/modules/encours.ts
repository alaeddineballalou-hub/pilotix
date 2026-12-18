// En cours: « plus de 36 h » and the missed calls (the owner, 18 Dec 2026: « when order is beyond 36h it goes red and goes
// to the top, when we miss the appel it goes to the top, cuz our team stuck with the encours; something that makes them
// never forget and superviseur will know and get involved »). One place for the rule: the list and its counters, the red
// box of who leads, the statistics, the agent's banner and the bell all read it here. A leaf module (no other module of
// ./modules is imported), so confirmation.ts and inbox.ts both read it whatever order the modules load in.
import { type CallSettings, slotAt } from '@pilotix/shared';
import { type Db, iso, num } from '../db';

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
  after > 0 && now - since > after && !(o.nextCallAt !== null && Date.parse(o.nextCallAt) > now);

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
