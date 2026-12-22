// New secrets for Pilotix's Cloudflare Turnstile widgets (ledger R-11e): the robot check never stops, Cloudflare keeps the
// old secret valid for 2 hours. The calls to Cloudflare are the server's (apps/server/src/turnstile.ts).
import { sealString } from '../secretbox';
import type { Tenancy } from './tenancy';

/** One call to Cloudflare's API for the account: its `result`, or an error with Cloudflare's own words. */
export type CloudflareCall = (method: 'GET' | 'POST', path: string, body?: unknown) => Promise<any>;

/**
 * Each widget gets a new secret, saved sealed as soon as Cloudflare gives it. Cloudflare refuses a second change within the
 * 2 hours; and an answer can be lost on the way (time-out, database away) once the secret has changed there. So on a refusal
 * the widget is read: a secret that is not the one saved is the one to save. Pressed again, it repairs itself.
 */
export async function rotateTurnstileSecrets(t: Tenancy, call: CloudflareCall): Promise<{ changed: number; failed: { name: string; error: string }[] }> {
  const list = await t.platform.query('SELECT sitekey, secret, name FROM platform.turnstile_widgets ORDER BY created_at, sitekey');
  const out = { changed: 0, failed: [] as { name: string; error: string }[] };
  for (const w of list) {
    const path = `/challenges/widgets/${encodeURIComponent(String(w.sitekey))}`;
    try {
      let secret: string;
      try {
        secret = String((await call('POST', `${path}/rotate_secret`, { invalidate_immediately: false }))?.secret ?? '');
        if (!secret) throw new Error('Cloudflare : réponse sans clé');
      } catch (e) {
        secret = String((await call('GET', path).catch(() => null))?.secret ?? '');
        if (!secret || secret === String(w.secret)) throw e;
      }
      await t.platform.query('UPDATE platform.turnstile_widgets SET secret = $2, updated_at = now() WHERE sitekey = $1', [w.sitekey, sealString(secret)]);
      out.changed++;
    } catch (e) {
      out.failed.push({ name: String(w.name), error: (e as Error).message });
    }
  }
  return out;
}
