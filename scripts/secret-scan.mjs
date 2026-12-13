// Secret scan (ledger P1-03a, ROADMAP Phase 1 item 10, security exam « keys only on the server » + « Git history »): a
// change that carries a real key is refused by the build. The shapes of a real key live in one place,
// packages/shared/src/secret-scan.ts (read here directly by Node, no build needed). No AI, no new package, no network.
//   node scripts/secret-scan.mjs                 every file Git keeps today (HEAD)
//   node scripts/secret-scan.mjs --base <ref>    the same, plus every file version each commit after <ref> writes (a
//                                                key added then removed in the same push still fails: it stays in the
//                                                history); a base Git does not know: the last 50 commits
//   node scripts/secret-scan.mjs --history       every version of every file in the whole history, once (slow)
// A key found: its file and line, the kind of key and its first 4 characters only (never the whole key), exit 1.
// A key that reached GitHub stays readable in the history even once deleted: replacing it is the only fix (only the
// owner can, in the service that gave it); docs/security-exam.md says how.
// Rollback: drop the job « Secret scan » of .github/workflows/build.yml.
import { execFileSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const { findSecrets, isSecretFile, secretScanSkips } = await import(pathToFileURL(join(ROOT, 'packages/shared/src/secret-scan.ts')).href);

/** a base Git does not know (new branch, force-push, manual run): this many last commits read instead */
const FALLBACK_COMMITS = 50;
/** files larger than this are built output or pictures, never a hand-written key */
const MAX_BYTES = 2 * 1024 * 1024;

const git = (args, opts = {}) => execFileSync('git', args, { cwd: opts.cwd ?? ROOT, maxBuffer: 512 * 1024 * 1024, encoding: opts.encoding ?? 'utf8', input: opts.input, stdio: ['pipe', 'pipe', opts.quiet ? 'ignore' : 'inherit'] });
const isText = (buf) => !buf.subarray(0, 8000).includes(0);

/** Every file Git keeps at HEAD (in `cwd`): its secret file names and keys. */
export function scanTracked(cwd = ROOT) {
  const problems = [];
  const files = git(['ls-files', '-z'], { cwd }).split('\0').filter(Boolean);
  const blobs = new Map(); // sha → [paths]
  for (const line of git(['ls-files', '-s', '-z'], { cwd }).split('\0').filter(Boolean)) {
    const [meta, path] = line.split('\t');
    const sha = meta.split(' ')[1];
    if (isSecretFile(path)) problems.push(`${path}: a settings or key file is never committed (it holds the real keys)`);
    if (secretScanSkips(path)) continue;
    blobs.set(sha, [...(blobs.get(sha) ?? []), path]);
  }
  // the same content in several files: read once, judged for each file (a key public in one file is not in another)
  for (const [, paths, text] of readBlobs([...blobs.keys()], cwd, (sha) => blobs.get(sha))) {
    for (const path of paths) for (const f of findSecrets(text, path)) problems.push(`${path}:${f.line}: ${f.label} (${f.id}) — ${f.hint}`);
  }
  return { problems, files: files.length };
}

/** Every file version the commits after `base` write (in `cwd`), read whole from Git (not from a diff's text, which a
 *  line starting with « ++ » could fool), and every secret file they add. A key already there before `base` would have
 *  failed an earlier push. */
export function scanCommits(base, cwd = ROOT) {
  const problems = [];
  const commits = git(['rev-list', '--reverse', base === '--root-all' ? 'HEAD' : `${base}..HEAD`], { cwd }).split('\n').filter(Boolean);
  const seen = new Set();
  for (const c of commits) {
    const short = c.slice(0, 9);
    // --raw -z: « :mode mode old new status\0path\0 » (renames and copies: two paths, the new one last); no quoting
    const parts = git(['diff-tree', '--no-commit-id', '-r', '--root', '-m', '--raw', '-z', '--diff-filter=AMRCT', c], { cwd }).split('\0');
    const wanted = new Map(); // sha → [paths] (judged per file, as scanTracked)
    for (let i = 0; i < parts.length; i++) {
      if (!parts[i].startsWith(':')) continue;
      const meta = parts[i].slice(1).split(' ');
      const status = meta[4] ?? '';
      const path = /^[RC]/.test(status) ? parts[(i += 2)] : parts[(i += 1)];
      if (!path) continue;
      if (isSecretFile(path)) problems.push(`commit ${short}, ${path}: a settings or key file is never committed`);
      if (meta[0] === '160000' || secretScanSkips(path) || seen.has(`${meta[3]}\t${path}`)) continue;
      seen.add(`${meta[3]}\t${path}`);
      wanted.set(meta[3], [...(wanted.get(meta[3]) ?? []), path]);
    }
    for (const [, paths, text] of readBlobs([...wanted.keys()], cwd, (sha) => wanted.get(sha))) {
      for (const path of paths) for (const f of findSecrets(text, path)) problems.push(`commit ${short}, ${path}:${f.line}: ${f.label} (${f.id}) — ${f.hint}`);
    }
  }
  return { problems, commits: commits.length };
}

/** Every version of every file of every branch and tag (in `cwd`), each read once. */
export function scanHistory(cwd = ROOT) {
  const problems = [];
  const paths = new Map(); // sha → first path seen
  for (const line of git(['rev-list', '--all', '--objects'], { cwd }).split('\n')) {
    const i = line.indexOf(' ');
    if (i > 0 && !paths.has(line.slice(0, i))) paths.set(line.slice(0, i), line.slice(i + 1));
  }
  for (const [, path] of paths) if (isSecretFile(path)) problems.push(`${path}: a settings or key file was committed once`);
  const check = git(['cat-file', '--batch-check=%(objectname) %(objecttype) %(objectsize)'], { cwd, input: [...paths.keys()].join('\n') + '\n' });
  const blobs = [];
  for (const l of check.split('\n')) {
    const [sha, type, size] = l.split(' ');
    if (type === 'blob' && Number(size) <= MAX_BYTES && !secretScanSkips(paths.get(sha) ?? '')) blobs.push(sha);
  }
  for (const [sha, , text] of readBlobs(blobs, cwd)) {
    for (const f of findSecrets(text, paths.get(sha))) problems.push(`${paths.get(sha)} (version ${sha.slice(0, 9)}):${f.line}: ${f.label} (${f.id}) — ${f.hint}`);
  }
  return { problems, blobs: blobs.length };
}

/** Read blobs by sha, 2 000 at a time: [sha, extra, text] for each text blob under MAX_BYTES. */
function* readBlobs(shas, cwd, extra = () => undefined) {
  for (let i = 0; i < shas.length; i += 2000) {
    const out = execFileSync('git', ['cat-file', '--batch'], { cwd, input: shas.slice(i, i + 2000).join('\n') + '\n', maxBuffer: 1024 * 1024 * 1024 });
    let p = 0;
    while (p < out.length) {
      const nl = out.indexOf(10, p);
      const [sha, type, size] = out.subarray(p, nl).toString('utf8').split(' ');
      const len = Number(size) || 0;
      const body = out.subarray(nl + 1, nl + 1 + len);
      p = nl + 1 + len + 1;
      if (type !== 'blob' || len > MAX_BYTES || !isText(body)) continue;
      yield [sha, extra(sha), body.toString('utf8')];
    }
  }
}

const main = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (main) {
  const args = process.argv.slice(2);
  const problems = [];
  if (args.includes('--history')) {
    const h = scanHistory();
    problems.push(...h.problems);
    console.log(`history: ${h.blobs} file versions read`);
  } else {
    const t = scanTracked();
    problems.push(...t.problems);
    console.log(`files kept today: ${t.files} read`);
    const i = args.indexOf('--base');
    let base = i >= 0 ? args[i + 1] ?? '' : null;
    if (base !== null) {
      let known = !/^0+$/.test(base);
      if (known) {
        try { git(['cat-file', '-e', `${base}^{commit}`], { quiet: true }); } catch { known = false; }
      }
      if (!known) {
        // a new branch, a force-push or a manual run: the last FALLBACK_COMMITS commits instead (never none)
        const count = Number(git(['rev-list', '--count', 'HEAD']).trim());
        const back = Math.min(FALLBACK_COMMITS, count);
        console.log(`base ${base || '(none)'} unknown here: the last ${back} commits are read`);
        base = back >= count ? '' : `HEAD~${back}`;
      }
      const c = base ? scanCommits(base) : scanCommits('--root-all');
      problems.push(...c.problems);
      console.log(`commits read: ${c.commits}`);
    }
  }
  if (problems.length) {
    console.error(`\n✗ ${problems.length} key(s) or key file(s) found — a real key never goes into Git:`);
    for (const p of problems) console.error(`  ${p}`);
    console.error('\nRemove it, keep it in the server\'s settings (deploy/.env) instead. If it already reached GitHub, it must be');
    console.error('replaced in the service that gave it: docs/security-exam.md « A key leaked ».');
    process.exit(1);
  }
  console.log('✓ no key and no key file found');
}
