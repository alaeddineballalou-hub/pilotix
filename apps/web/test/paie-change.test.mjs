// Caisse › Paie › « Changer » (the owner, 10 Dec 2026: « why I can not change the plan »): the saved plan shows on the
// person's line at once, with the red « sans plan » alert following, before the board is read again.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { boardWithPlans } from '../src/pages/caisse/paieChange.ts';

const plan = (id, name, task) => ({ id, name, task, config: { method: 'fixed' } });
const held = (task, name, planId) => ({ task, name, planId, config: { method: 'fixed' }, since: '2026-12-01T00:00:00.000Z' });
const board = () => ({
  people: [
    { id: 1, name: 'Adel ODJ', required: ['confirmation'], plans: [held('confirmation', 'Agent de confirmation', 10)], missing: [] },
    { id: 2, name: 'Moh', required: ['superviseur'], plans: [held('confirmation', 'Agent de confirmation', 10), held('superviseur', 'Plan Agent superviseur', 30)], missing: [] },
  ],
  plans: [plan(10, 'Agent de confirmation', 'confirmation'), plan(11, 'Plan de confirmation', 'confirmation'), plan(30, 'Plan Agent superviseur', 'superviseur')],
  alerts: { noPlan: [], notReceived: [] },
});
const NOW = '2026-12-10T12:16:02.000Z';

test('a new plan replaces the old one on the line at once', () => {
  const b = boardWithPlans(board(), 1, { confirmation: 11 }, NOW);
  assert.deepEqual(b.people[0].plans.map((x) => [x.task, x.name, x.planId, x.since]), [['confirmation', 'Plan de confirmation', 11, NOW]]);
  assert.deepEqual(b.people[0].missing, []);
  assert.deepEqual(b.alerts.noPlan, []);
  // the others stay as they were
  assert.deepEqual(b.people[1], board().people[1]);
});

test('a required plan taken away shows « sans plan » and the red alert', () => {
  const b = boardWithPlans(board(), 2, { superviseur: null }, NOW);
  assert.deepEqual(b.people[1].plans.map((x) => x.task), ['confirmation']);
  assert.deepEqual(b.people[1].missing, ['superviseur']);
  assert.deepEqual(b.alerts.noPlan, [{ id: 2, name: 'Moh', createdBy: null, missing: ['superviseur'] }]);
});

test('giving the plan back clears the red alert', () => {
  const gone = boardWithPlans(board(), 2, { superviseur: null }, NOW);
  const back = boardWithPlans(gone, 2, { superviseur: 30 }, NOW);
  assert.deepEqual(back.people[1].missing, []);
  assert.deepEqual(back.alerts.noPlan, []);
});

test('a plan unknown to the board, or made for another job, changes nothing', () => {
  assert.deepEqual(boardWithPlans(board(), 1, { confirmation: 999 }, NOW).people[0], board().people[0]);
  assert.deepEqual(boardWithPlans(board(), 1, { confirmation: 30 }, NOW).people[0], board().people[0]);
  assert.deepEqual(boardWithPlans(board(), 42, { confirmation: 11 }, NOW), board());
});
