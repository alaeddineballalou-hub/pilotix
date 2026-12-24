// S-06 (docs/slow-queries.md): the busy lists never read the whole `orders` or `order_events` table. The real SQL of
// each screen is caught while it runs on several made-up shops, then PostgreSQL is asked how it does it (EXPLAIN, its own
// choice, nothing forced), and how many rows the lists read by an index. And what S-06 made fast stays so, with the same
// answers as the plain rules: a phone, the parcels sent, the parcels cancelled, the orders saved, the last activity.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { before, test } from 'node:test';
import { DEMO_PASSWORD } from '@pilotix/shared';
import { call, Ctx, Db, DB_SESSION_OPTIONS, login, migrateAll, pgliteTenancy, seedLoad } from '../index';
import { savedSql } from '../modules/alerttouch';
import { cancelDaySql, cancelledInSql, followChangedHintSql } from '../modules/statusday';
import { migratedCopy, migratedDb } from './harness';

const SHOPS = 6;
const ORDERS = 700;
let db: Db;
let owner: Ctx;
let agent: Ctx;
let caught: { sql: string; params: unknown[] }[] | null = null;

before(async () => {
  const { pg } = await migratedDb(await migratedCopy());
  const t = pgliteTenancy(pg as any);
  await migrateAll(t);
  const made = await seedLoad(t, { shops: SHOPS, orders: ORDERS, agents: 4, couriers: 3, months: 12 });
  // the tables' own role counts their rows (a shop's role may not), then the shop's role is given back
  const role = (await pg.query<{ r: string }>('SELECT current_user AS r')).rows[0].r;
  await pg.exec(`RESET ROLE; ANALYZE; SET ROLE ${role}`);
  const shop = made.shops[2]; // neither the first nor the last in the tables
  db = t.shop(shop.schema);
  const watch = (d: Db): Db =>
    Object.create(d, {
      query: {
        value: (sql: string, params: unknown[] = []) => {
          caught?.push({ sql, params: [...params] }); // a copy: the lists add their page to the same array afterwards
          return d.query(sql, params);
        },
      },
      tx: { value: (fn: (t: Db) => Promise<unknown>) => d.tx((t) => fn(watch(t))) },
    });
  const watched = watch(db);
  const as = async (email: string): Promise<Ctx> => ({ db: watched, session: await login(db, email, DEMO_PASSWORD), now: () => Date.now(), emit: () => undefined });
  owner = await as(shop.owner);
  agent = await as(`agent1@${shop.slug}.pilotix.test`);
});

interface Node { 'Node Type': string; 'Relation Name'?: string; 'Actual Rows'?: number; 'Actual Loops'?: number; 'Rows Removed by Filter'?: number; Plans?: Node[] }
const nodes = (n: Node): Node[] => [n, ...(n.Plans ?? []).flatMap(nodes)];
async function plan(sql: string, params: unknown[], analyze = false): Promise<Node[]> {
  const [r] = await db.query(`EXPLAIN (${analyze ? 'ANALYZE, ' : ''}FORMAT JSON) ${sql}`, params);
  const p = r['QUERY PLAN'];
  return nodes((typeof p === 'string' ? JSON.parse(p) : p)[0].Plan);
}
/** The months of order_events that hold something: an empty month is read whole at no cost. */
async function bigTables() {
  const rows = await db.query(`SELECT relname FROM pg_class WHERE relkind = 'r' AND reltuples > 200 AND (relname = 'orders' OR relname LIKE 'order\\_events\\_%')`);
  return new Set(rows.map((r: any) => String(r.relname)));
}
/** The rows a query reads in `orders` / `order_events`, whatever the way (the whole table, or all the shop's rows by an index). */
async function rowsRead(sql: string, params: unknown[]) {
  const ns = await plan(sql, params, true);
  const of = (re: RegExp) => ns.filter((n) => re.test(n['Relation Name'] ?? '')).reduce((s, n) => s + ((n['Actual Rows'] ?? 0) + (n['Rows Removed by Filter'] ?? 0)) * (n['Actual Loops'] ?? 1), 0);
  return { orders: of(/^orders$/), events: of(/^order_events/) };
}
async function run(ctx: Ctx, name: string, input: unknown) {
  caught = [];
  try {
    return { out: (await call(name, ctx, input)) as any, sql: caught };
  } finally {
    caught = null;
  }
}

test('Confirmation, Dépôt, Suivi, Statistiques, search by phone: never a full read of orders or order_events', async () => {
  const big = await bigTables();
  assert.ok(big.has('orders') && big.size > 6, `tables with rows: ${[...big].join(', ')}`);
  const [one] = await db.query('SELECT phone FROM orders ORDER BY id LIMIT 1');
  const page = { page: 1, pageSize: 50 };
  const screens: [Ctx, string, unknown][] = [
    [owner, 'confirmation.counts', {}],
    [owner, 'confirmation.list', { sub: 'nouvelles', sort: 'deadline', dir: 'asc', ...page }],
    [owner, 'confirmation.list', { sub: 'attente', ...page }],
    [owner, 'confirmation.list', { sub: 'confirmees', ...page }],
    [owner, 'depot.counts', {}],
    [owner, 'depot.pickList', {}],
    [owner, 'orders.list', { conf: ['confirmed'], follow: ['shipped'], taken: false, sort: 'shipped_at', dir: 'asc', tickets: 'include', ...page }],
    [owner, 'orders.list', { follow: ['returning'], sort: 'updated_at', dir: 'asc', ...page }],
    [owner, 'orders.list', { q: one.phone, ...page }],
    [owner, 'suivi.counts', {}],
    ...['enlivraison', 'alertes', 'alertes_new', 'annules', 'livres', 'resolus'].map((tab): [Ctx, string, unknown] => [owner, 'suivi.list', { tab, ...page }]),
    [owner, 'suivi.stats', { per: '30' }],
    [owner, 'stats.overview2', { from: new Date(Date.now() - 30 * 86_400_000).toISOString(), to: new Date().toISOString() }],
    [owner, 'confirmation.overview', { per: '30' }],
    [owner, 'depot.stats', { per: '30' }],
    [agent, 'orders.counts', {}],
    [agent, 'orders.next', { skip: [] }],
  ];
  // the lists (not the counts and the statistics, which need all the shop's orders): never all its orders, nor a big part
  // of its history, even by an index. « Confirmées » is most of a shop: its limit is « not all ».
  const LISTS = new Set(['confirmation.list', 'orders.list', 'suivi.list', 'suivi.counts', 'depot.pickList']);
  const history = Number((await db.query('SELECT count(*) AS n FROM order_events'))[0].n);
  const full: string[] = [];
  let seen = 0;
  for (const [ctx, name, input] of screens) {
    const { sql } = await run(ctx, name, input);
    const looks = sql.filter((q) => /^\s*(SELECT|WITH|UPDATE)/i.test(q.sql) && /\b(orders|sales|ticket_parcels|order_events)\b/.test(q.sql));
    assert.ok(looks.length > 0, `${name} reads the orders`);
    for (const q of looks) {
      seen++;
      for (const n of await plan(q.sql, q.params))
        if (n['Node Type'] === 'Seq Scan' && big.has(n['Relation Name'] ?? '')) full.push(`${name}: ${n['Relation Name']} — ${q.sql.replace(/\s+/g, ' ').slice(0, 160)}`);
      if (LISTS.has(name) && /^\s*(SELECT|WITH)/i.test(q.sql) && !/FOR UPDATE/i.test(q.sql)) {
        const r = await rowsRead(q.sql, q.params);
        if (r.orders > ORDERS * 0.9 || r.events > history / 3) full.push(`${name} ${JSON.stringify(input)}: ${r.orders} orders (of ${ORDERS}), ${r.events} steps (of ${history}) — ${q.sql.replace(/\s+/g, ' ').slice(0, 160)}`);
      }
    }
  }
  assert.ok(seen > 25, `${seen} queries checked`);
  assert.deepEqual(full, []);
});

test('a phone, first or second, reads a few orders, not the shop’s', async () => {
  const [a, b] = await db.query('SELECT id, phone FROM orders ORDER BY id LIMIT 2');
  await db.query('UPDATE orders SET phone2 = $2 WHERE id = $1', [a.id, '0799999901']);
  const sql = 'SELECT o.id FROM orders o WHERE (o.phone = $1 OR o.phone2 = $2)';
  for (const [phone, id] of [['0799999901', a.id], [b.phone, b.id]] as const) {
    assert.ok((await db.query(sql, [phone, phone])).some((r: any) => Number(r.id) === Number(id)));
    const read = (await plan(sql, [phone, phone], true)).filter((n) => n['Relation Name'] === 'orders').reduce((s, n) => s + ((n['Actual Rows'] ?? 0) + (n['Rows Removed by Filter'] ?? 0)) * (n['Actual Loops'] ?? 1), 0);
    assert.ok(read < 30, `${read} orders read for one phone (of ${ORDERS})`);
  }
});

test('Dépôt › Statistiques reads the history of the parcels sent once, never once per parcel, and says the same', async () => {
  // a parcel confirmed without stock whose stock came back, one prepared twice by two people, one with no step at all
  const sent = await db.query('SELECT id, shipped_at FROM orders WHERE shipped_at IS NOT NULL AND NOT is_exchange ORDER BY shipped_at DESC LIMIT 3');
  const [p1, p2] = (await db.query('SELECT id FROM profiles ORDER BY id LIMIT 2')).map((r: any) => r.id);
  const at = (r: any, h: number) => new Date(new Date(r.shipped_at).getTime() - h * 3_600_000).toISOString();
  await db.query(`UPDATE orders SET confirmed_at = $2::timestamptz, created_at = $2::timestamptz - interval '1 day' WHERE id = $1`, [sent[0].id, at(sent[0], 90)]);
  await db.query(`INSERT INTO order_events (order_id, kind, from_value, to_value, at) VALUES ($1, 'conf_status', 'no_stock', 'confirmed', $2)`, [sent[0].id, at(sent[0], 5)]);
  await db.query('DELETE FROM order_events WHERE order_id = ANY($1)', [[sent[1].id, sent[2].id]]);
  await db.query(`INSERT INTO order_events (order_id, kind, to_value, user_id, at) VALUES ($1, 'follow_status', 'prepared', $2, $3), ($1, 'follow_status', 'prepared', $4, $5)`, [sent[1].id, p1, at(sent[1], 4), p2, at(sent[1], 2)]);

  const { out, sql } = await run(owner, 'depot.stats', { per: '30' });
  const q = sql.find((x) => /shipped_at, GREATEST/.test(x.sql));
  assert.ok(q, 'the query of the parcels sent');
  const rows = await db.query(q.sql, q.params);
  assert.ok(rows.length > 20 && out.sent === rows.length);
  // the plain rule, a lookup per order
  const plain = await db.query(
    `SELECT o.id, GREATEST(o.confirmed_at, (SELECT max(e.at) FROM order_events e WHERE e.order_id = o.id AND e.kind = 'conf_status' AND e.from_value = 'no_stock' AND e.to_value = 'confirmed')) AS start,
            (SELECT e.user_id FROM order_events e WHERE e.order_id = o.id AND e.kind = 'follow_status' AND e.to_value = 'prepared' ORDER BY e.at DESC LIMIT 1) AS prep
       FROM sales o WHERE o.shipped_at >= $1 AND o.shipped_at < $2`,
    q.params,
  );
  const key = (r: any) => [Number(r.id), r.start ? new Date(r.start).getTime() : null, r.prep == null ? null : Number(r.prep)];
  const sort = (xs: any[]) => xs.map(key).sort((x, y) => (x[0] as number) - (y[0] as number));
  assert.deepEqual(sort(rows), sort(plain));
  const by = new Map(sort(rows).map((r) => [r[0], r]));
  assert.equal(by.get(Number(sent[0].id))![1], new Date(at(sent[0], 5)).getTime(), 'the stock came back: the wait starts there');
  assert.equal(by.get(Number(sent[1].id))![2], Number(p2), 'the last one who prepared it');
  assert.equal(by.get(Number(sent[2].id))![2], null, 'nobody');
  const loops = (await plan(q.sql, q.params, true)).filter((n) => /^order_events/.test(n['Relation Name'] ?? '')).map((n) => n['Actual Loops'] ?? 0);
  assert.ok(loops.length > 0 && Math.max(...loops) <= 1, `the history read ${Math.max(...loops)} times`);
  // and not all the shop's steps of these kinds (three days: over a month of a small shop, both are about the same).
  // Measured here: about 330 of 4,000 steps; 1,150 when the order's index cannot be used
  const near = [new Date(Date.now() - 3 * 86_400_000).toISOString(), q.params[1]];
  const few = (await db.query(q.sql, near)).map((r: any) => r.id);
  const history = Number((await db.query('SELECT count(*) AS n FROM order_events'))[0].n);
  const { events } = await rowsRead(q.sql, near);
  assert.ok(few.length > 0 && events < history / 6, `${events} steps read of ${history}, for ${few.length} parcels`);
});

test('the parcels cancelled in a period: the same ones as the rule asked parcel by parcel', async () => {
  let some = 0;
  for (const [a, b] of [[30, 0], [90, 30], [365, 0], [3, 1]]) {
    const p = [new Date(Date.now() - a * 86_400_000).toISOString(), new Date(Date.now() - b * 86_400_000).toISOString()];
    const ids = async (where: string) => (await db.query(`SELECT o.id FROM sales o WHERE o.follow_status IN ('returning','returned') AND ${where} ORDER BY o.id`, p)).map((r: any) => Number(r.id));
    const now = await ids(cancelledInSql('o', '$1', '$2'));
    assert.deepEqual(now, await ids(`${followChangedHintSql('o', '$1', '$2')} AND ${cancelDaySql('o')} >= $1 AND ${cancelDaySql('o')} < $2`));
    some += now.length;
  }
  assert.ok(some > 20, `${some} parcels compared`);
  // the day is worked out only for the parcels of the period, once each: never for all those that ever came back
  const p = [new Date(Date.now() - 3 * 86_400_000).toISOString(), new Date().toISOString()];
  const back = Number((await db.query(`SELECT count(*) AS n FROM orders WHERE follow_status IN ('returning','returned')`))[0].n);
  const near = Number((await db.query(`SELECT count(*) AS n FROM orders o WHERE o.follow_status IN ('returning','returned') AND ${followChangedHintSql('o', '$1', '$2')}`, p))[0].n);
  const loops = (await plan(`SELECT o.id FROM sales o WHERE o.follow_status IN ('returning','returned') AND ${cancelledInSql('o', '$1', '$2')}`, p, true)).filter((n) => /^order_events/.test(n['Relation Name'] ?? '')).map((n) => n['Actual Loops'] ?? 0);
  assert.ok(near < back / 2 && Math.max(...loops) <= Math.max(1, near), `the history read ${Math.max(...loops)} times for ${near} parcels of the period (${back} ever came back)`);
});

test('Suivi › Résolu: the same orders as the rule asked order by order, for each way of being saved', async () => {
  const done = await db.query(`SELECT id, delivered_at FROM orders WHERE follow_status = 'delivered' AND delivered_at >= now() - interval '25 days' AND NOT is_exchange ORDER BY id LIMIT 6`);
  assert.equal(done.length, 6);
  const [who] = await db.query('SELECT id FROM profiles ORDER BY id LIMIT 1');
  const step = (i: number, from: string | null, to: string, hours: number, data: object = {}, user: unknown = who.id) =>
    db.query(`INSERT INTO order_events (order_id, kind, from_value, to_value, data, user_id, at) VALUES ($1, 'follow_status', $2, $3, $4, $5, $6)`, [done[i].id, from, to, JSON.stringify(data), user, new Date(new Date(done[i].delivered_at).getTime() - hours * 3_600_000).toISOString()]);
  await step(0, 'shipped', 'alert', 9, {}, null);
  await step(0, 'alert', 'out_for_delivery', 5); // « Relivrer »
  await step(1, 'shipped', 'alert', 9, {}, null);
  await step(1, 'returning', 'shipped', 5, { relink: 'true' }); // the customer's tap on the link
  await step(2, 'prepared', 'shipped', 5, { swap_from: 1 }); // a swap
  await step(3, 'cancelled', 'shipped', 5, { reroute: 'true' }); // swapped to the same customer
  await step(4, 'shipped', 'alert', 9, {}, null);
  await step(4, 'alert', 'shipped', 5, { courier: 'true' }); // the company's own news: not saved
  await step(5, 'prepared', 'shipped', 5, { swap_from: 1 });
  await step(5, 'shipped', 'shipped', 4, { unswap: 1 }); // the swap undone: not saved
  const { sql } = await run(owner, 'suivi.counts', {});
  const q = sql.find((x) => /ANY\(ARRAY\(SELECT m\.order_id FROM m\)\)/.test(x.sql));
  assert.ok(q, 'the query of the orders saved');
  const ids = (rows: any[]) => rows.map((r) => Number(r.id)).sort((a, b) => a - b);
  const got = ids(await db.query(q.sql, q.params));
  assert.deepEqual(got, ids(await db.query(`SELECT o.id FROM orders o WHERE o.follow_status = 'delivered' AND o.delivered_at >= $1 AND ${savedSql('o')}`, q.params)));
  assert.deepEqual([0, 1, 2, 3, 4, 5].map((i) => got.includes(Number(done[i].id))), [true, true, true, true, false, false]);
});

test('the server’s connections run without PostgreSQL’s JIT compiler', () => {
  assert.equal(DB_SESSION_OPTIONS, '-c jit=off');
  const src = readFileSync(join(__dirname, '..', '..', '..', '..', 'apps', 'server', 'src', 'core.service.ts'), 'utf8');
  assert.equal(src.split('new Pool({').length - 1, src.split('options: core.DB_SESSION_OPTIONS').length - 1, 'every pool of the server');
});

test('the last activity: the six last steps, also in a shop quiet for more than two days', async () => {
  const range = { from: new Date(Date.now() - 30 * 86_400_000).toISOString(), to: new Date().toISOString() };
  const last = async () => (await db.query(`SELECT e.order_id FROM order_events e JOIN sales o ON o.id = e.order_id WHERE e.kind IN ('conf_status','follow_status','created') AND e.at <= now() ORDER BY e.at DESC, e.id DESC LIMIT 6`)).map((r: any) => Number(r.order_id));
  const shown = async () => {
    const { out, sql } = await run(owner, 'stats.overview2', range);
    const feed = sql.filter((x) => /AS who FROM order_events/.test(x.sql));
    assert.ok(out && feed.length >= 1);
    return { n: feed.length, ids: (await db.query(feed.at(-1)!.sql, feed.at(-1)!.params)).map((r: any) => Number(r.id)) };
  };
  const busy = await shown();
  assert.deepEqual(busy.ids, await last());
  await db.query(`DELETE FROM order_events WHERE at > now() - interval '3 days'`);
  const quiet = await shown();
  assert.equal(quiet.n, 2, 'two quiet days: the whole history is read');
  assert.equal(quiet.ids.length, 6);
  assert.deepEqual(quiet.ids, await last());
});
