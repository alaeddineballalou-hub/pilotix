// Security exam, the build's quick checks (ledger P1-03c, fix 1 of P1-03, ROADMAP Phase 1 item 10): a few plain reads
// of the code, seconds, no install, no server, no network, no AI. What each check expects lives in one place,
// packages/shared/src/security-exam.ts (read here directly by Node, no build needed):
//   raw-html      the web app writes raw HTML only in the reviewed places (EXAM_RAW_HTML), as many times as listed
//   headers       deploy/Caddyfile's app block carries EXAM_HEADERS and its Content-Security-Policy EXAM_CSP_REQUIRED,
//                 with no 'unsafe-inline' / 'unsafe-eval' script
//   hidden-files  no settings, key, database or source map file in apps/web/public; the web build's source maps hidden
//
//   node --experimental-strip-types scripts/security-quick.mjs                run the checks
//   node --experimental-strip-types scripts/security-quick.mjs --base <ref>   none when every file changed since <ref>
//                                                                             is docs (docs/…, *.md); a base Git does
//                                                                             not know: the checks run (never skipped)
//   … --base <ref> --scope-only                                               only say whether the checks are needed
//                                                                             (« docs-only change » or not), run none
// A check that fails: what and where, exit 1. The night exam (P1-03d) and the real site's checks (P1-03e) check the same
// points on a running copy. Rollback: drop the job « Security exam (quick checks) » of .github/workflows/build.yml.
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const exam = await import(pathToFileURL(join(ROOT, 'packages/shared/src/security-exam.ts')).href);
const { isSecretFile } = await import(pathToFileURL(join(ROOT, 'packages/shared/src/secret-scan.ts')).href);
const { EXAM_HEADERS, EXAM_RAW_HTML, RAW_HTML_SHAPES, EXAM_CSP_REQUIRED, EXAM_CSP_SCRIPT_REFUSED, EXAM_NEVER_PUBLIC, EXAM_DOCS_ONLY } = exam;

const WEB_SRC = 'apps/web/src';
const CODE = /\.(?:ts|tsx|js|jsx|mjs)$/;
const posix = (p) => p.split('\\').join('/');

function walk(dir, out = []) {
  if (!existsSync(dir)) return out;
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else out.push(p);
  }
  return out;
}

/** Every raw HTML spot of the web app (`root/apps/web/src`): file → [{ line, shape }]. */
export function rawHtmlSpots(root = ROOT) {
  const spots = new Map();
  for (const file of walk(join(root, WEB_SRC))) {
    if (!CODE.test(file)) continue;
    const rel = posix(relative(root, file));
    const lines = readFileSync(file, 'utf8').split('\n');
    lines.forEach((text, i) => {
      for (const [id, s] of Object.entries(RAW_HTML_SHAPES)) {
        const n = text.match(new RegExp(s.re.source, 'g'))?.length ?? 0;
        for (let k = 0; k < n; k++) spots.set(rel, [...(spots.get(rel) ?? []), { line: i + 1, shape: id, label: s.label }]);
      }
    });
  }
  return spots;
}

/** raw-html: the spots found = EXAM_RAW_HTML (file and count). */
export function checkRawHtml(root = ROOT) {
  const problems = [];
  const spots = rawHtmlSpots(root);
  for (const [file, list] of spots) {
    const allowed = EXAM_RAW_HTML[file]?.count ?? 0;
    if (list.length > allowed) {
      const where = list.map((s) => `${file}:${s.line} (${s.label})`).join(', ');
      problems.push(`${allowed ? `${list.length} raw HTML places, ${allowed} reviewed` : 'raw HTML in a file not reviewed'}: ${where} — show the text as text (React escapes it), or review the place and list it in EXAM_RAW_HTML (packages/shared/src/security-exam.ts) in the same commit`);
    }
  }
  for (const [file, { count }] of Object.entries(EXAM_RAW_HTML)) {
    const found = spots.get(file)?.length ?? 0;
    if (found < count) problems.push(`${file}: EXAM_RAW_HTML lists ${count} raw HTML places, ${found} found — take the gone ones off the list`);
  }
  return problems;
}

/** The body of a Caddyfile block that starts with `head {` (braces counted; null when absent). */
export function caddyBlock(text, head) {
  const lines = text.split(/\r?\n/);
  const start = lines.findIndex((l) => l.trim() === `${head} {`);
  if (start < 0) return null;
  let depth = 0;
  for (let i = start; i < lines.length; i++) {
    const clean = lines[i].replace(/"(?:[^"\\]|\\.)*"/g, '""').replace(/#.*$/, '');
    for (const ch of clean) depth += ch === '{' ? 1 : ch === '}' ? -1 : 0;
    if (depth === 0) return lines.slice(start + 1, i).join('\n');
  }
  return null;
}

/** headers: the app's block `(platform)` of deploy/Caddyfile carries the exam's headers and CSP. */
export function checkHeaders(root = ROOT) {
  const problems = [];
  const file = join(root, 'deploy/Caddyfile');
  if (!existsSync(file)) return ['deploy/Caddyfile: not found'];
  const block = caddyBlock(readFileSync(file, 'utf8'), '(platform)');
  if (block === null) return ['deploy/Caddyfile: the app\'s block « (platform) { … } » not found'];
  const lines = block.split('\n').map((l) => l.replace(/^\s+/, '')).filter((l) => !l.startsWith('#'));
  // a header line: « Name "value" » inside a header { } group, or « header [@matcher] Name "value" »
  const valuesOf = (name) => lines.map((l) => l.match(new RegExp(`^(?:header\\s+(?:@\\S+\\s+)?)?${name}\\s+"([^"]*)"\\s*$`))?.[1]).filter((v) => v !== undefined);
  for (const [name, value] of Object.entries(EXAM_HEADERS)) {
    const got = valuesOf(name);
    if (!got.includes(value)) problems.push(`deploy/Caddyfile (platform): ${name} "${value}" missing${got.length ? ` (found "${got.join('", "')}")` : ''}`);
    if (lines.some((l) => new RegExp(`^(?:header\\s+(?:@\\S+\\s+)?)?-${name}\\s*$`).test(l))) problems.push(`deploy/Caddyfile (platform): ${name} removed by a « -${name} » line`);
  }
  const csp = valuesOf('Content-Security-Policy');
  if (!csp.length) problems.push('deploy/Caddyfile (platform): no Content-Security-Policy');
  for (const policy of csp) {
    const directives = policy.split(';').map((d) => d.trim().split(/\s+/)).filter((d) => d[0]).map(([name, ...v]) => [name.toLowerCase(), ...v]);
    const has = (need) => directives.some((d) => d.join(' ') === need);
    for (const need of EXAM_CSP_REQUIRED) if (!has(need)) problems.push(`deploy/Caddyfile (platform): the Content-Security-Policy lacks « ${need} »`);
    // the directive that rules scripts (script-src, else default-src), and the finer ones that can loosen it
    const scripts = directives.find((d) => d[0] === 'script-src') ?? directives.find((d) => d[0] === 'default-src');
    if (!scripts) problems.push('deploy/Caddyfile (platform): the Content-Security-Policy has no script-src nor default-src');
    const ruling = [scripts, ...directives.filter((d) => d[0] === 'script-src-elem' || d[0] === 'script-src-attr')].filter(Boolean);
    for (const d of ruling) for (const bad of EXAM_CSP_SCRIPT_REFUSED) if (d.slice(1).includes(bad)) problems.push(`deploy/Caddyfile (platform): the Content-Security-Policy allows ${bad} in ${d[0]}`);
  }
  return problems;
}

/** hidden-files: apps/web/public holds no file that must never be served; the web build's source maps hidden. */
export function checkHiddenFiles(root = ROOT) {
  const problems = [];
  const pub = join(root, 'apps/web/public');
  for (const file of walk(pub)) {
    const rel = posix(relative(pub, file));
    if (isSecretFile(rel) || EXAM_NEVER_PUBLIC.some((re) => re.test(rel))) problems.push(`apps/web/public/${rel}: this file would be served to anyone (settings, key, database, copy or source map) — keep it out of the site's folder`);
  }
  const vite = ['apps/web/vite.config.ts', 'apps/web/vite.config.mts', 'apps/web/vite.config.js'].map((f) => join(root, f)).find(existsSync);
  if (!vite) problems.push('apps/web/vite.config.*: not found');
  else {
    const rel = posix(relative(root, vite));
    const text = readFileSync(vite, 'utf8');
    const lines = text.split(/\r?\n/);
    lines.forEach((l, i) => {
      const m = l.replace(/\/\/.*$/, '').match(/\bsourcemap\s*:\s*(.*)$/);
      if (!m) return;
      const value = m[1].replace(/,\s*$/, '').trim();
      // the maps are 'hidden' (made, never named in the files sent to browsers, kept out of the site) or not made at all
      const literals = value.match(/'[^']*'|"[^"]*"|\btrue\b|\bfalse\b/g) ?? [];
      const results = value.includes('?') ? value.split('?').slice(1).join('?').split(':').map((s) => s.trim()) : [value];
      const ok = results.every((r) => /^(['"])hidden\1$/.test(r) || r === 'false') && !literals.some((x) => x === 'true' || /inline/.test(x));
      if (!ok) problems.push(`${rel}:${i + 1}: sourcemap « ${value} » — only 'hidden' or false (a map sent to browsers shows the whole source)`);
    });
  }
  return problems;
}

export const QUICK_CHECKS = { 'raw-html': checkRawHtml, headers: checkHeaders, 'hidden-files': checkHiddenFiles };

/** Does a change of these paths need no quick check (every path docs)? An empty change runs them. */
export function docsOnly(paths) {
  return paths.length > 0 && paths.every((p) => EXAM_DOCS_ONLY.some((re) => re.test(posix(p))));
}

/** The paths changed since `base` in `cwd`, or null when Git does not know the base. */
export function changedSince(base, cwd = ROOT) {
  if (!base || /^0+$/.test(base)) return null;
  try {
    execFileSync('git', ['cat-file', '-e', `${base}^{commit}`], { cwd, stdio: 'ignore' });
    return execFileSync('git', ['diff', '--name-only', '--no-renames', '-z', base, 'HEAD'], { cwd, encoding: 'utf8' }).split('\0').filter(Boolean);
  } catch {
    return null;
  }
}

export function runQuick(root = ROOT) {
  const results = {};
  for (const [id, check] of Object.entries(QUICK_CHECKS)) results[id] = check(root);
  return results;
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const args = process.argv.slice(2);
  const i = args.indexOf('--base');
  if (i >= 0) {
    const paths = changedSince(args[i + 1] ?? '');
    if (paths === null) console.log(`base ${args[i + 1] || '(none)'} unknown here: the checks run`);
    else if (docsOnly(paths)) {
      console.log(`docs-only change (${paths.length} file${paths.length > 1 ? 's' : ''}): no quick check needed`);
      process.exit(0);
    } else console.log(`${paths.length} file${paths.length === 1 ? '' : 's'} changed, not only docs: the checks run`);
  }
  // --scope-only: say whether the checks are needed (the line above), run none (CI's first step)
  if (args.includes('--scope-only')) process.exit(0);
  const t0 = Date.now();
  let failed = 0;
  for (const [id, problems] of Object.entries(runQuick())) {
    if (problems.length) {
      failed++;
      console.log(`✗ ${id} — ${exam.EXAM_QUICK_CHECKS[id].what}`);
      for (const p of problems) console.log(`   ${p}`);
    } else console.log(`✓ ${id} — ${exam.EXAM_QUICK_CHECKS[id].what}`);
  }
  console.log(`${Object.keys(QUICK_CHECKS).length - failed}/${Object.keys(QUICK_CHECKS).length} quick checks passed in ${Date.now() - t0} ms`);
  if (failed) process.exit(1);
}
