// Suivi › Swap of a confirmation agency (the owner, 1 Dec 2026: « add swap in all users' views where they can swap »):
// its « Tous les vendeurs » lists every seller's parcels to swap; « Continuer dans ZR » then the Pilotix bubble on ZR's
// « Swaps » page finds the parcel in the seller that has it, and reads it again there — the swap made in ZR goes on its
// new order in the agent's name (paid to him). Never another seller's order, never one of the seller's own team.
import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { DEMO_PASSWORD } from '@pilotix/shared';
import { call, Ctx, loadShops, login, migrate, pgliteTenancy, platformSettings, seedDemo, seedDemoPartners, shopCtx, shopStatus, Tenancy } from '../index';

let t: Tenancy;
let agencyId: number;
let agencySchema: string;
let storeId: number;

async function as(schema: string, email: string, extra: Partial<Ctx> = {}): Promise<Ctx> {
  const s = (await loadShops(t)).find((x) => x.schema === schema)!;
  const db = t.shop(schema);
  const st = shopStatus(s, Date.now(), (await platformSettings(t)).trial.graceDays);
  return { db, session: await login(db, email, DEMO_PASSWORD), now: () => Date.now(), emit: () => {}, t, shop: shopCtx(s, st), ...extra };
}

/** Ali closed the alert as the customer asked on a call: its alert, his call, then « Annuler » (the owner, 3 Dec 2026: only
 *  then a parcel can be swapped — ZR's « Commande annulée » alone keeps it an alert, to call) */
async function closedOnCall(db: any, id: number, by: number) {
  await db.query(`UPDATE orders SET follow_status = 'returning' WHERE id = $1`, [id]);
  await db.query(
    `INSERT INTO order_events (order_id, user_id, kind, from_value, to_value, note, at) VALUES
       ($1, NULL, 'follow_status', 'out_for_delivery', 'alert', 'ZR : Sortie en livraison · Commande annulée', now() - interval '2 hours'),
       ($1, $2, 'call', NULL, NULL, NULL, now() - interval '1 hour'),
       ($1, $2, 'follow_status', 'alert', 'returning', 'Le client annule lui-même (suivi)', now() - interval '30 minutes')`,
    [id, by],
  );
}

before(async () => {
  const { PGlite } = await import('@electric-sql/pglite');
  t = pgliteTenancy(new PGlite() as any);
  await migrate(t.shop('public'), (sql) => t.exec('public', sql));
  await seedDemo(t.shop('public'), { orders: 300 });
  agencyId = (await seedDemoPartners(t)).agencyId;
  const shops = await loadShops(t);
  agencySchema = shops.find((s) => s.id === agencyId)!.schema;
  storeId = shops.find((s) => s.schema === 'public')!.id;
});

test('an agency’s « Tous les vendeurs »: its Swap list, the bubble finds the parcel in its seller and reads it again there', async () => {
  const db = t.shop('public');
  const ali = await as(agencySchema, 'ali.agence@demo.pilotix.dz');
  const aliKey = Number(ali.session.profile.id);
  const aliHere = Number((await db.query('SELECT id FROM profiles WHERE agency_id = $1 AND agency_profile_id = $2', [agencyId, aliKey]))[0].id);
  const zr = Number((await db.query(`SELECT id FROM delivery_companies WHERE kind = 'zr' ORDER BY id LIMIT 1`))[0].id);
  // one of the agency's parcels, given to Ali: ZR says the customer cancelled, still at its destination
  const [mine, notOurs] = (
    await db.query(`SELECT id FROM orders WHERE shipped_at IS NOT NULL AND tracking IS NOT NULL AND NOT is_exchange AND follow_status IN ('shipped', 'out_for_delivery', 'failed') ORDER BY id LIMIT 2`)
  ).map((r: any) => Number(r.id));
  await db.query(
    `UPDATE orders SET company_id = $2, follow_status = 'alert', sub_status = NULL, ext_status = 'Sortie en livraison · Commande annulée', tracking = '16-AGSWAP1-ZR', ext_id = 'zr-ag-1',
       follow_agency_id = $3, follow_agent_id = $4 WHERE id = $1`,
    [mine, zr, agencyId, aliHere],
  );
  await closedOnCall(db, mine, aliHere);
  // the seller's own team's parcel (no agency): never the agency's
  await db.query(
    `UPDATE orders SET company_id = $2, follow_status = 'alert', sub_status = NULL, ext_status = 'Sortie en livraison · Commande annulée', tracking = '16-AGSWAP2-ZR', ext_id = 'zr-ag-2',
       follow_agency_id = NULL, conf_agency_id = NULL WHERE id = $1`,
    [notOurs, zr],
  );
  const all = { ...ali, seller: 'all' as const };
  const l: any = await call('suivi.list', all, { tab: 'swap', pageSize: 500 });
  assert.ok(l.rows.some((r: any) => r.id === mine && r.seller?.id === storeId), 'in its Swap, with its seller');
  assert.ok(!l.rows.some((r: any) => r.seller?.id === storeId && r.id === notOurs), 'never the seller’s own team’s');
  // « Continuer dans ZR »: the bubble asks by the tracking number, from « Tous les vendeurs »
  const c: any = await call('suivi.zrSwapCard', all, { tracking: '16-AGSWAP1-ZR' });
  assert.deepEqual([c.found, c.allowed, c.parcel.id, c.seller.id], [true, true, mine, storeId]);
  assert.deepEqual(await call('suivi.zrSwapCard', all, { tracking: '16-AGSWAP2-ZR' }), { found: false }, 'not one of the agency’s parcels');
  // its « Relire » / the swap made in ZR: read again in that seller, in Ali's name — one of the agency's parcels only
  const one = { ...ali, seller: storeId };
  assert.deepEqual(await call('delivery.syncOne', one, { orderId: mine }), { changed: 0, swaps: [] });
  await assert.rejects(call('delivery.syncOne', one, { orderId: notOurs }));
  // never over every seller at once (an order id is each seller's own)
  await assert.rejects(call('delivery.syncOne', all, { orderId: mine }), /Choisissez un vendeur/);
});

test('an agency’s « Tous les vendeurs »: each line of ZR’s « Swaps » list found in its seller (the Pilotix mark on the line)', async () => {
  const db = t.shop('public');
  const ali = await as(agencySchema, 'ali.agence@demo.pilotix.dz');
  const aliHere = Number((await db.query('SELECT id FROM profiles WHERE agency_id = $1 AND agency_profile_id = $2', [agencyId, Number(ali.session.profile.id)]))[0].id);
  const zr = Number((await db.query(`SELECT id FROM delivery_companies WHERE kind = 'zr' ORDER BY id LIMIT 1`))[0].id);
  const [mine, notOurs] = (
    await db.query(
      `SELECT id FROM orders WHERE shipped_at IS NOT NULL AND tracking IS NOT NULL AND NOT is_exchange AND follow_status IN ('shipped', 'out_for_delivery', 'failed')
         AND tracking NOT IN ('16-AGSWAP1-ZR', '16-AGSWAP2-ZR') ORDER BY id LIMIT 2`,
    )
  ).map((r: any) => Number(r.id));
  await db.query(
    `UPDATE orders SET company_id = $2, follow_status = 'alert', sub_status = NULL, ext_status = 'Sortie en livraison · Commande annulée', tracking = '16-AGROWS1-ZR', ext_id = 'zr-agr-1',
       follow_agency_id = $3, follow_agent_id = $4 WHERE id = $1`,
    [mine, zr, agencyId, aliHere],
  );
  await closedOnCall(db, mine, aliHere);
  await db.query(
    `UPDATE orders SET company_id = $2, follow_status = 'alert', sub_status = NULL, ext_status = 'Sortie en livraison · Commande annulée', tracking = '16-AGROWS2-ZR', ext_id = 'zr-agr-2',
       follow_agency_id = NULL, conf_agency_id = NULL WHERE id = $1`,
    [notOurs, zr],
  );
  const r: any = await call('suivi.zrSwapRows', { ...ali, seller: 'all' as const }, { trackings: ['16-AGROWS1-ZR', '16-AGROWS2-ZR'] });
  const by = new Map((r.rows as any[]).map((x) => [x.t, x]));
  assert.deepEqual([by.get('16-AGROWS1-ZR').found, by.get('16-AGROWS1-ZR').id, by.get('16-AGROWS1-ZR').allowed, by.get('16-AGROWS1-ZR').seller.id], [true, mine, true, storeId]);
  assert.deepEqual(by.get('16-AGROWS2-ZR'), { t: '16-AGROWS2-ZR', found: false }, 'never the seller’s own team’s parcel');
});
