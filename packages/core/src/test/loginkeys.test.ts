// R-11a: a planned change of JWT_SECRET. The old key (JWT_SECRET_OLD) only reads what it signed, until its date; anything
// wrong in the two lines = not used. The server's side is checked with real tokens by scripts/loginkeys-test.mjs, the AI
// assistants' links in mcp.test.ts.
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { loginKeysAt, OLD_LOGIN_KEY, readOldLoginKey } from '../index';

const NEW = 'n'.repeat(64);
const OLD = 'o'.repeat(64);
const T0 = Date.parse('2027-01-01T00:00:00Z');
const DAY = 86_400_000;
const at = (ms: number) => new Date(ms).toISOString().slice(0, 19) + 'Z';

test('no old key (the default): one key, and nothing to say', () => {
  for (const old of [undefined, '', '  ']) assert.deepEqual(readOldLoginKey(old, at(T0 + DAY), NEW, T0), { key: null, why: '' });
  assert.deepEqual(loginKeysAt(NEW, null, T0), [NEW]);
});

test('the old key reads until its end date, not a moment after; the current key is always the first', () => {
  const { key, why } = readOldLoginKey(` ${OLD}\n`, at(T0 + 8 * DAY), NEW, T0);
  assert.equal(why, '');
  assert.deepEqual(key, { secret: OLD, untilMs: T0 + 8 * DAY });
  assert.deepEqual(loginKeysAt(NEW, key, T0), [NEW, OLD]);
  assert.deepEqual(loginKeysAt(NEW, key, T0 + 8 * DAY - 1), [NEW, OLD]);
  assert.deepEqual(loginKeysAt(NEW, key, T0 + 8 * DAY), [NEW]);
});

test('anything wrong: the old key is not used, and why is said without showing it', () => {
  const no = (old: string, until: string | undefined, refused?: (k: string) => boolean) => {
    const r = readOldLoginKey(old, until, NEW, T0, refused);
    assert.equal(r.key, null, `${until}`);
    assert.ok(r.why.length > 10 && !r.why.includes(old), r.why);
  };
  for (const until of [undefined, '', 'demain', '2027-01-05', '2027-01-05T00:00:00', '2027-02-30T00:00:00Z', '2027-13-01T00:00:00Z', '9999999999999']) no(OLD, until);
  no(OLD, at(T0)); // over
  no(OLD, at(T0 - DAY));
  no(OLD, at(T0 + OLD_LOGIN_KEY.maxDays * DAY + 1000)); // too far
  assert.ok(readOldLoginKey(OLD, at(T0 + OLD_LOGIN_KEY.maxDays * DAY), NEW, T0).key);
  no(NEW, at(T0 + DAY)); // the same key
  no('short-old-key', at(T0 + DAY));
  no(OLD, at(T0 + DAY), () => true); // a public value
});

test('the server signs with the current key only, and reads every token through readLogin', () => {
  const dir = join(__dirname, '..', '..', '..', '..', 'apps', 'server', 'src');
  const src = readdirSync(dir).filter((f) => f.endsWith('.ts')).map((f) => ({ f, s: readFileSync(join(dir, f), 'utf8') }));
  for (const { f, s } of src) {
    if (f !== 'loginkeys.ts') assert.doesNotMatch(s, /\.verify(Async)?[<(]/, `${f}: a token is read with readLogin (loginkeys.ts)`);
    if (f !== 'loginkeys.ts' && f !== 'config.ts' && f !== 'main.ts') assert.doesNotMatch(s, /oldLoginKey|JWT_SECRET_OLD/, `${f}: the old key is only for reading (loginkeys.ts)`);
    if (f === 'loginkeys.ts') assert.doesNotMatch(s.replace(/\/\/.*$/gm, ''), /sign/);
  }
  const all = src.map((x) => x.s).join('\n');
  assert.equal((all.match(/readLogin[<(]/g) ?? []).length, 12, '11 places read a token, and readLogin itself');
  // each ticket is read as its own kind (the same one that signed it)
  const api = src.find((x) => x.f === 'api.ts')!.s;
  assert.match(api, /readLogin\(this\.jwt, ticket, ':pick'\);[\s\S]{0,200}c\.typ === 'pick'/);
  assert.match(api, /readLogin\(this\.jwt, b\.data\.ticket, ':two-step'\);[\s\S]{0,200}c\.typ === 'two-step'/);
  assert.match(api, /readLogin\(this\.jwt, ticket, ':door'\);[\s\S]{0,200}c\.typ !== 'door'/);
  const kinds = [...all.matchAll(/readLogin(?:<[^\n]*?>)?\(this\.jwt, [^\n]*?(?:, '(:[a-z-]+)')?\)(?:;|\.catch)/g)].map((m) => m[1] ?? '').sort();
  assert.deepEqual(kinds, ['', '', '', '', ':door', ':pick', ':platform', ':platform', ':platform', ':platform', ':two-step']);
  assert.match(all, /JwtModule\.register\(\{ global: true, secret: config\.jwtSecret,/);
  assert.match(all, /process\.env\.JWT_SECRET_OLD, process\.env\.JWT_SECRET_OLD_UNTIL, [^\n]+, publicKey\)/);
});
