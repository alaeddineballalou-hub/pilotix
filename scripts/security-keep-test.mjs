// Own test of the security exam's « keep » (ledger P1-03f): scripts/security-keep.mjs keeps only known points and
// states, newest first, the last 14 nights, and a run with no report as « did not run »; the workflow « keep the report »
// (security-keep.yml) is the only one of the exam's that may write, writes to the branch security-exam only (never
// main), installs nothing, keeps only runs on main, also when the exam was red. No install, no network.
//   node --experimental-strip-types scripts/security-keep-test.mjs
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const { keepText } = await import(pathToFileURL(join(ROOT, 'scripts/security-keep.mjs')).href);
const { EXAM_KEEP } = await import(pathToFileURL(join(ROOT, 'packages/shared/src/security-exam.ts')).href);
let failed = 0;
function check(cond, label, extra) {
  console.log(`${cond ? '✓' : '✗'} ${label}${!cond && extra !== undefined ? ` — ${JSON.stringify(extra).slice(0, 300)}` : ''}`);
  if (!cond) failed++;
}

// ---------------------------------------------------------------- the kept file
{
  const report = JSON.stringify({ at: '2026-12-20T02:40:00Z', passed: 25, total: 27, line: 'x', red: ['cors'], points: { cors: { state: 'fail', detail: 'a' }, csrf: { state: 'pass' }, invented: { state: 'fail' } } });
  const one = JSON.parse(keepText(null, report, '2026-12-20T02:30:00Z', 'abc1234', '2026-12-20T02:50:00Z'));
  check(one.length === 1 && one[0].at === '2026-12-20T02:30:00.000Z' && one[0].sha === 'abc1234' && one[0].ran === true, "a first report: kept with the run's time and commit from GitHub", one);
  const forged = JSON.parse(keepText(JSON.stringify(one), JSON.stringify({ at: '2099-01-01T00:00:00Z', sha: 'fffffff', points: { cors: { state: 'pass' } } }), '2026-12-21T02:30:00Z', 'abc1235', '2026-12-21T02:50:00Z'));
  check(forged[0].at === '2026-12-21T02:30:00.000Z' && forged[0].sha === 'abc1235', "the report's own date and commit are never believed (a date in 2099 would hide the real nights)", forged[0]);
  const byHand = JSON.parse(keepText(null, report, '2026-12-20T14:00:00Z', 'abc1234', '2026-12-20T14:05:00Z', false));
  check(byHand[0].scheduled === false && JSON.parse(keepText(null, report, '2026-12-20T02:30:00Z', null, '2026-12-20T02:35:00Z'))[0].scheduled === true, 'a run started by hand is kept as such (it never counts as a night)', byHand[0]);
  const future = JSON.parse(keepText(JSON.stringify([{ at: '2099-01-01T00:00:00Z', ran: true, points: { cors: 'pass' } }]), null, '2026-12-21T02:30:00Z', null, '2026-12-21T02:50:00Z'));
  check(future.length === 1 && future[0].at.startsWith('2026'), 'a kept night dated in the future is dropped', future);
  check(JSON.stringify(one[0].points) === JSON.stringify({ cors: 'fail', csrf: 'pass' }), 'only known points and their states, no detail text', one[0].points);
  const two = JSON.parse(keepText(JSON.stringify(one), null, '2026-12-21T02:50:00Z', 'abc1235', '2026-12-21T02:55:00Z'));
  check(two.length === 2 && two[0].ran === false && two[0].at === '2026-12-21T02:50:00.000Z' && two[1].points.cors === 'fail', 'no report (the run broke): kept as « did not run », newest first', two);
  const broken = JSON.parse(keepText('{not json', '<html>', '2026-12-22T02:50:00Z', null));
  check(broken.length === 1 && broken[0].ran === false, 'an unreadable kept file or report: starts again, « did not run »', broken);
  let text = null;
  for (let d = 1; d <= 20; d++) text = keepText(text, JSON.stringify({ points: { cors: { state: 'pass' } } }), `2026-11-${String(d).padStart(2, '0')}T02:40:00Z`, null, '2026-11-21T00:00:00Z');
  const many = JSON.parse(text);
  check(many.length === EXAM_KEEP.keep && many[0].at.startsWith('2026-11-20') && many.at(-1).at.startsWith('2026-11-07'), `the last ${EXAM_KEEP.keep} nights, newest first`, many.map((x) => x.at));
}

// ---------------------------------------------------------------- the workflow
{
  const y = readFileSync(join(ROOT, '.github/workflows/security-keep.yml'), 'utf8').replace(/\r\n/g, '\n');
  const top = y.slice(0, y.indexOf('\njobs:'));
  check(/workflows: \['Security exam \(night\)', 'Security exam \(real site\)'\]\n\s+types: \[completed\]\n\s+branches: \[main\]\n/.test(top), 'runs when either exam ends (red or green), on main only');
  check(/\npermissions:\n  contents: read\n/.test(top) && !/contents: write/.test(top), 'the workflow itself only reads; its one job may write');
  check(/if: github\.event\.workflow_run\.head_branch == 'main'\n/.test(y), "a run on another branch is never kept");
  for (const f of ['security-night.yml', 'security-real.yml']) {
    const e = readFileSync(join(ROOT, '.github/workflows', f), 'utf8');
    const name = e.match(/^name: (.+)$/m)?.[1]?.trim();
    check(top.includes(`'${name}'`), `it follows « ${name} » (${f}) by its exact name`, name);
    check(!/contents: write/.test(e), `${f} itself never writes`);
  }
  check(!/npm (ci|install|run|rebuild)|npx |yarn |pnpm /.test(y), 'it installs and runs no package');
  check(/persist-credentials: false/.test(y), "its checkout leaves no key in .git/config");
  check(/run-id: \$\{\{ github\.event\.workflow_run\.id \}\}/.test(y) && /security-exam-night/.test(y) && /security-exam-real/.test(y), "it reads the finished run's own report");
  const pushes = y.match(/git push[^\n]*/g) || [];
  check(pushes.length === 1 && pushes[0].includes(`HEAD:refs/heads/${EXAM_KEEP.branch}`) && !/ -f\b|--force|main/.test(pushes[0]), `one push, to the branch ${EXAM_KEEP.branch} only, never forced, never main`, pushes);
  check(y.includes('git add "$KIND.json"') && /KIND: \$\{\{ [^\n]*'night' \|\| 'real' \}\}/.test(y) && EXAM_KEEP.files.night === 'night.json' && EXAM_KEEP.files.real === 'real.json', 'it commits the file of its exam only (night.json / real.json)');
  check(/concurrency:\n\s+group: security-exam-keep\n/.test(y), 'two keeps never write at the same time');
  check(/EXAM_EVENT: \$\{\{ github\.event\.workflow_run\.event \}\}/.test(y), 'it tells a nightly run from a run started by hand');
  check(/EXAM_AT: \$\{\{ github\.event\.workflow_run\.run_started_at \}\}/.test(y) && /EXAM_SHA: \$\{\{ github\.event\.workflow_run\.head_sha \}\}/.test(y), "the night's time and commit come from GitHub, not from the report");
}

console.log(failed ? `\n${failed} check(s) failed` : '\nall checks passed');
process.exit(failed ? 1 : 0);
