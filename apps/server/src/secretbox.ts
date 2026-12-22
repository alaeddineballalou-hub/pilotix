// The server's side of the saved secrets (packages/core/src/secretbox.ts): sealed with DATA_KEY (AES-256-GCM, a new
// random nonce each time) as they are written, opened as the database gives them back. DATA_KEY lives in deploy/.env
// (made by install.sh, kept with the off-site backup under its passphrase: deploy/backup.sh), never in the database.
// Changing it (R-11b, docs/secrets.md §1.5): DATA_KEY_OLD holds the key before. The server opens with either and seals with
// DATA_KEY only; keychange.ts seals again what the old one sealed.
import { Logger } from '@nestjs/common';
import { SEALED, useSecretSealer } from '@pilotix/core';
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { types } from 'pg';

const log = new Logger('Secrets');
let warned = false;

/** DATA_KEY: 32 bytes, written in base64 (or 64 hex characters). Anything else: no sealing (and said in the log). */
export function dataKey(raw: string | undefined): Buffer | null {
  const s = String(raw ?? '').trim();
  if (!s) return null;
  const b = /^[0-9a-f]{64}$/i.test(s) ? Buffer.from(s, 'hex') : Buffer.from(s, 'base64');
  return b.length === 32 ? b : null;
}

export function seal(key: Buffer, plain: string): string {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', key, iv);
  const body = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
  return SEALED + Buffer.concat([iv, body, c.getAuthTag()]).toString('base64url');
}

/** The secret inside a sealed value, with this key (null: not this key's, or cut). The seal itself says so: AES-GCM. */
function openWith(key: Buffer, s: string): string | null {
  try {
    const b = Buffer.from(s.slice(SEALED.length), 'base64url');
    if (b.length < 12 + 16) return null;
    const d = createDecipheriv('aes-256-gcm', key, b.subarray(0, 12));
    d.setAuthTag(b.subarray(b.length - 16));
    return Buffer.concat([d.update(b.subarray(12, b.length - 16)), d.final()]).toString('utf8');
  } catch {
    return null;
  }
}

/** The secret inside a sealed value; anything else as it is (a value that only looks sealed, a key that is not ours). */
export function open(keys: readonly Buffer[], s: string): string {
  if (!s.startsWith(SEALED)) return s;
  for (const key of keys) {
    const plain = openWith(key, s);
    if (plain !== null) return plain;
  }
  if (!warned) {
    warned = true;
    log.error('A saved secret cannot be opened with this DATA_KEY (deploy/.env): was the key changed without DATA_KEY_OLD (docs/secrets.md §1.5)? Put the old key back there; without it, the keys saved before must be typed again.');
  }
  return s;
}

/** A sealed value sealed with `key`: the same when it already is, null when neither key opens it. */
export function renew(key: Buffer, old: Buffer, s: string): string | null {
  if (openWith(key, s) !== null) return s;
  const plain = openWith(old, s);
  return plain === null ? null : seal(key, plain);
}

/** The keys that open: the current one first (the only one that seals), then the old one during a change. */
let current: Buffer[] = [];
let oldKeyWhy = '';
/** DATA_KEY_OLD: used (`on`), or why it is not (empty: there is none). */
export const oldDataKey = (): { on: boolean; why: string } => ({ on: current.length > 1, why: oldKeyWhy });

/** What sealString (core) sealed in this server, opened (a value kept outside the database: mailqueue.ts). */
export const openSealed = (s: string): string => (current.length ? open(current, s) : s);

function openDeep(keys: readonly Buffer[], v: unknown): unknown {
  if (typeof v === 'string') return v.startsWith(SEALED) ? open(keys, v) : v;
  if (Array.isArray(v)) return v.map((x) => openDeep(keys, x));
  if (v && typeof v === 'object') {
    for (const [k, x] of Object.entries(v as Record<string, unknown>)) (v as Record<string, unknown>)[k] = openDeep(keys, x);
  }
  return v;
}

/** The keys' lines of deploy/.env that go with a backup, for a new server (offsite.ts; deploy/backup.sh writes the same). */
export const dataKeyLines = (env: NodeJS.ProcessEnv = process.env): string =>
  ['DATA_KEY', 'DATA_KEY_OLD'].map((k) => [k, (env[k] ?? '').trim()]).filter(([, v]) => v).map(([k, v]) => `${k}=${v}\n`).join('');

/**
 * Turns sealing on (DATA_KEY set): secrets are sealed as they are written, and every value the database gives back
 * (text, JSON) is opened when it carries the seal's mark — every read of a secret, wherever it is in the code.
 * `oldRaw` (DATA_KEY_OLD): only during a change of the key. A wrong one is not used (oldDataKey says why: the Doctor
 * shows it), and never stops the server.
 */
export function startSecretBox(raw: string | undefined, oldRaw?: string): boolean {
  const key = dataKey(raw);
  const old = dataKey(oldRaw);
  const hasOld = !!String(oldRaw ?? '').trim();
  oldKeyWhy = !hasOld ? '' : !key ? 'DATA_KEY is missing or wrong' : !old ? 'DATA_KEY_OLD is not 32 bytes (base64 or 64 hex characters)' : old.equals(key) ? 'DATA_KEY_OLD is the same as DATA_KEY' : '';
  current = [];
  if (!key) {
    if (String(raw ?? '').trim()) log.error('DATA_KEY is not 32 bytes (base64 or 64 hex characters): saved secrets are kept unsealed');
    else log.warn('No DATA_KEY: saved secrets are kept unsealed (run the installer again: it makes one)');
    return false;
  }
  const keys = old && !oldKeyWhy ? [key, old] : [key];
  current = keys;
  useSecretSealer((plain) => seal(key, plain), keys.length > 1 ? (s) => renew(key, keys[1], s) : null);
  const json = (text: string) => {
    const v = JSON.parse(text);
    return text.includes(SEALED) ? openDeep(keys, v) : v;
  };
  const text = (s: string) => (s.startsWith(SEALED) ? open(keys, s) : s);
  types.setTypeParser(types.builtins.JSONB, json);
  types.setTypeParser(types.builtins.JSON, json);
  types.setTypeParser(types.builtins.TEXT, text);
  types.setTypeParser(types.builtins.VARCHAR, text);
  return true;
}
