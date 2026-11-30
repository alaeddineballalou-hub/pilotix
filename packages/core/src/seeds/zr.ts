// Demo: ZR Express services used from Pilotix — pickup bags of the last days (processed by ZR), today's bag being
// processed, and today's last parcels still waiting for a bag.
import { fakeTracking } from '../couriers/demo';
import type { Db } from '../db';
import { num } from '../db';
import { SQL_FOLLOW_DELIVERED, SQL_FOLLOW_TO_PREPARE } from '@pilotix/shared';

export async function seed(db: Db, users: Record<string, number>, now: number): Promise<void> {
  const zr = num((await db.query(`SELECT id FROM delivery_companies WHERE kind = 'zr' ORDER BY id LIMIT 1`))[0]?.id);
  if (!zr) return;
  const shipped = await db.query(
    `SELECT id, shipped_at FROM orders WHERE company_id = $1 AND follow_status = 'shipped' AND tracking IS NOT NULL AND shipped_at IS NOT NULL ORDER BY shipped_at DESC`,
    [zr],
  );
  if (shipped.length < 6) return;
  const waiting = shipped.slice(0, 4); // handed over just now: no bag yet
  const today = shipped.slice(4, 9); // today's bag, ZR is processing it
  const older = shipped.slice(9);
  // one handed over more than a day ago that ZR never took (no bag either: it is optional): orange in Dispatchées
  // (older is newest first: the first one past 26 h)
  const late = older.find((r: any) => now - new Date(r.shipped_at).getTime() >= 26 * 3_600_000);
  if (late) older.splice(older.indexOf(late), 1);
  // still at the depot side for ZR: « Prêt à expédier » — in Dispatchées until ZR has them (the newest, the ones of today's
  // bag ZR has not processed yet, the late one); the others left it when ZR took them (seeds/delivery)
  const notTaken = [...waiting, ...today.slice(0, Math.min(2, today.length)), ...(late ? [late] : [])];
  await db.query(`UPDATE orders SET ext_status = 'Pret a expedier', taken_at = NULL WHERE id = ANY($1)`, [notTaken.map((r: any) => num(r.id))]);
  let n = 0;
  const bag = async (rows: any[], createdAt: number, unprocessed: number, state: string) => {
    n++;
    const id = num(
      (
        await db.query(
          `INSERT INTO pickup_bags (company_id, ext_id, tracking, state, parcels, unprocessed, created_by, created_at, synced_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$8) RETURNING id`,
          [zr, `demo-bag-${n}`, `SAC-${String(160000 + n * 4111).slice(-6)}`, state, rows.length, unprocessed, users.depot ?? null, new Date(createdAt).toISOString()],
        )
      )[0].id,
    );
    for (const r of rows) await db.query('INSERT INTO pickup_bag_parcels (bag_id, order_id, added_at) VALUES ($1,$2,$3)', [id, num(r.id), new Date(createdAt).toISOString()]);
  };
  // older parcels: one bag per day, all processed
  const byDay = new Map<string, any[]>();
  for (const r of older) {
    const d = new Date(r.shipped_at).toISOString().slice(0, 10);
    byDay.set(d, [...(byDay.get(d) ?? []), r]);
  }
  for (const rows of [...byDay.values()].slice(0, 4).reverse()) {
    const last = Math.max(...rows.map((r: any) => Date.parse(new Date(r.shipped_at).toISOString())));
    await bag(rows, last + 20 * 60_000, 0, 'Traité');
  }
  if (today.length) await bag(today, now - 40 * 60_000, Math.min(2, today.length), 'En cours de traitement');

  // an SAV exchange waiting to leave whose original parcel ZR delivered: sent to ZR, it becomes ZR's own exchange
  const x = (await db.query(`SELECT id, original_order_id FROM orders WHERE is_exchange AND original_order_id IS NOT NULL AND tracking IS NULL AND follow_status IN (${SQL_FOLLOW_TO_PREPARE}) ORDER BY id LIMIT 1`))[0];
  if (x) {
    const o = (await db.query(`SELECT ref FROM orders WHERE id = $1 AND follow_status IN ('delivered','exchanged','in_exchange')`, [x.original_order_id]))[0];
    if (o) {
      await db.query(`UPDATE orders SET company_id = $2, tracking = $3, ext_status = 'Livré' WHERE id = $1`, [x.original_order_id, zr, fakeTracking('zr', o.ref, 0)]);
      await db.query(`UPDATE orders SET company_id = $2 WHERE id = $1`, [x.id, zr]);
    }
  }

  // an SAV exchange already with ZR, out for delivery: ZR brings the new product and takes the old one back in its
  // return parcel (which leaves once the new one is delivered)
  const ex = (await db.query(`SELECT id, ref, original_order_id, shipped_at FROM orders WHERE is_exchange AND original_order_id IS NOT NULL AND follow_status = 'shipped' AND tracking IS NOT NULL ORDER BY id LIMIT 1`))[0];
  const orig = ex ? (await db.query(`SELECT id, ref FROM orders WHERE id = $1 AND follow_status IN (${SQL_FOLLOW_DELIVERED})`, [ex.original_order_id]))[0] : null;
  if (ex && orig) {
    const at = (h: number) => new Date(now - h * 3_600_000).toISOString();
    await db.query(`UPDATE orders SET company_id = $2, tracking = $3, ext_status = 'Livré' WHERE id = $1`, [orig.id, zr, fakeTracking('zr', orig.ref, 0)]);
    await db.query(`UPDATE orders SET company_id = $2, tracking = $3, follow_status = 'out_for_delivery', ext_status = 'En livraison', ext_status_at = $4, updated_at = $4 WHERE id = $1`, [ex.id, zr, fakeTracking('zr', ex.ref, 0), at(3)]);
    await db.query(`INSERT INTO order_events (order_id, at, user_id, kind, from_value, to_value, note) VALUES ($1,$2,NULL,'follow_status','shipped','out_for_delivery',NULL)`, [ex.id, at(3)]);
    await db.query(`INSERT INTO parcel_returns (order_id, company_id, tracking, ext_id) VALUES ($1,$2,$3,$4) ON CONFLICT (order_id) DO NOTHING`, [ex.id, zr, fakeTracking('zr', ex.ref, 1), `demo-return-${ex.id}`]);
    if (users.suivi) await db.query(`UPDATE orders SET follow_agent_id = $2 WHERE id = $1`, [ex.id, users.suivi]);
  }

  // Several fake ZR API complaints: new, in progress, and answered (demo only).
  // They exercise the same Suivi screens as an actual courier API, without any network traffic.
  const claims = await db.query(`SELECT c.id FROM claims c JOIN delivery_companies d ON d.id = c.company_id
    WHERE d.kind = 'zr' AND c.status <> 'resolved' AND c.livreur_id IS NULL ORDER BY c.id LIMIT ${users.suivi2 ? 6 : 1}`);
  for (const [k, cl] of claims.entries()) {
    const status = users.suivi2 ? (k % 3 === 0 ? 'Nouvelle' : k % 3 === 1 ? 'En cours de traitement' : 'Réponse apportée') : 'En cours de traitement';
    const answer = !users.suivi2 || k % 3 === 2 ? 'Le livreur repasse demain matin ; le client a été prévenu par SMS.' : null;
    await db.query(`UPDATE claims SET channel = 'api', ext_id = $2, ext_ref = $3, ext_status = $4,
      ext_answer = $5, ext_synced_at = $6 WHERE id = $1`, [cl.id, `demo-claim-${num(cl.id)}`, `RC-${48210 + num(cl.id)}`, status, answer, new Date(now - (k + 1) * 3_600_000).toISOString()]);
  }

}
