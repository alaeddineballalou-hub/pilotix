// Ledger R-07b: the phone app's build in a header is only a number to count. Read safely, never a right: the server's
// sign-in check marks it and decides nothing with it.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { APP_BUILD_HEADER, appBuildOf } from '@pilotix/shared';

const read = (p: string) => readFileSync(join(__dirname, '..', '..', '..', '..', p), 'utf8').replace(/\r\n/g, '\n');

test('appBuildOf: a plain number or nothing', () => {
  assert.equal(APP_BUILD_HEADER, 'x-pilotix-app');
  assert.ok(read('apps/web/src/lib/appBuild.ts').includes(`const HEADER = '${APP_BUILD_HEADER}';`), 'the page sends the name the server reads');
  assert.equal(appBuildOf('86'), 86);
  assert.equal(appBuildOf('0'), 0, 'an app made before the updater');
  for (const bad of [undefined, null, '', ' ', '-1', '8.6', '86, 57', '1e3', '0x10', '86a', '1234567', 86, ['86'], '٨٦']) assert.equal(appBuildOf(bad), null, String(bad));
});

test('the sign-in check marks the build on both its paths, after the session is accepted, and nothing else reads it', () => {
  const api = read('apps/server/src/api.ts');
  const guard = api.slice(api.indexOf('export class AuthGuard'), api.indexOf('\n}\n', api.indexOf('export class AuthGuard')));
  assert.equal(guard.match(/noteRequestWho\(ref\.shop\.slug, key\);\n\s+noteAppBuild\(req\.headers, c\.jti \?\? key\);/g)?.length, 2);
  assert.equal(api.match(/noteAppBuild\(/g)?.length, 2);
  const main = read('apps/server/src/main.ts');
  assert.match(main, /\n  await keepAppBuilds\(config\.redisUrl\);\n/, 'kept in Redis from the start');
  assert.match(main, /class LimitsKeeper[\s\S]*?\n    await stopKeepingAppBuilds\(\);\n[\s\S]*?\n\}\n/, 'the last marks sent when the server stops');
  assert.doesNotMatch(api, /appBuildOf|APP_BUILD_HEADER|x-pilotix-app/i);
});
