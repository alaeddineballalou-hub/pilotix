// Long lists asked from the server in groups (ledger R-04a): each request stays under the server's limit, one group
// after the other, and a refused group never hides what the others gave.

/** The most orders one request may name. The server checks the same numbers. */
export const REQUEST_LIMITS = {
  /** `delivery.send`: parcels sent to their company */
  send: 500,
  /** `depot.dispatch`: parcels sent to « En dispatch », or to another company */
  dispatch: 500,
  /** `orders.assignCompany`: orders given a company */
  company: 500,
  /** `orders.setFollow`: orders given a delivery status */
  follow: 500,
  /** `orders.undoMany`: orders of one « ↶ Annuler » */
  undo: 300,
  /** `pickup.createMany`: parcels put in bags */
  bags: 500,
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
 *  asked; no group is asked a second time (its answer may be lost and its work done). `stop`: after a group that fails
 *  the next ones are not asked, and are counted with it (they need its answer: the bag it made). */
export async function askInGroups<T, R>(list: readonly T[], size: number, ask: (group: T[]) => Promise<R>, opts: { stop?: boolean } = {}): Promise<{ answers: R[]; refused: GroupsRefused }> {
  const answers: R[] = [];
  const refused = new Map<string, number>();
  let stopped: string | null = null;
  for (const group of inGroups(list, size)) {
    if (stopped !== null) {
      refused.set(stopped, (refused.get(stopped) ?? 0) + group.length);
      continue;
    }
    try {
      answers.push(await ask(group));
    } catch (e) {
      const error = (e as Error)?.message || String(e);
      refused.set(error, (refused.get(error) ?? 0) + group.length);
      if (opts.stop) stopped = error;
    }
  }
  return { answers, refused: [...refused].map(([error, count]) => ({ count, error })) };
}

/** Ticked parcels put in bags (`pickup.createMany`), one bag per company for the whole press: each group names the bags
 *  the groups before made, and after a group with no answer nothing more is asked (its bag is not known, a second one
 *  would be made). `done`: the parcels of the groups that answered. */
export async function askForBags<M extends { bag: { id: number }; added: number; failed: unknown[] }>(
  ids: readonly number[],
  ask: (i: { ids: number[]; bags?: number[] }) => Promise<{ made: M[]; skipped: number }>,
): Promise<{ made: M[]; skipped: number; done: number[]; answered: number; refused: GroupsRefused }> {
  const bags = new Map<number, M>();
  const done: number[] = [];
  let skipped = 0;
  const { answers, refused } = await askInGroups(
    ids,
    REQUEST_LIMITS.bags,
    async (group) => {
      const r = await ask(bags.size ? { ids: group, bags: [...bags.keys()] } : { ids: group });
      for (const m of r.made) {
        const b = bags.get(m.bag.id);
        bags.set(m.bag.id, b ? { ...m, added: b.added + m.added, failed: [...b.failed, ...m.failed] } : m);
      }
      skipped += r.skipped;
      done.push(...group);
    },
    { stop: true },
  );
  return { made: [...bags.values()], skipped, done, answered: answers.length, refused };
}
