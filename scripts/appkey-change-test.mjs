// A new phone app key after a leak (ledger R-11f, docs/secrets.md §2.1), rehearsed with made-up apps.
//
//   node scripts/appkey-change-test.mjs     needs bash and node (CI: build.yml); a few seconds
//
// It runs mobile.yml's steps « The app's key », « The published app's key » and « Version card » as written. The apps are
// text files holding their certificate; apksigner and curl are stand-ins that read them. Nothing is downloaded or published.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..');
const workflow = readFileSync(join(REPO, '.github/workflows/mobile.yml'), 'utf8').replace(/\r\n/g, '\n');
const ok = (m) => console.log(`   ✓ ${m}`);

/** One step of mobile.yml: its « if » and its lines. */
function step(name) {
  const text = workflow.split(`      - name: ${name}\n`)[1]?.split(/\n {6}(?:- |#)/)[0];
  assert.ok(text?.includes('        run: |\n'), `mobile.yml: the step « ${name} » was not read`);
  return { if: /^ {8}if: (.*)$/m.exec(text)?.[1] ?? '', run: text.split('        run: |\n')[1].replace(/^ {10}/gm, '') };
}
const appKey = step("The app's key");
const published = step("The published app's key");
const installOver = step('Verify in-place Android upgrade from the published APK');
const card = step('Version card');
const download = step('Put it on the download page');

const line = (name) => new RegExp(`^  ${name}: (\\S+)$`, 'm').exec(workflow)?.[1];
const TODAY = line('APP_CERT');
assert.match(TODAY ?? '', /^[0-9a-f]{64}$/, 'mobile.yml: APP_CERT');
assert.match(line('APP_KEY_AFTER') ?? '', /^\d+$/, 'mobile.yml: APP_KEY_AFTER');
const main = "github.ref == 'refs/heads/main'";
assert.equal(published.if, main);
assert.equal(installOver.if, `${main} && env.INSTALL_OVER != 'no'`, 'the install-over test runs unless the key has just changed');
assert.equal(download.if, main);
assert.match(installOver.run, /^adb install "\$RUNNER_TEMP\/previous\.apk"$/m, 'the published app is installed first');
assert.match(installOver.run, /^adb install -r pilotix-test\.apk$/m, 'then the new one over it');
assert.doesNotMatch(workflow, /continue-on-error/, 'a failed check must stop the build');
const publishes = [...workflow.matchAll(/gh release create|action-gh-release|gh release upload/g)];
assert.ok(publishes.length === 1 && download.run.includes('gh release create'), 'one step only publishes');
const order = ["The app's key", "The published app's key", 'Verify in-place Android upgrade from the published APK', 'Put it on the download page'].map((n) => workflow.indexOf(`- name: ${n}\n`));
assert.deepEqual(order, [...order].sort((a, b) => a - b), 'the checks come before the download page');

const T = mkdtempSync(join(tmpdir(), 'appkey-change-'));
const unix = (p) => p.replaceAll('\\', '/');
try {
  const bin = join(T, 'bin');
  const tools = join(T, 'sdk/build-tools/35.0.0');
  mkdirSync(bin);
  mkdirSync(tools, { recursive: true });
  const script = (path, text) => {
    writeFileSync(path, `#!/usr/bin/env bash\n${text}\n`);
    chmodSync(path, 0o755);
  };
  // an app is a file holding its certificate
  script(join(tools, 'apksigner'), 'echo "Signer #1 certificate SHA-256 digest: $(cat "${@: -1}")"');
  // the download page is the folder $PAGE_DIR
  script(join(bin, 'curl'), 'for a in "$@"; do case "$a" in https://*) f="$PAGE_DIR/${a##*/}";; esac; done; [ -f "$f" ] || exit 22; cp "$f" "${@: -1}"');

  let n = 0;
  /** A build on GitHub: its key, the two lines of mobile.yml, its number, and the app published before it. */
  function build({ key, cert = TODAY, after, number, page, ref = 'refs/heads/main' }) {
    const dir = join(T, `run-${++n}`);
    const pageDir = join(dir, 'page');
    mkdirSync(pageDir, { recursive: true });
    if (page) {
      writeFileSync(join(pageDir, 'pilotix-test.apk'), page.key);
      writeFileSync(join(pageDir, 'app-version.json'), page.card);
    }
    writeFileSync(join(dir, 'pilotix-test.apk'), key);
    const envFile = join(dir, 'env');
    writeFileSync(envFile, '');
    const env = {
      ...process.env, PATH: `${bin}${delimiter}${process.env.PATH}`, ANDROID_HOME: unix(join(T, 'sdk')), RUNNER_TEMP: unix(dir), PAGE_DIR: unix(pageDir),
      GITHUB_ENV: unix(envFile), GITHUB_REF: ref, GITHUB_RUN_NUMBER: String(number), GITHUB_SHA: 'abcdef1234567', KEY_SHA256: key, APP_CERT: cert, APP_KEY_AFTER: String(after),
    };
    let out = '';
    const run = (s) => {
      for (const l of readFileSync(envFile, 'utf8').split('\n').filter(Boolean)) env[l.slice(0, l.indexOf('='))] = l.slice(l.indexOf('=') + 1);
      const r = spawnSync('bash', ['-e', '-c', s.run], { cwd: dir, env, encoding: 'utf8' });
      out += r.stdout + r.stderr;
      return r.status === 0;
    };
    const passed = run(appKey) && (ref !== 'refs/heads/main' || run(published)) && run(card);
    return { passed, out, over: env.INSTALL_OVER, page: passed ? { key, card: readFileSync(join(dir, 'app-version.json'), 'utf8') } : null };
  }

  const NEW = 'ab'.repeat(32);
  const OTHER = 'cd'.repeat(32);
  const v86 = { key: TODAY, card: '{"build":86,"sha":"e62a8a7","date":"2026-12-21T08:14:01Z","size":5887019,"fixedKey":true}\n' };

  const usual = build({ key: TODAY, after: 23, number: 87, page: v86 });
  assert.ok(usual.passed, usual.out);
  assert.equal(usual.over, 'yes');
  assert.equal(JSON.parse(usual.page.card).keyAfter, 23);
  assert.equal(JSON.parse(usual.page.card).fixedKey, true);
  ok('today’s key: published, and tested over the published app, as before');

  const silent = build({ key: NEW, after: 23, number: 87, page: v86 });
  assert.ok(!silent.passed && /not signed with the app's key/.test(silent.out), silent.out);
  ok('another key that nobody wrote in mobile.yml: refused');

  const half = build({ key: NEW, cert: NEW, after: 23, number: 87, page: v86 });
  assert.ok(!half.passed && /After a leak: write 86 /.test(half.out), half.out);
  ok('the certificate alone changed: refused, and it says which version to write');

  const branch = build({ key: NEW, after: 23, number: 87, page: v86, ref: 'refs/heads/preview/new-key' });
  assert.ok(branch.passed, branch.out);
  assert.match(branch.out, new RegExp(`signed by the certificate ${NEW}`));
  assert.ok(branch.out.includes(`PLAY_INTEGRITY_CERTS: ${Buffer.from(NEW, 'hex').toString('base64url')}`), branch.out);
  ok('on a branch: the log gives the new certificate, in its two writings');

  const change = build({ key: NEW, cert: NEW, after: 86, number: 88, page: v86 });
  assert.ok(change.passed, change.out);
  assert.equal(change.over, 'no');
  assert.equal(JSON.parse(change.page.card).keyAfter, 86);
  ok('both lines changed: published once without the install-over test, and the card tells the phones');

  const next = build({ key: NEW, cert: NEW, after: 86, number: 89, page: change.page });
  assert.ok(next.passed, next.out);
  assert.equal(next.over, 'yes');
  ok('the next app: tested over the published one again');

  const raced = build({ key: NEW, cert: NEW, after: 86, number: 89, page: usual.page });
  assert.ok(!raced.passed && /After a leak: write 87 /.test(raced.out), raced.out);
  ok('another app published meanwhile: refused, with the right number');

  assert.ok(!build({ key: TODAY, after: 86, number: 90, page: change.page }).passed, 'the leaked key came back');
  assert.ok(!build({ key: OTHER, cert: NEW, after: 86, number: 90, page: change.page }).passed, 'a third key passed');
  ok('the old key back, or a third key: refused');

  for (const after of [23, 85, 87, 88, 95]) {
    const moved = build({ key: NEW, cert: NEW, after, number: 90, page: change.page });
    assert.ok(!moved.passed && /write 86 back/.test(moved.out), `APP_KEY_AFTER ${after}: ${moved.out}`);
  }
  assert.ok(!build({ key: TODAY, after: 86, number: 87, page: v86 }).passed, 'the number alone changed');
  ok('the version number moved later, or alone: refused, with the number to write back');

  assert.ok(!build({ key: NEW, cert: NEW, after: 86, number: 88, page: null }).passed, 'no published app to compare with');
  assert.ok(!build({ key: NEW, cert: NEW, after: 86, number: 88, page: { key: TODAY, card: '{}' } }).passed, 'a card without a version');
  assert.ok(!build({ key: NEW, cert: NEW, after: 86, number: 88, page: { key: 'broken', card: v86.card } }).passed, 'a published app whose key is not read');
  ok('the published app or its version not readable: refused');
  console.log('A new phone app key: PASSED');
} finally {
  rmSync(T, { recursive: true, force: true });
}
