// Management › Archives: accounts, products and depots the shop does not need any more leave every list but stay in
// the history (orders, stock, caisse…): archived = closed and hidden. Only what is archived AND was never used (no
// order, no stock movement, no money, no message…) can be deleted for good. An archived thing can come back
// (closed: the administrator opens it again as usual).
import { z } from 'zod';
import { isoDateTime } from '../zodkit';
import { Db, isoOrNull, num } from '../db';
import { bad, forbidden, Ctx, proc } from '../rpc';
import { getSetting, setSetting } from '../settings';
import type { Role } from '@pilotix/shared';
import { releaseWork } from './users';
import { SQL_FOLLOW_DELIVERED, SQL_FOLLOW_FINAL } from '@pilotix/shared';

export const ARCHIVE_KINDS = ['users', 'products', 'warehouses'] as const;
export type ArchiveKind = (typeof ARCHIVE_KINDS)[number];

/** What a thing is linked to (the reason it cannot be deleted). */
export type UseKind = 'orders' | 'stock' | 'cash' | 'delivery' | 'messages' | 'marketing' | 'pages' | 'products' | 'history';

/** Why a thing cannot be archived now. */
export type ArchiveBlock = 'self' | 'owner' | 'parcels' | 'stock' | 'default';

type Ref = readonly [table: string, column: string, use: UseKind];

/** Every column that points to an account (profiles.id): an account found in one of them did some work. */
export const USER_REFS: readonly Ref[] = [
  // call recording, step 2 (modules/callrec.ts): the calls a person made with clients, and who listened to whose call
  // (the listens list the administrator reads): their trail, kept like the orders' history
  ['call_recordings', 'profile_id', 'history'],
  ['call_listens', 'profile_id', 'history'],
  ['call_listens', 'agent_id', 'history'],
  ['agency_charges', 'created_by', 'cash'],
  ['management_agent_terms', 'profile_id', 'history'],
  ['management_bonus_offers', 'agent_id', 'history'],
  ['orders', 'agent_id', 'orders'],
  ['risk_confirms', 'user_id', 'orders'],
  ['orders', 'created_by', 'orders'],
  ['orders', 'follow_agent_id', 'orders'],
  ['orders', 'livreur_id', 'orders'],
  ['orders', 'locked_by', 'orders'],
  ['order_events', 'user_id', 'orders'],
  // the problems report (modules/faults.ts): who is responsible, who said it, who said « Pas moi », who decided
  ['order_faults', 'person_id', 'orders'],
  ['order_faults', 'reported_by', 'orders'],
  ['order_faults', 'contest_by', 'orders'],
  ['order_faults', 'decided_by', 'orders'],
  // « Recommander »: who wrote what was really in a refused parcel
  ['parcel_contents', 'created_by', 'orders'],
  ['applied_actions', 'user_id', 'orders'],
  ['stock_movements', 'user_id', 'stock'],
  ['purchases', 'created_by', 'stock'],
  // Double vérification: the manager who said OK or refused; the Acheteur who entered a new product
  ['purchases', 'approval_by', 'stock'],
  ['products', 'approval_by', 'stock'],
  ['products', 'approval_from', 'stock'],
  ['productions', 'created_by', 'stock'],
  ['inventories', 'created_by', 'stock'],
  ['depot_restock', 'updated_by', 'stock'],
  ['pickup_bags', 'created_by', 'delivery'],
  ['parcel_changes', 'created_by', 'delivery'],
  ['depot_alerts', 'created_by', 'orders'],
  ['depot_alerts', 'resolved_by', 'orders'],
  ['claims', 'created_by', 'delivery'],
  ['claims', 'livreur_id', 'delivery'],
  ['complaints', 'created_by', 'delivery'],
  ['complaints', 'satisfaction_by', 'delivery'],
  ['complaints', 'assigned_to', 'delivery'],
  ['livreur_routes', 'profile_id', 'delivery'],
  ['cash_moves', 'created_by', 'cash'],
  ['cash_handovers', 'created_by', 'cash'],
  ['cash_handovers', 'livreur_id', 'cash'],
  ['caisses', 'created_by', 'cash'],
  ['courier_payments', 'imported_by', 'cash'],
  ['chat_messages', 'user_id', 'messages'],
  ['chat_messages', 'livreur_id', 'messages'],
  ['conversations', 'created_by', 'messages'],
  ['conversations', 'assigned_to', 'messages'],
  // « Envoyer des photos » (Confirmation): the agent who sent a customer the products' photos
  ['photo_pages', 'created_by', 'messages'],
  ['conv_messages', 'user_id', 'messages'],
  ['cm_comments', 'handled_by', 'messages'],
  ['dellal_lahja', 'created_by', 'messages'],
  ['cm_tests', 'created_by', 'messages'],
  ['cm_planned', 'created_by', 'marketing'],
  ['cm_planned', 'updated_by', 'marketing'],
  ['cm_planned', 'approved_by', 'marketing'],
  ['cm_media', 'created_by', 'marketing'],
  ['notifications', 'sent_by', 'messages'],
  ['push_subs', 'profile_id', 'messages'],
  ['livreur_checkins', 'profile_id', 'orders'],
  ['adsets', 'marketer_id', 'marketing'],
  ['ad_month_closes', 'closed_by', 'marketing'],
  ['marketer_prices', 'profile_id', 'marketing'],
  ['mk_payments', 'marketer_id', 'marketing'],
  ['mk_payments', 'paid_by', 'marketing'],
  ['mk_results', 'set_by', 'marketing'],
  ['spy_follow', 'created_by', 'marketing'],
  // AI Spy per product (30 Nov 2026): who made a shop a competitor of a product, or kept an ad on a shop's page
  ['spy_comp', 'created_by', 'marketing'],
  ['spy_shop', 'created_by', 'marketing'],
  ['leads', 'handled_by', 'marketing'],
  ['wa_campaigns', 'created_by', 'marketing'],
  ['meta_catalog_lists', 'created_by', 'marketing'],
  // Pilot Ads: who changed an ad, who said yes, who launched one, who decided on a suggestion
  ['ad_actions', 'by_user', 'marketing'],
  ['ad_actions', 'approved_by', 'marketing'],
  ['ad_launches', 'by_user', 'marketing'],
  ['ad_launches', 'approved_by', 'marketing'],
  ['ad_suggestions', 'decided_by', 'marketing'],
  // Influenceurs: who asked a creator; Demander: who asked Pilot AI, who said yes to its change
  ['ad_partners', 'requested_by', 'marketing'],
  ['ads_asks', 'by_user', 'marketing'],
  ['ads_asks', 'decided_by', 'marketing'],
  ['landing_pages', 'created_by', 'pages'],
  ['landing_images', 'created_by', 'pages'],
  ['landing_groups', 'created_by', 'pages'],
  ['tracking_pixels', 'created_by', 'pages'],
  ['landing_leads', 'handled_by', 'pages'],
  ['landing_blocked', 'handled_by', 'pages'],
  ['products', 'seller_id', 'products'],
  ['product_changes', 'user_id', 'products'],
  ['product_guides', 'updated_by', 'products'],
  // Point de vente: who opened and closed a drawer, who sold at the counter, who cancelled a sale
  ['pos_sessions', 'opened_by', 'cash'],
  ['pos_sessions', 'closed_by', 'cash'],
  ['pos_sales', 'seller_id', 'cash'],
  ['pos_sales', 'cancelled_by', 'cash'],
  ['pay_plan_slots', 'profile_id', 'cash'],
  ['pay_plan_terms', 'profile_id', 'cash'],
  ['pay_plan_terms', 'created_by', 'cash'],
  ['pay_requests', 'profile_id', 'cash'],
  ['pay_requests', 'decided_by', 'cash'],
  ['pay_payments', 'profile_id', 'cash'],
  ['pay_payments', 'paid_by', 'cash'],
  ['pay_payments', 'cancelled_by', 'cash'],
  ['pay_takebacks', 'suivi_by', 'cash'],
  ['pay_away', 'profile_id', 'cash'],
  // « Mauvaise quantité »: who asked the depot to recount a product, who counted it
  ['stock_recounts', 'created_by', 'stock'],
  ['stock_recounts', 'counted_by', 'stock'],
  ['profiles', 'created_by', 'history'],
  // Pilot Checks: the change list of the owner's rules says who changed what
  ['pilot_check_log', 'user_id', 'history'],
  // Rendez-vous: the last person who called, confirmed or changed a booking
  ['rdv_bookings', 'agent_id', 'orders'],
  // the Leads of a service shop (modules/pipeline.ts): the filter agent who qualified it, the closer who fixed the RDV,
  // the last one who handled it, and who did each step of its history
  ['svc_leads', 'qualified_by', 'orders'],
  ['svc_leads', 'closer_id', 'orders'],
  ['svc_leads', 'agent_id', 'orders'],
  // the RDV's day: who sent the reminder, who marked « Venu » and « Payé », who wrote down what the person said
  ['svc_leads', 'reminded_by', 'orders'],
  ['svc_leads', 'came_by', 'orders'],
  ['svc_leads', 'paid_by', 'orders'],
  ['svc_leads', 'pay_said_by', 'orders'],
  ['svc_lead_events', 'by_id', 'orders'],
  // Studio photo › Atelier (modules/atelier.ts): who made a picture or a video with the shop's credits
  ['atelier_shots', 'made_by', 'marketing'],
  ['atelier_videos', 'made_by', 'marketing'],
];

/** Columns that point to a product (products.id). */
export const PRODUCT_REFS: readonly Ref[] = [
  ['order_items', 'product_id', 'orders'],
  ['product_recipes', 'product_id', 'stock'],
  ['landing_pages', 'product_id', 'pages'],
  ['lead_forms', 'product_id', 'marketing'],
  ['wa_campaigns', 'product_id', 'marketing'],
  ['meta_catalog_list_products', 'product_id', 'marketing'],
  ['ad_launches', 'product_id', 'marketing'],
  ['landing_leads', 'product_id', 'pages'],
  ['landing_submits', 'product_id', 'pages'],
  ['landing_blocked', 'product_id', 'pages'],
  ['cm_posts', 'product_id', 'messages'],
  ['cm_planned', 'product_id', 'marketing'],
  ['depot_pick_pool', 'product_id', 'stock'],
  ['depot_restock', 'product_id', 'stock'],
  ['pos_lines', 'product_id', 'cash'],
  // Studio photo › Atelier: pictures and videos paid with credits for this product (its use for marketing)
  ['atelier_shots', 'product_id', 'marketing'],
];
/** Columns that point to one of its variants (product_variants.id): the product is used. */
export const VARIANT_REFS: readonly Ref[] = [
  ['order_items', 'variant_id', 'orders'],
  ['stock_movements', 'variant_id', 'stock'],
  ['purchase_lines', 'variant_id', 'stock'],
  ['stock_batches', 'variant_id', 'stock'],
  ['product_recipes', 'part_variant_id', 'stock'],
  ['productions', 'variant_id', 'stock'],
  ['landing_leads', 'variant_id', 'pages'],
  ['lead_forms', 'variant_id', 'marketing'],
  ['leads', 'variant_id', 'marketing'],
  ['landing_blocked', 'variant_id', 'pages'],
  ['depot_pick_pool', 'variant_id', 'stock'],
  ['depot_restock', 'variant_id', 'stock'],
  ['pos_lines', 'variant_id', 'cash'],
  ['stock_recounts', 'variant_id', 'stock'],
];
/** Columns that point to a depot (warehouses.id). */
export const WAREHOUSE_REFS: readonly Ref[] = [
  ['orders', 'warehouse_id', 'orders'],
  ['stock_movements', 'warehouse_id', 'stock'],
  ['purchases', 'warehouse_id', 'stock'],
  ['stock_batches', 'warehouse_id', 'stock'],
  ['productions', 'warehouse_id', 'stock'],
  ['inventories', 'warehouse_id', 'stock'],
  ['pos_sales', 'warehouse_id', 'cash'],
  ['stock_recounts', 'warehouse_id', 'stock'],
];
/**
 * Columns that look like links but are not history to keep: they go with the thing (its variants, its own change log,
 * its empty stock lines, AI Spy's notes on a product, a password link), or only say who changed a setting.
 */
export const NOT_REFS: readonly string[] = [
  // A seller's product id in an agency schema, not a reference to this schema's products table.
  'management_billing_terms.product_id',
  // A marketing agency's ad set seen « réussi » (mkpay.ts): who ran it, as the seller's store knows him — that store's
  // profile, never this schema's
  'mk_pay_wins.marketer_id',
  // Landing pages › Réglages › « Team et fournisseurs »: who added a number, and the team's tests (never real orders:
  // a product or account they name is not used for it, and the list shows a test of a deleted product without it)
  'landing_lists.added_by',
  'landing_tests.product_id',
  'landing_tests.variant_id',
  'password_resets.profile_id',
  // S-12e: who sent a stock form's one-use key (once.ts), only to refuse it to someone else; not a use of the account
  'action_once.user_id',
  // the bell's lines go with the account (what it was told, not what it did)
  'inbox.profile_id',
  // the person's phone check for call recording (modules/callrec.ts): his phone's state, not something he did
  'phone_checks.profile_id',
  'action_locks.user_id',
  'settings.updated_by',
  // Pilot Checks: who last changed a rule (the change list keeps the history: pilot_check_log)
  'pilot_checks.updated_by',
  'pilot_check_settings.updated_by',
  'referrals.referrer_id',
  'product_variants.product_id',
  'product_changes.product_id',
  // a product's sales guide goes with it
  'product_guides.product_id',
  // its HD photos for Dellal too (deleted with it; their files then leave the photo bucket)
  'product_photos.product_id',
  // Pilot Automations: what an ad set it paused was selling (a copy; the ad set itself is in adsets)
  'auto_paused.product_ids',
  'product_photos.variant_id',
  // Marketing › Catalogue: what Meta's catalog holds (a mirror, not a link: a product that leaves goes out of it)
  'meta_catalog_items.product_id',
  'meta_catalog_items.variant_id',
  // and TikTok's
  'tiktok_catalog_items.product_id',
  'tiktok_catalog_items.variant_id',
  // the catalog ads' visits and a product's own « stock bas » level go with the product
  'catalog_visits.product_id',
  'catalog_guard.product_id',
  'stock.variant_id',
  'stock.warehouse_id',
  'spy_watch.product_id',
  'spy_ads.product_id',
  'spy_follow.product_id',
  'spy_events.product_id',
  // a product's competitors go with it
  'spy_comp.product_id',
  // which agency gets this product (goes with the product: removed when it is deleted)
  'agency_routes.product_id',
  // « J'ai pris » kept a few seconds for « Annuler » (not history)
  'depot_pick_log.user_id',
  'depot_pick_log.product_id',
  'depot_pick_log.variant_id',
];

const KIND = z.enum(ARCHIVE_KINDS);
const DAY = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .optional();
const ListInput = z.object({
  kind: KIND,
  /** false: what is in use (to archive); true: the archives */
  archived: z.boolean().default(false),
  /** the dates are its creation, or its last activity (its creation when it never did anything) */
  field: z.enum(['created', 'activity']).default('activity'),
  from: DAY,
  to: DAY,
  q: z.string().trim().max(100).optional(),
});
const IdsInput = z.object({ kind: KIND, ids: z.array(z.number().int().positive()).min(1).max(500) });

export interface ArchiveRow {
  id: number;
  name: string;
  /** e-mail, SKU or place */
  detail: string;
  roles: string[];
  wilayaId: number | null;
  createdAt: string | null;
  /** last activity: last login, last order or stock movement */
  lastAt: string | null;
  archivedAt: string | null;
  active: boolean;
  /** what it is linked to: empty = never used (it can be deleted once archived) */
  uses: UseKind[];
  /** why it cannot be archived now */
  blocked: ArchiveBlock | null;
  /** pieces left in stock (products, depots) */
  stock: number;
}

/** A person's pay plans alone, and the times he was away, are not work done: deleted with him. */
const GOES_WITH_USER = new Set(['pay_plan_slots.profile_id', 'pay_plan_terms.profile_id', 'pay_away.profile_id']);

// ---------------------------------------------------------------- what is used
/** For each id, what it is linked to (one query per column for the whole list). */
export async function usesOf(db: Db, kind: ArchiveKind, ids: number[]): Promise<Map<number, UseKind[]>> {
  const out = new Map<number, Set<UseKind>>();
  const mark = (id: unknown, u: UseKind) => {
    const k = num(id);
    if (!out.has(k)) out.set(k, new Set());
    out.get(k)!.add(u);
  };
  if (ids.length) {
    const refs = kind === 'users' ? USER_REFS : kind === 'products' ? PRODUCT_REFS : WAREHOUSE_REFS;
    for (const [tb, col, u] of refs) if (!(kind === 'users' && GOES_WITH_USER.has(`${tb}.${col}`))) for (const r of await db.query(`SELECT DISTINCT ${col} AS id FROM ${tb} WHERE ${col} = ANY($1)`, [ids])) mark(r.id, u);
    if (kind === 'products') {
      for (const [tb, col, u] of VARIANT_REFS)
        for (const r of await db.query(`SELECT DISTINCT v.product_id AS id FROM ${tb} t JOIN product_variants v ON v.id = t.${col} WHERE v.product_id = ANY($1)`, [ids])) mark(r.id, u);
      for (const r of await db.query(`SELECT DISTINCT unnest(product_ids) AS id FROM adsets WHERE product_ids && $1::bigint[]`, [ids])) if (ids.includes(num(r.id))) mark(r.id, 'marketing');
      for (const r of await db.query(`SELECT DISTINCT v.product_id AS id FROM stock s JOIN product_variants v ON v.id = s.variant_id WHERE v.product_id = ANY($1) AND s.qty <> 0`, [ids])) mark(r.id, 'stock');
    }
    if (kind === 'warehouses') for (const r of await db.query(`SELECT DISTINCT warehouse_id AS id FROM stock WHERE warehouse_id = ANY($1) AND qty <> 0`, [ids])) mark(r.id, 'stock');
  }
  return new Map(ids.map((id) => [id, [...(out.get(id) ?? [])]]));
}

/** A livreur with parcels on the road or cash to hand over cannot leave: it would vanish from « Doit verser ». */
async function withParcels(db: Db, ids: number[]): Promise<Set<number>> {
  if (!ids.length) return new Set();
  const rows = await db.query(
    `SELECT DISTINCT livreur_id AS id FROM orders
      WHERE livreur_id = ANY($1) AND (follow_status = ANY($2) OR (follow_status IN (${SQL_FOLLOW_DELIVERED}) AND NOT cashed))`,
    [ids, ['shipped', 'out_for_delivery', 'failed', 'alert', 'in_exchange', 'returning']],
  );
  return new Set(rows.map((r: any) => num(r.id)));
}

/** Pieces in stock per product / per depot (anything but zero must be moved out first). */
async function stockOf(db: Db, kind: ArchiveKind, ids: number[]): Promise<Map<number, number>> {
  const m = new Map<number, number>();
  if (!ids.length || kind === 'users') return m;
  const rows =
    kind === 'products'
      ? await db.query(`SELECT v.product_id AS id, sum(abs(s.qty))::bigint AS n FROM stock s JOIN product_variants v ON v.id = s.variant_id WHERE v.product_id = ANY($1) GROUP BY 1`, [ids])
      : await db.query(`SELECT warehouse_id AS id, sum(abs(qty))::bigint AS n FROM stock WHERE warehouse_id = ANY($1) GROUP BY 1`, [ids]);
  for (const r of rows) m.set(num(r.id), num(r.n));
  return m;
}

// ---------------------------------------------------------------- the lists
/** « last activity » in SQL, per kind (its creation date stands in when it never did anything). */
const LAST: Record<ArchiveKind, string> = {
  users: 'x.last_seen_at',
  products: `GREATEST((SELECT max(o.created_at) FROM order_items i JOIN orders o ON o.id = i.order_id WHERE i.product_id = x.id),
                      (SELECT max(m.created_at) FROM stock_movements m JOIN product_variants v ON v.id = m.variant_id WHERE v.product_id = x.id))`,
  warehouses: `GREATEST((SELECT max(o.created_at) FROM orders o WHERE o.warehouse_id = x.id), (SELECT max(m.created_at) FROM stock_movements m WHERE m.warehouse_id = x.id))`,
};
const TABLE: Record<ArchiveKind, string> = { users: 'profiles', products: 'products', warehouses: 'warehouses' };

export async function archiveList(ctx: Ctx, i: z.infer<typeof ListInput>): Promise<ArchiveRow[]> {
  const params: unknown[] = [];
  const p = (v: unknown) => (params.push(v), `$${params.length}`);
  const where = [i.archived ? 'x.archived_at IS NOT NULL' : 'x.archived_at IS NULL'];
  // a confirmation agency's agents are the agency's: the store never archives them
  if (i.kind === 'users') where.push('x.agency_id IS NULL');
  const date = i.field === 'created' ? 'x.created_at' : `COALESCE(${LAST[i.kind]}, x.created_at)`;
  if (i.from) where.push(`${date} >= ${p(i.from)}::date`);
  if (i.to) where.push(`${date} < ${p(i.to)}::date + 1`);
  if (i.q) {
    const q = p(i.q);
    where.push(
      i.kind === 'users'
        ? `(x.name ILIKE '%' || ${q} || '%' OR x.email ILIKE '%' || ${q} || '%' OR x.phone ILIKE '%' || ${q} || '%')`
        : i.kind === 'products'
          ? `(x.name ILIKE '%' || ${q} || '%' OR x.sku ILIKE ${q} || '%')`
          : `(x.name ILIKE '%' || ${q} || '%' OR x.commune ILIKE '%' || ${q} || '%')`,
    );
  }
  const cols = i.kind === 'users' ? `x.email AS detail, x.roles, NULL::int AS wilaya_id` : i.kind === 'products' ? `x.sku AS detail, NULL::text[] AS roles, NULL::int AS wilaya_id` : `x.commune AS detail, NULL::text[] AS roles, x.wilaya_id`;
  const rows = await ctx.db.query(
    `SELECT * FROM (
       SELECT x.id, x.name, ${cols}, x.created_at, x.archived_at, x.active, ${LAST[i.kind]} AS last_at ${i.kind === 'warehouses' ? ', x.is_default' : ''}
       FROM ${TABLE[i.kind]} x WHERE ${where.join(' AND ')}
     ) t
     ORDER BY ${i.archived ? 'archived_at DESC' : 'COALESCE(last_at, created_at) ASC NULLS FIRST'}, id LIMIT 300`,
    params,
  );
  const ids = rows.map((r: any) => num(r.id));
  const uses = await usesOf(ctx.db, i.kind, ids);
  const stock = await stockOf(ctx.db, i.kind, ids);
  const parcels = i.kind === 'users' ? await withParcels(ctx.db, ids) : new Set<number>();
  const me = ctx.session.profile.id;
  return rows.map((r: any): ArchiveRow => {
    const id = num(r.id);
    const left = stock.get(id) ?? 0;
    let blocked: ArchiveBlock | null = null;
    if (!r.archived_at) {
      if (i.kind === 'users') blocked = id === me ? 'self' : parcels.has(id) ? 'parcels' : null;
      else if (i.kind === 'warehouses' && r.is_default) blocked = 'default';
      else if (left) blocked = 'stock';
    }
    return {
      id,
      name: r.name ?? '',
      detail: r.detail ?? '',
      roles: (r.roles as string[] | null) ?? [],
      wilayaId: r.wilaya_id === null || r.wilaya_id === undefined ? null : num(r.wilaya_id),
      createdAt: isoOrNull(r.created_at),
      lastAt: isoOrNull(r.last_at),
      archivedAt: isoOrNull(r.archived_at),
      active: !!r.active,
      uses: uses.get(id) ?? [],
      blocked,
      stock: left,
    };
  });
}

// ---------------------------------------------------------------- archive, restore, delete
export interface Skipped {
  id: number;
  name: string;
  reason: ArchiveBlock | 'used' | 'notArchived' | 'missing';
  uses?: UseKind[];
}

async function namesOf(db: Db, kind: ArchiveKind, ids: number[]) {
  // an agency's agent is not the store's account (missing for the store)
  const rows = await db.query(`SELECT id, name, archived_at FROM ${TABLE[kind]} WHERE id = ANY($1)${kind === 'users' ? ' AND agency_id IS NULL' : ''}`, [ids]);
  return new Map(rows.map((r: any) => [num(r.id), { name: (r.name as string) ?? '', archived: !!r.archived_at }]));
}

/** Archives (closes and hides) what can be: not oneself, no livreur with parcels or cash, no stock left, not the default depot. */
/** `plansFrom`: archived people's pay plans stop from that day (none: now; Paie, the owner's choice 1, 11 Dec 2026). */
export async function archiveSet(ctx: Ctx, kind: ArchiveKind, ids: number[], archived: boolean, plansFrom: number | null = null): Promise<{ done: number; skipped: Skipped[] }> {
  const ids1 = [...new Set(ids)];
  const names = await namesOf(ctx.db, kind, ids1);
  const skipped: Skipped[] = ids1.filter((id) => !names.has(id)).map((id) => ({ id, name: '', reason: 'missing' as const }));
  let ok = ids1.filter((id) => names.has(id));
  if (archived) {
    ok = ok.filter((id) => !names.get(id)!.archived);
    const skip = (id: number, reason: Skipped['reason']) => skipped.push({ id, name: names.get(id)!.name, reason });
    if (kind === 'users') {
      const parcels = await withParcels(ctx.db, ok);
      ok = ok.filter((id) => (id === ctx.session.profile.id ? (skip(id, 'self'), false) : parcels.has(id) ? (skip(id, 'parcels'), false) : true));
    } else {
      const stock = await stockOf(ctx.db, kind, ok);
      const def = kind === 'warehouses' ? new Set((await ctx.db.query('SELECT id FROM warehouses WHERE is_default AND id = ANY($1)', [ok])).map((r: any) => num(r.id))) : new Set<number>();
      ok = ok.filter((id) => (def.has(id) ? (skip(id, 'default'), false) : stock.get(id) ? (skip(id, 'stock'), false) : true));
    }
    if (ok.length) {
      if (kind === 'users') {
        // (their work still to do goes back to the team first; their caisse must be empty)
        const was = await ctx.db.query('SELECT id, active, roles FROM profiles WHERE id = ANY($1)', [ok]);
        const money = await ctx.db.query(
          `SELECT p.id, p.name FROM profiles p WHERE p.id = ANY($1) AND COALESCE((SELECT sum(net) FROM cash_handovers WHERE cancelled_at IS NULL AND received_into = 'u' || p.id), 0) + COALESCE((SELECT sum(amount) FROM cash_moves WHERE cancelled_at IS NULL AND caisse = 'u' || p.id), 0) <> 0`,
          [ok],
        );
        if (money.length) throw bad(`Il reste de l’argent dans la caisse de ${money.map((m: any) => m.name).join(', ')} : transférez-le d’abord vers une autre caisse (Caisse › Transférer).`);
        // their pay plans stop from the day chosen, in one step with archiving them (a day already paid refuses both): an
        // archived person never earns again (the owner, 11 Dec 2026: an agent turned off still counted a salary)
        const { markAway, stopAllPlans } = await import('./pay');
        await stopAllPlans(ctx, ok, plansFrom, async (db) => {
          await db.query('UPDATE profiles SET archived_at = now(), active = false, token_version = token_version + 1 WHERE id = ANY($1)', [ok]);
        });
        for (const w of was) if (w.active) await releaseWork(ctx, num(w.id), false, [], (w.roles ?? []) as Role[]);
        // those still at work until now: no salary for a month that starts after today (Paie step 1, pay.ts › markAway)
        for (const w of was) if (w.active) await markAway(ctx.db, num(w.id), false, ctx.now());
      }
      else await ctx.db.query(`UPDATE ${TABLE[kind]} SET archived_at = now(), active = false WHERE id = ANY($1)`, [ok]);
    }
  } else {
    // back from the archives: still closed (opened again as usual, within the plan's accounts)
    ok = ok.filter((id) => names.get(id)!.archived);
    if (ok.length) await ctx.db.query(`UPDATE ${TABLE[kind]} SET archived_at = NULL WHERE id = ANY($1)`, [ok]);
  }
  if (ok.length) ctx.emit({ type: kind === 'users' ? 'settings' : 'stock' });
  return { done: ok.length, skipped };
}

/** Deletes for good what is archived and was never used; the rest stays in the archives. */
export async function archiveDelete(ctx: Ctx, kind: ArchiveKind, ids: number[]): Promise<{ deleted: number; kept: Skipped[] }> {
  const ids1 = [...new Set(ids)];
  const names = await namesOf(ctx.db, kind, ids1);
  const kept: Skipped[] = ids1.filter((id) => !names.has(id)).map((id) => ({ id, name: '', reason: 'missing' as const }));
  const archived = ids1.filter((id) => names.has(id) && (names.get(id)!.archived || (kept.push({ id, name: names.get(id)!.name, reason: 'notArchived' }), false)));
  const uses = await usesOf(ctx.db, kind, archived);
  const free = archived.filter((id) => {
    const u = uses.get(id) ?? [];
    if (u.length) kept.push({ id, name: names.get(id)!.name, reason: 'used', uses: u });
    return !u.length;
  });
  if (free.length)
    await ctx.db.tx(async (tx) => {
      if (kind === 'users') {
        await tx.query('DELETE FROM referrals WHERE referrer_id = ANY($1)', [free]);
        await tx.query('DELETE FROM pay_plan_slots WHERE profile_id = ANY($1)', [free]);
        await tx.query('DELETE FROM pay_plan_terms WHERE profile_id = ANY($1)', [free]);
        await tx.query('DELETE FROM pay_away WHERE profile_id = ANY($1)', [free]);
        await tx.query('DELETE FROM profiles WHERE id = ANY($1) AND archived_at IS NOT NULL', [free]);
        // the teams (Paie, tableau de bord) forget them
        const teams = await getSetting(tx, 'teams');
        if (teams.some((t) => (t.managerId !== null && free.includes(t.managerId)) || t.agentIds.some((a) => free.includes(a))))
          await setSetting(
            tx,
            'teams',
            teams.map((t) => ({ ...t, managerId: t.managerId !== null && free.includes(t.managerId) ? null : t.managerId, agentIds: t.agentIds.filter((a) => !free.includes(a)) })),
            ctx.session.profile.id,
          );
      } else if (kind === 'products') {
        // other products that offered them as « produits liés » forget them
        await tx.query('UPDATE products SET linked = ARRAY(SELECT x FROM unnest(linked) AS x WHERE NOT (x = ANY($1::bigint[]))) WHERE linked && $1::bigint[]', [free]);
        await tx.query('DELETE FROM agency_routes WHERE product_id = ANY($1)', [free]);
        await tx.query('DELETE FROM products WHERE id = ANY($1) AND archived_at IS NOT NULL', [free]);
      } else {
        await tx.query('DELETE FROM stock WHERE warehouse_id = ANY($1) AND qty = 0', [free]);
        await tx.query('DELETE FROM warehouses WHERE id = ANY($1) AND archived_at IS NOT NULL', [free]);
      }
    });
  if (free.length) ctx.emit({ type: kind === 'users' ? 'settings' : 'stock' });
  return { deleted: free.length, kept };
}

// ---------------------------------------------------------------- procedures (administrators)
export const archiveProcs = {
  'archive.removeProduct': proc([], z.object({ id: z.number().int().positive() }), async (ctx, input) => {
    if (!ctx.session.isAdmin) throw forbidden('Seul un administrateur peut supprimer un produit');
    const product = (await ctx.db.query('SELECT id, name FROM products WHERE id=$1 AND archived_at IS NULL', [input.id]))[0];
    if (!product) throw bad('Produit introuvable ou déjà archivé');
    const activeOrder = (await ctx.db.query(
      `SELECT o.ref FROM order_items i JOIN orders o ON o.id=i.order_id
       WHERE i.product_id=$1 AND o.conf_status <> 'cancelled'
       AND (o.follow_status IS NULL OR o.follow_status NOT IN (${SQL_FOLLOW_FINAL}))
       LIMIT 1`, [input.id]))[0];
    if (activeOrder) throw bad(`Impossible de supprimer : produit lié à une commande active (${activeOrder.ref})`);
    const uses = await usesOf(ctx.db, 'products', [input.id]);
    if ((uses.get(input.id) ?? []).length) throw bad('Impossible de supprimer : ce produit est lié à des commandes ou à un historique. Archivez-le plutôt.');
    const archived = await archiveSet(ctx, 'products', [input.id], true);
    if (!archived.done) throw bad('Impossible de supprimer : vérifiez le stock du produit');
    const result = await archiveDelete(ctx, 'products', [input.id]);
    if (!result.deleted) throw bad('Impossible de supprimer : ce produit est utilisé');
    return { deleted: 1 };
  }),
  'archive.list': proc([], ListInput, (ctx, i) => archiveList(ctx, i)),
  'archive.set': proc([], IdsInput.extend({ archived: z.boolean(), plansFrom: isoDateTime().optional() }), (ctx, i) => archiveSet(ctx, i.kind, i.ids, i.archived, i.plansFrom ? Date.parse(i.plansFrom) : null)),
  'archive.delete': proc([], IdsInput, async (ctx, i) => {
    if (i.kind === 'users' && i.ids.includes(ctx.session.profile.id)) throw bad('Vous ne pouvez pas supprimer votre propre compte ici');
    return archiveDelete(ctx, i.kind, i.ids);
  }),
};
