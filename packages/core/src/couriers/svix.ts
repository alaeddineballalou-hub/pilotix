// ZR signs its webhook calls with Svix (P1-07f, docs/security-quickwins.md §2): three headers, `svix-id`,
// `svix-timestamp` and `svix-signature` (`webhook-*` in Svix's unbranded form), and an HMAC-SHA256 of
// `<id>.<timestamp>.<raw body>` with the endpoint's secret (`whsec_<base64>`), written in base64 after `v1,`.
// WebCrypto only (no node:crypto): the same code runs on the server and in the browser demo.

/** A webhook call's signature as it came: its headers and the body exactly as it was sent. */
export interface SignedCall {
  id: string;
  timestamp: string;
  signature: string;
  raw: string;
}

/** Calls older or newer than this are refused (Svix's own tolerance): a recorded call cannot be played again later. */
export const SVIX_TOLERANCE_S = 5 * 60;

/** A secret as ZR gives it: `whsec_` and base64 (the only shape taken; anything else is no secret). */
export const svixSecretOk = (s: unknown): s is string => typeof s === 'string' && /^whsec_[A-Za-z0-9+/]{16,}={0,2}$/.test(s);

function fromB64(s: string): Uint8Array<ArrayBuffer> {
  const bin = atob(s);
  const out = new Uint8Array(new ArrayBuffer(bin.length));
  for (let k = 0; k < bin.length; k++) out[k] = bin.charCodeAt(k);
  return out;
}
const toB64 = (b: ArrayBuffer): string => btoa(String.fromCharCode(...new Uint8Array(b)));

/** base64(HMAC-SHA256(the secret's bytes, `<id>.<timestamp>.<raw body>`)). */
async function mac(secret: string, id: string, timestamp: string, raw: string): Promise<string> {
  const key = await globalThis.crypto.subtle.importKey('raw', fromB64(secret.slice('whsec_'.length)), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return toB64(await globalThis.crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`${id}.${timestamp}.${raw}`)));
}

/** Same text, compared in constant time for equal lengths. */
function same(a: string, b: string): boolean {
  let d = a.length ^ b.length;
  for (let k = 0; k < Math.max(a.length, b.length); k++) d |= (a.charCodeAt(k) || 0) ^ (b.charCodeAt(k) || 0);
  return d === 0;
}

/** True when the call carries a valid Svix signature made with this secret, within the time tolerance. */
export async function svixSigned(secret: string, call: SignedCall | null | undefined, nowMs: number): Promise<boolean> {
  if (!svixSecretOk(secret) || !call) return false;
  const { id, timestamp, signature, raw } = call;
  if (!id || !/^\d{1,12}$/.test(timestamp ?? '') || !signature || typeof raw !== 'string') return false;
  if (Math.abs(nowMs / 1000 - Number(timestamp)) > SVIX_TOLERANCE_S) return false;
  const want = await mac(secret, id, timestamp, raw);
  // several signatures may come (a secret being changed): one right `v1` is enough
  let ok = false;
  for (const part of String(signature).split(' ')) {
    const [v, sig] = part.split(',');
    if (v === 'v1' && sig && same(sig, want)) ok = true;
  }
  return ok;
}

/** Makes a signature header (tests, and the demo). */
export async function svixSign(secret: string, id: string, timestamp: string, raw: string): Promise<string> {
  return `v1,${await mac(secret, id, timestamp, raw)}`;
}
