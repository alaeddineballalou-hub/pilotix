// R-11a: a planned change of JWT_SECRET (docs/secrets.md §1.1) without logging everyone out. During the change the server
// may also READ what the old key signed (JWT_SECRET_OLD), until a date (JWT_SECRET_OLD_UNTIL). It never signs with it: every
// new login, ticket and assistant key is the new key's. Never after a leak: whoever has the old key would still get in.
//
// Anything wrong in the two lines (no date, too far, a short or public key) = the old key is not used, and the server says
// why: the same as today (everyone logs in again), never a server that does not start.

export const OLD_LOGIN_KEY = {
  /** the end date may not be further than this: a phone session moves to the new key at its first use, 7 days at most */
  maxDays: 14,
  /** as JWT_SECRET itself (config.ts) */
  minLength: 32,
} as const;

export interface OldLoginKey {
  secret: string;
  /** from this moment on (ms) it opens nothing */
  untilMs: number;
}

/** The two lines of deploy/.env: the old key, or why it is not used (`why` empty: there is none). */
export function readOldLoginKey(old: string | undefined, until: string | undefined, current: string, nowMs: number, refused: (key: string) => boolean = () => false): { key: OldLoginKey | null; why: string } {
  const secret = (old ?? '').trim();
  const no = (why: string) => ({ key: null, why });
  if (!secret) return no('');
  if (secret === current.trim()) return no('JWT_SECRET_OLD is the same as JWT_SECRET');
  if (secret.length < OLD_LOGIN_KEY.minLength || refused(secret)) return no('JWT_SECRET_OLD is too short, or a public example value');
  const day = (until ?? '').trim();
  const untilMs = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(day) ? Date.parse(day) : NaN;
  // 30 February is read as a day of March: refused
  if (!Number.isFinite(untilMs) || new Date(untilMs).toISOString().slice(0, 19) !== day.slice(0, 19)) return no('JWT_SECRET_OLD_UNTIL is missing or is not a date like 2027-01-08T00:00:00Z');
  if (untilMs <= nowMs) return no('JWT_SECRET_OLD_UNTIL is past: take both lines away');
  if (untilMs - nowMs > OLD_LOGIN_KEY.maxDays * 86_400_000) return no(`JWT_SECRET_OLD_UNTIL is more than ${OLD_LOGIN_KEY.maxDays} days away`);
  return { key: { secret, untilMs }, why: '' };
}

/** The keys that may read a login now: the current one first (the only one that signs), then the old one before its end. */
export const loginKeysAt = (current: string, old: OldLoginKey | null, nowMs: number): [string, ...string[]] => (old && nowMs < old.untilMs ? [current, old.secret] : [current]);
