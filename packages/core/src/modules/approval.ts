// Double vérification (the owner, 7 Dec 2026): « this agent [the buyer] only buys and enters the product, then the agent
// manager presses OK, j'accepte ». A purchase or a NEW product entered by someone without the right « Achats sans
// validation » (act:stock.direct) waits; someone with « Valider les achats » (act:stock.approve: agent managers, the
// seller, the administrator, and whoever is given it) accepts it — then the stock comes in (stock.ts › receivePurchase),
// the product may go on sale — or refuses it with a reason: it goes back to the one who entered it, who corrects it and
// sends it again. Nothing changes for the others: Dépôt keeps « direct » unless the administrator takes it away (the
// « Acheteur » role: Utilisateurs › Rôles, a role made from Dépôt without it).
import { type Role, SHOP_MANAGERS } from '@pilotix/shared';
import { z } from 'zod';
import { iso, num, numOrNull } from '../db';
import { bad, type Ctx, forbidden, notFound, proc } from '../rpc';
import { ringBell } from './bell';
import { can, personHas } from './rights';
import { receivePurchase } from './stock';
import { syncReadiness } from './readiness';

const id = z.number().int().positive();
const Reason = z.string().trim().min(2, 'Écrivez pourquoi (le saisisseur le lira)').max(300);
const me = (ctx: Ctx) => ctx.session.profile.id;
const da = (n: number) => `${Math.round(n).toLocaleString('fr-FR').replace(/ | /g, ' ')} DA`;

/** The people who may press « OK, j'accepte » (the administrators always may). */
async function approvers(ctx: Ctx): Promise<number[]> {
  const rows = await ctx.db.query('SELECT id, roles, agency_id FROM profiles WHERE active AND archived_at IS NULL AND agency_id IS NULL');
  const out: number[] = [];
  for (const r of rows as any[]) {
    const p = { id: num(r.id), roles: (r.roles ?? []) as Role[], agencyId: null, canManageUsers: false, canAssign: false, canAffect: false };
    if (p.id !== me(ctx) && (await personHas(ctx, p, 'act:stock.approve'))) out.push(p.id);
  }
  return out;
}

const WORDS = {
  purchase: { fr: ['Achat à valider', 'attend votre « OK, j’accepte »'], en: ['Purchase to approve', 'is waiting for your « OK »'], ar: ['شراء للتأكيد', 'ينتظر موافقتك'] },
  product: { fr: ['Nouveau produit à valider', 'attend votre « OK, j’accepte »'], en: ['New product to approve', 'is waiting for your « OK »'], ar: ['منتج جديد للتأكيد', 'ينتظر موافقتك'] },
} as const;

/** Tells the managers something waits for their OK (the bell, at the top of every page). */
export async function askApproval(ctx: Ctx, kind: 'purchase' | 'product', thingId: number) {
  try {
    const row =
      kind === 'purchase'
        ? (await ctx.db.query('SELECT ref AS name, total FROM purchases WHERE id = $1', [thingId]))[0]
        : (await ctx.db.query('SELECT name, 0 AS total FROM products WHERE id = $1', [thingId]))[0];
    if (!row) return;
    const who = ctx.session.profile.name ?? '';
    const people = await approvers(ctx);
    await ringBell(
      ctx,
      people,
      (lang, n) => {
        const w = WORDS[kind][lang] ?? WORDS[kind].fr;
        return {
          kind: 'depot',
          title: n > 1 ? `${w[0]} (${n})` : w[0],
          body: `${row.name}${kind === 'purchase' ? ` · ${da(num(row.total))}` : ''} — ${who} : ${w[1]}`,
          url: '#/produits/stock/valider',
          important: true,
        };
      },
      { tag: `approve-${kind}` },
    );
  } catch {
    // the bell is a help: the purchase is saved whatever happens to it
  }
}

/** The one who entered it hears the answer. */
async function tellAuthor(ctx: Ctx, author: number | null, ok: boolean, what: string, reason: string, url: string) {
  if (!author || author === me(ctx)) return;
  try {
    await ringBell(ctx, [author], (lang) => ({
      kind: 'depot',
      title: ok ? (lang === 'ar' ? 'تمت الموافقة' : lang === 'en' ? 'Approved' : 'Validé ✓') : lang === 'ar' ? 'مرفوض: صحّح وأعد الإرسال' : lang === 'en' ? 'Refused: correct and send again' : 'Refusé : à corriger',
      body: ok ? what : `${what} — ${reason}`,
      url,
      important: !ok,
    }));
  } catch {
    /* a help only */
  }
}

export const approvalProcs = {
  /** « À valider »: what waits for the OK (and, for the one who entered them, his own refused ones). */
  'approval.list': proc(['depot', 'agent_manager'], z.object({}), async (ctx) => {
    const purchases = await ctx.db.query(
      `SELECT pu.id, pu.ref, pu.total, pu.created_at, pu.created_by, pu.approval, pu.approval_note, pu.pending, s.name AS sname, wh.name AS wname, u.name AS uname,
         (SELECT COALESCE(sum(qty), 0) FROM purchase_lines l WHERE l.purchase_id = pu.id)::int AS pieces,
         (SELECT json_agg(json_build_object('label', p.name || CASE WHEN v.title <> '' THEN ' · ' || v.title ELSE '' END, 'qty', l.qty, 'unitCost', l.unit_cost, 'photo', p.photo) ORDER BY l.id)
            FROM purchase_lines l JOIN product_variants v ON v.id = l.variant_id JOIN products p ON p.id = v.product_id WHERE l.purchase_id = pu.id) AS lines
       FROM purchases pu LEFT JOIN suppliers s ON s.id = pu.supplier_id JOIN warehouses wh ON wh.id = pu.warehouse_id LEFT JOIN profiles u ON u.id = pu.created_by
       WHERE pu.approval IS NOT NULL ORDER BY pu.approval = 'pending' DESC, pu.created_at DESC LIMIT 200`,
    );
    const products = await ctx.db.query(
      `SELECT p.id, p.name, p.photo, p.price, p.cost, p.approval, p.approval_note, p.approval_from, u.name AS uname,
         (SELECT json_agg(json_build_object('title', v.title, 'price', v.price, 'cost', v.cost) ORDER BY v.id) FROM product_variants v WHERE v.product_id = p.id AND v.active) AS variants
       FROM products p LEFT JOIN profiles u ON u.id = p.approval_from
       WHERE p.approval IS NOT NULL AND p.archived_at IS NULL ORDER BY p.approval = 'pending' DESC, p.id DESC LIMIT 200`,
    );
    const canApprove = await can(ctx, 'act:stock.approve');
    return {
      canApprove,
      purchases: purchases.map((r: any) => ({
        id: num(r.id),
        ref: String(r.ref),
        total: num(r.total),
        pieces: num(r.pieces),
        at: iso(r.created_at),
        supplierName: (r.sname ?? null) as string | null,
        warehouseName: String(r.wname ?? ''),
        userName: (r.uname ?? null) as string | null,
        createdBy: numOrNull(r.created_by),
        approval: r.approval as 'pending' | 'refused',
        note: String(r.approval_note ?? ''),
        paidAtOk: num((typeof r.pending === 'string' ? JSON.parse(r.pending) : r.pending)?.paid ?? 0),
        // the purchase prices: shown here to the one who must check them, even when his role hides them elsewhere (the
        // owner, 8 Dec 2026: « prices only in À valider »); their names are not the purchase-price keys index.ts takes out
        lines: ((r.lines ?? []) as any[]).map((l) => ({ label: String(l.label), qty: num(l.qty), each: canApprove || num(r.created_by) === me(ctx) ? num(l.unitCost) : null, photo: (l.photo ?? null) as string | null })),
      })),
      products: products.map((r: any) => ({
        id: num(r.id),
        name: String(r.name),
        photo: (r.photo ?? null) as string | null,
        price: num(r.price),
        buyPrice: canApprove || numOrNull(r.approval_from) === me(ctx) ? num(r.cost) : null,
        userName: (r.uname ?? null) as string | null,
        createdBy: numOrNull(r.approval_from),
        approval: r.approval as 'pending' | 'refused',
        note: String(r.approval_note ?? ''),
        variants: ((r.variants ?? []) as any[]).filter((v) => v.title).map((v) => ({ title: String(v.title), price: numOrNull(v.price) })),
      })),
    };
  }),

  /** How many wait (the Stock page's banner, the menu's count). */
  'approval.count': proc(['depot', 'agent_manager'], z.object({}), async (ctx) => {
    const r = (await ctx.db.query(
      `SELECT (SELECT count(*) FROM purchases WHERE approval = 'pending')::int AS pu, (SELECT count(*) FROM products WHERE approval = 'pending' AND archived_at IS NULL)::int AS pr,
              (SELECT count(*) FROM purchases WHERE approval = 'refused' AND created_by = $1)::int AS mine_pu,
              (SELECT count(*) FROM products WHERE approval = 'refused' AND approval_from = $1 AND archived_at IS NULL)::int AS mine_pr`,
      [me(ctx)],
    ))[0];
    return { purchases: num(r.pu), products: num(r.pr), refusedMine: num(r.mine_pu) + num(r.mine_pr) };
  }),

  /** « OK, j'accepte » on a purchase: its stock comes in now. */
  'purchases.approve': proc([...SHOP_MANAGERS], z.object({ id, checked: z.literal(true) }), async (ctx, i) => {
    const author = await ctx.db.tx(async (tx) => {
      const r = (await tx.query('SELECT created_by FROM purchases WHERE id = $1', [i.id]))[0];
      if (!r) throw notFound('Achat introuvable');
      await receivePurchase(tx, ctx, i.id, ctx.session.profile.name ?? 'le manager');
      return numOrNull(r.created_by);
    });
    const ref = (await ctx.db.query('SELECT ref FROM purchases WHERE id = $1', [i.id]))[0]?.ref ?? '';
    await tellAuthor(ctx, author, true, `${ref} : le stock est entré`, '', `#/produits/achats/${i.id}`);
    ctx.emit({ type: 'stock' });
    return { ok: true };
  }),

  /** « Refuser »: back to the one who entered it, with the reason; nothing came in. */
  'purchases.refuse': proc([...SHOP_MANAGERS], z.object({ id, reason: Reason }), async (ctx, i) => {
    const r = (await ctx.db.query(
      `UPDATE purchases SET approval = 'refused', approval_note = $2, approval_by = $3, approval_at = now() WHERE id = $1 AND approval = 'pending' RETURNING ref, created_by`,
      [i.id, i.reason, me(ctx)],
    ))[0];
    if (!r) throw bad('Cet achat n’attend pas de validation');
    await tellAuthor(ctx, numOrNull(r.created_by), false, String(r.ref), i.reason, '#/produits/stock/valider');
    ctx.emit({ type: 'stock' });
    return { ok: true };
  }),

  /** A purchase still waiting (or refused) is dropped by the one who entered it, or by a manager. Nothing had come in. */
  'purchases.drop': proc(['depot', 'agent_manager'], z.object({ id }), async (ctx, i) => {
    await ctx.db.tx(async (tx) => {
      const r = (await tx.query('SELECT approval, created_by FROM purchases WHERE id = $1 FOR UPDATE', [i.id]))[0];
      if (!r) throw notFound('Achat introuvable');
      if (!r.approval) throw bad('Cet achat est validé : son stock est entré, il ne s’annule plus ici');
      if (numOrNull(r.created_by) !== me(ctx) && !(await can(ctx, 'act:stock.approve'))) throw forbidden('Seul celui qui a saisi cet achat (ou un manager) l’annule');
      await tx.query('DELETE FROM purchase_lines WHERE purchase_id = $1', [i.id]);
      await tx.query('DELETE FROM purchases WHERE id = $1', [i.id]);
    });
    ctx.emit({ type: 'stock' });
    return { ok: true };
  }),

  /** « OK, j'accepte » on a new product: it may go on sale (by itself once it is Ready: photo, prices, page, guide). */
  'catalog.approveProduct': proc([...SHOP_MANAGERS], z.object({ id, checked: z.literal(true) }), async (ctx, i) => {
    const r = (await ctx.db.query(
      `UPDATE products SET approval = NULL, approval_note = '', approval_by = $2, approval_at = now() WHERE id = $1 AND approval = 'pending' RETURNING name, approval_from`,
      [i.id, me(ctx)],
    ))[0];
    if (!r) throw bad('Ce produit n’attend pas de validation');
    await syncReadiness(ctx);
    await tellAuthor(ctx, numOrNull(r.approval_from), true, String(r.name), '', '#/produits/produits');
    ctx.emit({ type: 'stock' });
    return { ok: true };
  }),

  'catalog.refuseProduct': proc([...SHOP_MANAGERS], z.object({ id, reason: Reason }), async (ctx, i) => {
    const r = (await ctx.db.query(
      `UPDATE products SET approval = 'refused', approval_note = $2, approval_by = $3, approval_at = now() WHERE id = $1 AND approval = 'pending' RETURNING name, approval_from`,
      [i.id, i.reason, me(ctx)],
    ))[0];
    if (!r) throw bad('Ce produit n’attend pas de validation');
    await tellAuthor(ctx, numOrNull(r.approval_from), false, String(r.name), i.reason, '#/produits/stock/valider');
    ctx.emit({ type: 'stock' });
    return { ok: true };
  }),
};

