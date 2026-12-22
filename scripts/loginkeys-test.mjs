// R-11a: a planned change of JWT_SECRET, with real tokens and the server's own guards (no database, no network).
//
//   npm run build && node scripts/loginkeys-test.mjs
//
// The rule itself: packages/core/src/loginkeys.ts (loginkeys.test.ts); the whole server: scripts/keys-rehearsal.mjs.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const DIST = join(dirname(fileURLToPath(import.meta.url)), '..', 'apps/server/dist');
const require = createRequire(join(DIST, 'main.js'));
const hex = () => randomBytes(32).toString('hex');
const OLD = hex();
const NEW = hex();
const day = (ms) => `${new Date(Date.now() + ms).toISOString().slice(0, 19)}Z`;
Object.assign(process.env, { JWT_SECRET: NEW, JWT_SECRET_OLD: OLD, JWT_SECRET_OLD_UNTIL: day(8 * 86_400_000) });

const { JwtService } = require('@nestjs/jwt');
const { config } = require('./config.js');
const { readKeys, readLogin } = require('./loginkeys.js');
assert.ok(config.oldLoginKey.key, config.oldLoginKey.why);
const jwt = new JwtService({ secret: NEW, signOptions: { expiresIn: '12h' } });
const before = new JwtService({ secret: OLD, signOptions: { expiresIn: '12h' } });
const refused = (p, what) => assert.rejects(p, /invalid signature|jwt|expired/i, what);
const realNow = Date.now;
/** `f` once the old key's date is reached (this process's clock only; the tokens live longer than the wait). */
const after = async (f) => {
  const key = config.oldLoginKey.key;
  config.oldLoginKey.key = { ...key, untilMs: realNow() - 1 };
  try {
    await f();
  } finally {
    config.oldLoginKey.key = key;
  }
};

for (const kind of ['', ':pick', ':two-step', ':door', ':platform']) {
  const old = await before.signAsync({ sub: 7, typ: 'x' }, { secret: `${OLD}${kind}` });
  const now = await jwt.signAsync({ sub: 8 }, { secret: `${NEW}${kind}` });
  assert.equal((await readLogin(jwt, old, kind)).sub, 7, `${kind}: the old key reads`);
  assert.equal((await readLogin(jwt, now, kind)).sub, 8);
  await refused(before.verifyAsync(now, { secret: `${OLD}${kind}` }), `${kind}: a new token is not the old key's`);
  // one kind is never another, with the old key either
  for (const other of ['', ':pick', ':two-step', ':door', ':platform']) if (other !== kind) await refused(readLogin(jwt, old, other), `${kind} read as ${other}`);
  await after(() => refused(readLogin(jwt, old, kind), `${kind}: over`));
  await after(async () => assert.equal((await readLogin(jwt, now, kind)).sub, 8));
}
await refused(readLogin(jwt, await before.signAsync({ sub: 7 }, { expiresIn: -1 })), 'an old token already expired stays expired');
await refused(readLogin(jwt, await new JwtService({ secret: hex() }).signAsync({ sub: 7 })), 'a third key');
await refused(readLogin(jwt, `${Buffer.from('{"alg":"none"}').toString('base64url')}.${Buffer.from('{"sub":1}').toString('base64url')}.`), 'no signature');
assert.deepEqual(readKeys(':mcp'), [`${NEW}:mcp`, `${OLD}:mcp`]);
await after(async () => assert.deepEqual(readKeys(':mcp'), [`${NEW}:mcp`]));

// the server's own guards, with a phone session signed by the old key: let in, and renewed with the new key
const { AuthGuard } = require('./api.js');
const { PlatformGuard } = require('./platform.js');
const headers = {};
const ctx = (token) => ({ getHandler: () => null, getClass: () => null, switchToHttp: () => ({ getRequest: () => ({ headers: { authorization: `Bearer ${token}` } }), getResponse: () => ({ header: (k, v) => (headers[k] = v) }) }) });
const reflector = { getAllAndOverride: () => false };
const db = { query: async (sql) => (/token_version/.test(sql) ? [{ token_version: 0, tv: 0 }] : [{ id: 7, email: 'a@b.dz', name: 'A', active: true, roles: ['agent'], is_admin: false }]) };
const ref = { db, shop: { id: 3, slug: 's', status: 'active', kind: 'store' }, status: {} };
const fake = { isRevoked: async () => false, shop: async () => ref, primary: async () => ref, withShop: async (s) => s, touch() {}, authEpoch: 0, t: { platform: { query: async () => [] } } };
const guard = () => new AuthGuard(jwt, fake, reflector);
const phone = await before.signAsync({ sub: 7, tv: 0, shop: 3, jti: 'j', app: 1, iat: Math.floor(realNow() / 1000) - 7200 }, { expiresIn: '7d' });
assert.equal(await guard().canActivate(ctx(phone)), true);
assert.equal((await jwt.verifyAsync(headers['x-pilotix-token'], { secret: NEW })).jti, 'j', 'renewed with the new key: this phone no longer needs the old one');
await after(() => assert.rejects(guard().canActivate(ctx(phone)), /Session expirée/));
const staffToken = await before.signAsync({ st: 1, tv: 0, typ: 'staff' }, { secret: `${OLD}:platform` });
await after(() => assert.rejects(new PlatformGuard(jwt, fake, reflector).canActivate(ctx(staffToken)), /Session expirée/));
// with the old key the control room's token is read: what stops it here is the (empty) staff list
await assert.rejects(new PlatformGuard(jwt, fake, reflector).canActivate(ctx(staffToken)), /Compte désactivé/);

// config.ts in production: a wrong pair of lines never stops the server, and never opens
const conf = (env) => {
  const r = spawnSync(process.execPath, ['-e', `const{config}=require(${JSON.stringify(join(DIST, 'config.js'))});console.log(JSON.stringify([!!config.oldLoginKey.key,config.oldLoginKey.why]))`], {
    // (CI's own DATA_KEY is public: production refuses it, which is not what is checked here)
    env: { ...process.env, NODE_ENV: 'production', DATABASE_URL: 'postgres://x', DATA_KEY: '', ...env },
    encoding: 'utf8',
  });
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(r.stdout.trim().split('\n').at(-1));
};
assert.deepEqual(conf({}), [true, '']);
assert.deepEqual(conf({ JWT_SECRET_OLD: '', JWT_SECRET_OLD_UNTIL: '' }), [false, '']);
for (const env of [{ JWT_SECRET_OLD: 'ci-only-secret-0123456789abcdefghijklmnop' }, { JWT_SECRET_OLD: 'dev-only-secret-change-me-0123456789abcdef' }, { JWT_SECRET_OLD: 'short' }, { JWT_SECRET_OLD: NEW }, { JWT_SECRET_OLD_UNTIL: '' }, { JWT_SECRET_OLD_UNTIL: day(-1000) }, { JWT_SECRET_OLD_UNTIL: day(30 * 86_400_000) }]) {
  const [used, why] = conf(env);
  assert.ok(!used && why, JSON.stringify(Object.keys(env)));
  assert.ok(!why.includes(OLD), 'the key is never written in the log');
}
console.log('login keys: OK');
process.exit(0);
