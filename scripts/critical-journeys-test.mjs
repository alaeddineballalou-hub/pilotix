// The critical journeys' own test (ledger P3-01): a journey broken on purpose must turn CI red. For each journey, the
// line of the built code named in critical-journeys.mjs is spoiled in memory and the real command must then exit 1,
// name that journey and give the expected reason. Also: a journey renamed or skipped is red, and CI runs them all.
//   node scripts/critical-journeys-test.mjs     (after building shared + core; about a minute)
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { join } from 'node:path';
import { JOURNEYS, ROOT, runJourneys } from './critical-journeys.mjs';

let failed = 0;
function check(cond, label, extra) {
  console.log(`${cond ? '✓' : '✗'} ${label}${!cond && extra !== undefined ? `\n    ${String(extra).slice(0, 1500).replace(/\n/g, '\n    ')}` : ''}`);
  if (!cond) failed++;
}

// ---- the list
check(JOURNEYS.length >= 5 && JOURNEYS.length <= 10, `5 to 10 journeys (${JOURNEYS.length})`);
check(new Set(JOURNEYS.map((j) => j.id)).size === JOURNEYS.length, 'each id once');
check(JOURNEYS.every((j) => j.tests.length && j.broken?.find && j.broken.put !== undefined && j.says), 'every journey has its tests and its planted breakage');

// ---- CI runs them, and nothing lets a red one pass
const yml = readFileSync(join(ROOT, '.github', 'workflows', 'build.yml'), 'utf8').replace(/\r\n/g, '\n');
const job = yml.match(/\n {2}journeys:\n([\s\S]*?)(?=\n {2}[a-z][\w-]*:\n|$)/)?.[1] ?? '';
check(/^ +run: node scripts\/critical-journeys\.mjs$/m.test(job), 'build.yml: the job « journeys » runs all the journeys', job);
check(/^ +run: node scripts\/critical-journeys-test\.mjs$/m.test(job), 'build.yml: the job « journeys » runs this test', job);
check(!/continue-on-error|^ *(- +)?(if|needs):/m.test(job), 'build.yml: the job « journeys » is never skipped and never forgiven', job);
const deploy = readFileSync(join(ROOT, '.github', 'workflows', 'deploy.yml'), 'utf8');
check(/--workflow build\.yml/.test(deploy) && /"\$CI" != "completed success"/.test(deploy), 'deploy.yml: the night update needs Pilotix CI green');

// ---- each journey, broken on purpose
const preload = join(ROOT, 'scripts', 'critical-journeys-break.cjs').replace(/\\/g, '/');
const broken = (j) =>
  new Promise((ok) => {
    const args = [join(ROOT, 'scripts', 'critical-journeys.mjs'), '--only', j.id, ...(j.brokenTests ? ['--tests', String(j.brokenTests)] : [])];
    const env = { ...process.env, NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ''} --require "${preload}"`.trim(), JOURNEY_BREAK: JSON.stringify({ ...j.broken, file: join(ROOT, j.broken.file) }) };
    delete env.GITHUB_ACTIONS; // these failures are wanted: no red annotation
    const p = spawn(process.execPath, args, { env });
    let out = '';
    p.stdout.on('data', (d) => (out += d));
    p.stderr.on('data', (d) => (out += d));
    p.on('close', (code) => ok({ code, out }));
  });
const road = JOURNEYS.find((j) => j.id === 'whole-road');
const LATE = 'crashes after the answer';
// the last one: every check of the journey passes, then the code crashes (found by the review of P3-01)
const queue = [...JOURNEYS, { ...road, broken: { ...road.broken, put: `setTimeout(() => { throw new Error('${LATE}'); }, 0); ${road.broken.find}` }, says: LATE }];
await Promise.all(
  Array.from({ length: Math.min(4, availableParallelism()) }, async () => {
    for (let j = queue.shift(); j; j = queue.shift()) {
      const { code, out } = await broken(j);
      check(code === 1 && out.includes(`✗ ${j.id} — `) && out.includes(j.says) && !out.includes('NOT PLANTED'), `${j.id}: broken on purpose → red (« ${j.says} »)`, `exit ${code}\n${out}`);
    }
  }),
);

// ---- a journey that no longer runs is red, not forgotten
const gone = await runJourneys([{ ...JOURNEYS[0], tests: ['a journey somebody renamed'] }]);
check(gone[0].why?.includes('did not run'), 'a journey renamed or removed → red', gone[0].why);

if (failed) {
  console.error(`\ncritical-journeys-test: ${failed} failed`);
  process.exit(1);
}
console.log('\ncritical-journeys-test: all passed');
