// The e-mails around a password (ledger R-01): « Mot de passe oublié » answers before it reads any account, and every
// change of a password sends one notice to the account (never the password itself).
import { Logger } from '@nestjs/common';
import * as core from '@pilotix/core';
import type { Mail } from './mail';
import { passwordChangedMail } from './mails';

const log = new Logger('Mail');

/**
 * « Mot de passe oublié »: the answer is ready before any account is read; the account, the link and the e-mail come
 * after it (next turn of the event loop), so a real and an unknown e-mail answer in the same time.
 */
export function answerForgot<R>(email: string, deps: { request: (email: string) => Promise<R | null>; send: (r: R) => void }): { ok: true } {
  setImmediate(() => {
    deps
      .request(email)
      .then((r) => {
        if (r) deps.send(r);
      })
      .catch((e) => log.error(`Reset request failed: ${e?.message || e}`));
  });
  return { ok: true };
}

/** Who changed it: the link of « Mot de passe oublié », the person in Mon profil, or a store's administrator. */
export type PasswordChangeBy = 'link' | 'self' | 'admin';

/**
 * The notice for one password change, or null (no e-mail, a closed or demo account). Called only after the change was
 * saved: a refused change sends nothing. The name and language are the account's, else the store profile's.
 */
export async function passwordChangedNotice(t: core.Tenancy, who: { email?: string | null; name?: string | null; language?: string | null }, by: PasswordChangeBy, now = new Date()): Promise<Mail | null> {
  const email = core.normEmail(who.email);
  if (!email || !email.includes('@') || core.NO_ACCOUNT.test(email)) return null;
  const acc = await core.accountByEmail(t, email);
  return passwordChangedMail({ email, name: acc?.name || who.name || '', language: acc?.language || who.language || 'fr', by }, now);
}
