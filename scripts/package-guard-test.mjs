// Check of the package guard (ledger P1-02a, scripts/package-guard.mjs) against a made-up npm registry: no network.
//   node scripts/package-guard-test.mjs
import { checkChanges, lockChanges, lockEntries, INSTALL_SCRIPTS_ALLOWED } from './package-guard.mjs';

let failed = 0;
function check(cond, label, extra) {
  console.log(`${cond ? '✓' : '✗'} ${label}${!cond && extra !== undefined ? ` — ${JSON.stringify(extra).slice(0, 400)}` : ''}`);
  if (!cond) failed++;
}
const DAY = 86_400_000;
const NOW = Date.parse('2026-12-13T12:00:00Z');
const ago = (d) => new Date(NOW - d * DAY).toISOString();
const R = 'https://registry.npmjs.org/';
const tgz = (name, v) => `${R}${name}/-/${name.split('/').pop()}-${v}.tgz`;

// the made-up registry: name → { created, versions: { v: published }, repo, downloads, advisories: [versions] }
const REG = {
  'left-pad': { created: 3000, versions: { '1.0.0': 2000, '1.1.0': 30, '1.2.0': 0.2 }, repo: true, downloads: 2_000_000 },
  'old-lib': { created: 3000, versions: { '2.0.0': 900, '2.0.1': 1, '2.0.2': 0.5 }, repo: true, downloads: 500_000, advisories: ['2.0.0', '2.0.2'] },
  'young-lib': { created: 10, versions: { '1.0.0': 10 }, repo: true, downloads: 900_000 },
  'quiet-lib': { created: 900, versions: { '1.0.0': 900 }, repo: true, downloads: 120 },
  'hidden-lib': { created: 900, versions: { '1.0.0': 900 }, repo: false, downloads: 90_000 },
  '@scope/tool': { created: 900, versions: { '3.0.0': 60 }, repo: true, downloads: 40_000 },
  esbuild: { created: 2000, versions: { '0.21.5': 500, '0.21.6': 30 }, repo: true, downloads: 9_000_000, scripts: true },
  'script-lib': { created: 2000, versions: { '1.0.0': 500 }, repo: true, downloads: 900_000, scripts: true },
  'sly-lib': { created: 2000, versions: { '1.0.0': 500 }, repo: true, downloads: 900_000, scripts: true },
};
let down = false;
let advisoriesDown = false;
const calls = [];
async function fakeFetch(url, opts = {}) {
  calls.push(url);
  if (down) throw new Error('network down');
  const json = (status, body) => ({ status, ok: status < 400, json: async () => body, headers: { get: () => null } });
  if (url === `${R}-/npm/v1/security/advisories/bulk`) {
    if (advisoriesDown) return json(500, {});
    const q = JSON.parse(opts.body);
    const out = {};
    for (const [n, vs] of Object.entries(q)) {
      const bad = vs.filter((v) => REG[n]?.advisories?.includes(v));
      if (bad.length) out[n] = [{ id: 1, vulnerable_versions: bad.join(' || ') }];
    }
    return json(200, out);
  }
  const dl = url.match(/^https:\/\/api\.npmjs\.org\/downloads\/point\/last-week\/(.+)$/);
  if (dl) return REG[dl[1]] ? json(200, { downloads: REG[dl[1]].downloads }) : json(404, { error: 'not found' });
  if (url.startsWith(R)) {
    const name = url.slice(R.length).replace('%2f', '/');
    const p = REG[name];
    if (!p) return json(404, { error: 'Not found' });
    const time = { created: ago(p.created) };
    const versions = {};
    for (const [v, d] of Object.entries(p.versions)) {
      time[v] = ago(d);
      versions[v] = { name, version: v, dist: { tarball: tgz(name, v), integrity: `sha512-${name}-${v}` }, ...(p.scripts ? { scripts: { postinstall: 'node x.js' } } : {}) };
    }
    return json(200, { name, time, versions, ...(p.repo ? { repository: { type: 'git', url: `git+https://github.com/x/${name}.git` } } : {}) });
  }
  return json(404, {});
}

const lock = (entries) => ({
  lockfileVersion: 3,
  packages: {
    '': { name: 'pilotix', workspaces: ['apps/*'] },
    'apps/web': { name: '@pilotix/web', version: '1.0.0' },
    'node_modules/@pilotix/web': { resolved: 'apps/web', link: true },
    ...Object.fromEntries(entries.map(([path, version, extra]) => {
      const name = path.slice(path.lastIndexOf('node_modules/') + 13);
      return [path, { version, resolved: tgz(name, version), integrity: `sha512-${name}-${version}`, ...extra }];
    })),
  },
});
const BASE = lock([
  ['node_modules/left-pad', '1.0.0'],
  ['node_modules/old-lib', '2.0.0'],
  ['node_modules/esbuild', '0.21.5', { hasInstallScript: true }],
  ['apps/web/node_modules/xlsx', '0.20.3', { resolved: 'https://cdn.sheetjs.com/xlsx-0.20.3/xlsx-0.20.3.tgz' }],
]);
async function guard(entries) {
  const added = lockChanges(BASE, lock(entries));
  return { added, problems: await checkChanges(added, { fetchFn: fakeFetch, now: NOW, pauseMs: 0 }) };
}
const has = (problems, name, words) => problems.some((p) => p.startsWith(name) && p.includes(words));
const SAME = [
  ['node_modules/left-pad', '1.0.0'], ['node_modules/old-lib', '2.0.0'], ['node_modules/esbuild', '0.21.5', { hasInstallScript: true }],
  ['apps/web/node_modules/xlsx', '0.20.3', { resolved: 'https://cdn.sheetjs.com/xlsx-0.20.3/xlsx-0.20.3.tgz' }],
];

console.log('→ reading the lock file');
{
  const e = lockEntries(BASE);
  check(e.size === 4 && ![...e.keys()].some((k) => k.startsWith('@pilotix/')), 'workspaces and links left out, every package kept', [...e.keys()]);
  check(INSTALL_SCRIPTS_ALLOWED.includes('esbuild') && INSTALL_SCRIPTS_ALLOWED.length <= 5, 'short allowed list of install scripts');
}

console.log('→ nothing changed: nothing asked, passes even with npm away');
{
  down = true; calls.length = 0;
  const { added, problems } = await guard(SAME);
  down = false;
  check(added.length === 0 && problems.length === 0 && calls.length === 0, 'same lock file → no question to npm, no problem', { added, problems, calls });
}

console.log('→ a made-up package name fails');
{
  const { problems } = await guard([...SAME, ['node_modules/reqeusts-helper-ai', '1.0.0']]);
  check(has(problems, 'reqeusts-helper-ai@1.0.0', 'no package of that exact name'), 'made-up name stopped', problems);
}

console.log('→ a version published today is refused');
{
  const { problems } = await guard([['node_modules/left-pad', '1.2.0'], ...SAME.slice(1)]);
  check(has(problems, 'left-pad@1.2.0', 'under 7 days'), 'left-pad 1.2.0 (5 hours old) stopped', problems);
  const ok = await guard([['node_modules/left-pad', '1.1.0'], ...SAME.slice(1)]);
  check(ok.problems.length === 0, 'left-pad 1.1.0 (30 days old) let in', ok.problems);
  const nested = await guard([...SAME, ['apps/web/node_modules/left-pad', '1.2.0']]);
  check(has(nested.problems, 'left-pad@1.2.0', 'under 7 days'), 'a second copy deeper in the tree is checked too', nested.problems);
  const none = await guard([['node_modules/left-pad', '9.9.9'], ...SAME.slice(1)]);
  check(has(none.problems, 'left-pad@9.9.9', 'no version 9.9.9'), 'a version npm does not have is stopped', none.problems);
}

console.log('→ a security fix is never held back');
{
  const { problems } = await guard([SAME[0], ['node_modules/old-lib', '2.0.1'], ...SAME.slice(2)]);
  check(problems.length === 0, 'old-lib 2.0.1 (1 day old) let in: 2.0.0 has an advisory', problems);
  const still = await guard([SAME[0], ['node_modules/old-lib', '2.0.2'], ...SAME.slice(2)]);
  check(has(still.problems, 'old-lib@2.0.2', 'under 7 days'), 'no waiver when the new version has an advisory too', still.problems);
  advisoriesDown = true;
  const silent = await guard([SAME[0], ['node_modules/old-lib', '2.0.1'], ...SAME.slice(2)]);
  advisoriesDown = false;
  check(has(silent.problems, 'old-lib@2.0.1', 'advisories not readable'), 'advisories not readable → the 7 days stay', silent.problems);
  const fresh = await guard([...SAME, ['node_modules/young-lib', '1.0.0']]);
  check(!fresh.problems.some((p) => p.includes('advisory')), 'a new package gets no waiver', fresh.problems);
}

console.log('→ a new package: 30 days, 10,000 downloads a week, a code page');
{
  const young = await guard([...SAME, ['node_modules/young-lib', '1.0.0']]);
  check(has(young.problems, 'young-lib@1.0.0', 'under 30 days'), 'package 10 days old stopped', young.problems);
  const quiet = await guard([...SAME, ['node_modules/quiet-lib', '1.0.0']]);
  check(has(quiet.problems, 'quiet-lib@1.0.0', 'under 10000'), '120 downloads a week stopped', quiet.problems);
  const hidden = await guard([...SAME, ['node_modules/hidden-lib', '1.0.0']]);
  check(has(hidden.problems, 'hidden-lib@1.0.0', 'no public code page'), 'no repository stopped', hidden.problems);
  const scoped = await guard([...SAME, ['node_modules/@scope/tool', '3.0.0']]);
  check(scoped.problems.length === 0, 'a good scoped package let in', scoped.problems);
  check(calls.some((u) => u === `${R}@scope%2ftool`), 'scoped name asked as @scope%2ftool', calls.filter((u) => u.includes('scope')));
}

console.log('→ install scripts: only the allowed list');
{
  const bad = await guard([...SAME, ['node_modules/script-lib', '1.0.0', { hasInstallScript: true }]]);
  check(has(bad.problems, 'script-lib@1.0.0', 'install script'), 'a new install script stopped', bad.problems);
  const ok = await guard([SAME[0], SAME[1], ['node_modules/esbuild', '0.21.6', { hasInstallScript: true }], SAME[3]]);
  check(ok.problems.length === 0, 'esbuild (allowed) moving to a 30-day-old version let in', ok.problems);
}

console.log('→ the lock file\'s own words checked against npm');
{
  const sly = await guard([...SAME, ['node_modules/sly-lib', '1.0.0']]);
  check(has(sly.problems, 'sly-lib@1.0.0', 'npm says it runs an install script'), 'an install script the lock file hides stopped', sly.problems);
  const other = await guard([...SAME, ['node_modules/young-lib', '1.0.0', { resolved: tgz('left-pad', '1.0.0') }]]);
  check(has(other.problems, 'young-lib@1.0.0', 'npm gives'), 'a tarball address of another package stopped', other.problems);
  const print = await guard([['node_modules/left-pad', '1.1.0', { integrity: 'sha512-forged' }], ...SAME.slice(1)]);
  check(has(print.problems, 'left-pad@1.1.0', 'fingerprint'), 'a fingerprint differing from npm\'s stopped', print.problems);
}

console.log('→ other places than npm');
{
  const git = await guard([...SAME, ['node_modules/left-pad-git', '1.0.0', { resolved: 'git+ssh://git@github.com/x/left-pad.git#abc' }]]);
  check(has(git.problems, 'left-pad-git@1.0.0', 'not fetched from the npm registry'), 'a git link stopped', git.problems);
  const moved = await guard([['node_modules/left-pad', '1.1.0', { resolved: 'https://evil.example/left-pad-1.1.0.tgz' }], ...SAME.slice(1)]);
  check(has(moved.problems, 'left-pad@1.1.0', 'not fetched from the npm registry'), 'a known package moved off npm stopped', moved.problems);
  const sheet = await guard([...SAME.slice(0, 3), ['apps/web/node_modules/xlsx', '0.20.4', { resolved: 'https://cdn.sheetjs.com/xlsx-0.20.4/xlsx-0.20.4.tgz' }]]);
  check(sheet.problems.length === 0, 'SheetJS from its same own site as before let in', sheet.problems);
  const sheetElse = await guard([...SAME.slice(0, 3), ['apps/web/node_modules/xlsx', '0.20.4', { resolved: 'https://cdn.example/xlsx-0.20.4.tgz' }]]);
  check(has(sheetElse.problems, 'xlsx@0.20.4', 'not fetched from the npm registry'), 'SheetJS from another site stopped', sheetElse.problems);
}

console.log('→ npm away: any doubt stops');
{
  down = true; calls.length = 0;
  const { problems } = await guard([['node_modules/left-pad', '1.1.0'], ...SAME.slice(1)]);
  down = false;
  check(has(problems, 'left-pad@1.1.0', 'npm did not answer'), 'not checked → not let in', problems);
  check(calls.filter((u) => u === `${R}left-pad`).length === 3, 'asked 3 times before giving up', calls);
}

console.log(failed ? `\n✗ ${failed} check(s) failed` : '\n✓ package guard: all checks passed');
process.exit(failed ? 1 : 0);
