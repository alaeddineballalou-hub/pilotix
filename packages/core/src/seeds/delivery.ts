import { FOLLOW_ON_ROAD, SQL_FOLLOW_TO_PREPARE } from '@pilotix/shared';
import { fakeTracking, word, zrWeighs } from '../couriers/demo';
import { WILAYAS } from '@pilotix/shared';
import type { Db } from '../db';
import { num } from '../db';
import { weightFee, ZR_WEIGHT } from '../modules/courierfees';

/** Demo couriers: NOEST + a company without API next to Yalidine / ZR, stop desks, courier statuses, livreurs' rounds. */
export async function seed(db: Db, users: Record<string, number>, now: number): Promise<void> {
  const comp = async (name: string, kind: string, cred: object, settings: object, statusMap: object = {}) =>
    num((await db.query('INSERT INTO delivery_companies (name, kind, credentials, config) VALUES ($1,$2,$3,$4) RETURNING id', [name, kind, JSON.stringify(cred), JSON.stringify({ settings, statusMap })]))[0].id);
  const noest = await comp('NOEST Express', 'noest', { demo: true }, { base_url: 'https://app.noest-dz.com', validate: true });
  await comp('Coursier Bab Ezzouar', 'manual', {}, {});
  const cs = await db.query(`SELECT id, kind FROM delivery_companies`);
  const yal = num(cs.find((c: any) => c.kind === 'yalidine')?.id);
  const zr = num(cs.find((c: any) => c.kind === 'zr')?.id);
  await db.query(`UPDATE delivery_companies SET config = $2 WHERE id = $1`, [yal, JSON.stringify({ settings: { base_url: 'https://api.yalidine.app/v1/' }, statusMap: {} })]);
  await db.query(`UPDATE delivery_companies SET config = $2, phone = '0550 00 00 00' WHERE id = $1`, [zr, JSON.stringify({ settings: { base_url: 'https://api.zrexpress.app' }, statusMap: { 'Echec livraison · Client injoignable': 'failed' } })]);

  // NOEST tariffs + stop desks for ZR and NOEST
  const fees = await db.query('SELECT wilaya_id, home, desk, return_fee FROM delivery_fees WHERE company_id = $1', [yal]);
  for (const f of fees) await db.query('INSERT INTO delivery_fees (company_id, wilaya_id, home, desk, return_fee) VALUES ($1,$2,$3,$4,$5)', [noest, f.wilaya_id, num(f.home) - 50, num(f.desk) - 50, 150]);
  // the API companies' prices were taken from their API in the night (« Tarifs » says when)
  await db.query(`UPDATE delivery_companies SET config = config || $2::jsonb WHERE id = ANY($1::bigint[])`, [[yal, zr, noest], JSON.stringify({ feesSync: { at: new Date(now - 6 * 3_600_000).toISOString(), changed: 0, error: null } })]);
  const desks: [number, string][] = [[16, 'Bab Ezzouar'], [16, 'Kouba'], [31, 'Bir El Djir'], [25, 'Constantine'], [9, 'Blida'], [19, 'Sétif']];
  for (const [k, [w, c]] of desks.entries()) {
    await db.query('INSERT INTO stopdesks (company_id, wilaya_id, commune, name, address, ext_id) VALUES ($1,$2,$3,$4,$5,$6)', [zr, w, c, `ZR ${c}`, 'Agence ZR', `zr-hub-${k + 1}`]);
    await db.query('INSERT INTO stopdesks (company_id, wilaya_id, commune, name, address, ext_id) VALUES ($1,$2,$3,$4,$5,$6)', [noest, w, c, `NOEST ${c}`, 'Station NOEST', `${String(w).padStart(2, '0')}A${k}`]);
  }
  // every wilaya has a bureau of each courier in its main town; NOEST does not serve bureaus in the far south (shown red)
  const has = new Set((await db.query('SELECT company_id, wilaya_id FROM stopdesks')).map((d: any) => `${num(d.company_id)}-${num(d.wilaya_id)}`));
  for (const [i, name] of WILAYAS.entries()) {
    const w = { id: i + 1, name };
    for (const [cid, label, addr] of [[zr, 'ZR', 'Agence ZR'], [noest, 'NOEST', 'Station NOEST'], [yal, 'Yalidine', 'Point relais Yalidine']] as const) {
      if (has.has(`${cid}-${w.id}`)) continue;
      await db.query('INSERT INTO stopdesks (company_id, wilaya_id, commune, name, address, ext_id) VALUES ($1,$2,$3,$4,$5,NULL)', [cid, w.id, w.name, `${label} ${w.name}`, addr]);
    }
  }
  await db.query('UPDATE delivery_fees SET desk = 0 WHERE company_id = $1 AND wilaya_id = ANY($2)', [noest, [1, 11, 33, 37, 49, 50, 53, 54, 56]]);
  await db.query(`UPDATE stopdesks SET ext_id = 'yal-' || id WHERE ext_id IS NULL`);

  // a few recent shipped parcels go to NOEST
  await db.query(
    `UPDATE orders SET company_id = $1, tracking = ref WHERE id IN (
       SELECT id FROM orders WHERE company_id = $2 AND follow_status = ANY($3) ORDER BY id DESC LIMIT 6)`,
    [noest, yal, FOLLOW_ON_ROAD],
  );
  // and a few delivered ones it has not paid yet: its card in Caisse, and the payment it « writes on its parcels »
  // (the browser preview makes it « à récupérer », modules/courierpay.ts)
  await db.query(
    `UPDATE orders SET company_id = $1, tracking = ref WHERE id IN (
       SELECT id FROM orders WHERE company_id = $2 AND follow_status = 'delivered' AND NOT cashed AND livreur_id IS NULL ORDER BY id DESC LIMIT 8)`,
    [noest, yal],
  );
  // a parcel sent to a courier with an API carries that courier's own number (SAV parcels, the NOEST ones above)
  const sent = await db.query(
    `SELECT o.id, o.ref, c.kind FROM orders o JOIN delivery_companies c ON c.id = o.company_id
     WHERE o.tracking = o.ref AND c.kind IN ('yalidine','zr','noest','ecotrack','custom')`,
  );
  for (const r of sent) await db.query('UPDATE orders SET tracking = $2 WHERE id = $1', [r.id, fakeTracking(r.kind, r.ref, 0)]);
  // parcels in « En dispatch » were sent to their company when assigned, so they carry its number; two still wait for it
  const disp = await db.query(
    `SELECT o.id, o.ref, c.kind FROM orders o JOIN delivery_companies c ON c.id = o.company_id
     WHERE o.follow_status = 'prepared' AND o.tracking IS NULL AND c.kind IN ('yalidine','zr','noest','ecotrack','custom') ORDER BY o.id`,
  );
  for (const r of disp.slice(2)) await db.query('UPDATE orders SET tracking = $2 WHERE id = $1', [r.id, fakeTracking(r.kind, r.ref, 0)]);
  // what each courier says about parcels with a tracking number
  const rows = await db.query(`SELECT o.id, o.follow_status, c.kind FROM orders o JOIN delivery_companies c ON c.id = o.company_id WHERE o.tracking IS NOT NULL AND o.follow_status IS NOT NULL`);
  for (const r of rows) {
    const s = r.follow_status === 'returned' ? 'returning' : r.follow_status === 'exchanged' ? 'delivered' : r.follow_status;
    await db.query('UPDATE orders SET ext_status = $2, ext_status_at = updated_at WHERE id = $1', [r.id, word(r.kind, s)]);
  }
  // the company has every parcel whose word comes after « handed over » (they left Dépôt › Dispatchées a few hours after
  // the scan); ZR's newest ones still wait for it (seeds/zr)
  await db.query(
    `UPDATE orders o SET taken_at = LEAST(COALESCE(o.shipped_at, o.updated_at) + interval '3 hours', $1::timestamptz) FROM delivery_companies c
     WHERE c.id = o.company_id AND c.kind IN ('yalidine','zr','noest','ecotrack','custom') AND o.tracking IS NOT NULL AND o.shipped_at IS NOT NULL
       AND o.follow_status IN ('shipped','out_for_delivery','failed','alert','in_exchange','delivered','returning','returned','exchanged','lost')`,
    [new Date(now).toISOString()],
  );

  // livreurs: where their round ends; Lamine has parcels to pick up at the depot and some out today
  if (users.livreur3) await db.query('INSERT INTO livreur_routes (profile_id, end_wilaya_id, end_commune) VALUES ($1, 16, $2), ($3, 16, $4), ($5, 31, $6)', [users.livreur, 'Bab Ezzouar', users.livreur2, 'Kouba', users.livreur3, 'Oran']);
  else await db.query('INSERT INTO livreur_routes (profile_id, end_wilaya_id, end_commune) VALUES ($1, 16, $2), ($3, 16, $4)', [users.livreur, 'Bab Ezzouar', users.livreur2, 'Kouba']);
  const own = num((await db.query(`SELECT id FROM delivery_companies WHERE kind = 'own' LIMIT 1`))[0]?.id);
  const pick = await db.query(`SELECT id FROM orders WHERE follow_status IN (${SQL_FOLLOW_TO_PREPARE}) AND wilaya_id = 16 AND livreur_id IS NULL ORDER BY id DESC LIMIT 3`);
  // (own livreurs keep the Pilotix number: a company's number from above goes)
  if (pick.length) await db.query('UPDATE orders SET company_id = $1, livreur_id = $2, tracking = NULL, ext_status = NULL WHERE id = ANY($3)', [own, users.livreur, pick.map((r: any) => num(r.id))]);
  const out = await db.query(`SELECT id FROM orders WHERE follow_status = 'out_for_delivery' AND livreur_id = $1`, [users.livreur]);
  if (out.length < 4) {
    const more = await db.query(`SELECT id FROM orders WHERE follow_status = 'out_for_delivery' AND wilaya_id IN (16, 9, 35, 42) AND livreur_id IS NULL ORDER BY id DESC LIMIT $1`, [4 - out.length]);
    if (more.length) await db.query('UPDATE orders SET company_id = $1, livreur_id = $2, tracking = NULL, ext_status = NULL WHERE id = ANY($3)', [own, users.livreur, more.map((r: any) => num(r.id))]);
  }
  const today = await db.query(`SELECT id FROM orders WHERE follow_status = 'delivered' AND livreur_id = $1 ORDER BY delivered_at DESC LIMIT 1`, [users.livreur]);
  if (today.length) await db.query(`UPDATE orders SET delivered_at = $2, cashed = false, cashed_at = NULL WHERE id = $1`, [today[0].id, new Date(now - 2 * 3_600_000).toISOString()]);
  await db.query(`UPDATE orders SET delivery_note = 'Appeler avant de venir, 2e étage' WHERE id = (SELECT id FROM orders WHERE livreur_id = $1 AND follow_status = 'out_for_delivery' ORDER BY id LIMIT 1)`, [users.livreur]);
}

/**
 * ZR's own fees for its parcels (its API): its prices, the weight it counted (the products' real one) and its weight
 * fee, 50 DA a kg above 5 kg — exact for the parcels whose money came in. Run once ZR's parcels and the caisse are made.
 */
export async function seedZrFees(db: Db, now: number): Promise<void> {
  const zr = num((await db.query(`SELECT id FROM delivery_companies WHERE kind = 'zr' ORDER BY id LIMIT 1`))[0]?.id);
  if (!zr) return;
  const zrParcels = await db.query(
    `SELECT o.id, o.is_stopdesk, o.cashed, f.home, f.desk, f.return_fee,
       (SELECT coalesce(sum(p.weight_kg * i.qty), 0) FROM order_items i JOIN products p ON p.id = i.product_id WHERE i.order_id = o.id) AS kg
     FROM orders o LEFT JOIN delivery_fees f ON f.company_id = o.company_id AND f.wilaya_id = o.wilaya_id
     WHERE o.company_id = $1 AND o.tracking IS NOT NULL`,
    [zr],
  );
  const at = new Date(now - 3 * 3_600_000).toISOString();
  for (const p of zrParcels) {
    if (p.home === null) continue;
    // ZR weighs in whole kilos; one heavy parcel in three it finds 2 kg heavier than what was declared
    const kg = zrWeighs(num(p.id), p.kg);
    const fee = weightFee(kg, ZR_WEIGHT);
    const delivery = num(p.is_stopdesk ? p.desk : p.home);
    const fees = { delivery, ret: num(p.return_fee), kg, weight: p.cashed ? fee : null, est: fee, estRet: fee, at, src: p.cashed ? 'pay' : 'track' };
    await db.query('UPDATE orders SET courier_fees = $2, delivery_cost = $3 WHERE id = $1', [p.id, JSON.stringify(fees), delivery + fee]);
  }
}
