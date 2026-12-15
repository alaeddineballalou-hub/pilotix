// Rollback rehearsal, database half (ledger P3-06, docs/rollback.md): what happens to a database step that goes wrong,
// and how it is fixed going forward. Run by scripts/rollback-rehearsal.sh against its own throw-away database only
// (DATABASE_URL of the rehearsal, synthetic demo shop). The made-up steps live only in this process: they are pushed
// onto the in-memory list of steps, never written into the code.
//
//   A. A step that fails on the server (the update stops): nothing of it stays (one step = one all-or-nothing run) and it
//      is not written down, so the server runs it again at the next start. Fix: correct that step (the only case where an
//      old step may change, CLAUDE.md « db-step-fix »), it runs once.
//   B. A step that ran but is wrong: putting the old app back does not undo it (it stays written down). Fix: a NEW step at
//      the end that repairs it; the wrong one is never edited.
'use strict';
const { Pool } = require('pg');
const core = require('../packages/core/dist');

const url = process.env.DATABASE_URL || '';
// only the rehearsal's own throw-away database (rollback-rehearsal.sh: port 55443, its made-up password), and only when
// that script started this one: any other database, even a local one or a tunnel, is refused
if (process.env.ROLLBACK_REHEARSAL !== '1' || url !== 'postgres://pilotix:pilotix_rollback@127.0.0.1:55443/pilotix') {
  console.error('rollback-steps: run it only through scripts/rollback-rehearsal.sh (its own database on 127.0.0.1:55443, never a real one)');
  process.exit(2);
}
const pool = new Pool({ connectionString: url, max: 1 });
const q = async (sql, params) => (await pool.query(sql, params)).rows;
const db = { query: q, tx: (fn) => fn(db) };
const exec = async (sql) => {
  await pool.query(sql);
};
// migrateAll runs the shop steps of "public" this way (legacy: the shared-tables pass is its own, not rehearsed here)
const run = () => core.migrate(db, exec, { legacy: true });
const written = async (name) => (await q('SELECT 1 FROM schema_migrations WHERE name = $1', [name])).length === 1;
const exists = async (rel) => (await q('SELECT to_regclass($1) IS NOT NULL AS e', [rel]))[0].e === true;
const column = async (table, col) => (await q(`SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = $1 AND column_name = $2`, [table, col])).length === 1;
let bad = 0;
const check = (ok, what) => {
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${what}`);
  if (!ok) bad++;
};

async function main() {
  const L = core.MIGRATIONS;
  const before = L.length;
  check((await run()).length === 0, 'the real steps are all done already (nothing to apply)');

  // A — fails half-way
  L.push(['zz_rehearsal_a', 'CREATE TABLE IF NOT EXISTS rehearsal_a (id int PRIMARY KEY); SELECT 1/0;']);
  let failed = false;
  const t0 = Date.now();
  try {
    await run();
  } catch (e) {
    failed = /division by zero/.test(e.message);
  }
  check(failed, 'A: the broken step stops the update (as a failed server start)');
  check(!(await exists('rehearsal_a')), 'A: nothing of it stayed (its table was not left half-made)');
  check(!(await written('zz_rehearsal_a')), 'A: it is not written down, so the next start runs it again');
  L[L.length - 1] = ['zz_rehearsal_a', 'CREATE TABLE IF NOT EXISTS rehearsal_a (id int PRIMARY KEY);'];
  const a = await run();
  check(a.join() === 'zz_rehearsal_a' && (await exists('rehearsal_a')) && (await written('zz_rehearsal_a')), 'A: the corrected step runs once and is written down');
  console.log(`     A took ${Date.now() - t0} ms`);

  // B — ran, but wrong: a default that marks every order
  const t1 = Date.now();
  L.push(['zz_rehearsal_b', "ALTER TABLE orders ADD COLUMN IF NOT EXISTS rehearsal_note text DEFAULT 'wrong'"]);
  check((await run()).join() === 'zz_rehearsal_b', 'B: the wrong step ran');
  const marked = Number((await q("SELECT count(*)::int AS n FROM orders WHERE rehearsal_note = 'wrong'"))[0].n);
  const all = Number((await q('SELECT count(*)::int AS n FROM orders'))[0].n);
  check(all > 0 && marked === all, `B: it marked every order (${marked}/${all})`);
  check((await run()).length === 0, 'B: starting again does not run it twice');
  // the fix is a new step at the end; zz_rehearsal_b keeps its text
  L.push(['zz_rehearsal_b_fix', "ALTER TABLE orders ALTER COLUMN rehearsal_note DROP DEFAULT; UPDATE orders SET rehearsal_note = NULL WHERE rehearsal_note = 'wrong'"]);
  check((await run()).join() === 'zz_rehearsal_b_fix', 'B: the forward fix (a new step at the end) ran once');
  const left = Number((await q("SELECT count(*)::int AS n FROM orders WHERE rehearsal_note = 'wrong'"))[0].n);
  const def = (await q("SELECT column_default FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'orders' AND column_name = 'rehearsal_note'"))[0]?.column_default ?? null;
  check(left === 0 && def === null, 'B: every order repaired and the wrong default gone');
  check((await written('zz_rehearsal_b')) && (await written('zz_rehearsal_b_fix')), 'B: both steps stay written down (history kept)');
  console.log(`     B took ${Date.now() - t1} ms (${all} orders)`);

  // leave the rehearsal's own steps in place: the app put back after this must not mind unknown names in the list
  check(await column('orders', 'rehearsal_note'), 'the made-up column is still there for the next start');
  L.length = before;
  await pool.end();
  if (bad) {
    console.error(`rollback-steps: ${bad} check(s) failed`);
    process.exit(1);
  }
  console.log('rollback-steps: all checks passed');
}

main().catch(async (e) => {
  console.error(e);
  await pool.end().catch(() => {});
  process.exit(1);
});
