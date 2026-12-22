// New secrets for the Cloudflare Turnstile widgets (platform/turnstilekeys.ts, ledger R-11e), with a made-up Cloudflare that
// keeps its rules: the old secret lives on, no second change within the 2 hours, a widget read shows its secret.
import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { CloudflareCall, migrate, migrateAll, pgliteTenancy, rotateTurnstileSecrets, sealString, seedBase, Tenancy } from '../index';

let t: Tenancy;
let cloud: Record<string, { secret: string; grace: boolean }>;
let lose: 'answer' | 'all' | null;
let bodies: unknown[];
const call: CloudflareCall = async (method, path, body) => {
  if (lose === 'all') throw new Error('Cloudflare : HTTP 503');
  const [, key, rotate] = /^\/challenges\/widgets\/([^/]+)(\/rotate_secret)?$/.exec(path)!;
  const w = cloud[key];
  if (!w) throw new Error('Cloudflare : 10001: not found');
  if (method === 'GET') return { sitekey: key, secret: w.secret };
  assert.ok(rotate);
  bodies.push(body);
  if (w.grace) throw new Error('Cloudflare : secret already rotated');
  Object.assign(w, { secret: `${w.secret}+`, grace: true });
  if (lose === 'answer') throw new Error('The operation was aborted due to timeout');
  return { sitekey: key, secret: w.secret };
};
const saved = async () => Object.fromEntries((await t.platform.query('SELECT sitekey, secret FROM platform.turnstile_widgets')).map((r: any) => [r.sitekey, r.secret]));

beforeEach(async () => {
  const { PGlite } = await import('@electric-sql/pglite');
  t = pgliteTenancy(new PGlite() as any);
  await migrate(t.shop('public'), (sql) => t.exec('public', sql));
  await seedBase(t.shop('public'), { email: 'owner@pilotix.dz', password: 'Owner-Password-1', name: 'Amine' });
  await migrateAll(t);
  cloud = { a: { secret: 'one', grace: false }, b: { secret: 'two', grace: false } };
  lose = null;
  bodies = [];
  for (const [k, w] of Object.entries(cloud)) await t.platform.query('INSERT INTO platform.turnstile_widgets (sitekey, secret, name) VALUES ($1, $2, $3)', [k, sealString(w.secret), `Pilotix ${k}`]);
});

test('every widget gets its new secret, the old one left alive at Cloudflare; a second press within 2 hours changes nothing and says so', async () => {
  assert.deepEqual(await rotateTurnstileSecrets(t, call), { changed: 2, failed: [] });
  assert.deepEqual(await saved(), { a: 'one+', b: 'two+' });
  assert.deepEqual(bodies, [{ invalidate_immediately: false }, { invalidate_immediately: false }]);
  const again = await rotateTurnstileSecrets(t, call);
  assert.equal(again.changed, 0);
  assert.deepEqual(again.failed.map((f) => f.name), ['Pilotix a', 'Pilotix b']);
  assert.match(again.failed[0].error, /already rotated/);
  assert.deepEqual(await saved(), { a: 'one+', b: 'two+' });
});

test('the answer lost on the way: the new secret is read back; Cloudflare away: the old ones stay', async () => {
  lose = 'answer';
  assert.deepEqual(await rotateTurnstileSecrets(t, call), { changed: 2, failed: [] });
  assert.deepEqual(await saved(), { a: 'one+', b: 'two+' });
  lose = 'all';
  assert.equal((await rotateTurnstileSecrets(t, call)).failed.length, 2);
  assert.deepEqual(await saved(), { a: 'one+', b: 'two+' });
});

test('changed at Cloudflare but not saved here (the database was away): pressed again, it repairs itself; one widget failing does not stop the others', async () => {
  cloud.b = { secret: 'two+', grace: true };
  delete cloud.a;
  const r = await rotateTurnstileSecrets(t, call);
  assert.equal(r.changed, 1);
  assert.deepEqual(r.failed.map((f) => f.name), ['Pilotix a']);
  assert.deepEqual(await saved(), { a: 'one', b: 'two+' });
});
