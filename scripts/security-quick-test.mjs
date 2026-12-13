// The security exam's quick checks, their own test (ledger P1-03c): the real code passes; each thing they guard,
// planted in a throwaway copy in the temp folder, fails its check; a docs-only change runs none, any other change (or a
// base Git does not know) runs them. No network, no install.
//   node --experimental-strip-types scripts/security-quick-test.mjs
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { changedSince, checkHeaders, checkHiddenFiles, checkRawHtml, docsOnly, runQuick } from './security-quick.mjs';

const NODE_FLAGS = process.execArgv.filter((a) => a === '--experimental-strip-types');
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const { EXAM_POINTS, EXAM_QUICK_CHECKS, EXAM_RAW_HTML } = await import(pathToFileURL(join(ROOT, 'packages/shared/src/security-exam.ts')).href);
let n = 0;
const ok = (m) => { n++; console.log(`   ✓ ${m}`); };

// 1. the real code passes every check
for (const [id, problems] of Object.entries(runQuick(ROOT))) assert.deepEqual(problems, [], `${id} fails on the real code`);
ok('the real code passes the 3 quick checks');
for (const [id, c] of Object.entries(EXAM_QUICK_CHECKS)) for (const p of c.points) assert.ok(p in EXAM_POINTS, `${id}: ${p} is not an exam point`);
assert.equal(EXAM_POINTS['text-not-script'].part, 'P1-03c');
ok('each quick check guards points of EXAM_POINTS');

// a throwaway copy of what the checks read
const tmp = mkdtempSync(join(tmpdir(), 'pilotix-quick-'));
const copy = join(tmp, 'repo');
try {
  cpSync(join(ROOT, 'apps/web/src'), join(copy, 'apps/web/src'), { recursive: true });
  mkdirSync(join(copy, 'deploy'), { recursive: true });
  mkdirSync(join(copy, 'apps/web/public'), { recursive: true });
  // written with LF line ends, as CI checks them out (a Windows checkout has CRLF: planted below too)
  for (const f of ['deploy/Caddyfile', 'apps/web/vite.config.ts']) writeFileSync(join(copy, f), readFileSync(join(ROOT, f), 'utf8').replace(/\r\n/g, '\n'));
  writeFileSync(join(copy, 'apps/web/public/robots.txt'), 'User-agent: *\n');
  for (const [id, problems] of Object.entries(runQuick(copy))) assert.deepEqual(problems, [], `${id} fails on the copy`);
  ok('the throwaway copy passes too');

  const edit = (file, fn, check, expect, label) => {
    const p = join(copy, file);
    const before = readFileSync(p, 'utf8');
    const after = fn(before);
    assert.notEqual(after, before, `${label}: the plant changed nothing`);
    writeFileSync(p, after);
    try {
      const problems = check(copy);
      assert.ok(problems.some((x) => expect.test(x)), `${label}: not caught (${JSON.stringify(problems)})`);
    } finally {
      writeFileSync(p, before);
    }
    ok(label);
  };
  const plant = (file, text, check, expect, label) => {
    const p = join(copy, file);
    mkdirSync(dirname(p), { recursive: true });
    writeFileSync(p, text);
    try {
      const problems = check(copy);
      assert.ok(problems.some((x) => expect.test(x)), `${label}: not caught (${JSON.stringify(problems)})`);
    } finally {
      rmSync(p, { recursive: true, force: true });
    }
    ok(label);
  };

  // 2. raw-html: each shape in a new file, one more in a listed file, one gone from a listed file
  const shapes = {
    'dangerouslySetInnerHTML': 'export const A = (p: { t: string }) => <div dangerouslySetInnerHTML={{ __html: p.t }} />;\n',
    '.innerHTML =': 'export function f(el: HTMLElement, t: string) { el.innerHTML = t; }\n',
    '.innerHTML +=': 'export function f(el: HTMLElement, t: string) { el.innerHTML += t; }\n',
    '.outerHTML =': 'export function f(el: HTMLElement, t: string) { el.outerHTML = t; }\n',
    insertAdjacentHTML: "export function f(el: HTMLElement, t: string) { el.insertAdjacentHTML('beforeend', t); }\n",
    'document.write': 'export function f(t: string) { document.write(t); }\n',
    'srcDoc=': 'export const F = (p: { t: string }) => <iframe srcDoc={p.t} />;\n',
    createContextualFragment: 'export const f = (t: string) => document.createRange().createContextualFragment(t);\n',
    eval: 'export const f = (t: string) => eval(t);\n',
    'window.eval': 'export const f = (t: string) => window.eval(t);\n',
    'new Function': "export const f = (t: string) => new Function('x', t);\n",
  };
  for (const [label, text] of Object.entries(shapes)) plant('apps/web/src/pages/planted.tsx', text, checkRawHtml, /not reviewed: apps\/web\/src\/pages\/planted\.tsx:1 /, `raw-html: ${label} in a new file fails`);
  // reading the shapes does not trip on ordinary code
  plant('apps/web/src/pages/fine.tsx', "export const A = (p: { t: string }) => <div title={p.t}>{p.t}</div>;\nconst s = el.innerHTML === 'x';\nlog.write('x');\nconst v = model.eval(1) + retrieval(2);\n", (r) => { const p = checkRawHtml(r); return p.length ? p : ['clean']; }, /^clean$/, 'raw-html: text shown as text, a comparison of innerHTML, another .write, a method named eval — no problem');
  const listed = 'apps/web/src/ui/kit.tsx';
  assert.ok(EXAM_RAW_HTML[listed]);
  edit(listed, (s) => s + '\nexport const Raw = (p: { t: string }) => <b dangerouslySetInnerHTML={{ __html: p.t }} />;\n', checkRawHtml, /2 raw HTML places, 1 reviewed: apps\/web\/src\/ui\/kit\.tsx/, 'raw-html: one more place in a reviewed file fails');
  edit('apps/web/src/ui/edgeScroll.ts', (s) => s.replace(/hint\.innerHTML = /, 'hint.textContent = '), checkRawHtml, /edgeScroll\.ts: EXAM_RAW_HTML lists 1 .* 0 found/, 'raw-html: a reviewed place gone is to be taken off the list');

  // 3. headers: each header removed or changed, a « -Header » line, the CSP's required parts and refused sources
  const caddy = 'deploy/Caddyfile';
  edit(caddy, (s) => s.replace('\t\tStrict-Transport-Security "max-age=31536000; includeSubDomains"\n\t\tX-Content-Type-Options', '\t\tX-Content-Type-Options'), checkHeaders, /Strict-Transport-Security .* missing/, 'headers: HSTS removed from the app block fails');
  edit(caddy, (s) => s.replace('Strict-Transport-Security "max-age=31536000; includeSubDomains"\n\t\tX-Content', 'Strict-Transport-Security "max-age=300"\n\t\tX-Content'), checkHeaders, /Strict-Transport-Security .* missing \(found "max-age=300"\)/, 'headers: HSTS shortened fails');
  edit(caddy, (s) => s.replace('\t\tX-Content-Type-Options "nosniff"\n\t\tReferrer-Policy "strict-origin-when-cross-origin"\n\t\tPermissions', '\t\tReferrer-Policy "strict-origin-when-cross-origin"\n\t\tPermissions'), checkHeaders, /X-Content-Type-Options .* missing/, 'headers: nosniff removed fails');
  edit(caddy, (s) => s.replace('\t\tReferrer-Policy "strict-origin-when-cross-origin"\n\t\tPermissions', '\t\tReferrer-Policy "unsafe-url"\n\t\tPermissions'), checkHeaders, /Referrer-Policy .* missing/, 'headers: Referrer-Policy changed fails');
  edit(caddy, (s) => s.replace('header @app X-Frame-Options "DENY"', 'header @app X-Frame-Options "SAMEORIGIN"'), checkHeaders, /X-Frame-Options "DENY" missing/, 'headers: X-Frame-Options changed fails');
  edit(caddy, (s) => s.replace('\t\t-Server\n', '\t\t-Server\n\t\t-X-Content-Type-Options\n'), checkHeaders, /X-Content-Type-Options removed/, 'headers: a « -Header » line fails');
  edit(caddy, (s) => s.replace("object-src 'none'; ", ''), checkHeaders, /lacks « object-src 'none' »/, "headers: CSP without object-src 'none' fails");
  edit(caddy, (s) => s.replace("; frame-ancestors 'none'", ''), checkHeaders, /lacks « frame-ancestors 'none' »/, "headers: CSP without frame-ancestors 'none' fails");
  edit(caddy, (s) => s.replace("script-src 'self' 'wasm-unsafe-eval'", "script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval'"), checkHeaders, /allows 'unsafe-inline' in script-src/, "headers: CSP script-src 'unsafe-inline' fails");
  edit(caddy, (s) => s.replace("script-src 'self' 'wasm-unsafe-eval'", "script-src 'self' 'unsafe-eval'"), checkHeaders, /allows 'unsafe-eval' in script-src/, "headers: CSP script-src 'unsafe-eval' fails ('wasm-unsafe-eval' does not)");
  edit(caddy, (s) => s.replace("script-src 'self' 'wasm-unsafe-eval'", "script-src 'self' https: 'wasm-unsafe-eval'"), checkHeaders, /allows https: in script-src/, 'headers: CSP script-src https: (any site) fails');
  edit(caddy, (s) => s.replace("script-src 'self' 'wasm-unsafe-eval'", "script-src * 'self' 'wasm-unsafe-eval'"), checkHeaders, /allows \* in script-src/, 'headers: CSP script-src * fails');
  edit(caddy, (s) => s.replace("; object-src 'none'", "; script-src-elem 'self' 'unsafe-inline'; object-src 'none'"), checkHeaders, /allows 'unsafe-inline' in script-src-elem/, "headers: CSP script-src-elem 'unsafe-inline' fails");
  edit(caddy, (s) => s.replace("; object-src 'none'", "; SCRIPT-SRC-ELEM 'self' blob:; object-src 'none'"), checkHeaders, /allows blob: in script-src-elem/, 'headers: CSP script-src-elem blob: (any case) fails');
  edit(caddy, (s) => s.replace("; object-src 'none'", "; script-src-attr 'unsafe-inline'; object-src 'none'"), checkHeaders, /allows 'unsafe-inline' in script-src-attr/, "headers: CSP script-src-attr 'unsafe-inline' fails");
  edit(caddy, (s) => s.replace(/\t\theader Content-Security-Policy "[^"]*"\n/, ''), checkHeaders, /no Content-Security-Policy/, 'headers: CSP removed fails');
  edit(caddy, (s) => s.replace('(platform) {', '(site) {'), checkHeaders, /\(platform\).*not found/, "headers: the app's block renamed fails (never silently passes)");
  // the other site blocks' headers do not count for the app's block
  edit(caddy, (s) => { const at = s.indexOf('(platform) {'); const a = s.slice(at); return s.slice(0, at) + a.replace('\t\tX-Content-Type-Options "nosniff"\n\t\tReferrer-Policy "strict-origin-when-cross-origin"\n\t\tPermissions', '\t\tReferrer-Policy "strict-origin-when-cross-origin"\n\t\tPermissions'); }, checkHeaders, /X-Content-Type-Options .* missing/, "headers: another block's nosniff does not stand for the app's");

  // 4. hidden-files: files that would be served, and the web build's source maps
  for (const f of ['.env', '.env.production', 'backup.sql', 'dump.sql.gz', 'assets/index-abc.js.map', '.git/config', 'old.bak', 'data.sqlite', 'server.pem', 'id_rsa']) {
    plant(`apps/web/public/${f}`, 'x\n', checkHiddenFiles, new RegExp(`public/${f.replace(/[.]/g, '\\.')}: this file would be served`), `hidden-files: apps/web/public/${f} fails`);
  }
  const vite = 'apps/web/vite.config.ts';
  edit(vite, (s) => s.replace(/sourcemap: [^\n]*/, 'sourcemap: true,'), checkHiddenFiles, /sourcemap « true »/, 'hidden-files: sourcemap true fails');
  edit(vite, (s) => s.replace(/sourcemap: [^\n]*/, "sourcemap: 'inline',"), checkHiddenFiles, /sourcemap « 'inline' »/, "hidden-files: sourcemap 'inline' fails");
  edit(vite, (s) => s.replace(/sourcemap: [^\n]*/, "sourcemap: process.env.MAPS === '1' ? true : false,"), checkHiddenFiles, /sourcemap « .*\? true : false »/, 'hidden-files: sourcemap true behind a condition fails');
  edit(vite, (s) => s.replace(/sourcemap: [^\n]*/, 'sourcemap: maps,'), checkHiddenFiles, /sourcemap « maps »/, 'hidden-files: sourcemap read from a name it cannot judge fails');
  edit(vite, (s) => s.replace(/sourcemap: [^\n]*/, 'sourcemap: true,').replace(/\n/g, '\r\n'), checkHiddenFiles, /sourcemap « true »/, 'hidden-files: sourcemap true in a CRLF file (a Windows checkout) fails');
  edit(caddy, (s) => s.replace('header @app X-Frame-Options "DENY"', 'header @app X-Frame-Options "SAMEORIGIN"').replace(/\n/g, '\r\n'), checkHeaders, /X-Frame-Options "DENY" missing/, 'headers: a CRLF Caddyfile is read too');
  edit(vite, (s) => s.replace(/sourcemap: [^\n]*/, 'sourcemap: false,'), (r) => { const p = checkHiddenFiles(r); return p.length ? p : ['clean']; }, /^clean$/, 'hidden-files: sourcemap false passes');

  // 5. a docs-only change runs none; anything else, or an unknown base, runs them
  assert.equal(docsOnly(['docs/security-exam.md', 'docs/autopilot/LEDGER.md', 'AGENTS.md']), true);
  assert.equal(docsOnly(['docs/security-exam.md', 'scripts/security-quick.mjs']), false);
  assert.equal(docsOnly(['apps/web/src/ui/kit.tsx']), false);
  assert.equal(docsOnly(['.github/workflows/build.yml']), false);
  assert.equal(docsOnly([]), false);
  ok('docs only (docs/…, *.md) → none; code, a workflow or an empty change → the checks');
  const repo = join(tmp, 'git');
  mkdirSync(join(repo, 'docs'), { recursive: true });
  const git = (...a) => execFileSync('git', a, { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  git('init', '-q');
  git('config', 'user.email', 't@example.test');
  git('config', 'user.name', 't');
  git('config', 'core.autocrlf', 'false');
  writeFileSync(join(repo, 'a.ts'), 'x\n');
  git('add', '-A');
  git('commit', '-qm', 'one');
  const base = git('rev-parse', 'HEAD');
  writeFileSync(join(repo, 'docs/note.md'), 'x\n');
  git('add', '-A');
  git('commit', '-qm', 'docs');
  assert.deepEqual(changedSince(base, repo), ['docs/note.md']);
  assert.equal(docsOnly(changedSince(base, repo)), true);
  writeFileSync(join(repo, 'a.ts'), 'y\n');
  git('add', '-A');
  git('commit', '-qm', 'code');
  assert.equal(docsOnly(changedSince(base, repo)), false);
  // a code file moved into docs/ is a code change (its old path counts)
  const moved = git('rev-parse', 'HEAD');
  git('mv', 'a.ts', 'docs/a.md');
  git('commit', '-qm', 'move');
  assert.deepEqual(changedSince(moved, repo).sort(), ['a.ts', 'docs/a.md']);
  assert.equal(docsOnly(changedSince(moved, repo)), false);
  assert.equal(changedSince('0000000000000000000000000000000000000000', repo), null);
  assert.equal(changedSince('', repo), null);
  assert.equal(changedSince('1234567890abcdef1234567890abcdef12345678', repo), null);
  ok('the changed files read from Git (a move counts its old path); a zero, empty or unknown base → null (the checks run)');

  // 6. the command itself: an unknown base runs the checks and passes on the real code; a failure exits 1
  const run = spawnSync(process.execPath, [...NODE_FLAGS, join(ROOT, 'scripts/security-quick.mjs'), '--base', '0000000000000000000000000000000000000000'], { cwd: ROOT, encoding: 'utf8' });
  assert.equal(run.status, 0, run.stdout + run.stderr);
  assert.match(run.stdout, /unknown here: the checks run/);
  assert.match(run.stdout, /3\/3 quick checks passed/);
  ok('the command: an unknown base runs the 3 checks, exit 0 on the real code');
  const scope = spawnSync(process.execPath, [...NODE_FLAGS, join(ROOT, 'scripts/security-quick.mjs'), '--base', '', '--scope-only'], { cwd: ROOT, encoding: 'utf8' });
  assert.equal(scope.status, 0, scope.stdout + scope.stderr);
  assert.doesNotMatch(scope.stdout, /docs-only change/);
  assert.doesNotMatch(scope.stdout, /quick checks passed/);
  ok('--scope-only: says the checks are needed (never « docs-only » for an unknown base), runs none');
} finally {
  rmSync(tmp, { recursive: true, force: true });
}

console.log(`security quick checks: ${n} checks passed`);
