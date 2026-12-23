// P2-09: the full report of each shop's old stock and money differences, on a RESTORED COPY on this PC, never on the
// live server. The address below is fixed: the local staging PostgreSQL (127.0.0.1:55432), and only its two throw-away
// databases. The database itself refuses any write (default_transaction_read_only).
//
//   bash scripts/restore-rehearsal.sh <backup>                 the copy to read (docs/recovery.md)
//   npm run reconcile:report -w @pilotix/server                reads it: « pilotix_restore »
//   npm run reconcile:report -w @pilotix/server -- --staging   reads the demo shop of scripts/staging-local.sh instead
//   bash scripts/restore-rehearsal.sh --drop                   deletes the copy
//
// One file per shop in .staging/reconcile/<day-hour>/ (ignored by git: the repo is public). The screen shows the shops' addresses and
// counts only.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import * as core from '@pilotix/core';
import { Pool } from 'pg';
import { poolTenancy } from './core.service';

/** every month there is: the nightly check looks at the last 12 only */
const ALL_MONTHS = 240;

async function main() {
  const args = process.argv.slice(2);
  const bad = args.find((a) => a !== '--staging');
  if (bad) throw new Error(`unknown option: ${bad} (only --staging)`);
  const name = args.includes('--staging') ? 'pilotix' : 'pilotix_restore';
  const pool = new Pool({ host: '127.0.0.1', port: 55432, user: 'pilotix', password: 'pilotix_staging', database: name, max: 2, options: '-c default_transaction_read_only=on' });
  try {
    if ((await pool.query('SHOW default_transaction_read_only')).rows[0].default_transaction_read_only !== 'on') throw new Error('the database is not read only: stopped');
    const t = poolTenancy(pool);
    const at = new Date(Date.now() + 3_600_000).toISOString().slice(0, 16).replace('T', ' '); // Algiers
    const dir = resolve(__dirname, '../../../.staging/reconcile', at.replace(' ', '-').replace(':', 'h'));
    mkdirSync(dir, { recursive: true });
    let failed = 0;
    // locked and archived shops too: their old differences are the same question (the nightly check skips them)
    for (const s of await core.loadShops(t)) {
      if (s.kind !== 'store' || s.demo) continue;
      try {
        const r = await core.reconcileShop(t.shop(s.schema), { months: ALL_MONTHS, full: true });
        const file = `${s.id}-${s.slug.replace(/[^a-z0-9-]/gi, '_')}.md`;
        writeFileSync(join(dir, file), core.reconcileMarkdown(s.name, r, { at, source: name === 'pilotix' ? 'Boutique de test' : 'Copie de sauvegarde restaurée' }));
        console.log(`${file}: ${core.reconcileTotals(r.findings).n} difference(s)`);
      } catch (e) {
        failed++;
        console.error(`shop ${s.id}: NOT READ — ${(e as Error).message}`);
      }
    }
    console.log(`Reports in ${dir}. Private: never commit them, never send them.`);
    if (failed) throw new Error(`${failed} shop(s) could not be read: the reports are not complete`);
  } finally {
    await pool.end();
  }
}

main().catch((e) => {
  console.error((e as Error).message || e);
  process.exit(1);
});
