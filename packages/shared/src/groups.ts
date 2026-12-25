// Long lists asked from the server in groups (ledger R-04a): each request stays under the server's limit, one group
// after the other, and a refused group never hides what the others gave.

/** The most orders one request may name. The server checks the same numbers. */
export const REQUEST_LIMITS = {
  /** `delivery.send`: parcels sent to their company */
  send: 500,
  /** `depot.dispatch`: parcels sent to « En dispatch », or to another company */
  dispatch: 500,
  /** `delivery.labels`: the companies' own labels */
  labels: 300,
  /** `confirmation.list`, `orders.list`: rows in one answer (« Exporter ») */
  rows: 3000,
} as const;

/** What the page asks at once for labels: ZR puts 250 parcels in one file, so a full group is one full file. */
export const LABELS_GROUP = 250;

/** The list cut in groups of `size` at most, in its order; the same number or text twice is kept once (a parcel is
 *  never sent twice). */
export function inGroups<T>(list: readonly T[], size: number): T[][] {
  if (!(size >= 1)) throw new Error('inGroups: size');
  const once = [...new Set(list)];
  const out: T[][] = [];
  for (let i = 0; i < once.length; i += size) out.push(once.slice(i, i + size));
  return out;
}

/** The groups the server refused or never answered, put together by reason. */
export type GroupsRefused = { count: number; error: string }[];

/** Asks group after group, never two at once. A group that fails is counted with its reason and the next ones are still
 *  asked; no group is asked a second time (its answer may be lost and its work done). */
export async function askInGroups<T, R>(list: readonly T[], size: number, ask: (group: T[]) => Promise<R>): Promise<{ answers: R[]; refused: GroupsRefused }> {
  const answers: R[] = [];
  const refused = new Map<string, number>();
  for (const group of inGroups(list, size)) {
    try {
      answers.push(await ask(group));
    } catch (e) {
      const error = (e as Error)?.message || String(e);
      refused.set(error, (refused.get(error) ?? 0) + group.length);
    }
  }
  return { answers, refused: [...refused].map(([error, count]) => ({ count, error })) };
}
