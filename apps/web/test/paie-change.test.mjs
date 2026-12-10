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

// « Compte à partir du » (the owner's design 5, 10 Dec 2026): only the days not paid yet
test('the days a changed plan may count from: the unpaid start, the 1st of the month, another day up to today', async () => {
  const { fromChoices, fromDay, algiersDay } = await import('../src/pages/caisse/paieChange.ts');
  // paid until 8 Nov (Algiers midnight), today 10 Dec 13:16 Algiers
  const paidUntil = '2026-11-07T23:00:00.000Z';
  const c = fromChoices(paidUntil, NOW);
  assert.equal(c.unpaid, paidUntil);
  assert.equal(c.month, '2026-11-30T23:00:00.000Z', '1 déc., Algiers midnight');
  assert.deepEqual([c.min, c.max], ['2026-11-08', '2026-12-10']);
  // another day: its Algiers midnight, never before the unpaid start
  assert.equal(fromDay('2026-11-20', paidUntil), '2026-11-19T23:00:00.000Z');
  assert.equal(fromDay('2026-11-01', paidUntil), paidUntil);
  assert.equal(algiersDay(Date.parse('2026-11-30T23:30:00.000Z')), '2026-12-01');
});

test('no past day to choose when everything before today is paid; the 1st of the month only after the unpaid start', async () => {
  const { fromChoices } = await import('../src/pages/caisse/paieChange.ts');
  // paid until today's midnight: only « Aujourd'hui »
  const c = fromChoices('2026-12-09T23:00:00.000Z', NOW);
  assert.deepEqual([c.unpaid, c.month, c.min, c.max], [null, null, '2026-12-10', '2026-12-10']);
  // paid until 1 Dec: the unpaid start is the 1st — one choice, not two
  const d = fromChoices('2026-11-30T23:00:00.000Z', NOW);
  assert.deepEqual([d.unpaid, d.month], ['2026-11-30T23:00:00.000Z', null]);
  // paid until 5 Dec: the 1st is paid, never offered
  const e = fromChoices('2026-12-04T23:00:00.000Z', NOW);
  assert.deepEqual([e.unpaid, e.month, e.min], ['2026-12-04T23:00:00.000Z', null, '2026-12-05']);
});
