// P1-07c (D34, answer A): the phone app's session lives 7 days and moves on at each use; a phone not used for 7 days
// logs in again; « Se déconnecter » ends every renewed token of the session. The rule is in core appsession.ts; the
// server (AuthGuard, signShop, logout, CORS) and the web page (backend.ts) are checked to use it.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { APP_EXPIRES, APP_SESSION, appRenewal, isAppSession, isAppUserAgent, revokeUntil } from '../appsession';

const ROOT = join(__dirname, '..', '..', '..', '..');
const read = (f: string) => readFileSync(join(ROOT, f), 'utf8').replace(/\r\n/g, '\n');
const APP_UA = 'Mozilla/5.0 (Linux; Android 14; SM-A546B; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/131.0.0.0 Mobile Safari/537.36 PilotixApp';
const DAY = 86_400;
const now = 1_765_000_000;

test('appsession: the owner’s numbers (D34 A): 7 days unused ends it, renewed after an hour of use', () => {
  assert.equal(APP_SESSION.idleDays, 7);
  assert.equal(APP_EXPIRES, '7d');
  assert.equal(APP_SESSION.renewAfterSeconds, 3600);
  assert.equal(APP_SESSION.header, 'x-pilotix-token');
});

test('appsession: the phone app is told by its user agent; a browser is not', () => {
  assert.equal(isAppUserAgent(APP_UA), true);
  assert.equal(isAppUserAgent('Mozilla/5.0 (Windows NT 10.0) Chrome/131 Safari/537.36'), false);
  assert.equal(isAppUserAgent('NotPilotixAppX'), false);
  assert.equal(isAppUserAgent(undefined), false);
});

test('appsession: which tokens are phone sessions', () => {
  assert.equal(isAppSession({ sub: 1, app: 1, iat: now, exp: now + 7 * DAY }), true);
  // a browser token (12 h): never renewed, never longer
  assert.equal(isAppSession({ sub: 1, iat: now, exp: now + 12 * 3600 }), false);
  // a phone token made before this change (30 days, no mark): moved to the new rule at its first use
  assert.equal(isAppSession({ sub: 1, iat: now, exp: now + 30 * DAY }), true);
  // an unmarked token of a few days (JWT_EXPIRES set longer one day) is not taken for a phone session
  assert.equal(isAppSession({ sub: 1, iat: now, exp: now + 3 * DAY }), false);
  assert.equal(isAppSession({ sub: 1, iat: now, exp: now + 8 * DAY }), false);
  // a picker ticket, a door ticket or a staff token is never a shop phone session
  assert.equal(isAppSession({ sub: 1, app: 1, typ: 'pick', iat: now, exp: now + 30 * DAY }), false);
  assert.equal(isAppSession({ sub: 1, typ: 'device', iat: now, exp: now + 30 * DAY }), false);
});

test('appsession: a phone session used after an hour gets the same session for 7 days again; a browser never', () => {
  const c = { sub: 5, tv: 2, shop: 3, jti: 'j-1', app: 1, iat: now, exp: now + 7 * DAY };
  assert.equal(appRenewal(c, now + 60), null, 'renewed less than an hour ago: no new token');
  assert.deepEqual(appRenewal(c, now + 3600), { sub: 5, tv: 2, shop: 3, jti: 'j-1', app: 1 });
  // used on day 6: a new 7 days from now, so a phone used every few days never logs in again
  assert.deepEqual(appRenewal(c, now + 6 * DAY), { sub: 5, tv: 2, shop: 3, jti: 'j-1', app: 1 });
  // the old 30-day phone token moves to the marked one
  assert.deepEqual(appRenewal({ sub: 5, tv: 0, jti: 'old', iat: now, exp: now + 30 * DAY }, now + 2 * DAY), { sub: 5, tv: 0, jti: 'old', app: 1 });
  // a browser's 12 h token: never made longer
  assert.equal(appRenewal({ sub: 5, tv: 2, shop: 3, jti: 'b', iat: now, exp: now + 12 * 3600 }, now + 6 * 3600), null);
  assert.equal(appRenewal({ sub: 0, app: 1, iat: now, exp: now + 7 * DAY }, now + DAY), null, 'no person');
});

test('appsession: « Se déconnecter » refuses a phone session id as long as any of its renewed tokens could live', () => {
  const nowMs = now * 1000;
  // a phone token renewed 3 days ago ends in 4 days, but a copy renewed a minute ago would live 7: refused for 7 days
  assert.equal(revokeUntil({ sub: 1, jti: 'j', app: 1, iat: now - 3 * DAY, exp: now + 4 * DAY }, nowMs).getTime(), nowMs + 7 * DAY * 1000);
  // an old 30-day token that still has 20 days: refused for its 20 days
  assert.equal(revokeUntil({ sub: 1, jti: 'j', iat: now - 10 * DAY, exp: now + 20 * DAY }, nowMs).getTime(), (now + 20 * DAY) * 1000);
  // a browser token: until its own end, as before
  assert.equal(revokeUntil({ sub: 1, jti: 'b', iat: now, exp: now + 12 * 3600 }, nowMs).getTime(), (now + 12 * 3600) * 1000);
});

test('appsession: the server and the page use the rule (signShop, AuthGuard on both paths, logout, CORS, backend.ts)', () => {
  const api = read('apps/server/src/api.ts');
  assert.match(api, /const phone = core\.isAppUserAgent\(this\.httpRequest\.headers\['user-agent'\]\);/);
  assert.match(api, /this\.jwt\.signAsync\(phone \? \{ \.\.\.claims, app: 1 \} : claims, phone \? \{ expiresIn: core\.APP_EXPIRES \} : \{\}\)/);
  assert.doesNotMatch(api, /expiresIn: '30d'/, 'no shop token lives 30 days any more');
  const guard = api.slice(api.indexOf('export class AuthGuard'), api.indexOf('\n}\n', api.indexOf('export class AuthGuard')));
  assert.equal(guard.match(/await this\.renewApp\(ctx, c\);\n\s+return true;/g)?.length, 2, 'renewed on the cached path and the full path');
  assert.match(guard, /core\.appRenewal\(c, /);
  assert.match(guard, /header\?\.\(core\.APP_SESSION\.header, token\)/);
  assert.match(api, /await this\.core\.revoke\(String\(c\.jti\), core\.revokeUntil\(c, Date\.now\(\)\)\);/);
  assert.match(read('apps/server/src/main.ts'), /exposedHeaders: \[core\.APP_SESSION\.header\]/);
  const web = read('apps/web/src/lib/backend.ts');
  assert.match(web, /res\.headers\.get\('x-pilotix-token'\)/);
  assert.equal(web.match(/this\.renewed\(res, sent\);/g)?.length, 2, 'kept from actions and uploads');
  assert.match(web, /auth: \(cb\) => cb\(\{ token: this\.token \}\)/, 'the live updates reconnect with the current token');
});
