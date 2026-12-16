// Installs run no package script but the allowed ones, and see no secret (ledger P1-02c, AGENTS.md §3.11). With no
// network and no install, this check reads every place Pilotix installs packages and keeps them so:
//   1. every `npm ci` / `npm install` gives `--ignore-scripts`: a package's preinstall / install / postinstall never runs
//      by itself (a hacked version would run its own code there, on the runner or the server);
//   2. a script is run again only by `npm rebuild <names>`, every name in INSTALL_SCRIPTS_ALLOWED of the package guard
//      (scripts/package-guard.mjs: the one list); a bare `npm rebuild` (= every package's script) is refused;
//   3. in a workflow, a job whose install puts package code on the runner (anything but `--package-lock-only`) reads no
//      `secrets.` in the environment of its install step (the workflow's env, the job's env, the step's env and line),
//      and its checkout keeps no GitHub key in .git/config (`persist-credentials: false`): the allowed scripts and the
//      packages' own code then find no key to send away;
//   4. Pilotix CI checks the registry's signatures of the installed packages (`npm audit signatures` in build.yml).
// Left out on purpose: LEFT_OUT below. Rollback: drop the step « Install scripts and secrets » of build.yml.
//   node scripts/install-scripts-check.mjs
import { readFileSync, readdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { INSTALL_SCRIPTS_ALLOWED } from './package-guard.mjs';

// mobile.yml: a push changing it publishes the phone app (it is in its own `on: paths`), so its install line waits for
// the owner, as P1-02b's .npmrc for mobile/ (CLAUDE.md, RUNNER §6.2).
export const LEFT_OUT = { '.github/workflows/mobile.yml': 'a push changing it publishes the phone app (owner first)' };

const INSTALLS = new Set(['ci', 'install', 'i', 'add', 'update', 'up', 'upgrade', 'isntall', 'clean-install', 'ic', 'install-clean', 'isntall-clean',
  'install-test', 'it', 'install-ci-test', 'cit', 'clean-install-test', 'sit', 'dedupe', 'ddp', 'link', 'ln']);

const SEPARATORS = new Set([';', '&', '|', '(', ')', '{', '}']);
const ENDS_WORD = /[\s;&|(){}<>]/;

/** A redirection that starts at line[i] (`>`, `<` or `&>`): { end, dup } or null. `dup`: it copies one file number to
 *  another (`2>&1`, `>&-`, `<&0`) and has no target; otherwise its target is the next word. */
function redirectionAt(line, i) {
  let j;
  if (line[i] === '&' && line[i + 1] === '>') { j = i + 2; if (line[j] === '>') j++; return { end: j, dup: false }; } // &> &>>
  if (line[i] === '>') {
    j = i + 1;
    if (line[j] === '>' || line[j] === '|') j++; // >> and the « force » >|
    else if (line[j] === '&') j++;
    else return { end: j, dup: false };
  } else if (line[i] === '<') {
    j = i + 1;
    if (line[j] === '<') { j++; if (line[j] === '<' || line[j] === '-') j++; return { end: j, dup: false }; } // << <<- <<<
    if (line[j] === '>') return { end: j + 1, dup: false }; // <>
    if (line[j] !== '&') return { end: j, dup: false };
    j++;
  } else return null;
  // after >& or <&: a file number or « - » is a copy (no target); any other word is the target (bash's >&file = &>file)
  if (line[j] === '-' && (j + 1 === line.length || ENDS_WORD.test(line[j + 1]))) return { end: j + 1, dup: true };
  let k = j;
  while (k < line.length && line[k] >= '0' && line[k] <= '9') k++;
  if (k > j && (k === line.length || ENDS_WORD.test(line[k]))) return { end: k, dup: true };
  return { end: j, dup: false };
}

/** The end of the word that starts at or after line[k] (spaces skipped), quotes and escapes kept inside it. */
function wordEnd(line, k) {
  while (k < line.length && /[ \t]/.test(line[k])) k++;
  let q = null;
  for (; k < line.length; k++) {
    const c = line[k];
    if (q) { if (c === '\\' && q === '"') k++; else if (c === q) q = null; continue; }
    if (c === '\\') { k++; continue; }
    if (c === "'" || c === '"') { q = c; continue; }
    if (ENDS_WORD.test(c)) break;
  }
  return Math.min(k, line.length);
}

/** The line read as the shell reads it, before it is cut into commands (ledger P1-02d). Every redirection outside
 *  quotes is taken away with its target (`>/dev/null`, `2> log`, `2>&1`, `&> log`, `>& log`, `>| log`, `<<EOF`), so no
 *  `&` or `|` of a redirection cuts a command in two and the words after it stay that command's. A `>` or `<` inside
 *  quotes or escaped (`'>'`, `\>`, a Dockerfile `RUN ["npm", ">"]`) is an argument npm receives: it stays a word.
 *  Two readings: (1) a `;`, `&` or `|` inside quotes still cuts (`sh -c "npm ci; npm rebuild x"` is two commands);
 *  (2) it does not (`npm rebuild "esbuild;left-pad"` is one name). Both are checked: a quoted argument never hides a
 *  word, whichever way the shell reads it. */
export function shellReadings(line, quotes = true) {
  const a = [];
  const b = [];
  let q = null;
  let after = 0; // where the last redirection ended
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (q) {
      if (c === '\\' && q === '"' && i + 1 < line.length) { a.push(c, line[i + 1]); b.push(c, line[i + 1]); i++; continue; }
      if (c === q) q = null;
      a.push(c);
      b.push(SEPARATORS.has(c) ? '_' : c);
      continue;
    }
    if (c === '\\' && i + 1 < line.length) {
      a.push(c, line[i + 1]);
      b.push(c, SEPARATORS.has(line[i + 1]) ? '_' : line[i + 1]);
      i++;
      continue;
    }
    if (quotes && (c === "'" || c === '"')) { q = c; a.push(c); b.push(c); continue; }
    // `{fd}>log`, `{fd}<&0`: a named file number before a redirection is part of it, not a { … } group
    let at = i;
    const named = c === '{' ? line.slice(i, i + 80).match(/^\{[A-Za-z_]\w*\}(?=[<>])/) : null;
    if (named) at = i + named[0].length;
    const r = redirectionAt(line, at);
    if (!r) { a.push(c); b.push(c); continue; }
    // `2>`: a number written right before it, as a word of its own, is the file number, not a word
    let s = i;
    // only digits written as plain text since the last redirection (never what it took: `>&123>x`, review round 2)
    while (s > after && line[s - 1] >= '0' && line[s - 1] <= '9') s--;
    if (!named && s < i && line[i] !== '&' && (s === 0 || /[\s;&|(){}]/.test(line[s - 1]))) { a.length -= i - s; b.length -= i - s; }
    const end = r.dup ? r.end : wordEnd(line, r.end);
    a.push(' ');
    b.push(' ');
    i = end - 1;
    after = end;
  }
  const out = [a.join(''), b.join('')].filter((x, n, all) => all.indexOf(x) === n);
  // a quote never closed: the shell refuses the line, but read it again as if there were no quotes, so the open quote
  // hides no redirection target (`npm ci x" 2> --ignore-scripts`) and no word
  return q && quotes ? [...out, ...shellReadings(line, false)] : out;
}

/** The npm commands of one line: [{ cmd, words (after the command) }]. Words read one by one (no regex backtracking). */
export function npmCommands(line) {
  const out = [];
  const seen = new Set();
  // one shell command at a time: `a && b`, `a; b`, `a | b`, `{ a; }`, `(a)`, `$(a)` are separate commands
  // a `$(…)` value (`--before "$(date …)"`) is one word of its command, checked on its own too; so is a
  // process substitution `<(…)` / `>(…)` (npm receives its path, /dev/fd/63, as a word)
  const subs = [];
  const flat = line.replace(/[$<>]\(([^()]*)\)/g, (_, inner) => { subs.push(inner); return 'SUBST'; });
  const parts = [flat, ...subs].flatMap((text) => shellReadings(text)).flatMap((text) => text.split(/[;&|(){}]+/));
  for (const part of parts) {
    // quotes and JSON brackets off (`sh -c "npm ci"`, Dockerfile `RUN ["npm", "ci"]`)
    const words = part.split(/[\s,]+/).map((w) => w.replace(/^["'\[]+|["'\]]+$/g, '')).filter(Boolean);
    for (let i = 0; i < words.length; i++) {
      if (words[i] !== 'npm') continue;
      let j = i + 1;
      const opts = [];
      while (j < words.length && words[j].startsWith('-')) {
        opts.push(words[j]);
        const next = words[j + 1];
        j += !words[j].includes('=') && next !== undefined && !next.startsWith('-') && !INSTALLS.has(next) && next !== 'rebuild' && next !== 'rb' ? 2 : 1;
      }
      if (j >= words.length) continue;
      const found = { cmd: words[j], words: [...opts, ...words.slice(j + 1)] };
      const key = JSON.stringify(found);
      if (!seen.has(key)) { seen.add(key); out.push(found); }
      break;
    }
  }
  return out;
}

const code = (line) => line.replace(/(^|\s)#.*$/, '');
const indent = (line) => line.match(/^ */)[0].length;
// the last word that sets the flag wins, as npm reads it (`--ignore-scripts=false --ignore-scripts` = on)
const has = (words, flag) => {
  let on = false;
  for (const w of words) {
    if (w === '--') break; // after --, npm reads no option (P1-02d review)
    if (w === flag || w === `${flag}=true`) on = true;
    else if (w === `${flag}=false` || w === `--no-${flag.slice(2)}`) on = false;
  }
  return on;
};

/** Install and rebuild problems of one line (any file). Returns { problems, installs: [{ lockOnly }] }. */
function lineProblems(where, line) {
  const problems = [];
  const installs = [];
  for (const { cmd, words } of npmCommands(code(line))) {
    if (INSTALLS.has(cmd)) {
      if (!has(words, '--ignore-scripts')) problems.push(`${where}: npm ${cmd} without --ignore-scripts`);
      installs.push({ lockOnly: has(words, '--package-lock-only') });
    } else if (cmd === 'rebuild' || cmd === 'rb') {
      const names = words.filter((w) => !w.startsWith('-'));
      if (!names.length) problems.push(`${where}: npm ${cmd} with no package name runs every package's script: name them`);
      for (const n of names) {
        if (!INSTALL_SCRIPTS_ALLOWED.includes(n)) problems.push(`${where}: npm ${cmd} ${n} — not in INSTALL_SCRIPTS_ALLOWED (scripts/package-guard.mjs)`);
      }
    }
  }
  return { problems: [...new Set(problems)], installs }; // the two readings of a line may say the same thing
}

/** The block of lines under the line at `start` (more indented, blank lines kept). */
function blockAfter(lines, start) {
  const base = indent(lines[start]);
  let end = start + 1;
  while (end < lines.length && (!lines[end].trim() || indent(lines[end]) > base)) end++;
  return { start, end };
}

/** The step (`- …` list item) holding line i, inside a job's lines. */
function stepOf(lines, i, from, to) {
  for (let s = i; s >= from; s--) {
    const m = lines[s].match(/^(\s*)- /);
    if (m && m[1].length <= indent(lines[i])) {
      const ind = m[1].length;
      let e = s + 1;
      while (e < to && (!lines[e].trim() || indent(lines[e]) > ind)) e++;
      return { start: s, end: e };
    }
  }
  return { start: i, end: i + 1 };
}

// secrets.X, secrets['X'], toJSON(secrets), github.token (the GitHub key itself)
const SECRET = /\bsecrets\s*[.[)]|\bgithub\.token\b/;
const secretsIn = (lines, { start, end }) => lines.slice(start, end).some((l) => SECRET.test(code(l)));

/** @param {{ workflows: Record<string,string>, others: Record<string,string> }} files
 *  workflows: .github/workflows/*.yml; others: Dockerfiles and shell scripts that may install. */
export function check({ workflows, others }) {
  const problems = [];
  let signatures = false;

  for (const [name, text] of Object.entries(others)) {
    text.split(/\r?\n/).forEach((line, i) => problems.push(...lineProblems(`${name}:${i + 1}`, line).problems));
  }

  for (const [name, text] of Object.entries(workflows)) {
    if (LEFT_OUT[name]) continue;
    const lines = text.split(/\r?\n/);
    if (name.endsWith('/build.yml') && lines.some((l) => /npm audit signatures/.test(code(l)))) signatures = true;
    // the workflow's own env (top level)
    const wfEnv = lines.findIndex((l) => /^env:/.test(code(l)));
    const wfSecrets = wfEnv >= 0 && secretsIn(lines, blockAfter(lines, wfEnv));
    // jobs: the keys right under « jobs: »
    const jobsAt = lines.findIndex((l) => /^jobs:\s*$/.test(l));
    if (jobsAt < 0) continue;
    const jobStarts = [];
    let jobIndent = -1;
    for (let i = jobsAt + 1; i < lines.length; i++) {
      const l = lines[i];
      if (!l.trim() || /^\s*#/.test(l)) continue;
      if (indent(l) === 0) break;
      if (jobIndent < 0) jobIndent = indent(l);
      if (indent(l) === jobIndent && /^\s*[\w-]+:\s*$/.test(code(l))) jobStarts.push(i);
    }
    jobStarts.forEach((js, n) => {
      const je = n + 1 < jobStarts.length ? jobStarts[n + 1] : lines.length;
      const job = lines[js].trim().replace(/:$/, '');
      let runsPackages = false;
      const installSteps = [];
      for (let i = js + 1; i < je; i++) {
        const { problems: p, installs } = lineProblems(`${name}:${i + 1}`, lines[i]);
        problems.push(...p);
        if (installs.some((x) => !x.lockOnly)) { runsPackages = true; installSteps.push({ at: i, ...stepOf(lines, i, js + 1, je) }); }
      }
      if (!runsPackages) return;
      if (wfSecrets) problems.push(`${name} (${job}): the workflow's env reads secrets: an install step would see them`);
      const jobEnv = lines.slice(js + 1, je).findIndex((l) => indent(l) === jobIndent + 2 && /^\s*env:/.test(code(l)));
      if (jobEnv >= 0 && secretsIn(lines, blockAfter(lines, js + 1 + jobEnv))) problems.push(`${name} (${job}): the job's env reads secrets: its install step would see them`);
      for (const s of installSteps) if (secretsIn(lines, s)) problems.push(`${name}:${s.at + 1} (${job}): the install step reads secrets`);
      // every checkout of the job keeps no key in .git/config
      for (let i = js + 1; i < je; i++) {
        if (!/^\s*(- )?uses:\s*actions\/checkout@/.test(code(lines[i]))) continue;
        const step = stepOf(lines, i, js + 1, je);
        const kept = lines.slice(step.start, step.end).some((l) => /^\s*persist-credentials:\s*false\s*$/.test(code(l)));
        if (!kept) problems.push(`${name}:${i + 1} (${job}): checkout keeps GitHub's key in .git/config: add « with: persist-credentials: false »`);
      }
    });
  }
  if (!signatures) problems.push('.github/workflows/build.yml: no « npm audit signatures » step (the registry signatures of the installed packages)');
  return problems;
}

/** The repository's own files, as `check` reads them. */
export function readRepo(root) {
  const wfDir = join(root, '.github', 'workflows');
  const workflows = {};
  for (const f of readdirSync(wfDir).filter((f) => /\.ya?ml$/.test(f))) workflows[`.github/workflows/${f}`] = readFileSync(join(wfDir, f), 'utf8');
  const others = {};
  const files = execFileSync('git', ['ls-files', '--', '*Dockerfile*', '*.sh', 'package.json', '*/package.json'], { cwd: root, encoding: 'utf8' })
    .split('\n').filter((f) => f && !f.startsWith('mobile/') && !f.includes('node_modules/'));
  for (const f of files) {
    const text = readFileSync(join(root, f), 'utf8');
    // package.json: only its « scripts » (an npm script that installs is an install too)
    others[f] = f.endsWith('package.json') ? Object.values(JSON.parse(text).scripts ?? {}).join('\n') : text;
  }
  return { workflows, others };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const root = join(dirname(fileURLToPath(import.meta.url)), '..');
  const files = readRepo(root);
  const problems = check(files);
  for (const p of problems) console.log(`✗ ${p}`);
  if (problems.length) { console.log(`\n✗ install scripts and secrets: ${problems.length} problem(s)`); process.exit(1); }
  console.log(`✓ installs run no script but ${INSTALL_SCRIPTS_ALLOWED.join(', ')} and see no secret: ` +
    `${Object.keys(files.workflows).length - Object.keys(LEFT_OUT).length} workflows, ${Object.keys(files.others).length} other files` +
    ` (left out: ${Object.keys(LEFT_OUT).join(', ')})`);
}
