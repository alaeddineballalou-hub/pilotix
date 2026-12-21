// The in-browser demo's service seller (the owner, 21 Dec 2026: Pilotix for service businesses): « Centre Nour », a
// training centre with its own account (a seller never mixes two kinds of business: shared business.ts), whose menu has
// « Leads » instead of « Commandes ». Built the first time its account logs in, with the platform's tables (as on a
// server). Safe to call again: it finds it. Only for the in-browser demo (its own database): never called on a server.
import { DEMO_SERVICE_ACCOUNTS } from '@pilotix/shared';
import { loadShop, migrateAll, provisionShop, type Shop } from './platform/shops';
import type { Tenancy } from './platform/tenancy';

const DAY = 86_400_000;

/** The demo's service sellers' boutiques (made once), in DEMO_SERVICE_ACCOUNTS' order. */
export async function seedDemoServices(t: Tenancy, opts: { now?: number } = {}): Promise<Shop[]> {
  const now = opts.now ?? Date.now();
  await migrateAll(t);
  // every demo person has the demo password (the store's own hash, made once)
  const hash = (await t.shop('public').query(`SELECT password_hash FROM profiles WHERE email = 'admin@demo.pilotix.dz'`))[0]?.password_hash as string | undefined;
  if (!hash) throw new Error('demo: seed the store first');
  const out: Shop[] = [];
  for (const who of DEMO_SERVICE_ACCOUNTS) {
    const known = (await t.platform.query('SELECT id FROM platform.shops WHERE slug = $1', [who.slug]))[0];
    if (known) {
      out.push((await loadShop(t, { id: Number(known.id) }))!);
      continue;
    }
    const s = await provisionShop(t, { name: who.shop, slug: who.slug, kind: 'store', business: who.business, planId: null, trialDays: 0, owner: { name: who.name, email: who.email, language: 'fr' }, passwordHash: hash, verified: true, now });
    // like the demo's other boutiques: it never expires, with every menu (the demo store's plan)
    await t.platform.query('UPDATE platform.shops SET never_expires = true, plan_id = (SELECT plan_id FROM platform.shops WHERE primary_shop), created_at = $2 WHERE id = $1', [s.id, new Date(now - 30 * DAY).toISOString()]);
    out.push((await loadShop(t, { id: s.id }))!);
  }
  return out;
}
