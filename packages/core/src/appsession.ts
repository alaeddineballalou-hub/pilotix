// P1-07c (D34, owner's answer A, 15 Dec 2026): how long the phone app stays logged in.
//
// A shop session made in the Pilotix phone app (its pages carry « PilotixApp » in their user agent) is marked `app: 1`
// and lives APP_SESSION.idleDays. Each time the app uses it (any request with the token, once its token is older than
// APP_SESSION.renewAfterSeconds) the server hands back a fresh token of the same session (same `jti`, so
// « Se déconnecter » still ends it everywhere) that lives APP_SESSION.idleDays again: a phone used every day never has to
// log in again (the 30 days of the owner's answer start again at each use, so they are never reached), and a phone not
// opened for 7 days must log in again. Before this change a phone token lived 30 days whatever happened; such a token
// (no `app` mark, lifetime longer than LEGACY_APP_SECONDS) is treated as a phone session too, so its first use moves it
// to the new rule. A browser token (JWT_EXPIRES, 12 h) never comes near that length.
//
// Not done here (P1-07c2): only a real phone-app login getting it. The server tells the app by its user agent, which
// anybody can type; a real proof needs a change in the phone app itself (mobile/), held for the owner.

/** The numbers of the rule, in one place. */
export const APP_SESSION = {
  /** a phone session not used for this many days ends */
  idleDays: 7,
  /** a phone token older than this (seconds) is renewed at its next use; below it, no new token (saves work) */
  renewAfterSeconds: 3600,
  /** the header that carries the renewed token back to the page (exposed to the page by CORS, main.ts) */
  header: 'x-pilotix-token',
} as const;

/** The JWT `expiresIn` of a phone session. */
export const APP_EXPIRES = `${APP_SESSION.idleDays}d` as const;

/** The pages of the Pilotix phone app say so in their user agent (mobile/capacitor.config.json › appendUserAgent). */
export const isAppUserAgent = (ua: string | undefined | null): boolean => /\bPilotixApp\b/.test(String(ua ?? ''));

export interface AppTokenClaims {
  sub?: number;
  tv?: number;
  shop?: number;
  jti?: string;
  app?: number;
  iat?: number;
  exp?: number;
  typ?: string;
}

/** An unmarked token longer than this (seconds) is an old phone token (30 days); longer than any phone session now. */
export const LEGACY_APP_SECONDS = (APP_SESSION.idleDays + 1) * 86_400;

/** A phone session: marked `app`, or a token made before the mark that lives longer than 8 days (the old 30 days). */
export function isAppSession(c: AppTokenClaims): boolean {
  if (c.typ) return false;
  if (c.app === 1) return true;
  return typeof c.iat === 'number' && typeof c.exp === 'number' && c.exp - c.iat > LEGACY_APP_SECONDS;
}

/**
 * The claims of the renewed token of a phone session used now (seconds), or null (not a phone session, or renewed
 * less than APP_SESSION.renewAfterSeconds ago). Same person, token version, shop and session id; only its end moves.
 */
export function appRenewal(c: AppTokenClaims, nowS: number): { sub: number; tv: number; shop?: number; jti?: string; app: 1 } | null {
  if (!c.sub || !isAppSession(c) || typeof c.iat !== 'number') return null;
  if (nowS - c.iat < APP_SESSION.renewAfterSeconds) return null;
  return { sub: Number(c.sub), tv: Number(c.tv ?? 0), ...(c.shop ? { shop: Number(c.shop) } : {}), ...(c.jti ? { jti: c.jti } : {}), app: 1 };
}

/**
 * Until when « Se déconnecter » must refuse a session id. A phone session's id may sit in a token renewed just before
 * the logout (in another copy of the app's storage): it is refused until the longest such token would end.
 */
export function revokeUntil(c: AppTokenClaims, nowMs: number): Date {
  const own = (c.exp ?? 0) * 1000;
  return new Date(isAppSession(c) ? Math.max(own, nowMs + APP_SESSION.idleDays * 86_400_000) : own);
}
