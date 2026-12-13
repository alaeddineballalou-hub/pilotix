// Check of scripts/release-age-check.mjs (ledger P1-02b) on made-up files, then on the repository itself. No network.
//   node scripts/release-age-check-test.mjs
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { check, readRepo, resolves, DAYS } from './release-age-check.mjs';

let failed = 0;
function ok(cond, label, extra) {
  console.log(`${cond ? '✓' : '✗'} ${label}${!cond && extra !== undefined ? ` — ${JSON.stringify(extra).slice(0, 400)}` : ''}`);
  if (!cond) failed++;
}
const has = (problems, ...parts) => problems.some((p) => parts.every((s) => p.includes(s)));

const NPMRC = `# comment\nmin-release-age=${DAYS}\n`;
const BEFORE = `--before "$(date -u -d '${DAYS} days ago' +%FT%TZ)"`;
const WF = `jobs:\n  a:\n    steps:\n      - run: npm ci --no-audit --no-fund\n      - run: npm install ${BEFORE} --no-audit --no-fund\n`;
const DEP = `version: 2\nupdates:\n  - package-ecosystem: npm\n    directory: /\n    cooldown:\n      default-days: ${DAYS}\n    ignore:\n      - dependency-name: "*"\n  - package-ecosystem: github-actions\n    directory: /\n    cooldown:\n      default-days: ${DAYS}\n`;
const good = () => ({ npmrc: { '': NPMRC, 'deploy/x': NPMRC }, workflows: { 'w.yml': WF }, dependabot: DEP });

console.log('→ made-up files');
ok(check(good()).length === 0, 'all three in step: nothing to say', check(good()));
ok(check({ ...good(), dependabot: DEP.replace(/\n/g, '\r\n') }).length === 0, 'Windows line ends read the same');
{
  const f = good(); f.npmrc['deploy/x'] = null;
  ok(has(check(f), 'deploy/x/.npmrc', 'missing'), 'a folder with a lock file and no .npmrc stopped', check(f));
}
{
  const f = good(); f.npmrc[''] = 'min-release-age=3\n';
  ok(has(check(f), '.npmrc', 'min-release-age=3'), 'fewer days stopped', check(f));
}
{
  const f = good(); f.npmrc[''] = '# min-release-age=7\n';
  ok(has(check(f), '.npmrc', 'found 0'), 'a line left as a comment does not count', check(f));
}
{
  const f = good(); f.npmrc[''] = NPMRC + 'before=2026-01-01\n';
  ok(has(check(f), 'fixed before='), 'a fixed date stopped', check(f));
}
{
  const f = good(); f.npmrc = { '': NPMRC, mobile: null };
  ok(check(f).length === 0, 'mobile/ left out on purpose (phone app rule)', check(f));
}
{
  const f = good(); f.workflows['w.yml'] = WF.replace(BEFORE + ' ', '');
  ok(has(check(f), 'w.yml:5', 'without --before'), 'npm install without --before stopped', check(f));
}
{
  const f = good(); f.workflows['w.yml'] = WF.replace(`'${DAYS} days ago'`, "'1 days ago'");
  ok(has(check(f), 'w.yml:5', '1 days'), '--before of another number stopped', check(f));
}
for (const cmd of ['npm i left-pad', 'npm update', 'npm add x', 'npm install --package-lock-only', 'cd mobile && npm install', 'npm --prefix apps/web install', 'npm -w @pilotix/core i x', 'npm  install', 'npm --prefix=x install', 'npm -g i x', 'npm --loglevel silent install', 'sudo npm install -g x', 'npm --omit dev install', 'npm --foo bar --baz qux install']) {
  const f = good(); f.workflows['w.yml'] = `steps:\n  - run: ${cmd}\n`;
  ok(has(check(f), 'w.yml:2'), `« ${cmd} » counts as an install`, check(f));
}
for (const cmd of ['npm ci', 'npm init -y', 'npm run install-all', 'npm install-test', '# npm install in a comment', 'npm run i', 'npm --version', 'npm config set x install', 'npm ls install', 'npm view install', 'npm test -- install']) {
  const f = good(); f.workflows['w.yml'] = `steps:\n  - run: ${cmd}\n`;
  ok(check(f).length === 0, `« ${cmd} » is not one`, check(f));
}
{
  const f = good(); f.dependabot = DEP.replace(`    cooldown:\n      default-days: ${DAYS}\n`, '');
  ok(has(check(f), '(npm)', 'no cooldown'), 'an ecosystem without cooldown stopped', check(f));
  ok(!has(check(f), '(github-actions)'), 'only that ecosystem named', check(f));
}
{
  const f = good(); f.dependabot = DEP.replace(`default-days: ${DAYS}`, 'default-days: 2');
  ok(has(check(f), '(npm)', 'default-days 2'), 'a shorter cooldown stopped', check(f));
}
{
  const f = good(); f.dependabot = DEP.replace(`    cooldown:\n      default-days: ${DAYS}\n    ignore:`, `    cooldown:\n      semver-major-days: ${DAYS}\n    ignore:`);
  ok(has(check(f), '(npm)', 'default-days missing'), 'a cooldown without default-days stopped', check(f));
}
{
  const f = good(); f.dependabot = null;
  ok(has(check(f), 'dependabot.yml: missing'), 'no Dependabot file stopped', check(f));
}

console.log('→ a very long line is read at once');
{
  const t = Date.now();
  const r = resolves('npm ' + '--a=b '.repeat(5000) + 'x');
  ok(!r && Date.now() - t < 1000, '5,000 options read in under a second', Date.now() - t);
}

console.log('→ this repository');
{
  const files = readRepo(join(dirname(fileURLToPath(import.meta.url)), '..'));
  const problems = check(files);
  ok(problems.length === 0, 'the repository is in step', problems);
  ok('' in files.npmrc && files.npmrc[''] != null, 'the root .npmrc is read');
  ok(Object.values(files.workflows).some((t) => t.includes('--before')), 'the workflows are read');
}

console.log(failed ? `\n✗ ${failed} check(s) failed` : '\n✓ release age: all checks passed');
process.exit(failed ? 1 : 0);
