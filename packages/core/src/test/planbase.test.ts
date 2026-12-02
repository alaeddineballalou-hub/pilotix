// C-05b (D13 answer A): the control room's « Menus » tree of a shop starts from the same list as the server's rule
// (`shopFeatures`): a partner (confirmation agency, marketer) has no plan, so everything; a store its plan's list.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { featureOn } from '@pilotix/shared';
import { planBaseFeatures, shopFeatures, type Shop } from '../platform/shops';

const plan = { features: ['commandes', 'produits'], system: false };
const shop = (x: Partial<Shop>): Shop => ({ primary: false, kind: 'store', plan, featuresOn: [], featuresOff: [], ...x }) as unknown as Shop;

test('a partner starts from everything, like the server', () => {
  for (const kind of ['agency', 'marketer'] as const) {
    const s = shop({ kind } as Partial<Shop>);
    assert.deepEqual(planBaseFeatures(s), ['*']);
    assert.ok(featureOn(shopFeatures(s), 'sav'), `${kind}: the server gives a menu (SAV) its « plan » does not list`);
  }
});

test('a store starts from its plan; the primary shop and a system plan from everything', () => {
  assert.deepEqual(planBaseFeatures(shop({})), ['commandes', 'produits']);
  assert.equal(featureOn(shopFeatures(shop({})), 'sav'), false);
  assert.deepEqual(planBaseFeatures(shop({ primary: true })), ['*']);
  assert.deepEqual(planBaseFeatures(shop({ plan: { features: [], system: true } } as unknown as Partial<Shop>)), ['*']);
});

test('the tree and the server agree for every kind of shop', () => {
  for (const s of [shop({}), shop({ kind: 'agency' } as Partial<Shop>), shop({ primary: true }), shop({ featuresOff: ['produits'], featuresOn: ['sav'] })]) {
    const tree = planBaseFeatures(s);
    for (const k of ['commandes', 'produits', 'sav', 'scanner'])
      assert.equal(featureOn(shopFeatures(s), k), featureOn(tree, k) ? !s.featuresOff.includes(k) : s.featuresOn.includes(k), `${s.kind} ${k}`);
  }
});
