// The night's comparison of the team boards and the stats with the orders (ledger S-10c, modules/latecheck.ts): a shop's
// screens say what its orders say, a screen that miscounts is found with both numbers, and nothing is ever written.
import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { Ctx, Db } from '../index';
import { num } from '../db';
import { boardCache } from '../modules/board';
import { checkLateNumbers, LATE_CHECK_DAYS, LATE_STALE_MS, lateItem, lateReportFrom } from '../modules/latecheck';
import { setup } from './harness';

let db: Db;
/** a day from now: today's demo orders are then in the last whole days */
const now = Date.now() + 86_400_000;

before(async () => {
  ({ db } = (await setup(400)) as { db: Db; as: (e: string) => Promise<Ctx> });
});

/** The shop's database, with what one side reads changed on the way (a screen that would count wrong). */
const spoiled = (when: (sql: string) => boolean, change: (rows: any[]) => any[]): Db => {
  const wrap = (d: Db): Db => ({
    query: async (sql: string, p?: unknown[]) => {
      const rows = await d.query(sql, p);
      return (when(sql) ? change(rows as any[]) : rows) as any;
    },
    tx: (fn) => d.tx((t) => fn(wrap(t))),
  });
  return wrap(db);
};
const names = async (d: Db) => (await checkLateNumbers(d, { now })).map((f) => f.what);

test('a shop’s boards and stats say what its orders say, and there was something to compare', async () => {
  assert.deepEqual(await checkLateNumbers(db, { now }), []);
  const n = (await db.query(`SELECT count(*) FILTER (WHERE follow_status IN ('delivered','exchanged') AND delivered_at > now() - interval '25 days') AS d,
      count(*) FILTER (WHERE livreur_id IS NOT NULL AND follow_status = 'delivered' AND NOT cashed) AS l, count(*) FILTER (WHERE follow_status = 'alert') AS a,
      count(*) FILTER (WHERE follow_status = 'to_prepare') AS p FROM orders`))[0] as any;
  for (const k of ['d', 'l', 'a', 'p']) assert.ok(num(n[k]) > 0, `the demo has nothing to compare: ${k}`);
});

test('orders that move are followed: exchanges left out, parcels without a member, a delivery at midnight', async () => {
  const ids = (await db.query(`SELECT id FROM orders WHERE follow_status = 'delivered' AND delivered_at > now() - interval '20 days' ORDER BY id LIMIT 4`)).map((r: any) => num(r.id));
  assert.equal(ids.length, 4);
  await db.query('UPDATE orders SET is_exchange = true WHERE id = $1', [ids[0]]);
  await db.query('UPDATE orders SET follow_agent_id = NULL, agent_id = NULL WHERE id = $1', [ids[1]]);
  // 00:30 in Algiers is still the day before in UTC
  await db.query(`UPDATE orders SET delivered_at = date_trunc('day', now() - interval '5 days') + interval '23 hours 30 minutes' WHERE id = $1`, [ids[2]]);
  await db.query(`UPDATE orders SET follow_status = 'returned', returned_at = now() - interval '3 days' WHERE id = $1`, [ids[3]]);
  assert.deepEqual(await checkLateNumbers(db, { now }), []);
});

test('two words of an agent on one order at the very same moment: either may count, no false alarm', async () => {
  const e = (await db.query(`SELECT order_id, user_id, at FROM order_events WHERE kind = 'conf_status' AND to_value = 'confirmed' AND user_id IS NOT NULL AND at > now() - interval '20 days' ORDER BY at DESC LIMIT 1`))[0] as any;
  assert.ok(e, 'the demo has a confirmation');
  await db.query(`INSERT INTO order_events (order_id, user_id, kind, to_value, at) VALUES ($1, $2, 'conf_status', 'cancelled', $3)`, [e.order_id, e.user_id, e.at]);
  assert.deepEqual(await checkLateNumbers(db, { now }), []);
  await db.query(`DELETE FROM order_events WHERE order_id = $1 AND user_id = $2 AND to_value = 'cancelled' AND at = $3`, [e.order_id, e.user_id, e.at]);
});

test('a screen that miscounts is found, with its number and the orders’', async () => {
  // the Suivi board forgets a delivered parcel
  const suivi = (s: string) => /^SELECT follow_agent_id AS u, .*count\(\*\)::int AS n FROM sales WHERE follow_status = ANY/.test(s);
  const all = await checkLateNumbers(spoiled(suivi, (rows) => rows.slice(1)), { now });
  const f = all.find((x) => x.what === 'Dashboard › Suivi · livrées')!;
  assert.ok(f && f.shown < f.exact && f.gap === f.exact - f.shown && f.unit === 'n', JSON.stringify(all));
  assert.ok(all.some((x) => x.what === 'Dashboard › Suivi · livrées, par jour'), 'its days too');
  assert.ok(all.every((x) => x.what.startsWith('Dashboard › Suivi')), 'the other screens are right');

  // the same total, but given to somebody else
  const people = [...new Set((await db.query('SELECT id FROM profiles ORDER BY id LIMIT 2')).map((r: any) => num(r.id)))];
  const swapped = await names(spoiled(suivi, (rows) => rows.map((r, i) => (i ? r : { ...r, u: num(r.u) === people[0] ? people[1] : people[0] }))));
  assert.deepEqual(swapped, ['Dashboard › Suivi · livrées, par membre']);

  // the money outside, on the Accueil and with the livreurs
  const money = await checkLateNumbers(spoiled((s) => /AS due_n/.test(s), (rows) => rows.map((r) => ({ ...r, due: num(r.due) + 500 }))), { now });
  assert.deepEqual(money.map((x) => [x.what, x.unit, x.shown - x.exact, x.gap]), [['Accueil › Maintenant · argent dehors', 'da', 500, 500]]);
  assert.deepEqual(await names(spoiled((s) => /AS un_n/.test(s), (rows) => rows.map((r, i) => (i ? r : { ...r, un: num(r.un) + 700 })))), ['Dashboard › Livreurs · argent à verser']);

  // the line says where: here the totals are the same on both sides
  const line = (await checkLateNumbers(spoiled(suivi, (rows) => rows.map((r, i) => (i ? r : { ...r, u: num(r.u) === people[0] ? people[1] : people[0] }))), { now }))[0];
  assert.equal(line.shown, line.exact);
  assert.ok(line.at && line.at.shown !== line.at.exact, JSON.stringify(line));

  // somebody missing from a table: an agent, a company, a livreur, the confirmation's team
  const without = (re: RegExp, keep: (r: any) => boolean) => names(spoiled((s) => re.test(s), (rows) => rows.filter(keep)));
  const top = async (col: string, more = '') => num((await db.query(`SELECT ${col} AS k FROM orders WHERE ${col} IS NOT NULL AND NOT is_exchange AND follow_status = 'delivered' AND delivered_at > now() - interval '25 days' ${more} GROUP BY 1 ORDER BY count(*) DESC LIMIT 1`))[0].k);
  const [agent, company, livreur] = [await top('agent_id'), await top('company_id', `AND company_id IN (SELECT id FROM delivery_companies WHERE active AND kind <> 'own')`), await top('livreur_id')];
  assert.ok((await without(/^WITH ev AS/, (r) => num(r.id) !== agent)).includes('Assistant IA relié › Agents · livrées'));
  assert.ok((await without(/^SELECT id, name FROM delivery_companies/, (r) => num(r.id) !== company)).includes('Sociétés de livraison · livrées'));
  assert.ok((await without(/^SELECT id, name FROM profiles WHERE 'livreur'/, (r) => num(r.id) !== livreur)).includes('Livreurs · livrées'));
  const caller = num((await db.query(`SELECT o.agent_id AS k FROM orders o JOIN profiles p ON p.id = o.agent_id WHERE p.active AND 'confirmation' = ANY(p.roles) AND NOT 'vendeur' = ANY(p.roles) AND o.follow_status = 'delivered' AND o.delivered_at > now() - interval '25 days' AND NOT o.is_exchange GROUP BY 1 ORDER BY count(*) DESC LIMIT 1`))[0].k);
  assert.ok((await without(/^SELECT id, name FROM profiles$/, (r) => num(r.id) !== caller)).includes('Dashboard › Confirmation · livrées'));

  // each number of « Période », and the parcours of Vue d'ensemble, on its own
  for (const [key, what] of [['received', 'reçues'], ['received_todo', 'reçues, à appeler'], ['confirmed', 'confirmées'], ['cancelled', 'annulées'], ['shipped', 'expédiées'], ['shipped_road', 'expédiées, en route'], ['delivered', 'livrées'], ['returned', 'colis revenus'], ['returns', 'retours'], ['cash', 'argent des livrées'], ['cash_products', 'argent des produits']])
    assert.deepEqual(await names(spoiled((s) => /AS cash_products/.test(s), (rows) => rows.map((r) => ({ ...r, [key]: num(r[key]) + 1 })))), [`Accueil › Période · ${what}`]);
  for (const [key, what] of [['called', 'appelées'], ['confirmed', 'confirmées'], ['shipped', 'expédiées'], ['delivered', 'livrées']])
    assert.deepEqual(await names(spoiled((s) => /AS called/.test(s) && /::int AS called/.test(s), (rows) => rows.map((r) => ({ ...r, [key]: num(r[key]) + 1 })))), [`Vue d’ensemble · parcours des reçues, ${what}`]);

  // « Maintenant » and the livreurs' and companies' tables, number by number
  for (const [key, what] of [['to_call', 'à appeler'], ['later', 'rappels plus tard'], ['failed', 'échecs'], ['no_stock', 'sans stock'], ['to_prepare', 'à préparer'], ['prepared', 'prêtes'], ['on_road', 'en route'], ['due_n', 'colis à encaisser']])
    assert.deepEqual(await names(spoiled((s) => /AS due_n/.test(s), (rows) => rows.map((r) => ({ ...r, [key]: num(r[key]) + 1 })))), [`Accueil › Maintenant · ${what}`]);
  for (const [key, what] of [['shipped', 'expédiées'], ['returned', 'retournées'], ['delivered', 'livrées'], ['in_hand', 'en route'], ['in_hand_value', 'valeur en route'], ['uncashed', 'argent dehors'], ['uncashed_n', 'colis à encaisser'], ['cashed', 'argent encaissé'], ['cashed_n', 'colis encaissés'], ['to_bring', 'à rapporter'], ['pickup', 'à ramasser'], ['pickup_value', 'valeur à ramasser']])
    assert.deepEqual(await names(spoiled((s) => /AS pickup_value/.test(s), (rows) => rows.map((r) => ({ ...r, [key]: num(r[key]) + (num(r.k) === company || num(r.k) === livreur ? 1 : 0) })))).then((x) => [...new Set(x)].sort()), [`Livreurs · ${what}`, `Sociétés de livraison · ${what}`]);

  for (const [key, what] of [['treated', 'traitées'], ['confirmed', 'confirmées'], ['delivered', 'livrées'], ['returned', 'retournées']])
    assert.deepEqual(await names(spoiled((s) => /^WITH ev AS/.test(s), (rows) => rows.map((r, i) => (i ? r : { ...r, [key]: num(r[key]) + 5 })))), [`Assistant IA relié › Agents · ${what}`]);
  for (const [key, what] of [['hand', 'en main'], ['bring', 'à rapporter'], ['un_n', 'colis à encaisser'], ['un', 'argent à verser']])
    assert.deepEqual(await names(spoiled((s) => /AS un_n/.test(s), (rows) => rows.map((r, i) => (i ? r : { ...r, [key]: num(r[key]) + 5 })))), [`Dashboard › Livreurs · ${what}`]);

  // a confirmation not counted
  const conf = await names(spoiled((s) => /^SELECT DISTINCT ON \(e\.order_id, e\.user_id\) e\.order_id AS o, e\.user_id AS u, e\.to_value AS s/.test(s), (rows) => rows.filter((r) => r !== rows.find((x) => x.s === 'confirmed'))));
  assert.deepEqual(conf, ['Dashboard › Confirmation · traitées', 'Dashboard › Confirmation · confirmées']);
});

test('read only, all from one moment, and never from the boards’ memory', async () => {
  const seen: string[] = [];
  const spy: Db = {
    query: (s, p) => db.query(s, p),
    tx: (fn) =>
      db.tx((tx) => {
        const t: Db = {
          query: async (s: string, p?: unknown[]) => {
            seen.push(s);
            if (seen.length === 2) {
              await tx.query('SAVEPOINT x');
              await assert.rejects(tx.query('UPDATE stock SET qty = 0'), /read-only/);
              await tx.query('ROLLBACK TO x');
              assert.equal(((await tx.query('SHOW transaction_isolation'))[0] as any).transaction_isolation, 'repeatable read');
            }
            return tx.query(s, p) as any;
          },
          tx: (f) => f(t),
        };
        return fn(t);
      }),
  };
  boardCache.ttlMs = 20_000;
  try {
    await checkLateNumbers(spy, { now });
    const first = seen.length;
    assert.match(seen[0], /REPEATABLE READ, READ ONLY/);
    await checkLateNumbers(spy, { now });
    assert.equal(seen.length, first * 2, 'the second check asked everything again');
  } finally {
    boardCache.ttlMs = 0;
  }
});

test('an empty shop, and one whose team is gone, are compared without a false difference', async () => {
  const { db: empty } = await setup(0);
  assert.deepEqual(await checkLateNumbers(empty, { now }), []);
  const old = Date.now() + (LATE_CHECK_DAYS + 400) * 86_400_000;
  assert.deepEqual(await checkLateNumbers(db, { now: old }), [], 'nothing in the period, the « now » numbers still right');
  await db.query(`UPDATE profiles SET active = false WHERE NOT 'admin' = ANY(roles)`);
  assert.deepEqual(await checkLateNumbers(db, { now }), []);
});

test('the Doctor’s line: never red, a shop not read is said, old or missing nights said', () => {
  const at = Date.parse('2026-12-25T08:00:00Z');
  const rep = { at: at - 3_600_000, shops: 2, failed: ['Autre'], findings: [{ shop: 'Maison Sara', what: 'Dashboard › Suivi · livrées', unit: 'n' as const, shown: 12, exact: 14, gap: 2 }, { shop: 'Maison Sara', what: 'Vue', unit: 'da' as const, shown: 9, exact: 9, gap: 4, at: { key: '2026-12-20', shown: 5, exact: 7 } }] };
  assert.equal(lateItem(null, at).id, 'lateNumbersWaiting');
  assert.deepEqual(lateItem({ ...rep, failed: [], findings: [] }, at), { id: 'lateNumbers', level: 'ok', area: 'data', params: { shops: 2 } });
  assert.deepEqual(lateItem(rep, at), {
    id: 'lateNumbers', level: 'warn', area: 'data', params: { count: 3, shops: 2 },
    list: [{ label: 'Autre · pas pu être comparée cette nuit', n: 0, unit: 'text' }, { label: 'Maison Sara · Dashboard › Suivi · livrées : écran 12, commandes 14', n: 2, unit: 'n' }, { label: 'Maison Sara · Vue : écran 9, commandes 9 (le 20/12 : écran 5, commandes 7)', n: 4, unit: 'da' }],
  });
  assert.deepEqual([lateItem(rep, at + LATE_STALE_MS).id, lateItem(rep, at + LATE_STALE_MS).level], ['lateNumbersOld', 'warn']);
  assert.deepEqual(lateReportFrom(JSON.parse(JSON.stringify(rep))), rep);
  for (const x of [null, 3, {}, { at: 'x' }]) assert.equal(lateReportFrom(x), null);
});
