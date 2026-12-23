// Ledger R-07b: the phone app's build in a header is a number to count. Read safely, never a right: the server's sign-in
// check marks it and decides nothing with it. R-07d: only a shop action from an app older than the required build is
// refused (server oldapp.ts; its cases: scripts/oldapp-test.mjs).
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

test('R-07d: the minimum build is asked on the shop actions and the video pieces, nowhere else', () => {
  const api = read('apps/server/src/api.ts');
  // not in the sign-in check: login, support and the rest of the signed-in addresses are never refused
  assert.equal(api.match(/refuseOldApp\(/g)?.length, 1);
  assert.match(api, /private oldApp\(action: string, req: ShopRequest\) \{\n    return refuseOldApp\(req\.headers, action, async \(\) => \(await this\.core\.settings\(\)\)\.app\.minBuild\);/);
  assert.equal(api.match(/this\.oldApp\(/g)?.length, 2);
  const rpc = api.slice(api.indexOf("@Post('rpc/:name')"));
  const at = rpc.indexOf('await this.oldApp(name, req);');
  assert.ok(at > 0 && at < rpc.indexOf('this.core.call('), 'before the action runs: a refused call has done nothing');
  const put = api.slice(api.indexOf("@Put('cm/video/:id/:key')"), api.indexOf("@Post('rpc/:name')"));
  assert.ok(put.indexOf("await this.oldApp('cm.video.part', req);") > 0 && put.indexOf("await this.oldApp('cm.video.part', req);") < put.indexOf('writePart('));
  const { platform, mcp } = { platform: read('apps/server/src/platform.ts'), mcp: read('apps/server/src/mcp.ts') };
  assert.doesNotMatch(platform + mcp, /refuseOldApp/, 'the control room, where it is switched off again, is never refused');
});
