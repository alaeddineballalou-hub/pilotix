// Check of the e-mails around a password (ledger R-01; built server in apps/server/dist, no database, no SMTP):
//   1. « Mot de passe oublié » answers before any account is read, for a real and an unknown e-mail; the account is
//      read once after the answer; an e-mail only for a real account; a failing read never throws at the caller
//   2. « Votre mot de passe a été changé »: the time, « ce n'était pas vous ? » with the « Mot de passe oublié » link,
//      in fr / en / ar, never the password; no notice for no e-mail, a closed or a demo account
//   3. the second login step (R-06b1): on, off, new codes, taken off, wrong codes — what happened, the time, what to do
//   node scripts/password-mails-test.mjs
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(join(ROOT, 'apps/server/package.json'));
process.env.PUBLIC_URL ||= 'https://pilotix.test';
// the site the e-mails link to: CI runs this with PUBLIC_URL=http://localhost:3000 (build.yml), alone it is pilotix.test
const SITE = process.env.PUBLIC_URL.replace(/\/+$/, '');
let failed = 0;
function check(cond, label, extra) {
  console.log(`${cond ? '✓' : '✗'} ${label}${!cond && extra !== undefined ? ` — ${JSON.stringify(extra).slice(0, 400)}` : ''}`);
  if (!cond) failed++;
}
const step = (s) => console.log(`→ ${s}`);
const tick = () => new Promise((r) => setImmediate(r));

const P = require(join(ROOT, 'apps/server/dist/passwordMails.js'));
const { passwordChangedMail, twoStepMail, ownerMail } = require(join(ROOT, 'apps/server/dist/mails.js'));

// ---------------------------------------------------------------- 1. forgot
step('« Mot de passe oublié »: the answer first');
for (const [email, real] of [
  ['real@pilotix.test', true],
  ['nobody@pilotix.test', false],
]) {
  const events = [];
  const out = P.answerForgot(email, {
    request: async (e) => {
      events.push(`read ${e}`);
      return real ? { kind: 'link', email: e } : null;
    },
    send: (r) => events.push(`send ${r.email}`),
  });
  events.push('answered');
  check(out && out.ok === true, `${real ? 'a real' : 'an unknown'} e-mail: the same answer { ok: true }`, out);
  check(events[0] === 'answered', `${real ? 'a real' : 'an unknown'} e-mail: answered before any account read`, events);
  await tick();
  await tick();
  check(events.filter((e) => e.startsWith('read')).length === 1 && events[1] === `read ${email}`, `${real ? 'a real' : 'an unknown'} e-mail: the account read once, after the answer`, events);
  check(events.filter((e) => e.startsWith('send')).length === (real ? 1 : 0), real ? 'a real account: one e-mail' : 'an unknown e-mail: no e-mail', events);
}
{
  const out = P.answerForgot('x@pilotix.test', { request: async () => Promise.reject(new Error('database away')), send: () => {} });
  await tick();
  await tick();
  check(out.ok === true, 'the account read fails: the answer was already given, nothing thrown');
}

// ---------------------------------------------------------------- 2. the notice
step('« Votre mot de passe a été changé »');
const at = new Date('2026-12-14T09:05:00Z');
for (const [language, words] of [
  ['fr', ['mot de passe a été changé', 'n’était pas vous', 'Mot de passe oublié', '10:05']],
  ['en', ['password was changed', 'not you', 'Forgot password', '10:05']],
  ['ar', ['تم تغيير كلمة مرورك', 'لم تكن أنت', 'نسيت كلمة المرور']],
]) {
  for (const by of ['link', 'self', 'admin']) {
    const m = passwordChangedMail({ email: 'amina@pilotix.test', name: 'Amina', language, by }, at);
    const all = `${m.subject}\n${m.text}\n${m.html}`;
    check(m.to === 'amina@pilotix.test', `${language}/${by}: to the account`);
    const missing = words.filter((w) => !all.includes(w));
    check(missing.length === 0, `${language}/${by}: the time, « ce n'était pas vous ? », « Mot de passe oublié »`, missing);
    check(all.includes(`${SITE}/?forgot=1`), `${language}/${by}: the link opens « Mot de passe oublié »`);
  }
}
{
  const t = { platform: { query: async () => [] } };
  check((await P.passwordChangedNotice(t, { email: '' }, 'admin')) === null, 'no e-mail: no notice');
  check((await P.passwordChangedNotice(t, { email: 'gone-12@pilotix.invalid' }, 'admin')) === null, 'a closed account: no notice');
  check((await P.passwordChangedNotice(t, { email: 'admin@demo.pilotix.dz' }, 'self')) === null, 'the demo shop: no notice');
  const m = await P.passwordChangedNotice(t, { email: ' Amina@Pilotix.test ', name: 'Amina' }, 'self', at);
  check(m && m.to === 'amina@pilotix.test' && m.text.includes('Amina'), 'a profile without an account: its e-mail (written plainly) and name', m && m.to);
  const t2 = { platform: { query: async () => [{ id: 1, email: 'amina@pilotix.test', name: 'Amina B', language: 'en', password_hash: 'x', token_version: 0, created_at: '2026-01-01T00:00:00Z' }] } };
  const m2 = await P.passwordChangedNotice(t2, { email: 'amina@pilotix.test', name: 'old' }, 'link', at);
  check(m2 && m2.subject.includes('password was changed') && m2.text.includes('Amina B'), "the account's own name and language", m2 && m2.subject);
}

// ---------------------------------------------------------------- 3. the second login step
step('the second login step');
{
  const seen = new Set();
  for (const [language, not, admin] of [
    ['fr', 'n’était pas vous', 'Un administrateur'],
    ['en', 'not you', 'An administrator'],
    ['ar', 'لم تكن أنت', 'أحد مسؤولي'],
  ])
    for (const what of ['on', 'off', 'codes', 'reset', 'wrong', 'staffReset']) {
      const m = twoStepMail({ email: 'amina@pilotix.test', name: 'Amina', language, what }, at);
      seen.add(m.text);
      const ok = m.to === 'amina@pilotix.test' && !!m.subject && !/undefined/.test(m.subject + m.text + m.html) && m.text.includes(not) && m.html.includes(`${SITE}/?forgot=1`);
      check(ok && m.text.includes(admin) === (what === 'reset'), `${language}/${what}: what happened, « ce n'était pas vous ? », the link`, m.subject);
    }
  check(seen.size === 18, 'each one says its own thing', seen.size);
  const m = ownerMail({ kind: 'twostep', to: 'amina@pilotix.test', name: 'Amina', language: 'fr' });
  check(m && m.text.includes('équipe Pilotix a retiré'), 'the control room’s reset sends its own', m && m.subject);
}

console.log(failed ? `\n${failed} check(s) failed` : '\nall checks passed');
process.exit(failed ? 1 : 0);
