// A store's order (a channel's webhook, or « site »: api.ts › orderHook) taken once (S-12d, « twice in = one effect »).
// A store sends the same order again when its first call was slow or got no answer, sometimes at the same moment. Its
// own order number (`ext_order_id`, unique in the database: migration 032) makes the repeat the order already made.
import { Db } from '../db';
import { withActionLock } from '../rpc';

export type StoreOrderAnswer = { ok: true; id: number; ref: string; duplicate?: true };

/**
 * `store`: « ch<channel id> » or « site » (two stores may both have an order n° 1001); `storeOrderId`: the store's own
 * number. `make` creates the order with `ext` written in its own transaction (orders.create › extOrderId), so a call that
 * died before answering never leaves an order a repeat could not see. Once seen: the same answer, `duplicate: true`.
 */
export async function storeOrderOnce(db: Db, store: string, storeOrderId: string, make: (ext: string) => Promise<{ id: number; ref: string }>): Promise<StoreOrderAnswer> {
  const ext = `${store}:${storeOrderId}`;
  const seen = async (): Promise<StoreOrderAnswer | null> => {
    const r = (await db.query('SELECT id, ref FROM orders WHERE ext_order_id = $1', [ext]))[0];
    return r ? { ok: true, id: Number(r.id), ref: String(r.ref), duplicate: true } : null;
  };
  const first = await seen();
  if (first) return first;
  return withActionLock(db, `hook:${store}:${storeOrderId}`, null, 'Commande déjà en cours de réception', async () => {
    const again = await seen();
    if (again) return again;
    try {
      const made = await make(ext);
      return { ok: true, id: Number(made.id), ref: made.ref };
    } catch (e) {
      // another call made it meanwhile (its mark had gone stale: a first call slower than the mark's 2 minutes): the
      // unique number undid this one whole — the order already made is the answer
      const other = await seen();
      if (other) return other;
      throw e;
    }
  });
}
