// « Active order » checks outside the duplicate guard (docs/duplication.md §3), pinned for every confirmation × delivery
// status before and after they read the shared predicate (C-03f):
// - a depot cannot be turned off while an active order (`activeDuplicateSql`) still goes through it;
// - a product cannot be deleted while it is in an order not cancelled and not finished (its own, wider rule: it
//   **differs** from `activeDuplicateSql` on purpose and stays so).
import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { call, Ctx, Db } from '../index';
import { EMAILS, setup } from './harness';
import { CONF_CONFIRMED, CONF_STATUSES, FOLLOW_FINAL, FOLLOW_STATUSES } from '@pilotix/shared';

let db: Db;
let admin: Ctx;
let order: number;
before(async () => {
  let as: (email: string) => Promise<Ctx>;
  ({ db, as } = await setup(40));
  admin = await as(EMAILS.admin);
  order = Number((await db.query('SELECT id FROM orders ORDER BY id LIMIT 1'))[0].id);
});

const FOLLOWS: (string | null)[] = [null, ...FOLLOW_STATUSES];
const set = (conf: string, follow: string | null) =>
  db.query('UPDATE orders SET conf_status = $2, follow_status = $3 WHERE id = $1', [order, conf, follow]);

test('a depot cannot be turned off while an active order goes through it, for every status pair', async () => {
  const w: any = await call('admin.warehouses.save', admin, { name: 'Dépôt Actif', wilayaId: 16, commune: 'Alger' });
  await db.query('UPDATE orders SET warehouse_id = $2 WHERE id = $1', [order, w.id]);
  const save = (active: boolean) => call('admin.warehouses.save', admin, { id: w.id, name: 'Dépôt Actif', wilayaId: 16, commune: 'Alger', active });
  let blocked = 0;
  for (const conf of CONF_STATUSES)
    for (const follow of FOLLOWS) {
      await set(conf, follow);
      const active = (CONF_CONFIRMED as string[]).includes(conf) && (follow === null || !(FOLLOW_FINAL as string[]).includes(follow));
      if (active) {
        blocked++;
        await assert.rejects(save(false), /1 commande\(s\) en cours passent encore par ce dépôt/, `${conf} / ${follow}`);
      } else {
        const r: any = await save(false);
        assert.equal(r.active, false, `${conf} / ${follow}`);
        await save(true);
      }
    }
  assert.ok(blocked > 0);
});

test('a product in an order not cancelled and not finished cannot be deleted, for every status pair', async () => {
  const product = Number((await db.query(`INSERT INTO products (name, sku, price) VALUES ('Lampe', 'LAMPE-AO', 2500) RETURNING id`))[0].id);
  await db.query(`INSERT INTO order_items (order_id, product_id, name, qty, unit_price) VALUES ($1, $2, 'Lampe', 1, 2500)`, [order, product]);
  const ref = String((await db.query('SELECT ref FROM orders WHERE id = $1', [order]))[0].ref);
  let active = 0;
  for (const conf of CONF_STATUSES)
    for (const follow of FOLLOWS) {
      await set(conf, follow);
      const isActive = conf !== 'cancelled' && (follow === null || !(FOLLOW_FINAL as string[]).includes(follow));
      if (isActive) active++;
      // the product stays either way (it is in an order); only the reason given differs
      await assert.rejects(
        call('archive.removeProduct', admin, { id: product }),
        isActive ? new RegExp(`produit lié à une commande active \\(${ref}\\)`) : /lié à des commandes ou à un historique/,
        `${conf} / ${follow}`,
      );
    }
  // wider than the duplicate guard: e.g. a « fake » order not sent counts here, not there
  assert.ok(active > CONF_CONFIRMED.length);
});
