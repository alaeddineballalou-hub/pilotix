// R-15 — one answer at a time for one person, whatever the process. Dellal and Pilot Comments read what was already said,
// ask the AI (seconds to minutes), then write to the person: two of them at the same moment for one person both see
// « nothing sent yet » and both write. Inside one process they wait in line in memory; between processes (the website and
// the worker, two copies of the website) the turn is a row of `answer_turns` (step 177).
//   - No connection is held while the AI answers: the turn is taken, moved on and given back by short queries.
//   - A process killed in the middle: its turn ends by itself after TURN_MS.
import type { Db } from '../db';

/** A turn not moved on for this long is over (its process died). It is moved on four times within it. */
export const TURN_MS = 30_000;
/** Looks again this often while another process has the turn. */
const LOOK_MS = 300;
/** Longer than any answer: a caller never waits for ever behind another process. */
const WAIT_MS = 5 * 60_000;

/** Someone else is answering this person (and `fn` was not run). */
export const TURN_TAKEN = Symbol('turn taken');

/** In this process: the last one in line for each person (per shop). */
const line = new Map<string, Promise<void>>();

/**
 * `fn` run while nobody else runs one for the same `key` in this shop. The others wait, in this process in their order;
 * TURN_TAKEN when another process still has the turn after `waitMs`. `wait: false`: TURN_TAKEN at once when it is taken.
 */
export async function inTurn<T>(db: Db, shopId: number, key: string, fn: () => Promise<T>, o: { wait?: boolean; waitMs?: number; turnMs?: number } = {}): Promise<T | typeof TURN_TAKEN> {
  const here = `${shopId}:${key}`;
  const prev = line.get(here);
  if (prev && o.wait === false) return TURN_TAKEN;
  let done!: () => void;
  const over = new Promise<void>((r) => (done = r));
  const mine = prev ? prev.then(() => over) : over;
  line.set(here, mine);
  await prev;
  try {
    return await betweenProcesses(db, key, fn, o.wait === false ? 0 : (o.waitMs ?? WAIT_MS), o.turnMs ?? TURN_MS);
  } finally {
    done();
    if (line.get(here) === mine) line.delete(here);
  }
}

async function betweenProcesses<T>(db: Db, key: string, fn: () => Promise<T>, waitMs: number, turnMs: number): Promise<T | typeof TURN_TAKEN> {
  // (WebCrypto: this file is in the browser demo too)
  const me = Array.from(globalThis.crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('');
  // the database's clock only: the processes' own may differ
  const take = () =>
    db.query(
      `INSERT INTO answer_turns (key, holder, ends_at) VALUES ($1, $2, now() + make_interval(secs => $3::float8))
       ON CONFLICT (key) DO UPDATE SET holder = EXCLUDED.holder, ends_at = EXCLUDED.ends_at WHERE answer_turns.ends_at < now() RETURNING key`,
      [key, me, turnMs / 1000],
    );
  for (const end = Date.now() + waitMs; !(await take()).length; await new Promise((r) => setTimeout(r, LOOK_MS))) if (Date.now() >= end) return TURN_TAKEN;
  const timer = setInterval(
    () => void db.query(`UPDATE answer_turns SET ends_at = now() + make_interval(secs => $3::float8) WHERE key = $1 AND holder = $2`, [key, me, turnMs / 1000]).catch(() => null),
    turnMs / 4,
  );
  (timer as { unref?: () => void }).unref?.();
  try {
    return await fn();
  } finally {
    clearInterval(timer);
    // not given back (the database away): it ends by itself
    await db.query('DELETE FROM answer_turns WHERE key = $1 AND holder = $2', [key, me]).catch(() => null);
  }
}
