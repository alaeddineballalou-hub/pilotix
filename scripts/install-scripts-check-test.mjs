// Check of scripts/install-scripts-check.mjs (ledger P1-02c) on made-up files, then on the repository itself. No network.
//   node scripts/install-scripts-check-test.mjs
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { check, readRepo, npmCommands, LEFT_OUT } from './install-scripts-check.mjs';

let failed = 0;
function ok(cond, label, extra) {
  console.log(`${cond ? '✓' : '✗'} ${label}${!cond && extra !== undefined ? ` — ${JSON.stringify(extra).slice(0, 400)}` : ''}`);
  if (!cond) failed++;
}
const has = (problems, ...parts) => problems.some((p) => parts.every((s) => p.includes(s)));

const CO = `      - uses: actions/checkout@v4\n        with:\n          persist-credentials: false\n`;
const INSTALL = `      - run: npm ci --ignore-scripts --no-audit --no-fund && npm rebuild esbuild msgpackr-extract\n`;
const SIG = `      - run: npm audit signatures\n`;
const wf = (steps, extra = '') => `name: x\non: push\n${extra}jobs:\n  a:\n    runs-on: ubuntu-latest\n    steps:\n${steps}`;
const good = () => ({
  workflows: { '.github/workflows/build.yml': wf(CO + INSTALL + SIG) },
  others: { 'apps/server/Dockerfile': 'RUN npm ci --ignore-scripts --no-audit --no-fund\n', 'scripts/s.sh': 'echo hi\n' },
});
const run = (mut) => { const f = good(); mut(f); return check(f); };
const B = '.github/workflows/build.yml';

console.log('→ how a line is read');
ok(JSON.stringify(npmCommands('npm ci --ignore-scripts && npm rebuild esbuild').map((c) => c.cmd)) === '["ci","rebuild"]', 'two commands on one line');
ok(npmCommands(`npm install --before "$(date -u -d '7 days ago' +%FT%TZ)" --ignore-scripts`)[0].words.includes('--ignore-scripts'),
  'a $(…) value does not cut its command in two');
ok(npmCommands('npm --prefix deploy/x ci --ignore-scripts')[0].cmd === 'ci', 'options before the command (with their value)');
ok(npmCommands('{ npm ci --ignore-scripts; }')[0].cmd === 'ci', 'inside { …; }');
ok(npmCommands('# npm ci').length === 1 && check({ ...good(), others: { 'x.sh': '# npm ci without anything\n' } }).length === 0,
  'a comment is not a command');

console.log('→ made-up files');
ok(check(good()).length === 0, 'all in order: nothing to say', check(good()));
ok(check({ ...good(), workflows: { [B]: wf(CO + INSTALL + SIG).replace(/\n/g, '\r\n') } }).length === 0, 'Windows line ends read the same');
{
  const p = run((f) => { f.workflows[B] = wf(CO + '      - run: npm ci --no-audit --no-fund\n' + SIG); });
  ok(has(p, B, 'npm ci without --ignore-scripts'), 'npm ci that runs scripts: stopped', p);
}
{
  const p = run((f) => { f.workflows[B] = wf(CO + `      - run: npm install --before "$(date -u -d '7 days ago' +%FT%TZ)" --no-audit\n` + SIG); });
  ok(has(p, 'npm install without --ignore-scripts'), 'npm install that runs scripts: stopped', p);
}
{
  const p = run((f) => { f.workflows[B] = wf(CO + '      - run: npm i lodash --ignore-scripts=false\n' + SIG); });
  ok(has(p, 'npm i without --ignore-scripts'), '--ignore-scripts=false does not count', p);
}
{
  const p = run((f) => { f.others['apps/server/Dockerfile'] = 'RUN npm ci --no-audit --no-fund\n'; });
  ok(has(p, 'apps/server/Dockerfile:1', 'without --ignore-scripts'), 'a Dockerfile that runs scripts: stopped', p);
}
{
  const p = run((f) => { f.others['scripts/s.sh'] = 'npm ci --ignore-scripts && npm rebuild\n'; });
  ok(has(p, 'scripts/s.sh:1', 'with no package name'), 'a bare npm rebuild (every script) stopped', p);
}
{
  // scripts/rollback-rehearsal.sh (15 Dec 2026): `>/dev/null` was read as a package name and turned Pilotix CI red
  const p = run((f) => { f.others['scripts/s.sh'] = 'npm ci --ignore-scripts >/dev/null && npm rebuild esbuild msgpackr-extract >/dev/null; npm rb esbuild 2> log.txt\n'; });
  ok(p.length === 0, 'a shell redirection after the names is not a package name', p);
  const q = run((f) => { f.others['scripts/s.sh'] = 'npm rebuild >/dev/null\nnpm rebuild > log.txt\n'; });
  ok(has(q, 'scripts/s.sh:1', 'with no package name') && has(q, 'scripts/s.sh:2', 'with no package name'), 'a bare npm rebuild is still stopped behind a redirection', q);
  // a quoted or escaped > or < is an argument npm receives, never a redirection (review of the fix above)
  const r = run((f) => {
    f.others['scripts/s.sh'] = "npm rebuild esbuild '>' left-pad\nnpm rebuild esbuild \">\" left-pad\nnpm rebuild esbuild '<' left-pad\nnpm ci --ignore-scripts '>' --no-ignore-scripts\nnpm rebuild esbuild \\> left-pad\n";
    f.others['apps/x/Dockerfile'] = 'RUN ["npm", "rebuild", "esbuild", ">", "left-pad"]\n';
  });
  for (const at of ['scripts/s.sh:1', 'scripts/s.sh:2', 'scripts/s.sh:3', 'scripts/s.sh:5', 'apps/x/Dockerfile:1']) {
    ok(has(r, at, 'left-pad'), `a quoted > or < hides no package (${at})`, r);
  }
  ok(has(r, 'scripts/s.sh:4', 'without --ignore-scripts'), "a quoted '>' hides no --no-ignore-scripts", r);
  ok(run((f) => { f.others['scripts/s.sh'] = 'npm ci --ignore-scripts 2>&1 && npm rebuild esbuild >> log.txt\n'; }).length === 0, '2>&1 and >> are redirections');
}
{
  const p = run((f) => { f.others['scripts/s.sh'] = 'npm rebuild esbuild left-pad\n'; });
  ok(has(p, 'left-pad', 'INSTALL_SCRIPTS_ALLOWED') && !has(p, 'rebuild esbuild —'), 'a rebuild outside the allowed list stopped', p);
}
{
  const p = run((f) => { f.workflows[B] = wf('      - uses: actions/checkout@v4\n' + INSTALL + SIG); });
  ok(has(p, 'checkout keeps', '(a)'), 'a checkout that keeps the key in .git/config: stopped', p);
}
{
  const p = run((f) => { f.workflows[B] = wf('      - uses: actions/checkout@v4\n        with:\n          fetch-depth: 0\n' + INSTALL + SIG); });
  ok(has(p, 'checkout keeps'), 'a checkout with other options only: stopped', p);
}
{
  const p = run((f) => { f.workflows[B] = wf(CO + '      - env:\n          T: ${{ secrets.NPM_TOKEN }}\n        run: npm ci --ignore-scripts\n' + SIG); });
  ok(has(p, 'the install step reads secrets'), 'a secret in the install step\'s env: stopped', p);
}
{
  const p = run((f) => { f.workflows[B] = wf(CO + '      - run: TOKEN=${{ secrets.X }} npm ci --ignore-scripts\n' + SIG); });
  ok(has(p, 'the install step reads secrets'), 'a secret on the install line: stopped', p);
}
{
  const p = run((f) => { f.workflows[B] = wf(CO + INSTALL + SIG).replace('    runs-on: ubuntu-latest\n', '    runs-on: ubuntu-latest\n    env:\n      KEY: ${{ secrets.DEPLOY_SSH_KEY }}\n'); });
  ok(has(p, "the job's env reads secrets"), 'a secret in the job\'s env: stopped', p);
}
{
  const p = run((f) => { f.workflows[B] = wf(CO + INSTALL + SIG, 'env:\n  KEY: ${{ secrets.DEPLOY_SSH_KEY }}\n'); });
  ok(has(p, "the workflow's env reads secrets"), 'a secret in the workflow\'s env: stopped', p);
}
{
  const p = run((f) => { f.workflows[B] = wf(CO + INSTALL + SIG + '      - run: git push "https://x:${{ secrets.GITHUB_TOKEN }}@github.com/x.git"\n'); });
  ok(p.length === 0, 'a secret in a later step (not the install) is fine', p);
}
{
  const p = run((f) => { f.workflows[B] = wf('      - uses: actions/checkout@v4\n      - run: npm install --package-lock-only --ignore-scripts\n        env:\n          T: ${{ secrets.X }}\n' + SIG); });
  ok(p.length === 0, 'a lock-file-only install (no package code on the runner) keeps its checkout and env', p);
}
{
  const p = run((f) => { f.workflows[B] = wf(CO + INSTALL); });
  ok(has(p, 'npm audit signatures'), 'build.yml without the signature check: stopped', p);
}
{
  const p = run((f) => { f.workflows['.github/workflows/mobile.yml'] = wf('      - uses: actions/checkout@v4\n      - run: npm ci\n'); });
  ok(LEFT_OUT['.github/workflows/mobile.yml'] && p.length === 0, 'mobile.yml left out on purpose (owner first)', p);
}
{
  const two = `name: x\non: push\njobs:\n  a:\n    runs-on: ubuntu-latest\n    steps:\n      - uses: actions/checkout@v4\n      - run: echo no install\n  b:\n    runs-on: ubuntu-latest\n    steps:\n${CO}${INSTALL}${SIG}`;
  const p = run((f) => { f.workflows[B] = two; });
  ok(p.length === 0, 'a job with no install keeps its checkout as it is', p);
}

{
  const p = run((f) => { f.workflows[B] = wf(CO + '      - run: npm ci --ignore-scripts --no-ignore-scripts\n' + SIG); });
  ok(has(p, 'npm ci without --ignore-scripts'), 'a later --no-ignore-scripts turns it off: stopped', p);
}
{
  const p = run((f) => { f.others['scripts/s.sh'] = 'sh -c "npm ci"\n'; f.others['d.Dockerfile'] = 'RUN ["npm", "ci"]\n'; });
  ok(has(p, 'scripts/s.sh:1') && has(p, 'd.Dockerfile:1'), 'npm inside quotes or a JSON RUN is read', p);
}
{
  const p = run((f) => { f.workflows[B] = wf(CO + '      - env:\n          T: ${{ toJSON(secrets) }}\n        run: npm ci --ignore-scripts\n      - env:\n          G: ${{ github.token }}\n        run: npm cit --ignore-scripts\n' + SIG); });
  ok(p.filter((x) => x.includes('the install step reads secrets')).length === 2, 'toJSON(secrets) and github.token count as secrets', p);
}
{
  const p = run((f) => { f.workflows[B] = wf(CO + INSTALL + SIG).replace('  a:\n', '  a: # a note\n').replace('    runs-on: ubuntu-latest\n', '    runs-on: ubuntu-latest\n    env: { K: ${{ secrets.X }} }\n'); });
  ok(has(p, "the job's env reads secrets"), 'a job key with a comment and an inline env are read', p);
}

console.log('→ the repository');
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const repo = check(readRepo(root));
ok(repo.length === 0, 'every install of Pilotix runs no script but the allowed ones and sees no secret', repo);

if (failed) { console.log(`\n✗ ${failed} check(s) failed`); process.exit(1); }
console.log('\n✓ install-scripts-check: all checks pass');
