// The build of the phone app sent with each call (lib/appBuild, ledger R-07b): known only once the app has answered; an
// app without the updater says 0; silence or an odd answer sends nothing (a slow phone must not look like an old app).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

let n = 0;
const fresh = () => import(`../src/lib/appBuild.ts?page=${++n}`);

test('nothing is sent before the app has answered, then its build', async () => {
  const m = await fresh();
  assert.deepEqual(m.appBuildHeader(), {});
  let answer;
  const asked = m.learnAppBuild(() => new Promise((r) => (answer = r)));
  assert.deepEqual(m.appBuildHeader(), {}, 'a slow phone: still nothing');
  answer({ build: 86, version: '1.0.86' });
  await asked;
  assert.deepEqual(m.appBuildHeader(), { 'x-pilotix-app': '86' });
});

test('an app without the updater says 0; any other refusal or answer is « not known »', async () => {
  const m = await fresh();
  await m.learnAppBuild(() => Promise.reject(new Error('unable to find plugin : AppUpdate')));
  assert.deepEqual(m.appBuildHeader(), { 'x-pilotix-app': '0' });
  for (const ask of [
    () => Promise.reject(new Error('boom')),
    () => {
      throw new TypeError('nativePromise is not a function');
    },
    async () => null,
    async () => ({}),
    async () => ({ build: 0 }), // Android could not read the app's own number (AppUpdatePlugin.info)
    async () => ({ build: '57' }),
    async () => ({ build: 5.7 }),
  ]) {
    await m.learnAppBuild(ask);
    assert.deepEqual(m.appBuildHeader(), {}, String(ask));
  }
});

test('the page asks the app at its start, only inside the app, and both kinds of calls carry the header', () => {
  const read = (f) => readFileSync(new URL(`../src/lib/${f}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
  assert.match(read('appUpdate.ts'), /export function startAppUpdates\(\) \{\n  if \(!inApp\(\)\) return;\n[^\n]*\n  void learnAppBuild\(\(\) => native\('info'\)\);/);
  assert.equal(read('backend.ts').match(/\.\.\.appBuildHeader\(\)/g)?.length, 2, 'actions and uploads');
});

test('R-07d: the server refuses this app as too old (426): the page is told, and only then', async () => {
  const m = await fresh();
  m.noteAppRefused(426); // before anybody listens: nothing, never an error
  let told = 0;
  m.onAppRefused(() => told++);
  for (const s of [200, 201, 400, 401, 402, 403, 409, 429, 500, 503]) m.noteAppRefused(s);
  assert.equal(told, 0);
  m.noteAppRefused(426);
  assert.equal(told, 1);
  const read = (f) => readFileSync(new URL(`../src/lib/${f}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
  assert.equal(read('backend.ts').match(/\n    noteAppRefused\(res\.status\);\n    if \(!res\.ok\) throw/g)?.length, 2, 'actions and uploads');
  assert.match(read('appUpdate.ts'), /\n  onAppRefused\(\(\) => \{\n    if \(state\?\.need !== 'required' && [^\n]*\) void check\(\);/);
  // a call recording waiting on the phone: kept for after the update, never counted as refused (3 refusals drop it)
  assert.match(read('callSync.ts'), /const stop = [^\n]*e\.status === 426;/);
});
