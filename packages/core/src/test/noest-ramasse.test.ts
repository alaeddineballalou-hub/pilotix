// NOEST « Colis Ramassé » (validation_collect_colis) = NOEST has the parcel: it leaves Dépôt › Dispatchées
// (the owner, 8 Dec 2026: PX2003 Djanet and PX2109 Tindouf stayed there days after NOEST picked them up).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ADAPTERS } from '../couriers/adapters';
import { companyHasIt } from '../modules/delivery';

test('NOEST « Colis Ramassé » means NOEST has the parcel', () => {
  const to = ADAPTERS.noest.statuses.validation_collect_colis;
  assert.equal(to, 'shipped');
  assert.equal(companyHasIt({ status: 'Colis Ramassé' }, to), true);
});

test('NOEST before pickup still means the parcel is at the depot', () => {
  for (const k of ['upload', 'customer_validation']) assert.equal(companyHasIt({ status: k }, ADAPTERS.noest.statuses[k]), false);
});
