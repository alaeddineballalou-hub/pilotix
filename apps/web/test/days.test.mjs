// The date button's shortcuts are one rule for every page (the owner, 22 Dec 2026). Before, « Semaine dernière » was
// Saturday–Friday in Publicité and Sunday–Saturday in the livreurs' statistics: two pages, two different weeks.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { daysBefore, shortcutDays, shortcutOf } from '../src/lib/days.ts';

const T = '2026-12-22'; // a Tuesday
const d = (from, to) => ({ from, to });

test('weeks start on Saturday', () => {
  assert.deepEqual(shortcutDays('thisweek', T), d('2026-12-19', T));
  assert.deepEqual(shortcutDays('lastweek', T), d('2026-12-12', '2026-12-18'));
  assert.deepEqual(shortcutDays('thisweek', '2026-12-19'), d('2026-12-19', '2026-12-19'));
  assert.deepEqual(shortcutDays('lastweek', '2026-12-25'), d('2026-12-12', '2026-12-18'));
});

test('days, months and rolling days', () => {
  assert.deepEqual(shortcutDays('yesterday', '2027-01-01'), d('2026-12-31', '2026-12-31'));
  assert.deepEqual(shortcutDays('7d', T), d('2026-12-16', T));
  assert.deepEqual(shortcutDays('30d', T), d('2026-11-23', T));
  assert.deepEqual(shortcutDays('month', T), d('2026-12-01', T));
  assert.deepEqual(shortcutDays('lastmonth', '2027-01-15'), d('2026-12-01', '2026-12-31'));
  assert.deepEqual(shortcutDays('lastmonth', '2028-03-31'), d('2028-02-01', '2028-02-29'));
});

test('« Comparer »: as many days, just before', () => {
  assert.deepEqual(daysBefore(d('2026-12-12', '2026-12-18')), d('2026-12-05', '2026-12-11'));
  assert.deepEqual(daysBefore(d('2027-01-01', '2027-01-01')), d('2026-12-31', '2026-12-31'));
});

test('days chosen by hand are named only when they are a shortcut', () => {
  assert.equal(shortcutOf(shortcutDays('lastweek')), 'lastweek');
  assert.equal(shortcutOf(d('2020-01-03', '2020-01-17')), 'custom');
});
