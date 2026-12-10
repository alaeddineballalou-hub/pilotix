// A plan given in Paie is « Affecté » (the owner, 10 Dec 2026: the plan cards said « Libre » for a plan Adel had). Its
// card says so and it is locked like an old contract's: its holders keep the copy they were given (pay_plan_terms), so
// new prices would reach nobody — it is duplicated instead. Taken away from everyone, it is free again, and deleting it
// keeps its history (it is archived, never a database error).
import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { DEFAULT_MANAGEMENT_PLAN } from '@pilotix/shared';
import { call, Ctx, Db } from '../index';
import { EMAILS, setup } from './harness';

let db: Db;
let as: (email: string) => Promise<Ctx>;

before(async () => {
  ({ db, as } = await setup(40));
});

test('a plan given in Paie is « Affecté »: locked until nobody has it, then archived with its history', async () => {
  const admin = await as(EMAILS.admin);
  const rpc = (name: string, input: unknown = {}) => call(name, admin, input) as Promise<any>;
  const config = { ...structuredClone(DEFAULT_MANAGEMENT_PLAN), agentTask: 'confirmation' as const, method: 'fixed' as const, trigger: 'delivered' as const, rate: 100 };
  const made = await rpc('management.planSave', { name: 'Plan donné (test)', kind: 'agent', configuration: config });
  const blocked = async () => ((await rpc('management.plans')).blockedPlanIds as number[]).includes(made.id);
  assert.equal(await blocked(), false, 'nobody has it: « Libre »');

  const samira = Number((await db.query('SELECT id FROM profiles WHERE email = $1', [EMAILS.conf]))[0].id);
  await rpc('pay.assign', { personId: samira, task: 'confirmation', planId: made.id });
  assert.equal(await blocked(), true, 'given in Paie: « Affecté »');
  await assert.rejects(rpc('management.planSave', { id: made.id, name: 'Plan donné (test)', kind: 'agent', configuration: { ...config, rate: 200 } }), /dupliquez/);
  await assert.rejects(rpc('management.planDelete', { id: made.id }), /toujours affecté/);
  await assert.rejects(rpc('management.planArchive', { id: made.id }), /affectations actives/);

  // taken away from her: free again; deleting it archives it (her history keeps the plan)
  await rpc('pay.assign', { personId: samira, task: 'confirmation', planId: null });
  assert.equal(await blocked(), false, 'nobody has it any more: « Libre »');
  await rpc('management.planSave', { id: made.id, name: 'Plan donné (test)', kind: 'agent', configuration: { ...config, rate: 200 } });
  assert.deepEqual(await rpc('management.planDelete', { id: made.id }), { ok: true, archived: true });
  assert.equal((await db.query('SELECT count(*)::int AS n FROM pay_plan_terms WHERE plan_id = $1', [made.id]))[0].n, 1, 'her history is untouched');
});
