// Check of the core test shares (ledger P4-04c, scripts/core-shares.mjs): every test file runs in exactly one share,
// whatever the weights say, and the CI matrix asks for every share.
//   node scripts/core-shares-test.mjs            (after `npm run build -w @pilotix/core`: also checks the real files)
import { existsSync, readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { split, checkCover, testFiles, readWeights, TEST_DIR, WEIGHTS_FILE } from './core-shares.mjs';

let failed = 0;
function check(cond, label, extra) {
  console.log(`${cond ? '✓' : '✗'} ${label}${!cond && extra !== undefined ? ` — ${JSON.stringify(extra).slice(0, 400)}` : ''}`);
  if (!cond) failed++;
}
const throws = (fn) => { try { fn(); return false; } catch { return true; } };
const root = join(dirname(fileURLToPath(import.meta.url)), '..');

// ---- made-up files and weights
const files = Array.from({ length: 41 }, (_, i) => `f${String(i).padStart(2, '0')}.test.js`);
const weights = { 'f00.test.js': 300, 'f01.test.js': 120, 'f02.test.js': 119, 'f07.test.js': 0, 'f08.test.js': 'x', 'gone.test.js': 999 };
for (const n of [1, 2, 3, 4, 7, 41, 50]) {
  const s = split(files, weights, n);
  check(s.length === n, `${n} shares asked, ${n} given`);
  check(!throws(() => checkCover(files, s)), `${n} shares: every file in exactly one share`);
  check(s.flatMap((x) => x.files).length === files.length, `${n} shares: ${files.length} files in all, none twice`);
  check(!s.some((x) => x.files.includes('gone.test.js')), `${n} shares: a measured file that is gone is not listed`);
}
check(JSON.stringify(split(files, weights, 4)) === JSON.stringify(split([...files].reverse(), weights, 4)), 'the same split whatever order the files are read in');
{
  const s = split(files, weights, 4);
  const big = s.find((x) => x.files.includes('f00.test.js'));
  check(big.files.length < Math.max(...s.map((x) => x.files.length)), 'the longest file gets a share with fewer files');
  const secs = s.map((x) => x.seconds);
  check(Math.max(...secs) - Math.min(...secs) <= 300, 'shares end close together (within the longest file)', secs);
}
check(!throws(() => split(files, {}, 3)) && split(files, {}, 3).every((x) => x.files.length >= 13), 'no weights at all: files spread evenly');
check(throws(() => split(files, {}, 0)) && throws(() => split(files, {}, 1.5)), 'a share count of 0 or 1.5 is refused');
check(throws(() => checkCover(files, [{ files: files.slice(1) }])), 'a file left out fails the cover check');
check(throws(() => checkCover(files, [{ files }, { files: ['f03.test.js'] }])), 'a file in two shares fails the cover check');
check(throws(() => checkCover(files, [{ files: [...files, 'other.test.js'] }])), 'a share with a file that is not a test fails the cover check');

// ---- the measured weights file
const w = readWeights();
check(existsSync(WEIGHTS_FILE) && Object.keys(w).length > 100, 'scripts/core-shares.json holds the measured seconds of the core test files', Object.keys(w).length);
check(Object.values(w).every((s) => typeof s === 'number' && s >= 0), 'every measured time is a number of seconds ≥ 0');
check(Object.keys(readWeights(join(root, 'no-such-file.json'))).length === 0, 'a missing weights file means no weights (files spread evenly), not a failure');

// ---- the CI matrix asks for every share, and a share list that fails stops the job
const yml = readFileSync(join(root, '.github', 'workflows', 'build.yml'), 'utf8');
const m = yml.match(/share: \[([\d, ]+)\]/);
const count = Number(yml.match(/SHARES: (\d+)/)?.[1]);
check(!!m && count > 1, 'build.yml runs the core tests as a matrix of shares with a SHARES count', { m: m?.[0], count });
if (m) check(m[1].split(',').map(Number).join() === Array.from({ length: count }, (_, i) => i + 1).join(), `the matrix lists shares 1…${count}, each once`, m[1]);
check(/name: Core rules \(tests on PostgreSQL in-process\)\n[\s\S]*?needs: core-share[\s\S]*?if: always\(\)/.test(yml), '« Core rules (tests on PostgreSQL in-process) » still exists (the security scoreboard reads it) and waits for every share');
check(/needs\.core-share\.result/.test(yml), '« Core rules » is green only when every share is green');
check(yml.includes(`share ${'${{ matrix.share }}'} of ${count}`), `the share jobs' name says « of ${count} »`);

// ---- the real built files (when built)
if (existsSync(TEST_DIR)) {
  const real = testFiles();
  for (const n of [count || 4]) {
    const s = split(real, w, n);
    check(!throws(() => checkCover(real, s)), `the ${real.length} built core test files: each in exactly one of ${n} shares`);
    const listed = [];
    for (let i = 1; i <= n; i++) listed.push(...execFileSync(process.execPath, [join(root, 'scripts', 'core-shares.mjs'), String(i), String(n)], { encoding: 'utf8' }).trim().split('\n'));
    check(listed.length === real.length && new Set(listed).size === real.length, `the command lists ${real.length} files across its ${n} shares, none twice`, listed.length);
  }
  check(throws(() => execFileSync(process.execPath, [join(root, 'scripts', 'core-shares.mjs'), '0', '4'], { stdio: 'pipe' })), 'share 0 is refused (exit 1, no list)');
  check(throws(() => execFileSync(process.execPath, [join(root, 'scripts', 'core-shares.mjs'), '5', '4'], { stdio: 'pipe' })), 'share 5 of 4 is refused');
} else {
  console.log('- built files not checked (run `npm run build -w @pilotix/core` first)');
}

if (failed) {
  console.error(`\ncore-shares-test: ${failed} failed`);
  process.exit(1);
}
console.log('\ncore-shares-test: all passed');
