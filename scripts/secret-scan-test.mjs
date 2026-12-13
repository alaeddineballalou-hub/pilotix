// The secret scan's own test (ledger P1-03a): a planted fake key fails it, normal code passes, the whole key is never
// printed. Runs in a throwaway Git repository in the temp folder; the planted keys are built while the test runs, so
// this file itself carries none. No network.
//   node scripts/secret-scan-test.mjs
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { scanTracked, scanCommits, scanHistory } from './secret-scan.mjs';

// the child scans get the same flag as this run (Node 22 before 22.18 reads a .ts file only with it)
const NODE_FLAGS = process.execArgv.filter((a) => a === '--experimental-strip-types');
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const { findSecrets, isSecretFile, SECRET_SHAPES } = await import(pathToFileURL(join(ROOT, 'packages/shared/src/secret-scan.ts')).href);
let n = 0;
const ok = (m) => { n++; console.log(`   ✓ ${m}`); };

// one planted value per shape, put together here so no line of this file has the shape itself
const r = (len, chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789') => Array.from({ length: len }, (_, i) => chars[(i * 7 + 3) % chars.length]).join('');
const UP = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
const planted = {
  'private-key': ['-----BEGIN', 'RSA PRIVATE KEY-----'].join(' '),
  aws: 'AK' + 'IA' + r(16, UP),
  github: 'gh' + 'p_' + r(36),
  anthropic: 'sk-' + 'ant-api03-' + r(40),
  openai: 'sk-' + 'proj-' + r(24) + 'T3Blbk' + 'FJ' + r(24),
  google: 'AI' + 'za' + r(35),
  stripe: 'sk_' + 'live_' + r(24),
  slack: 'xo' + 'xb-' + r(30),
  telegram: '123456789:' + 'AA' + r(33),
  meta: 'EA' + 'AB' + r(120),
  sendgrid: 'SG' + '.' + r(22) + '.' + r(43),
  npm: 'np' + 'm_' + r(36),
  cloudflare: 'CLOUDFLARE_API_TOKEN' + '=' + r(40),
  'url-password': 'postgres' + '://pilotix:' + r(16) + '@db.example.org:5432/pilotix',
};

// 1. every shape found, the whole value never in the message
assert.deepEqual(Object.keys(planted).sort(), SECRET_SHAPES.map((s) => s.id).sort(), 'one planted key per shape');
for (const [id, v] of Object.entries(planted)) {
  const f = findSecrets(`const x = "${v}";`, 'src/x.ts');
  assert.equal(f.length, 1, `${id} found once (${f.map((x) => x.id)})`);
  assert.equal(f[0].id, id);
  assert.ok(!f[0].hint.includes(v.slice(6)) && f[0].hint.length < 30, `${id}: only the start of the key is shown`);
}
ok(`each of the ${SECRET_SHAPES.length} shapes of a real key is found; the message shows its first 4 characters only`);

// 2. normal code passes
const normal = [
  "const url = 'postgres://pilotix:pilotix@localhost:5432/pilotix';",
  'DATABASE_URL: postgres://postgres:postgres@postgres:5432/pilotix',
  'const db = `postgres://${user}:${password}@${host}/x`;',
  "REDIS_URL=redis://:${REDIS_PASSWORD}@redis:6379",
  "export const TRAP_WEB_KEY = 'plx_live_m4A-uTtKUDY53z7COvabgn_b';",
  "headers: { authorization: `Bearer ${token}` }",
  "const sk = 'sk_test_' + id; // Stripe test mode",
  'AKIAIOSFODNN7EXAMPLE',
  'integrity: sha512-abcdefghijklmnopqrstuvwxyz0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ==',
];
for (const line of normal) assert.deepEqual(findSecrets(line, 'apps/server/src/x.ts'), [], line);
for (const glued of ['_' + planted.github, 'x' + planted.aws]) assert.equal(findSecrets(glued, 'src/x.ts').length, 1, glued.slice(0, 8));
ok('normal code passes (local database addresses, ${…} values, the trap alarm\'s fake keys, AWS\'s documentation example)');

// 3. the Firebase app key is public only in its own file
assert.equal(findSecrets(`"current_key": "${planted.google}"`, 'mobile/android/app/google-services.json').length, 0);
assert.equal(findSecrets(`"current_key": "${planted.google}"`, 'apps/web/src/firebase.ts').length, 1);
ok('a Google key passes only in mobile/android/app/google-services.json (Firebase ships it in the app on purpose)');

// 4. settings and key files
for (const p of ['.env', 'deploy/.env', 'apps/server/.env.production', 'id_rsa', 'deploy/server.pem', 'keys/upload.keystore']) assert.ok(isSecretFile(p), p);
for (const p of ['.env.example', 'deploy/.env.example', 'apps/server/src/env.ts', 'docs/keys.md', 'src/environment.ts']) assert.ok(!isSecretFile(p), p);
ok('a real .env or key file is refused; .env.example and code files pass');

// 5. a throwaway repository: the push's commits, today's files and the whole history
const dir = mkdtempSync(join(tmpdir(), 'pilotix-secret-scan-'));
const g = (...a) => execFileSync('git', ['-c', 'core.autocrlf=false', '-c', 'user.email=test@example.invalid', '-c', 'user.name=test', '-c', 'commit.gpgsign=false', ...a], { cwd: dir, encoding: 'utf8' });
try {
  g('init', '-q', '-b', 'main');
  mkdirSync(join(dir, 'src'));
  writeFileSync(join(dir, 'src/app.ts'), "export const hello = 'world';\n");
  writeFileSync(join(dir, '.env.example'), 'JWT_SECRET=\n');
  g('add', '.');
  g('commit', '-q', '-m', 'clean');
  const base = g('rev-parse', 'HEAD').trim();
  assert.deepEqual(scanTracked(dir).problems, []);
  assert.deepEqual(scanCommits(base, dir).problems, []);
  ok('a clean repository passes');

  // a key added in one commit and removed in the next: today's files are clean, the push still fails
  writeFileSync(join(dir, 'src/app.ts'), `export const hello = 'world';\nconst key = '${planted.github}';\n`);
  g('commit', '-q', '-am', 'add key');
  writeFileSync(join(dir, 'src/app.ts'), "export const hello = 'world';\n");
  g('commit', '-q', '-am', 'remove key');
  assert.deepEqual(scanTracked(dir).problems, []);
  const c = scanCommits(base, dir).problems;
  assert.equal(c.length, 1);
  assert.match(c[0], /src\/app\.ts:2: GitHub token \(github\) — ghp_… \(40 characters\)/);
  assert.ok(!c[0].includes(planted.github));
  ok('a key added then removed in the same push still fails it (it stays in the history), at its file and line');

  // review round 1: an added line starting with « ++ » once hid the next lines from the scan (read as a file header)
  writeFileSync(join(dir, 'src/e.ts'), `x\n++ b/x.png\n++ ${planted.aws}\nconst k = '${planted.npm}';\n`);
  g('add', '.');
  g('commit', '-q', '-m', 'tricky lines');
  g('rm', '-q', 'src/e.ts');
  g('commit', '-q', '-m', 'remove tricky');
  const t = scanCommits(base, dir).problems.filter((p) => p.includes('src/e.ts'));
  assert.equal(t.length, 2, t.join('\n'));
  assert.ok(t.some((p) => /src\/e\.ts:3: AWS access key/.test(p)) && t.some((p) => /src\/e\.ts:4: npm token/.test(p)));
  ok('lines starting with « ++ » hide nothing (each new file version is read whole)');

  const h = scanHistory(dir).problems.filter((p) => !p.includes('src/e.ts'));
  assert.equal(h.length, 1);
  assert.match(h[0], /^src\/app\.ts \(version [0-9a-f]{9}\):2: GitHub token/);
  ok('the history scan finds it too, in the old version of the file');

  // a real .env committed
  writeFileSync(join(dir, '.env'), 'JWT_SECRET=abc\n');
  g('add', '-f', '.env');
  g('commit', '-q', '-m', 'env');
  assert.ok(scanTracked(dir).problems.some((p) => p.startsWith('.env: ')));
  assert.ok(scanCommits(base, dir).problems.some((p) => /\.env: a settings or key file/.test(p)));
  g('rm', '-q', '--cached', '.env');
  unlinkSync(join(dir, '.env'));
  g('commit', '-q', '-m', 'no env');
  ok('a committed .env fails the scan');

  // review round 2: the same content in a public file and in another one is judged for each file
  mkdirSync(join(dir, 'mobile/android/app'), { recursive: true });
  const json = `{ "current_key": "${planted.google}" }\n`;
  writeFileSync(join(dir, 'mobile/android/app/google-services.json'), json);
  writeFileSync(join(dir, 'src/copy.json'), json);
  g('add', '.');
  g('commit', '-q', '-m', 'same content twice');
  const twice = [...scanTracked(dir).problems, ...scanCommits(base, dir).problems].filter((p) => p.includes('Google'));
  assert.ok(twice.length === 2 && twice.every((p) => p.includes('src/copy.json')), twice.join('\n'));
  g('rm', '-q', 'src/copy.json');
  g('commit', '-q', '-m', 'no copy');
  ok('the same content in the Firebase file and in another file: only the other file fails');

  // the command line: exit 1 and the plain message, on a copy of this repository's script and shapes
  mkdirSync(join(dir, 'scripts'));
  mkdirSync(join(dir, 'packages/shared/src'), { recursive: true });
  for (const p of ['scripts/secret-scan.mjs', 'packages/shared/src/secret-scan.ts']) writeFileSync(join(dir, p), readFileSync(join(ROOT, p)));
  writeFileSync(join(dir, 'src/planted.ts'), `export const k = '${planted.stripe}';\n`);
  g('add', '.');
  g('commit', '-q', '-m', 'planted');
  const run = spawnSync(process.execPath, [...NODE_FLAGS, 'scripts/secret-scan.mjs', '--base', base], { cwd: dir, encoding: 'utf8' });
  assert.equal(run.status, 1, run.stdout + run.stderr);
  assert.match(run.stderr, /src\/planted\.ts:1: Stripe live key \(stripe\) — sk_l… /);
  assert.ok(!(run.stdout + run.stderr).includes(planted.stripe), 'the whole key never printed');
  ok('the build step fails (exit 1) on a planted fake key and prints only its start');

  writeFileSync(join(dir, 'src/planted.ts'), 'export const k = process.env.STRIPE_KEY;\n');
  g('commit', '-q', '-am', 'key in settings');
  const clean = spawnSync(process.execPath, [...NODE_FLAGS, 'scripts/secret-scan.mjs'], { cwd: dir, encoding: 'utf8' });
  assert.equal(clean.status, 0, clean.stdout + clean.stderr);
  const newBranch = spawnSync(process.execPath, [...NODE_FLAGS, 'scripts/secret-scan.mjs', '--base', '0000000000000000000000000000000000000000'], { cwd: dir, encoding: 'utf8' });
  assert.equal(newBranch.status, 1, 'an unknown base still reads the last commits: the removed keys are found');
  assert.match(newBranch.stdout, /unknown here: the last \d+ commits are read/);
  g('checkout', '-q', '--orphan', 'fresh');
  g('commit', '-q', '-m', 'fresh start');
  const fresh = spawnSync(process.execPath, [...NODE_FLAGS, 'scripts/secret-scan.mjs', '--base', ''], { cwd: dir, encoding: 'utf8' });
  assert.equal(fresh.status, 0, fresh.stdout + fresh.stderr);
  ok('today\'s files clean → exit 0; an unknown or empty base (new branch, force-push, manual run) reads the last commits, never none');
} finally {
  rmSync(dir, { recursive: true, force: true });
}
console.log(`✓ secret scan: ${n} checks`);
