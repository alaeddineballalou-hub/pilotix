// Products & stock, beyond the catalog: the prices table (sale price, purchase price, maximum discount), inventories
// (a whole depot counted and validated in one go), low-stock alerts, transfers between depots (one or many products),
// suppliers, and purchases — stock that comes in at a purchase price, paid to the supplier now or later.
import { ADMIN_LIMITS, DEPOT_LIMITS, isShopOwner } from '@pilotix/shared';
import { Page } from '@pilotix/shared';
import { getSetting, setSetting } from '../settings';
import { z } from 'zod';
import { Db, iso, isoOrNull, num, numOrNull, Where } from '../db';
import { bad, Ctx, forbidden, notFound, proc } from '../rpc';
import { OnceKey, onceIn } from './once';
import { logProductChange, moveStock, stockRows, StockLine, transferBatches } from './catalog';
import { CaisseKey, checkCaisse } from './cash';
import { can } from './rights';
import { askApproval } from './approval';

const id = z.number().int().positive();
const money = z.number().int().min(0).max(100_000_000);
const qty = z.number().int().min(1).max(DEPOT_LIMITS.qtyMax);
const label = (name: string, title: string | null | undefined) => (title ? `${name} ${title}` : name);
const pad = (n: number) => String(n).padStart(4, '0');
const me = (ctx: Ctx) => ctx.session.profile.id;

async function activeDepot(db: Db, warehouseId: number) {
  const w = (await db.query('SELECT id, name, active FROM warehouses WHERE id = $1', [warehouseId]))[0];
  if (!w) throw notFound('Dépôt introuvable');
  if (!w.active) throw bad(`Le dépôt « ${w.name} » est désactivé`);
  return { id: num(w.id), name: w.name as string };
}

/** The variants of `ids` (each one once), with their product; refuses services, which have no stock. */
async function stockable(db: Db, ids: number[]) {
  if (new Set(ids).size !== ids.length) throw bad('Un produit est en double dans la liste');
  const rows = await db.query('SELECT v.id, v.title, p.id AS pid, p.name, COALESCE(v.cost, p.cost) AS cost, p.is_service FROM product_variants v JOIN products p ON p.id = v.product_id WHERE v.id = ANY($1)', [ids]);
  const by = new Map<number, { productId: number; label: string; cost: number }>();
  for (const r of rows) {
    if (r.is_service) throw bad(`« ${r.name} » est un service : il n’a pas de stock`);
    by.set(num(r.id), { productId: num(r.pid), label: label(r.name, r.title), cost: num(r.cost) });
  }
  if (by.size !== ids.length) throw notFound('Produit introuvable');
  return by;
}

/** Locks and reads the stock of these variants in one depot. */
async function lockedQty(db: Db, warehouseId: number, ids: number[]) {
  const rows = await db.query('SELECT variant_id, qty FROM stock WHERE warehouse_id = $1 AND variant_id = ANY($2) FOR UPDATE', [warehouseId, ids]);
  return new Map<number, number>(rows.map((r: any) => [num(r.variant_id), num(r.qty)]));
}

const nextId = async (db: Db, table: 'purchases' | 'inventories') => num((await db.query(`SELECT nextval(pg_get_serial_sequence('${table}', 'id')) AS id`))[0].id);

// ---------------------------------------------------------------- prices
export const PricesInput = z.object({
  items: z
    .array(
      z.object({
        /** the product */
        id,
        price: money,
        cost: money,
        /** maximum discount per piece: only the administrator changes it */
        maxDiscount: money.nullable().optional(),
        /** variants with their own sale price (null = the product's price) */
        variants: z.array(z.object({ id, price: money.nullable() })).max(200).default([]),
      }),
    )
    .min(1)
    .max(2000),
});

export async function setPrices(ctx: Ctx, i: z.infer<typeof PricesInput>) {
  const changed = await ctx.db.tx(async (tx) => {
    let n = 0;
    for (const it of i.items) {
      const cur = (await tx.query('SELECT id, price, cost, max_discount FROM products WHERE id = $1 FOR UPDATE', [it.id]))[0];
      if (!cur) throw notFound('Produit introuvable');
      const md = it.maxDiscount === undefined ? numOrNull(cur.max_discount) : it.maxDiscount;
      if (md !== numOrNull(cur.max_discount) && !ctx.session.isAdmin) throw forbidden('Seul l’administrateur modifie la remise maximale');
      if (num(cur.price) !== it.price || num(cur.cost) !== it.cost || md !== numOrNull(cur.max_discount)) {
        await tx.query('UPDATE products SET price = $2, cost = $3, max_discount = $4 WHERE id = $1', [it.id, it.price, it.cost, md]);
        await logProductChange(tx, it.id, ctx.session.profile.id, { price: cur.price, cost: cur.cost, max_discount: cur.max_discount }, { price: it.price, cost: it.cost, max_discount: md }, 'Prix');
        n++;
      }
      for (const v of it.variants) {
        const old = (await tx.query('SELECT price FROM product_variants WHERE id = $1 AND product_id = $2', [v.id, it.id]))[0];
        if (!old) throw bad('Variante d’un autre produit');
        if (numOrNull(old.price) !== v.price) {
          await tx.query('UPDATE product_variants SET price = $2 WHERE id = $1', [v.id, v.price]);
          n++;
        }
      }
    }
    return n;
  });
  ctx.emit({ type: 'stock' });
  return { changed };
}

// ---------------------------------------------------------------- inventory
export const InventoryInput = z.object({
  warehouseId: id,
  /** what was counted; products not in the list are left as they are */
  lines: z.array(z.object({ variantId: id, counted: z.number().int().min(0).max(DEPOT_LIMITS.qtyMax) })).min(1).max(5000),
  note: z.string().trim().max(DEPOT_LIMITS.moveNoteMax).default(''),
});

export interface InventoryResult {
  id: number;
  ref: string;
  counted: number;
  changed: number;
  found: number;
  missing: number;
  value: number;
}

export async function applyInventory(ctx: Ctx, i: z.infer<typeof InventoryInput>): Promise<InventoryResult> {
  const r = await ctx.db.tx(async (tx) => {
    const w = await activeDepot(tx, i.warehouseId);
    const ids = i.lines.map((l) => l.variantId);
    const vars = await stockable(tx, ids);
    const cur = await lockedQty(tx, w.id, ids);
    const invId = await nextId(tx, 'inventories');
    const ref = `INV-${pad(invId)}`;
    await tx.query('INSERT INTO inventories (id, ref, warehouse_id, counted, note, created_by) VALUES ($1,$2,$3,$4,$5,$6)', [invId, ref, w.id, ids.length, i.note, me(ctx)]);
    let changed = 0;
    let found = 0;
    let missing = 0;
    let value = 0;
    for (const l of i.lines) {
      const delta = l.counted - (cur.get(l.variantId) ?? 0);
      if (!delta) continue;
      changed++;
      if (delta > 0) found += delta;
      else missing -= delta;
      value += delta * vars.get(l.variantId)!.cost;
      await moveStock(tx, { variantId: l.variantId, warehouseId: w.id, delta, reason: 'count', userId: me(ctx), note: `Inventaire ${ref}${i.note ? ` — ${i.note}` : ''}`, inventoryId: invId });
    }
    await tx.query('UPDATE inventories SET changed = $2, found = $3, missing = $4, value = $5 WHERE id = $1', [invId, changed, found, missing, value]);
    return { id: invId, ref, counted: ids.length, changed, found, missing, value };
  });
  ctx.emit({ type: 'stock' });
  return r;
}

// ---------------------------------------------------------------- transfers
export const TransferManyInput = z.object({
  from: id,
  to: id,
  lines: z.array(z.object({ variantId: id, qty })).min(1).max(500),
  note: z.string().trim().max(DEPOT_LIMITS.moveNoteMax).default(''),
  /** S-12e: the form's one-use key — the same form sent again moves nothing more (once.ts) */
  once: OnceKey.optional(),
});

export async function transferMany(ctx: Ctx, i: z.infer<typeof TransferManyInput>) {
  if (i.from === i.to) throw bad('Choisissez un autre dépôt');
  const r = await ctx.db.tx(async (tx) => (await onceIn(tx, i.once, 'catalog.transferMany', me(ctx), async () => {
    const a = await activeDepot(tx, i.from);
    const b = await activeDepot(tx, i.to);
    const ids = i.lines.map((l) => l.variantId);
    const vars = await stockable(tx, ids);
    const have = await lockedQty(tx, a.id, ids);
    for (const l of i.lines) {
      const h = have.get(l.variantId) ?? 0;
      if (h < l.qty) throw bad(`Stock insuffisant à ${a.name} pour « ${vars.get(l.variantId)!.label} » (${h})`);
    }
    const note = i.note || `${a.name} → ${b.name}`;
    for (const l of i.lines) {
      await transferBatches(tx, l.variantId, a.id, b.id, l.qty);
      await moveStock(tx, { variantId: l.variantId, warehouseId: a.id, delta: -l.qty, reason: 'transfer_out', userId: me(ctx), note, lotsMoved: true });
      await moveStock(tx, { variantId: l.variantId, warehouseId: b.id, delta: l.qty, reason: 'transfer_in', userId: me(ctx), note });
    }
    return { lines: i.lines.length, pieces: i.lines.reduce((s, l) => s + l.qty, 0) };
  })).value);
  ctx.emit({ type: 'stock' });
  return r;
}

export interface TransferRow {
  id: number;
  at: string;
  label: string;
  sku: string;
  qty: number;
  fromName: string;
  toName: string;
  userName: string | null;
  note: string | null;
}

// ---------------------------------------------------------------- suppliers
export const SupplierInput = z.object({
  id: id.optional(),
  name: z.string().trim().min(1, 'Nom obligatoire').max(DEPOT_LIMITS.supplierNameMax),
  phone: z.string().trim().max(DEPOT_LIMITS.supplierPhoneMax).default(''),
  address: z.string().trim().max(DEPOT_LIMITS.supplierAddressMax).default(''),
  note: z.string().trim().max(DEPOT_LIMITS.supplierNoteMax).default(''),
  active: z.boolean().default(true),
});

export interface Supplier {
  id: number;
  name: string;
  phone: string;
  address: string;
  note: string;
  active: boolean;
  purchases: number;
  total: number;
  paid: number;
  due: number;
  lastAt: string | null;
}

async function listSuppliers(db: Db, all: boolean, ids?: number[]): Promise<Supplier[]> {
  const w = new Where();
  if (!all) w.add('s.active');
  if (ids) w.add('s.id = ANY(?)', ids);
  const rows = await db.query(
    `SELECT s.*, count(pu.id)::int AS n, COALESCE(sum(pu.total), 0)::bigint AS total, COALESCE(sum(pu.paid), 0)::bigint AS paid, max(pu.created_at) AS last
     FROM suppliers s LEFT JOIN purchases pu ON pu.supplier_id = s.id AND pu.approval IS NULL ${w.sql}
     GROUP BY s.id ORDER BY s.active DESC, lower(s.name), s.id`,
    w.params,
  );
  return rows.map((r: any) => ({
    id: num(r.id), name: r.name, phone: r.phone, address: r.address, note: r.note, active: !!r.active,
    purchases: num(r.n), total: num(r.total), paid: num(r.paid), due: num(r.total) - num(r.paid), lastAt: isoOrNull(r.last),
  }));
}

async function saveSupplier(ctx: Ctx, i: z.infer<typeof SupplierInput>): Promise<Supplier> {
  const sid = await ctx.db.tx(async (tx) => {
    const dup = (await tx.query('SELECT id FROM suppliers WHERE lower(name) = lower($1)', [i.name]))[0];
    if (dup && num(dup.id) !== i.id) throw bad(`Le fournisseur « ${i.name} » existe déjà`);
    if (i.id) {
      const r = await tx.query('UPDATE suppliers SET name=$2, phone=$3, address=$4, note=$5, active=$6 WHERE id=$1 RETURNING id', [i.id, i.name, i.phone, i.address, i.note, i.active]);
      if (!r[0]) throw notFound('Fournisseur introuvable');
      return i.id;
    }
    return num((await tx.query('INSERT INTO suppliers (name, phone, address, note, active) VALUES ($1,$2,$3,$4,$5) RETURNING id', [i.name, i.phone, i.address, i.note, i.active]))[0].id);
  });
  return (await listSuppliers(ctx.db, true, [sid]))[0];
}

// ---------------------------------------------------------------- purchases
export const PurchaseInput = z.object({
  supplierId: id.nullable(),
  warehouseId: id,
  lines: z
    .array(
      z.object({
        variantId: id,
        qty,
        unitCost: money,
        /** a product « a des lots » (Management › Stock on): its lot and expiry date */
        lot: z.string().trim().max(DEPOT_LIMITS.lotMax).optional(),
        expiresOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Date d’expiration invalide').optional(),
      }),
    )
    .min(1)
    .max(500),
  /** a purchase sent back by the manager (« Refuser »), corrected and sent again: the same purchase */
  resendOf: id.optional(),
  /** S-12e: the form's one-use key — the same form sent again makes no second purchase (once.ts) */
  once: OnceKey.optional(),
  /** paid to the supplier at once (DA) */
  paid: money.default(0),
  /** the caisse that money leaves (default: the owner's main caisse; an employee's own caisse) */
  caisse: CaisseKey.optional(),
  /** the products' purchase price becomes the price of this purchase */
  updateCost: z.boolean().default(true),
  note: z.string().trim().max(DEPOT_LIMITS.moveNoteMax).default(''),
  /** costs around the purchase (transport, customs…), paid apart from the supplier */
  extras: z.array(z.object({ label: z.string().trim().min(1).max(DEPOT_LIMITS.costLabelMax), amount: money })).max(10).default([]),
  /** how the costs go on the products: by value, by number of pieces, by weight — always chosen when there are costs */
  spread: z.enum(['value', 'qty', 'weight']).optional(),
});

/**
 * The costs spread on the lines: each line's share (DA, the shares add up to the costs exactly) and its landed unit
 * cost (purchase price + its share per piece). By weight needs every product's weight.
 */
export function spreadCosts(
  lines: { qty: number; unitCost: number; weightKg?: number | null; label?: string }[],
  extra: number,
  spread: 'value' | 'qty' | 'weight' | undefined,
): { share: number; landed: number }[] {
  if (extra <= 0) return lines.map((l) => ({ share: 0, landed: l.unitCost }));
  if (!spread) throw bad('Choisissez comment répartir les frais : par valeur, par quantité ou par poids');
  if (spread === 'weight') {
    const miss = lines.find((l) => !(Number(l.weightKg) > 0));
    if (miss) throw bad(`Poids manquant pour « ${miss.label ?? 'un produit'} » : ajoutez-le au produit, ou répartissez par valeur ou par quantité`);
  }
  const base = lines.map((l) => (spread === 'value' ? l.qty * l.unitCost : spread === 'qty' ? l.qty : l.qty * Number(l.weightKg)));
  const sum = base.reduce((a, b) => a + b, 0);
  if (sum <= 0) throw bad('Impossible de répartir par valeur : les prix sont à 0. Répartissez par quantité');
  // largest remainder: the shares add up to the costs, to the dinar
  const raw = base.map((b) => (extra * b) / sum);
  const share = raw.map(Math.floor);
  let rest = extra - share.reduce((a, b) => a + b, 0);
  for (const k of raw.map((x, k) => [x - Math.floor(x), k]).sort((a, b) => b[0] - a[0]).map((x) => x[1])) {
    if (rest <= 0) break;
    share[k]++;
    rest--;
  }
  return lines.map((l, k) => ({ share: share[k], landed: l.unitCost + Math.round(share[k] / l.qty) }));
}

export interface PurchaseRow {
  id: number;
  ref: string;
  at: string;
  supplierId: number | null;
  supplierName: string | null;
  warehouseId: number;
  warehouseName: string;
  lines: number;
  pieces: number;
  total: number;
  paid: number;
  due: number;
  paidAt: string | null;
  userName: string | null;
  note: string;
  /** null: received (its stock is in); waiting for the manager's OK; sent back with a reason */
  approval: 'pending' | 'refused' | null;
  approvalNote: string;
  createdBy: number | null;
  /** what will be paid to the supplier at the OK (a purchase still waiting) */
  pendingPaid: number;
}
export interface PurchaseLine {
  variantId: number;
  label: string;
  sku: string;
  qty: number;
  unitCost: number;
  amount: number;
  /** its share of the purchase's costs (DA), and what one piece really cost (null: no costs) */
  extraShare: number;
  landedCost: number | null;
}

const PURCHASE_SELECT = `SELECT pu.*, s.name AS sname, wh.name AS wname, u.name AS uname,
    (SELECT count(*) FROM purchase_lines l WHERE l.purchase_id = pu.id)::int AS nlines,
    (SELECT COALESCE(sum(qty), 0) FROM purchase_lines l WHERE l.purchase_id = pu.id)::int AS pieces
  FROM purchases pu LEFT JOIN suppliers s ON s.id = pu.supplier_id JOIN warehouses wh ON wh.id = pu.warehouse_id LEFT JOIN profiles u ON u.id = pu.created_by`;

const toPurchase = (r: any): PurchaseRow => ({
  id: num(r.id), ref: r.ref, at: iso(r.created_at), supplierId: numOrNull(r.supplier_id), supplierName: r.sname ?? null, warehouseId: num(r.warehouse_id), warehouseName: r.wname,
  lines: num(r.nlines), pieces: num(r.pieces), total: num(r.total), paid: num(r.paid), due: num(r.total) - num(r.paid), paidAt: isoOrNull(r.paid_at), userName: r.uname ?? null, note: r.note ?? '',
  approval: r.approval === 'pending' || r.approval === 'refused' ? r.approval : null, approvalNote: r.approval_note ?? '', createdBy: numOrNull(r.created_by),
  pendingPaid: num((typeof r.pending === 'string' ? JSON.parse(r.pending) : r.pending)?.paid ?? 0),
});

export async function getPurchase(db: Db, pid: number): Promise<PurchaseRow & { lineItems: PurchaseLine[]; extras: { label: string; amount: number }[]; extraTotal: number; spread: 'value' | 'qty' | 'weight' | null }> {
  const r = (await db.query(`${PURCHASE_SELECT} WHERE pu.id = $1`, [pid]))[0];
  if (!r) throw notFound('Achat introuvable');
  const lines = await db.query(
    `SELECT l.*, p.name, v.title, v.sku FROM purchase_lines l JOIN product_variants v ON v.id = l.variant_id JOIN products p ON p.id = v.product_id WHERE l.purchase_id = $1 ORDER BY l.id`,
    [pid],
  );
  return {
    ...toPurchase(r),
    lineItems: lines.map((l: any) => ({ variantId: num(l.variant_id), label: label(l.name, l.title), sku: l.sku, qty: num(l.qty), unitCost: num(l.unit_cost), amount: num(l.qty) * num(l.unit_cost), extraShare: num(l.extra_share), landedCost: numOrNull(l.landed_cost) })),
    extras: (Array.isArray(r.extras) ? r.extras : []).map((x: any) => ({ label: String(x.label), amount: num(x.amount) })),
    extraTotal: num(r.extra_total),
    spread: (r.spread ?? null) as 'value' | 'qty' | 'weight' | null,
  };
}

export async function createPurchase(ctx: Ctx, i: z.infer<typeof PurchaseInput>) {
  // Double vérification (7 Dec 2026): without « Achats sans validation », the purchase waits for a manager's OK — its
  // lines are written, nothing comes in (no stock, no money, no new price) until then (receivePurchase)
  const direct = await can(ctx, 'act:stock.direct');
  const made = await ctx.db.tx(async (tx) => onceIn(tx, i.once, 'purchases.create', me(ctx), async () => {
    const w = await activeDepot(tx, i.warehouseId);
    if (i.supplierId) {
      const s = (await tx.query('SELECT name, active FROM suppliers WHERE id = $1', [i.supplierId]))[0];
      if (!s) throw notFound('Fournisseur introuvable');
      if (!s.active) throw bad(`Le fournisseur « ${s.name} » est archivé`);
    }
    await stockable(tx, i.lines.map((l) => l.variantId));
    const total = i.lines.reduce((s, l) => s + l.qty * l.unitCost, 0);
    const extras = i.extras.filter((x) => x.amount > 0);
    const extraTotal = extras.reduce((s, x) => s + x.amount, 0);
    if (extraTotal > 2_000_000_000) throw bad('Frais trop grands');
    const info = extraTotal > 0 && i.spread === 'weight'
      ? new Map((await tx.query(`SELECT v.id, COALESCE(v.weight_kg, p.weight_kg) AS w, p.name, v.title FROM product_variants v JOIN products p ON p.id = v.product_id WHERE v.id = ANY($1)`, [i.lines.map((l) => l.variantId)]))
          .map((r: any) => [num(r.id), { w: r.w === null ? null : Number(r.w), label: label(r.name, r.title) }]))
      : new Map<number, { w: number | null; label: string }>();
    // products with lots (Management › Stock on): each line says its expiry date
    const lotsOn = (await getSetting(tx, 'stockBatches')).on;
    const withLots = lotsOn
      ? new Map((await tx.query(`SELECT v.id, p.name, v.title FROM product_variants v JOIN products p ON p.id = v.product_id WHERE v.id = ANY($1) AND p.has_batches`, [i.lines.map((l) => l.variantId)])).map((r: any) => [num(r.id), label(r.name, r.title)]))
      : new Map<number, string>();
    for (const l of i.lines) if (withLots.has(l.variantId) && !l.expiresOn) throw bad(`Date d’expiration obligatoire pour « ${withLots.get(l.variantId)} » (produit avec lots)`);
    const landed = spreadCosts(i.lines.map((l) => ({ qty: l.qty, unitCost: l.unitCost, weightKg: info.get(l.variantId)?.w ?? null, label: info.get(l.variantId)?.label })), extraTotal, i.spread);
    if (total > 2_000_000_000) throw bad('Montant trop grand');
    if (i.paid > total) throw bad('Le montant payé dépasse le total de l’achat');
    // the caisse the money will leave: checked now (the buyer's own caisse when it is not the owner)
    const caisse = i.paid > 0 ? supplierCaisse(ctx, i.caisse) : null;
    if (caisse) await checkCaisse(tx, caisse);
    const pending = { paid: i.paid, caisse, updateCost: i.updateCost, lots: i.lines.filter((l) => withLots.has(l.variantId)).map((l) => ({ variantId: l.variantId, lot: l.lot ?? '', expiresOn: l.expiresOn ?? null })) };
    let pid: number;
    if (i.resendOf) {
      // a purchase sent back (« Refuser »), corrected: the same purchase, waiting again
      const old = (await tx.query('SELECT id, approval, created_by FROM purchases WHERE id = $1 FOR UPDATE', [i.resendOf]))[0];
      if (!old) throw notFound('Achat introuvable');
      if (old.approval !== 'refused' && old.approval !== 'pending') throw bad('Cet achat est déjà validé : il ne se renvoie plus');
      if (num(old.created_by) !== me(ctx) && !(await can(ctx, 'act:stock.approve'))) throw forbidden('Seul celui qui a saisi cet achat (ou un manager) le corrige');
      pid = i.resendOf;
      await tx.query('DELETE FROM purchase_lines WHERE purchase_id = $1', [pid]);
      await tx.query(
        `UPDATE purchases SET supplier_id=$2, warehouse_id=$3, total=$4, paid=0, paid_at=NULL, note=$5, extras=$6, extra_total=$7, spread=$8,
           approval='pending', approval_note='', approval_by=NULL, approval_at=NULL, pending=$9 WHERE id=$1`,
        [pid, i.supplierId, w.id, total, i.note, JSON.stringify(extras), extraTotal, extraTotal > 0 ? i.spread : null, JSON.stringify(pending)],
      );
    } else {
      pid = await nextId(tx, 'purchases');
      await tx.query('INSERT INTO purchases (id, ref, supplier_id, warehouse_id, total, paid, paid_at, note, created_by, extras, extra_total, spread, approval, pending) VALUES ($1,$2,$3,$4,$5,0,NULL,$6,$7,$8,$9,$10,$11,$12)', [
        pid, `ACH-${pad(pid)}`, i.supplierId, w.id, total, i.note, me(ctx), JSON.stringify(extras), extraTotal, extraTotal > 0 ? i.spread : null, 'pending', JSON.stringify(pending),
      ]);
    }
    for (const [k, l] of i.lines.entries())
      await tx.query('INSERT INTO purchase_lines (purchase_id, variant_id, qty, unit_cost, extra_share, landed_cost) VALUES ($1,$2,$3,$4,$5,$6)', [pid, l.variantId, l.qty, l.unitCost, landed[k].share, extraTotal > 0 ? landed[k].landed : null]);
    if (direct) await receivePurchase(tx, ctx, pid, null);
    return pid;
  }));
  const pid = made.value;
  // the same form again: the purchase already made (and already sent to the manager)
  if (!direct && !made.replay) await askApproval(ctx, 'purchase', pid);
  ctx.emit({ type: 'stock' });
  return getPurchase(ctx.db, pid);
}

/**
 * A purchase comes in: its pieces in the depot (at what they really cost), its lots, the money paid to the supplier out
 * of its caisse, the products' new purchase price. Right away for someone who may (« Achats sans validation »), at the
 * manager's « OK, j'accepte » for the others (`approver`: his name, written on the stock's moves).
 */
export async function receivePurchase(tx: Db, ctx: Ctx, pid: number, approver: string | null) {
  const r = (await tx.query('SELECT pu.*, s.name AS supplier FROM purchases pu LEFT JOIN suppliers s ON s.id = pu.supplier_id WHERE pu.id = $1 FOR UPDATE OF pu', [pid]))[0];
  if (!r) throw notFound('Achat introuvable');
  if (r.approval !== 'pending') throw bad(r.approval === 'refused' ? 'Cet achat a été refusé : il attend d’être corrigé' : 'Cet achat est déjà validé');
  const ref = String(r.ref);
  const supplier: string | null = r.supplier ?? null;
  const w = await activeDepot(tx, num(r.warehouse_id));
  const lines = await tx.query('SELECT variant_id, qty, unit_cost, landed_cost FROM purchase_lines WHERE purchase_id = $1 ORDER BY id', [pid]);
  await stockable(tx, lines.map((l: any) => num(l.variant_id)));
  const pend = (typeof r.pending === 'string' ? JSON.parse(r.pending) : r.pending) ?? {};
  const lots = new Map<number, { lot: string; expiresOn: string | null }>((pend.lots ?? []).map((x: any) => [num(x.variantId), { lot: String(x.lot ?? ''), expiresOn: x.expiresOn ?? null }]));
  const lotsOn = (await getSetting(tx, 'stockBatches')).on;
  const withLots = lotsOn
    ? new Map((await tx.query(`SELECT v.id, p.name, v.title FROM product_variants v JOIN products p ON p.id = v.product_id WHERE v.id = ANY($1) AND p.has_batches`, [lines.map((l: any) => num(l.variant_id))])).map((x: any) => [num(x.id), label(x.name, x.title)]))
    : new Map<number, string>();
  const ls = lines.map((l: any) => ({ variantId: num(l.variant_id), qty: num(l.qty), unitCost: numOrNull(l.landed_cost) ?? num(l.unit_cost) }));
  for (const l of ls) {
    // the stock comes in at what it really cost: its price plus its share of the costs
    await moveStock(tx, { variantId: l.variantId, warehouseId: w.id, delta: l.qty, reason: 'purchase', userId: me(ctx), note: `Achat ${ref}${supplier ? ` — ${supplier}` : ''}${approver ? ` · validé par ${approver}` : ''}`, purchaseId: pid, unitCost: l.unitCost });
    if (withLots.has(l.variantId)) {
      const lot = lots.get(l.variantId);
      if (!lot?.expiresOn) throw bad(`Date d’expiration obligatoire pour « ${withLots.get(l.variantId)} » (produit avec lots)`);
      await tx.query('INSERT INTO stock_batches (variant_id, warehouse_id, lot, expires_on, qty, received, purchase_id) VALUES ($1,$2,$3,$4,$5,$5,$6)', [
        l.variantId, w.id, lot.lot || ref, lot.expiresOn, l.qty, pid,
      ]);
    }
  }
  const paid = Math.max(0, num(pend.paid ?? 0));
  if (paid > 0 && pend.caisse) {
    await checkCaisse(tx, String(pend.caisse));
    await supplierCash(tx, String(pend.caisse), paid, ref, supplier, numOrNull(r.created_by) ?? me(ctx));
  }
  if (pend.updateCost) {
    const i = { lines: ls };
    const landed = ls.map((l: { unitCost: number }) => ({ landed: l.unitCost }));
      // Show the last purchase cost per variant; all historic receipt costs
      // remain unchanged on purchase_lines and stock_movements.
      for (const [k, l0] of i.lines.entries()) {
        const line = { ...l0, unitCost: landed[k].landed };
        const row = (await tx.query(
          'SELECT v.title, p.id AS product_id, p.cost AS product_cost FROM product_variants v JOIN products p ON p.id = v.product_id WHERE v.id=$1 FOR UPDATE OF v',
          [line.variantId],
        ))[0];
        await tx.query('UPDATE product_variants SET cost=$2 WHERE id=$1', [line.variantId, line.unitCost]);
        // Maintain legacy product-level cost only for a plain (non-named) variant.
        if (!row.title && num(row.product_cost) !== line.unitCost) {
          await tx.query('UPDATE products SET cost=$2 WHERE id=$1', [row.product_id, line.unitCost]);
          await logProductChange(tx, num(row.product_id), me(ctx),
            { cost: row.product_cost }, { cost: line.unitCost }, `Achat ${ref}`);
        }
      }
  }
  const at = new Date(ctx.now()).toISOString();
  await tx.query('UPDATE purchases SET approval = NULL, pending = NULL, paid = $2, paid_at = $3, approval_by = $4, approval_at = $5 WHERE id = $1', [
    pid, paid, paid > 0 ? at : null, approver ? me(ctx) : null, approver ? at : null,
  ]);
}

// ---------------------------------------------------------------- procedures
/** Which caisse pays a supplier: the owner / an admin choose (main by default); an employee pays from his own caisse. */
function supplierCaisse(ctx: Ctx, asked: string | undefined): string {
  const owner = isShopOwner(ctx.session);
  const own = `u${ctx.session.profile.id}`;
  const k = asked ?? (owner ? 'main' : own);
  if (!owner && k !== own) throw forbidden('Vous ne pouvez payer un fournisseur qu’avec votre caisse');
  return k;
}

/** Money paid to (or taken back from) a supplier leaves (or comes back to) a caisse, so balances stay true. */
async function supplierCash(db: Db, caisse: string, delta: number, ref: string, supplier: string | null, userId: number) {
  if (!delta) return;
  await db.query(`INSERT INTO cash_moves (caisse, amount, kind, category, note, created_by) VALUES ($1,$2,$3,$4,$5,$6)`, [
    caisse, -delta, delta > 0 ? 'expense' : 'income', delta > 0 ? 'supplier' : null, `Fournisseur${supplier ? ` ${supplier}` : ''} — ${ref}`, userId,
  ]);
}

export const ForecastInput = z.object({
  warehouseId: id.optional(),
  /** the days of sales the speed is measured on */
  window: z.number().int().min(7).max(180).default(30),
  /** days between ordering and the stock arriving */
  lead: z.number().int().min(0).max(180).default(15),
  /** days of sales the purchase should cover once it arrives */
  cover: z.number().int().min(1).max(365).default(30),
});

export interface ForecastRow {
  variantId: number;
  productId: number;
  productName: string;
  variantTitle: string;
  sku: string;
  cost: number | null;
  available: number;
  sold: number;
  perDay: number;
  /** null: it does not sell any more */
  daysLeft: number | null;
  runOutAt: string | null;
  toOrder: number;
  status: 'now' | 'soon' | 'ok';
  lastPurchase: { unitCost: number; at: string; ref: string; supplierId: number | null; supplierName: string | null } | null;
}

export async function forecast(ctx: Ctx, i: z.infer<typeof ForecastInput>): Promise<{ rows: ForecastRow[]; idle: number; warehouseId: number | null }> {
  const now = ctx.now();
  const stock = (await stockRows(ctx.db, { missingOnly: false, withHidden: false, warehouseId: i.warehouseId })).filter((r) => r.productActive && r.variantActive);
  // one line per variant: every depot together, or the depot chosen
  const V = new Map<number, { r: StockLine; available: number }>();
  for (const r of stock) {
    const v = V.get(r.variantId);
    if (v) v.available += r.available;
    else V.set(r.variantId, { r, available: r.available });
  }
  const vids = [...V.keys()];
  const since = new Date(now - i.window * 86_400_000).toISOString();
  const sold = vids.length
    ? await ctx.db.query(
        `SELECT i.variant_id, sum(i.qty)::int AS n
         FROM order_items i JOIN orders o ON o.id = i.order_id
         WHERE i.variant_id = ANY($1) AND o.shipped_at >= $2
           AND ($3::bigint IS NULL OR COALESCE(o.warehouse_id, (SELECT id FROM warehouses WHERE active ORDER BY is_default DESC, id LIMIT 1)) = $3)
         GROUP BY 1`,
        [vids, since, i.warehouseId ?? null],
      )
    : [];
  const S = new Map(sold.map((r: any) => [num(r.variant_id), num(r.n)]));
  const selling = vids.filter((v) => (S.get(v) ?? 0) > 0);
  const last = selling.length
    ? await ctx.db.query(
        `SELECT DISTINCT ON (l.variant_id) l.variant_id, l.unit_cost, pu.created_at, pu.ref, s.id AS sid, s.name AS sname
         FROM purchase_lines l JOIN purchases pu ON pu.id = l.purchase_id AND pu.approval IS NULL LEFT JOIN suppliers s ON s.id = pu.supplier_id
         WHERE l.variant_id = ANY($1) ORDER BY l.variant_id, pu.created_at DESC, l.id DESC`,
        [selling],
      )
    : [];
  const L = new Map(last.map((r: any) => [num(r.variant_id), { unitCost: num(r.unit_cost), at: iso(r.created_at), ref: r.ref as string, supplierId: numOrNull(r.sid), supplierName: (r.sname ?? null) as string | null }]));
  const rows = selling.map((vid): ForecastRow => {
    const { r, available } = V.get(vid)!;
    const n = S.get(vid)!;
    const perDay = n / i.window;
    const left = Math.max(0, available);
    const daysLeft = Math.floor(left / perDay);
    return {
      variantId: vid,
      productId: r.productId,
      productName: r.productName,
      variantTitle: r.variantTitle,
      sku: r.sku,
      cost: r.cost ?? null,
      available,
      sold: n,
      perDay: Math.round(perDay * 100) / 100,
      daysLeft,
      runOutAt: new Date(now + daysLeft * 86_400_000).toISOString(),
      toOrder: Math.max(0, Math.ceil(perDay * (i.lead + i.cover)) - left),
      status: daysLeft <= i.lead ? 'now' : daysLeft <= i.lead + 14 ? 'soon' : 'ok',
      lastPurchase: L.get(vid) ?? null,
    };
  });
  rows.sort((a, b) => (a.daysLeft ?? 1e9) - (b.daysLeft ?? 1e9) || b.perDay - a.perDay);
  return { rows, idle: vids.length - selling.length, warehouseId: i.warehouseId ?? null };
}

export interface BatchRow {
  id: number;
  variantId: number;
  productName: string;
  variantTitle: string;
  sku: string;
  warehouseId: number;
  warehouseName: string;
  lot: string;
  expiresOn: string | null;
  qty: number;
  received: number;
  /** days until its date (negative: past) */
  daysLeft: number | null;
  status: 'expired' | 'soon' | 'ok';
  /** the lot to send first for this product in this depot */
  first: boolean;
  purchaseRef: string | null;
}

export async function batchList(ctx: Ctx, i: { warehouseId?: number; filter: 'all' | 'expired' | 'soon' }): Promise<{ on: boolean; warnDays: number; rows: BatchRow[] }> {
  const cfg = await getSetting(ctx.db, 'stockBatches');
  const rows = await ctx.db.query(
    `SELECT b.*, p.name, v.title, v.sku, w.name AS wname, pu.ref,
       (b.expires_on - (now() AT TIME ZONE 'Africa/Algiers')::date) AS days
     FROM stock_batches b JOIN product_variants v ON v.id = b.variant_id JOIN products p ON p.id = v.product_id
     JOIN warehouses w ON w.id = b.warehouse_id LEFT JOIN purchases pu ON pu.id = b.purchase_id
     WHERE b.qty > 0 AND ($1::bigint IS NULL OR b.warehouse_id = $1)
     ORDER BY b.expires_on ASC NULLS LAST, b.created_at, b.id`,
    [i.warehouseId ?? null],
  );
  const seen = new Set<string>();
  const out = rows.map((r: any): BatchRow => {
    const days = r.days === null ? null : num(r.days);
    const key = `${r.variant_id}:${r.warehouse_id}`;
    const first = !seen.has(key);
    seen.add(key);
    return {
      id: num(r.id), variantId: num(r.variant_id), productName: r.name, variantTitle: r.title ?? '', sku: r.sku ?? '',
      warehouseId: num(r.warehouse_id), warehouseName: r.wname, lot: r.lot, expiresOn: r.expires_on ? String(r.expires_on instanceof Date ? r.expires_on.toISOString().slice(0, 10) : r.expires_on).slice(0, 10) : null,
      qty: num(r.qty), received: num(r.received), daysLeft: days,
      status: days !== null && days < 0 ? 'expired' : days !== null && days <= cfg.warnDays ? 'soon' : 'ok',
      first, purchaseRef: r.ref ?? null,
    };
  });
  return { on: cfg.on, warnDays: cfg.warnDays, rows: i.filter === 'all' ? out : out.filter((r) => r.status === (i.filter === 'expired' ? 'expired' : 'soon')) };
}

async function recipeOf(db: Db, productId: number) {
  return (
    await db.query(
      `SELECT r.part_variant_id, r.qty, p.name, v.title, v.sku, COALESCE(v.cost, p.cost) AS cost
       FROM product_recipes r JOIN product_variants v ON v.id = r.part_variant_id JOIN products p ON p.id = v.product_id
       WHERE r.product_id = $1 ORDER BY p.name, v.title`,
      [productId],
    )
  ).map((r: any) => ({ variantId: num(r.part_variant_id), qty: num(r.qty), label: label(r.name, r.title), sku: r.sku ?? '', cost: num(r.cost) }));
}

export async function makingList(ctx: Ctx, warehouseId?: number) {
  const wid = warehouseId ?? num((await ctx.db.query('SELECT id FROM warehouses WHERE active ORDER BY is_default DESC, id LIMIT 1'))[0]?.id);
  const prods = await ctx.db.query(
    `SELECT DISTINCT p.id, p.name FROM product_recipes r JOIN products p ON p.id = r.product_id WHERE p.active ORDER BY p.name`,
  );
  const stock = new Map<number, number>();
  for (const r of await stockRows(ctx.db, { missingOnly: false, withHidden: true, warehouseId: wid })) stock.set(r.variantId, (stock.get(r.variantId) ?? 0) + r.available);
  const recipes = [];
  for (const p of prods) {
    const parts = (await recipeOf(ctx.db, num(p.id))).map((x) => ({ ...x, inStock: stock.get(x.variantId) ?? 0 }));
    const variants = (await ctx.db.query('SELECT id, title FROM product_variants WHERE product_id = $1 AND active ORDER BY id', [p.id])).map((v: any) => ({ id: num(v.id), title: v.title ?? '' }));
    recipes.push({
      productId: num(p.id),
      name: p.name as string,
      variants,
      parts,
      unitCost: parts.reduce((s, x) => s + x.qty * x.cost, 0),
      /** how many the parts in stock allow */
      canMake: parts.length ? Math.max(0, Math.min(...parts.map((x) => Math.floor(Math.max(0, x.inStock) / x.qty)))) : 0,
    });
  }
  const last = (await ctx.db.query(
    `SELECT m.*, p.name, v.title, w.name AS wname, u.name AS uname FROM productions m JOIN product_variants v ON v.id = m.variant_id
     JOIN products p ON p.id = v.product_id JOIN warehouses w ON w.id = m.warehouse_id LEFT JOIN profiles u ON u.id = m.created_by
     ORDER BY m.id DESC LIMIT 30`,
  )).map((m: any) => ({ id: num(m.id), ref: m.ref as string, label: label(m.name, m.title), warehouseName: m.wname as string, qty: num(m.qty), unitCost: num(m.unit_cost), at: iso(m.created_at), by: (m.uname ?? null) as string | null }));
  return { warehouseId: wid, recipes, last };
}

export async function makeProduct(ctx: Ctx, i: { variantId: number; warehouseId: number; qty: number; note: string; once?: string }) {
  if (!(await getSetting(ctx.db, 'stockMaking')).on) throw bad('La fabrication est désactivée (Management › Stock)');
  const out = await ctx.db.tx(async (tx) => (await onceIn(tx, i.once, 'making.make', me(ctx), async () => {
    const w = await activeDepot(tx, i.warehouseId);
    const v = (await tx.query('SELECT v.id, v.product_id, v.title, p.name FROM product_variants v JOIN products p ON p.id = v.product_id WHERE v.id = $1 AND v.active AND p.active AND NOT p.is_service', [i.variantId]))[0];
    if (!v) throw notFound('Produit introuvable');
    const parts = await recipeOf(tx, num(v.product_id));
    if (!parts.length) throw bad(`« ${label(v.name, v.title)} » n’a pas de recette`);
    // every part must be there, in this depot
    // the parts not promised to orders (stock − reserved), as « Fabrication » counts them
    await tx.query('SELECT 1 FROM stock WHERE warehouse_id = $1 AND variant_id = ANY($2) FOR UPDATE', [w.id, parts.map((x) => x.variantId)]);
    const have = new Map<number, number>();
    for (const r of await stockRows(tx, { missingOnly: false, withHidden: true, warehouseId: w.id })) if (parts.some((x) => x.variantId === r.variantId)) have.set(r.variantId, Math.max(0, r.available));
    const short = parts.find((x) => (have.get(x.variantId) ?? 0) < x.qty * i.qty);
    if (short) throw bad(`Pas assez de « ${short.label} » dans ${w.name} : il en faut ${short.qty * i.qty}, il y en a ${have.get(short.variantId) ?? 0}`);
    const id2 = num((await tx.query("SELECT nextval(pg_get_serial_sequence('productions','id')) AS n"))[0].n);
    const ref = `FAB-${pad(id2)}`;
    const unitCost = parts.reduce((s, x) => s + x.qty * x.cost, 0);
    const note = `Fabrication ${ref}${i.note ? ` — ${i.note}` : ''}`;
    for (const x of parts) await moveStock(tx, { variantId: x.variantId, warehouseId: w.id, delta: -x.qty * i.qty, reason: 'production_out', userId: me(ctx), note, unitCost: x.cost });
    await moveStock(tx, { variantId: i.variantId, warehouseId: w.id, delta: i.qty, reason: 'production_in', userId: me(ctx), note, unitCost });
    await tx.query('UPDATE product_variants SET cost = $2 WHERE id = $1', [i.variantId, unitCost]);
    await tx.query('INSERT INTO productions (id, ref, variant_id, warehouse_id, qty, unit_cost, parts, note, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)', [
      id2, ref, i.variantId, w.id, i.qty, unitCost, JSON.stringify(parts.map((x) => ({ variantId: x.variantId, qty: x.qty * i.qty, cost: x.cost }))), i.note, me(ctx),
    ]);
    return { ref, qty: i.qty, unitCost, label: label(v.name, v.title), warehouseName: w.name as string };
  })).value);
  ctx.emit({ type: 'stock' });
  return out;
}

export const stockProcs = {
  /** "Prix": sale price, purchase price and maximum discount of many products at once. */
  'catalog.setPrices': proc(['depot'], PricesInput, (ctx, i) => setPrices(ctx, i)),

  /** "Inventaire": the counted quantities of a depot, validated in one go. */
  'catalog.inventory': proc(['depot'], InventoryInput, (ctx, i) => applyInventory(ctx, i)),

  'catalog.inventories': proc(['depot'], z.object({ limit: z.number().int().min(1).max(100).default(20) }), async (ctx, i) => {
    const rows = await ctx.db.query(
      `SELECT inv.*, wh.name AS wname, u.name AS uname FROM inventories inv JOIN warehouses wh ON wh.id = inv.warehouse_id LEFT JOIN profiles u ON u.id = inv.created_by
       ORDER BY inv.created_at DESC, inv.id DESC LIMIT ${Number(i.limit)}`,
    );
    return rows.map((r: any) => ({
      id: num(r.id), ref: r.ref as string, at: iso(r.created_at), warehouseName: r.wname as string, counted: num(r.counted), changed: num(r.changed),
      found: num(r.found), missing: num(r.missing), value: num(r.value), note: r.note as string, userName: (r.uname ?? null) as string | null,
    }));
  }),

  /** "Alertes": products out of stock or under their alert level, with what sold in 30 days, the last purchase, and how
   *  many to buy (30 days of sales plus the alert level, less what is left). */
  'catalog.alerts': proc(['depot'], z.object({ warehouseId: id.optional() }), async (ctx, i) => {
    const rows = (await stockRows(ctx.db, { missingOnly: true, withHidden: false, warehouseId: i.warehouseId })).filter((r) => r.productActive && r.variantActive);
    const vids = [...new Set(rows.map((r) => r.variantId))];
    const since = new Date(ctx.now() - 30 * 86_400_000).toISOString();
    // sold = shipped to customers in the last 30 days (an order leaves its depot, the default one when it has none)
    const sold = vids.length
      ? await ctx.db.query(
          `SELECT i.variant_id, COALESCE(o.warehouse_id, (SELECT id FROM warehouses WHERE active ORDER BY is_default DESC, id LIMIT 1)) AS warehouse_id, sum(i.qty)::int AS n
           FROM order_items i JOIN orders o ON o.id = i.order_id
           WHERE i.variant_id = ANY($1) AND o.shipped_at >= $2 GROUP BY 1, 2`,
          [vids, since],
        )
      : [];
    const last = vids.length
      ? await ctx.db.query(
          `SELECT DISTINCT ON (l.variant_id) l.variant_id, l.unit_cost, pu.created_at, pu.ref, s.id AS sid, s.name AS sname
           FROM purchase_lines l JOIN purchases pu ON pu.id = l.purchase_id AND pu.approval IS NULL LEFT JOIN suppliers s ON s.id = pu.supplier_id
           WHERE l.variant_id = ANY($1) ORDER BY l.variant_id, pu.created_at DESC, l.id DESC`,
          [vids],
        )
      : [];
    const S = new Map(sold.map((r: any) => [`${num(r.variant_id)}-${num(r.warehouse_id)}`, num(r.n)]));
    const L = new Map(last.map((r: any) => [num(r.variant_id), { unitCost: num(r.unit_cost), at: iso(r.created_at), ref: r.ref as string, supplierId: numOrNull(r.sid), supplierName: (r.sname ?? null) as string | null }]));
    return rows
      .map((r: StockLine) => {
        const sold30 = S.get(`${r.variantId}-${r.warehouseId}`) ?? 0;
        return {
          ...r,
          level: (r.available <= 0 ? 'out' : 'low') as 'out' | 'low',
          sold30,
          suggest: Math.max(1, Math.max(r.alertQty + 1, sold30 + r.alertQty) - r.available),
          lastPurchase: L.get(r.variantId) ?? null,
        };
      })
      .sort((a, b) => (a.level === b.level ? b.sold30 - a.sold30 : a.level === 'out' ? -1 : 1));
  }),

  /**
   * "Prévisions": every product that sells, with how many leave a day (shipped over the chosen days), in how many days
   * what is left (stock − reserved) runs out, and how many to buy now to last the supplier's delay plus the days of
   * stock wanted. « now »: it runs out before a purchase made today arrives; « soon »: within two weeks after that.
   */
  'catalog.forecast': proc(['depot'], ForecastInput, (ctx, i) => forecast(ctx, i)),

  /** Management › Stock: « Lots et dates d'expiration » on or off, and the days before a lot's date it is « bientôt périmé ». */
  'stock.batchConfig': proc(['depot'], z.object({}), async (ctx) => getSetting(ctx.db, 'stockBatches')),
  'stock.batchConfigSet': proc(['admin'], z.object({ on: z.boolean(), warnDays: z.number().int().min(ADMIN_LIMITS.batchWarnDaysMin).max(ADMIN_LIMITS.batchWarnDaysMax) }), async (ctx, i) => {
    await setSetting(ctx.db, 'stockBatches', i);
    ctx.emit({ type: 'stock' });
    return i;
  }),
  /** A product « a des lots » or not (its next purchases say each lot and its date). */
  'catalog.setBatches': proc(['depot'], z.object({ productId: id, on: z.boolean() }), async (ctx, i) => {
    const r = await ctx.db.query('UPDATE products SET has_batches = $2 WHERE id = $1 AND NOT is_service RETURNING id', [i.productId, i.on]);
    if (!r.length) throw notFound('Produit introuvable');
    ctx.emit({ type: 'stock' });
    return { ok: true };
  }),
  /**
   * « Lots »: what is left of each lot, the one to send first per product and depot (it expires first), and the lots
   * past their date (« périmé ») or within the warning days (« bientôt »).
   */
  'stock.batches': proc(['depot'], z.object({ warehouseId: id.optional(), filter: z.enum(['all', 'expired', 'soon']).default('all') }), (ctx, i) => batchList(ctx, i)),

  /** Management › Stock › « Fabrication » on or off. */
  'stock.makingConfig': proc(['depot'], z.object({}), async (ctx) => getSetting(ctx.db, 'stockMaking')),
  'stock.makingConfigSet': proc(['admin'], z.object({ on: z.boolean() }), async (ctx, i) => {
    await setSetting(ctx.db, 'stockMaking', i);
    ctx.emit({ type: 'stock' });
    return i;
  }),
  /** « Fabrication »: the products with a recipe (their parts, what one piece costs in parts, how many the stock of parts allows) and the last makings. */
  'making.list': proc(['depot'], z.object({ warehouseId: id.optional() }), (ctx, i) => makingList(ctx, i.warehouseId)),
  /** A product's recipe: the parts one piece uses ([] = no recipe). */
  'making.saveRecipe': proc(['depot'], z.object({ productId: id, parts: z.array(z.object({ variantId: id, qty: z.number().int().min(1).max(10000) })).max(50) }), async (ctx, i) => {
    await ctx.db.tx(async (tx) => {
      const p = (await tx.query('SELECT id, is_service FROM products WHERE id = $1', [i.productId]))[0];
      if (!p) throw notFound('Produit introuvable');
      if (p.is_service) throw bad('Un service ne se fabrique pas');
      const own = await tx.query('SELECT id FROM product_variants WHERE product_id = $1', [i.productId]);
      if (i.parts.some((x) => own.some((o: any) => num(o.id) === x.variantId))) throw bad('Un produit ne peut pas être une pièce de lui-même');
      await stockable(tx, i.parts.map((x) => x.variantId));
      await tx.query('DELETE FROM product_recipes WHERE product_id = $1', [i.productId]);
      for (const x of i.parts) await tx.query('INSERT INTO product_recipes (product_id, part_variant_id, qty) VALUES ($1,$2,$3) ON CONFLICT (product_id, part_variant_id) DO UPDATE SET qty = EXCLUDED.qty', [i.productId, x.variantId, x.qty]);
    });
    ctx.emit({ type: 'stock' });
    return { ok: true };
  }),
  /** « Fabriquer »: the parts leave the depot, the finished pieces come in at the cost of their parts. */
  'making.make': proc(['depot'], z.object({ variantId: id, warehouseId: id, qty: z.number().int().min(1).max(100000), note: z.string().trim().max(DEPOT_LIMITS.moveNoteMax).default(''), once: OnceKey.optional() }), (ctx, i) => makeProduct(ctx, i)),

  /** "Dépôts & transferts": the depots with their stock, and the transfers between them. */
  'catalog.depots': proc(['depot'], z.object({}), async (ctx) => {
    const rows = await ctx.db.query(
      `SELECT wh.*, COALESCE(sum(s.qty) FILTER (WHERE s.qty > 0), 0)::bigint AS pieces, count(s.variant_id) FILTER (WHERE s.qty > 0)::int AS products,
              COALESCE(sum(s.qty::bigint * COALESCE(v.cost, p.cost)) FILTER (WHERE s.qty > 0), 0)::bigint AS value
       FROM warehouses wh LEFT JOIN stock s ON s.warehouse_id = wh.id LEFT JOIN product_variants v ON v.id = s.variant_id LEFT JOIN products p ON p.id = v.product_id
       WHERE wh.archived_at IS NULL
       GROUP BY wh.id ORDER BY wh.active DESC, wh.is_default DESC, wh.id`,
    );
    return rows.map((r: any) => ({
      id: num(r.id), name: r.name as string, wilayaId: num(r.wilaya_id), commune: r.commune as string, address: r.address as string, isDefault: !!r.is_default, active: !!r.active,
      pieces: num(r.pieces), products: num(r.products), value: num(r.value),
    }));
  }),

  'catalog.transfers': proc(
    ['depot'],
    z.object({ page: z.number().int().min(1).default(1), pageSize: z.number().int().min(1).max(200).default(30) }),
    async (ctx, f): Promise<Page<TransferRow>> => {
      // a transfer is two movements written together: out of one depot, into the other
      const from = `FROM stock_movements i
        JOIN stock_movements o ON o.reason = 'transfer_out' AND o.variant_id = i.variant_id AND o.created_at = i.created_at AND o.delta = -i.delta
        JOIN product_variants v ON v.id = i.variant_id JOIN products p ON p.id = v.product_id
        JOIN warehouses wi ON wi.id = i.warehouse_id JOIN warehouses wo ON wo.id = o.warehouse_id LEFT JOIN profiles u ON u.id = i.user_id
        WHERE i.reason = 'transfer_in'`;
      const total = num((await ctx.db.query(`SELECT count(*)::int AS n ${from}`))[0]?.n);
      const rows = await ctx.db.query(
        `SELECT i.id, i.created_at, i.delta, i.note, p.name, v.title, v.sku, wi.name AS toname, wo.name AS fromname, u.name AS uname ${from}
         ORDER BY i.created_at DESC, i.id DESC LIMIT $1 OFFSET $2`,
        [f.pageSize, (f.page - 1) * f.pageSize],
      );
      return {
        rows: rows.map((r: any) => ({ id: num(r.id), at: iso(r.created_at), label: label(r.name, r.title), sku: r.sku, qty: num(r.delta), fromName: r.fromname, toName: r.toname, userName: r.uname ?? null, note: r.note ?? null })),
        total,
        page: f.page,
        pageSize: f.pageSize,
      };
    },
  ),

  'catalog.transferMany': proc(['depot'], TransferManyInput, (ctx, i) => transferMany(ctx, i)),

  // ---- suppliers and purchases
  'suppliers.list': proc(['depot'], z.object({ all: z.boolean().default(false) }), (ctx, i) => listSuppliers(ctx.db, i.all)),
  'suppliers.save': proc(['depot'], SupplierInput, (ctx, i) => saveSupplier(ctx, i)),

  'purchases.list': proc(
    ['depot'],
    z.object({
      supplierId: id.optional(),
      q: z.string().max(100).optional(),
      /** only the purchases not fully paid to the supplier */
      unpaid: z.boolean().default(false),
      approval: z.enum(['pending', 'refused']).optional(),
      page: z.number().int().min(1).default(1),
      pageSize: z.number().int().min(1).max(200).default(30),
    }),
    async (ctx, f) => {
      const w = new Where();
      if (f.supplierId) w.add('pu.supplier_id = ?', f.supplierId);
      if (f.unpaid) w.add('pu.approval IS NULL AND pu.paid < pu.total');
      // « À valider »: waiting for the manager's OK; « Refusés »: sent back to the one who entered them
      if (f.approval) w.add('pu.approval = ?', f.approval);
      if (f.q?.trim()) {
        const q = f.q.trim();
        w.add(
          `(upper(pu.ref) = upper(?) OR s.name ILIKE '%' || ? || '%' OR pu.note ILIKE '%' || ? || '%' OR EXISTS (SELECT 1 FROM purchase_lines l JOIN product_variants v ON v.id = l.variant_id JOIN products p ON p.id = v.product_id WHERE l.purchase_id = pu.id AND (p.name || ' ' || v.title) ILIKE '%' || ? || '%'))`,
          q, q, q, q,
        );
      }
      const total = num((await ctx.db.query(`SELECT count(*)::int AS n FROM purchases pu LEFT JOIN suppliers s ON s.id = pu.supplier_id ${w.sql}`, w.params))[0]?.n);
      const lim = w.p(f.pageSize);
      const off = w.p((f.page - 1) * f.pageSize);
      const rows = await ctx.db.query(`${PURCHASE_SELECT} ${w.sql} ORDER BY pu.created_at DESC, pu.id DESC LIMIT ${lim} OFFSET ${off}`, w.params);
      const month = new Date(ctx.now() + 3_600_000);
      const monthStart = new Date(Date.UTC(month.getUTCFullYear(), month.getUTCMonth(), 1) - 3_600_000).toISOString();
      const s = (await ctx.db.query(
        `SELECT COALESCE(sum(total - paid), 0)::bigint AS due, count(*) FILTER (WHERE paid < total)::int AS unpaid, count(*)::int AS n,
                count(*) FILTER (WHERE created_at >= $1)::int AS mn, COALESCE(sum(total) FILTER (WHERE created_at >= $1), 0)::bigint AS mt FROM purchases WHERE approval IS NULL`,
        [monthStart],
      ))[0];
      const page: Page<PurchaseRow> = { rows: rows.map(toPurchase), total, page: f.page, pageSize: f.pageSize };
      return { ...page, summary: { due: num(s.due), unpaid: num(s.unpaid), count: num(s.n), monthCount: num(s.mn), monthTotal: num(s.mt) } };
    },
  ),

  'purchases.get': proc(['depot'], z.object({ id }), (ctx, i) => getPurchase(ctx.db, i.id)),
  'purchases.create': proc(['depot'], PurchaseInput, (ctx, i) => createPurchase(ctx, i)),

  /** What has been paid to the supplier for this purchase, in total. */
  'purchases.pay': proc(['depot'], z.object({ id, paid: money, caisse: CaisseKey.optional() }), async (ctx, i) => {
    const k = supplierCaisse(ctx, i.caisse);
    await checkCaisse(ctx.db, k);
    await ctx.db.tx(async (tx) => {
      const r = (await tx.query('SELECT p.ref, p.total, p.paid, p.created_by, p.approval, s.name AS supplier FROM purchases p LEFT JOIN suppliers s ON s.id = p.supplier_id WHERE p.id = $1 FOR UPDATE OF p', [i.id]))[0];
      if (!r) throw notFound('Achat introuvable');
      if (r.approval) throw bad('Cet achat attend encore l’OK du manager : il se paie une fois validé');
      if (i.paid > num(r.total)) throw bad('Le montant payé dépasse le total de l’achat');
      if (i.paid === num(r.paid)) return;
      // an employee pays only his own purchases, and never « un-pays » one (that would put the money back in his caisse)
      if (!isShopOwner(ctx.session)) {
        if (num(r.created_by) !== me(ctx)) throw forbidden('Seul celui qui a saisi cet achat (ou l’administrateur) change ce qui est payé');
        if (i.paid < num(r.paid)) throw forbidden('Seul l’administrateur diminue un montant déjà payé');
      }

      await tx.query('UPDATE purchases SET paid = $2, paid_at = $3 WHERE id = $1', [i.id, i.paid, new Date(ctx.now()).toISOString()]);
      // only the difference moves: paying 30 000 more takes 30 000 out of the caisse
      await supplierCash(tx, k, i.paid - num(r.paid), r.ref, r.supplier ?? null, me(ctx));
    });
    return getPurchase(ctx.db, i.id);
  }),
};
