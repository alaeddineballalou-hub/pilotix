// S-12e — twice in = one effect for an action that moves stock (ledger S-12); S-12f: or money (a caisse's expense,
// entry or transfer). The screen sends a one-use key (`once`)
// with the form; when the first answer was lost (a cut, Cloudflare's 524) and the same form is sent again, the key is
// already written: the first answer comes back and nothing moves a second time. The key is written in the action's own
// transaction (table action_once, step 170), so an action that fails leaves no key and can simply be sent again.
// Two copies at the same moment: the second waits on the key's row until the first is done, then reads its answer.
import { z } from 'zod';
import type { Db } from '../db';
import { bad } from '../rpc';

/** The one-use key a form sends with its action (optional: without it, the action runs as before). */
export const OnceKey = z
  .string()
  .min(16)
  .max(64)
  .regex(/^[A-Za-z0-9_-]+$/);

export interface Once<T> {
  value: T;
  /** true: this key was already done; `value` is the first answer and nothing was done again */
  replay: boolean;
}

/**
 * Runs `run` once per key, inside the caller's transaction `tx`; `run`'s answer (plain JSON) is kept with the key.
 * Without a key, `run` simply runs.
 */
export async function onceIn<T>(tx: Db, key: string | null | undefined, action: string, userId: number | null, run: () => Promise<T>): Promise<Once<T>> {
  if (!key) return { value: await run(), replay: false };
  const took = await tx.query('INSERT INTO action_once (key, action, user_id) VALUES ($1, $2, $3) ON CONFLICT (key) DO NOTHING RETURNING key', [key, action, userId]);
  if (!took.length) {
    const r = (await tx.query('SELECT action, user_id, result FROM action_once WHERE key = $1', [key]))[0];
    if (!r || r.action !== action || (r.user_id == null ? null : Number(r.user_id)) !== userId) throw bad('Cette demande a déjà été utilisée : rouvrez le formulaire');
    return { value: r.result as T, replay: true };
  }
  const value = await run();
  await tx.query('UPDATE action_once SET result = $2 WHERE key = $1', [key, JSON.stringify(value ?? null)]);
  return { value, replay: false };
}
