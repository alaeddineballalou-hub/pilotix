// What is really in a parcel the customer refused (Suivi › « Recommander », the owner, 8 Dec 2026: « we pick the order
// that we sent and we can swap it based on the product real, not the one in bordereau »), or that it came back damaged.
// Read by the return (orders.ts › setFollow: what comes back to the stock) and by Suivi › Swap (modules/suivi.ts: the
// customers asking for exactly that; a damaged parcel is never swapped). Written by modules/reorder.ts.
import type { Order, OrderItem, RealLine } from '@pilotix/shared';
import { Db, num } from '../db';

export interface ParcelContent {
  orderId: number;
  reason: string;
  /** what is really in it; empty: what the order says */
  items: RealLine[];
  damaged: boolean;
}

const lineOf = (x: any): RealLine => ({ productId: num(x?.productId), variantId: x?.variantId == null ? null : num(x.variantId), qty: num(x?.qty) });

export async function parcelContents(db: Db, ids: number[]): Promise<Map<number, ParcelContent>> {
  const out = new Map<number, ParcelContent>();
  if (!ids.length) return out;
  const rows = await db.query('SELECT order_id, reason, items, damaged FROM parcel_contents WHERE order_id = ANY($1)', [ids]);
  for (const r of rows) {
    const raw = typeof r.items === 'string' ? JSON.parse(r.items) : r.items;
    out.set(num(r.order_id), { orderId: num(r.order_id), reason: String(r.reason), items: Array.isArray(raw) ? raw.map(lineOf).filter((l) => l.productId > 0 && l.qty > 0) : [], damaged: !!r.damaged });
  }
  return out;
}

export async function parcelContentOf(db: Db, id: number): Promise<ParcelContent | null> {
  return (await parcelContents(db, [id])).get(id) ?? null;
}

/**
 * The parcels as Suivi › Swap must see them: each one's lines are what is really in it when the agent wrote it (names
 * and colours from the catalogue). The order itself never changes: only what the swap compares.
 */
export async function withRealItems<T extends Pick<Order, 'id' | 'items'>>(db: Db, parcels: T[]): Promise<T[]> {
  const real = await parcelContents(db, parcels.map((p) => p.id));
  const used = [...real.values()].filter((c) => c.items.length);
  if (!used.length) return parcels;
  const vids = [...new Set(used.flatMap((c) => c.items.map((l) => l.variantId)).filter((v): v is number => v !== null))];
  const pids = [...new Set(used.flatMap((c) => c.items.map((l) => l.productId)))];
  const names = new Map<number, string>((await db.query('SELECT id, name FROM products WHERE id = ANY($1)', [pids])).map((r: any) => [num(r.id), String(r.name)]));
  const titles = new Map<number, string>(vids.length ? (await db.query('SELECT id, title FROM product_variants WHERE id = ANY($1)', [vids])).map((r: any) => [num(r.id), String(r.title ?? '')]) : []);
  return parcels.map((p) => {
    const c = real.get(p.id);
    if (!c?.items.length) return p;
    const items: OrderItem[] = c.items.map((l) => ({
      productId: l.productId,
      variantId: l.variantId,
      name: names.get(l.productId) ?? '',
      variantTitle: l.variantId !== null ? titles.get(l.variantId) ?? '' : '',
      qty: l.qty,
      unitPrice: 0,
      purchasePrice: 0,
      isUpsell: false,
    }));
    return { ...p, items };
  });
}
