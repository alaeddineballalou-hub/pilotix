// C-06f2b2b2b2a: the ranges of Livraison › Préférences (backup company wait, « sans stock » ring, Suivi's stuck days,
// call tries and alert clock) and the Caisse POS limits (ticket header and footer, clôture note) live once in
// `@pilotix/shared › PREFS_LIMITS` / `POS_LIMITS`; the server schemas (prefs.ts, pos.ts) and the pages
// (livraison/Preferences, pos/Settings, pos/Close) read them. Same limits as before the move.
import test from 'node:test';
import assert from 'node:assert/strict';
import { POS_LIMITS, PREFS_LIMITS } from '@pilotix/shared';
import { prefsProcs, RECOMMENDED_PREFS } from '../modules/prefs';
import { posProcs } from '../modules/pos';

const s = (n: number) => 'a'.repeat(n);

test('PREFS_LIMITS and POS_LIMITS keep the limits the server always had', () => {
  assert.deepEqual(JSON.parse(JSON.stringify(PREFS_LIMITS)), {
    backupHoursMin: 1,
    backupHoursMax: 240,
    noStockDaysMin: 1,
    noStockDaysMax: 30,
    stuckDaysMin: 1,
    stuckDaysMax: 30,
    triesCallsMin: 1,
    triesCallsMax: 10,
    triesGapMinutesMin: 0,
    triesGapMinutesMax: 1440,
    clockFirstHoursMin: 0.25,
    clockFirstHoursMax: 48,
    clockSolveHoursMin: 1,
    clockSolveHoursMax: 168,
  });
  assert.deepEqual(JSON.parse(JSON.stringify(POS_LIMITS)), {
    ticketTitleMax: 60,
    ticketPhoneMax: 30,
    ticketAddressMax: 120,
    ticketFooterMax: 120,
    closeNoteMax: 300,
  });
});

test('prefs.set: every number accepts its range and refuses one step outside', () => {
  const L = PREFS_LIMITS;
  const base = RECOMMENDED_PREFS;
  const ok = (over: object) => prefsProcs['prefs.set'].input.safeParse({ ...base, ...over }).success;
  assert.equal(ok({}), true, 'the recommended choices pass');
  const bk = (hours: number) => ok({ privateBackup: { ...base.privateBackup, hours } });
  assert.deepEqual([bk(L.backupHoursMin), bk(L.backupHoursMax), bk(L.backupHoursMin - 1), bk(L.backupHoursMax + 1)], [true, true, false, false]);
  const ns = (noStockDays: number) => ok({ noStockDays });
  assert.deepEqual([ns(L.noStockDaysMin), ns(L.noStockDaysMax), ns(L.noStockDaysMin - 1), ns(L.noStockDaysMax + 1)], [true, true, false, false]);
  const st = (days: number) => ok({ suiviStuck: { days } });
  assert.deepEqual([st(L.stuckDaysMin), st(L.stuckDaysMax), st(L.stuckDaysMin - 1), st(L.stuckDaysMax + 1)], [true, true, false, false]);
  const ca = (calls: number) => ok({ suiviTries: { ...base.suiviTries, calls } });
  assert.deepEqual([ca(L.triesCallsMin), ca(L.triesCallsMax), ca(L.triesCallsMin - 1), ca(L.triesCallsMax + 1)], [true, true, false, false]);
  const gap = (gapMinutes: number) => ok({ suiviTries: { ...base.suiviTries, gapMinutes } });
  assert.deepEqual([gap(L.triesGapMinutesMin), gap(L.triesGapMinutesMax), gap(L.triesGapMinutesMin - 1), gap(L.triesGapMinutesMax + 1)], [true, true, false, false]);
  const fh = (firstHours: number) => ok({ suiviClock: { ...base.suiviClock, firstHours } });
  assert.deepEqual([fh(L.clockFirstHoursMin), fh(L.clockFirstHoursMax), fh(0.24), fh(L.clockFirstHoursMax + 0.01)], [true, true, false, false]);
  const sh = (solveHours: number) => ok({ suiviClock: { ...base.suiviClock, solveHours } });
  assert.deepEqual([sh(L.clockSolveHoursMin), sh(L.clockSolveHoursMax), sh(L.clockSolveHoursMin - 0.01), sh(L.clockSolveHoursMax + 0.01)], [true, true, false, false]);
});

test('pos.settings: the ticket title, phone, address and footer stop at their limit', () => {
  const L = POS_LIMITS;
  const base = { warehouseId: null, into: { cash: null, baridimob: null, card: null }, title: '', phone: '', address: '', footer: '', autoPrint: false };
  const ok = (over: object) => posProcs['pos.settings'].input.safeParse({ ...base, ...over }).success;
  assert.equal(ok({}), true);
  for (const [k, max] of [['title', L.ticketTitleMax], ['phone', L.ticketPhoneMax], ['address', L.ticketAddressMax], ['footer', L.ticketFooterMax]] as const) {
    assert.equal(ok({ [k]: s(max) }), true, `${k} at ${max}`);
    assert.equal(ok({ [k]: s(max + 1) }), false, `${k} at ${max + 1}`);
  }
});

test('pos.close: the clôture note stops at its limit', () => {
  const ok = (note: string) => posProcs['pos.close'].input.safeParse({ counted: 0, note }).success;
  assert.equal(ok(s(POS_LIMITS.closeNoteMax)), true);
  assert.equal(ok(s(POS_LIMITS.closeNoteMax + 1)), false);
});
