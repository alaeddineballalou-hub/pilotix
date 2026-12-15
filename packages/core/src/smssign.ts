// SMS Gateway for Android signs its webhook calls (P1-07g, docs/security-quickwins.md §2): header `X-Signature`, the
// hex HMAC-SHA256 of the raw body followed by `X-Timestamp` (Unix seconds), made with the signing key shown in the
// app's Settings › Webhooks › Signing Key. The shop pastes that key in Pilot Automations › Réglages (optional): when it
// is kept, `hooks/sms` needs the hook key AND a right signature; without it, the hook key alone as before.
// WebCrypto only (no node:crypto): the same code runs on the server and in the browser demo.

/** A call's signature as it came: its two headers and the body exactly as it was sent. */
export interface SmsSignedCall {
  signature: string;
  timestamp: string;
  raw: string;
}

/** Calls older or newer than this are refused: a recorded call cannot be played again later. */
export const SMS_SIGN_TOLERANCE_S = 5 * 60;

/** Longest signing key taken (the app makes a short random one). */
export const SMS_SIGN_KEY_MAX = 200;

/** hex(HMAC-SHA256(key, `<raw body><timestamp>`)). */
async function mac(key: string, raw: string, timestamp: string): Promise<string> {
  const k = await globalThis.crypto.subtle.importKey('raw', new TextEncoder().encode(key), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = new Uint8Array(await globalThis.crypto.subtle.sign('HMAC', k, new TextEncoder().encode(raw + timestamp)));
  return Array.from(sig, (b) => b.toString(16).padStart(2, '0')).join('');
}

/** Same text, compared in constant time for equal lengths. */
function same(a: string, b: string): boolean {
  let d = a.length ^ b.length;
  for (let k = 0; k < Math.max(a.length, b.length); k++) d |= (a.charCodeAt(k) || 0) ^ (b.charCodeAt(k) || 0);
  return d === 0;
}

/** True when the call carries a right signature made with this key, within the time tolerance. */
export async function smsSigned(key: string, call: SmsSignedCall | null | undefined, nowMs: number): Promise<boolean> {
  if (!key || !call) return false;
  const { signature, timestamp, raw } = call;
  if (!/^\d{1,12}$/.test(timestamp ?? '') || !signature || typeof raw !== 'string') return false;
  if (Math.abs(nowMs / 1000 - Number(timestamp)) > SMS_SIGN_TOLERANCE_S) return false;
  return same(String(signature).trim().toLowerCase(), await mac(key, raw, timestamp));
}

/** Makes a signature (tests, and the demo). */
export const smsSign = (key: string, raw: string, timestamp: string): Promise<string> => mac(key, raw, timestamp);
