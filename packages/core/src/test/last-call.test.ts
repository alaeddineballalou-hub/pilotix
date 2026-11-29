import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Order } from '@pilotix/shared';
import { call } from '../index';
import { FANOUT } from '../modules/fanout';
import { EMAILS, setup } from './harness';

test('last call comes from call history and the confirmation call timestamp in the order’s own boutique', async () => {
  const [first, second] = await Promise.all([setup(50), setup(50)]);
  try {
    const [owner, other] = await Promise.all([first.as(EMAILS.admin), second.as(EMAILS.admin)]);
    const ids = (await first.db.query<{ id: number }>('SELECT id FROM orders ORDER BY id LIMIT 3')).map((r) => Number(r.id));
    const [called, previous, never] = ids;
    const t0 = new Date(Date.now() - 3_600_000).toISOString();
    const t1 = new Date(Date.now() - 1_800_000).toISOString();
    await first.db.query("UPDATE orders SET conf_status = 'new', follow_status = 'alert', last_call_at = NULL, attempts = 0, next_call_at = NULL WHERE id = ANY($1)", [ids]);
    await first.db.query('DELETE FROM order_events WHERE order_id = ANY($1)', [ids]);
    await second.db.query('UPDATE orders SET last_call_at = NULL WHERE id = $1', [called]);
    await second.db.query('DELETE FROM order_events WHERE order_id = $1', [called]);
    const get = (id: number) => call('orders.get', owner, { id });
    assert.equal((await get(never)).lastRecordedCallAt, null);

    await first.db.query("UPDATE orders SET last_call_at = $2 WHERE id = $1", [previous, t0]);
    assert.equal((await get(previous)).lastRecordedCallAt, t0);

    await first.db.query("INSERT INTO order_events (order_id, at, kind, to_value) VALUES ($1, $2, 'follow_status', 'alert')", [called, t0]);
    await call('orders.logCall', owner, { id: called });
    const dialedAt = (await get(called)).lastRecordedCallAt;
    assert.ok(dialedAt && dialedAt > t1);
    await first.db.query("UPDATE order_events SET at = $2 WHERE order_id = $1 AND kind = 'call'", [called, t1]);
    await call('suivi.callResult', owner, { id: called, result: 'busy' });
    const latest = (await get(called)).lastRecordedCallAt;
    assert.ok(latest && latest > t1);

    await call('suivi.callResult', owner, { id: called, result: 'callback', at: new Date(Date.now() + 3_600_000).toISOString() });
    await first.db.query("UPDATE orders SET updated_at = now() + interval '1 hour' WHERE id = ANY($1)", [ids]);
    const after = await get(called);
    assert.equal(after.lastRecordedCallAt, latest);
    assert.equal(after.lastCallAt, null);
    assert.equal(after.nextCallAt, null);
    assert.equal(after.attempts, 0);
    assert.equal((await get(never)).lastRecordedCallAt, null);
    assert.equal((await call('orders.get', other, { id: called })).lastRecordedCallAt, null);

    const suivi = await call('suivi.list', owner, { tab: 'alertes_encours' });
    assert.equal((suivi.rows as Order[]).find((row) => row.id === called)?.lastRecordedCallAt, latest);

    for (const dir of ['asc', 'desc'] as const) {
      const input = { sub: 'nouvelles', sort: 'last_recorded_call_at', dir, page: 1, pageSize: 50 } as const;
      const list = await call('confirmation.list', owner, input);
      const rows = (list.rows as Order[]).filter((row) => ids.includes(row.id));
      assert.deepEqual(rows.map((row) => row.id), dir === 'asc' ? [previous, called, never] : [called, previous, never]);
      const merged = FANOUT['confirmation.list'].merge([
        { seller: { id: 1, name: 'First shop' }, out: { rows, total: rows.length } },
        { seller: { id: 2, name: 'Second shop' }, out: { rows: [await call('orders.get', other, { id: called })], total: 1 } },
      ], input);
      assert.deepEqual(merged.rows.filter((row: { id: number }) => row.id === called).map((row: { seller: { id: number }; lastRecordedCallAt: string | null }) =>
        [row.seller.id, row.lastRecordedCallAt]), [[1, latest], [2, null]]);
    }
  } finally {
    await Promise.all([first.pg.close(), second.pg.close()]);
  }
});

test('last-call sorting breaks ties consistently across shop pages', () => {
  const lastRecordedCallAt = '2026-11-29T10:00:00.000Z';
  const order = (id: number, createdAt: string) => ({ id, createdAt, lastRecordedCallAt });
  const parts = [
    { seller: { id: 1, name: 'First shop' }, out: { rows: [order(8, '2026-11-28'), order(5, '2026-11-25')], total: 2 } },
    { seller: { id: 2, name: 'Second shop' }, out: { rows: [order(8, '2026-11-27'), order(7, '2026-11-26')], total: 2 } },
  ];
  for (const name of ['confirmation.list', 'orders.list'] as const) {
    const input = { sub: 'nouvelles', sort: 'last_recorded_call_at', dir: 'asc', page: 1, pageSize: 1 };
    const first = FANOUT[name].merge(parts, input).rows[0];
    const second = FANOUT[name].merge(parts, { ...input, page: 2 }).rows[0];
    assert.deepEqual([first.id, first.seller.id, second.id, second.seller.id], [8, 1, 8, 2]);
  }
});
