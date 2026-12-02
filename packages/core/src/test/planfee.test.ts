// C-08: the main commission of a plan has one formula (`planFee`, @pilotix/shared management-plans.ts). Paie and the
// plan simulator must give the same amount for every method and price; the upsell ways that still differ are D21.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DEFAULT_MANAGEMENT_PLAN, type ManagementPlanConfig, planFee, simulateManagementPlan } from '@pilotix/shared';
import { planFee as payPlanFee } from '../modules/pay';

const plans: ManagementPlanConfig[] = [
  { ...DEFAULT_MANAGEMENT_PLAN, method: 'fixed', rate: 120 },
  { ...DEFAULT_MANAGEMENT_PLAN, method: 'fixed', rate: 99.5 },
  { ...DEFAULT_MANAGEMENT_PLAN, method: 'percent', rate: 2.5 },
  { ...DEFAULT_MANAGEMENT_PLAN, method: 'percent', rate: 7 },
  { ...DEFAULT_MANAGEMENT_PLAN, method: 'tier', tiers: [50, 80, 150] },
  { ...DEFAULT_MANAGEMENT_PLAN, method: 'none', rate: 0 },
  { ...DEFAULT_MANAGEMENT_PLAN, method: 'percent', rate: 0.5 },
];
const prices = [0, 1, 999, 1990, 2000, 2001, 4590, 9999, 10000, 10001, 15000, 19999, 20000, 20001, 33333];

test('Paie and the simulator read the same function', () => {
  assert.equal(payPlanFee, planFee);
});

test('the simulator\'s main commission = planFee × orders, for every method and price', () => {
  for (const p of plans)
    for (const price of prices)
      for (const operations of [0, 1, 7]) {
        const r = simulateManagementPlan(p, { productPrice: price, operations, upsells: 0, incrementalValue: 0 });
        assert.equal(r.main, planFee(p, price).fee * operations, `${p.method} ${p.rate} at ${price} × ${operations}`);
      }
});
