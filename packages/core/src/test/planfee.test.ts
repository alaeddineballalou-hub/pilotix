// C-08: the main commission of a plan has one formula (`planFee`, @pilotix/shared management-plans.ts). Paie and the
// plan simulator must give the same amount for every method and price; the upsell ways that still differ are D21.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DEFAULT_MANAGEMENT_PLAN, type ManagementPlanConfig, planFee, simulateManagementPlan } from '@pilotix/shared';
import { planFee as payPlanFee, upsellFee as payUpsellFee } from '../modules/pay';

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

// D23 answer A (2 Dec 2026): the two pay systems keep their own upsell rule; no amount moves. The D21/D23 examples,
// pinned both ways: Paie (Caisse › Paie, a shop's agents) and the management plans (`simulateManagementPlan`, also
// read by `planledger.ts` for an agency's bills and its agents' pay).
test('D23 A: Paie and the management plans each keep their upsell amounts (344 / 345 DA, 138 / 276 DA)', () => {
  const up = (method: 'qty' | 'percent', rate: number): ManagementPlanConfig => ({
    ...DEFAULT_MANAGEMENT_PLAN, method: 'percent', rate: 2.5, monthly: 0,
    bonus: { enabled: false, threshold: 100, amount: 0 },
    upsell: { enabled: true, method, rate, trigger: 'delivered', ruleVersion: 2 },
  });
  const price = 4590;
  // « QTY », 2.5 % of 4 590 DA, 3 extra articles: Paie rounds each article (115 × 3), the plans round the total
  const qty = up('qty', 0);
  assert.equal(payUpsellFee(qty, payPlanFee(qty, price).fee, price, 3), 345);
  assert.equal(simulateManagementPlan(qty, { productPrice: price, operations: 0, upsells: 1, incrementalValue: 0, originalQty: 1, deliveredQty: 4 }).upsell, 344);
  // « Pourcentage » 3 % of 4 590 DA, 2 extra articles: Paie pays each extra article, the plans once per upsell
  const pct = up('percent', 3);
  assert.equal(payUpsellFee(pct, payPlanFee(pct, price).fee, price, 2), 276);
  assert.equal(simulateManagementPlan(pct, { productPrice: price, operations: 0, upsells: 1, incrementalValue: 0, originalQty: 1, deliveredQty: 3 }).upsell, 138);
});
