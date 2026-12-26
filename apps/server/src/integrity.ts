// P1-07c2a (D37 A): the phone app's Play Integrity proof at a login, read by Google and judged by core appintegrity.ts.
// Google reads the token with the Firebase service account (fcm.ts › googleAccess, the Play Integrity permission); a
// nonce counts once (kept with the ended sessions, platform.revoked_tokens). Off by default (PLAY_INTEGRITY_MODE):
// then nothing here runs and the user agent alone decides, as before.
import { Logger } from '@nestjs/common';
import { isAppUserAgent } from '@pilotix/core';
// the Play Integrity rule is server-only (node:crypto): read at its own path, never through the package's index, which
// the web demo bundles (core/src/index.ts)
import * as core from '@pilotix/core/dist/appintegrity';
import { config } from './config';
import { forgetGoogleAccess, googleAccess } from './fcm';

const log = new Logger('PlayIntegrity');
const DECODE_URL = `https://playintegrity.googleapis.com/v1/${core.PLAY_INTEGRITY.packageName}:decodeIntegrityToken`;

/** Google's reading of the app's token (tokenPayloadExternal), or a reason it could not be read. */
async function decode(token: string): Promise<core.IntegrityPayload | string> {
  let bearer: string | null;
  try {
    bearer = await googleAccess(core.PLAY_INTEGRITY.scope);
  } catch (e) {
    return `no Google access: ${(e as Error).message}`;
  }
  if (!bearer) return 'no Google key on this server';
  try {
    const res = await fetch(DECODE_URL, {
      method: 'POST',
      headers: { Authorization: `Bearer ${bearer}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ integrity_token: token }),
      signal: AbortSignal.timeout(10_000),
    });
    const j = (await res.json().catch(() => null)) as { tokenPayloadExternal?: core.IntegrityPayload } | null;
    if (res.status === 401) forgetGoogleAccess(core.PLAY_INTEGRITY.scope);
    if (!res.ok || !j?.tokenPayloadExternal) return `Google answered ${res.status}`;
    return j.tokenPayloadExternal;
  } catch (e) {
    return `Google did not answer: ${(e as Error).message}`;
  }
}

/** Nonces used on this server copy, marked before any wait (two copies of one proof at once: the second is refused; sent
 *  to two copies of the server at once: the database takes one, S-05c). */
const usedHere = new Map<string, number>();

/**
 * Once: the same proof sent again (a copied request) is refused. Fails closed: a nonce that cannot be written down as
 * used is not a good proof.
 */
async function useOnce(id: string, book: NonceBook): Promise<core.IntegrityVerdict> {
  const now = Date.now();
  for (const [k, until] of usedHere) if (until < now) usedHere.delete(k);
  if (usedHere.has(id)) return { ok: false, reason: 'nonce already used' };
  const until = now + core.PLAY_INTEGRITY.maxAgeSeconds * 2000;
  usedHere.set(id, until);
  try {
    if (await book.isRevoked(id)) return { ok: false, reason: 'nonce already used' };
    if (!(await book.revoke(id, new Date(until)))) return { ok: false, reason: 'nonce already used' };
  } catch {
    return { ok: false, reason: 'nonce could not be kept as used' };
  }
  return { ok: true, nonceId: id };
}

/** Ways the server keeps a nonce used (core.service revoke / isRevoked). */
export interface NonceBook {
  isRevoked(id: string): Promise<boolean>;
  /** false: it was written down already */
  revoke(id: string, until: Date): Promise<boolean>;
}

/**
 * Does this login get the phone session? The user agent, and in mode « required » a good proof too. Never throws:
 * a proof that cannot be checked is « no proof » (an ordinary browser session in mode required).
 */
export async function phoneLogin(headers: Record<string, string | undefined>, book: NonceBook, read: typeof decode = decode): Promise<boolean> {
  const ua = isAppUserAgent(headers['user-agent']);
  const mode = config.playIntegrity.mode;
  if (mode === 'off' || !ua) return core.phoneSessionAllowed(mode, ua, null);
  const token = String(headers[core.PLAY_INTEGRITY.header] ?? '').trim();
  let proof: core.IntegrityVerdict;
  if (!token || token.length > 8000) proof = { ok: false, reason: token ? 'token too long' : 'no proof sent' };
  else {
    const payload = await read(token);
    proof = typeof payload === 'string' ? { ok: false, reason: payload } : core.judgeIntegrity(payload, config.jwtSecret, Date.now(), config.playIntegrity.certs);
    if (proof.ok) proof = await useOnce(proof.nonceId, book);
  }
  // the reason only: no token, no person
  if (!proof.ok) log.warn(`phone login without a good proof (${mode}): ${proof.reason}`);
  return core.phoneSessionAllowed(mode, ua, proof);
}

/** A one-time number for the app's next proof (core makeNonce). */
export const newNonce = () => core.makeNonce(config.jwtSecret, Date.now());
