// The live server's upgrade for the SAV steps of 12 Dec 2026 (shared tables: every shop's rows in the same tables, ids
// per shop): 164_exchange_tickets gives each exchange parcel its ticket, kind and return lines, from its own shop's
// ticket; 165_fault_per_ticket makes the errors' key (shop_id, order, ticket) — one error per SAV ticket, one line per
// order without a ticket — and the app's « ON CONFLICT » finds it (platform/shared.ts › sharedSql).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { migrateAll, pgliteTenancy, seedBase } from '../index';
import { provisionShop } from '../platform/shops';
import { MIGRATIONS, TENANTIZE_SQL } from '../db';

const OWNER = { email: 'karim@bebe.dz', password: 'Karim-Password-1' };
const KEY = 'ON CONFLICT (order_id, (COALESCE(ticket_id, 0)))';

test('a shared database from before the SAV steps: parcels get their ticket, errors become one per ticket, per shop', async () => {
  const { PGlite } = await import('@electric-sql/pglite');
  const pg = new PGlite();
  try {
    const t = pgliteTenancy(pg);
    const db = t.shop('public');
    await t.exec('public', 'CREATE TABLE schema_migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())');
    for (const [name, sql] of MIGRATIONS) {
      if (name === '164_exchange_tickets') break;
      await t.exec('public', sql);
      await db.query('INSERT INTO schema_migrations (name) VALUES ($1)', [name]);
    }
    await t.exec('public', TENANTIZE_SQL);
    await seedBase(db, { ...OWNER, name: 'Karim' });

    // as on the live server today: a ticket whose parts parcel only it points to, and an order's error line
    const cust = (await db.query(`INSERT INTO customers (name, phone) VALUES ('Sara', '0555111222') RETURNING id`))[0];
    const mk = (exchange: boolean) =>
      db.query(
        `INSERT INTO orders (ref, customer_id, customer_name, phone, wilaya_id, commune, conf_status, subtotal, delivery_fee, discount, total, source, is_exchange)
         VALUES ('PX' || nextval('order_ref_seq'), $1, 'Sara', '0555111222', 16, 'Kouba', 'confirmed', 1000, 0, 0, 1000, 'site', $2) RETURNING id`,
        [cust.id, exchange],
      );
    const orig = Number((await mk(false))[0].id);
    const parcel = Number((await mk(true))[0].id);
    const back = [{ variantId: 7, qty: 1 }];
    const tk = (
      await db.query(
        `INSERT INTO complaints (ref, order_id, customer_name, phone, type, details, status, exchange_order_id, exchange_kind, exchange_back)
         VALUES ('SAV-0001', $1, 'Sara', '0555111222', 'missing', 'vis', 'progress', $2, 'parts', $3::jsonb) RETURNING id`,
        [orig, parcel, JSON.stringify(back)],
      )
    )[0];
    await db.query(`INSERT INTO order_faults (order_id, moment, reason, team, ticket_id, cost) VALUES ($1, 'sav', 'missing_part', 'depot', $2, 0)`, [orig, tk.id]);
    // a parcel its ticket let go (« Rouvrir le ticket »): only its note and its first order still say whose it is
    const letGo = Number((await mk(true))[0].id);
    await db.query(`UPDATE orders SET original_order_id = $2, internal_note = 'SAV SAV-0003 — Même article' WHERE id = $1`, [letGo, orig]);
    const back3 = [{ variantId: 9, qty: 2 }];
    const tk3 = (
      await db.query(
        `INSERT INTO complaints (ref, order_id, customer_name, phone, type, details, status, exchange_order_id, exchange_kind, exchange_back)
         VALUES ('SAV-0003', $1, 'Sara', '0555111222', 'defect', 'roue', 'open', NULL, 'same', $2::jsonb) RETURNING id`,
        [orig, JSON.stringify(back3)],
      )
    )[0];

    const applied = (await migrateAll(t)).public;
    assert.ok(applied.includes('164_exchange_tickets') && applied.includes('165_fault_per_ticket'), applied.join(', '));
    assert.deepEqual((await migrateAll(t)).public, [], 'run once');

    // 164: the parcel keeps its ticket, its kind and what comes back
    const p = (await db.query('SELECT sav_ticket_id, sav_ex_kind, sav_ex_back FROM orders WHERE id = $1', [parcel]))[0];
    assert.equal(Number(p.sav_ticket_id), Number(tk.id));
    assert.equal(p.sav_ex_kind, 'parts');
    assert.deepEqual(p.sav_ex_back, back);
    const g = (await db.query('SELECT sav_ticket_id, sav_ex_kind, sav_ex_back FROM orders WHERE id = $1', [letGo]))[0];
    assert.equal(Number(g.sav_ticket_id), Number(tk3.id), 'the parcel let go: found again by its note');
    assert.equal(g.sav_ex_kind, null, 'its kind unknown (the scan checks its lines)');
    assert.equal(g.sav_ex_back, null);
    assert.ok(back3.length);
    // the views keep every column of orders
    assert.ok((await db.query('SELECT sav_ticket_id FROM ticket_parcels WHERE id = $1', [parcel]))[0]);

    // 165: the key is (shop_id, order, ticket), the old one gone
    const idx = (await pg.query<{ indexdef: string }>(`SELECT indexdef FROM pg_indexes WHERE schemaname = 'public' AND indexname = 'order_faults_order_ticket'`)).rows[0];
    assert.match(idx.indexdef, /UNIQUE INDEX .* \(shop_id, order_id, COALESCE\(ticket_id/);
    const old = await pg.query(`SELECT 1 FROM pg_constraint WHERE conname = 'order_faults_order_id_key'`);
    assert.equal(old.rows.length, 0);

    // the app writes through it: a second ticket of the same order gets its own line, the same ticket updates its own
    const tk2 = (await db.query(`INSERT INTO complaints (ref, order_id, customer_name, phone, type, details, status) VALUES ('SAV-0002', $1, 'Sara', '0555111222', 'defect', 'x', 'open') RETURNING id`, [orig]))[0];
    const write = (ticket: number | null, team: string) =>
      db.query(`INSERT INTO order_faults (order_id, moment, reason, team, ticket_id, cost) VALUES ($1, 'sav', 'other', $2, $3, 0) ${KEY} DO UPDATE SET team = EXCLUDED.team`, [orig, team, ticket]);
    await write(Number(tk2.id), 'produit');
    await write(Number(tk.id), 'confirmation');
    await write(null, 'client');
    await write(null, 'unknown');
    const lines = await db.query('SELECT ticket_id, team FROM order_faults WHERE order_id = $1 ORDER BY id', [orig]);
    assert.deepEqual(
      lines.map((r: any) => [r.ticket_id === null ? null : Number(r.ticket_id), r.team]),
      [
        [Number(tk.id), 'confirmation'],
        [Number(tk2.id), 'produit'],
        [null, 'unknown'],
      ],
    );

    // another shop: the same order number is its own (the key starts with its shop)
    const b = await provisionShop(t, { name: 'Boutique B', kind: 'store', planId: null, trialDays: 30, owner: { name: 'Bilal', email: 'bilal@b.dz' }, password: 'Bilal-Password-1', verified: true });
    const B = t.shop(b.schema);
    await B.query(`INSERT INTO order_faults (order_id, moment, reason, team, cost) VALUES ($1, 'return', 'refused', 'client', 0) ${KEY} DO NOTHING`, [orig]);
    assert.equal((await B.query('SELECT count(*)::int AS n FROM order_faults WHERE order_id = $1', [orig]))[0].n, 1);
    assert.equal((await db.query('SELECT count(*)::int AS n FROM order_faults WHERE order_id = $1', [orig]))[0].n, 3, 'the first shop’s lines unchanged');
  } finally {
    await pg.close();
  }
});
