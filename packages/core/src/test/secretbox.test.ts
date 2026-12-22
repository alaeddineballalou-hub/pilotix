// Saved secrets kept sealed (secretbox.ts, platform/sealing.ts). A stand-in sealer here (the server's is AES-256-GCM
// with DATA_KEY: apps/server/src/secretbox.ts, checked end to end by scripts/secrets-test.mjs).
import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import {
  call,
  changingKey,
  login,
  migrate,
  migrateAll,
  pgliteTenancy,
  renewDeep,
  sealDeep,
  sealPlatformSetting,
  sealSetting,
  sealStoredSecrets,
  sealString,
  seedBase,
  useSecretSealer,
  type Db,
} from '../index';

const OWNER = { email: 'owner@pilotix.dz', password: 'Owner-Password-1', name: 'Amine' };
const fake = (s: string) => `enc:v1:${Buffer.from(s).toString('base64url')}`;
after(() => useSecretSealer(null));

test('without a sealer (the demo in the browser) nothing changes', () => {
  useSecretSealer(null);
  assert.equal(sealString('tok'), 'tok');
  assert.deepEqual(sealDeep({ a: 'x', n: 1 }), { a: 'x', n: 1 });
  assert.equal(sealSetting('secret_meta_token', 'tok'), 'tok');
});

test('with one: secret settings sealed whole, couriers’ keys every text, the control room’s secret fields only', () => {
  useSecretSealer(fake);
  assert.equal(sealString('tok'), fake('tok'));
  assert.equal(sealString(fake('tok')), fake('tok'), 'never sealed twice');
  assert.equal(sealString(''), '', 'an empty value stays empty');
  assert.equal(sealSetting('secret_meta_token', 'tok'), fake('tok'));
  assert.deepEqual(sealSetting('secret_notify_sms', { key: 'k', on: true }), { key: fake('k'), on: true });
  assert.deepEqual(sealSetting('shop', { name: 'Ma boutique' }), { name: 'Ma boutique' }, 'an ordinary setting stays readable');
  assert.deepEqual(sealDeep({ api_id: '12', api_token: 'abc', demo: true, list: ['x'] }), { api_id: fake('12'), api_token: fake('abc'), demo: true, list: [fake('x')] });
  assert.deepEqual(sealPlatformSetting('whatsapp_otp', { on: true, phoneId: '123', token: 'T' }), { on: true, phoneId: '123', token: fake('T') });
  assert.deepEqual(sealPlatformSetting('cloudflare_turnstile', { accountId: 'acc', token: 'T' }), { accountId: 'acc', token: fake('T') });
  assert.deepEqual(sealPlatformSetting('pilot_key', { key: 'sk-ant' }), { key: fake('sk-ant') });
  assert.deepEqual(sealPlatformSetting('signup', { open: true }), { open: true });
});

test('what was saved readable is sealed at the start, once, everywhere; a new secret is sealed as it is saved', async () => {
  useSecretSealer(null);
  const { PGlite } = await import('@electric-sql/pglite');
  const t = pgliteTenancy(new PGlite() as any);
  const db = t.shop('public');
  await migrate(db, (sql) => t.exec('public', sql));
  await seedBase(db, OWNER);
  await migrateAll(t);
  // an older version's readable secrets
  await db.query(`INSERT INTO settings (key, value) VALUES ('secret_meta_token', '"EAAB-old"'), ('shop_note', '"not a secret"') ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`);
  const cid = Number((await db.query(`INSERT INTO delivery_companies (name, kind, credentials) VALUES ('Yalidine', 'yalidine', '{"api_id":"111","api_token":"tok"}') RETURNING id`))[0].id);
  await t.platform.query(`INSERT INTO platform.settings (key, value) VALUES ('whatsapp_otp', '{"on":true,"phoneId":"55","token":"WA"}'), ('signup', '{"open":true}') ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`);
  assert.equal(await sealStoredSecrets(t), null, 'no sealer: nothing to do');

  useSecretSealer(fake);
  const first = (await sealStoredSecrets(t))!;
  assert.equal(first.sealed, 3);
  const raw = async (sql: string, p: unknown[] = []) => String((await (sql.includes('platform.') ? t.platform : db).query(sql, p))[0].v);
  assert.equal(await raw(`SELECT value::text AS v FROM settings WHERE key = 'secret_meta_token'`), JSON.stringify(fake('EAAB-old')));
  assert.equal(await raw(`SELECT value::text AS v FROM settings WHERE key = 'shop_note'`), '"not a secret"');
  assert.deepEqual(JSON.parse(await raw(`SELECT credentials::text AS v FROM delivery_companies WHERE id = $1`, [cid])), { api_id: fake('111'), api_token: fake('tok') });
  assert.deepEqual(JSON.parse(await raw(`SELECT value::text AS v FROM platform.settings WHERE key = 'whatsapp_otp'`)), { on: true, phoneId: '55', token: fake('WA') });
  assert.equal(await raw(`SELECT value::text AS v FROM platform.settings WHERE key = 'signup'`), '{"open": true}');
  assert.equal((await sealStoredSecrets(t))!.sealed, 0, 'never sealed twice');

  // typed in the app: sealed as it is saved
  const admin = { db, session: await login(db, OWNER.email, OWNER.password), now: () => Date.now(), emit: () => {} };
  const g: any = await call('dellal.settings.get', admin as any, {});
  await call('dellal.settings.save', admin as any, { ...g.settings, secrets: { ai: 'sk-ant-new-key-typed-0123456789' } });
  assert.equal(await raw(`SELECT value::text AS v FROM settings WHERE key = 'secret_dellal_ai_key'`), JSON.stringify(fake('sk-ant-new-key-typed-0123456789')));
});

// R-11b: DATA_KEY being changed. Two stand-in keys: « a » (old) and « b » (new).
const with_ = (k: string) => (p: string) => `enc:v1:${k}${Buffer.from(p).toString('base64url')}`;
const [oldKey, newKey] = [with_('a'), with_('b')];
const toNew = (v: string) => (v.startsWith('enc:v1:b') ? v : v.startsWith('enc:v1:a') ? newKey(Buffer.from(v.slice(8), 'base64url').toString()) : null);

test('a change of the key: every sealed text inside moves to the new key, what neither opens stays and is counted', () => {
  useSecretSealer(newKey);
  const count = { old: 0, lost: 0 };
  assert.equal(changingKey(), false);
  assert.equal(renewDeep(oldKey('x'), count), oldKey('x'), 'no old key: nothing is touched');
  useSecretSealer(newKey, toNew);
  assert.equal(changingKey(), true);
  assert.deepEqual(renewDeep({ a: oldKey('x'), b: newKey('y'), c: 'plain', d: ['enc:v1:zzz', oldKey('z')], n: 1, e: null }, count), { a: newKey('x'), b: newKey('y'), c: 'plain', d: ['enc:v1:zzz', newKey('z')], n: 1, e: null });
  assert.deepEqual(count, { old: 2, lost: 1 });
  useSecretSealer(null, toNew);
  assert.equal(changingKey(), false, 'no sealer: no change of key');
});

test('a change of the key: every place of the database, once; a value changed meanwhile or a shop that fails is counted, never hidden', async () => {
  useSecretSealer(oldKey);
  const { PGlite } = await import('@electric-sql/pglite');
  const t = pgliteTenancy(new PGlite() as any);
  const db = t.shop('public');
  await migrate(db, (sql) => t.exec('public', sql));
  await seedBase(db, OWNER);
  await migrateAll(t);
  await db.query(`INSERT INTO settings (key, value) VALUES ('secret_meta_token', $1), ('secret_notify_sms', $2), ('landing_secret', $3), ('secret_new', $4), ('secret_plain', '"readable"') ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`, [
    JSON.stringify(oldKey('meta')), JSON.stringify({ key: oldKey('sms'), on: true }), JSON.stringify(oldKey('land')), JSON.stringify(newKey('typed')),
  ]);
  await db.query(`INSERT INTO delivery_companies (name, kind, credentials) VALUES ('Yalidine', 'yalidine', $1)`, [JSON.stringify({ api_id: oldKey('111'), api_token: oldKey('tok') })]);
  await t.platform.query(`INSERT INTO platform.settings (key, value) VALUES ('whatsapp_otp', $1), ('social_secrets', $2) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`, [JSON.stringify({ on: true, token: oldKey('WA') }), JSON.stringify({ meta: { secret: oldKey('app') } })]);
  await t.platform.query(`INSERT INTO platform.turnstile_widgets (sitekey, secret, name, domains) VALUES ('0xA', $1, 'w', '{}')`, [oldKey('ts')]);
  await t.platform.query(`UPDATE platform.staff SET totp_secret = $1`, [oldKey('totp')]);
  await t.platform.query(`INSERT INTO platform.social_states (state, provider, owner_id, shop_id, from_shop, by_name, expires_at, found) VALUES ('st', 'meta', 1, 1, 1, 'A', now(), $1)`, [JSON.stringify([{ name: 'Page', token: oldKey('pending') }])]);
  await t.platform.query(`UPDATE platform.accounts SET totp_secret = 'enc:v1:zzz' WHERE id = (SELECT min(id) FROM platform.accounts)`);
  const staff = Number((await t.platform.query(`SELECT count(*)::int AS n FROM platform.staff`))[0].n);
  const lost = Number((await t.platform.query(`SELECT count(*)::int AS n FROM platform.accounts WHERE totp_secret IS NOT NULL`))[0].n);

  // someone saves the token while the pass writes it: theirs stays, counted as left
  useSecretSealer(newKey, toNew);
  const busy: typeof t = { ...t, platform: { ...t.platform, query: async (sql: string, p?: unknown[]) => (sql.startsWith('UPDATE platform.turnstile_widgets') ? [] : t.platform.query(sql, p)) } as any, shop: (s: string) => t.shop(s) };
  const first = (await sealStoredSecrets(busy))!;
  assert.deepEqual(first, { sealed: 1, shops: first.shops, renewed: 8 + staff, left: 1, lost, failed: 0, lostAt: first.lostAt, failedAt: [] });
  assert.equal(first.lostAt.length, lost);
  assert.match(first.lostAt[0], /^platform\.accounts\.totp_secret \d+$/);
  // the database fails for a shop: counted
  const down: typeof t = { ...t, platform: t.platform, shop: () => ({ query: async () => { throw new Error('away'); } }) as any };
  const second = (await sealStoredSecrets(down))!;
  assert.deepEqual([second.renewed, second.left, second.failed], [1, 0, second.shops]);
  assert.ok(second.shops >= 1);
  assert.match(second.failedAt[0], /: away$/, 'the reason is kept');
  const third = (await sealStoredSecrets(t))!;
  assert.deepEqual(third, { sealed: 0, shops: third.shops, renewed: 0, left: 0, lost, failed: 0, lostAt: third.lostAt, failedAt: [] }, 'all done: nothing more to do');

  const text = async (d: typeof db, sql: string) => (await d.query<{ v: string }>(sql)).map((r) => r.v).join('\n');
  const all = [
    await text(db, `SELECT value::text AS v FROM settings`),
    await text(db, `SELECT credentials::text AS v FROM delivery_companies`),
    await text(t.platform, `SELECT value::text AS v FROM platform.settings`),
    await text(t.platform, `SELECT secret AS v FROM platform.turnstile_widgets`),
    await text(t.platform, `SELECT totp_secret AS v FROM platform.staff`),
    await text(t.platform, `SELECT found::text AS v FROM platform.social_states`),
  ].join('\n');
  assert.doesNotMatch(all, /enc:v1:a/, 'nothing left with the old key');
  for (const v of ['meta', 'sms', 'land', 'typed', 'readable', '111', 'tok', 'WA', 'app', 'ts', 'totp', 'pending']) assert.ok(all.includes(newKey(v)), v);
});

// R-11d: the private half of a shop's notifications key pair.
test('the notifications’ private key: sealed as it is made, the older ones at the start, moved by a change of the key; the pair stays the same and notifications still leave', async () => {
  useSecretSealer(oldKey);
  const { PGlite } = await import('@electric-sql/pglite');
  const t = pgliteTenancy(new PGlite() as any);
  const db = t.shop('public');
  await migrate(db, (sql) => t.exec('public', sql));
  await seedBase(db, OWNER);
  await migrateAll(t);
  // the server's database gives a sealed value back opened (apps/server/src/secretbox.ts): the same here
  const open = (v: unknown) => (typeof v === 'string' && /^enc:v1:[ab]/.test(v) ? Buffer.from(v.slice(8), 'base64url').toString() : v);
  const opened = { ...db, query: async (sql: string, p?: unknown[]) => (await db.query(sql, p)).map((r: any) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, open(v)]))) } as Db;
  const sent: { publicKey: string; privateKey: string }[] = [];
  const server = {
    pushKeys: () => ({ publicKey: 'BPUBLIC', privateKey: 'PRIVATE' }),
    push: async (k: { publicKey: string; privateKey: string }, subs: { endpoint: string }[]) => (sent.push(k), subs.map((s) => ({ endpoint: s.endpoint, ok: true, gone: false }))),
  };
  const me = { db: opened, session: await login(db, OWNER.email, OWNER.password), now: () => Date.now(), emit: () => {}, server } as any;
  const endpoint = 'https://fcm.googleapis.com/fcm/send/sealed-key-browser';
  const saved = async () => (await db.query<{ a: string; b: string }>('SELECT public_key AS a, private_key AS b FROM push_keys'))[0];
  const notified = async () => {
    sent.length = 0;
    assert.deepEqual(await call('push.test', me, { endpoint }), { sent: true });
    assert.deepEqual(sent, [{ publicKey: 'BPUBLIC', privateKey: 'PRIVATE' }], 'signed with the same pair, opened');
  };

  // made now
  assert.equal(((await call('push.key', me, {})) as any).key, 'BPUBLIC');
  assert.deepEqual(await saved(), { a: 'BPUBLIC', b: oldKey('PRIVATE') }, 'sealed as it is written; the public half stays readable');
  await call('push.subscribe', me, { endpoint, p256dh: 'BKEY'.repeat(5), auth: 'AUTH1234', ua: 'Chrome' });
  await notified();

  // made by an older version: readable
  await db.query(`UPDATE push_keys SET private_key = 'PRIVATE'`);
  await notified();
  assert.equal((await sealStoredSecrets(t))!.sealed, 1);
  assert.deepEqual(await saved(), { a: 'BPUBLIC', b: oldKey('PRIVATE') });
  assert.equal((await sealStoredSecrets(t))!.sealed, 0, 'never sealed twice');
  await notified();

  // DATA_KEY being changed
  useSecretSealer(newKey, toNew);
  const moved = (await sealStoredSecrets(t))!;
  assert.deepEqual([moved.renewed, moved.left, moved.lost, moved.failed], [1, 0, 0, 0]);
  assert.deepEqual(await saved(), { a: 'BPUBLIC', b: newKey('PRIVATE') });
  await notified();
  await db.query(`UPDATE push_keys SET private_key = 'enc:v1:zzz'`);
  const lost = (await sealStoredSecrets(t))!;
  assert.equal(lost.lost, 1);
  assert.match(lost.lostAt[0], /^public push_keys\.private_key 1$/, 'the Doctor names the place');
});
