// S-12b — twice in = one effect: the couriers' doors (their webhook and the status sync).
// A company may call the webhook twice for one change, two calls may arrive at the same moment, an old call may arrive
// after a newer one, and the 30-minute sync reads the same status again and again. Whatever the order: one move, one
// history line, the stock out (or back) once, the delivery counted once — and nothing else written by the repeat.
import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { call, Ctx, Db } from '../index';
import { EMAILS, setup } from './harness';

let db: Db;
let as: (email: string, server?: Ctx['server']) => Promise<Ctx>;
let zr: number;
const KEY = 'replay-hook-key-0123456789';

before(async () => {
  ({ db, as } = await setup(160));
  zr = Number((await db.query(`SELECT id FROM delivery_companies WHERE kind = 'zr' ORDER BY id LIMIT 1`))[0].id);
  const cur = (await db.query('SELECT credentials FROM delivery_companies WHERE id = $1', [zr]))[0].credentials;
  const cred = typeof cur === 'string' ? JSON.parse(cur || '{}') : cur ?? {};
  await db.query('UPDATE delivery_companies SET credentials = $2 WHERE id = $1', [zr, JSON.stringify({ ...cred, webhook_key: KEY })]);
});

let taken = 0;
/** the last history line before each test parcel was set up (the demo orders have their own history) */
const since = new Map<number, number>();
/** confirmed orders with stock lines, given to ZR in `follow` (prepared = still at the depot, its stock not out yet) */
async function parcels(n: number, follow: 'prepared' | 'out_for_delivery', ext: string, company = zr): Promise<number[]> {
  const rows = await db.query(
    `SELECT o.id FROM orders o WHERE o.conf_status = 'confirmed' AND NOT o.is_exchange AND o.warehouse_id IS NOT NULL
       AND EXISTS (SELECT 1 FROM order_items i JOIN products p ON p.id = i.product_id WHERE i.order_id = o.id AND i.variant_id IS NOT NULL AND NOT p.is_service)
     ORDER BY o.id LIMIT $1 OFFSET $2`,
    [n, taken],
  );
  assert.equal(rows.length, n, 'enough confirmed orders in the demo');
  taken += n;
  const ids = rows.map((r: any) => Number(r.id));
  const out = follow !== 'prepared';
  await db.query(
    `UPDATE orders SET company_id = $2, follow_status = $3, sub_status = NULL, tracking = 'ZR-RP-' || id, ext_id = NULL, cashed = false,
       shipped_at = CASE WHEN $4 THEN now() - interval '1 day' END, taken_at = now() - interval '1 day', delivered_at = NULL, returning_at = NULL,
       returned_at = NULL, livreur_id = NULL, locked_by = NULL, ext_status = $5, ext_status_at = now() - interval '1 hour' WHERE id = ANY($1)`,
    [ids, company, follow, out, ext],
  );
  await db.query(`DELETE FROM stock_movements WHERE order_id = ANY($1)`, [ids]);
  const top = Number((await db.query(`SELECT coalesce(max(id), 0)::int AS m FROM order_events`))[0].m);
  for (const id of ids) since.set(id, top);
  return ids;
}

/** « At the same moment », for real: each call waits inside ZR's answer until all of them have read the parcels, so
 *  every call works from the same old statuses (without it, one call would simply finish before the next starts). */
let gate: { want: number; seen: number; open: () => void; opened: Promise<void> } | null = null;
async function together(calls: (() => Promise<unknown>)[]) {
  let open!: () => void;
  const opened = new Promise<void>((r) => (open = r));
  gate = { want: calls.length, seen: 0, open, opened };
  try {
    await Promise.all(calls.map((f) => f()));
    assert.equal(gate.seen, calls.length, 'every call read ZR while the others had not written yet');
  } finally {
    gate = null;
  }
}

/** ZR's answer when Pilotix reads the parcels again: [order, key, words] */
const zrSays = (words: [number, string, string][], email: string = EMAILS.suivi) =>
  as(email, {
    courier: async (action: string, args: any) => {
      if (action !== 'track') return [];
      const g = gate;
      if (g) {
        if (++g.seen >= g.want) g.open();
        await Promise.race([g.opened, new Promise((r) => setTimeout(r, 5000))]);
      }
      const asked = new Set((args?.items ?? []).map((x: any) => Number(x.id)));
      return words.filter(([id]) => asked.has(id)).map(([id, key, status]) => ({ id, key, status, at: null }));
    },
    meta: async () => null,
    hashPassword: async (v: string) => v,
  } as any);
const sync = async (words: [number, string, string][]) => call('delivery.sync', await zrSays(words), { companyId: zr });
/** the webhook as the server passes it (its system session is the shop's admin): its key checked, then the parcel numbers
 *  picked from ZR's body (only a hint: ZR is read again) */
const hook = async (words: [number, string, string][], trackings: string[]) => {
  const ctx = await zrSays(words, EMAILS.admin);
  await call('delivery.hookAuth', ctx, { companyId: zr, key: KEY, signed: null });
  return call('delivery.hookWork', ctx, { companyId: zr, trackings, extIds: [] });
};
const trk = (id: number) => `ZR-RP-${id}`;

/** every table's row count (anything a repeat writes shows here), and the orders' own lines */
async function snapshot(ids: number[]) {
  const tables = (await db.query(`SELECT table_name FROM information_schema.tables WHERE table_schema = current_schema() AND table_type = 'BASE TABLE' ORDER BY table_name`)).map((r: any) => String(r.table_name));
  const counts: Record<string, number> = {};
  for (const t of tables) counts[t] = Number((await db.query(`SELECT count(*)::int AS n FROM "${t}"`))[0].n);
  const orders = await db.query(
    `SELECT id, follow_status, sub_status, ext_status, shipped_at, taken_at, delivered_at, returning_at, returned_at, delivery_attempts, cashed
       FROM orders WHERE id = ANY($1) ORDER BY id`,
    [ids],
  );
  const stock = await db.query(`SELECT variant_id, warehouse_id, qty FROM stock ORDER BY variant_id, warehouse_id`);
  return { counts, orders: JSON.stringify(orders), stock: JSON.stringify(stock) };
}
const moves = async (id: number, to: string) =>
  Number((await db.query(`SELECT count(*)::int AS n FROM order_events WHERE order_id = $1 AND id > $3 AND kind = 'follow_status' AND to_value = $2`, [id, to, since.get(id) ?? 0]))[0].n);
const stockOut = async (id: number) => (await db.query(`SELECT reason, sum(delta)::int AS d, count(*)::int AS n FROM stock_movements WHERE order_id = $1 GROUP BY reason ORDER BY reason`, [id])).map((r: any) => `${r.reason}:${r.d}:${r.n}`);
const pieces = async (id: number) =>
  Number((await db.query(`SELECT coalesce(sum(i.qty), 0)::int AS q FROM order_items i JOIN products p ON p.id = i.product_id WHERE i.order_id = $1 AND i.variant_id IS NOT NULL AND NOT p.is_service`, [id]))[0].q);

function sameAs(a: Awaited<ReturnType<typeof snapshot>>, b: Awaited<ReturnType<typeof snapshot>>, what: string) {
  const diff = Object.keys({ ...a.counts, ...b.counts }).filter((t) => a.counts[t] !== b.counts[t]).map((t) => `${t}: ${a.counts[t]} → ${b.counts[t]}`);
  assert.deepEqual(diff, [], `${what}: no table gains or loses a row`);
  assert.equal(b.orders, a.orders, `${what}: the orders are unchanged`);
  assert.equal(b.stock, a.stock, `${what}: the stock is unchanged`);
}

test('the sync reads the same status twice: one move, one history line, nothing more the second time', async () => {
  const [a, b] = await parcels(2, 'out_for_delivery', 'Sortie en livraison');
  const says: [number, string, string][] = [
    [a, 'livre', 'Livré'],
    [b, 'retourne', 'Retourné'],
  ];
  await sync(says);
  assert.equal((await db.query('SELECT follow_status FROM orders WHERE id = $1', [a]))[0].follow_status, 'delivered');
  assert.equal((await db.query('SELECT follow_status FROM orders WHERE id = $1', [b]))[0].follow_status, 'returning');
  assert.equal(await moves(a, 'delivered'), 1);
  assert.equal(await moves(b, 'returning'), 1);
  const s1 = await snapshot([a, b]);
  await sync(says);
  await sync(says);
  sameAs(s1, await snapshot([a, b]), 'the same status read again');
});

test('the webhook called twice, then twice at the same moment: the parcel leaves the stock once and is delivered once', async () => {
  const [a] = await parcels(1, 'prepared', 'Prêt à expédier');
  const q = await pieces(a);
  assert.ok(q > 0);
  const says: [number, string, string][] = [[a, 'livre', 'Livré']];
  // two calls at the same moment for the same change
  await together([() => hook(says, [trk(a)]), () => hook(says, [trk(a)])]);
  assert.equal((await db.query('SELECT follow_status FROM orders WHERE id = $1', [a]))[0].follow_status, 'delivered');
  assert.equal(await moves(a, 'delivered'), 1, 'one history line');
  assert.deepEqual(await stockOut(a), [`shipped:${-q}:${(await db.query(`SELECT count(*)::int AS n FROM order_items i JOIN products p ON p.id = i.product_id WHERE i.order_id = $1 AND i.variant_id IS NOT NULL AND NOT p.is_service`, [a]))[0].n}`], 'its pieces left the stock once');
  const s1 = await snapshot([a]);
  // the same call again, one after the other
  await hook(says, [trk(a)]);
  await hook(says, [trk(a)]);
  sameAs(s1, await snapshot([a]), 'the webhook repeated');
});

test('two syncs at the same moment on parcels on their way: each moves once', async () => {
  const [a, b, c] = await parcels(3, 'out_for_delivery', 'Sortie en livraison');
  const says: [number, string, string][] = [
    [a, 'livre', 'Livré'],
    [b, 'sortie_en_livraison', 'Sortie en livraison · Ne répond pas 2'],
    [c, 'echec_livraison', 'Echec livraison'],
  ];
  await together([() => sync(says), () => sync(says), () => hook(says, [trk(a), trk(b), trk(c)])]);
  assert.equal(await moves(a, 'delivered'), 1);
  assert.equal(await moves(b, 'alert'), 1);
  for (const id of [a, b, c]) assert.equal(Number((await db.query(`SELECT count(*)::int AS n FROM order_events WHERE order_id = $1 AND id > $2 AND kind = 'follow_status'`, [id, since.get(id) ?? 0]))[0].n), 1, 'one status line per parcel');
  const s1 = await snapshot([a, b, c]);
  await together([() => sync(says), () => hook(says, [trk(a), trk(b), trk(c)])]);
  sameAs(s1, await snapshot([a, b, c]), 'the same statuses read again at the same moment');
});

test('an old webhook arriving after a newer one: ZR is read again, so the newest status stays and nothing is redone', async () => {
  const [a] = await parcels(1, 'out_for_delivery', 'Sortie en livraison');
  // the « Livré » call arrives first; ZR says Livré
  const now: [number, string, string][] = [[a, 'livre', 'Livré']];
  await hook(now, [trk(a)]);
  assert.equal((await db.query('SELECT follow_status FROM orders WHERE id = $1', [a]))[0].follow_status, 'delivered');
  const s1 = await snapshot([a]);
  // the older « Sortie en livraison » call arrives late: its body only names the parcel, ZR still says Livré
  await hook(now, [trk(a)]);
  sameAs(s1, await snapshot([a]), 'an old call arriving late');
  assert.equal(await moves(a, 'delivered'), 1);
  assert.equal(await moves(a, 'out_for_delivery'), 0, 'never put back on the road by an old call');
});

test('a correction from ZR (Livré → Retourné) sent twice, at the same moment: one move, one correction line', async () => {
  const [a] = await parcels(1, 'out_for_delivery', 'Sortie en livraison');
  await hook([[a, 'livre', 'Livré']], [trk(a)]);
  assert.equal((await db.query('SELECT follow_status FROM orders WHERE id = $1', [a]))[0].follow_status, 'delivered');
  const back: [number, string, string][] = [[a, 'retourne', 'Retourné']];
  await together([() => hook(back, [trk(a)]), () => hook(back, [trk(a)])]);
  assert.equal((await db.query('SELECT follow_status FROM orders WHERE id = $1', [a]))[0].follow_status, 'returning');
  assert.equal(await moves(a, 'returning'), 1);
  const fixes = Number((await db.query(`SELECT count(*)::int AS n FROM order_events WHERE order_id = $1 AND id > $2 AND data ? 'courierFix'`, [a, since.get(a) ?? 0]))[0].n);
  assert.equal(fixes, 1, 'one « Correction de ZR » line');
  const s1 = await snapshot([a]);
  await hook(back, [trk(a)]);
  sameAs(s1, await snapshot([a]), 'the correction repeated');
});

test('ZR takes a parcel before the depot scan, said by two calls at the same moment: one note, the parcel stays « En dispatch »', async () => {
  const [a] = await parcels(1, 'prepared', 'Prêt à expédier');
  const says: [number, string, string][] = [[a, 'sortie_en_livraison', 'Sortie en livraison']];
  await together([() => hook(says, [trk(a)]), () => hook(says, [trk(a)])]);
  const o = (await db.query('SELECT follow_status, sub_status, shipped_at FROM orders WHERE id = $1', [a]))[0];
  assert.equal(o.follow_status, 'prepared', 'it waits for the depot scan');
  assert.equal(o.shipped_at, null, 'its stock is still in the depot');
  const notes = Number((await db.query(`SELECT count(*)::int AS n FROM order_events WHERE order_id = $1 AND id > $2 AND data ? 'taken'`, [a, since.get(a) ?? 0]))[0].n);
  assert.equal(notes, 1, 'one « a pris le colis avant le scan » line');
  const s1 = await snapshot([a]);
  await together([() => hook(says, [trk(a)]), () => sync(says)]);
  sameAs(s1, await snapshot([a]), 'the same word read again');
});

test('a company that does not number its tries (Yalidine): the same failed try read by two calls at once is counted once', async () => {
  const yal = Number((await db.query(`SELECT id FROM delivery_companies WHERE kind = 'yalidine' ORDER BY id LIMIT 1`))[0].id);
  const [a] = await parcels(1, 'out_for_delivery', 'Sorti en livraison', yal);
  const says: [number, string, string][] = [[a, 'Tentative échouée', 'Tentative échouée']];
  const read = async () => call('delivery.sync', await zrSays(says), { companyId: yal });
  await together([read, read]);
  const tries = (await db.query(`SELECT data->>'courierTry' AS n FROM order_events WHERE order_id = $1 AND id > $2 AND data ? 'courierTry' ORDER BY id`, [a, since.get(a) ?? 0])).map((r: any) => Number(r.n));
  assert.deepEqual(tries, [1], 'one « 1re tentative ratée » line');
  assert.ok((await db.query(`SELECT count(*)::int AS n FROM order_events WHERE order_id = $1 AND id > $2 AND kind = 'follow_status'`, [a, since.get(a) ?? 0]))[0].n <= 1, 'at most one status line');
  const s1 = await snapshot([a]);
  await together([read, read]);
  sameAs(s1, await snapshot([a]), 'the same try read again');
});
