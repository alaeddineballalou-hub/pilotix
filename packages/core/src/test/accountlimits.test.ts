// C-06e: the limits of the sign-up, login and « Ajouter une boutique » forms live once in
// `@pilotix/shared › ACCOUNT_LIMITS`; the server schemas (`platform/signup.ts`, `server/api.ts`), the WhatsApp code
// and the web forms (`web/layout/Accounts.tsx`) read them. Same limits as before the move.
import test from 'node:test';
import assert from 'node:assert/strict';
import { ACCOUNT_LIMITS, passwordProblem } from '@pilotix/shared';
import { AddStoreInput, SignupInput } from '../platform/signup';

test('ACCOUNT_LIMITS keeps the limits the server always had', () => {
  assert.deepEqual(
    { ...ACCOUNT_LIMITS },
    { nameMin: 2, nameMax: 80, emailMax: 200, passwordMin: 8, passwordMax: 200, phoneMax: 30, storeNameMin: 2, storeNameMax: 80, slugMax: 40, phoneCodeDigits: 6 },
  );
});

const L = ACCOUNT_LIMITS;
const good = { name: 'Amina Test', email: 'a@example.com', password: 'Vert-Olive-Tasse-42', phone: '0555123456', storeName: 'Ma boutique', slug: 'ma-boutique', terms: true as const };
const signupOk = (over: object) => SignupInput.safeParse({ ...good, ...over }).success;

test('SignupInput accepts each limit and refuses one past it', () => {
  assert.equal(signupOk({}), true);
  assert.equal(signupOk({ name: 'a'.repeat(L.nameMin) }), true);
  assert.equal(signupOk({ name: 'a'.repeat(L.nameMin - 1) }), false);
  assert.equal(signupOk({ name: 'a'.repeat(L.nameMax) }), true);
  assert.equal(signupOk({ name: 'a'.repeat(L.nameMax + 1) }), false);
  const at = '@example.com';
  assert.equal(signupOk({ email: 'a'.repeat(L.emailMax - at.length) + at }), true);
  assert.equal(signupOk({ email: 'a'.repeat(L.emailMax - at.length + 1) + at }), false);
  assert.equal(signupOk({ phone: '0'.repeat(L.phoneMax) }), true);
  assert.equal(signupOk({ phone: '0'.repeat(L.phoneMax + 1) }), false);
  assert.equal(signupOk({ storeName: 'a'.repeat(L.storeNameMax) }), true);
  assert.equal(signupOk({ storeName: 'a'.repeat(L.storeNameMax + 1) }), false);
  assert.equal(signupOk({ slug: 'a'.repeat(L.slugMax) }), true);
  assert.equal(signupOk({ slug: 'a'.repeat(L.slugMax + 1) }), false);
  const pw = (n: number) => 'Vert-Olive-Tasse-42-'.repeat(20).slice(0, n);
  assert.equal(signupOk({ password: pw(L.passwordMax) }), true);
  assert.equal(signupOk({ password: pw(L.passwordMax + 1) }), false);
});

test('passwordProblem refuses a password shorter than passwordMin', () => {
  assert.match(passwordProblem('Vt-4kq9') ?? '', /au moins 8 caractères/);
  assert.equal(passwordProblem('Vt-4kq9z'), null);
});

test('AddStoreInput accepts each store-name limit and refuses one past it', () => {
  const ok = (over: object) => AddStoreInput.safeParse({ name: 'Ma boutique', ...over }).success;
  assert.equal(ok({ name: 'a'.repeat(L.storeNameMin) }), true);
  assert.equal(ok({ name: 'a'.repeat(L.storeNameMin - 1) }), false);
  assert.equal(ok({ name: 'a'.repeat(L.storeNameMax) }), true);
  assert.equal(ok({ name: 'a'.repeat(L.storeNameMax + 1) }), false);
  assert.equal(ok({ slug: 'a'.repeat(L.slugMax) }), true);
  assert.equal(ok({ slug: 'a'.repeat(L.slugMax + 1) }), false);
});
