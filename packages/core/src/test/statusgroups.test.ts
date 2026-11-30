// One place for each order-status group (ledger C-03a, 30 Nov 2026). The groups live in @pilotix/shared; the copies that
// were written again in core and web now read them. This file pins their values as they were before the move, so a
// change to a group is a deliberate change of this file too (behavior for merchants stays the same).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  CONF_CONFIRMED,
  CONF_DONE_BAD,
  CONF_NEEDS_REASON,
  CONF_STATUSES,
  CONF_TODO,
  FOLLOW_BACK,
  FOLLOW_DELIVERED,
  FOLLOW_FINAL,
  FOLLOW_LOCKED,
  FOLLOW_ON_ROAD,
  FOLLOW_STATUSES,
  FOLLOW_TO_PREPARE,
  SQL_CONF_CONFIRMED,
  SQL_CONF_DONE_BAD,
  SQL_FOLLOW_BACK,
  SQL_FOLLOW_DELIVERED,
  SQL_FOLLOW_FINAL,
  SQL_FOLLOW_ON_ROAD,
  SQL_FOLLOW_TO_PREPARE,
} from '@pilotix/shared';
import { TO_SHIP } from '../modules/delivery';
import { activeDuplicateSql } from '../modules/orderduplicates';
import { RESERVED } from '../modules/stockquery';

const same = (a: readonly string[], b: string[]) => assert.deepEqual([...a].sort(), [...b].sort());

test('confirmation groups keep their values', () => {
  same(CONF_TODO, ['to_check', 'new', 'no_answer', 'busy', 'callback', 'postponed']);
  same(CONF_DONE_BAD, ['cancelled', 'duplicate', 'wrong_number', 'fake']);
  same(CONF_NEEDS_REASON, ['cancelled', 'fake', 'wrong_number']);
  same(CONF_CONFIRMED, ['confirmed', 'no_stock']);
});

test('delivery groups keep their values', () => {
  same(FOLLOW_TO_PREPARE, ['to_prepare', 'prepared']);
  same(FOLLOW_ON_ROAD, ['shipped', 'out_for_delivery', 'failed', 'alert', 'in_exchange']);
  same(FOLLOW_DELIVERED, ['delivered', 'exchanged']);
  same(FOLLOW_BACK, ['returning', 'returned']);
  same(FOLLOW_FINAL, ['delivered', 'returned', 'exchanged', 'lost', 'cancelled']);
  same(FOLLOW_LOCKED, ['shipped', 'out_for_delivery', 'failed', 'alert', 'in_exchange', 'delivered', 'returning', 'returned', 'exchanged', 'lost']);
});

test('every group names real statuses, and the confirmation groups split the list', () => {
  for (const g of [CONF_TODO, CONF_DONE_BAD, CONF_NEEDS_REASON, CONF_CONFIRMED]) for (const s of g) assert.ok(CONF_STATUSES.includes(s), s);
  for (const g of [FOLLOW_TO_PREPARE, FOLLOW_ON_ROAD, FOLLOW_DELIVERED, FOLLOW_BACK, FOLLOW_FINAL, FOLLOW_LOCKED]) for (const s of g) assert.ok(FOLLOW_STATUSES.includes(s), s);
  same([...CONF_TODO, ...CONF_CONFIRMED, ...CONF_DONE_BAD], [...CONF_STATUSES]);
});

test("the depot's TO_SHIP is the shared « to prepare » group", () => {
  assert.equal(TO_SHIP, FOLLOW_TO_PREPARE);
});

// C-03d: the SQL `IN (…)` lists read the groups above. Pinned as the SQL the queries had before the move (spaces after commas aside).
test('SQL lists are the groups, quoted', () => {
  assert.equal(SQL_CONF_CONFIRMED, "'confirmed','no_stock'");
  assert.equal(SQL_CONF_DONE_BAD, "'cancelled','duplicate','wrong_number','fake'");
  assert.equal(SQL_FOLLOW_TO_PREPARE, "'to_prepare','prepared'");
  assert.equal(SQL_FOLLOW_DELIVERED, "'delivered','exchanged'");
  assert.equal(SQL_FOLLOW_BACK, "'returning','returned'");
  assert.equal(SQL_FOLLOW_ON_ROAD, "'shipped','out_for_delivery','failed','alert','in_exchange'");
  assert.equal(SQL_FOLLOW_FINAL, "'delivered','returned','exchanged','lost','cancelled'");
});

test('the duplicate predicate writes the same SQL as before', () => {
  assert.equal(activeDuplicateSql('d'), `d.conf_status IN ('confirmed','no_stock')
  AND (d.follow_status IS NULL OR d.follow_status NOT IN ('delivered','returned','exchanged','lost','cancelled'))`);
});

test('the stock reservation writes the same SQL as before', () => {
  assert.ok(RESERVED.includes("o.conf_status IN ('confirmed','no_stock') AND (o.follow_status IS NULL OR o.follow_status IN ('to_prepare','prepared'))"));
});
