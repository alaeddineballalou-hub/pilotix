// The phone app's signing key saved on its own (ledger R-11c, docs/secrets.md §2.1), rehearsed with made-up keys.
//
//   node scripts/appkey-save-test.mjs     Linux, with docker, openssl, ssh-keygen and keytool (CI: build.yml); ~10 s
//
// It runs, as written, the lines of docs/secrets.md and the step « App signing key » of mobile.yml:
//   1. mobile.yml makes the app's key from a made-up deploy key (today's way)
//   2. the page's lines, on a made-up server holding that deploy key, give the text of ANDROID_TEST_KEYSTORE_BASE64
//   3. mobile.yml with that text and ANOTHER deploy key: the same certificate and the same private key
//   4. a deploy key that is not the app's: the lines refuse and give nothing to paste
// It never reads a real key, and nothing in mobile/ is changed.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => readFileSync(join(REPO, p), 'utf8').replace(/\r\n/g, '\n');
const BEGIN = ['-----BEGIN', 'PRIVATE KEY-----'].join(' '); // in two pieces: the secret scan looks for the whole line
const ok = (m) => console.log(`   ✓ ${m}`);

// ---------------------------------------------------------------- the lines under test, read from their files
const page = read('docs/secrets.md');
const blocks = [...page.matchAll(/```bash\n([\s\S]*?)```/g)].map((m) => m[1]).filter((b) => b.includes('app-key.mjs'));
assert.equal(blocks.length, 1, 'docs/secrets.md: one block saves the app key');
const SERVER = '/opt/pilotix';
const DEPLOY_KEY = '/root/.ssh/pilotix_github_deploy';
assert.ok(blocks[0].includes(`cd ${SERVER}\n`) && blocks[0].includes(`K=${DEPLOY_KEY}\n`), 'the block no longer names the server’s folder and key');

const workflow = read('.github/workflows/mobile.yml');
const step0 = workflow.split('      - name: App signing key\n')[1]?.split(/\n {6}- /)[0] ?? '';
const step = step0.split('        run: |\n')[1];
assert.ok(step?.includes('KEY_SHA256='), 'mobile.yml: the step « App signing key » was not read');
assert.match(step0, /KEY: \$\{\{ secrets\.ANDROID_TEST_KEYSTORE_BASE64 \}\}/, 'mobile.yml no longer reads the saved key');
assert.match(step0, /SEED: \$\{\{ secrets\.DEPLOY_SSH_KEY \}\}/, 'mobile.yml no longer makes the key from DEPLOY_SSH_KEY');
assert.ok(read('mobile/scripts/app-key.mjs').includes("const VERSION = 'pilotix android app key v1';"), 'app-key.mjs: another VERSION makes another app key');
const certs = [...new Set(workflow.match(/\b[0-9a-f]{64}\b/g))];
assert.equal(certs.length, 1, 'mobile.yml: exactly one certificate (the block reads the first)');

const T = mkdtempSync(join(tmpdir(), 'appkey-'));
const shm = () => readdirSync('/dev/shm').filter((f) => f.startsWith('pilotix-appkey.'));
const before = shm();
try {
  const makeKey = (name) => {
    execFileSync('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-C', 'made-up', '-f', join(T, name)]);
    return join(T, name);
  };
  /** mobile.yml's step, as GitHub runs it on main. */
  const github = (name, { KEY = '', SEED = '' }) => {
    const dir = join(T, name);
    mkdirSync(dir);
    writeFileSync(join(dir, 'env'), '');
    const r = spawnSync('bash', ['-eo', 'pipefail', '-c', step], {
      cwd: join(REPO, 'mobile'),
      encoding: 'utf8',
      env: { PATH: process.env.PATH, HOME: process.env.HOME, JAVA_HOME: process.env.JAVA_HOME ?? '', KEY, SEED, RUNNER_TEMP: dir, GITHUB_ENV: join(dir, 'env'), GITHUB_REF: 'refs/heads/main' },
    });
    assert.equal(r.status, 0, `mobile.yml's step failed: ${r.stdout}${r.stderr}`);
    const key = execFileSync('openssl', ['pkcs12', '-in', join(dir, 'pilotix.keystore'), '-passin', 'pass:android', '-nocerts', '-nodes'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    assert.ok(key.includes(BEGIN), 'the keystore holds no private key');
    return {
      from: /^app key: ((?:from|made from) .*)$/m.exec(r.stdout)[1],
      cert: /^KEY_SHA256=([0-9a-f]{64})$/m.exec(readFileSync(join(dir, 'env'), 'utf8'))[1],
      key: key.slice(key.indexOf(BEGIN)).trim(),
    };
  };
  /** The page's lines on a made-up server: its folder, its deploy key, and the certificate its mobile.yml accepts. */
  const server = (name, deployKey, cert) => {
    const dir = join(T, name);
    mkdirSync(join(dir, '.github/workflows'), { recursive: true });
    cpSync(join(REPO, 'mobile/scripts'), join(dir, 'mobile/scripts'), { recursive: true });
    writeFileSync(join(dir, '.github/workflows/mobile.yml'), workflow.replaceAll(certs[0], cert));
    return spawnSync('bash', ['-c', blocks[0].replace(`cd ${SERVER}\n`, `cd ${dir}\n`).replace(`K=${DEPLOY_KEY}\n`, `K=${deployKey}\n`)], { encoding: 'utf8' });
  };

  const oldKey = makeKey('old');
  const newKey = makeKey('new');
  const today = github('today', { SEED: readFileSync(oldKey, 'utf8') });
  assert.match(today.from, /made from DEPLOY_SSH_KEY/);
  ok('today: GitHub makes the app key from the (made-up) deploy key');

  const r = server('server', oldKey, today.cert);
  assert.equal(r.status, 0, `the page's lines failed: ${r.stderr}`);
  assert.match(r.stdout, /^SAME KEY AS THE PUBLISHED APP/m);
  const saved = r.stdout.split('\n').filter((l) => /^[A-Za-z0-9+/=]{1000,}$/.test(l));
  assert.equal(saved.length, 1, 'one line to paste');
  assert.doesNotMatch(r.stdout + r.stderr, /PRIVATE KEY/, 'the lines show nothing but the text to paste');
  assert.deepEqual(shm(), before, 'the key was left in /dev/shm');
  ok('the page’s lines give one line to paste, and leave no file behind');

  const after = github('after', { KEY: saved[0], SEED: readFileSync(newKey, 'utf8') });
  assert.match(after.from, /from ANDROID_TEST_KEYSTORE_BASE64/);
  assert.equal(after.cert, today.cert, 'another certificate: phones would refuse the update');
  assert.equal(after.key, today.key, 'another private key');
  ok('with that line saved and a new deploy key: the same certificate, the same private key');

  assert.notEqual(github('without', { SEED: readFileSync(newKey, 'utf8') }).cert, today.cert);
  ok('without it, a new deploy key makes another app key (the gap this closes)');

  const bad = server('wrong', newKey, today.cert);
  assert.notEqual(bad.status, 0, 'a wrong key was accepted');
  assert.match(bad.stdout, /^NOT THE APP'S KEY/m);
  assert.doesNotMatch(bad.stdout, /[A-Za-z0-9+/=]{100,}/, 'a wrong key was given to paste');
  assert.deepEqual(shm(), before, 'the key was left in /dev/shm');
  ok('a deploy key that is not the app’s: refused, nothing to paste');
  console.log('The app key saved on its own: PASSED');
} finally {
  rmSync(T, { recursive: true, force: true });
}
