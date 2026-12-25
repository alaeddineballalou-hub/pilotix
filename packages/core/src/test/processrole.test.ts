// S-11a: one switch puts the background jobs in their own process (PROCESS_ROLE: all | web | worker). Unset = today's
// server, the website and the jobs together, unchanged.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { processRole, PROCESS_ROLES, roleParts } from '../processrole';

const ROOT = join(__dirname, '..', '..', '..', '..');
const read = (f: string) => readFileSync(join(ROOT, f), 'utf8').replace(/\r\n/g, '\n');

test('processrole: unset or empty is « all », the live server as before', () => {
  assert.equal(processRole(undefined), 'all');
  assert.equal(processRole(''), 'all');
  assert.equal(processRole('  '), 'all');
  assert.deepEqual(roleParts('all'), { http: true, jobs: true });
});

test('processrole: web serves the website only, worker runs the jobs only', () => {
  assert.equal(processRole('web'), 'web');
  assert.equal(processRole(' Worker '), 'worker');
  assert.deepEqual(roleParts('web'), { http: true, jobs: false });
  assert.deepEqual(roleParts('worker'), { http: false, jobs: true });
  // every role runs something, and the jobs run in exactly one of web / worker
  for (const r of PROCESS_ROLES) assert.ok(roleParts(r).http || roleParts(r).jobs);
  assert.notEqual(roleParts('web').jobs, roleParts('worker').jobs);
});

test('processrole: a typo stops the start (never the jobs twice, never none)', () => {
  for (const bad of ['wroker', 'jobs', 'both', 'web,worker', '1']) assert.throws(() => processRole(bad), /PROCESS_ROLE must be one of all, web, worker/);
});

test('processrole: the server reads the switch where it matters', () => {
  const config = read('apps/server/src/config.ts');
  assert.match(config, /processRole: processRole\(process\.env\.PROCESS_ROLE\)/);
  const jobs = read('apps/server/src/jobs.ts');
  // the web process: the Doctor's backlog is read, then nothing else (no Worker, no timer) — the check comes before both
  const probe = jobs.indexOf('setBacklogProbe(async');
  const gate = jobs.indexOf('if (!core.roleParts(config.processRole).jobs)');
  const worker = jobs.indexOf('this.worker = new Worker(');
  const timers = jobs.indexOf("await this.queue.add('courier-sync'");
  assert.ok(probe > 0 && gate > probe && worker > gate && timers > worker, 'jobs.ts: backlog probe, then the web gate, then the worker and its timers');
  const main = read('apps/server/src/main.ts');
  // the worker process: no HTTP (no listen), its own Doctor key, and it needs Redis
  const start = main.slice(main.indexOf('async function bootstrapWorker'), main.indexOf('async function bootstrap()'));
  assert.ok(start.length > 0);
  assert.doesNotMatch(start, /listen\(/);
  assert.match(start, /createApplicationContext\(WorkerModule/);
  assert.match(start, /keepDoctor\(config\.redisUrl, undefined, WORKER_DOCTOR_KEY, 10_000\)/);
  assert.match(start, /if \(!config\.redisUrl\) throw/);
  assert.match(main, /if \(config\.processRole === 'worker'\) return bootstrapWorker\(\);/);
  assert.match(main, /@Module\(\{ imports: \[CoreModule, LiveRelayModule, JobsModule\], providers: \[WorkerKeeper\] \}\)/);
  assert.notEqual(read('apps/server/src/doctor.ts').match(/WORKER_DOCTOR_KEY = '([^']+)'/)?.[1], read('apps/server/src/doctor.ts').match(/ DOCTOR_KEY = '([^']+)'/)?.[1]);
});

test('processrole: S-11b — the website and the worker as one (live updates, the Doctor) wired in both processes', () => {
  const main = read('apps/server/src/main.ts');
  // the relay is in the website's module and in the worker's
  assert.match(main, /@Module\(\{ imports: \[CoreModule, LiveModule, LiveRelayModule, ApiModule, McpModule, JobsModule\], providers: \[LimitsKeeper\] \}\)/);
  const relay = read('apps/server/src/liverelay.ts');
  // unset = nothing runs; every process publishes its own updates, never one it heard (S-05a); only the website gives
  // the others' updates to its screens
  assert.match(relay, /if \(role === 'all'\) return \(\) => \{\};/);
  assert.match(relay, /if \(role === 'all' \|\| !config\.redisUrl\) return;/);
  assert.match(relay, /const gone = core\.onLive\(\(shopId, e\) => \{\s+if \(!heard\) pub\.publish\(LIVE_CHANNEL, encodeLive\(shopId, e, me\)\)/);
  assert.match(relay, /if \(!d \|\| d\.from === me\) return;/);
  assert.match(relay, /if \(channel === LIVE_CHANNEL && role === 'web'\)/);
  const doctor = read('apps/server/src/doctor.ts');
  const report = doctor.slice(doctor.indexOf('export async function serverDoctor'));
  // the report judges from the combined view: never this process's own jobs or errors alone
  assert.match(report, /const view = await doctorView\(now\);/);
  for (const own of ['doctorState.jobList', 'doctorState.healthItems', 'doctorState.errors(', 'doctorState.inLast', 'doctorState.newErrorsItem', 'doctorState.history30', 'doctorState.startedAt']) assert.ok(!report.includes(own), `serverDoctor reads ${own}`);
  // unset: the view is this process's own state, exactly as before
  assert.match(doctor, /if \(role === 'all'\) return doctorState;/);
  assert.match(doctor, /if \(role === 'all'\) return own;/);
  // the watch (robot, outside, data, the screens' errors, the early warnings) judges from both too
  const watchers = read('apps/server/src/watchers.ts');
  assert.ok(!/doctorState\s*\.errors\(/.test(watchers), 'watchers.ts reads one process’s errors');
  assert.match(watchers, /const view = await doctorView\(\);/);
  assert.match(watchers, /items\.push\(\.\.\.judge\(samples, now, view\.startedAt\)\);/);
  assert.match(report, /watchItems\(samples, now, watch, view\)/);
  assert.match(report, /robot: robotReport\(watch\)/);
});

test('processrole: S-11e1 — ZR’s limits are one budget and a silent worker is told, wired in both processes', () => {
  const main = read('apps/server/src/main.ts');
  const worker = main.slice(main.indexOf('async function bootstrapWorker'), main.indexOf('async function bootstrap()'));
  const web = main.slice(main.indexOf('async function bootstrap()'));
  assert.match(worker, /await keepZrShared\(\);/);
  assert.match(web, /await keepZrShared\(\);/);
  assert.match(web, /startWorkerWatch\(app\.get\(CoreService\)\);/);
  // unset = neither runs
  assert.match(read('apps/server/src/zrshare.ts'), /if \(role === 'all' \|\| !redisUrl \|\| conn\) return;/);
  assert.match(read('apps/server/src/doctor.ts'), /config\.processRole === 'web'\) \{\s+const down = workerItem\(/);
  assert.match(read('apps/server/src/watchers.ts'), /if \(role !== "web" \|\| !config\.redisUrl \|\| workerTimer\) return;/);
});
