// The second step of a person's login (ledger R-06, optional: each person turns it on for themselves): after the
// password or Google, the 6-digit code of an authenticator app (totp.ts, the control room's same codes), or one of 10
// backup codes shown once. It belongs to the account (one person = one e-mail, whatever the number of stores), so it is
// asked before any of their stores opens. The secret is kept sealed (secretbox), the backup codes hashed; each code
// serves once. Only someone whose password is their own may turn it on (the server checks ownPassword): an
// administrator who chose a member's password could otherwise lock them out of every store with a phone of their own.
// Turning it on ends the person's other sessions. Turned off with a code, by the administrator of the person's only
// store, or by Pilotix's team for the others (an owner, someone of several boutiques: `p.shops.twoStepReset`): both
// resets end every session of the person. Each change is a line of the control room's journal (twoStepLog) and an
// e-mail to the person (the server: mails.ts, twoStepMail).
import { isoOrNull, num } from '../db';
import { bad } from '../rpc';
import { sealString } from '../secretbox';
import { schemasOf, sha256Hex } from './accounts';
import type { Tenancy } from './tenancy';
import { base32, totpStep } from './totp';

export const BACKUP_CODES = 10;
const BACKUP_LEN = 10;
const WRONG = 'Code incorrect : tapez le code à 6 chiffres que montre l’application maintenant, ou un code de secours pas encore utilisé';

export interface TwoStepState {
  on: boolean;
  since: string | null;
  /** backup codes not used yet */
  backupLeft: number;
}

async function row(t: Tenancy, accountId: number) {
  const r = (await t.platform.query('SELECT email, totp_secret, md5(totp_secret) AS stamp, totp_on, totp_step, totp_at, cardinality(totp_backup) AS left FROM platform.accounts WHERE id = $1', [accountId]))[0];
  if (!r) throw bad('Compte introuvable');
  return {
    email: String(r.email),
    secret: r.totp_secret ? String(r.totp_secret) : null,
    /** the stored secret's mark (it is read opened, so it cannot be compared itself) */
    stamp: r.stamp ? String(r.stamp) : null,
    on: !!r.totp_on,
    step: r.totp_step === null || r.totp_step === undefined ? null : Number(r.totp_step),
    at: isoOrNull(r.totp_at),
    left: num(r.left),
  };
}

/** A backup code as it is compared: no dash or space, capitals; 0 and 1 are never in a code (O and I are). */
const plainBackup = (s: string) => s.toUpperCase().replace(/[\s-]/g, '').replace(/0/g, 'O').replace(/1/g, 'I');

async function newBackupCodes(): Promise<{ codes: string[]; hashes: string[] }> {
  const codes: string[] = [];
  while (codes.length < BACKUP_CODES) {
    // 50 random bits
    const c = base32(globalThis.crypto.getRandomValues(new Uint8Array(7))).slice(0, BACKUP_LEN);
    if (!codes.includes(c)) codes.push(c);
  }
  return { codes: codes.map((c) => `${c.slice(0, 5)}-${c.slice(5)}`), hashes: await Promise.all(codes.map((c) => sha256Hex(c))) };
}

export async function twoStepState(t: Tenancy, accountId: number): Promise<TwoStepState> {
  const r = await row(t, accountId);
  return { on: r.on, since: r.on ? r.at : null, backupLeft: r.on ? r.left : 0 };
}

/** A new secret, shown once (its QR code): it counts only once a code made from it is typed (twoStepConfirm). */
export async function twoStepStart(t: Tenancy, accountId: number): Promise<{ secret: string; uri: string }> {
  const r = await row(t, accountId);
  const secret = base32(globalThis.crypto.getRandomValues(new Uint8Array(20)));
  // never over one that is on (also when two screens ask at once)
  const done = await t.platform.query('UPDATE platform.accounts SET totp_secret = $2, totp_step = NULL WHERE id = $1 AND NOT totp_on RETURNING id', [accountId, sealString(secret)]);
  if (!done.length) throw bad('La connexion en deux étapes est déjà active : désactivez-la d’abord pour changer de téléphone.');
  const label = encodeURIComponent(`Pilotix:${r.email}`);
  return { secret, uri: `otpauth://totp/${label}?secret=${secret}&issuer=Pilotix&algorithm=SHA1&digits=6&period=30` };
}

/** The first code made by the phone: on from now. The backup codes are given here, once. */
export async function twoStepConfirm(t: Tenancy, accountId: number, code: string, now = Date.now()): Promise<{ codes: string[] }> {
  const r = await row(t, accountId);
  if (!r.secret || r.on) throw bad('Recommencez : « Activer la connexion en deux étapes »');
  const step = await totpStep(r.secret, code, now);
  if (step === null) throw bad('Code incorrect : tapez le code à 6 chiffres que montre l’application maintenant');
  const b = await newBackupCodes();
  // only with the secret this code was made from: a new one asked meanwhile (another screen) starts again
  const done = await t.platform.query('UPDATE platform.accounts SET totp_on = true, totp_step = $2, totp_at = $3, totp_backup = $4, token_version = token_version + 1 WHERE id = $1 AND NOT totp_on AND md5(totp_secret) = $5 RETURNING id', [
    accountId,
    step,
    new Date(now).toISOString(),
    b.hashes,
    r.stamp,
  ]);
  if (!done.length) throw bad('Recommencez : « Activer la connexion en deux étapes »');
  // someone already inside with the password alone does not stay (this session gets a new token from the server)
  await endSessions(t, r.email);
  return { codes: b.codes };
}

/** The app's code or a backup code: right, and never used before (null: neither). */
export async function twoStepCheck(t: Tenancy, accountId: number, typed: string, now = Date.now()): Promise<'app' | 'backup' | null> {
  const r = await row(t, accountId);
  if (!r.on || !r.secret) return null;
  const digits = String(typed ?? '').replace(/\s/g, '');
  if (/^\d{6}$/.test(digits)) {
    const step = await totpStep(r.secret, digits, now);
    if (step === null) return null;
    // kept only if no other login used this step (or a later one) meanwhile
    const used = await t.platform.query('UPDATE platform.accounts SET totp_step = $2 WHERE id = $1 AND totp_on AND (totp_step IS NULL OR totp_step < $2) RETURNING id', [accountId, step]);
    return used.length ? 'app' : null;
  }
  const plain = plainBackup(String(typed ?? ''));
  if (!/^[A-Z2-7]{10}$/.test(plain)) return null;
  // taken out of the list in one write: two logins at once never both use it
  const used = await t.platform.query('UPDATE platform.accounts SET totp_backup = array_remove(totp_backup, $2) WHERE id = $1 AND totp_on AND $2 = ANY(totp_backup) RETURNING id', [accountId, await sha256Hex(plain)]);
  return used.length ? 'backup' : null;
}

const CLEAR = `totp_secret = NULL, totp_on = false, totp_step = NULL, totp_at = NULL, totp_backup = '{}'`;

/** Turned off by the person, with a code (a stolen session alone cannot remove it). */
export async function twoStepOff(t: Tenancy, accountId: number, code: string, now = Date.now()): Promise<void> {
  if (!(await twoStepCheck(t, accountId, code, now))) throw bad(WRONG);
  await t.platform.query(`UPDATE platform.accounts SET ${CLEAR} WHERE id = $1`, [accountId]);
}

/** 10 new backup codes, with a code; the old ones stop working. */
export async function twoStepNewCodes(t: Tenancy, accountId: number, code: string, now = Date.now()): Promise<{ codes: string[] }> {
  if (!(await twoStepCheck(t, accountId, code, now))) throw bad(WRONG);
  const b = await newBackupCodes();
  await t.platform.query('UPDATE platform.accounts SET totp_backup = $2 WHERE id = $1 AND totp_on', [accountId, b.hashes]);
  return { codes: b.codes };
}

/**
 * A phone lost with its backup codes: taken off by someone allowed to (the server checks who). Every session of the
 * person ends, in every store, and a login under way starts again. false: it was not on.
 */
export async function twoStepReset(t: Tenancy, accountId: number): Promise<boolean> {
  const r = (await t.platform.query(`UPDATE platform.accounts SET ${CLEAR}, token_version = token_version + 1 WHERE id = $1 AND totp_on RETURNING email`, [accountId]))[0];
  if (!r) return false;
  await endSessions(t, String(r.email));
  return true;
}

/** Every session of the person ends, in every store (the account's own version is raised by the caller's write). */
async function endSessions(t: Tenancy, email: string): Promise<void> {
  for (const schema of await schemasOf(t, email)) await t.shop(schema).query('UPDATE profiles SET token_version = token_version + 1 WHERE email = $1', [email]);
}

/** What happened to a person's second step: on, off, new backup codes, taken off by a store's administrator, 5 wrong codes in a row, 10 in a day. */
export type TwoStepEvent = 'on' | 'off' | 'codes' | 'reset' | 'wrong' | 'wrongDay';

/** A line in the control room's journal. `by`: the administrator who took it off; `shopId`: where (null: at the login). */
export async function twoStepLog(t: Tenancy, acc: { email: string; name: string }, event: TwoStepEvent, shopId: number | null, by?: string): Promise<void> {
  await t.platform.query('INSERT INTO platform.audit (staff_id, staff_name, shop_id, action, details) VALUES (NULL, $1, $2, $3, $4)', [
    by ?? (acc.name || acc.email),
    shopId,
    `twostep.${event}`,
    JSON.stringify({ email: acc.email }),
  ]);
}
