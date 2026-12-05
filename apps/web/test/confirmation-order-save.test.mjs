import assert from 'node:assert/strict';
import { test } from 'node:test';
import { orderSaveAction } from '../src/pages/confirmation/orderSave.ts';

test('a dirty confirmed order can save edits without selecting a status', () => {
  assert.equal(orderSaveAction('confirmed', undefined, true, true), 'edits');
  assert.equal(orderSaveAction('confirmed', 'confirmed', true, true), 'edits');
});

test('an unchanged or locked confirmed order cannot save edits alone', () => {
  assert.equal(orderSaveAction('confirmed', undefined, true, false), null);
  assert.equal(orderSaveAction('confirmed', undefined, false, true), null);
});

test('dirty orders waiting for confirmation still need a status action', () => {
  assert.equal(orderSaveAction('new', undefined, true, true), null);
});

test('new statuses and repeated call attempts keep the existing status action', () => {
  assert.equal(orderSaveAction('confirmed', 'cancelled', true, true), 'status');
  assert.equal(orderSaveAction('confirmed', 'cancelled', false, false), 'status');
  assert.equal(orderSaveAction('try', 'try', true, false), 'status');
  assert.equal(orderSaveAction('busy', 'busy', true, true), null);
});
