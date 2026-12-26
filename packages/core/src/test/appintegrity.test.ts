// P1-07c2a (D37, answer A): only a real phone-app login gets the phone session, once PLAY_INTEGRITY_MODE says so. The
// proof is Google Play Integrity's verdict for a one-time number the server made (core appintegrity.ts); the server
// (integrity.ts, signShop, /auth/app-nonce) and the page (lib/appProof.ts, backend.ts) are checked to use it, and the
// default mode keeps today's behaviour (the user agent alone).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { PLAY_INTEGRITY, integrityMode, judgeIntegrity, makeNonce, phoneSessionAllowed, readNonce, type IntegrityPayload } from '../appintegrity';

const ROOT = join(__dirname, '..', '..', '..', '..');
const read = (f: string) => readFileSync(join(ROOT, f), 'utf8').replace(/\r\n/g, '\n');
const SECRET = 'test-secret-0123456789abcdefghijklmnop';
const NOW = 1_765_000_000_000;
const R = Buffer.alloc(16, 7);

/** A verdict Google gives our app from the Play Store on a real phone, for `nonce`, made `agoMs` before NOW. */
const good = (nonce: string, agoMs = 1000): IntegrityPayload => ({
  requestDetails: { requestPackageName: 'com.pilotix.app', nonce, timestampMillis: String(NOW - agoMs) },
  appIntegrity: { appRecognitionVerdict: 'PLAY_RECOGNIZED', packageName: 'com.pilotix.app', certificateSha256Digest: ['CERT_A'] },
  deviceIntegrity: { deviceRecognitionVerdict: ['MEETS_DEVICE_INTEGRITY'] },
});

test('appintegrity: the numbers (our app, 300 s, the header, Google’s permission)', () => {
  assert.equal(PLAY_INTEGRITY.packageName, 'com.pilotix.app');
  assert.equal(JSON.parse(read('mobile/capacitor.config.json')).appId, PLAY_INTEGRITY.packageName);
  assert.equal(PLAY_INTEGRITY.maxAgeSeconds, 300);
  assert.equal(PLAY_INTEGRITY.header, 'x-pilotix-integrity');
  assert.equal(PLAY_INTEGRITY.scope, 'https://www.googleapis.com/auth/playintegrity');
});

test('appintegrity: the mode is off unless the server says watch or required', () => {
  assert.equal(integrityMode(undefined), 'off');
  assert.equal(integrityMode(''), 'off');
  assert.equal(integrityMode('yes'), 'off');
  assert.equal(integrityMode(' Watch '), 'watch');
  assert.equal(integrityMode('REQUIRED'), 'required');
});

test('appintegrity: a nonce is web-safe base64 of Google’s length, read back only by this server and only while fresh', () => {
  const n = makeNonce(SECRET, NOW, R);
  assert.match(n, /^[A-Za-z0-9_-]{16,500}$/);
  assert.notEqual(makeNonce(SECRET, NOW), makeNonce(SECRET, NOW), 'random part');
  const got = readNonce(SECRET, n, NOW + 299_000);
  assert.ok(got);
  assert.equal(got.id, `pi:${R.toString('hex')}`);
  assert.equal(readNonce(SECRET, n, NOW + 301_000), null, 'too old');
  assert.equal(readNonce(SECRET, n, NOW - 120_000), null, 'from the future');
  assert.equal(readNonce('another-secret-0123456789abcdefghijk', n, NOW), null, 'another server');
  // a changed time with the old signature
  const [, rand, sig] = Buffer.from(n, 'base64url').toString().split('.');
  const later = Buffer.from(`${Math.floor((NOW + 3_600_000) / 1000).toString(36)}.${rand}.${sig}`).toString('base64url');
  assert.equal(readNonce(SECRET, later, NOW + 3_600_000), null, 'signature covers the time');
  for (const bad of [undefined, null, 42, '', 'short', 'a'.repeat(501), 'not base64 !!!!!!!!!!!']) assert.equal(readNonce(SECRET, bad, NOW), null);
});

test('appintegrity: Google’s verdict for our app, on a real phone, for our fresh nonce, is good', () => {
  const n = makeNonce(SECRET, NOW, R);
  const v = judgeIntegrity(good(n), SECRET, NOW);
  assert.deepEqual(v, { ok: true, nonceId: `pi:${R.toString('hex')}` });
  assert.equal(judgeIntegrity(good(n), SECRET, NOW, ['CERT_A', 'CERT_B']).ok, true, 'signed by a listed certificate');
});

test('appintegrity: every other verdict is refused, with its reason', () => {
  const n = makeNonce(SECRET, NOW, R);
  const bad = (change: (p: IntegrityPayload) => void, reason: string, certs: string[] = []) => {
    const p = structuredClone(good(n));
    change(p);
    assert.deepEqual(judgeIntegrity(p, SECRET, NOW, certs), { ok: false, reason });
  };
  assert.deepEqual(judgeIntegrity(null, SECRET, NOW), { ok: false, reason: 'no verdict' });
  bad((p) => (p.requestDetails!.requestPackageName = 'com.other.app'), 'another app asked');
  bad((p) => (p.requestDetails!.nonce = makeNonce('another-secret-0123456789abcdefghijk', NOW)), 'nonce not ours or too old');
  bad((p) => (p.requestDetails!.nonce = makeNonce(SECRET, NOW - 400_000)), 'nonce not ours or too old');
  bad((p) => (p.requestDetails!.timestampMillis = String(NOW - 301_000)), 'verdict too old');
  bad((p) => delete p.requestDetails!.timestampMillis, 'verdict too old');
  bad((p) => (p.appIntegrity!.appRecognitionVerdict = 'UNRECOGNIZED_VERSION'), 'app UNRECOGNIZED_VERSION');
  bad((p) => (p.appIntegrity!.appRecognitionVerdict = 'UNEVALUATED'), 'app UNEVALUATED');
  bad((p) => (p.appIntegrity!.packageName = 'com.other.app'), 'another app');
  bad(() => undefined, 'app not signed by us', ['CERT_B']);
  bad((p) => (p.deviceIntegrity!.deviceRecognitionVerdict = []), 'not a real phone');
  bad((p) => (p.deviceIntegrity!.deviceRecognitionVerdict = ['MEETS_VIRTUAL_INTEGRITY']), 'not a real phone');
  bad((p) => delete p.deviceIntegrity, 'not a real phone');
});

test('appintegrity: who gets the phone session in each mode', () => {
  const ok = { ok: true as const, nonceId: 'pi:x' };
  const no = { ok: false as const, reason: 'no proof sent' };
  // never without the app's user agent
  for (const m of ['off', 'watch', 'required'] as const) for (const p of [null, ok, no]) assert.equal(phoneSessionAllowed(m, false, p), false);
  // off and watch: the user agent alone, as before
  for (const m of ['off', 'watch'] as const) for (const p of [null, ok, no]) assert.equal(phoneSessionAllowed(m, true, p), true);
  // required: a good proof too
  assert.equal(phoneSessionAllowed('required', true, ok), true);
  assert.equal(phoneSessionAllowed('required', true, no), false);
  assert.equal(phoneSessionAllowed('required', true, null), false);
});

test('appintegrity: the server and the page use the rule (signShop, /auth/app-nonce, once, the default off, the page’s header)', () => {
  const api = read('apps/server/src/api.ts');
  assert.match(api, /const phone = await phoneLogin\(this\.httpRequest\.headers, this\.core\);/);
  assert.match(api, /@Public\(\)\n  @Post\('auth\/app-nonce'\)\n  appNonce\(\) \{\n    return \{ nonce: newNonce\(\) \};/);
  const srv = read('apps/server/src/integrity.ts');
  assert.match(srv, /if \(mode === 'off' \|\| !ua\) return core\.phoneSessionAllowed\(mode, ua, null\);/, 'off: no call to Google');
  assert.match(srv, /core\.judgeIntegrity\(payload, config\.jwtSecret, Date\.now\(\), config\.playIntegrity\.certs\)/);
  assert.match(srv, /if \(proof\.ok\) proof = await useOnce\(proof\.nonceId, book\);/, 'a nonce counts once');
  assert.match(srv, /if \(usedHere\.has\(id\)\) return \{ ok: false, reason: 'nonce already used' \};\n  const until = [^\n]+\n  usedHere\.set\(id, until\);/, 'marked before any wait');
  assert.match(srv, /if \(await book\.isRevoked\(id\)\) return \{ ok: false, reason: 'nonce already used' \};\n    if \(!\(await book\.revoke\(id, new Date\(until\)\)\)\) return \{ ok: false, reason: 'nonce already used' \};\n  \} catch \{\n    return \{ ok: false, reason: 'nonce could not be kept as used' \};/, 'fails closed; written down already by another copy of the server: refused (S-05c)');
  assert.match(srv, /playintegrity\.googleapis\.com\/v1\/\$\{core\.PLAY_INTEGRITY\.packageName\}:decodeIntegrityToken/);
  assert.match(read('apps/server/src/config.ts'), /mode: integrityMode\(process\.env\.PLAY_INTEGRITY_MODE\),/);
  // the page: the proof's header on every request that logs in, only inside the app with the plugin
  const proof = read('apps/web/src/lib/appProof.ts');
  assert.match(proof, /export const PROOF_HEADER = 'x-pilotix-integrity';/);
  assert.match(proof, /export const PROOF_PLUGIN = 'PlayIntegrity';/);
  for (const p of ['/auth/login', '/auth/phone', '/auth/social', '/auth/pick', '/auth/switch', '/auth/add-store', '/auth/add-store/ticket', '/auth/signup/confirm', '/auth/delete-store', '/auth/door', '/rpc/me.password'])
    assert.ok(proof.includes(`  '${p}',\n`), `${p} carries the proof`);
  const web = read('apps/web/src/lib/backend.ts');
  assert.match(web, /const proof = await appProofHeader\(path, \(\) => fetch\(`\$\{base\}\/api\/auth\/app-nonce`, \{ method: 'POST' \}\)\.then\(\(r\) => r\.json\(\)\)\);/);
  assert.match(web, /\.\.\.\(this\.token \? \{ Authorization: `Bearer \$\{this\.token\}` \} : \{\}\), \.\.\.proof, \.\.\.extra \}/);
  assert.match(read('apps/web/src/lib/appBridge.ts'), /\{ plugin: 'PlayIntegrity', method: 'ready', methods: \['ready', 'proof'\] \},/);
});
