// Pilot Ads › Audiences › « Acheteurs par produit » (the owner, 23 Dec 2026): who received a product is left out of that
// product's ads only, never of another's nor a group's; its own lookalike from 100 buyers, else the one of all the
// buyers; and a list turned on is sent at once (it stayed « En attente · 0 »).
import assert from 'node:assert/strict';
import { before, beforeEach, test } from 'node:test';
import { call, Ctx, Db } from '../index';
import { META_TOKEN_KEY, setRaw } from '../modules/admin';
import { audienceIds, handRun, syncAudiences } from '../modules/adsmgr';
import { EMAILS, setup } from './harness';

let db: Db;
let as: (email: string, server?: Ctx['server']) => Promise<Ctx>;
let A: number;
let B: number;
let phonesA: string[];
before(async () => {
  ({ db, as } = await setup(220));
  await setRaw(db, META_TOKEN_KEY, 'tok');
  await setRaw(db, 'meta', { adAccountId: '123', hasToken: true });
  const top = await db.query(
    `SELECT i.product_id AS id FROM sales s JOIN order_items i ON i.order_id = s.id JOIN products p ON p.id = i.product_id AND NOT p.is_service AND p.active AND p.archived_at IS NULL
      WHERE s.follow_status IN ('delivered','paid') GROUP BY i.product_id ORDER BY count(DISTINCT s.phone) DESC, i.product_id LIMIT 2`,
  );
  [A, B] = top.map((r: any) => Number(r.id));
});
beforeEach(async () => {
  await db.query(`DELETE FROM ad_product_audiences`);
  await db.query(`UPDATE ad_audiences SET is_on = false WHERE kind IN ('buyers','lookalike')`);
});
const owner = (server?: Ctx['server']) => as(EMAILS.vendeur, server);
function fake(reply: (action: string, a: any) => unknown = (action, a) => ({ id: a.metaId ?? (action === 'lookalike' ? 'L-' : 'B-') + a.name })) {
  const sent: { action: string; a: any }[] = [];
  const server = { courier: async () => null, meta: async (action: string, a: any) => (sent.push({ action, a }), reply(action, a)) } as unknown as Ctx['server'];
  return { sent, server };
}
const rowOf = async (id: number, kind: string) => (await db.query(`SELECT * FROM ad_product_audiences WHERE product_id = $1 AND kind = $2`, [id, kind]))[0] as any;
const on = async (server: Ctx['server'], productId: number, kind: 'buyers' | 'lookalike', v = true) => call('ads.aud.saveProduct', await owner(server), { productId, kind, on: v });

test('left out of its own product’s ads only: sent at once with that product’s buyers, not used by another product or a group', async () => {
  const { sent, server } = fake();
  await on(server, A, 'buyers');
  const up = sent.filter((x) => x.action === 'audience');
  assert.equal(up.length, 1, 'one list, at once');
  assert.match(up[0].a.name, /^Pilotix · acheteurs · /);
  phonesA = up[0].a.phones;
  assert.ok(phonesA.length > 0);
  const others = await db.query(`SELECT DISTINCT s.phone FROM sales s WHERE NOT EXISTS (SELECT 1 FROM sales x JOIN order_items i ON i.order_id = x.id WHERE x.phone = s.phone AND i.product_id = $1 AND x.follow_status IN ('delivered','paid'))`, [A]);
  for (const o of others) assert.ok(!phonesA.includes(`213${String((o as any).phone).slice(1)}`), 'nobody who did not receive it');
  const id = (await rowOf(A, 'buyers')).meta_id;
  assert.ok((await audienceIds(db, A)).exclude.includes(id));
  assert.ok(!(await audienceIds(db, B)).exclude.includes(id), 'the other product still shows to them');
  assert.ok(!(await audienceIds(db)).exclude.includes(id), 'a group too');
  await on(server, A, 'buyers', false);
  assert.ok(!(await audienceIds(db, A)).exclude.includes(id), 'off: used no more');
});

test('its own lookalike from 100 buyers, in place of the one of all the buyers; under 100, the one of all the buyers', async () => {
  await db.query(`INSERT INTO ad_audiences (kind, is_on, meta_id, status) VALUES ('lookalike', true, 'ALL', 'ready') ON CONFLICT (kind) DO UPDATE SET is_on = true, meta_id = 'ALL', status = 'ready'`);
  const few = fake();
  await on(few.server, B, 'lookalike');
  if (Number((await rowOf(B, 'lookalike')).size) < 100) {
    assert.equal((await rowOf(B, 'lookalike')).status, 'small');
    assert.deepEqual(few.sent, [], 'nobody sent for a lookalike that cannot be made');
  }
  assert.deepEqual((await audienceIds(db, B)).include, ['ALL']);
  // 100 more delivered orders of A, each with its own number
  const o = (await db.query(`SELECT s.id FROM sales s JOIN order_items i ON i.order_id = s.id WHERE i.product_id = $1 AND s.follow_status IN ('delivered','paid') LIMIT 1`, [A]))[0] as any;
  const cols = (await db.query(`SELECT column_name AS c FROM information_schema.columns WHERE table_name = 'orders' AND is_generated = 'NEVER' AND column_name NOT IN ('id','phone','created_at')`)).map((r: any) => `"${r.c}"`);
  const uniq = new Set((await db.query(`SELECT a.attname AS c FROM pg_index x JOIN pg_attribute a ON a.attrelid = x.indrelid AND a.attnum = ANY(x.indkey) WHERE x.indrelid = 'orders'::regclass AND x.indisunique AND NOT x.indisprimary`)).map((r: any) => `"${r.c}"`));
  const val = (c: string) => (c === '"own_tracking"' ? "'T' || g" : /track/.test(c) ? 'NULL' : !uniq.has(c) || c === '"shop_id"' ? c : c === '"ref"' || c === '"code"' || c === '"number"' ? `${c} || '-T' || g` : 'NULL');
  const made = await db.query(`INSERT INTO orders (phone, created_at, ${cols.join(',')}) SELECT '0790' || lpad(g::text, 6, '0'), now(), ${cols.map(val).join(',')} FROM orders, generate_series(1,100) g WHERE id = $1 RETURNING id`, [o.id]);
  await db.query(`INSERT INTO order_items (order_id, product_id, name, qty, unit_price) SELECT x, $2, 'T', 1, 1000 FROM unnest($1::bigint[]) x`, [made.map((r: any) => r.id), A]);
  const { sent, server } = fake();
  await on(server, A, 'lookalike');
  assert.deepEqual(sent.map((x) => x.action), ['audience', 'lookalike'], 'its buyers first: the lookalike starts from them');
  assert.equal(sent[1].a.seedId, (await rowOf(A, 'buyers')).meta_id);
  assert.equal((await rowOf(A, 'buyers')).is_on, false, 'sent for the lookalike, still not left out');
  const ids = await audienceIds(db, A);
  assert.deepEqual(ids.include, [(await rowOf(A, 'lookalike')).meta_id]);
  assert.ok(!ids.exclude.includes((await rowOf(A, 'buyers')).meta_id));
  // the daily update refreshes the buyers and does not make a second lookalike
  sent.length = 0;
  await syncAudiences(await owner(server));
  assert.equal(sent.filter((x) => x.action === 'lookalike').length, 0);
  assert.equal(sent.filter((x) => x.action === 'audience' && /acheteurs/.test(x.a.name)).length, 1);
});

test('Meta refuses: said on the product; the owner’s switch stays; a list Meta has stays in use', async () => {
  const no = fake(() => { throw new Error('Meta : Something Went Wrong'); });
  await on(no.server, A, 'buyers');
  assert.deepEqual([(await rowOf(A, 'buyers')).is_on, (await rowOf(A, 'buyers')).status, (await rowOf(A, 'buyers')).error], [true, 'failed', 'Meta : Something Went Wrong']);
  await db.query(`UPDATE ad_product_audiences SET meta_id = 'KEPT'`);
  await syncAudiences(await owner(no.server)).catch(() => null);
  assert.equal((await rowOf(A, 'buyers')).status, 'late');
  assert.ok((await audienceIds(db, A)).exclude.includes('KEPT'));
});

test('an ad set made by hand gets the buyers of the one product it sells, no other', async () => {
  await setRaw(db, 'pilot_ads_hand', { on: true });
  await db.query(`UPDATE ad_audiences SET is_on = false`);
  await db.query(`INSERT INTO ad_audiences (kind, is_on) VALUES ('fakeorder', false), ('competitor', false) ON CONFLICT (kind) DO UPDATE SET is_on = false`);
  await db.query(`INSERT INTO ad_product_audiences (product_id, kind, is_on, meta_id, status) VALUES ($1,'buyers',true,'77001','ready')`, [A]);
  await db.query(`INSERT INTO adsets (id, name, product_ids) VALUES ('990001','a',$1), ('990002','b',$2), ('990003','ab',$3)`, [[A], [B], [A, B]]);
  const set = (id: string) => ({ id, name: id, campaign: 'T', status: 'ACTIVE', created: new Date().toISOString(), excluded: [], included: [] });
  const { sent, server } = fake((action) => (action === 'handAdsets' ? { adsets: ['990001', '990002', '990003'].map(set) } : { added: 1 }));
  await handRun(await owner(server));
  assert.deepEqual(sent.filter((x) => x.action === 'handAdd').map((x) => x.a), [{ id: '990001', audiences: ['77001'] }]);
});

test('only the owner turns them on; turning on the shop’s lookalike sends it at once', async () => {
  await assert.rejects(call('ads.aud.saveProduct', await as(EMAILS.marketer), { productId: A, kind: 'buyers', on: true }), /Accès refusé/);
  const v: any = await call('ads.aud.products', await as(EMAILS.marketer), {});
  assert.ok(v.list.find((p: any) => p.id === A).buyers > 0);
  await db.query(`UPDATE ad_audiences SET meta_id = NULL, status = 'off' WHERE kind IN ('buyers','lookalike')`);
  const { sent, server } = fake();
  await call('ads.aud.save', await owner(server), { kind: 'lookalike', on: true });
  assert.deepEqual(sent.map((x) => x.action), ['audience', 'lookalike']);
  const l = (await db.query(`SELECT * FROM ad_audiences WHERE kind = 'lookalike'`))[0] as any;
  assert.ok(l.status === 'ready' && Number(l.size) >= 100 && l.meta_id);
});
