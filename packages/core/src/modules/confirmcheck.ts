// The two checks before an order is confirmed (one or many at once):
//  1. every product can go: switched on (product and variant), and in stock — what is left after the orders already
//     confirmed (« sans stock » ones included: they wait first, oldest first). A product with 0 left is not a blocker:
//     the order is confirmed « sans stock » and waits. A product switched off is: change it or cancel the order.
//  2. we deliver there: wilaya, commune (home), and the company — the order's, the bureau's, or the
//     default one — serves that wilaya at home / at a bureau (a courier with a tariff needs a price there; own
//     delivery men, manual companies and companies without a tariff always do). No company yet: one of them must.
//     An order whose customer never said his wilaya (Pilot Message, « Commande avec le numéro seul »: the shop's own
//     wilaya put in for now, orders.wilaya_guess) waits until someone asks him: another wilaya, or a commune / bureau.
//     At home with a company that keeps its own list of communes (ZR, Yalidine, Ecotrack…), that list must know the
//     order's commune (22 Nov 2026: PX1226, « Azzefoun » unknown at ZR, was confirmed and refused only at the depot).
//     Pilotix finds the company's name by itself (same name, sound or Arabic name: couriers/util matchCommune): nobody
//     links a commune by hand (the owner, 22 Nov 2026).
// The order card asks the same question (orders.confirmCheck) before the agent presses « Confirmer ».
import { isAbandonedCheckout, normalizePhone, wilayaAndOld, WILAYAS } from '@pilotix/shared';
import type { CourierKind } from '@pilotix/shared';
import { z } from 'zod';
import { ADAPTERS } from '../couriers/adapters';
import { type CommuneName, matchCommune, nearest, ourCommunes } from '../couriers/util';
import { Db, num, numOrNull } from '../db';
import { Ctx, proc } from '../rpc';
import { feeRowOf } from '../newwilayas';
import { getSetting } from '../settings';
import { officialCommune } from './coverage';
import { type Pick, pilotMayRun, pilotPick } from './pilot';

export type LineState = 'ok' | 'empty' | 'off';
export interface CheckLine {
  productId: number;
  variantId: number | null;
  qty: number;
}
export interface LineCheck {
  productId: number;
  variantId: number | null;
  name: string;
  state: LineState;
  /** what is left for this order (null: a service, no stock) */
  available: number | null;
}
export type DeliverWhy = 'wilaya' | 'guess' | 'commune' | 'courierCommune' | 'desk' | 'deskGone' | 'company' | 'nobody';
export interface DeliverCheck {
  ok: boolean;
  why: DeliverWhy | null;
  companyId: number | null;
  companyName: string | null;
  wilayaId: number | null;
  desk: boolean;
  /** deskGone: the bureau the company closed */
  deskName?: string | null;
  /** courierCommune: the order's commune, and the company's closest names to it */
  commune?: string | null;
  near?: string[];
}

/** Each cart line: off (product or variant switched off), ok, or empty (not enough left for it). */
export async function checkLines(db: Db, lines: CheckLine[], orderId: number | null): Promise<LineCheck[]> {
  const pids = [...new Set(lines.map((l) => l.productId))];
  if (!pids.length) return [];
  const P = new Map((await db.query('SELECT id, name, active, is_service FROM products WHERE id = ANY($1)', [pids])).map((p: any) => [num(p.id), p]));
  const V = (await db.query('SELECT id, product_id, title, active FROM product_variants WHERE product_id = ANY($1)', [pids])).map((v: any) => ({
    id: num(v.id),
    productId: num(v.product_id),
    title: (v.title as string) ?? '',
    active: !!v.active,
  }));
  const left = new Map<number, number>();
  const vids = V.map((v) => v.id);
  if (vids.length) {
    const st = await db.query(
      `SELECT s.variant_id, sum(s.qty)::int AS n FROM stock s JOIN warehouses w ON w.id = s.warehouse_id AND w.active WHERE s.variant_id = ANY($1) GROUP BY 1`,
      [vids],
    );
    for (const s of st) left.set(num(s.variant_id), num(s.n));
    const promised = await db.query(
      `SELECT i.variant_id, sum(i.qty)::int AS n FROM order_items i JOIN orders o ON o.id = i.order_id
        WHERE i.variant_id = ANY($1) AND o.id <> $2 AND o.conf_status IN ('confirmed','no_stock')
          AND (o.follow_status IS NULL OR o.follow_status IN ('to_prepare','prepared'))
        GROUP BY 1`,
      [vids, orderId ?? 0],
    );
    for (const r of promised) left.set(num(r.variant_id), (left.get(num(r.variant_id)) ?? 0) - num(r.n));
  }
  // what the cart needs: the same variant on two lines counts together (a line without a variant: the product's)
  const need = new Map<string, number>();
  const keyOf = (l: CheckLine) => (l.variantId ? `v${l.variantId}` : `p${l.productId}`);
  for (const l of lines) need.set(keyOf(l), (need.get(keyOf(l)) ?? 0) + l.qty);
  return lines.map((l) => {
    const p: any = P.get(l.productId);
    const v = l.variantId ? V.find((x) => x.id === l.variantId) : undefined;
    const name = p ? `${p.name}${v?.title ? ` ${v.title}` : ''}` : `#${l.productId}`;
    const base = { productId: l.productId, variantId: l.variantId, name };
    // a service line (Montage…) never runs out, even one switched off since (the old « Montage — X » lines)
    if (p?.is_service) return { ...base, state: 'ok' as const, available: null };
    if (!p || !p.active || (l.variantId && (!v || v.productId !== l.productId || !v.active))) return { ...base, state: 'off' as const, available: null };
    const ids = l.variantId ? [l.variantId] : V.filter((x) => x.productId === l.productId && x.active).map((x) => x.id);
    const avail = ids.reduce((n, i) => n + (left.get(i) ?? 0), 0);
    return { ...base, state: avail >= (need.get(keyOf(l)) ?? l.qty) ? ('ok' as const) : ('empty' as const), available: Math.max(0, avail) };
  });
}

/** Does a company serve this wilaya (at home / at a bureau)? Own delivery men, manual companies and companies without a
 *  tariff always do. A new wilaya (2026) the company has no price for yet: its old wilaya's price (newwilayas.ts). */
export async function serves(db: Db, companyId: number, wilayaId: number, desk: boolean): Promise<{ ok: boolean; name: string | null }> {
  const c = (
    await db.query(
      `SELECT c.name, c.kind, c.active, (SELECT count(*)::int FROM delivery_fees f WHERE f.company_id = c.id) AS n
         FROM delivery_companies c WHERE c.id = $1`,
      [companyId],
    )
  )[0];
  if (!c) return { ok: false, name: null };
  const free = c.kind === 'own' || c.kind === 'manual' || num(c.n) === 0;
  const f = free ? null : await feeRowOf(db, companyId, wilayaId);
  return { ok: !!c.active && (free || num(desk ? f?.desk : f?.home) > 0), name: c.name as string };
}

/** Delivered at a bureau with no bureau chosen while that wilaya has bureaus (of the order's company, or of any active
 *  company when it has none yet): the courier refuses a stop-desk parcel without its bureau. */
async function deskMissing(db: Db, o: { wilayaId: number | null; isStopdesk: boolean; stopdeskId: number | null; companyId: number | null }) {
  if (!o.isStopdesk || o.stopdeskId || !o.wilayaId) return false;
  const there = await db.query(
    `SELECT 1 FROM stopdesks s JOIN delivery_companies c ON c.id = s.company_id AND c.active
      WHERE s.wilaya_id = ANY($1::int[]) AND s.gone_at IS NULL AND ($2::bigint IS NULL OR s.company_id = $2) LIMIT 1`,
    // a new wilaya (2026): the bureaus the companies still keep in its old wilaya count too
    [wilayaAndOld(o.wilayaId), o.companyId],
  );
  return !!there[0];
}

/** How long the confirmation waits for a courier's list of communes before going on without it. */
const COURIER_WAIT_MS = 6000;

/**
 * The browser preview's stand-ins (its couriers are simulated): every company that keeps its own list of communes knows
 * Pilotix's list (official names since 30 Nov 2026), except « Ait-Chafaa » (so a commune a company does not know can be
 * tried there). ZR writes two its own way: « Azefoun » for Azeffoun (found by its sound) and « Ait Zmenzer » for « Beni
 * Zmenzer » (found by its Arabic name).
 */
const DEMO_ZR_NAMES: Record<string, string> = { Azeffoun: 'Azefoun', 'Beni Zmenzer': 'Ait Zmenzer' };
const DEMO_UNKNOWN = 'Ait-Chafaa';

/**
 * Does the company's own list of communes know this commune? Every company Pilotix can read that list from (ZR,
 * Yalidine, Ecotrack, Maystro…), asked on the server (kept an hour there; a commune not on it: asked again at once, the
 * company may have just added it), matched as the sending matches it (the same name, sound or Arabic name, never another
 * commune's). null: it cannot say (no list by API, missing keys, no answer in time) — the order goes on, and the depot's
 * sending tells if the courier refuses it.
 */
export async function courierCommune(db: Db, ctx: Ctx, companyId: number, wilayaId: number, commune: string): Promise<{ ok: boolean; near: string[] } | null> {
  if (!commune.trim()) return null;
  const c = (await db.query('SELECT kind FROM delivery_companies WHERE id = $1', [companyId]))[0];
  if (!c || !ADAPTERS[c.kind as CourierKind]?.communes) return null;
  const answer = (list: CommuneName[]) =>
    matchCommune(commune, list, wilayaId) ? { ok: true, near: [] } : { ok: false, near: nearest(commune, list.map((x) => x.name), 3) };
  const run = ctx.server?.courier;
  if (!run) {
    const own = ourCommunes(wilayaId);
    // a name outside Pilotix's list (typed by hand): the stand-in can't say
    if (!matchCommune(commune, own, wilayaId)) return null;
    return answer(own.filter((x) => x.name !== DEMO_UNKNOWN).map((x) => ({ name: c.kind === 'zr' && DEMO_ZR_NAMES[x.name] ? DEMO_ZR_NAMES[x.name] : x.name, ar: x.ar })));
  }
  /** the company's list (the one kept in memory, or read again at once: `fresh`); null: no answer in time */
  const ask = async (fresh: boolean): Promise<CommuneName[] | null> => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const list = await Promise.race([
        run('communes', { companyId, wilayaId, ...(fresh ? { fresh: true } : {}) }, ctx),
        new Promise<null>((ok) => {
          timer = setTimeout(() => ok(null), COURIER_WAIT_MS);
        }),
      ]);
      if (!Array.isArray(list) || !list.length) return null;
      return list.map((x: any): CommuneName => (typeof x === 'string' ? { name: x } : { name: String(x?.name ?? ''), ar: x?.ar ? String(x.ar) : null })).filter((x) => x.name);
    } catch {
      return null;
    } finally {
      if (timer) clearTimeout(timer);
    }
  };
  const kept = await ask(false);
  if (!kept) return null;
  if (matchCommune(commune, kept, wilayaId)) return { ok: true, near: [] };
  // not on it: the company may have just added it — asked again at once (the server asks at most once a minute)
  return answer((await ask(true)) ?? kept);
}

/** Can this order be delivered where it says? `ctx` (on the server): also asks a courier with its own list of communes. */
export async function deliverCheck(
  db: Db,
  o: { wilayaId: number | null; commune: string | null; isStopdesk: boolean; stopdeskId: number | null; companyId: number | null; guess?: number | null },
  ctx?: Ctx,
): Promise<DeliverCheck> {
  const base = { companyId: null as number | null, companyName: null as string | null, wilayaId: o.wilayaId, desk: o.isStopdesk };
  if (!o.wilayaId) return { ...base, ok: false, why: 'wilaya' };
  // the customer never said his wilaya: still the one put in for now, and no commune or bureau chosen with him
  if (o.guess && o.wilayaId === o.guess && !(o.isStopdesk ? o.stopdeskId : String(o.commune ?? '').trim())) return { ...base, ok: false, why: 'guess' };
  if (!o.isStopdesk && !String(o.commune ?? '').trim()) return { ...base, ok: false, why: 'commune' };
  let companyId = o.companyId;
  // a bureau chosen: its company (a bureau not chosen yet: the order's company must have bureaus there)
  if (o.isStopdesk && o.stopdeskId) {
    const d = (await db.query('SELECT s.company_id, s.name, s.gone_at, c.name AS company_name FROM stopdesks s LEFT JOIN delivery_companies c ON c.id = s.company_id WHERE s.id = $1', [o.stopdeskId]))[0];
    if (!d) return { ...base, ok: false, why: 'desk' };
    companyId = num(d.company_id);
    // the company closed this bureau (its list no longer has it): the depot's sending would be refused
    if (d.gone_at) return { ...base, companyId, companyName: (d.company_name as string) ?? null, ok: false, why: 'deskGone', deskName: d.name as string };
  }
  companyId = companyId ?? (await getSetting(db, 'shop')).defaultCompanyId ?? null;
  if (companyId) {
    const s = await serves(db, companyId, o.wilayaId, o.isStopdesk);
    if (s.ok && (await deskMissing(db, o))) return { ...base, companyId, companyName: s.name, ok: false, why: 'desk' };
    // at home with a company that keeps its own list of communes (ZR…): it must know this one
    if (s.ok && ctx && !o.isStopdesk) {
      const commune = String(o.commune ?? '').trim();
      const k = await courierCommune(db, ctx, companyId, o.wilayaId, commune);
      if (k && !k.ok) return { ...base, companyId, companyName: s.name, ok: false, why: 'courierCommune', commune, near: k.near };
    }
    return { ...base, companyId, companyName: s.name, ok: s.ok, why: s.ok ? null : 'company' };
  }
  // no company yet (it gets one later): one of the active companies must deliver there
  const all = await db.query('SELECT id FROM delivery_companies WHERE active');
  for (const c of all) if ((await serves(db, num(c.id), o.wilayaId, o.isStopdesk)).ok) return (await deskMissing(db, o)) ? { ...base, ok: false, why: 'desk' } : { ...base, ok: true, why: null };
  return { ...base, ok: !all.length, why: all.length ? 'nobody' : null };
}

const wilayaName = (id: number | null) => (id ? `${String(id).padStart(2, '0')} ${WILAYAS[id - 1] ?? ''}`.trim() : '');

/** Why this order cannot be confirmed (null: it can), in the agent's words; `ref` '' for an order not saved yet. */
export function blockerText(ref: string, lines: LineCheck[], d: DeliverCheck): string | null {
  const pre = ref ? `${ref} : ` : '';
  if (!lines.length) return `${pre}ajoutez au moins un produit avant de confirmer.`;
  const off = lines.find((l) => l.state === 'off');
  if (off) return `${pre}« ${off.name} » est indisponible. Changez le produit ou annulez la commande.`;
  if (d.ok) return null;
  const mode = d.desk ? 'au bureau' : 'à domicile';
  switch (d.why) {
    case 'wilaya':
      return `${pre}choisissez la wilaya avant de confirmer.`;
    case 'guess':
      return `${pre}le client n’a jamais donné sa wilaya (commande avec le numéro seul) : demandez-la, puis choisissez sa wilaya et sa commune avant de confirmer.`;
    case 'commune':
      return `${pre}indiquez la commune avant de confirmer.`;
    case 'courierCommune': {
      const co = d.companyName ?? 'La société';
      const near = d.near?.length ? ` Le plus proche chez ${co} : ${d.near.join(', ')}.` : '';
      return `${pre}${co} ne trouve pas la commune « ${d.commune ?? ''} » (${wilayaName(d.wilayaId)}). Choisissez une autre commune, le bureau (stop-desk) ou une autre société.${near}`;
    }
    case 'desk':
      return `${pre}choisissez le bureau (stop-desk) avant de confirmer.`;
    case 'deskGone':
      return `${pre}${d.companyName ?? 'la société'} a fermé le bureau « ${d.deskName ?? ''} ». Choisissez un autre bureau, ou la livraison à domicile.`;
    case 'company':
      return `${pre}${d.companyName ?? 'la société'} ne livre pas ${mode} à ${wilayaName(d.wilayaId)}. Changez la société ou le mode de livraison.`;
    default:
      return `${pre}aucune société ne livre ${mode} à ${wilayaName(d.wilayaId)}.`;
  }
}

/** The checks of a saved order (setConf runs them on each order it confirms). */
export async function checkOrder(db: Db, orderId: number, ctx?: Ctx) {
  const o = (await db.query('SELECT ref, source, customer_name, phone, wilaya_id, commune, is_stopdesk, stopdesk_id, company_id, wilaya_guess FROM orders WHERE id = $1', [orderId]))[0];
  const items = await db.query('SELECT product_id, variant_id, qty FROM order_items WHERE order_id = $1 ORDER BY id', [orderId]);
  const lines = await checkLines(
    db,
    items.filter((i: any) => i.product_id).map((i: any) => ({ productId: num(i.product_id), variantId: i.variant_id ? num(i.variant_id) : null, qty: num(i.qty) })),
    orderId,
  );
  const deliver = await deliverCheck(db, {
    wilayaId: o?.wilaya_id ? num(o.wilaya_id) : null,
    commune: o?.commune ?? null,
    isStopdesk: !!o?.is_stopdesk,
    stopdeskId: o?.stopdesk_id ? num(o.stopdesk_id) : null,
    companyId: o?.company_id ? num(o.company_id) : null,
    guess: o?.wilaya_guess ? num(o.wilaya_guess) : null,
  }, ctx);
  let blocker = blockerText(o?.ref ?? `#${orderId}`, lines, deliver);
  if (o && isAbandonedCheckout(o.source)) {
    const name = String(o.customer_name ?? '').trim();
    if (!blocker && (!normalizePhone(o.phone) || name.length < 2 || name === 'Client'))
      blocker = `${o.ref} : indiquez le nom et le numéro du client avant de confirmer.`;
    if (!blocker && items.some((i) => !i.product_id || !i.variant_id))
      blocker = `${o.ref} : choisissez une variante valide pour chaque produit avant de confirmer.`;
    if (!blocker && !o.is_stopdesk && !officialCommune(num(o.wilaya_id), o.commune))
      blocker = `${o.ref} : choisissez une commune de cette wilaya avant de confirmer.`;
    if (!blocker && o.is_stopdesk && !(await db.query('SELECT 1 FROM stopdesks WHERE id = $1 AND wilaya_id = ANY($2::int[]) AND gone_at IS NULL', [o.stopdesk_id, wilayaAndOld(num(o.wilaya_id))]))[0])
      blocker = `${o.ref} : choisissez un bureau de livraison dans cette wilaya avant de confirmer.`;
  }
  return { lines, deliver, blocker, noStock: lines.some((l) => l.state === 'empty') };
}

const id = z.number().int().positive();
export const confirmCheckProcs = {
  /** The order card's question before « Confirmer »: each product's state, and whether we deliver there (the cart and the place as they are on screen, saved or not). */
  'orders.confirmCheck': proc(
    ['confirmation'],
    z.object({
      id: id.nullable().optional(),
      items: z.array(z.object({ productId: id, variantId: id.nullable(), qty: z.number().int().min(1).max(9999) })).max(60),
      wilayaId: z.number().int().min(1).max(69).nullable(),
      commune: z.string().max(120).nullable().optional(),
      isStopdesk: z.boolean(),
      stopdeskId: id.nullable().optional(),
      companyId: id.nullable().optional(),
      /** the company on screen is the order's own (not chosen on this card): when the place or the products changed,
       *  Pilot says who will take it once saved */
      pilot: z.boolean().optional(),
    }),
    async (ctx, i) => {
      const lines = await checkLines(ctx.db, i.items, i.id ?? null);
      let companyId = i.companyId ?? null;
      let pilot: Pick | null = null;
      if (i.pilot && i.id) {
        const cur = (await ctx.db.query('SELECT * FROM orders WHERE id = $1', [i.id]))[0];
        const pids = [...new Set(i.items.map((x) => x.productId))].sort().join(',');
        const had = cur ? (await ctx.db.query('SELECT DISTINCT product_id FROM order_items WHERE order_id = $1 AND product_id IS NOT NULL', [i.id])).map((r: any) => num(r.product_id)).sort().join(',') : '';
        const moved =
          !!cur &&
          (num(cur.wilaya_id) !== (i.wilayaId ?? 0) ||
            String(cur.commune ?? '').trim().toLowerCase() !== String(i.commune ?? '').trim().toLowerCase() ||
            !!cur.is_stopdesk !== i.isStopdesk ||
            (cur.stopdesk_id ? num(cur.stopdesk_id) : null) !== (i.stopdeskId ?? null) ||
            pids !== had);
        if (moved && (await pilotMayRun(ctx.db, cur))) {
          pilot = await pilotPick(ctx.db, { wilayaId: i.wilayaId, commune: i.commune ?? null, isStopdesk: i.isStopdesk, stopdeskId: i.stopdeskId ?? null, productIds: i.items.map((x) => x.productId) });
          companyId = pilot.companyId;
        }
      }
      const guess = i.id ? numOrNull((await ctx.db.query('SELECT wilaya_guess FROM orders WHERE id = $1', [i.id]))[0]?.wilaya_guess) : null;
      const deliver = await deliverCheck(ctx.db, { wilayaId: i.wilayaId, commune: i.commune ?? null, isStopdesk: i.isStopdesk, stopdeskId: i.stopdeskId ?? null, companyId, guess }, ctx);
      const off = lines.some((l) => l.state === 'off');
      const pilotName = pilot?.companyId ? ((await ctx.db.query('SELECT name FROM delivery_companies WHERE id = $1', [pilot.companyId]))[0]?.name ?? null) : null;
      return { lines, deliver, off, noStock: lines.some((l) => l.state === 'empty'), canConfirm: lines.length > 0 && !off && deliver.ok, pilot: pilot ? { ...pilot, companyName: pilotName as string | null } : null };
    },
  ),
};
