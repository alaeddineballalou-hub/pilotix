// The night's meta-sync job and a shop that never linked Meta (the owner, 9 Dec 2026, choice 1): meta-review-3 failed
// every night (« Meta n’est pas connecté ») and the Doctor sent a red alert. The job now skips such a shop; a person who
// presses « Actualiser » without Meta still gets the sentence that says how to link it.
import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { call, Ctx, ServerHooks } from '../index';
import { EMAILS, setup } from './harness';

let as: (email: string, server?: ServerHooks) => Promise<Ctx>;
let db: any;
const server: ServerHooks = { courier: async () => ({}), meta: async () => ({}), hashPassword: async (p: string) => p, dellal: async () => ({}) } as unknown as ServerHooks;
before(async () => {
  ({ as, db } = await setup(20));
  await db.query(`DELETE FROM settings WHERE key = 'meta'`);
});

test('the night job: a shop without Meta is skipped, not an error', async () => {
  const r: any = await call('ads.sync', await as(EMAILS.admin, server), { from: '2026-12-06', to: '2026-12-09', auto: true });
  assert.equal(r.ok, true);
  assert.equal(r.skipped, 'no-meta');
});

test('« Actualiser » by a person without Meta: still the sentence that says how to link it', async () => {
  await assert.rejects(call('ads.sync', await as(EMAILS.admin, server), { from: '2026-12-06', to: '2026-12-09' }), /Meta n’est pas connecté/);
});
