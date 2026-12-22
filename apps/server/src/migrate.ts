// npm run db:migrate   → the platform's tables, then every shop's (shop #1 in "public", the others in shop_<id>)
// npm run db:seed      → creates the first admin (SEED_ADMIN_EMAIL / SEED_ADMIN_PASSWORD) and a default depot
import * as core from '@pilotix/core';
import { Pool } from 'pg';
import { config } from './config';
import { poolTenancy } from './core.service';
import { startSecretBox } from './secretbox';

async function main() {
  // the saved secrets: sealed as they are written, opened as they are read (as in the server)
  startSecretBox(process.env.DATA_KEY, process.env.DATA_KEY_OLD);
  const pool = new Pool({ connectionString: config.databaseUrl, max: 2 });
  const t = poolTenancy(pool);
  const db = t.shop('public');
  if (process.argv[2] === 'seed') {
    await core.seedBase(db, { email: process.env.SEED_ADMIN_EMAIL || 'admin@pilotix.dz', password: process.env.SEED_ADMIN_PASSWORD || '' });
    // the first administrator of the first shop is also the owner of the control room (same e-mail and password)
    await core.bootstrapPlatform(t);
    console.log('Admin ready.');
  } else if (process.argv[2] === 'demo') {
    // Fills an EMPTY database with the demo shop (for testing a server). Never on a real shop: it creates accounts
    // whose password is public (demo-pilotix), so it is refused in production unless asked on purpose.
    if (process.env.NODE_ENV === 'production' && process.env.ALLOW_DEMO_SEED !== '1') throw new Error('Demo data refused in production (set ALLOW_DEMO_SEED=1 only on a test server)');
    const n = Number((await db.query('SELECT count(*)::int AS n FROM orders'))[0].n);
    if (n > 0) throw new Error('Database is not empty');
    await core.seedDemo(db, { orders: Number(process.env.DEMO_ORDERS || 2400), expanded: true });
    await core.seedPilotDemo(db);
    console.log('Demo data created.');
  } else if (process.argv[2] === 'load') {
    // Big synthetic data for local staging (ledger P4-01): new made-up shops load-1… with many orders each, for
    // measuring speed. Their accounts use the demo's public password: never in production, whatever is set.
    // ALLOW_LOAD_SEED=1 is set by scripts/staging-local.sh --big only: a plain « npm run seed:load » does nothing
    if (process.env.NODE_ENV === 'production') throw new Error('Load data refused in production');
    if (process.env.ALLOW_LOAD_SEED !== '1') throw new Error('Load data only on local staging (scripts/staging-local.sh --big sets ALLOW_LOAD_SEED=1)');
    const env = (k: string, d: number) => (process.env[k] ? Number(process.env[k]) : d);
    const d = core.LOAD_DEFAULT;
    const started = Date.now();
    const res = await core.seedLoad(t, {
      shops: env('LOAD_SHOPS', d.shops),
      orders: env('LOAD_ORDERS', d.orders),
      agents: env('LOAD_AGENTS', d.agents),
      couriers: env('LOAD_COURIERS', d.couriers),
      months: env('LOAD_MONTHS', d.months),
    });
    for (const s of res.shops) console.log(`${s.slug} (${s.owner}): ${s.orders} orders, ${s.customers} customers, ${s.items} lines, ${s.events} events`);
    console.log(`Load data created in ${Math.round((Date.now() - started) / 1000)} s.`);
  } else {
    const applied = await core.migrateAll(t);
    const done = Object.entries(applied).filter(([, v]) => v.length);
    console.log(done.length ? done.map(([k, v]) => `${k}: ${v.join(', ')}`).join('\n') : 'Database is up to date.');
    // the old « Boutique démo » goes away for good, with all its made-up data (25 Nov 2026: the demo lives only in the
    // Pilotix artifact). Nothing to do once it is gone; a problem here never stops the server from starting.
    try {
      const gone = await core.removeDemoShops(t);
      if (gone) console.log(`Demo shop removed (${gone}).`);
    } catch (e) {
      console.error(`Demo shop not removed: ${(e as Error).message}`);
    }
  }
  await pool.end();
}

main().catch((e) => {
  console.error(e.message || e);
  process.exit(1);
});
