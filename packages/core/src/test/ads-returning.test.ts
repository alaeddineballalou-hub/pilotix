// Marketing › Publicité: a parcel on its way back (« Retour en cours ») is a return — never « en route » nor
// « En cours » —, and its return fee counts once it is back (the owner, 12 Dec 2026: « whe retourner count as en cour
// ??? », then « yes » to counting it in « Retour » everywhere: the table, its card, the phone).
import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { call, Ctx, Db } from '../index';
import { moneyOf, moneyRows } from '../modules/ads';
import { EMAILS, setup } from './harness';

let db: Db;
let as: (email: string) => Promise<Ctx>;
before(async () => {
  ({ db, as } = await setup(40));
});

test('« Retour en cours » is a return: in « Retour », not « en route », its fee once back, the same in the card', async () => {
  const pid = Number((await db.query('SELECT id FROM products ORDER BY id LIMIT 1'))[0].id);
  // 3 confirmed orders of one video (a 300 DA return fee each): one on its way back, one back, one on the road
  const ids = (await db.query('SELECT id FROM orders ORDER BY id LIMIT 3')).map((r: any) => Number(r.id));
  await db.query(
    `UPDATE orders SET conf_status = 'confirmed', utm = jsonb_build_object('ad_id', 'back-ad'), created_at = '2026-12-01T10:00:00Z',
       courier_fees = jsonb_build_object('ret', 300) WHERE id = ANY($1)`,
    [ids],
  );
  await db.query(`UPDATE orders SET follow_status = 'returning' WHERE id = $1`, [ids[0]]);
  await db.query(`UPDATE orders SET follow_status = 'returned' WHERE id = $1`, [ids[1]]);
  await db.query(`UPDATE orders SET follow_status = 'shipped' WHERE id = $1`, [ids[2]]);
  // (no earlier reason on them)
  await db.query(`DELETE FROM order_events WHERE kind = 'conf_status' AND order_id = ANY($1)`, [ids]);

  // the table: 3 confirmed = 0 delivered + 1 « En cours » + 2 « Retour »; « en route »: only the shipped one; the fee:
  // only the one already back
  const m = await moneyOf(db, await moneyRows(db, `o.utm->>'ad_id' = $1`, ['back-ad']), 0);
  assert.deepEqual({ c: m.c, d: m.d, run: m.run, r: m.r, enRoute: m.enRoute, ret: m.ret }, { c: 3, d: 0, run: 1, r: 2, enRoute: 1, ret: 300 });

  // its card says the same: 2 returns, 300 DA of fees, 1 on its way back (its fee comes when it is back)
  const owner = await as(EMAILS.vendeur);
  const card: any = await call('ads.productOrders', owner, { productId: pid, adId: 'back-ad', from: '2026-12-01', to: '2026-12-02', accountId: 'all', kind: 'returns' });
  assert.equal(card.total, 2);
  assert.deepEqual(card.facts.slice(0, 2), [
    { k: 'returns', count: 2, money: 300 },
    { k: 'coming', count: 1 },
  ]);
  const fee = new Map(card.rows.map((r: any) => [Number(r.id), r.money]));
  assert.deepEqual([fee.get(ids[0]), fee.get(ids[1])], [0, 300]);
  // and « En cours » keeps only the one still on the road
  const run: any = await call('ads.productOrders', owner, { productId: pid, adId: 'back-ad', from: '2026-12-01', to: '2026-12-02', accountId: 'all', kind: 'run' });
  assert.deepEqual(run.rows.map((r: any) => Number(r.id)), [ids[2]]);
});
