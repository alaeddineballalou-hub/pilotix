// P2-08: every night, each shop's stock and money compared by core (modules/reconcile.ts, read only: nothing is ever
// corrected). The result is one value of platform.settings, so it survives an update and the website shows what the
// worker found; the Doctor's line is core's `reconcileItem`. Rollback: remove the « reconcile » job (jobs.ts) and the
// `readReconcile` lines of doctor.ts.
// S-10c: right after it, the team boards and the stats compared with the orders (core modules/latecheck.ts, read only too),
// kept the same way under its own key. Rollback: remove `runLateCheck` (jobs.ts) and the `readLateCheck` lines of doctor.ts.
import * as core from '@pilotix/core';
import type { CoreService } from './core.service';
import { doctorState } from './doctor';

const KEY = 'doctor_reconcile';
const LATE_KEY = 'doctor_latenumbers';
/** differences kept (the Doctor shows the first ones) */
const KEEP = 2000;

export async function readReconcile(c: CoreService): Promise<core.ReconcileReport | null> {
  return core.reconcileFrom((await c.t.platform.query(`SELECT value FROM platform.settings WHERE key = $1`, [KEY]))[0]?.value);
}

export async function runReconcile(c: CoreService): Promise<{ shops: number; differences: number; failed: number }> {
  const out: core.ReconcileReport = { at: 0, shops: 0, failed: [], findings: [] };
  for (const ref of await c.jobShops()) {
    if (ref.shop.demo) continue;
    try {
      const r = await core.reconcileShop(ref.db);
      out.shops++;
      out.findings.push(...r.findings.map((f) => ({ ...f, shop: ref.shop.name })));
    } catch (e) {
      out.failed.push(ref.shop.name);
      doctorState.record('warn', 'Doctor', `[${ref.shop.slug}] stock and money check: ${(e as Error).message}`);
    }
  }
  out.at = Date.now();
  const differences = out.findings.length;
  out.findings = out.findings.slice(0, KEEP);
  await save(c, KEY, out);
  return { shops: out.shops, differences, failed: out.failed.length };
}

export async function readLateCheck(c: CoreService): Promise<core.LateReport | null> {
  return core.lateReportFrom((await c.t.platform.query(`SELECT value FROM platform.settings WHERE key = $1`, [LATE_KEY]))[0]?.value);
}

export async function runLateCheck(c: CoreService): Promise<{ shops: number; differences: number; failed: number }> {
  const out: core.LateReport = { at: 0, shops: 0, failed: [], findings: [] };
  for (const ref of await c.jobShops()) {
    if (ref.shop.demo) continue;
    try {
      const found = await core.checkLateNumbers(ref.db);
      out.shops++;
      out.findings.push(...found.map((f) => ({ ...f, shop: ref.shop.name })));
    } catch (e) {
      out.failed.push(ref.shop.name);
      doctorState.record('warn', 'Doctor', `[${ref.shop.slug}] boards and stats check: ${(e as Error).message}`);
    }
  }
  out.at = Date.now();
  const differences = out.findings.length;
  out.findings = out.findings.slice(0, KEEP);
  await save(c, LATE_KEY, out);
  return { shops: out.shops, differences, failed: out.failed.length };
}

const save = (c: CoreService, key: string, value: unknown) =>
  c.t.platform.query(
    `INSERT INTO platform.settings (key, value, updated_at) VALUES ($1, $2, now()) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`,
    [key, JSON.stringify(value)],
  );
