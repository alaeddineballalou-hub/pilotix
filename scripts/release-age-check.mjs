// No package version younger than 7 days is installed (ledger P1-02b, AGENTS.md §3.11). Three places say it and this
// check keeps them the same, with no network and no install:
//   1. `.npmrc` `min-release-age=7` next to every package-lock.json (npm 11.10+ reads it when it picks versions);
//   2. every `npm install` of a workflow gives `--before "$(date -u -d '7 days ago' …)"` (CI's npm 10 ignores line 1);
//      `npm ci` installs the lock file as it is: each version the lock file gains is checked by scripts/package-guard.mjs;
//   3. Dependabot proposes a version only once it is 7 days old (`cooldown: default-days: 7`; security updates skip it).
//   node scripts/release-age-check.mjs
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const DAYS = 7;

// Lock files without their own .npmrc, on purpose. mobile/: a push to main that changes mobile/ publishes the phone app
// (CLAUDE.md), so the line waits for the owner; mobile.yml installs it only from its lock file (`npm ci`).
export const NPMRC_LEFT_OUT = { mobile: 'a push changing mobile/ publishes the phone app; installed only with npm ci' };

// A command that picks versions itself (not `npm ci`): install, i, add, update, up, upgrade, options before it allowed
// (`npm --prefix x install`). Not covered on purpose: `npx` / `npm exec` of a package already in the lock file (the
// only one in CI: mobile.yml `npx cap sync`), pnpm / yarn (not used). `--before` uses GNU date: ubuntu runners only.
const SUBCOMMANDS = new Set(['install', 'i', 'add', 'update', 'up', 'upgrade', 'isntall']);
/** Whether a line runs npm with a command that picks versions. Words read one by one (linear: no regex backtracking). */
export function resolves(line) {
  const words = line.split(/[\s;&|()]+/).filter(Boolean);
  for (let i = 0; i < words.length; i++) {
    if (words[i] !== 'npm') continue;
    let j = i + 1;
    while (j < words.length && words[j].startsWith('-')) {
      // an option's value as its own word (`--prefix x`), unless that word is already the command
      const next = words[j + 1];
      j += !words[j].includes('=') && next !== undefined && !next.startsWith('-') && !SUBCOMMANDS.has(next) && /^--?(prefix|C|w|workspace|loglevel|registry|cache|userconfig|before)$/.test(words[j]) ? 2 : 1;
    }
    if (j < words.length && SUBCOMMANDS.has(words[j])) return true;
  }
  return false;
}

/** @param {{ npmrc: Record<string, string|null>, workflows: Record<string, string>, dependabot: string|null }} files
 *  npmrc: folder of each package-lock.json ('' = the root) → its .npmrc text (null when there is none). */
export function check({ npmrc, workflows, dependabot }) {
  const problems = [];

  for (const [dir, text] of Object.entries(npmrc)) {
    const where = dir ? `${dir}/.npmrc` : '.npmrc';
    if (NPMRC_LEFT_OUT[dir]) continue;
    if (text == null) { problems.push(`${where}: missing (its folder has a package-lock.json): add min-release-age=${DAYS}`); continue; }
    const lines = text.split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith('#') && !l.startsWith(';'));
    const age = lines.filter((l) => /^min-release-age\s*=/.test(l));
    if (age.length !== 1) problems.push(`${where}: needs exactly one line min-release-age=${DAYS} (found ${age.length})`);
    else if (age[0].replace(/\s/g, '') !== `min-release-age=${DAYS}`) problems.push(`${where}: ${age[0]} — must be min-release-age=${DAYS}`);
    if (lines.some((l) => /^before\s*=/.test(l))) problems.push(`${where}: a fixed before= date freezes every install: use min-release-age only`);
  }

  for (const [name, text] of Object.entries(workflows)) {
    text.split(/\r?\n/).forEach((line, i) => {
      const code = line.replace(/(^|\s)#.*$/, '');
      if (!resolves(code)) return;
      const m = code.match(/--before[= ]"\$\(date -u -d '(\d+) days ago' \+%FT%TZ\)"/);
      if (!m) problems.push(`${name}:${i + 1}: npm install without --before "$(date -u -d '${DAYS} days ago' +%FT%TZ)"`);
      else if (Number(m[1]) !== DAYS) problems.push(`${name}:${i + 1}: --before ${m[1]} days, must be ${DAYS}`);
    });
  }

  if (dependabot == null) problems.push('.github/dependabot.yml: missing');
  else {
    const blocks = dependabot.split(/\r?\n(?=\s*-\s+package-ecosystem:)/).slice(1);
    if (!blocks.length) problems.push('.github/dependabot.yml: no package-ecosystem found');
    for (const b of blocks) {
      const eco = b.match(/package-ecosystem:\s*["']?([\w-]+)/)?.[1] ?? '?';
      const cd = b.match(/\n(\s+)cooldown:\s*\r?\n((?:\1\s+.*\r?\n?)*)/);
      const days = cd?.[2].match(/^\s+default-days:\s*(\d+)\s*$/m)?.[1];
      if (!cd) problems.push(`.github/dependabot.yml (${eco}): no cooldown — add cooldown: default-days: ${DAYS}`);
      else if (Number(days) !== DAYS) problems.push(`.github/dependabot.yml (${eco}): cooldown default-days ${days ?? 'missing'}, must be ${DAYS}`);
    }
  }
  return problems;
}

/** The repository's own files, as `check` reads them. */
export function readRepo(root) {
  const locks = execFileSync('git', ['ls-files', '--', 'package-lock.json', '**/package-lock.json'], { cwd: root, encoding: 'utf8' })
    .split('\n').filter(Boolean);
  const npmrc = {};
  for (const lock of locks) {
    const dir = dirname(lock) === '.' ? '' : dirname(lock).replace(/\\/g, '/');
    const p = join(root, dir, '.npmrc');
    npmrc[dir] = existsSync(p) ? readFileSync(p, 'utf8') : null;
  }
  const wfDir = join(root, '.github', 'workflows');
  const workflows = {};
  for (const f of readdirSync(wfDir).filter((f) => /\.ya?ml$/.test(f))) workflows[`.github/workflows/${f}`] = readFileSync(join(wfDir, f), 'utf8');
  const dpath = join(root, '.github', 'dependabot.yml');
  return { npmrc, workflows, dependabot: existsSync(dpath) ? readFileSync(dpath, 'utf8') : null };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const root = join(dirname(fileURLToPath(import.meta.url)), '..');
  const files = readRepo(root);
  const problems = check(files);
  for (const p of problems) console.log(`✗ ${p}`);
  if (problems.length) { console.log(`\n✗ release age: ${problems.length} problem(s)`); process.exit(1); }
  const left = Object.keys(files.npmrc).filter((d) => NPMRC_LEFT_OUT[d]);
  console.log(`✓ release age ${DAYS} days: ${Object.keys(files.npmrc).length - left.length} .npmrc, ` +
    `${Object.keys(files.workflows).length} workflows, Dependabot cooldown` + (left.length ? ` (left out: ${left.join(', ')})` : ''));
}
