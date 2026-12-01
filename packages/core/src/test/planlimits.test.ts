// C-06c: the payment-plan and bonus input limits live once in `@pilotix/shared › PLAN_LIMITS`; the server schemas and
// the web editors read them. Same limits as before the move: these values and edges must not drift.
import test from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_MANAGEMENT_PLAN, PLAN_LIMITS, validatePriceBrackets } from '@pilotix/shared';
import { managementPlanProcs } from '../modules/managementplans';
import { bonusProcs } from '../modules/bonusrules';

test('PLAN_LIMITS keeps the limits the server always had', () => {
  assert.deepEqual({ ...PLAN_LIMITS }, { amountMax: 10_000_000, percentMax: 100, nameMax: 100, rangesMax: 100, bonusThresholdMax: 1_000_000 });
});

test('management.planSave accepts each limit and refuses one past it', () => {
  const schema = managementPlanProcs['management.planSave'].input;
  const plan = (over: object = {}, name = 'Plan') => ({ kind: 'agent', name, configuration: { ...structuredClone(DEFAULT_MANAGEMENT_PLAN), ...over } });
  const ok = (v: unknown) => schema.safeParse(v).success;
  assert.equal(ok(plan({ rate: PLAN_LIMITS.amountMax })), true);
  assert.equal(ok(plan({ rate: PLAN_LIMITS.amountMax + 1 })), false);
  assert.equal(ok(plan({ monthly: PLAN_LIMITS.amountMax + 1 })), false);
  assert.equal(ok(plan({}, 'x'.repeat(PLAN_LIMITS.nameMax))), true);
  assert.equal(ok(plan({}, 'x'.repeat(PLAN_LIMITS.nameMax + 1))), false);
  const bonus = (threshold: number) => plan({ bonus: { enabled: false, threshold, amount: 0 } });
  assert.equal(ok(bonus(PLAN_LIMITS.bonusThresholdMax)), true);
  assert.equal(ok(bonus(PLAN_LIMITS.bonusThresholdMax + 1)), false);
  const ranges = (n: number) => plan({ method: 'tier', ranges: Array.from({ length: n }, (_, i) => ({ from: i * 10, to: i === n - 1 ? null : i * 10 + 9, amount: 1 })) });
  assert.equal(ok(ranges(PLAN_LIMITS.rangesMax)), true);
  assert.equal(ok(ranges(PLAN_LIMITS.rangesMax + 1)), false);
});

test('price brackets use the same amount and count limits', () => {
  assert.equal(validatePriceBrackets([{ from: 0, to: null, amount: PLAN_LIMITS.amountMax }]), null);
  assert.equal(validatePriceBrackets([{ from: 0, to: null, amount: PLAN_LIMITS.amountMax + 1 }]), 'Tranche invalide');
  const many = Array.from({ length: PLAN_LIMITS.rangesMax + 1 }, (_, i) => ({ from: i, to: i === PLAN_LIMITS.rangesMax ? null : i, amount: 0 }));
  assert.match(validatePriceBrackets(many)!, /Entre 1 et 100/);
});

test('bonus requests, bonuses and bonus offers keep the same limits', () => {
  const req = bonusProcs['partners.requestBonus'].input;
  const save = bonusProcs['management.bonusSave'].input;
  const offer = bonusProcs['management.bonusOfferAgent'].input;
  const b = { name: 'x'.repeat(PLAN_LIMITS.nameMax), trigger: 'delivered', threshold: PLAN_LIMITS.bonusThresholdMax, amount: PLAN_LIMITS.amountMax };
  assert.equal(req.safeParse({ linkId: 1, ...b }).success, true);
  assert.equal(req.safeParse({ linkId: 1, ...b, amount: PLAN_LIMITS.amountMax + 1 }).success, false);
  assert.equal(req.safeParse({ linkId: 1, ...b, threshold: PLAN_LIMITS.bonusThresholdMax + 1 }).success, false);
  assert.equal(save.safeParse({ kind: 'agent', ...b }).success, true);
  assert.equal(save.safeParse({ kind: 'agent', ...b, name: 'x'.repeat(PLAN_LIMITS.nameMax + 1) }).success, false);
  assert.equal(offer.safeParse({ linkId: 1, bonusId: 1, agentId: 1, amount: PLAN_LIMITS.amountMax }).success, true);
  assert.equal(offer.safeParse({ linkId: 1, bonusId: 1, agentId: 1, amount: PLAN_LIMITS.amountMax + 1 }).success, false);
});
