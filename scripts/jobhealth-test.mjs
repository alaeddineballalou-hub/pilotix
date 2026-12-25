// Check of the Doctor's job backlog, failed jobs per day and courier sync delay (ledger S-15c; built server in
// apps/server/dist). No server, no Redis, no database: the Doctor's own state, with the clock given.
//   1. failed jobs: counted per Algiers day, red above 20 a day or 3 in a row (D17), a good run ends a streak
//   2. courier sync delay: per shop and company, red above 60 min (D17), forgotten when no longer synced
//   3. backlog: waiting jobs and the oldest wait, with their thresholds
//   4. kept across a restart (the Redis copy of S-15a), old copies still read, no personal data
//   5. S-11d: each failed job kept 7 days with its shop, its reason and its tries; the received messages' queues
//   6. S-14b: the outside services stopped (breaker): now, per day, from both processes, across a restart
//   node scripts/jobhealth-test.mjs
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(join(ROOT, 'apps/server/package.json'));
require('reflect-metadata');
let failed = 0;
function check(cond, label, extra) {
  console.log(`${cond ? '✓' : '✗'} ${label}${!cond && extra !== undefined ? ` — ${JSON.stringify(extra).slice(0, 400)}` : ''}`);
  if (!cond) failed++;
}
const step = (s) => console.log(`→ ${s}`);
const MIN = 60_000;
const H = 60 * MIN;
const D = 24 * H;

const doc = require(join(ROOT, 'apps/server/dist/doctor.js'));
const item = (s, id, backlog = null, now = Date.now()) => s.healthItems(backlog, now).find((i) => i.id === id);
/** The Algiers day of a moment (midnight at 23:00 UTC). */
const algiersDay = (t) => new Date(t + H).toISOString().slice(0, 10);
// 12:00 Algiers today (11:00 UTC): far from the day's edges
const noon = (() => {
  const d = new Date(Date.now() + H);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), 11, 0, 0);
})();

// ---------------------------------------------------------------- 1. failed jobs
step('failed jobs: per day, in a row');
{
  const T = doc.JOB_HEALTH;
  check(T.failsBad === 20 && T.streakBad === 3 && T.courierBad === 60 * MIN, 'the thresholds are the owner’s (D17: 20 a day, 3 in a row, 60 min)');

  const s = new doc.DoctorState();
  check(item(s, 'jobFails', null, noon).level === 'ok' && item(s, 'jobFails', null, noon).params.count === 0, 'no failure: ok, 0');
  // 20 failures, each shop once (no streak): not red yet
  for (let i = 0; i < 20; i++) s.jobShop('sheets-sync', `shop-${i}`, false, noon);
  let it = item(s, 'jobFails', null, noon);
  check(it.level === 'warn' && it.params.count === 20 && it.params.inRow === 0, '20 failures today, none in a row: warn, not red', it);
  s.jobShop('sheets-sync', 'shop-20', false, noon);
  it = item(s, 'jobFails', null, noon);
  check(it.level === 'bad' && it.params.count === 21, '21 failures today: red (more than 20)', it);
  check(it.list?.some((l) => l.label === 'sheets-sync (24 h)' && l.n === 21), 'the list says which job failed and how often', it.list);

  const r = new doc.DoctorState();
  r.jobShop('courier-sync', 'boutique-a', false, noon);
  r.jobShop('courier-sync', 'boutique-a', false, noon + MIN);
  check(item(r, 'jobFails', null, noon).level === 'ok', '2 in a row for one shop (2 today): not red');
  r.jobShop('courier-sync', 'boutique-a', true, noon + 2 * MIN);
  r.jobShop('courier-sync', 'boutique-a', false, noon + 3 * MIN);
  r.jobShop('courier-sync', 'boutique-a', false, noon + 4 * MIN);
  check(item(r, 'jobFails', null, noon).level === 'ok' && item(r, 'jobFails', null, noon).params.streak === 2, 'a good run in between ends the streak');
  r.jobShop('courier-sync', 'boutique-a', false, noon + 5 * MIN);
  it = item(r, 'jobFails', null, noon);
  check(it.level === 'bad' && it.params.inRow === 1 && it.params.streak === 3, '3 in a row for one shop: red', it);
  check(it.list?.[0]?.label === 'courier-sync · boutique-a' && it.list[0].n === 3, 'the list names the job and the shop first', it.list);
  // another shop failing does not make boutique-a's streak longer
  r.jobShop('courier-sync', 'boutique-b', false, noon + 6 * MIN);
  check(r.streakList().find((x) => x.label === 'courier-sync · boutique-a').n === 3, 'each shop has its own streak');
  // review: a shop the job no longer runs (asleep, stopped) does not stay red for ever
  const q = new doc.DoctorState();
  for (let i = 0; i < 3; i++) q.jobShop('notify-run', 'gone-shop', false, noon + i * MIN);
  q.jobShop('sheets-sync', 'gone-shop', false, noon);
  check(item(q, 'jobFails', null, noon).level === 'bad', '3 in a row for a shop: red');
  q.jobRunDone('notify-run', ['other-shop']);
  check(item(q, 'jobFails', null, noon).params.inRow === 0 && q.streakList().some((x) => x.label === 'sheets-sync · gone-shop'), 'the next run without that shop forgets its streak (only for that job)', q.streakList());

  const w = new doc.DoctorState();
  w.job('partitions', false, 'boom', noon);
  w.job('partitions', false, 'boom', noon + MIN);
  w.job('partitions', false, 'boom', noon + 2 * MIN);
  check(item(w, 'jobFails', null, noon).level === 'bad' && item(w, 'jobFails', null, noon).params.count === 3, 'a whole job failing 3 times in a row: red');
  w.job('partitions', true, undefined, noon + 3 * MIN);
  check(item(w, 'jobFails', null, noon).level === 'ok' && item(w, 'jobFails', null, noon).params.count === 3, 'its good run ends the streak; the day still counts its 3 failures');

  // the Algiers day: 23:30 Algiers yesterday and 00:30 Algiers today are two days
  const d = new doc.DoctorState();
  d.jobShop('notify-run', 'x', false, noon - 12.5 * H);
  d.jobShop('notify-run', 'y', false, noon - 11.5 * H);
  it = item(d, 'jobFails', null, noon);
  check(it.params.count === 1 && it.params.yesterday === 1, 'counted per Algiers day (midnight at 23:00 UTC)', it.params);

  // « Résolu » on the jobs: the streaks start again, the day keeps its count
  r.resetJobs();
  it = item(r, 'jobFails', null, noon);
  check(it.level === 'warn' && it.params.streak === 0 && it.params.count === 6, '« Résolu »: no streak left (no longer red), the day’s 6 failures stay (warn: more than 5)', it.params);

  // made-up names are not kept
  const n = new doc.DoctorState();
  n.jobShop('Not A Job!', 'shop', false, noon);
  n.jobShop('notify-run', 'shop with spaces', false, noon);
  check(item(n, 'jobFails', null, noon).params.count === 0, 'a name that is not a job or a shop is not counted');
}

// ---------------------------------------------------------------- 2. courier sync delay
step('courier sync delay: per shop and company');
{
  const s = new doc.DoctorState();
  const t0 = s.startedAt + 10 * MIN;
  check(item(s, 'courierDelay', null, t0).level === 'info', 'no courier sync yet: info (nothing to judge)');
  s.courierShop('boutique-a', [{ company: 'ZR Express' }, { company: 'Yalidine' }], true, t0);
  check(item(s, 'courierDelay', null, t0).level === 'ok' && item(s, 'courierDelay', null, t0).params.companies === 2, 'both synced: ok');
  // ZR keeps failing, Yalidine syncs
  for (let m = 5; m <= 65; m += 5) s.courierShop('boutique-a', [{ company: 'ZR Express', error: '401 Unauthorized, appeler 0661234567' }, { company: 'Yalidine' }], m % 30 === 0, t0 + m * MIN);
  let it = item(s, 'courierDelay', null, t0 + 31 * MIN);
  check(it.level === 'warn' && it.params.min === 31, '31 min without a good sync: warn', it);
  it = item(s, 'courierDelay', null, t0 + 60 * MIN);
  check(it.level === 'warn', 'exactly 60 min: not red yet (D17: more than 60)', it);
  it = item(s, 'courierDelay', null, t0 + 61 * MIN);
  check(it.level === 'bad' && it.params.min === 61 && it.params.count === 1, '61 min: red, one company late', it);
  check(it.list?.[0]?.label.startsWith('boutique-a · ZR Express · 401 Unauthorized') && it.list[0].n === 61, 'the list says the shop, the company and its last error', it.list);
  check(!JSON.stringify(it).includes('0661234567'), 'no phone number in the Doctor (the error is masked)', it.list);
  // ZR syncs again
  s.courierShop('boutique-a', [{ company: 'ZR Express' }], false, t0 + 70 * MIN);
  check(item(s, 'courierDelay', null, t0 + 71 * MIN).level === 'ok', 'a good sync puts it back to ok');

  // the shop's whole call failed: its companies are late, not forgotten
  const f = new doc.DoctorState();
  const t1 = f.startedAt + MIN;
  f.courierShop('boutique-b', [{ company: 'NOEST' }], true, t1);
  for (let m = 5; m <= 90; m += 5) f.courierShop('boutique-b', null, m % 30 === 0, t1 + m * MIN);
  f.courierRunDone(['boutique-b']);
  check(item(f, 'courierDelay', null, t1 + 90 * MIN).level === 'bad', 'the shop’s whole sync failing for 90 min: red (not forgotten)');

  // the fast run (webhook companies left out) does not forget them; the full run does forget a removed company
  const g = new doc.DoctorState();
  const t2 = g.startedAt + MIN;
  g.courierShop('boutique-c', [{ company: 'ZR Express' }, { company: 'Yalidine' }], true, t2);
  g.courierShop('boutique-c', [{ company: 'Yalidine' }], false, t2 + 5 * MIN);
  check(g.courierDelays(t2 + 6 * MIN).length === 2, 'a fast run that leaves ZR out (its webhook) keeps it');
  g.courierShop('boutique-c', [{ company: 'Yalidine' }], true, t2 + 30 * MIN);
  check(g.courierDelays(t2 + 31 * MIN).map((d) => d.label).join() === 'boutique-c · Yalidine', 'a full run without ZR (removed by the shop) forgets it');
  // a shop asleep (not looked at by the run) is forgotten, not late
  g.courierShop('boutique-d', [{ company: 'ZR Express' }], true, t2);
  g.courierRunDone(['boutique-c']);
  check(!g.courierDelays(t2 + 120 * MIN).some((d) => d.label.startsWith('boutique-d')), 'a shop the run did not look at (asleep, stopped) is forgotten');
}

// ---------------------------------------------------------------- 3. backlog
step('backlog: waiting jobs, oldest wait');
{
  const s = new doc.DoctorState();
  const b = (waiting, min) => item(s, 'jobBacklog', { waiting, active: 3, delayed: 30, oldestWaitMs: min === null ? null : min * MIN }, noon);
  check(item(s, 'jobBacklog', null, noon) === undefined, 'no queue read (no Redis): no backlog line');
  check(b(0, null).level === 'ok' && b(29, 4).level === 'ok', 'a few waiting, a short wait: ok');
  check(b(30, 0).level === 'warn' && b(2, 5).level === 'warn', '30 waiting, or the oldest waiting 5 min: warn');
  check(b(100, 0).level === 'bad' && b(1, 15).level === 'bad', '100 waiting, or the oldest waiting 15 min: red');
  check(b(40, 7).params.waiting === 40 && b(40, 7).params.min === 7, 'the numbers for the sentence');
}

// ---------------------------------------------------------------- 4. across a restart
step('kept across a restart');
{
  const a = new doc.DoctorState();
  const now = Date.now();
  a.jobShop('courier-sync', 'boutique-a', false, now - 2 * MIN);
  a.jobShop('courier-sync', 'boutique-a', false, now - MIN);
  a.job('sheets-sync', false, 'x', now - MIN);
  a.courierShop('boutique-a', [{ company: 'ZR Express', error: 'timeout' }], true, now - 2 * H);
  a.courierShop('boutique-a', [{ company: 'ZR Express', error: 'timeout' }], false, now - MIN);
  const snap = JSON.parse(JSON.stringify(a.snapshot(now)));
  const b = new doc.DoctorState(); // « the new server »
  b.jobShop('courier-sync', 'boutique-a', false, now);
  b.restore(snap, now);
  // each one on its own day: a run just after midnight has some of them yesterday (CI, 26 Dec 2026, 00:00:56 Algiers)
  const at = [now - 2 * MIN, now - MIN, now - MIN, now].map(algiersDay);
  const adds = (day) => b.failsOf(day).reduce((x, f) => x + f.n, 0) === at.filter((x) => x === day).length;
  check(adds(algiersDay(now)) && adds(algiersDay(now - 2 * MIN)), 'the day’s failures add up (3 before + 1 since)', [...new Set(at)].map((day) => [day, b.failsOf(day)]));
  check(b.streakList().find((x) => x.label === 'courier-sync · boutique-a').n === 1, 'a streak seen since the start is newer and wins', b.streakList());
  const c = new doc.DoctorState();
  c.restore(snap, now);
  check(c.streakList().find((x) => x.label === 'courier-sync · boutique-a').n === 2 && c.streakList().find((x) => x.label === 'sheets-sync').n === 1, 'the streaks come back', c.streakList());
  const dl = c.courierDelays(now);
  check(dl.length === 1 && dl[0].error === 'timeout', 'the courier companies come back with their last error', dl);
  check(dl[0].ms <= now - c.startedAt + 1000, 'a sync from before the start is counted from the start (a long stop is not a late sync)', dl);
  check(item(c, 'courierDelay', null, c.startedAt + 61 * MIN).level === 'bad', '…and turns red 60 min after the start if still not synced');

  // a copy written before S-15c (no new fields), a broken one, old days
  const old = new doc.DoctorState();
  old.restore({ v: 1, at: now, seen: [], jobs: [] }, now);
  check(item(old, 'jobFails', null, now).params.count === 0, 'a copy written before S-15c is still read');
  const bad = new doc.DoctorState();
  bad.restore({ v: 1, at: now, seen: [], jobs: [], fails: [['2020-01-01', [['notify-run', 99]]], ['nope', 3], [new Date(now + H).toISOString().slice(0, 10), [['Bad Name', 5], ['notify-run', -4], ['notify-run', 'x']]]], streaks: [['x', 'y'], 7, ['Bad|x', 9]], couriers: [['no-bar', {}], ['s|c', { firstSeenAt: 'x' }], ['s|old', { firstSeenAt: now - 2 * D, lastSeenAt: now - 2 * D, lastOkAt: null }]] }, now);
  check(item(bad, 'jobFails', null, now).params.count === 0 && bad.streakList().length === 0 && bad.courierDelays(now).length === 0, 'malformed, too old or made-up entries are left out');
}

// ---------------------------------------------------------------- 5. failed jobs kept (S-11d)
step('failed jobs kept: which job, which shop, why, how many tries');
{
  const { readyAt, oldestWait } = require(join(ROOT, 'apps/server/dist/queuewait.js'));
  const s = new doc.DoctorState();
  s.jobShop('courier-sync', 'boutique-a', false, noon, 'ZR 401 pour 0661234567 (colis 12)');
  s.jobShop('courier-sync', 'boutique-a', false, noon + 5 * MIN, 'ZR 401 pour 0661234567 (colis 13)');
  s.jobShop('courier-sync', 'boutique-b', false, noon + 6 * MIN, 'timeout');
  s.job('partitions', false, 'disk full', noon + 7 * MIN);
  let l = s.failedList(noon + 8 * MIN);
  const of = (x, name, shop) => x.find((f) => f.name === name && f.shop === shop);
  check(l.length === 3 && l[0].name === 'partitions' && l[0].shop === null && l[0].why === 'disk full', 'the newest first; a whole job has no shop', l);
  const a = of(l, 'courier-sync', 'boutique-a');
  check(a.count === 2 && a.tries === 2 && a.firstAt === noon && a.lastAt === noon + 5 * MIN && a.okAt === null, 'the same failure (another number in it) is one line: 2 times, 2 in a row', a);
  check(a.why.startsWith('ZR 401') && !JSON.stringify(l).includes('0661234567'), 'its reason, without the phone number', a);
  s.jobShop('courier-sync', 'boutique-a', true, noon + 10 * MIN);
  l = s.failedList(noon + 11 * MIN);
  check(of(l, 'courier-sync', 'boutique-a').okAt === noon + 10 * MIN && of(l, 'courier-sync', 'boutique-b').okAt === null && of(l, 'partitions', null).okAt === null, 'a good run says it works again, for that job and that shop only', l);
  s.jobShop('courier-sync', 'boutique-a', false, noon + 15 * MIN, 'ZR 401 pour 0661234567 (colis 14)');
  const back = of(s.failedList(noon + 16 * MIN), 'courier-sync', 'boutique-a');
  check(back.okAt === null && back.count === 3 && back.tries === 1, 'failing again: open again, a new row of tries', back);

  // a received message given up: counted in the day, never « in a row »
  const h = new doc.DoctorState();
  h.hookFailed('adIssues', 'boutique-a', 'database away', 10, noon);
  h.hookFailed('incoming', null, 'cut 5 times', 1, noon);
  check(of(h.failedList(noon), 'hook-ad-issues', 'boutique-a')?.tries === 10 && of(h.failedList(noon), 'hook-incoming', null), 'a received message given up: its kind, its shop, its tries', h.failedList(noon));
  check(item(h, 'jobFails', null, noon).params.count === 2 && item(h, 'jobFails', null, noon).params.streak === 0, 'counted in the day’s failures');

  // kept 7 days, 300 lines
  check(s.failedList(noon + 6 * D).length === 3 && s.failedList(noon + 8 * D).length === 0, 'kept 7 days, then forgotten');
  const m = new doc.DoctorState();
  for (let i = 0; i < 350; i++) m.jobShop('notify-run', `shop-${i}`, false, noon + i * 1000, 'x');
  const kept = m.failedList(noon + 400_000);
  check(kept.length === 300 && kept.at(-1).shop === 'shop-50', '300 lines at most: the oldest go first', [kept.length, kept.at(-1)]);

  // across a restart
  const now = Date.now();
  const before = new doc.DoctorState();
  before.jobShop('sheets-sync', 'boutique-a', false, now - 3 * MIN, 'quota');
  before.hookFailed('incoming', 'boutique-a', 'away', 10, now - 2 * MIN);
  const snap = JSON.parse(JSON.stringify(before.snapshot(now)));
  const after = new doc.DoctorState();
  after.jobShop('sheets-sync', 'boutique-a', false, now, 'quota');
  after.restore(snap, now);
  const r = of(after.failedList(now), 'sheets-sync', 'boutique-a');
  check(r.count === 2 && r.firstAt === now - 3 * MIN && r.lastAt === now && after.failedList(now).length === 2, 'they come back after a restart, the same failure still one line', after.failedList(now));
  const junk = new doc.DoctorState();
  junk.restore({ v: 1, at: now, seen: [], jobs: [], failed: [null, 3, { name: 'Bad Name', why: 'x', firstAt: now, lastAt: now }, { name: 'notify-run', why: 'x', firstAt: now - 8 * D, lastAt: now - 8 * D }, { name: 'notify-run', why: 'x', firstAt: now, lastAt: now + H }, { name: 'notify-run', firstAt: now, lastAt: now }] }, now);
  check(junk.failedList(now).length === 0, 'malformed, too old or future lines are left out', junk.failedList(now));

  // the website shows the worker's, and only its own received messages (never its old timer lines)
  const web = new doc.DoctorState();
  web.jobShop('auto-run', 'old-line', false, now - MIN, 'before the switch');
  web.hookFailed('leads', 'boutique-w', 'Redis away', 1, now - MIN);
  const both = doc.combinedDoctor(web, snap, 'web', now).failedList(now).map((f) => f.name).sort().join();
  check(both === 'hook-incoming,hook-leads,sheets-sync', 'the website and the worker as one', both);
  const day = doc.combinedDoctor(web, snap, 'web', now).failsOf(algiersDay(now - MIN)).map((f) => f.job).sort().join();
  check(day.includes('hook-leads') && !day.includes('auto-run'), 'the day’s failures count the website’s own lost messages (not its old timer lines)', day);

  // a run that did no work says nothing about an earlier failure
  const k = new doc.DoctorState();
  k.job('pilot-ai-night', false, 'boom', noon);
  k.job('pilot-ai-night', true, undefined, noon + MIN, false);
  check(k.failedList(noon + MIN)[0].okAt === null, 'only started, or left out: the failure is not said to be over');
  k.job('pilot-ai-night', true, undefined, noon + 2 * MIN);
  check(k.failedList(noon + 2 * MIN)[0].okAt === noon + 2 * MIN, 'a real good run says it');

  // jobs.ts gives each shop's failure its reason
  const src = readFileSync(join(ROOT, 'apps/server/src/jobs.ts'), 'utf8');
  check((src.match(/jobShop\((?:job\.name|'[a-z-]+'), ref\.shop\.slug, (?:false|why === undefined), undefined, /g) ?? []).length === 3 && !/jobShop\([^)]*false\)/.test(src), 'jobs.ts: no shop’s failure without its reason');

  // the received messages' queues in the backlog alert: judged on the oldest wait, not on how many
  const q = (waiting, min) => [{ name: 'hooks', waiting, active: 1, delayed: 2, oldestWaitMs: min === null ? null : min * MIN }];
  const none = { waiting: 0, active: 0, delayed: 5, oldestWaitMs: null };
  const bl = (hooks) => s.healthItems(none, noon, hooks).find((i) => i.id === 'jobBacklog');
  check(bl(q(400, 0)).level === 'ok' && bl(q(400, 0)).params.waiting === 400 && bl(q(400, 0)).params.delayed === 7, '400 messages at once, none waiting: ok', bl(q(400, 0)));
  check(bl(q(1, 5)).level === 'warn' && bl(q(1, 15)).level === 'bad' && bl(q(1, 15)).params.min === 15, 'a message waiting 5 min: warn; 15 min: red');

  // since when a job waits
  const t = noon;
  check(readyAt({ timestamp: t, opts: { delay: 4000 }, attemptsMade: 0 }) === t + 4000, 'a job waits from the time it was due');
  check(readyAt({ timestamp: t, opts: { backoff: { type: 'exponential', delay: 2000 } }, attemptsMade: 3, processedOn: t + 60_000 }) === t + 68_000, 'one tried again: from the end of its pause, not from its first try');
  // (BullMQ gives the newest first unless asked for the oldest)
  const big = Array.from({ length: 300 }, (_, i) => ({ timestamp: t - i * 1000, opts: {}, attemptsMade: 0 }));
  const far = await oldestWait({ getJobs: async (_types, from, to, asc) => (asc ? [...big].reverse() : big).slice(from, to + 1) }, 0, t);
  check(far === 299_000, 'the oldest of a long queue, not the oldest of the newest 200', far);
  const w = await oldestWait({ getJobs: async () => [undefined, { timestamp: t - 60 * MIN, opts: {}, attemptsMade: 0 }] }, t - 10 * MIN, t);
  check(w === 10 * MIN, 'a wait from before the start counts from the start', w);
}

// ---------------------------------------------------------------- 6. the services stopped (S-14b)
step('services stopped: now, and how many times per day');
{
  const zr = 'api.zrexpress.app';
  const dayOf = (t) => new Date(t + H).toISOString().slice(0, 10);
  const open = (at, service = zr) => ({ service, kind: 'open', at, until: at + 2 * MIN });
  const s = new doc.DoctorState();
  check(s.breakerList(noon).length === 0, 'nothing stopped: an empty list');
  const c0 = s.changes;
  s.breaker(open(noon - D));
  s.breaker({ service: zr, kind: 'closed', at: noon - D + 3 * MIN, until: null });
  s.breaker(open(noon));
  check(s.changes === c0 + 3, 'each one is written down at the next save');
  let b = s.breakerList(noon + MIN)[0];
  check(b.state === 'open' && b.until === new Date(noon + 2 * MIN).toISOString() && b.okAt === null, 'stopped now: until when; the earlier recovery is not said', b);
  check(JSON.stringify(b.days) === JSON.stringify([{ day: dayOf(noon), n: 1 }, { day: dayOf(noon - D), n: 1 }]), 'its stops per day, today first', b.days);
  check(s.breakerList(noon + 3 * MIN)[0].state === 'trying', 'the 2 minutes over: the next call is the test');
  s.breaker({ service: zr, kind: 'again', at: noon + 3 * MIN, until: noon + 5 * MIN });
  b = s.breakerList(noon + 4 * MIN)[0];
  check(b.state === 'open' && b.days[0].n === 1, 'a test call that fails goes on with the same stop, not a new one', b);
  check(s.breakerList(noon + 2 * H)[0].state === 'closed', 'nobody called it for an hour: no longer said to be stopped');
  s.breaker({ service: zr, kind: 'closed', at: noon + 6 * MIN, until: null });
  b = s.breakerList(noon + 7 * MIN)[0];
  check(b.state === 'closed' && b.okAt === new Date(noon + 6 * MIN).toISOString(), 'answering again, since when', b);
  s.breaker(open(noon - H, 'api.b.com'));
  s.breaker(open(noon + 7 * MIN, 'api.c.com'));
  check(s.breakerList(noon + 8 * MIN).map((x) => x.service).join() === 'api.c.com,' + zr + ',api.b.com', 'the ones stopped now first, then the newest', s.breakerList(noon + 8 * MIN));
  check(s.breakerList(noon + 6 * D).length === 3 && s.breakerList(noon + 7 * D).length === 0, 'kept 7 days, then forgotten');
  const m = new doc.DoctorState();
  for (let i = 0; i < 130; i++) m.breaker(open(noon + i, 'h' + i + '.com'));
  check(m.breakerList(noon + 200).length === 100 && m.breakerList(noon + 200)[0].service === 'h129.com', '100 services at most: the oldest go first');

  // an outage of 9 days: a test call every 30 minutes, never answered
  const long = new doc.DoctorState();
  long.breaker(open(noon - 9 * D));
  for (let t = noon - 9 * D + 30 * MIN; t <= noon; t += 30 * MIN) {
    long.breaker({ service: zr, kind: 'again', at: t, until: t + 2 * MIN });
    if (t === noon - D) long.breakerList(t);
  }
  b = long.breakerList(noon + MIN)[0];
  check(b?.state === 'open' && b.days.length === 7 && b.days.every((d) => d.n === 1) && b.lastOpenAt === new Date(noon - 9 * D).toISOString(), 'a stop that lasts: once on each day, since its start', b);
  const lost = new doc.DoctorState();
  lost.breaker({ service: zr, kind: 'again', at: noon, until: noon + 2 * MIN });
  check(lost.breakerList(noon + MIN)[0]?.state === 'open', 'a service forgotten and still down comes back');

  // both processes
  const now = Date.now();
  const web = new doc.DoctorState();
  const worker = new doc.DoctorState();
  web.breaker(open(now - 1000));
  web.breaker({ service: zr, kind: 'closed', at: now - 500, until: null });
  worker.breaker(open(now - 2000));
  worker.breaker(open(now - 2000, 'api.w.com'));
  const snap = JSON.parse(JSON.stringify(worker.snapshot(now)));
  for (const [role, own, peer] of [['web', web, snap], ['worker', worker, JSON.parse(JSON.stringify(web.snapshot(now)))]]) {
    const l = doc.combinedDoctor(own, peer, role, now).breakerList(now);
    const z = l.find((x) => x.service === zr);
    check(l.length === 2 && z.state === 'open' && z.days.reduce((n, d) => n + d.n, 0) === 2, role + ': both processes’ stops, stopped in one = stopped', l);
  }
  check(doc.combinedDoctor(web, { ...snap, breakers: undefined }, 'web', now).breakerList(now).length === 1, 'a copy written before S-14b is still read');
  const junk = new doc.DoctorState();
  junk.restore({ v: 1, at: now, seen: [], jobs: [], breakers: [null, 3, ['x y', { lastOpenAt: now, days: { [dayOf(now)]: 1 } }], ['a.com', { lastOpenAt: now + H, days: { [dayOf(now)]: 1 } }], ['b.com', { lastOpenAt: now, days: { nope: 4, '2020-01-01': 2, [dayOf(now)]: 'x' } }], ['c.com', { lastOpenAt: now, days: 7, openUntil: now + 9 * D }]] }, now);
  check(junk.breakerList(now).length === 0, 'malformed, too old or future entries are left out', junk.breakerList(now));

  // this server's own breaker reaches its Doctor
  const { breakerAsk } = require(join(ROOT, 'packages/core/dist/breaker.js'));
  for (let i = 0; i < 5; i++) breakerAsk('api.fake.com').fail();
  check(doc.doctorState.breakerList().find((x) => x.service === 'api.fake.com')?.state === 'open', 'the breaker of this process tells this process’s Doctor');
  const src = readFileSync(join(ROOT, 'apps/server/src/doctor.ts'), 'utf8');
  check(src.includes('state.restore(callsGoOn(JSON.parse(raw)))'), 'a restarted process starts with every service called again');
  const again = new doc.DoctorState();
  again.restore(doc.callsGoOn(snap), now);
  check(again.breakerList(now).every((x) => x.state === 'closed' && x.days[0].n === 1), 'after a restart: the count kept, nothing said to be stopped', again.breakerList(now));
}

console.log(failed ? `\n${failed} check(s) failed` : '\nall passed');
process.exit(failed ? 1 : 0);
