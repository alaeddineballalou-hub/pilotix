// P4-04: the tests' shared migrated copy (harness.ts › migratedCopy) is the same database as one migrated on its own.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { migrate, MIGRATIONS } from '../index';
import { pgliteDb } from '../pglite';
import { migratedCopy, migratedCopyName, migratedDb, STAMPED } from './harness';

type Pg = { query<T = any>(sql: string): Promise<{ rows: T[] }>; exec(sql: string): Promise<unknown>; close(): Promise<void> };

/** Everything the steps make: tables, columns, constraints, indexes, functions, triggers, policies, roles' grants, rows. */
async function picture(pg: Pg): Promise<Record<string, unknown>> {
  // pg_temp: helpers a step makes for its own session (105_montage); a new session never has them, on a server either
  const own = (c: string) => `${c} NOT IN ('pg_catalog', 'information_schema', 'pg_toast') AND left(${c}, 7) <> 'pg_temp'`;
  const q = async (sql: string) => (await pg.query(sql)).rows;
  const tables = await q(`SELECT table_schema AS s, table_name AS t FROM information_schema.tables WHERE ${own('table_schema')} AND table_type = 'BASE TABLE' ORDER BY 1, 2`);
  const rows: Record<string, unknown> = {};
  const stamped = new Set<string>();
  const times: number[] = [];
  for (const { s, t } of tables as { s: string; t: string }[]) {
    // every row; a time value is listed (table.column) and compared apart: it is when the step ran
    const r = await q(`SELECT to_jsonb(x) AS j FROM "${s}"."${t}" x`);
    rows[`${s}.${t}`] = r
      .map((x: any) => {
        const row = { ...x.j };
        for (const [k, v] of Object.entries(row)) {
          if (typeof v === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d/.test(v)) {
            stamped.add(`${s}.${t}.${k}`);
            times.push(Date.parse(v));
            row[k] = 'time';
          }
        }
        return JSON.stringify(row);
      })
      .sort();
  }
  return {
    stamped: [...stamped].sort(),
    oldest: Math.min(...times),
    tables,
    columns: await q(`SELECT table_schema, table_name, column_name, data_type, column_default, is_nullable FROM information_schema.columns WHERE ${own('table_schema')} ORDER BY 1, 2, 3`),
    constraints: await q(`SELECT n.nspname, c.conrelid::regclass::text AS rel, c.conname, pg_get_constraintdef(c.oid) AS def FROM pg_constraint c JOIN pg_namespace n ON n.oid = c.connamespace WHERE ${own('n.nspname')} ORDER BY 1, 2, 3`),
    indexes: await q(`SELECT schemaname, tablename, indexname, indexdef FROM pg_indexes WHERE ${own('schemaname')} ORDER BY 1, 2, 3`),
    functions: await q(`SELECT n.nspname, p.proname, pg_get_functiondef(p.oid) AS def FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE ${own('n.nspname')} AND p.prokind IN ('f', 'p') ORDER BY 1, 2, 3`),
    triggers: await q(`SELECT tgrelid::regclass::text AS rel, tgname, pg_get_triggerdef(oid) AS def FROM pg_trigger WHERE NOT tgisinternal ORDER BY 1, 2`),
    policies: await q(`SELECT schemaname, tablename, policyname, cmd, qual, with_check FROM pg_policies ORDER BY 1, 2, 3`),
    rls: await q(`SELECT c.oid::regclass::text AS rel, c.relrowsecurity, c.relforcerowsecurity FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE ${own('n.nspname')} AND c.relkind = 'r' ORDER BY 1`),
    sequences: await q(`SELECT schemaname, sequencename, last_value FROM pg_sequences WHERE ${own('schemaname')} ORDER BY 1, 2`),
    roles: await q(`SELECT rolname, rolsuper, rolbypassrls FROM pg_roles WHERE rolname NOT LIKE 'pg\\_%' ORDER BY 1`),
    grants: await q(`SELECT grantee, table_schema, table_name, privilege_type FROM information_schema.role_table_grants WHERE ${own('table_schema')} ORDER BY 1, 2, 3, 4`),
    rows,
  };
}

test('a setup from the shared migrated copy has exactly the database a fresh migrate makes', async () => {
  const { PGlite } = await import('@electric-sql/pglite');
  const dir = mkdtempSync(join(tmpdir(), 'pilotix-copy-test-'));
  try {
    const fresh = new PGlite();
    await migrate(pgliteDb(fresh as any), async (sql) => void (await fresh.exec(sql)));

    const made = await migratedCopy(dir); // first test file: makes and writes the copy
    assert.ok(made, 'the copy is made');
    assert.deepEqual(readdirSync(dir), [`${migratedCopyName()}.tar`], 'one finished file, no half-written part left');
    const read = await migratedCopy(dir); // the next test files: read it
    assert.deepEqual(read, made);

    // what harness.setup does, a day later (the copy's times are old: they get « now » again)
    await new Promise((r) => setTimeout(r, 2000)); // so a time kept from the copy would be older than start - 1 s
    const start = Date.now();
    const { pg: loaded, db } = await migratedDb(read);
    assert.equal((await db.query<{ n: number }>('SELECT count(*)::int AS n FROM schema_migrations'))[0].n, MIGRATIONS.length);
    assert.deepEqual(await migrate(db, async (sql) => void (await loaded.exec(sql))), [], 'no step runs again on the copy');

    const a = await picture(loaded as unknown as Pg);
    const b = await picture(fresh as unknown as Pg);
    assert.deepEqual(b.stamped, STAMPED, 'the steps write the time they ran only in STAMPED (a new one: add it to harness.ts › STAMPED and to migratedDb)');
    assert.ok((a.oldest as number) >= start - 1000, 'every time in a database from the copy is now, not when the copy was made');
    assert.deepEqual({ ...a, oldest: 0 }, { ...b, oldest: 0 });
    await fresh.close();
    await loaded.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the copy is named by the steps, so a changed step makes a new copy, and by the day', () => {
  const today = migratedCopyName('2026-12-16');
  assert.equal(migratedCopyName('2026-12-16'), today);
  assert.notEqual(migratedCopyName('2026-12-17'), today);
  const [name, sql] = MIGRATIONS[MIGRATIONS.length - 1];
  MIGRATIONS[MIGRATIONS.length - 1] = [name, `${sql}\n-- changed`];
  try {
    assert.notEqual(migratedCopyName('2026-12-16'), today);
  } finally {
    MIGRATIONS[MIGRATIONS.length - 1] = [name, sql];
  }
  assert.equal(migratedCopyName('2026-12-16'), today);
});

test('PILOTIX_TEST_FRESH_DB=1 turns the copy off', async () => {
  const before = process.env.PILOTIX_TEST_FRESH_DB;
  process.env.PILOTIX_TEST_FRESH_DB = '1';
  try {
    assert.equal(await migratedCopy(join(tmpdir(), 'pilotix-never-made')), null);
  } finally {
    if (before === undefined) delete process.env.PILOTIX_TEST_FRESH_DB;
    else process.env.PILOTIX_TEST_FRESH_DB = before;
  }
});

test('a test process whose database came from the copy still ends by itself (no Postgres timer left running)', async () => {
  const { spawnSync } = await import('node:child_process');
  const dir = mkdtempSync(join(tmpdir(), 'pilotix-copy-exit-'));
  try {
    const harness = JSON.stringify(require.resolve('./harness'));
    // the child makes the copy, then a database from it, and must end on its own (a stuck one is killed at 60 s)
    const code = `const h = require(${harness}); (async () => { const c = await h.migratedCopy(${JSON.stringify(dir)}); if (!c) process.exit(2); const { db } = await h.migratedDb(c); await db.query('SELECT 1'); })();`;
    const r = spawnSync(process.execPath, ['-e', code], { timeout: 60_000, encoding: 'utf8' });
    assert.equal(r.error, undefined, `the process did not end: ${r.error}`);
    assert.equal(r.status, 0, r.stderr);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
