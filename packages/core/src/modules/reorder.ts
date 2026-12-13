// Suivi › « Recommander » (the owner, 8 Dec 2026: « when client refuse the order for wrong qty or wrong item or item
// damaged or anything we can relaunch the order directly and modify it and send it back, it counts for the one who
// confirm with him at the first place and mark the error to which team »; his design 1, « Fenêtre simple »). The rules
// are in packages/shared/src/reorder.ts. On an alert the customer refused:
//  1. the old order is cancelled at once, as « Annuler » after a call (the locked rule: at least one call or a team note
//     since the alert — callFirst), so Suivi › Swap can take its parcel when nothing forbids it;
//  2. its fault goes to a team: Pilotix proposes one with the problems report's rules (faults.ts › decide), the agent may
//     pick another; a fault of the Confirmation means the new order is never paid to the confirmation (pay.ts);
//  3. its parcel: wrong quantity, colour or article → what is really in it is written (parcel_contents), the stock is set
//     right at once (« real_content » movements: what never left back on the shelf, what left without being on the
//     order taken off), its return puts that back and the swap looks for exactly that; damaged → never swapped, its
//     return goes to the broken stock;
//  4. the customer still wants it → a new order (his changes: pieces, colour, address) goes straight to the depot without
//     a call, in the name of the agent who confirmed the old one; one relaunch per customer's order.
import {
  FAULT_TEAMS, itemsKey, needsRealContent, REORDER_LIMITS, REORDER_NO_SWAP, REORDER_REASONS, REORDER_TEAMS, type FaultTeam, type Order, type RealLine, type ReorderReason,
} from '@pilotix/shared';
import { z } from 'zod';
import { Db, num } from '../db';
import { bad, Ctx, notFound, proc, withActionLock } from '../rpc';
import { andSql, rowScopeSql } from './agencyscope';
import { checkLines } from './confirmcheck';
import { boxAtLock } from './ordermanagers';
import { proposeFault, saveFault, type Ans } from './faults';
import { refuseHeld } from './held';
import { addEvent, createOrder, FollowInput, getOrder, setFollow } from './orders';
import { callFirst, notLockedByOther } from './suivi';

const id = z.number().int().positive();
const Line = z.object({ productId: id, variantId: id.nullable(), qty: z.number().int().min(1).max(REORDER_LIMITS.qtyMax) });
const reasonZ = z.enum(REORDER_REASONS as unknown as [ReorderReason, ...ReorderReason[]]);
const teamZ = z.enum(REORDER_TEAMS as unknown as [FaultTeam, ...FaultTeam[]]);

export const ReorderIn = z.object({
  id,
  /** the customer still wants his order: a new one goes to the depot; false: only the cancel */
  want: z.boolean(),
  reason: reasonZ,
  /** what is really in the parcel (wrong quantity, colour or article) */
  real: z.array(Line).max(REORDER_LIMITS.linesMax).optional(),
  /** damaged: it was badly packed (the depot's fault, else the delivery company's) */
  badlyPacked: z.boolean().optional(),
  /** the team at fault: always chosen by the agent (Pilotix proposes one) — the owner, 9 Dec 2026: « la faute est
   *  obligatoire avec note » */
  team: teamZ,
  /** the new order's lines (want) */
  items: z.array(Line).min(1).max(REORDER_LIMITS.linesMax).optional(),
  address: z.string().trim().max(REORDER_LIMITS.addressMax).optional(),
  /** why (the owner, 9 Dec 2026: « obligatoire avec note ») */
  note: z.string().trim().min(REORDER_LIMITS.noteMin, 'Écrivez une note : pourquoi le client a refusé, qui est en faute').max(REORDER_LIMITS.noteMax),
});
export type ReorderIn = z.infer<typeof ReorderIn>;

/** The reason as the problems report knows it (shared/faults.ts). */
const FAULT_REASON = { wrong_qty: 'wrong_qty', wrong_variant: 'wrong_variant', wrong_item: 'wrong_item', broken: 'broken', other: 'other' } as const;
export const REASON_FR: Record<ReorderReason, string> = {
  wrong_qty: 'Mauvaise quantité',
  wrong_variant: 'Mauvaise couleur',
  wrong_item: 'Mauvais article',
  broken: 'Endommagé',
  other: 'Autre raison',
};

/** The order's pieces (a « Montage » line, a service, is no piece in the parcel). */
async function piecesOf(db: Db, o: Order): Promise<RealLine[]> {
  const services = new Set<number>((await db.query('SELECT id FROM products WHERE is_service AND id = ANY($1)', [o.items.map((i) => i.productId)])).map((r: any) => num(r.id)));
  return o.items.filter((i) => !i.forProductId && !services.has(i.productId)).map((i) => ({ productId: i.productId, variantId: i.variantId ?? null, qty: i.qty }));
}

/** The real lines checked against the catalogue: known products (never a service), each variant of its product. */
async function checkReal(db: Db, lines: RealLine[]): Promise<{ line: RealLine; title: string }[]> {
  const pids = [...new Set(lines.map((l) => l.productId))];
  const prods = new Map<number, any>((await db.query('SELECT id, name, is_service FROM products WHERE id = ANY($1)', [pids])).map((r: any) => [num(r.id), r]));
  const vids = lines.map((l) => l.variantId).filter((v): v is number => v !== null);
  const vars = new Map<number, any>(vids.length ? (await db.query('SELECT id, product_id, title FROM product_variants WHERE id = ANY($1)', [vids])).map((r: any) => [num(r.id), r]) : []);
  return lines.map((l) => {
    const p = prods.get(l.productId);
    if (!p || p.is_service) throw bad('Produit inconnu dans le vrai contenu du colis');
    if (l.variantId !== null) {
      const v = vars.get(l.variantId);
      if (!v || num(v.product_id) !== l.productId) throw bad(`« ${p.name} » : couleur ou taille inconnue`);
      return { line: l, title: String(v.title ?? '') };
    }
    return { line: l, title: '' };
  });
}

/** What the problems report's rules need from the agent (faults.ts › decide): how many pieces, which colour, the box. */
function answersOf(reason: ReorderReason, real: { line: RealLine; title: string }[], badlyPacked?: boolean): Ans {
  if (reason === 'wrong_qty') return { qty: real.reduce((n, r) => n + r.line.qty, 0) };
  if (reason === 'wrong_variant') return { variant: real.find((r) => r.title)?.title ?? '' };
  if (reason === 'broken') return { badlyPacked: !!badlyPacked };
  return {};
}

/** The alert as « Recommander » needs it: the agent's own (scope), an alert, not « Bloqué », not someone else's now. */
async function alertOf(ctx: Ctx, orderId: number): Promise<Order> {
  const seen = (await ctx.db.query(`SELECT o.id FROM orders o WHERE o.id = $1${andSql(rowScopeSql(ctx))}`, [orderId]))[0];
  if (!seen) throw notFound('Commande introuvable');
  await refuseHeld(ctx.db, orderId);
  const cur = await getOrder(ctx, orderId);
  if (cur.followStatus !== 'alert') throw bad(`${cur.ref} n’est pas en alerte : « Recommander » se fait sur une alerte`);
  return cur;
}

async function reorderOf(db: Db, orderId: number): Promise<{ of: number | null; ofRef: string | null; again: { id: number; ref: string } | null }> {
  const r = (await db.query('SELECT o.reorder_of, p.ref AS of_ref FROM orders o LEFT JOIN orders p ON p.id = o.reorder_of WHERE o.id = $1', [orderId]))[0];
  const again = (await db.query('SELECT id, ref FROM orders WHERE reorder_of = $1 ORDER BY id LIMIT 1', [orderId]))[0];
  return { of: r?.reorder_of ? num(r.reorder_of) : null, ofRef: r?.of_ref ? String(r.of_ref) : null, again: again ? { id: num(again.id), ref: String(again.ref) } : null };
}

/** The window's data: the parcel, its pieces, whether it can still be relaunched, the products to pick from. */
async function reorderInfo(ctx: Ctx, orderId: number) {
  const cur = await alertOf(ctx, orderId);
  const pieces = await piecesOf(ctx.db, cur);
  const ro = await reorderOf(ctx.db, orderId);
  const called = await callFirst(ctx.db, cur).then(() => true, () => false);
  const confirmer = cur.agentId ? (await ctx.db.query('SELECT name FROM profiles WHERE id = $1', [cur.agentId]))[0]?.name ?? null : null;
  return {
    id: cur.id,
    ref: cur.ref,
    customerName: cur.customerName,
    address: cur.address,
    items: cur.items.map((i) => ({ productId: i.productId, variantId: i.variantId ?? null, name: i.name, variantTitle: i.variantTitle, qty: i.qty, unitPrice: i.unitPrice, piece: pieces.some((p) => p.productId === i.productId && p.variantId === (i.variantId ?? null)) })),
    deliveryFee: cur.deliveryFee,
    discount: cur.discount,
    total: cur.total,
    products: await catalogOf(ctx.db, { ids: [...new Set(cur.items.map((i) => i.productId))] }),
    /** a relaunched order refused again is only cancelled (one relaunch per customer's order) */
    canReorder: ro.of === null,
    reorderedFrom: ro.ofRef,
    /** « Annuler »'s locked rule: one call or a team note since the alert */
    called,
    confirmer: confirmer ? String(confirmer) : null,
  };
}

/** Products and their colours / sizes, to write what is in the parcel or change the new order. */
async function catalogOf(db: Db, f: { ids?: number[]; q?: string }) {
  const rows = f.ids
    ? await db.query('SELECT id, name, price FROM products WHERE id = ANY($1) AND NOT is_service ORDER BY name', [f.ids])
    : await db.query(`SELECT id, name, price FROM products WHERE active AND NOT is_service AND archived_at IS NULL AND name ILIKE '%' || $1 || '%' ORDER BY name LIMIT 20`, [String(f.q ?? '').replace(/[%_\\]/g, '')]);
  const ids = rows.map((r: any) => num(r.id));
  const vars = ids.length ? await db.query('SELECT id, product_id, title, price, active FROM product_variants WHERE product_id = ANY($1) ORDER BY id', [ids]) : [];
  return rows.map((p: any) => ({
    id: num(p.id),
    name: String(p.name),
    price: num(p.price),
    variants: vars.filter((v: any) => num(v.product_id) === num(p.id)).map((v: any) => ({ id: num(v.id), title: String(v.title ?? ''), price: v.price == null ? num(p.price) : num(v.price), active: !!v.active })),
  }));
}

/** Who Pilotix would name, before the agent sends (the window shows it; he may pick another team). */
async function reorderFault(ctx: Ctx, i: { id: number; reason: ReorderReason; real?: RealLine[]; badlyPacked?: boolean }) {
  const cur = await alertOf(ctx, i.id);
  const real = needsRealContent(i.reason) && i.real?.length ? await checkReal(ctx.db, i.real) : [];
  // the same pieces as the order (the window's first state): nothing said yet, no team proposed
  if (real.length && itemsKey(real.map((r) => r.line)) === itemsKey(await piecesOf(ctx.db, cur))) return { team: 'unknown' as FaultTeam };
  const ans = answersOf(i.reason, real, i.badlyPacked);
  // no answer yet (the real content not written): « à préciser »
  if ((i.reason === 'wrong_qty' && !real.length) || (i.reason === 'wrong_variant' && !ans.variant)) return { team: 'unknown' as FaultTeam };
  return { team: (await proposeFault(ctx.db, cur.id, FAULT_REASON[i.reason], ans)).team };
}

export async function reorder(ctx: Ctx, i: ReorderIn) {
  const me = ctx.session.profile.id;
  return withActionLock(ctx.db, `reorder:${i.id}`, me, '« Recommander » est déjà en cours pour ce colis', async () => {
    const cur = await alertOf(ctx, i.id);
    await notLockedByOther(ctx, i.id);
    // the locked rule of « Annuler » (the owner, 3 Dec 2026): a call or a team note since the alert, the server refuses before
    await callFirst(ctx.db, cur);
    const ro = await reorderOf(ctx.db, i.id);
    if (i.want && ro.of !== null) throw bad(`${cur.ref} est déjà une commande recommandée (depuis ${ro.ofRef ?? '—'}) : elle ne peut être recommandée qu’une fois — annulez-la seulement`);
    if (i.want && ro.again) throw bad(`${cur.ref} a déjà été recommandée (${ro.again.ref})`);
    if (i.want && !i.items?.length) throw bad('Ajoutez au moins un produit à la nouvelle commande');

    // what is really in the parcel
    const pieces = await piecesOf(ctx.db, cur);
    let real: { line: RealLine; title: string }[] = [];
    if (needsRealContent(i.reason)) {
      if (!i.real?.length) throw bad('Écrivez ce qu’il y a vraiment dans le colis');
      real = await checkReal(ctx.db, i.real);
      if (itemsKey(real.map((r) => r.line)) === itemsKey(pieces)) throw bad('Le vrai contenu est le même que la commande : choisissez « Autre raison », ou corrigez le contenu');
    }
    const damaged = (REORDER_NO_SWAP as readonly string[]).includes(i.reason);
    if (i.team && !(FAULT_TEAMS as readonly string[]).includes(i.team)) throw bad('Équipe inconnue');

    // all or nothing: a new order refused (a price, a product off) leaves the alert as it was
    const done = await ctx.db.tx(async (tx) => {
      const tctx: Ctx = { ...ctx, db: tx };
      // 1. the fault (written while the order still says what was sent: the rules compare with it)
      const fault = await saveFault(tx, me, cur.id, {
        moment: 'swap',
        reason: FAULT_REASON[i.reason],
        answers: answersOf(i.reason, real, i.badlyPacked),
        note: [`Recommander : ${REASON_FR[i.reason]}`, i.note].filter(Boolean).join(' — ').slice(0, 500),
        team: i.team,
      });

      // 2. the parcel's real content and the stock set right (once: the alert is cancelled just after)
      if (real.length || damaged) {
        const items = real.map((r) => r.line);
        await tx.query(
          `INSERT INTO parcel_contents (order_id, reason, items, damaged, created_by) VALUES ($1,$2,$3,$4,$5)
           ON CONFLICT (order_id) DO UPDATE SET reason = EXCLUDED.reason, items = EXCLUDED.items, damaged = EXCLUDED.damaged, created_by = EXCLUDED.created_by, created_at = now()`,
          [cur.id, i.reason, JSON.stringify(items), damaged, me],
        );
        if (real.length && cur.shippedAt && cur.warehouseId) {
          // what left the depot: the order's pieces were taken out when it left; the real ones did
          const delta = new Map<number, number>();
          for (const p of pieces) if (p.variantId !== null) delta.set(p.variantId, (delta.get(p.variantId) ?? 0) + p.qty);
          for (const r of items) if (r.variantId !== null) delta.set(r.variantId, (delta.get(r.variantId) ?? 0) - r.qty);
          // (catalog.ts reads orders.ts, which this module reads: loaded when used)
          const { moveStock } = await import('./catalog');
          for (const [variantId, d] of delta)
            await moveStock(tx, { variantId, warehouseId: cur.warehouseId, delta: d, reason: 'real_content', orderId: cur.id, userId: me, note: `Vrai contenu du colis ${cur.ref} (${REASON_FR[i.reason]})` });
        }
        const said = real.map((r) => `${r.line.qty} × ${r.title || 'sans couleur'}`).join(' + ');
        await addEvent(tx, cur.id, me, 'note', null, 'event', damaged ? 'Colis endommagé : pas de swap, il reviendra au stock cassé' : `Vrai contenu du colis : ${said}`.slice(0, 300), { realContent: items, damaged });
      }

      // 3. the old order cancelled at once (the customer said it on the call: as « Annuler »)
      await setFollow(tctx, FollowInput.parse({ ids: [cur.id], status: 'returning', note: [`Le client annule lui-même (suivi) — Recommander : ${REASON_FR[i.reason]}`, i.note].filter(Boolean).join(' — ').slice(0, 1000) }));

      // 4. the new order, straight to the depot, the confirming agent's
      let made: { id: number; ref: string; confStatus: string } | null = null;
      if (i.want) {
        const same = itemsKey(i.items!) === itemsKey(cur.items.map((x) => ({ productId: x.productId, variantId: x.variantId ?? null, qty: x.qty })));
        const noPay = fault.team === 'confirmation';
        const nowIso = new Date(ctx.now()).toISOString();
        // the old order's own prices for the same product and colour (what the customer agreed); a new one: the catalogue's
        const agreed = new Map(cur.items.map((x) => [`${x.productId}:${x.variantId ?? 0}`, x.unitPrice]));
        const o = await createOrder(
          tctx,
          {
            customerName: cur.customerName, phone: cur.phone, phone2: cur.phone2 ?? null, wilayaId: cur.wilayaId, commune: cur.commune, address: i.address ?? cur.address,
            isStopdesk: cur.isStopdesk, stopdeskId: cur.stopdeskId, companyId: cur.companyId, channel: cur.channel, source: cur.source,
            items: i.items!.map((l) => {
              const price = agreed.get(`${l.productId}:${l.variantId ?? 0}`);
              return { productId: l.productId, variantId: l.variantId, qty: l.qty, ...(price !== undefined ? { unitPrice: price } : {}) };
            }),
            deliveryFee: cur.deliveryFee,
            // changed pieces: the catalogue's prices, no old discount (the window shows the new total before)
            discount: same ? cur.discount : 0,
            customerNote: cur.customerNote, deliveryNote: cur.deliveryNote,
            internalNote: `Recommandée depuis ${cur.ref} (${REASON_FR[i.reason]})${i.note ? ` — ${i.note}` : ''}`.slice(0, 1000),
            confirm: false, isExchange: false,
          },
          tx,
          { came: 'copy', silent: true, replaces: cur.id, agreedPrices: true },
        );
        if (o.confStatus === 'to_check') {
          // held back by a check (blacklisted, another order of his waiting…): a person looks at it first
          await tx.query('UPDATE orders SET reorder_of = $2, no_conf_pay = $3, agent_id = COALESCE($4, agent_id), conf_agency_id = $5, follow_agency_id = $6 WHERE id = $1', [o.id, cur.id, noPay, cur.agentId, cur.confAgencyId ?? null, cur.followAgencyId ?? null]);
          made = { id: o.id, ref: o.ref, confStatus: 'to_check' };
        } else {
          const lc = await checkLines(tx, i.items!.map((l) => ({ productId: l.productId, variantId: l.variantId, qty: l.qty })), null);
          const conf = lc.some((l) => l.state === 'empty') ? 'no_stock' : 'confirmed';
          await tx.query(
            `UPDATE orders SET conf_status = $2, confirmed_at = $3::timestamptz, agent_id = COALESCE($4, agent_id, $5), assigned_at = COALESCE(assigned_at, $3::timestamptz),
               conf_agency_id = $6, follow_agency_id = $7, follow_status = CASE WHEN $2 = 'confirmed' THEN 'to_prepare' ELSE follow_status END,
               reorder_of = $8, no_conf_pay = $9, updated_at = now() WHERE id = $1`,
            [o.id, conf, nowIso, cur.agentId, me, cur.confAgencyId ?? null, cur.followAgencyId ?? null, cur.id, noPay],
          );
          await addEvent(tx, o.id, me, 'conf_status', o.confStatus, conf, `Recommandée depuis ${cur.ref} (${REASON_FR[i.reason]}) : envoyée au dépôt sans rappel${noPay ? ' — faute de la Confirmation, pas payée à la confirmation' : ''}`);
          if (conf === 'confirmed') await addEvent(tx, o.id, me, 'follow_status', null, 'to_prepare', `Recommandée depuis ${cur.ref}`);
          made = { id: o.id, ref: o.ref, confStatus: conf };
        }
        await addEvent(tx, cur.id, me, 'note', null, 'event', `Recommandée : nouvelle commande ${o.ref}`, { reorderedTo: o.id });
      }
      return { fault, made };
    });
    const { fault, made } = done;
    // sent to the depot confirmed: its agent's chef goes into its agent manager box now, as at any confirmation (the box
    // is the pay, the owner, 11 Dec 2026; ordermanagers.ts › boxAtLock — second-model review of 13 Dec 2026)
    if (made && made.confStatus !== 'to_check') await boxAtLock(ctx, [made.id], 'conf').catch((e) => console.error(`[agent manager] box of a reorder: ${(e as Error)?.message ?? e}`));
    ctx.emit({ type: 'orders' });
    return { cancelled: cur.ref, made, team: fault.team, swap: !damaged };
  });
}

export const reorderProcs = {
  /** Suivi › « Recommander »'s window: the parcel, its pieces, whether it can still be relaunched. */
  'suivi.reorderInfo': proc(['suivi'], z.object({ id }), (ctx, i) => reorderInfo(ctx, i.id)),
  /** Products to pick from (the real content of a wrong article, a product added to the new order). */
  'suivi.reorderCatalog': proc(['suivi'], z.object({ q: z.string().trim().min(2).max(60) }), (ctx, i) => catalogOf(ctx.db, { q: i.q })),
  /** The team Pilotix would name (the window shows it before sending). */
  'suivi.reorderFault': proc(['suivi'], z.object({ id, reason: reasonZ, real: z.array(Line).max(REORDER_LIMITS.linesMax).optional(), badlyPacked: z.boolean().optional() }), (ctx, i) => reorderFault(ctx, i)),
  /** « Recommander » (see the top). */
  'suivi.reorder': proc(['suivi'], ReorderIn, (ctx, i) => reorder(ctx, i)),
};
