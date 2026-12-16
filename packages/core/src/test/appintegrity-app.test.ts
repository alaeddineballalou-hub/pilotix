// P1-07c2b (D37 A): the phone app's part of the Play Integrity proof (mobile/ PlayIntegrityPlugin.java). The app is
// Java and has no unit tests on CI's computer, so its contract with the page (lib/appProof.ts, lib/appBridge.ts) and
// with the server's nonce (appintegrity.ts › makeNonce) is pinned here from its source.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { makeNonce } from '../appintegrity';

const ROOT = join(__dirname, '..', '..', '..', '..');
const read = (f: string) => readFileSync(join(ROOT, f), 'utf8').replace(/\r\n/g, '\n');
const APP = 'mobile/android/app/src/main/java/com/pilotix/app/';
const plugin = read(`${APP}PlayIntegrityPlugin.java`);

/** The app's nonce rule, the same text as in the Java source. */
const appNonce = (() => {
  const m = plugin.match(/Pattern\.compile\("([^"]+)"\)/);
  assert.ok(m, 'the plugin checks the nonce with a pattern');
  return new RegExp(m[1]);
})();

test('the plugin is the one the page looks for, with the methods it calls', () => {
  const proof = read('apps/web/src/lib/appProof.ts');
  const bridge = read('apps/web/src/lib/appBridge.ts');
  const name = proof.match(/PROOF_PLUGIN = '([^']+)'/)?.[1];
  assert.equal(name, 'PlayIntegrity');
  assert.match(plugin, new RegExp(`@CapacitorPlugin\\(name = "${name}"\\)`));
  const probe = bridge.match(/\{ plugin: 'PlayIntegrity', method: '(\w+)', methods: \[([^\]]+)\] \}/);
  assert.ok(probe, 'appBridge probes the plugin');
  const methods = [...probe[2].matchAll(/'(\w+)'/g)].map((m) => m[1]);
  assert.deepEqual(methods.sort(), ['proof', 'ready']);
  for (const m of methods) assert.match(plugin, new RegExp(`@PluginMethod\\n\\s+public void ${m}\\(PluginCall call\\)`), m);
  // the page sends { nonce } and reads { token }
  assert.match(proof, /nativePromise!\(PROOF_PLUGIN, 'proof', \{ nonce: n \}\)/);
  assert.match(plugin, /call\.getString\("nonce"\)/);
  assert.match(plugin, /r\.put\("token", token\)/);
});

test('the app takes every nonce the server makes and refuses others', () => {
  for (let i = 0; i < 200; i++) {
    const n = makeNonce(`secret-${i}`, 1_765_000_000_000 + i * 997_331);
    assert.match(n, appNonce, n);
  }
  for (const bad of ['', 'short', 'a'.repeat(15), 'a'.repeat(501), 'abc+/def=ghijklmnop', 'abcdefghijklmnop qrs', 'abcdefghijklmnop\n'])
    assert.doesNotMatch(bad, appNonce, JSON.stringify(bad));
  assert.match('a'.repeat(16), appNonce);
  assert.match('a'.repeat(500), appNonce);
});

test('the app registers it before the bridge starts, and asks Google with the nonce only', () => {
  const main = read(`${APP}MainActivity.java`);
  assert.match(main, /registerPlugin\(PlayIntegrityPlugin\.class\);[\s\S]*super\.onCreate\(savedInstanceState\)/);
  // a classic request carrying the server's nonce; the token is handed back, never written down
  assert.match(plugin, /IntegrityTokenRequest\.builder\(\)\.setNonce\(nonce\)/);
  assert.match(plugin, /requestIntegrityToken\(/);
  assert.doesNotMatch(plugin, /\bLog\.|System\.out|SharedPreferences|getSharedPreferences/);
  // a bad nonce is refused before Google is asked
  const proof = plugin.slice(plugin.indexOf('public void proof'));
  assert.ok(proof.indexOf('NONCE.matcher') < proof.indexOf('requestIntegrityToken'));
});

test("Google's library is pinned in one place, a version older than 7 days", () => {
  const gradle = read('mobile/android/app/build.gradle');
  const vars = read('mobile/android/variables.gradle');
  assert.match(gradle, /implementation "com\.google\.android\.play:integrity:\$playIntegrityVersion"/);
  assert.match(vars, /playIntegrityVersion = '1\.6\.0'/);
  assert.doesNotMatch(gradle, /play:integrity:\d/);
});
