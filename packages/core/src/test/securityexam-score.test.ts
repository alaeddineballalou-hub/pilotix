// The security exam's score in Doctor (ledger P1-03f, fixes 2 and 3 of P1-03): what is kept of each night's report, and
// when the Doctor's line is green, yellow or red (red = an e-mail and WhatsApp through P0-07). Red only when a point is
// red 2 nights in a row (the night exam or the real site's checks) or failed on the real site; never a guarantee.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { EXAM_KEEP, EXAM_POINTS, examDoctorItem, examKeepAdd, examKeepClean, examKeepOf, examVerdict, type ExamNight, type ExamPointId } from '@pilotix/shared';

const H = 3600_000;
const NOW = Date.parse('2026-12-20T08:00:00Z');
const ALL = Object.keys(EXAM_POINTS) as ExamPointId[];
/** A night report where every point passes but `red` (state given). */
function night(hoursAgo: number, red: Partial<Record<ExamPointId, 'fail' | 'unknown'>> = {}, only?: ExamPointId[]): ExamNight {
  const points: ExamNight['points'] = {};
  for (const id of only ?? ALL) points[id] = red[id] ?? 'pass';
  return { at: new Date(NOW - hoursAgo * H).toISOString(), sha: 'abcdef1', ran: true, scheduled: true, points };
}
const REAL_POINTS: ExamPointId[] = ['https', 'header-csp', 'header-nosniff', 'header-frame', 'header-referrer', 'hidden-env', 'hidden-git', 'hidden-backup', 'hidden-sourcemaps'];
const real = (hoursAgo: number, red: Partial<Record<ExamPointId, 'fail' | 'unknown'>> = {}) => night(hoursAgo, red, REAL_POINTS);

test('all green: « N of 27 known checks passed — not a guarantee », green, no alert', () => {
  const v = examVerdict([night(5), night(29)], [real(4)], NOW);
  assert.equal(v.total, 27);
  assert.equal(v.total, ALL.length);
  assert.equal(v.passed, 27);
  assert.deepEqual(v.red, []);
  assert.equal(v.alert, false);
  const item = examDoctorItem(v);
  assert.deepEqual({ id: item.id, level: item.level }, { id: 'securityExam', level: 'ok' });
  assert.equal(item.params?.passed, 27);
  assert.equal(item.params?.total, 27);
});

test('points not built yet or read by the build only are not counted as passed, and are not red', () => {
  const n = night(5);
  n.points['shop-isolation'] = 'later';
  n.points['text-not-script'] = 'not-read';
  const v = examVerdict([n], [], NOW);
  assert.equal(v.passed, 25);
  assert.deepEqual(v.red, []);
  assert.equal(examDoctorItem(v).level, 'ok');
});

test('a point red one night only: yellow, no alert; red the next night too: red (the alert)', () => {
  const one = examVerdict([night(5, { cors: 'fail' }), night(29)], [real(4)], NOW);
  assert.equal(one.alert, false);
  assert.equal(one.passed, 26);
  assert.deepEqual(one.red, [{ point: 'cors', nights: 1, real: false, failReal: false, inARow: 1 }]);
  assert.equal(examDoctorItem(one).level, 'warn');
  const two = examVerdict([night(5, { cors: 'fail' }), night(29, { cors: 'unknown' })], [real(4)], NOW);
  assert.equal(two.alert, true);
  assert.equal(two.red[0].nights, 2);
  const item = examDoctorItem(two);
  assert.equal(item.level, 'bad');
  assert.equal(item.params?.red, 1);
  assert.deepEqual(item.list, [{ label: `${EXAM_POINTS.cors.subject}`, n: 2, unit: 'n' }]);
});

test('two different points red on two nights is not « the same point 2 nights in a row »', () => {
  const v = examVerdict([night(5, { cors: 'fail' }), night(29, { csrf: 'fail' })], [], NOW);
  assert.equal(v.alert, false);
  assert.equal(examDoctorItem(v).level, 'warn');
});

test('red, green, red is not 2 nights in a row; a gap of more than 48 h breaks the row', () => {
  assert.equal(examVerdict([night(5, { cors: 'fail' }), night(29), night(53, { cors: 'fail' })], [], NOW).alert, false);
  assert.equal(examVerdict([night(5, { cors: 'fail' }), night(5 + 49, { cors: 'fail' })], [], NOW).alert, false);
  assert.equal(examVerdict([night(5, { cors: 'fail' }), night(5 + 47, { cors: 'fail' })], [], NOW).alert, true);
  // a night that broke before its report is not a green night, but not a red one either: the row stops there
  assert.equal(examVerdict([night(5, { cors: 'fail' }), { ...night(29), ran: false, points: {} }, night(53, { cors: 'fail' })], [], NOW).alert, false);
});

test('a point that fails on the real site: red at once (the alert), marked ✗ and pilotix.online', () => {
  const v = examVerdict([night(5)], [real(4, { 'hidden-env': 'fail' })], NOW);
  assert.equal(v.alert, true);
  assert.equal(v.passed, 26);
  const item = examDoctorItem(v);
  assert.equal(item.level, 'bad');
  assert.deepEqual(item.list, [{ label: `${EXAM_POINTS['hidden-env'].subject} · pilotix.online ✗`, n: 1, unit: 'n' }]);
});

test("the real site only showed Cloudflare's robot check (unknown): yellow one night, red the second", () => {
  const one = examVerdict([night(5)], [real(4, { https: 'unknown' }), real(28)], NOW);
  assert.equal(one.alert, false);
  assert.equal(examDoctorItem(one).level, 'warn');
  const two = examVerdict([night(5)], [real(4, { https: 'unknown' }), real(28, { https: 'unknown' })], NOW);
  assert.equal(two.alert, true);
});

test('no night report for more than 36 h (or the run broke): yellow « no report last night », no alert by itself', () => {
  const old = examVerdict([night(40)], [real(4)], NOW);
  assert.equal(old.stale, true);
  assert.equal(old.alert, false);
  assert.deepEqual({ id: examDoctorItem(old).id, level: examDoctorItem(old).level }, { id: 'securityExamStale', level: 'warn' });
  const broke = examVerdict([{ ...night(5), ran: false, points: {} }, night(29)], [], NOW);
  assert.equal(broke.stale, true);
  assert.equal(examDoctorItem(broke).id, 'securityExamStale');
  // an old red never counts as « 2 nights in a row » now
  assert.equal(examVerdict([night(40, { cors: 'fail' }), night(64, { cors: 'fail' })], [], NOW).alert, false);
  // but a real-site failure last night still alerts
  assert.equal(examDoctorItem(examVerdict([night(40)], [real(4, { 'hidden-git': 'fail' })], NOW)).level, 'bad');
});

test('nothing read yet: a grey line, no alert', () => {
  for (const v of [examVerdict(null, null, NOW), examVerdict([], [], NOW)]) {
    assert.equal(v.none, true);
    assert.equal(v.alert, false);
    assert.deepEqual(examDoctorItem(v), { id: 'securityExamNone', level: 'info', area: 'server' });
  }
});

test('what is kept of a report: known points and states only (a tampered report can only turn a point red)', () => {
  const k = examKeepOf(
    { at: 'x', points: { cors: { state: 'pass' }, csrf: { state: 'weird' }, 'made-up': { state: 'fail' }, __proto__: { state: 'pass' }, https: 'pass' }, line: '<script>' },
    '2026-12-20T02:30:00Z',
    'deadbeef',
  );
  assert.deepEqual(k, { at: '2026-12-20T02:30:00.000Z', sha: 'deadbeef', ran: true, scheduled: true, points: { cors: 'pass', csrf: 'unknown', https: 'pass' } });
  assert.deepEqual(examKeepOf(null, '2026-12-20T02:30:00Z', 'not a sha; rm -rf'), { at: '2026-12-20T02:30:00.000Z', sha: null, ran: false, scheduled: true, points: {} });
  assert.deepEqual(examKeepOf('<html>', 'never', null), { at: new Date(0).toISOString(), sha: null, ran: false, scheduled: true, points: {} });
});

test('the kept file: newest first, the last 14 nights, unreadable entries dropped, « did not run » kept as such', () => {
  let kept: unknown = 'not json at all';
  for (let i = 20; i >= 1; i--) kept = examKeepAdd(kept, night(i * 24), NOW);
  const list = kept as ExamNight[];
  assert.equal(list.length, EXAM_KEEP.keep);
  assert.equal(list[0].at, night(24).at);
  assert.ok(list.every((x, i) => i === 0 || Date.parse(list[i - 1].at) > Date.parse(x.at)));
  const mixed = examKeepClean([null, 3, { at: 'never' }, { at: night(2).at, ran: false, points: { cors: 'fail' } }, { at: night(1).at, points: { cors: 'fail', nope: 'fail' } }], NOW);
  assert.deepEqual(mixed.map((x) => [x.ran, x.points]), [[true, { cors: 'fail' }], [false, {}]]);
});

test('a run started by hand never adds a night; only the nightly runs count, one per day (review of P1-03f)', () => {
  const hand = (h: number, red: Partial<Record<ExamPointId, 'fail' | 'unknown'>> = {}) => ({ ...night(h, red), scheduled: false });
  // the night red, then started again by hand 12.5 h earlier or later, red too: one night, yellow
  assert.equal(examVerdict([night(5.5, { cors: 'fail' }), hand(18, { cors: 'fail' })], [], NOW).alert, false);
  assert.equal(examVerdict([hand(1, { cors: 'fail' }), night(13.5, { cors: 'fail' })], [], NOW).alert, false);
  // several runs by hand 8 h apart, all red: never an alert by themselves, shown as 1 night
  const many = examVerdict([hand(2, { cors: 'fail' }), hand(10, { cors: 'fail' }), hand(18, { cors: 'fail' }), night(26)], [], NOW);
  assert.equal(many.alert, false);
  assert.equal(many.red[0].nights, 1);
  // two nightly runs less than 20 h apart (never happens on the schedule) are one night
  assert.equal(examVerdict([night(5, { cors: 'fail' }), night(15, { cors: 'fail' })], [], NOW).alert, false);
  // a run by hand the same night, then the next night red again: 2 nights
  assert.equal(examVerdict([night(4.5, { cors: 'fail' }), hand(7.5, { cors: 'fail' }), night(28.5, { cors: 'fail' })], [], NOW).alert, true);
  // the newest report decides what is red now: a run by hand that passes clears the alert
  assert.equal(examVerdict([hand(2), night(5, { cors: 'fail' }), night(29, { cors: 'fail' })], [], NOW).alert, false);
  // a green run by hand between two red nights does not break them (only nights count)
  assert.equal(examVerdict([night(5, { cors: 'fail' }), hand(15), night(29, { cors: 'fail' })], [], NOW).alert, true);
});

test('a report dated in the future is not believed: it cannot hide real red nights', () => {
  const forged = { ...night(0), at: '2099-01-01T00:00:00.000Z' };
  const v = examVerdict([forged, night(5, { cors: 'fail' }), night(29, { cors: 'fail' })], [], NOW);
  assert.equal(v.alert, true);
  assert.equal(examKeepClean([forged, night(5)], NOW).length, 1);
});
