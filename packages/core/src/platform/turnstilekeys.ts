// New secrets for Pilotix's Cloudflare Turnstile widgets (ledger R-11e): the robot check never stops, Cloudflare keeps the
// old secret valid for 2 hours. The calls to Cloudflare are the server's (apps/server/src/turnstile.ts).
import { sealString } from '../secretbox';
import type { Tenancy } from './tenancy';

/** One call to Cloudflare's API for the account: its `result`, or an error with Cloudflare's own words. */
export type CloudflareCall = (method: 'GET' | 'POST', path: string, body?: unknown) => Promise<any>;

const LIST = 'SELECT sitekey, secret, name FROM platform.turnstile_widgets ORDER BY created_at, sitekey';
const pathOf = (sitekey: unknown) => `/challenges/widgets/${encodeURIComponent(String(sitekey))}`;
const save = (t: Tenancy, sitekey: unknown, secret: string) => t.platform.query('UPDATE platform.turnstile_widgets SET secret = $2, updated_at = now() WHERE sitekey = $1', [sitekey, sealString(secret)]);

/**
 * With every sync (30 minutes): a secret that is no longer Cloudflare's (changed there by hand, or a change whose answer was
 * lost) is taken from Cloudflare, well before the old one dies (2 hours). The saved ones are read first, so a change made
 * meanwhile is never undone. Answers the names repaired, and the first error.
 */
export async function repairTurnstileSecrets(t: Tenancy, call: CloudflareCall): Promise<{ repaired: string[]; error: string | null }> {
  const out = { repaired: [] as string[], error: null as string | null };
  for (const w of await t.platform.query(LIST)) {
    try {
      const secret = String((await call('GET', pathOf(w.sitekey)))?.secret ?? '');
      if (!secret || secret === String(w.secret)) continue;
      await save(t, w.sitekey, secret);
      out.repaired.push(String(w.name));
    } catch (e) {
      out.error ??= (e as Error).message;
    }
  }
  return out;
}

/**
 * Each widget gets a new secret, saved sealed as soon as Cloudflare gives it. Cloudflare refuses a second change within the
 * 2 hours; and an answer can be lost on the way (time-out, database away) once the secret has changed there. So on a refusal
 * the widget is read: a secret that is not the one saved is the one to save. What still failed is repaired by the next press, or by the next sync (above).
 */
export async function rotateTurnstileSecrets(t: Tenancy, call: CloudflareCall): Promise<{ changed: number; failed: { name: string; error: string }[] }> {
  const list = await t.platform.query(LIST);
  const out = { changed: 0, failed: [] as { name: string; error: string }[] };
  for (const w of list) {
    const path = pathOf(w.sitekey);
    try {
      let secret: string;
      try {
        secret = String((await call('POST', `${path}/rotate_secret`, { invalidate_immediately: false }))?.secret ?? '');
        if (!secret) throw new Error('Cloudflare : réponse sans clé');
      } catch (e) {
        secret = String((await call('GET', path).catch(() => null))?.secret ?? '');
        if (!secret || secret === String(w.secret)) throw e;
      }
      await save(t, w.sitekey, secret);
      out.changed++;
    } catch (e) {
      out.failed.push({ name: String(w.name), error: (e as Error).message });
    }
  }
  return out;
}
