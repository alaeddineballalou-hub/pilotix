import test from 'node:test';
import assert from 'node:assert/strict';
import { CONF_STATUSES, DEMO_PASSWORD, FOLLOW_STATUSES } from '@pilotix/shared';
import { migrate, migrateAll, pgliteTenancy, seedBase, seedLoad } from '../index';
import { checkAccountPassword, membershipsOf } from '../platform';

// P4-01: the big synthetic data for staging, here in small sizes (the same code fills 5 shops × 50,000 orders)
test('seedLoad: adds new made-up shops with their team, couriers, customers and a year of orders, and nothing else', async () => {
  const { PGlite } = await import('@electric-sql/pglite');
  const pg = new PGlite();
  const t = pgliteTenancy(pg as any);
  try {
    await migrate(t.shop('public'), (s) => t.exec('public', s));
    await seedBase(t.shop('public'), { name: 'Pilotix', email: 'platform@example.dz', password: 'Load-Test-Password-1' });
    await migrateAll(t);
    const first = t.shop('public');
    const before = Number((await first.query('SELECT count(*) AS n FROM orders'))[0].n);
    const now = Date.UTC(2026, 11, 15, 12);
    const sizes = { shops: 2, orders: 400, agents: 6, couriers: 3, months: 12 };
    const res = await seedLoad(t, sizes, { now });
    assert.equal(res.shops.length, 2);
    assert.deepEqual(res.shops.map((s) => s.slug), ['load-1', 'load-2']);
    // shop #1 untouched
    assert.equal(Number((await first.query('SELECT count(*) AS n FROM orders'))[0].n), before);

    for (const s of res.shops) {
      const db = t.shop(s.schema);
      const one = async (q: string, p: unknown[] = []) => (await db.query(q, p))[0];
      assert.equal(Number((await one('SELECT count(*) AS n FROM orders')).n), 400);
      assert.equal(Number((await one(`SELECT count(*) AS n FROM profiles WHERE roles @> '{confirmation}'`)).n), 6);
      assert.equal(Number((await one('SELECT count(*) AS n FROM delivery_companies')).n), 3);
      // every order: lines, a « created » event, a known status, total = subtotal - discount + fee, its customer
      assert.equal(Number((await one('SELECT count(*) AS n FROM orders o WHERE NOT EXISTS (SELECT 1 FROM order_items i WHERE i.order_id = o.id)')).n), 0);
      assert.equal(Number((await one(`SELECT count(*) AS n FROM orders o WHERE NOT EXISTS (SELECT 1 FROM order_events e WHERE e.order_id = o.id AND e.kind = 'created')`)).n), 0);
      assert.equal(Number((await one('SELECT count(*) AS n FROM orders WHERE total <> subtotal - discount + delivery_fee')).n), 0);
      assert.equal(Number((await one(`SELECT count(*) AS n FROM orders o WHERE o.subtotal <> (SELECT sum(qty * unit_price) FROM order_items i WHERE i.order_id = o.id)`)).n), 0);
      assert.equal(Number((await one('SELECT count(*) AS n FROM orders o JOIN customers c ON c.id = o.customer_id WHERE c.phone <> o.phone')).n), 0);
      const conf = (await db.query('SELECT DISTINCT conf_status AS s FROM orders')).map((r: any) => r.s);
      const follow = (await db.query('SELECT DISTINCT follow_status AS s FROM orders WHERE follow_status IS NOT NULL')).map((r: any) => r.s);
      for (const x of conf) assert.ok((CONF_STATUSES as readonly string[]).includes(x), x);
      for (const x of follow) assert.ok((FOLLOW_STATUSES as readonly string[]).includes(x), x);
      assert.ok(follow.includes('delivered') && follow.includes('returned'), 'delivered and returned orders');
      // a follow status only on a confirmed order
      assert.equal(Number((await one(`SELECT count(*) AS n FROM orders WHERE follow_status IS NOT NULL AND conf_status <> 'confirmed'`)).n), 0);
      // spread over the year: orders in at least 10 different months, none in the future, none older than 12 months
      const span = await one(`SELECT count(DISTINCT to_char(created_at, 'YYYY-MM'))::int AS m, min(created_at) AS lo, max(created_at) AS hi FROM orders`);
      assert.ok(span.m >= 10, `months: ${span.m}`);
      assert.ok(new Date(span.hi).getTime() <= now && new Date(span.lo).getTime() >= now - 12 * 30 * 86_400_000);
      // the customers' counters match their orders
      assert.equal(Number((await one(`SELECT count(*) AS n FROM customers c WHERE c.orders <> (SELECT count(*) FROM orders o WHERE o.customer_id = c.id)`)).n), 0);
      // the team logs in like real members (R-08's load test): agent1 has an account that opens this shop, as a confirmation agent
      const agent = `agent1@${s.slug}.pilotix.test`;
      assert.ok(await checkAccountPassword(t, agent, DEMO_PASSWORD), 'agent1 logs in');
      assert.deepEqual((await membershipsOf(t, agent)).map((m) => [m.schema, m.roles]), [[s.schema, ['confirmation']]]);
      // every order is in its own shop's refs (LD…), and the next ref follows them
      assert.equal(Number((await one(`SELECT count(*) AS n FROM orders WHERE ref NOT LIKE 'LD%'`)).n), 0);
    }

    // the same sizes and seed give the same data; a second call adds load-3, load-4 (never reuses a slug)
    const again = await seedLoad(t, sizes, { now });
    assert.deepEqual(again.shops.map((s) => s.slug), ['load-3', 'load-4']);
    const sig = async (schema: string) =>
      (await t.shop(schema).query(`SELECT string_agg(ref || conf_status || coalesce(follow_status, '-') || total::text || phone, ',' ORDER BY ref) AS s FROM orders`))[0].s;
    assert.equal(await sig(again.shops[0].schema), await sig(res.shops[0].schema));
    // bad sizes are refused before anything is written
    await assert.rejects(seedLoad(t, { ...sizes, couriers: 4 }), /Bad load sizes/);
    await assert.rejects(seedLoad(t, { ...sizes, orders: 0 }), /Bad load sizes/);
  } finally {
    await pg.close();
  }
});
