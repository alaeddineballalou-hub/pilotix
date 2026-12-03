// S-07a3: the Doctor's line for the change log (WAL) sent off the server — red above 15 minutes of writes outside the
// bucket, never red on a quiet server, the two archive settings compared, the nightly full copy read.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { judgeWal, type WalPgArchiver, type WalShipStatus } from '@pilotix/shared';

const NOW = Date.parse('2026-12-03T12:00:00Z');
const ago = (min: number) => new Date(NOW - min * 60_000).toISOString();
const ship = (o: Partial<WalShipStatus> = {}): WalShipStatus => ({ at: ago(0), ok: true, waiting: 0, oldestWaiting: '', lastSent: ago(1), error: '', archive: 'on', ...o });
const pg = (o: Partial<WalPgArchiver> = {}): WalPgArchiver => ({ mode: 'on', lastArchivedAt: ago(1), lastFailedAt: null, failedWal: null, ...o });

test('off everywhere: no line', () => {
  assert.equal(judgeWal({ ship: null, base: null, pg: pg({ mode: 'off' }), now: NOW }), null);
  assert.equal(judgeWal({ ship: ship({ archive: 'off' }), base: null, pg: pg({ mode: 'off' }), now: NOW }), null);
  assert.equal(judgeWal({ ship: null, base: null, pg: null, now: NOW }), null, 'PGlite / no archiver and no file');
});

test('everything sent a minute ago: green, with the age of the newest WAL sent', () => {
  const r = judgeWal({ ship: ship(), base: null, pg: pg(), now: NOW })!;
  assert.equal(r.level, 'ok');
  assert.equal(r.sentMinutes, 1);
  assert.equal(r.riskMinutes, 0);
  assert.deepEqual(r.problems, []);
});

test('a quiet server: the newest WAL sent hours ago is not a loss (compared with the last write, not the clock)', () => {
  const r = judgeWal({ ship: ship({ lastSent: ago(300) }), base: null, pg: pg({ lastArchivedAt: ago(301) }), now: NOW })!;
  assert.equal(r.level, 'ok');
  assert.equal(r.sentMinutes, 300);
  assert.equal(r.riskMinutes, 0);
});

test('a write archived just now on a quiet server is not red while the next minute sends it', () => {
  const r = judgeWal({ ship: ship({ at: ago(1), lastSent: ago(300) }), base: null, pg: pg({ lastArchivedAt: ago(0.5) }), now: NOW })!;
  assert.equal(r.level, 'ok');
});

test('files waiting: amber under 15 min of risk, red above (the bucket away)', () => {
  const amber = judgeWal({ ship: ship({ ok: false, waiting: 3, oldestWaiting: ago(9), error: 'the bucket did not take the WAL files' }), base: null, pg: pg(), now: NOW })!;
  assert.equal(amber.level, 'warn');
  assert.equal(amber.riskMinutes, 9);
  assert.equal(amber.error, 'the bucket did not take the WAL files');
  assert.ok(amber.problems.includes('shipFailing'));
  const red = judgeWal({ ship: ship({ ok: false, waiting: 5, oldestWaiting: ago(16), lastSent: ago(20) }), base: null, pg: pg(), now: NOW })!;
  assert.equal(red.level, 'bad');
  assert.equal(red.riskMinutes, 16);
});

test('the minute sending stopped (cron gone): quiet → amber, a write archived since → red after 15 min', () => {
  const quiet = judgeWal({ ship: ship({ at: ago(60), lastSent: ago(70) }), base: null, pg: pg({ lastArchivedAt: ago(71) }), now: NOW })!;
  assert.equal(quiet.level, 'warn');
  assert.deepEqual(quiet.problems, ['shipStopped']);
  const lost = judgeWal({ ship: ship({ at: ago(60), lastSent: ago(70) }), base: null, pg: pg({ lastArchivedAt: ago(20) }), now: NOW })!;
  assert.equal(lost.level, 'bad');
  assert.equal(lost.riskMinutes, 20);
});

test('PostgreSQL cannot archive: red', () => {
  const r = judgeWal({ ship: ship(), base: null, pg: pg({ lastArchivedAt: ago(30), lastFailedAt: ago(0), failedWal: '000000010000000000000042' }), now: NOW })!;
  assert.equal(r.level, 'bad');
  assert.ok(r.problems.includes('pgFailing'));
  assert.equal(r.riskMinutes, 30, 'counted from the last success, not 5 min');
  const healed = judgeWal({ ship: ship(), base: null, pg: pg({ lastArchivedAt: ago(1), lastFailedAt: ago(30) }), now: NOW })!;
  assert.equal(healed.level, 'ok', 'an old failure followed by a success is over');
});

test('deploy/.env and PostgreSQL disagree on archive_mode: red both ways', () => {
  const a = judgeWal({ ship: ship(), base: null, pg: pg({ mode: 'off', lastArchivedAt: null }), now: NOW })!;
  assert.equal(a.level, 'bad');
  assert.ok(a.problems.includes('envOnPgOff'));
  const b = judgeWal({ ship: ship({ archive: 'off', lastSent: '' }), base: null, pg: pg(), now: NOW })!;
  assert.equal(b.level, 'bad');
  assert.ok(b.problems.includes('envOffPgOn'));
  assert.ok(!b.problems.includes('shipStopped'));
});

test('PostgreSQL archives but no status file yet: amber (first rollout)', () => {
  const r = judgeWal({ ship: null, base: null, pg: pg({ lastArchivedAt: ago(2) }), now: NOW })!;
  assert.equal(r.level, 'warn');
  assert.ok(r.problems.includes('shipMissing'));
  const late = judgeWal({ ship: null, base: null, pg: pg({ lastArchivedAt: ago(40) }), now: NOW })!;
  assert.equal(late.level, 'warn', 'amber, never red: the server code can be live before the host script writes its first file');
  assert.equal(late.riskMinutes, 0);
});

test('files written before S-07a3 (no archive field, no oldestWaiting) still read', () => {
  const old = { at: ago(0), ok: true, waiting: 0, lastSent: ago(1), error: '' };
  assert.equal(judgeWal({ ship: old, base: null, pg: pg(), now: NOW })!.level, 'ok');
  const waiting = judgeWal({ ship: { ...old, ok: false, waiting: 2, lastSent: ago(25) }, base: null, pg: pg(), now: NOW })!;
  assert.equal(waiting.level, 'bad', 'without oldestWaiting the risk counts from the last good send');
});

test('the nightly full copy: failed → amber, 26 h → amber, 48 h → red, fresh → green', () => {
  const base = (o: Partial<WalShipStatus>) => ship({ lastSent: ago(1), ...o });
  assert.equal(judgeWal({ ship: ship(), base: base({ at: ago(60 * 10) }), pg: pg(), now: NOW })!.level, 'ok');
  const failed = judgeWal({ ship: ship(), base: base({ ok: false, error: 'full copy FAILED' }), pg: pg(), now: NOW })!;
  assert.equal(failed.level, 'warn');
  assert.ok(failed.problems.includes('baseLate'));
  assert.equal(failed.error, 'full copy FAILED');
  assert.equal(judgeWal({ ship: ship(), base: base({ at: ago(60 * 27) }), pg: pg(), now: NOW })!.level, 'warn');
  const old = judgeWal({ ship: ship(), base: base({ at: ago(60 * 49) }), pg: pg(), now: NOW })!;
  assert.equal(old.level, 'bad');
  assert.equal(old.baseHours, 49);
});
