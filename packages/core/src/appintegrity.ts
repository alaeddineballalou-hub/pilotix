// P1-07c2a (D37, owner's answer A, 16 Dec 2026): « only a real phone-app login gets the phone session ».
//
// Today the server gives a shop login the phone app's session (appsession.ts: 7 days, renewed at use) when the page's
// user agent says « PilotixApp », a word anybody can type in a computer's browser. With Google Play Integrity the app
// itself proves it: before a login, the page asks the server for a one-time number (a « nonce », made here and signed
// with the server's secret), the app asks Google for a verdict that carries that number, and sends Google's token in
// the PLAY_INTEGRITY.header header of the login. The server has Google read the token (apps/server integrity.ts) and
// judges the verdict here: our app from the Play Store, on a real Android phone, for this very nonce, just now.
//
// Three modes (PLAY_INTEGRITY_MODE on the server), so nothing changes before the phone app can make the proof:
// - off (default): the user agent alone, as before this change; no call to Google.
// - watch: the proof is checked and its result written in the log, but the user agent still decides (to see that
//   the new app version passes before requiring it).
// - required: a login gets the phone session only with the user agent AND a good proof; otherwise it is an ordinary
//   browser session (12 h). Nobody is refused a login for a missing proof.
//
// The phone app's part (asking Google, mobile/) is P1-07c2b, held for the owner (published to every phone).
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

/** The numbers of the rule, in one place. */
export const PLAY_INTEGRITY = {
  /** the app on the Play Store (mobile/capacitor.config.json › appId) */
  packageName: 'com.pilotix.app',
  /** a nonce is good this long after the server made it, and a Google verdict this long after Google made it */
  maxAgeSeconds: 300,
  /** the login's header that carries Google's token */
  header: 'x-pilotix-integrity',
  /** Google's permission the server asks for to read a token */
  scope: 'https://www.googleapis.com/auth/playintegrity',
  /** the device verdict a real Android phone gets (an emulator or a changed phone does not) */
  device: 'MEETS_DEVICE_INTEGRITY',
  /** the app verdict of our own app installed from the Play Store */
  app: 'PLAY_RECOGNIZED',
} as const;

export type IntegrityMode = 'off' | 'watch' | 'required';

/** The server's mode from PLAY_INTEGRITY_MODE; anything else than watch / required is off (as before). */
export function integrityMode(raw: string | undefined | null): IntegrityMode {
  const v = String(raw ?? '').trim().toLowerCase();
  return v === 'watch' || v === 'required' ? v : 'off';
}

const mac = (secret: string, body: string) => createHmac('sha256', `${secret}:play-integrity`).update(body).digest('base64url');

/**
 * A one-time number for a login's proof: when it was made, 16 random bytes, and the server's signature, all in
 * base64url (Google asks for web-safe base64 without wrapping, 16 to 500 characters).
 */
export function makeNonce(secret: string, nowMs: number, rand: Buffer = randomBytes(16)): string {
  const body = `${Math.floor(nowMs / 1000).toString(36)}.${rand.toString('hex')}`;
  return Buffer.from(`${body}.${mac(secret, body)}`).toString('base64url');
}

/**
 * The nonce's own id (to refuse it a second time) if the server made it and it is younger than maxAgeSeconds;
 * otherwise null.
 */
export function readNonce(secret: string, nonce: unknown, nowMs: number): { id: string; madeS: number } | null {
  if (typeof nonce !== 'string' || nonce.length < 16 || nonce.length > 500 || !/^[A-Za-z0-9_-]+$/.test(nonce)) return null;
  const parts = Buffer.from(nonce, 'base64url').toString('utf8').split('.');
  if (parts.length !== 3 || !/^[0-9a-z]{1,10}$/.test(parts[0]) || !/^[0-9a-f]{32}$/.test(parts[1])) return null;
  const want = Buffer.from(mac(secret, `${parts[0]}.${parts[1]}`));
  const got = Buffer.from(parts[2]);
  if (want.length !== got.length || !timingSafeEqual(want, got)) return null;
  const madeS = parseInt(parts[0], 36);
  const ageS = nowMs / 1000 - madeS;
  if (!(ageS >= -60 && ageS <= PLAY_INTEGRITY.maxAgeSeconds)) return null;
  return { id: `pi:${parts[1]}`, madeS };
}

/** What Google gives back for a token (decodeIntegrityToken › tokenPayloadExternal), the parts that are judged. */
export interface IntegrityPayload {
  requestDetails?: { requestPackageName?: string; nonce?: string; timestampMillis?: string | number };
  appIntegrity?: { appRecognitionVerdict?: string; packageName?: string; certificateSha256Digest?: string[] };
  deviceIntegrity?: { deviceRecognitionVerdict?: string[] };
}

export type IntegrityVerdict = { ok: true; nonceId: string } | { ok: false; reason: string };

/**
 * Google's verdict judged: for our app, for a nonce this server made (not too old), made by Google just now, our app
 * as the Play Store knows it (signed with one of `certs` when the server lists them), on a real Android phone.
 * Pure: the nonce's single use is the caller's (its id comes back).
 */
export function judgeIntegrity(p: IntegrityPayload | null | undefined, secret: string, nowMs: number, certs: readonly string[] = []): IntegrityVerdict {
  const no = (reason: string): IntegrityVerdict => ({ ok: false, reason });
  if (!p || typeof p !== 'object') return no('no verdict');
  const r = p.requestDetails ?? {};
  if (r.requestPackageName !== PLAY_INTEGRITY.packageName) return no('another app asked');
  const nonce = readNonce(secret, r.nonce, nowMs);
  if (!nonce) return no('nonce not ours or too old');
  const at = Number(r.timestampMillis);
  if (!Number.isFinite(at) || Math.abs(nowMs - at) > PLAY_INTEGRITY.maxAgeSeconds * 1000) return no('verdict too old');
  const a = p.appIntegrity ?? {};
  if (a.appRecognitionVerdict !== PLAY_INTEGRITY.app) return no(`app ${String(a.appRecognitionVerdict ?? 'unknown')}`);
  if (a.packageName !== PLAY_INTEGRITY.packageName) return no('another app');
  if (certs.length && !(a.certificateSha256Digest ?? []).some((d) => certs.includes(d))) return no('app not signed by us');
  if (!(p.deviceIntegrity?.deviceRecognitionVerdict ?? []).includes(PLAY_INTEGRITY.device)) return no('not a real phone');
  return { ok: true, nonceId: nonce.id };
}

/**
 * Does this login get the phone session? `proof` is the judged verdict (null when none was checked).
 * off / watch: the user agent alone (as before); required: the user agent and a good proof.
 */
export function phoneSessionAllowed(mode: IntegrityMode, appUserAgent: boolean, proof: IntegrityVerdict | null): boolean {
  if (!appUserAgent) return false;
  if (mode !== 'required') return true;
  return proof?.ok === true;
}
