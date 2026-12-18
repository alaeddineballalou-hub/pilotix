// S-08a: the database's week (Doctor) and each shop's size by shop_id (control room › Serveur, p.health.db).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { dbWeek, dbWeekMarkdown, type DbWeekSample } from '@pilotix/shared';
import { migrate, migrateAll, pgliteTenancy, seedBase } from '../index';
import { DB_COUNT_KEEP_MS, forgetDbCounts, healthDb } from '../platform/dbsize';
import { provisionShop } from '../platform/shops';

const MIN = 60_000;
const NOW = Date.parse('2026-12-18T12:00:00Z');

/** one measure every 10 minutes for `n` measures ending at NOW; `f(i)` gives the counters of measure i */
function series(n: number, f: (i: number) => Partial<DbWeekSample>): DbWeekSample[] {
  return Array.from({ length: n }, (_, i) => ({ at: NOW - (n - 1 - i) * 10 * MIN, db: 1000, ...f(i) }));
}

test('dbWeek: size, growth, cache hit and the busiest hour from the 10-minute measures', () => {
  // 7 days minus one measure: 1000 → 1100 MB; 600 commits per 10 min (1/s), 6000 per 10 min between measures 500 and 506
  const n = 7 * 144 - 1;
  const s = series(n, (i) => ({
    db: 1000 + Math.round((100 * i) / (n - 1)),
    xc: i * 600 + Math.max(0, Math.min(i, 506) - 500) * 5400,
    bh: i * 999,
    br: i,
  }));
  const w = dbWeek(s, NOW);
  assert.equal(w.sizeMb, 1100);
  assert.equal(w.growthMb, 100);
  assert.equal(w.days, 7);
  assert.equal(w.cacheHit, 0.999);
  assert.equal(w.busiestCommitsPerS, 10, 'the hour of 6000 commits per 10 minutes');
  assert.equal(w.busiestAt, new Date(s[500].at).toISOString());
});

test('dbWeek: a counter reset, a gap and old measures are not counted as work', () => {
  const s = series(30, (i) => ({ xc: i < 15 ? i * 600 : (i - 15) * 600, bh: i < 15 ? i * 90 : (i - 15) * 90, br: i < 15 ? i * 10 : (i - 15) * 10 }));
  // a measure 8 days old with a huge counter: outside the week
  s.unshift({ at: NOW - 8 * 86_400_000, db: 1, xc: 0, bh: 0, br: 1e9 });
  const w = dbWeek(s, NOW);
  assert.equal(w.busiestCommitsPerS, 1, 'the reset (counter going down) is skipped, never a negative or a jump');
  assert.equal(w.cacheHit, 0.9);
  assert.equal(w.growthMb, 0, 'the 8-day-old measure is not the start of the week');
  // two measures 3 hours apart (the server was stopped): no hour is covered enough to count
  const gap = dbWeek([{ at: NOW - 3 * 60 * MIN, db: 5, xc: 0 }, { at: NOW, db: 5, xc: 1_000_000 }], NOW);
  assert.equal(gap.busiestCommitsPerS, null);
  assert.equal(gap.cacheHit, null);
  // nothing measured yet (old samples without the counters)
  const none = dbWeek([{ at: NOW, db: null }], NOW);
  assert.deepEqual(none, { sizeMb: null, growthMb: null, days: 0, cacheHit: null, busiestCommitsPerS: null, busiestAt: null });
  assert.match(dbWeekMarkdown(none), /size — · growth — · cache hit — · busiest hour —/);
});

test('dbWeekMarkdown: the weekly file line', () => {
  const line = dbWeekMarkdown(
    { sizeMb: 1840, growthMb: 38, days: 7, cacheHit: 0.99876, busiestCommitsPerS: 14.2, busiestAt: '2026-12-15T09:00:00.000Z' },
    [{ id: 2, name: 'Bébé', rows: 120_000, bytes: 600 * 1048576 }],
  );
  assert.equal(
    line,
    '**Base de données**: size 1,840 MB · growth +38 MB in 7 days · cache hit 99.8 % · busiest hour 14.2 commits/s (2026-12-15T09:00:00.000Z) · biggest shops: Bébé 120,000 rows ≈ 600 MB',
  );
});

test('p.health.db: each shop gets its own rows and bytes by shop_id, not everything to the first shop', async () => {
  const { PGlite } = await import('@electric-sql/pglite');
  const pg = new PGlite();
  try {
    const t = pgliteTenancy(pg as any);
    await migrate(t.shop('public'), (sql) => t.exec('public', sql));
    await seedBase(t.shop('public'), { email: 'karim@bebe.dz', password: 'Karim-Password-1', name: 'Karim' });
    await migrateAll(t);
    const a = await provisionShop(t, { name: 'Boutique A', kind: 'store', planId: null, trialDays: 30, owner: { name: 'Amel', email: 'amel@a.dz' }, password: 'Amel-Password-1', verified: true });
    const b = await provisionShop(t, { name: 'Boutique B', kind: 'store', planId: null, trialDays: 30, owner: { name: 'Bilal', email: 'bilal@b.dz' }, password: 'Bilal-Password-1', verified: true });
    const add = async (schema: string, n: number, tag = '') => {
      const db = t.shop(schema);
      await db.query(`INSERT INTO products (name, sku, price) SELECT 'P' || g || repeat(md5(g::text), 60), $1 || '-' || g, 100 FROM generate_series(1, $2::int) g`, [`${schema}${tag}`, n]);
    };
    await add(a.schema, 3000);
    await add(b.schema, 1000);

    forgetDbCounts();
    const T0 = Date.now();
    const h = await healthDb(t, T0);
    assert.equal(h.partial, false);
    assert.equal(h.countedAt, new Date(T0).toISOString());
    assert.ok(h.total > 0);
    assert.ok(h.tables.length > 0 && h.tables.length <= 6);
    const products = h.tables.find((x) => x.name === 'products');
    assert.ok(products, `products is one of the biggest shared tables here: ${JSON.stringify(h.tables)}`);
    const A = h.shops.find((x) => x.id === a.id)!;
    const B = h.shops.find((x) => x.id === b.id)!;
    assert.ok(A.rows >= 3000 && B.rows >= 1000, `rows counted by shop_id (${A.rows}, ${B.rows})`);
    assert.ok(A.bytes > B.bytes && B.bytes > 0, `A is bigger than B and B is not 0 (${A.bytes}, ${B.bytes})`);
    assert.equal(h.shops[0].id, a.id, 'the biggest first');
    // the counted tables' bytes are shared out over the shops, nothing more
    const shared = h.tables.reduce((s, x) => s + x.bytes, 0);
    const given = h.shops.reduce((s, x) => s + x.bytes, 0);
    assert.ok(given <= shared + h.shops.length, `${given} ≤ ${shared}`);

    // the Serveur page asks every minute: the rows are counted again only after DB_COUNT_KEEP_MS
    await add(b.schema, 5000, '-more');
    const again = await healthDb(t, T0 + 60_000);
    assert.equal(again.shops.find((x) => x.id === b.id)!.rows, B.rows, 'kept: not counted again a minute later');
    assert.equal(again.countedAt, h.countedAt);
    const later = await healthDb(t, T0 + DB_COUNT_KEEP_MS);
    assert.ok(later.shops.find((x) => x.id === b.id)!.rows >= B.rows + 5000, 'counted again after 30 minutes');
    assert.equal(later.shops[0].id, b.id, 'B is now the biggest');
  } finally {
    await pg.close();
  }
});
