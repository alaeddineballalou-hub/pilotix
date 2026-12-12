// Marketing › Publicité › a product's videos (the owner, 9 Dec 2026, choice 1 with the ad set and campaign): each ad of
// the product, where it runs and its 4 rates — Hook, Hold, LPV, Conversion (Pilotix's own orders ÷ pages opened).
import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { call, Ctx, Db } from '../index';
import { EMAILS, setup } from './harness';

let db: Db;
let as: (email: string) => Promise<Ctx>;
before(async () => {
  ({ db, as } = await setup(60));
});

test('a product’s videos: its ads only, with campaign, ad set and the 4 rates', async () => {
  const pid = Number((await db.query('SELECT id FROM products ORDER BY id LIMIT 1'))[0].id);
  const other = Number((await db.query('SELECT id FROM products ORDER BY id OFFSET 1 LIMIT 1'))[0].id);
  await db.query(`INSERT INTO adsets (id, name, campaign, product_ids, status) VALUES ('t-set', 'Algérie 25-45', 'TEST · Lit', $1, 'ACTIVE')`, [[pid]]);
  await db.query(
    `INSERT INTO ads (id, adset_id, name, status, is_video, link_product_id) VALUES
       ('t-ad1', 't-set', 'Vidéo maman', 'ACTIVE', true, $1), ('t-ad2', 't-set', 'Autre produit', 'ACTIVE', true, $2), ('t-ad3', 't-set', 'Page inconnue', 'ACTIVE', true, NULL)`,
    [pid, other],
  );
  // 1 000 impressions seen by 600 people, 300 views of 3 s, 60 full views, 100 clicks, 70 pages opened
  await db.query(`INSERT INTO ad_daily (day, ad_id, adset_id, spend_cents, impressions, reach, clicks, lpv, video_3s, thruplays) VALUES ('2026-12-01', 't-ad1', 't-set', 1000, 1000, 600, 100, 70, 300, 60)`);
  // 7 orders came from that ad (one of them a duplicate, never counted)
  const ids = (await db.query('SELECT id FROM orders ORDER BY id LIMIT 7')).map((r: any) => Number(r.id));
  await db.query(`UPDATE orders SET utm = jsonb_build_object('ad_id', 't-ad1'), created_at = '2026-12-01T10:00:00Z', conf_status = 'new' WHERE id = ANY($1)`, [ids]);
  await db.query(`UPDATE orders SET conf_status = 'duplicate' WHERE id = $1`, [ids[0]]);
  // and one was a fake
  await db.query(`UPDATE orders SET conf_status = 'fake' WHERE id = $1`, [ids[1]]);
  // one confirmed, one cancelled by a real client: taux conf. 1 ÷ 2 (the 3 others are still to call)
  await db.query(`UPDATE orders SET conf_status = 'confirmed' WHERE id = $1`, [ids[2]]);
  await db.query(`UPDATE orders SET conf_status = 'cancelled' WHERE id = $1`, [ids[3]]);
  // (no earlier reason on them: a cancel with no note is a real client's no)
  await db.query(`DELETE FROM order_events WHERE kind = 'conf_status' AND order_id = ANY($1)`, [ids]);
  // a dinar ad account's ad on the same product: 2 500 DA spent, the month's dollar at 250 DA
  await db.query(`INSERT INTO fx_rates (ym, rate) VALUES ('2026-12', 250) ON CONFLICT (ym) DO UPDATE SET rate = 250`);
  await db.query(`INSERT INTO adsets (id, name, campaign, product_ids, status, currency) VALUES ('dz-set', 'Compte DZ', 'TEST · DZ', $1, 'ACTIVE', 'DZD')`, [[pid]]);
  await db.query(`INSERT INTO ads (id, adset_id, name, status, is_video, link_product_id) VALUES ('dz-ad1', 'dz-set', 'Vidéo DZ', 'ACTIVE', true, $1)`, [pid]);
  await db.query(`INSERT INTO ad_daily (day, ad_id, adset_id, spend_cents, impressions, reach, clicks, lpv, video_3s, thruplays) VALUES ('2026-12-01', 'dz-ad1', 'dz-set', 250000, 100, 80, 10, 8, 30, 10)`);
  const owner = await as(EMAILS.vendeur);
  const r: any = await call('ads.productAds', owner, { productId: pid, from: '2026-12-01', to: '2026-12-02', accountId: 'all' });
  // (the demo data has its own ads on this product too: only this test's three ads are looked at)
  const names = r.ads.filter((a: any) => String(a.id).startsWith('t-ad')).map((a: any) => a.name).sort();
  // its own ad, and the ad whose page is not known yet (its ad set sells the product); never another product's ad
  assert.deepEqual(names, ['Page inconnue', 'Vidéo maman']);
  const a = r.ads.find((x: any) => x.id === 't-ad1');
  assert.equal(a.campaign, 'TEST · Lit');
  assert.equal(a.adset, 'Algérie 25-45');
  // (its ad set: whose budget its « − / + » change)
  assert.equal(a.adsetId, 't-set');
  // Hook: 3 s views ÷ unique views (the owner, 9 Dec 2026); Hold: ThruPlay ÷ 3 s views; Frequency: impressions ÷ people
  assert.equal(a.hook, 0.5);
  assert.equal(a.hold, 0.2);
  assert.ok(Math.abs(a.frequency - 1000 / 600) < 1e-9);
  // Qualité, as in Confirmation › Statistiques: qualified ÷ leads, the duplicate a lead and never qualified, the fake neither
  assert.ok(Math.abs(a.quality - 5 / 7) < 1e-9);
  assert.equal(a.lpvRate, 0.7);
  assert.equal(a.orders, 6);
  assert.equal(a.spendUsd, 10);
  assert.equal(a.confirmed, 1);
  assert.equal(a.confRate, 0.5);
  assert.ok(Math.abs(a.conv - 6 / 70) < 1e-9);
  // its whole line as a product's (the owner, 10 Dec 2026: « I want it to be like this for video as well »): 6 leads
  // and the duplicate apart, 1 fake, 1 confirmed, 1 cancelled by the client, its spend in dinars
  assert.equal(a.money.n, 6);
  assert.equal(a.money.dup, 1);
  assert.equal(a.money.att, 1);
  assert.equal(a.money.c, 1);
  assert.equal(a.money.ref, 1);
  assert.equal(a.spendDzd, 2500);
  assert.equal(a.money.pub, 2500);
  assert.equal(a.advice.k, 'wait');
  // a dinar account: its dinars as Meta gave them, its dollars ÷ the month's rate (never the dinars taken as dollars)
  const dz = r.ads.find((x: any) => x.id === 'dz-ad1');
  assert.equal(dz.spendDzd, 2500);
  assert.equal(dz.spendUsd, 10);
  assert.equal(dz.money.pub, 2500);
  // its numbers open its own card (the owner, 12 Dec 2026): the 3 still to call of this video, the 6 leads
  const vc: any = await call('ads.productOrders', owner, { productId: pid, adId: 't-ad1', from: '2026-12-01', to: '2026-12-02', accountId: 'all', kind: 'toCall' });
  assert.equal(vc.total, 3);
  assert.equal(vc.bar.reduce((s: number, x: any) => s + x.n, 0), 3);
  const vl: any = await call('ads.productOrders', owner, { productId: pid, adId: 't-ad1', from: '2026-12-01', to: '2026-12-02', accountId: 'all', kind: 'leads' });
  assert.equal(vl.total, 6);
  assert.deepEqual(vl.bar.map((x: any) => [x.k, x.n]), [['confirmed', 1], ['pending', 3], ['cancelled', 1], ['fake', 1]]);
});

test('a message ad: LPV « — », conversion = chats that ordered ÷ chats started', async () => {
  const pid = Number((await db.query('SELECT id FROM products ORDER BY id LIMIT 1'))[0].id);
  await db.query(`INSERT INTO adsets (id, name, campaign, product_ids, status) VALUES ('m-set', 'Messenger', 'Messages', $1, 'ACTIVE')`, [[pid]]);
  await db.query(`INSERT INTO ads (id, adset_id, name, status, is_video, link_product_id) VALUES ('9990001', 'm-set', 'Écrivez-nous', 'ACTIVE', true, $1)`, [pid]);
  await db.query(`INSERT INTO ad_daily (day, ad_id, adset_id, spend_cents, impressions, reach, clicks, lpv, video_3s, thruplays) VALUES ('2026-12-01', '9990001', 'm-set', 500, 800, 500, 40, 0, 200, 90)`);
  // 4 chats from that ad, 1 ordered
  for (let k = 0; k < 4; k++)
    await db.query(`INSERT INTO conversations (channel, external_id, source, created_at, orders_count) VALUES ('messenger', $1, 'pub 9990001', '2026-12-01T09:00:00Z', $2)`, [`m-${k}`, k === 0 ? 1 : 0]);
  const owner = await as(EMAILS.vendeur);
  const r: any = await call('ads.productAds', owner, { productId: pid, from: '2026-12-01', to: '2026-12-02', accountId: 'all' });
  const a = r.ads.find((x: any) => x.id === '9990001');
  assert.equal(a.message, true);
  assert.equal(a.lpvRate, null);
  assert.deepEqual([a.messagesWon, a.messages], [1, 4]);
  assert.equal(a.conv, 0.25);
});

test('a number of « Résultats par produit » opens its card (the owner, 10 and 12 Dec 2026): the same orders as the number, its sentences and its bar', async () => {
  // a product that is the first product of at least 4 orders, put on a day no other order has
  const [row] = await db.query(
    `SELECT pid, array_agg(id ORDER BY id) AS ids FROM (
       SELECT o.id, (SELECT i.product_id FROM order_items i WHERE i.order_id = o.id ORDER BY i.is_upsell, i.id LIMIT 1) AS pid FROM orders o
     ) x WHERE pid IS NOT NULL GROUP BY pid HAVING count(*) >= 4 ORDER BY count(*) DESC LIMIT 1`,
  );
  const pid = Number(row.pid);
  const [a, b, c, d] = row.ids.slice(0, 4).map(Number);
  await db.query(`UPDATE orders SET created_at = '2031-04-02T09:00:00Z', utm = '{}'::jsonb WHERE id = ANY($1)`, [[a, b, c, d]]);
  await db.query(`UPDATE orders SET conf_status = 'fake' WHERE id = $1`, [a]);
  await db.query(`UPDATE orders SET conf_status = 'wrong_number' WHERE id = $1`, [b]);
  await db.query(`UPDATE orders SET conf_status = 'new', attempts = 0 WHERE id = $1`, [c]);
  await db.query(`UPDATE orders SET conf_status = 'duplicate' WHERE id = $1`, [d]);
  // (no earlier reason on them: « fake » is a plain fake, not a competitor)
  await db.query(`DELETE FROM order_events WHERE kind = 'conf_status' AND order_id = ANY($1)`, [[a, b, c, d]]);
  const owner = await as(EMAILS.vendeur);
  const card = async (kind: string, part?: string) => (await call('ads.productOrders', owner, { productId: pid, from: '2031-04-02', to: '2031-04-02', accountId: 'all', kind, part })) as any;
  const fakes = await card('fake');
  assert.equal(fakes.total, 2);
  assert.deepEqual(fakes.rows.map((o: any) => [o.id, o.part]).sort(), [[a, 'fake'], [b, 'wrong_number']].sort());
  // its sentence (2 fakes of the 3 leads) and its bar (a fake, a wrong number)
  assert.deepEqual([fakes.facts[0].k, fakes.facts[0].count, fakes.facts[0].of], ['fake', 2, 3]);
  assert.deepEqual(fakes.bar, [{ k: 'fake', n: 1 }, { k: 'wrong_number', n: 1 }]);
  // a part of the bar pressed: its orders only
  assert.deepEqual((await card('fake', 'wrong_number')).rows.map((o: any) => o.id), [b]);
  // still to call, never called: « Nouvelle », in the bar of its waiting time
  const toCall = await card('toCall');
  assert.deepEqual(toCall.rows.map((o: any) => [o.id, o.kind]), [[c, 'new']]);
  assert.equal(toCall.bar.reduce((s: number, x: any) => s + x.n, 0), 1);
  assert.ok(toCall.facts.some((f: any) => f.k === 'never' && f.count === 1));
  // every lead (never the duplicate); the duplicate apart
  assert.deepEqual((await card('leads')).rows.map((o: any) => o.id).sort(), [a, b, c].sort());
  assert.deepEqual((await card('dup')).rows.map((o: any) => o.id), [d]);
  // a marketer: his numbers are his share of the product, never the shop's list of orders
  const marketer = await as(EMAILS.marketer);
  const m: any = await call('ads.productOrders', marketer, { productId: pid, from: '2031-04-02', to: '2031-04-02', accountId: 'all', kind: 'fake' });
  assert.equal(m.hidden, true);
  assert.equal(m.rows.length, 0);
});
